"""Contractual job bidding.

Lifecycle of a contractual job (all transitions are conditional, single-document
updates, so concurrent requests can never leave a job in two states):

    open            bidding is active until `bidding_ends_at` (set by the server on publish).
                    The customer may already select a bid; the selected worker has
                    ACCEPTANCE_WINDOW to accept, while other workers can still bid.
      -> assigned         the selected worker accepted before the deadline (bidding ends)
      -> bidding_closed   deadline passed with at least one bid; the customer reviews and
                          selects a bid (unless a selected worker is still deciding).
      -> no_bids          deadline passed without bids; the customer can repost or cancel.
    bidding_closed
      -> assigned         the selected worker accepted (assignment + final amount saved)
      -> cancelled        the customer cancelled (only while no invitation is pending)

Each worker submits exactly one quotation per job: it cannot be edited or withdrawn and
other workers never see it. The job owner can view and compare every submitted bid live
and can hire as soon as an eligible bid exists, before or after the bidding deadline.
The deadline only controls how long workers can submit bids.

Deadlines are enforced by server timestamps. Due jobs are processed lazily whenever a
job is read or acted on, by a background sweep, and (throttled) on incoming requests.
"""
import asyncio
import logging
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from server import (
    MAX_BIDDING_DURATION_HOURS,
    Assignment,
    Job,
    JobStatus,
    JobType,
    NotificationType,
    User,
    UserRole,
    as_utc,
    create_notification,
    db,
    format_inr,
    format_ist,
    get_current_user,
    mask_phone_numbers,
    notify_nearby_workers,
    require_role,
    require_worker_with_profile,
)

logger = logging.getLogger(__name__)

contract_router = APIRouter(prefix="/api/jobs", tags=["contract_bidding"])

ACCEPTANCE_WINDOW = timedelta(hours=3)
SWEEP_INTERVAL_SECONDS = int(os.environ.get("CONTRACT_SWEEP_INTERVAL_SECONDS", "30"))

MATERIAL_LABELS = {
    "customer": "Customer will provide materials",
    "worker": "Worker should provide materials",
}
MATERIAL_GUIDANCE = {
    "customer": "Quote for your work and labour only. Do not include the cost of materials the customer provides.",
    "worker": "Include the cost of all necessary materials and your labour in the total quotation.",
}
COMPLETION_UNITS = ("hours", "days", "weeks", "months")


class BidStatus:
    SUBMITTED = "pending"  # kept as "pending" so existing dashboards keep working
    SELECTED = "selected"  # awaiting the worker's acceptance
    ACCEPTED = "accepted"
    DECLINED = "declined"
    EXPIRED = "expired"  # the worker did not respond within ACCEPTANCE_WINDOW
    NOT_SELECTED = "rejected"  # another worker was hired


class ContractNotification:
    POSTED = "contract_posted"
    BIDS_COUNT = NotificationType.BID_RECEIVED
    BIDDING_CLOSED = "bidding_closed"
    NO_BIDS = "no_bids"
    BID_SUBMITTED = "bid_submitted"
    INVITATION = "contract_invitation"
    ACCEPTED = "contract_accepted"
    DECLINED = "contract_declined"
    NO_RESPONSE = "contract_no_response"
    INVITATION_EXPIRED = "invitation_expired"
    NOT_SELECTED = "bid_not_selected"
    ASSIGNED = NotificationType.JOB_ASSIGNED


JOB_STATUS_LABELS = {
    JobStatus.OPEN: "Bidding open",
    JobStatus.BIDDING_CLOSED: "Bidding closed",
    JobStatus.NO_BIDS: "No bids received",
    JobStatus.ASSIGNED: "Worker assigned",
    JobStatus.IN_PROGRESS: "In progress",
    JobStatus.COMPLETED: "Completed",
    JobStatus.CANCELLED: "Cancelled",
    JobStatus.DISPUTED: "Disputed",
}

CUSTOMER_BID_LABELS = {
    BidStatus.SUBMITTED: "Submitted",
    BidStatus.SELECTED: "Awaiting acceptance",
    BidStatus.ACCEPTED: "Accepted",
    BidStatus.DECLINED: "Declined by worker",
    BidStatus.EXPIRED: "No response (invitation expired)",
    BidStatus.NOT_SELECTED: "Not selected",
}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(value: Optional[datetime]) -> Optional[str]:
    return as_utc(value).isoformat() if value else None


def plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


# =============================================================================
# MODELS
# =============================================================================


MAX_QUOTATION = 10_000_000


class ContractBidInput(BaseModel):
    # Total quotation = visiting charge + project quotation, always worked out here.
    # A total sent by the worker is only accepted when it matches that sum.
    visiting_charge: float = Field(default=0, ge=0, le=MAX_QUOTATION)
    project_quotation: Optional[float] = Field(default=None, gt=0, le=MAX_QUOTATION)
    total_quotation: Optional[float] = Field(default=None, gt=0, le=MAX_QUOTATION)
    estimated_completion_value: int = Field(ge=1, le=365)
    estimated_completion_unit: Literal["hours", "days", "weeks", "months"] = "days"
    work_description: str = Field(max_length=2000)
    additional_notes: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("work_description")
    @classmethod
    def describe_the_work(cls, value):
        value = value.strip()
        if len(value) < 10:
            raise ValueError("Describe the work you will do (at least 10 characters)")
        return value

    @field_validator("additional_notes")
    @classmethod
    def blank_notes_to_none(cls, value):
        if value is None:
            return None
        return value.strip() or None

    @model_validator(mode="after")
    def work_out_the_total(self):
        visiting = round(float(self.visiting_charge), 2)
        if self.project_quotation is None:
            # Older clients send only a total, with no visiting charge
            if self.total_quotation is None or visiting > 0:
                raise ValueError("Enter your project quotation")
            project = round(self.total_quotation, 2)
        else:
            project = round(self.project_quotation, 2)
        total = round(visiting + project, 2)
        if self.total_quotation is not None and abs(round(self.total_quotation, 2) - total) > 0.005:
            raise ValueError("Total quotation must equal the visiting charge plus the project quotation")
        if total > MAX_QUOTATION:
            raise ValueError("The total quotation can be at most ₹1,00,00,000")
        self.visiting_charge, self.project_quotation, self.total_quotation = visiting, project, total
        return self


class SelectBidInput(BaseModel):
    bid_id: str = Field(min_length=1, max_length=100)


class RepostInput(BaseModel):
    bidding_duration_hours: int = Field(ge=1, le=MAX_BIDDING_DURATION_HOURS)


# =============================================================================
# DISPLAY HELPERS
# =============================================================================


def completion_label(bid: Dict[str, Any]) -> Optional[str]:
    value = bid.get("estimated_completion_value")
    unit = bid.get("estimated_completion_unit") or "days"
    if not value:
        return None
    return f"{value} {unit[:-1] if value == 1 else unit}"


def bid_total_quotation(bid: Dict[str, Any]) -> float:
    """The worker's total quotation (older bids stored an amount plus a visiting charge)."""
    if bid.get("total_quotation") is not None:
        return float(bid["total_quotation"])
    return float(bid.get("bid_amount") or 0) + float(bid.get("visiting_charge") or 0)


def bid_amounts(bid: Dict[str, Any]) -> Dict[str, float]:
    """Visiting charge, project quotation and total for any bid. Bids made before the
    visiting charge existed have none, so their project quotation is the whole total."""
    total = round(bid_total_quotation(bid), 2)
    visiting = round(float(bid.get("visiting_charge") or 0), 2)
    if bid.get("project_quotation") is not None:
        project = float(bid["project_quotation"])
    elif bid.get("total_quotation") is not None:
        project = total - visiting
    else:
        project = float(bid.get("bid_amount") or 0)
    return {"visiting_charge": visiting, "project_quotation": round(project, 2), "total_quotation": total}


def worker_bid_status_label(bid: Dict[str, Any], job: Dict[str, Any]) -> str:
    """How a worker sees their own bid's status."""
    status = bid.get("status")
    job_status = job.get("status")
    if status == BidStatus.SELECTED:
        return "Selected – awaiting your acceptance"
    if status == BidStatus.ACCEPTED:
        return "Selected – Accepted"
    if status == BidStatus.DECLINED:
        return "Declined by you"
    if status == BidStatus.EXPIRED:
        return "Invitation Expired"
    if status == BidStatus.NOT_SELECTED:
        return "Not Selected"
    if job_status == JobStatus.OPEN:
        return "Submitted – waiting for the customer's decision"
    if job_status == JobStatus.BIDDING_CLOSED:
        return "Submitted – customer is reviewing bids"
    if job_status == JobStatus.CANCELLED:
        return "Job cancelled by the customer"
    if job_status in (JobStatus.ASSIGNED, JobStatus.IN_PROGRESS, JobStatus.COMPLETED):
        return "Not Selected"
    return "Submitted"


def worker_display_details(profile: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Worker classification from the existing profile, e.g. 'Freelancer · Vijayawada'
    or 'Business · Sri Electrical Works · Vijayawada'. No contact details."""
    profile = profile or {}
    worker_type = profile.get("worker_type")
    shop_name = profile.get("shop_name")
    city = profile.get("city")
    skills = profile.get("skills") or []
    if worker_type == "shop_based":
        type_label = "Business"
        city = profile.get("shop_city") or city
        parts = [type_label, shop_name, city]
    elif worker_type == "freelancer":
        type_label = "Freelancer"
        shop_name = None
        parts = [type_label, city]
    else:
        type_label = None
        shop_name = None
        parts = [city]
    return {
        "worker_type": worker_type,
        "worker_type_label": type_label,
        "shop_name": shop_name,
        "city": city,
        "primary_skill": profile.get("primary_skill") or (skills[0] if skills else None),
        "display_line": " · ".join(p for p in parts if p),
        "profile_photo_url": profile.get("profile_photo_url"),
    }


async def worker_cards(worker_ids: List[str]) -> Dict[str, Dict[str, Any]]:
    ids = list(set(worker_ids))
    if not ids:
        return {}
    users = {
        u["id"]: u
        for u in await db.users.find(
            {"id": {"$in": ids}},
            {"_id": 0, "id": 1, "name": 1, "rating_avg": 1, "reviews_count": 1},
        ).to_list(length=None)
    }
    profiles = {
        p["user_id"]: p
        for p in await db.worker_profiles.find(
            {"user_id": {"$in": ids}}, {"_id": 0}
        ).to_list(length=None)
    }
    cards = {}
    for worker_id in ids:
        user = users.get(worker_id) or {}
        cards[worker_id] = {
            "id": worker_id,
            "name": user.get("name") or "Worker",
            "rating_avg": float(user.get("rating_avg") or 0),
            "reviews_count": int(user.get("reviews_count") or 0),
            **worker_display_details(profiles.get(worker_id)),
        }
    return cards


def bid_view(bid: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": bid["id"],
        "job_id": bid["job_id"],
        **bid_amounts(bid),
        "estimated_completion_value": bid.get("estimated_completion_value"),
        "estimated_completion_unit": bid.get("estimated_completion_unit"),
        "estimated_completion": completion_label(bid),
        "work_description": bid.get("work_description") or bid.get("message") or "",
        "additional_notes": bid.get("additional_notes"),
        "status": bid.get("status", BidStatus.SUBMITTED),
        "submitted_at": iso(bid.get("created_at")),
        "selected_at": iso(bid.get("selected_at")),
        "invitation_expires_at": iso(bid.get("invitation_expires_at")),
        "responded_at": iso(bid.get("responded_at")),
    }


# Job statuses in which the owner can select a bid: while bidding is still open (early
# hiring) and after it closed. Assigned, cancelled and other jobs cannot be hired again.
SELECTABLE_STATUSES = (JobStatus.OPEN, JobStatus.BIDDING_CLOSED)


def selection_open(job: Dict[str, Any], now: Optional[datetime] = None) -> bool:
    """The job owner may select a worker as soon as eligible bids exist, also while the
    bidding timer is still running (the deadline only limits new bids)."""
    return job.get("status") in SELECTABLE_STATUSES


def active_invitation(job: Dict[str, Any], now: Optional[datetime] = None) -> bool:
    expires = as_utc(job.get("selection_expires_at"))
    return bool(
        job.get("selected_bid_id")
        and job.get("status") in SELECTABLE_STATUSES
        and expires
        and expires > (now or utcnow())
    )


# =============================================================================
# NOTIFICATIONS
# =============================================================================


async def notify(user_id: str, kind: str, title: str, message: str, job: Dict[str, Any], **data):
    await create_notification(
        user_id, kind, title, message, {"job_id": job["id"], "job_type": JobType.CONTRACTUAL, **data}
    )


async def notify_bid_count(job: Dict[str, Any], count: int):
    """Keep one unread 'bids received' notification per job up to date instead of
    sending a new one for every bid. Amounts are never included."""
    title = "New bids received"
    message = (
        f"{plural(count, 'bid')} received so far for '{job['title']}'. You can compare them and "
        f"hire a worker now. Bidding stays open until {format_ist(job['bidding_ends_at'])}."
    )
    existing = await db.notifications.find_one(
        {
            "user_id": job["customer_id"],
            "type": ContractNotification.BIDS_COUNT,
            "data.job_id": job["id"],
            "is_read": False,
        }
    )
    if existing:
        await db.notifications.update_one(
            {"id": existing["id"]},
            {
                "$set": {
                    "title": title,
                    "message": message,
                    "data.bids_count": count,
                    "created_at": utcnow(),
                }
            },
        )
    else:
        await notify(
            job["customer_id"], ContractNotification.BIDS_COUNT, title, message, job, bids_count=count
        )


# =============================================================================
# DEADLINE PROCESSING (bidding close, invitation expiry)
# =============================================================================


async def close_bidding(job: Dict[str, Any]) -> None:
    now = utcnow()
    closed = await db.jobs.find_one_and_update(
        {
            "id": job["id"],
            "type": JobType.CONTRACTUAL,
            "status": JobStatus.OPEN,
            "bidding_ends_at": {"$lte": now},
        },
        {"$set": {"status": JobStatus.BIDDING_CLOSED, "bidding_closed_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    if not closed:
        return  # not due yet, or another request closed it first

    bids_count = int(closed.get("bids_count") or 0)
    if bids_count <= 0:
        await db.jobs.update_one(
            {"id": job["id"], "status": JobStatus.BIDDING_CLOSED},
            {"$set": {"status": JobStatus.NO_BIDS}},
        )
        await notify(
            closed["customer_id"],
            ContractNotification.NO_BIDS,
            "No bids received",
            f"Bidding for '{closed['title']}' closed without any bids. "
            "You can repost the job with a new bidding period or cancel it.",
            closed,
        )
        return

    if active_invitation(closed, now):
        # The customer already hired a bidder before the deadline; they are still deciding
        next_step = "The worker you selected still has until " + format_ist(
            closed["selection_expires_at"]
        ) + " to accept."
    else:
        next_step = "Compare the quotations and select a worker."
    await notify(
        closed["customer_id"],
        ContractNotification.BIDDING_CLOSED,
        "Bidding closed – bids ready for review",
        f"Bidding for '{closed['title']}' has closed with {plural(bids_count, 'bid')}. {next_step}",
        closed,
        bids_count=bids_count,
    )


async def expire_invitation(job: Dict[str, Any]) -> None:
    now = utcnow()
    bid_id = job.get("selected_bid_id")
    if not bid_id:
        return
    expired = await db.jobs.find_one_and_update(
        {
            "id": job["id"],
            "status": {"$in": list(SELECTABLE_STATUSES)},
            "selected_bid_id": bid_id,
            "selection_expires_at": {"$lte": now},
        },
        {
            "$set": {
                "selected_bid_id": None,
                "selected_worker_id": None,
                "selection_expires_at": None,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if not expired:
        return  # already accepted, declined or expired by another request

    bid = await db.bids.find_one_and_update(
        {"id": bid_id, "status": BidStatus.SELECTED},
        {"$set": {"status": BidStatus.EXPIRED, "responded_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    worker_id = (bid or {}).get("worker_id") or job.get("selected_worker_id")
    worker = await db.users.find_one({"id": worker_id}, {"_id": 0, "name": 1}) or {}

    if worker_id:
        await notify(
            worker_id,
            ContractNotification.INVITATION_EXPIRED,
            "Invitation expired",
            f"Your invitation for '{job['title']}' expired because you did not respond "
            "within 3 hours. You can no longer accept this job.",
            job,
            bid_id=bid_id,
        )
    await notify(
        job["customer_id"],
        ContractNotification.NO_RESPONSE,
        "Selected worker did not respond",
        f"{worker.get('name', 'The selected worker')} did not accept '{job['title']}' within 3 hours. "
        "You can now select another bidder.",
        job,
        bid_id=bid_id,
    )


async def refresh_contract_job(job: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Apply any due deadline to this job and return its current document."""
    if not job or job.get("type") != JobType.CONTRACTUAL:
        return job
    now = utcnow()
    changed = False
    ends = as_utc(job.get("bidding_ends_at"))
    if job.get("status") == JobStatus.OPEN and ends and ends <= now:
        await close_bidding(job)
        changed = True
    expires = as_utc(job.get("selection_expires_at"))
    if job.get("selected_bid_id") and expires and expires <= now:
        await expire_invitation(job)
        changed = True
    if changed:
        job = await db.jobs.find_one({"id": job["id"]}, {"_id": 0}) or job
    job.pop("_id", None)
    return job


async def sweep_due_contract_jobs(limit: int = 200) -> int:
    """Process every contractual job whose bidding deadline or invitation has passed."""
    now = utcnow()
    due = (
        await db.jobs.find(
            {
                "type": JobType.CONTRACTUAL,
                "$or": [
                    {"status": JobStatus.OPEN, "bidding_ends_at": {"$lte": now}},
                    {"status": {"$in": list(SELECTABLE_STATUSES)}, "selection_expires_at": {"$lte": now}},
                ],
            },
            {"_id": 0},
        )
        .limit(limit)
        .to_list(length=None)
    )
    for job in due:
        try:
            await refresh_contract_job(job)
        except Exception as exc:  # one bad record must not block the others
            logger.warning(f"Contract sweep failed for job {job.get('id')}: {exc}")
    return len(due)


_last_request_sweep = 0.0


async def maybe_sweep_contract_jobs() -> None:
    """Throttled sweep run from request handling, for hosts without a background task."""
    global _last_request_sweep
    if SWEEP_INTERVAL_SECONDS <= 0:
        return
    if time.monotonic() - _last_request_sweep < SWEEP_INTERVAL_SECONDS:
        return
    _last_request_sweep = time.monotonic()
    try:
        await sweep_due_contract_jobs()
    except Exception as exc:
        logger.warning(f"Contract sweep failed: {exc}")


_sweeper_task: Optional[asyncio.Task] = None


async def _sweeper_loop() -> None:
    while True:
        try:
            await sweep_due_contract_jobs()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(f"Contract sweep failed: {exc}")
        await asyncio.sleep(SWEEP_INTERVAL_SECONDS)


def start_contract_sweeper() -> None:
    global _sweeper_task
    if SWEEP_INTERVAL_SECONDS <= 0:
        return
    if _sweeper_task is None or _sweeper_task.done():
        _sweeper_task = asyncio.get_running_loop().create_task(_sweeper_loop())


async def stop_contract_sweeper() -> None:
    global _sweeper_task
    task, _sweeper_task = _sweeper_task, None
    if task and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass


# =============================================================================
# PUBLISHING
# =============================================================================


async def publish_contract_job(job_doc: Dict[str, Any]) -> Dict[str, Any]:
    """Publish a draft contractual job and start its bidding window."""
    hours = job_doc.get("bidding_duration_hours")
    if not hours or job_doc.get("material_responsibility") not in MATERIAL_LABELS:
        raise HTTPException(
            status_code=400,
            detail="Choose who provides the materials and the bidding duration before posting.",
        )
    now = utcnow()
    ends = now + timedelta(hours=int(hours))
    published = await db.jobs.find_one_and_update(
        {"id": job_doc["id"], "status": JobStatus.DRAFT},
        {
            "$set": {
                "status": JobStatus.OPEN,
                "bidding_started_at": now,
                "bidding_ends_at": ends,
                "bidding_round": 1,
                "bids_count": 0,
                "budget_amount": 0.0,
                "is_budget_negotiable": False,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if not published:
        raise HTTPException(status_code=400, detail="Only draft jobs can be published")
    published.pop("_id", None)

    await notify_nearby_workers(Job(**published))
    await notify(
        published["customer_id"],
        ContractNotification.POSTED,
        "Contractual job posted",
        f"'{published['title']}' is live and open for bids until {format_ist(ends)}.",
        published,
    )
    return {
        "message": "Job published successfully",
        "bidding_started_at": iso(now),
        "bidding_ends_at": iso(ends),
    }


# =============================================================================
# READ HELPERS
# =============================================================================


async def load_contract_job(job_id: str) -> Dict[str, Any]:
    job = await db.jobs.find_one({"id": job_id}, {"_id": 0})
    if not job or job.get("status") == JobStatus.DRAFT:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.get("type") != JobType.CONTRACTUAL:
        raise HTTPException(status_code=400, detail="This is not a contractual job")
    return await refresh_contract_job(job)


def job_summary(job: Dict[str, Any], now: datetime) -> Dict[str, Any]:
    material = job.get("material_responsibility")
    return {
        "job_id": job["id"],
        "title": job.get("title"),
        "status": job.get("status"),
        "status_label": JOB_STATUS_LABELS.get(job.get("status"), job.get("status")),
        "material_responsibility": material,
        "material_label": MATERIAL_LABELS.get(material),
        "material_guidance": MATERIAL_GUIDANCE.get(material),
        "bidding_duration_hours": job.get("bidding_duration_hours"),
        "bidding_started_at": iso(job.get("bidding_started_at")),
        "bidding_ends_at": iso(job.get("bidding_ends_at")),
        "bidding_closed_at": iso(job.get("bidding_closed_at")),
        "bids_count": int(job.get("bids_count") or 0),
        "server_time": iso(now),
    }


async def customer_view(job: Dict[str, Any], now: datetime, include_all: bool = False) -> Dict[str, Any]:
    """The job owner's (or an admin's) view: every submitted bid, live during bidding.
    Eligible bids can be hired right away, also while bidding is still open."""
    view = job_summary(job, now)
    invitation = active_invitation(job, now)
    can_select = selection_open(job, now) and not invitation
    view["bids_visible"] = True
    view["bids"] = []
    view["active_invitation"] = None
    view["assigned"] = None
    # Kept for older screens: hiring is never locked by the bidding timer any more
    view["selection_locked"] = False
    view["selection_locked_message"] = None

    # Only bids that were successfully stored are listed (submissions are validated first)
    bids: List[Dict[str, Any]] = await db.bids.find({"job_id": job["id"]}, {"_id": 0}).sort(
        "created_at", 1
    ).to_list(length=None)
    if bids:
        cards = await worker_cards([b["worker_id"] for b in bids])
        for bid in bids:
            item = bid_view(bid)
            item["status_label"] = CUSTOMER_BID_LABELS.get(item["status"], item["status"])
            item["worker"] = cards.get(bid["worker_id"])
            item["can_select"] = (
                not include_all and can_select and bid.get("status") == BidStatus.SUBMITTED
            )
            view["bids"].append(item)

    if invitation:
        selected = next((b for b in view["bids"] if b["id"] == job["selected_bid_id"]), None)
        view["active_invitation"] = {
            "bid_id": job["selected_bid_id"],
            "worker_name": (selected or {}).get("worker", {}).get("name") if selected else None,
            "expires_at": iso(job.get("selection_expires_at")),
        }

    if job.get("status") in (JobStatus.ASSIGNED, JobStatus.IN_PROGRESS, JobStatus.COMPLETED):
        accepted = next((b for b in view["bids"] if b["status"] == BidStatus.ACCEPTED), None)
        if accepted:
            view["assigned"] = {
                "bid_id": accepted["id"],
                "worker_name": accepted["worker"]["name"] if accepted.get("worker") else None,
                "final_amount": job.get("final_contract_amount", accepted["total_quotation"]),
                "visiting_charge": accepted["visiting_charge"],
                "project_quotation": accepted["project_quotation"],
                "accepted_at": accepted.get("responded_at"),
            }

    has_eligible_bid = any(b.get("status") == BidStatus.SUBMITTED for b in bids)
    status = job.get("status")
    view["awaiting_selection"] = status == JobStatus.BIDDING_CLOSED and not invitation and has_eligible_bid
    view["can_repost"] = not include_all and (
        status == JobStatus.NO_BIDS
        or (status == JobStatus.BIDDING_CLOSED and not invitation and not has_eligible_bid)
    )
    view["can_cancel"] = not include_all and status in (JobStatus.NO_BIDS, JobStatus.BIDDING_CLOSED) and not invitation
    return view


async def worker_view(job: Dict[str, Any], worker_id: str, now: datetime) -> Dict[str, Any]:
    view = job_summary(job, now)
    bid = await db.bids.find_one({"job_id": job["id"], "worker_id": worker_id}, {"_id": 0})
    ends = as_utc(job.get("bidding_ends_at"))
    view["can_bid"] = bool(
        not bid and job.get("status") == JobStatus.OPEN and (ends is None or ends > now)
    )
    view["my_bid"] = None
    view["invitation"] = None
    if bid:
        item = bid_view(bid)
        item["status_label"] = worker_bid_status_label(bid, job)
        view["my_bid"] = item
        if bid.get("status") == BidStatus.SELECTED:
            view["invitation"] = {
                "expires_at": iso(job.get("selection_expires_at") or bid.get("invitation_expires_at")),
                "is_active": active_invitation(job, now) and job.get("selected_bid_id") == bid["id"],
            }
        if bid.get("status") == BidStatus.ACCEPTED:
            view["final_amount"] = job.get("final_contract_amount", item["total_quotation"])
    return view


# =============================================================================
# ROUTES
# =============================================================================


@contract_router.get("/{job_id}/contract")
async def get_contract(job_id: str, current_user: User = Depends(get_current_user)):
    """Contract bidding state for the caller: the job owner, a worker or an admin."""
    job = await load_contract_job(job_id)
    now = utcnow()
    if current_user.role == UserRole.ADMIN:
        return await customer_view(job, now, include_all=True)
    if current_user.role == UserRole.CUSTOMER:
        if job["customer_id"] != current_user.id:
            raise HTTPException(status_code=403, detail="Access denied")
        return await customer_view(job, now)
    return await worker_view(job, current_user.id, now)


@contract_router.get("/{job_id}/bids")
async def get_job_bids(job_id: str, current_user: User = Depends(get_current_user)):
    """Bids for the job owner (live, also while bidding is open) or an admin.
    Workers and other customers never get this list."""
    job = await load_contract_job(job_id)
    if current_user.role != UserRole.ADMIN and job["customer_id"] != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied")
    is_admin = current_user.role == UserRole.ADMIN
    return (await customer_view(job, utcnow(), include_all=is_admin))["bids"]


@contract_router.post("/{job_id}/bid")
async def submit_bid(
    job_id: str,
    bid_input: ContractBidInput,
    current_user: User = Depends(require_worker_with_profile),
):
    """Submit the worker's one and only quotation for this job."""
    job = await db.jobs.find_one({"id": job_id}, {"_id": 0})
    if not job or job.get("status") == JobStatus.DRAFT:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.get("type") != JobType.CONTRACTUAL:
        raise HTTPException(status_code=400, detail="Can only bid on contractual jobs")
    job = await refresh_contract_job(job)

    if await db.bids.find_one({"job_id": job_id, "worker_id": current_user.id}, {"_id": 1}):
        raise HTTPException(
            status_code=409,
            detail="You have already submitted a bid for this job. Bids cannot be edited or resubmitted.",
        )

    now = utcnow()
    ends = as_utc(job.get("bidding_ends_at"))
    if job.get("status") != JobStatus.OPEN or (ends and ends <= now):
        raise HTTPException(status_code=400, detail="Bidding for this job has closed.")

    # Reserve the bid against the job atomically, so a bid can never slip in after
    # the deadline or after bidding was closed by another request
    reserve_filter: Dict[str, Any] = {"id": job_id, "status": JobStatus.OPEN}
    if ends:
        reserve_filter["bidding_ends_at"] = {"$gt": now}
    reserved = await db.jobs.find_one_and_update(
        reserve_filter, {"$inc": {"bids_count": 1}}, return_document=ReturnDocument.AFTER
    )
    if not reserved:
        raise HTTPException(status_code=400, detail="Bidding for this job has closed.")

    # Worked out and checked by ContractBidInput: total = visiting charge + project quotation
    total = bid_input.total_quotation
    bid = {
        "id": str(uuid.uuid4()),
        "job_id": job_id,
        "worker_id": current_user.id,
        "visiting_charge": bid_input.visiting_charge,
        "project_quotation": bid_input.project_quotation,
        "total_quotation": total,
        "estimated_completion_value": bid_input.estimated_completion_value,
        "estimated_completion_unit": bid_input.estimated_completion_unit,
        "work_description": mask_phone_numbers(bid_input.work_description),
        "additional_notes": mask_phone_numbers(bid_input.additional_notes) if bid_input.additional_notes else None,
        "material_responsibility": job.get("material_responsibility"),
        "bidding_round": job.get("bidding_round", 1),
        "status": BidStatus.SUBMITTED,
        "created_at": now,
        # Kept for older screens that read this field (bid_amount + visiting_charge = total)
        "bid_amount": bid_input.project_quotation,
        "message": "",
    }
    try:
        await db.bids.insert_one(dict(bid))
    except DuplicateKeyError:
        await db.jobs.update_one({"id": job_id}, {"$inc": {"bids_count": -1}})
        raise HTTPException(
            status_code=409,
            detail="You have already submitted a bid for this job. Bids cannot be edited or resubmitted.",
        )

    # The customer can hire before the deadline. If the selected worker accepted while
    # this bid was being saved, the job is already assigned: this bid was not selected.
    latest = await db.jobs.find_one({"id": job_id}, {"_id": 0, "status": 1})
    if (latest or {}).get("status") in (JobStatus.ASSIGNED, JobStatus.IN_PROGRESS, JobStatus.COMPLETED):
        await db.bids.update_one(
            {"id": bid["id"], "status": BidStatus.SUBMITTED},
            {"$set": {"status": BidStatus.NOT_SELECTED}},
        )
        bid["status"] = BidStatus.NOT_SELECTED
        reserved = {**reserved, **(latest or {})}

    await notify(
        current_user.id,
        ContractNotification.BID_SUBMITTED,
        "Bid submitted",
        f"Your quotation of {format_inr(total)} for '{job['title']}' was submitted. "
        "You will be notified when the customer makes a decision.",
        job,
        bid_id=bid["id"],
    )
    if reserved.get("bidding_ends_at"):
        await notify_bid_count(reserved, int(reserved.get("bids_count") or 0))

    view = bid_view(bid)
    view["status_label"] = worker_bid_status_label(bid, reserved)
    return view


async def _own_job(job_id: str, current_user: User) -> Dict[str, Any]:
    job = await load_contract_job(job_id)
    if job["customer_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@contract_router.post("/{job_id}/contract/select")
async def select_bid(
    job_id: str,
    payload: SelectBidInput,
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
):
    """The job owner selects a bid; the worker then has 3 hours to accept.
    Allowed as soon as an eligible bid exists, also before the bidding deadline."""
    job = await _own_job(job_id, current_user)  # also closes bidding if the deadline has passed
    now = utcnow()
    ends = as_utc(job.get("bidding_ends_at"))
    if job.get("status") not in SELECTABLE_STATUSES:
        raise HTTPException(status_code=400, detail="This job is no longer accepting a worker selection.")
    if active_invitation(job):
        raise HTTPException(
            status_code=409,
            detail="Another worker is still deciding. You can select someone else if they decline or do not respond.",
        )

    bid = await db.bids.find_one({"id": payload.bid_id, "job_id": job_id}, {"_id": 0})
    if not bid:
        raise HTTPException(status_code=404, detail="Bid not found")
    if bid.get("status") != BidStatus.SUBMITTED:
        raise HTTPException(status_code=400, detail="This bid can no longer be selected.")

    expires = now + ACCEPTANCE_WINDOW
    selection = {
        "selected_bid_id": bid["id"],
        "selected_worker_id": bid["worker_id"],
        "selection_expires_at": expires,
        "selected_at": now,
    }
    if not ends:
        # Jobs posted before bidding deadlines existed stop taking bids once someone is
        # selected, as they always did
        selection["status"] = JobStatus.BIDDING_CLOSED
    # Claim the selection slot atomically: only one active invitation per job, so two
    # simultaneous hire requests can never invite two workers. A job whose bidding is
    # still running stays open for new bids until its deadline or until the selected
    # worker accepts.
    selected_job = await db.jobs.find_one_and_update(
        {
            "id": job_id,
            "customer_id": current_user.id,
            "selected_bid_id": None,
            "status": {"$in": list(SELECTABLE_STATUSES)},
        },
        {"$set": selection},
        return_document=ReturnDocument.AFTER,
    )
    if not selected_job:
        raise HTTPException(status_code=409, detail="This job changed. Refresh and try again.")

    claimed_bid = await db.bids.update_one(
        {"id": bid["id"], "status": BidStatus.SUBMITTED},
        {"$set": {"status": BidStatus.SELECTED, "selected_at": now, "invitation_expires_at": expires}},
    )
    if claimed_bid.modified_count == 0:
        await db.jobs.update_one(
            {"id": job_id, "selected_bid_id": bid["id"]},
            {"$set": {"selected_bid_id": None, "selected_worker_id": None, "selection_expires_at": None}},
        )
        raise HTTPException(status_code=409, detail="This bid can no longer be selected.")

    # Workers whose invitation expired earlier learn that someone else was selected
    expired_bids = await db.bids.find(
        {"job_id": job_id, "status": BidStatus.EXPIRED, "replacement_notified": {"$ne": True}},
        {"_id": 0, "id": 1, "worker_id": 1},
    ).to_list(length=None)
    for expired_bid in expired_bids:
        flagged = await db.bids.update_one(
            {"id": expired_bid["id"], "replacement_notified": {"$ne": True}},
            {"$set": {"replacement_notified": True}},
        )
        if flagged.modified_count:
            await notify(
                expired_bid["worker_id"],
                ContractNotification.NOT_SELECTED,
                "Another worker was selected",
                f"Your invitation for '{job['title']}' expired because no response was received "
                "within 3 hours, so the customer selected another worker.",
                job,
                bid_id=expired_bid["id"],
            )

    await notify(
        bid["worker_id"],
        ContractNotification.INVITATION,
        "You have been selected!",
        f"The customer selected your quotation of {format_inr(bid_total_quotation(bid))} for '{job['title']}'. "
        f"Accept or decline by {format_ist(expires)} (3 hours).",
        job,
        bid_id=bid["id"],
        expires_at=iso(expires),
    )
    return {"message": "Worker selected. They have 3 hours to accept.", "expires_at": iso(expires)}


async def _my_selected_bid(job_id: str, worker_id: str) -> Dict[str, Any]:
    bid = await db.bids.find_one({"job_id": job_id, "worker_id": worker_id}, {"_id": 0})
    if not bid:
        raise HTTPException(status_code=404, detail="You have not bid on this job")
    return bid


def _invitation_error(bid: Optional[Dict[str, Any]], job: Dict[str, Any]) -> HTTPException:
    status = (bid or {}).get("status")
    if status == BidStatus.EXPIRED:
        detail = "This invitation has expired because it was not accepted within 3 hours."
    elif status == BidStatus.ACCEPTED:
        detail = "You have already accepted this job."
    elif status == BidStatus.DECLINED:
        detail = "You have already declined this invitation."
    elif job.get("status") in (JobStatus.ASSIGNED, JobStatus.IN_PROGRESS, JobStatus.COMPLETED):
        detail = "This job has already been assigned."
    else:
        detail = "You do not have an active invitation for this job."
    return HTTPException(status_code=409, detail=detail)


@contract_router.post("/{job_id}/contract/accept")
async def accept_invitation(
    job_id: str, current_user: User = Depends(require_worker_with_profile)
):
    """The selected worker accepts within the 3-hour window; the job is assigned."""
    job = await load_contract_job(job_id)
    bid = await _my_selected_bid(job_id, current_user.id)
    now = utcnow()
    total = bid_total_quotation(bid)

    # Only the currently selected worker, only before the window ends, only once.
    # Accepting while bidding is still open assigns the job and ends bidding.
    assigned_job = await db.jobs.find_one_and_update(
        {
            "id": job_id,
            "status": {"$in": list(SELECTABLE_STATUSES)},
            "selected_bid_id": bid["id"],
            "selected_worker_id": current_user.id,
            "selection_expires_at": {"$gt": now},
        },
        {
            "$set": {
                "status": JobStatus.ASSIGNED,
                "accepted_bid_id": bid["id"],
                "assigned_worker_id": current_user.id,
                "final_contract_amount": total,
                "contract_accepted_at": now,
                "selection_expires_at": None,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if not assigned_job:
        fresh_bid = await db.bids.find_one({"id": bid["id"]}, {"_id": 0})
        raise _invitation_error(fresh_bid, await refresh_contract_job(job))

    await db.bids.update_one(
        {"id": bid["id"]}, {"$set": {"status": BidStatus.ACCEPTED, "responded_at": now}}
    )
    # Hired before the deadline: bidding ended now (no more bids reach an assigned job)
    await db.jobs.update_one(
        {"id": job_id, "bidding_closed_at": None}, {"$set": {"bidding_closed_at": now}}
    )
    others = await db.bids.find(
        {"job_id": job_id, "status": BidStatus.SUBMITTED, "id": {"$ne": bid["id"]}},
        {"_id": 0, "id": 1, "worker_id": 1},
    ).to_list(length=None)
    if others:
        await db.bids.update_many(
            {"job_id": job_id, "status": BidStatus.SUBMITTED, "id": {"$ne": bid["id"]}},
            {"$set": {"status": BidStatus.NOT_SELECTED}},
        )

    assignment = Assignment(job_id=job_id, worker_id=current_user.id, final_amount=total)
    await db.assignments.replace_one({"job_id": job_id}, assignment.model_dump(), upsert=True)

    amount = format_inr(total)
    await notify(
        assigned_job["customer_id"],
        ContractNotification.ACCEPTED,
        "Worker accepted – job assigned",
        f"{current_user.name} accepted '{job['title']}' for {amount}. The job is now assigned; "
        "you can message the worker from the job page.",
        job,
        bid_id=bid["id"],
        amount=total,
    )
    await notify(
        current_user.id,
        ContractNotification.ASSIGNED,
        "Job Assigned to You!",
        f"You are assigned to '{job['title']}' for {amount}.",
        job,
        bid_id=bid["id"],
        assignment_id=assignment.id,
        amount=total,
    )
    for other in others:
        await notify(
            other["worker_id"],
            ContractNotification.NOT_SELECTED,
            "Another worker was selected",
            f"The customer selected another worker for '{job['title']}'. Thank you for your quotation.",
            job,
            bid_id=other["id"],
        )
    return {"message": "Job accepted", "assignment_id": assignment.id, "final_amount": total}


@contract_router.post("/{job_id}/contract/decline")
async def decline_invitation(
    job_id: str, current_user: User = Depends(require_worker_with_profile)
):
    job = await load_contract_job(job_id)
    bid = await _my_selected_bid(job_id, current_user.id)
    now = utcnow()
    released = await db.jobs.find_one_and_update(
        {
            "id": job_id,
            "status": {"$in": list(SELECTABLE_STATUSES)},
            "selected_bid_id": bid["id"],
            "selected_worker_id": current_user.id,
            "selection_expires_at": {"$gt": now},
        },
        {"$set": {"selected_bid_id": None, "selected_worker_id": None, "selection_expires_at": None}},
        return_document=ReturnDocument.AFTER,
    )
    if not released:
        fresh_bid = await db.bids.find_one({"id": bid["id"]}, {"_id": 0})
        raise _invitation_error(fresh_bid, await refresh_contract_job(job))

    await db.bids.update_one(
        {"id": bid["id"], "status": BidStatus.SELECTED},
        {"$set": {"status": BidStatus.DECLINED, "responded_at": now}},
    )
    await notify(
        job["customer_id"],
        ContractNotification.DECLINED,
        "Selected worker declined",
        f"{current_user.name} declined '{job['title']}'. You can now select another bidder.",
        job,
        bid_id=bid["id"],
    )
    return {"message": "Invitation declined"}


@contract_router.post("/{job_id}/contract/repost")
async def repost_contract_job(
    job_id: str,
    payload: RepostInput,
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
):
    """Open bidding again with a new duration (no bids, or no eligible bids left)."""
    job = await _own_job(job_id, current_user)
    status = job.get("status")
    eligible = await db.bids.find_one(
        {"job_id": job_id, "status": BidStatus.SUBMITTED}, {"_id": 1}
    )
    allowed = status == JobStatus.NO_BIDS or (
        status == JobStatus.BIDDING_CLOSED and not active_invitation(job) and not eligible
    )
    if not allowed:
        raise HTTPException(
            status_code=400,
            detail="You can repost only when no bids were received or no bidders are left to select.",
        )

    now = utcnow()
    ends = now + timedelta(hours=payload.bidding_duration_hours)
    reopened = await db.jobs.find_one_and_update(
        {
            "id": job_id,
            "status": {"$in": [JobStatus.NO_BIDS, JobStatus.BIDDING_CLOSED]},
            "selected_bid_id": None,
        },
        {
            "$set": {
                "status": JobStatus.OPEN,
                "bidding_duration_hours": payload.bidding_duration_hours,
                "bidding_started_at": now,
                "bidding_ends_at": ends,
                "bidding_closed_at": None,
                "bids_count": 0,
            },
            "$inc": {"bidding_round": 1},
        },
        return_document=ReturnDocument.AFTER,
    )
    if not reopened:
        raise HTTPException(status_code=409, detail="This job changed. Refresh and try again.")
    reopened.pop("_id", None)

    await notify_nearby_workers(Job(**reopened))
    await notify(
        current_user.id,
        ContractNotification.POSTED,
        "Contractual job reposted",
        f"'{job['title']}' is open for bids again until {format_ist(ends)}.",
        reopened,
    )
    return {"message": "Job reposted", "bidding_ends_at": iso(ends)}


@contract_router.post("/{job_id}/contract/cancel")
async def cancel_contract_job(
    job_id: str, current_user: User = Depends(require_role(UserRole.CUSTOMER))
):
    job = await _own_job(job_id, current_user)
    if active_invitation(job):
        raise HTTPException(
            status_code=409, detail="A selected worker is still deciding. Try again after they respond."
        )
    cancelled = await db.jobs.find_one_and_update(
        {
            "id": job_id,
            "status": {"$in": [JobStatus.NO_BIDS, JobStatus.BIDDING_CLOSED]},
            "selected_bid_id": None,
        },
        {"$set": {"status": JobStatus.CANCELLED, "cancelled_at": utcnow()}},
        return_document=ReturnDocument.AFTER,
    )
    if not cancelled:
        raise HTTPException(status_code=400, detail="This job can no longer be cancelled here.")
    return {"message": "Job cancelled"}
