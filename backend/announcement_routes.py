"""Announcements: created by admins, read by customers and workers.

One notification record per recipient (the existing `notifications` collection) is also the
announcement's recipient and read record:
  - `is_read`   the bell's read state, as for every other notification
  - `opened_at` when the user opened the announcement itself (this is what read statistics use)
Its id is derived from the announcement and the user, so publishing twice, a retry or a repeated
request can never notify the same person twice.

Scheduled announcements are published by a small background task (the same approach as the
contractual bidding deadlines), so nobody needs to have the app open.
"""
import asyncio
import logging
import os
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field, field_validator
from pymongo import ReturnDocument
from pymongo.errors import BulkWriteError, DuplicateKeyError

from admin_models import Announcement
from admin_routes import admin_account_filter, require_admin_role
from server import (
    UPLOAD_DIR,
    Notification,
    User,
    UserRole,
    as_utc,
    db,
    get_current_user,
    upload_file,
)

logger = logging.getLogger(__name__)

admin_announcements_router = APIRouter(prefix="/api/admin/announcements", tags=["admin_announcements"])
announcements_router = APIRouter(prefix="/api/announcements", tags=["announcements"])

MAX_IMAGES = 2
MAX_TITLE = 150
MAX_DESCRIPTION = 5000
EXCERPT_LENGTH = 160
NOTIFICATION_TYPE = "announcement"
IMAGE_KIND = "announcement_image"
IMAGE_URL_RE = re.compile(r"^/uploads/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$")
NOTIFY_BATCH = 500
DUPLICATE_KEY = 11000  # MongoDB error code
SWEEP_INTERVAL_SECONDS = int(os.environ.get("ANNOUNCEMENT_SWEEP_INTERVAL_SECONDS", "15"))
UNAVAILABLE = "This announcement is no longer available."

Audience = Literal["all", "customers", "workers"]
Priority = Literal["normal", "important", "urgent"]


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# =============================================================================
# REQUEST MODELS
# =============================================================================


class AnnouncementContent(BaseModel):
    title: str = Field(min_length=1, max_length=MAX_TITLE)
    description: str = Field(default="", max_length=MAX_DESCRIPTION)
    images: List[str] = []
    priority: Priority = "normal"
    expires_at: Optional[datetime] = None

    @field_validator("title", "description", mode="before")
    @classmethod
    def trim(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("images")
    @classmethod
    def at_most_two_images(cls, value: List[str]) -> List[str]:
        urls = list(dict.fromkeys(value))
        if len(urls) > MAX_IMAGES:
            raise ValueError(f"An announcement can have at most {MAX_IMAGES} images")
        for url in urls:
            if not IMAGE_URL_RE.match(url):
                raise ValueError("Images must be uploaded through the announcement form")
        return urls


class AnnouncementInput(AnnouncementContent):
    target_audience: Audience = "all"
    scheduled_at: Optional[datetime] = None
    # What to do with it: keep as a draft, publish now, or publish at scheduled_at
    action: Literal["draft", "publish", "schedule"] = "draft"
    # One id per filled-in form: sending the same new announcement again never creates a second one
    request_id: Optional[str] = Field(default=None, min_length=8, max_length=100)


class CorrectionInput(AnnouncementContent):
    """A correction to an announcement people have already received."""
    note: str = Field(min_length=1, max_length=300)


# =============================================================================
# STATUS, VALIDATION AND VIEWS
# =============================================================================


def current_status(doc: Dict[str, Any], now: Optional[datetime] = None) -> str:
    """Published announcements become 'expired' the moment their expiry time passes."""
    status = doc.get("status") or "draft"
    expires = as_utc(doc.get("expires_at"))
    if status == "published" and expires and expires <= (now or utcnow()):
        return "expired"
    return status


def status_filter(status: str, now: datetime) -> Dict[str, Any]:
    if status == "published":
        return {"status": "published", "$or": [{"expires_at": None}, {"expires_at": {"$gt": now}}]}
    if status == "expired":
        return {"$or": [{"status": "expired"}, {"status": "published", "expires_at": {"$lte": now}}]}
    return {"status": status}


def visible_filter(user: User) -> Dict[str, Any]:
    """What this account may see: live announcements for everyone or for its own role."""
    audience = "workers" if user.role == UserRole.WORKER else "customers"
    return {**status_filter("published", utcnow()), "target_audience": {"$in": ["all", audience]}}


def check_dates(action: str, scheduled_at: Optional[datetime], expires_at: Optional[datetime]) -> None:
    """Publication and expiry must make sense for what is about to happen. Drafts may be incomplete."""
    now = utcnow()
    scheduled, expires = as_utc(scheduled_at), as_utc(expires_at)
    if action == "draft":
        return
    if action == "schedule":
        if not scheduled:
            raise HTTPException(status_code=400, detail="Choose the date and time to publish this announcement.")
        if scheduled <= now:
            raise HTTPException(status_code=400, detail="The publication time must be in the future.")
    if expires:
        if expires <= now:
            raise HTTPException(status_code=400, detail="The expiry time must be in the future.")
        if action == "schedule" and expires <= scheduled:
            raise HTTPException(status_code=400, detail="The expiry time must be after the publication time.")


def check_complete(title: Optional[str], description: Optional[str]) -> None:
    if not (title or "").strip() or not (description or "").strip():
        raise HTTPException(status_code=400, detail="Add a title and a description before publishing.")


async def check_images(urls: List[str]) -> None:
    for url in urls:
        uploaded = await db.media_uploads.find_one({"url": url, "kind": IMAGE_KIND}, {"_id": 1})
        if not uploaded or not (UPLOAD_DIR / url.rsplit("/", 1)[1]).is_file():
            raise HTTPException(status_code=400, detail="An attached image was not found. Please upload it again.")


async def remove_unused_images(urls: List[str]) -> None:
    """Delete announcement images that no announcement (or kept earlier version) uses any more."""
    for url in set(urls):
        record = await db.media_uploads.find_one({"url": url, "kind": IMAGE_KIND})
        if not record:
            continue
        if await db.announcements.find_one({"$or": [{"images": url}, {"revisions.images": url}]}, {"_id": 1}):
            continue
        (UPLOAD_DIR / record["filename"]).unlink(missing_ok=True)
        await db.media_uploads.delete_one({"url": url, "kind": IMAGE_KIND})


async def get_or_404(announcement_id: str) -> Dict[str, Any]:
    doc = await db.announcements.find_one({"id": announcement_id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Announcement not found")
    return doc


async def read_stats(announcement_id: str) -> Dict[str, Any]:
    """Counted from the recipients' own records."""
    recipients = {"type": NOTIFICATION_TYPE, "data.announcement_id": announcement_id}
    total = await db.notifications.count_documents(recipients)
    read = await db.notifications.count_documents({**recipients, "opened_at": {"$ne": None}})
    return {
        "total_recipients": total,
        "read_count": read,
        "unread_count": total - read,
        "read_percentage": round(read * 100 / total, 1) if total else 0.0,
    }


async def admin_view(doc: Dict[str, Any], admin_names: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    status = current_status(doc)
    if admin_names is None:
        admin_names = await names_of([doc])
    return {
        "id": doc["id"],
        "title": doc.get("title") or "",
        "description": doc.get("description") or "",
        "images": doc.get("images") or [],
        "target_audience": doc.get("target_audience") or "all",
        "priority": doc.get("priority") or "normal",
        "status": status,
        "scheduled_at": as_utc(doc.get("scheduled_at")),
        "published_at": as_utc(doc.get("published_at")),
        "expires_at": as_utc(doc.get("expires_at")),
        "archived_at": as_utc(doc.get("archived_at")),
        "corrected_at": as_utc(doc.get("corrected_at")),
        "created_at": as_utc(doc.get("created_at")),
        "updated_at": as_utc(doc.get("updated_at")),
        "created_by_name": admin_names.get(doc.get("created_by")) or "Admin",
        "revisions": [
            {**r, "replaced_at": as_utc(r.get("replaced_at")), "expires_at": as_utc(r.get("expires_at")),
             "replaced_by_name": admin_names.get(r.get("replaced_by")) or "Admin"}
            for r in reversed(doc.get("revisions") or [])
        ],
        "stats": await read_stats(doc["id"]) if doc.get("published_at") else None,
    }


async def names_of(docs: List[Dict[str, Any]]) -> Dict[str, str]:
    ids = {d.get("created_by") for d in docs}
    ids |= {r.get("replaced_by") for d in docs for r in d.get("revisions") or []}
    users = await db.users.find(
        {"id": {"$in": [i for i in ids if i]}}, {"_id": 0, "id": 1, "name": 1}
    ).to_list(length=None)
    return {u["id"]: u.get("name") for u in users}


def excerpt(text: str) -> str:
    text = " ".join((text or "").split())
    if len(text) <= EXCERPT_LENGTH:
        return text
    return text[:EXCERPT_LENGTH].rsplit(" ", 1)[0].rstrip(" ,.;:") + "…"


def user_view(doc: Dict[str, Any], is_read: bool, full: bool = False) -> Dict[str, Any]:
    """Only what customers and workers need; drafts, history and statistics stay with admins."""
    images = doc.get("images") or []
    view = {
        "id": doc["id"],
        "title": doc["title"],
        "excerpt": excerpt(doc.get("description")),
        "thumbnail": images[0] if images else None,
        "image_count": len(images),
        "priority": doc.get("priority") or "normal",
        "published_at": as_utc(doc.get("published_at")),
        "corrected_at": as_utc(doc.get("corrected_at")),
        "is_read": is_read,
    }
    if full:
        view["description"] = doc.get("description") or ""
        view["images"] = images
    return view


# =============================================================================
# PUBLISHING AND NOTIFICATIONS
# =============================================================================


def recipient_id(announcement_id: str, user_id: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"sanyuth:announcement:{announcement_id}:{user_id}"))


def recipient_record(doc: Dict[str, Any], user_id: str) -> Dict[str, Any]:
    """An ordinary notification, keyed so that each person can have only one per announcement."""
    notification = Notification(
        id=recipient_id(doc["id"], user_id),
        user_id=user_id,
        type=NOTIFICATION_TYPE,
        title=doc["title"],
        message=excerpt(doc.get("description")),
        data={"announcement_id": doc["id"], "priority": doc.get("priority") or "normal"},
        created_at=as_utc(doc["published_at"]),
    )
    return {"_id": notification.id, **notification.model_dump(), "opened_at": None}


def audience_filter(audience: str) -> Dict[str, Any]:
    """Customer and/or worker accounts that can sign in. Admin accounts never receive announcements."""
    conditions: List[Dict[str, Any]] = [
        {"$nor": [admin_account_filter()]},
        {"status": {"$ne": "suspended"}},
    ]
    if audience == "workers":
        conditions.append({"role": UserRole.WORKER})
    elif audience == "customers":
        conditions.append({"role": {"$ne": UserRole.WORKER}})
    return {"$and": conditions}


async def deliver(doc: Dict[str, Any]) -> None:
    """Notify everyone in the audience. Safe to repeat: existing records are left as they are."""
    users = await db.users.find(audience_filter(doc["target_audience"]), {"_id": 0, "id": 1}).to_list(length=None)
    for start in range(0, len(users), NOTIFY_BATCH):
        records = [recipient_record(doc, u["id"]) for u in users[start:start + NOTIFY_BATCH]]
        existing = {
            r["_id"]
            for r in await db.notifications.find(
                {"_id": {"$in": [r["_id"] for r in records]}}, {"_id": 1}
            ).to_list(length=None)
        }
        missing = [r for r in records if r["_id"] not in existing]
        if missing:
            try:
                await db.notifications.insert_many(missing, ordered=False)
            except BulkWriteError as exc:
                # Added in the meantime by another attempt: the unique id kept it to one
                if any(e.get("code") != DUPLICATE_KEY for e in exc.details.get("writeErrors", [])):
                    raise
    await db.announcements.update_one({"id": doc["id"]}, {"$set": {"notified_at": utcnow()}})


async def publish_now(announcement_id: str, only_if: Dict[str, Any], **changes: Any) -> Optional[Dict[str, Any]]:
    """Publish once. Of several simultaneous attempts only one matches `only_if` and goes ahead."""
    now = utcnow()
    doc = await db.announcements.find_one_and_update(
        {"id": announcement_id, **only_if},
        {"$set": {"status": "published", "published_at": now, "updated_at": now, "notified_at": None, **changes}},
        return_document=ReturnDocument.AFTER,
    )
    if doc:
        await deliver(doc)
    return doc


async def process_due_announcements() -> int:
    """Publish scheduled announcements whose time has come, and finish any interrupted delivery."""
    now = utcnow()
    published = 0
    due = await db.announcements.find(
        {"status": "scheduled", "scheduled_at": {"$lte": now}}, {"_id": 0}
    ).to_list(length=100)
    for doc in due:
        try:
            expires = as_utc(doc.get("expires_at"))
            if expires and expires <= now:
                # The server was not running for the whole time it should have been visible
                await db.announcements.update_one(
                    {"id": doc["id"], "status": "scheduled"}, {"$set": {"status": "expired", "updated_at": now}}
                )
            elif await publish_now(doc["id"], {"status": "scheduled", "scheduled_at": {"$lte": now}}):
                published += 1
        except Exception as exc:  # one bad record must not block the others
            logger.warning(f"Could not publish scheduled announcement {doc.get('id')}: {exc}")

    unfinished = await db.announcements.find(
        {**status_filter("published", now), "notified_at": None}, {"_id": 0}
    ).to_list(length=100)
    for doc in unfinished:
        if doc.get("published_at"):
            try:
                await deliver(doc)
            except Exception as exc:
                logger.warning(f"Could not finish notifying for announcement {doc.get('id')}: {exc}")
    return published


_last_request_sweep = 0.0
_task: Optional[asyncio.Task] = None


async def maybe_process_due_announcements() -> None:
    """Throttled check run from request handling, for hosts without a background task."""
    global _last_request_sweep
    if SWEEP_INTERVAL_SECONDS <= 0 or time.monotonic() - _last_request_sweep < SWEEP_INTERVAL_SECONDS:
        return
    _last_request_sweep = time.monotonic()
    try:
        await process_due_announcements()
    except Exception as exc:
        logger.warning(f"Announcement check failed: {exc}")


async def _scheduler_loop() -> None:
    while True:
        try:
            await process_due_announcements()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(f"Announcement check failed: {exc}")
        await asyncio.sleep(SWEEP_INTERVAL_SECONDS)


def start_announcement_scheduler() -> None:
    global _task
    if SWEEP_INTERVAL_SECONDS > 0 and (_task is None or _task.done()):
        _task = asyncio.get_running_loop().create_task(_scheduler_loop())


async def stop_announcement_scheduler() -> None:
    global _task
    task, _task = _task, None
    if task and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass


# =============================================================================
# ADMIN ROUTES
# =============================================================================


@admin_announcements_router.post("/images")
async def upload_announcement_image(
    file: UploadFile = File(...), current_user: User = Depends(require_admin_role())
):
    """Upload one image, with the same checks and storage as every other image in the app."""
    result = await upload_file(file=file, current_user=current_user)
    await db.media_uploads.insert_one({
        "id": str(uuid.uuid4()),
        "url": result["url"],
        "filename": result["filename"],
        "owner_id": current_user.id,
        "kind": IMAGE_KIND,
        "created_at": utcnow(),
    })
    return result


@admin_announcements_router.delete("/images/{filename}")
async def delete_announcement_image(filename: str, current_user: User = Depends(require_admin_role())):
    """Remove an uploaded image that was taken off the form. Images still in use are kept."""
    url = f"/uploads/{filename}"
    if not await db.media_uploads.find_one({"url": url, "kind": IMAGE_KIND}, {"_id": 1}):
        raise HTTPException(status_code=404, detail="Image not found")
    await remove_unused_images([url])
    return {"message": "Image removed"}


@admin_announcements_router.get("")
async def list_announcements(
    status: Optional[Literal["draft", "scheduled", "published", "expired", "archived"]] = None,
    audience: Optional[Audience] = None,
    priority: Optional[Priority] = None,
    search: Optional[str] = Query(None, max_length=200),
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(require_admin_role()),
):
    """The management list, with the summary counts for the cards."""
    now = utcnow()
    conditions: List[Dict[str, Any]] = []
    if status:
        conditions.append(status_filter(status, now))
    if audience:
        conditions.append({"target_audience": audience})
    if priority:
        conditions.append({"priority": priority})
    if search and search.strip():
        pattern = {"$regex": re.escape(search.strip()), "$options": "i"}
        conditions.append({"$or": [{"title": pattern}, {"description": pattern}]})
    query: Dict[str, Any] = {"$and": conditions} if conditions else {}

    docs = (
        await db.announcements.find(query, {"_id": 0})
        .sort([("updated_at", -1), ("id", 1)])
        .skip(skip)
        .limit(limit)
        .to_list(length=None)
    )
    names = await names_of(docs)
    count = db.announcements.count_documents
    return {
        "announcements": [await admin_view(d, names) for d in docs],
        "total": await count(query),
        "summary": {
            "total": await count({}),
            "published": await count(status_filter("published", now)),
            "scheduled": await count({"status": "scheduled"}),
            "draft": await count({"status": "draft"}),
        },
    }


@admin_announcements_router.post("")
async def create_announcement(data: AnnouncementInput, current_user: User = Depends(require_admin_role())):
    """Save a draft, schedule it, or publish it straight away."""
    if data.action != "draft":
        check_complete(data.title, data.description)
    check_dates(data.action, data.scheduled_at, data.expires_at)
    await check_images(data.images)

    announcement = Announcement(
        **data.model_dump(exclude={"action", "scheduled_at", "request_id"}),
        scheduled_at=None if data.action == "publish" else data.scheduled_at,
        status="scheduled" if data.action == "schedule" else "draft",
        created_by=current_user.id,
    )
    key = data.request_id or announcement.id
    announcement_id = announcement.id
    try:
        await db.announcements.insert_one({"_id": key, **announcement.model_dump()})
    except DuplicateKeyError:
        announcement_id = (await db.announcements.find_one({"_id": key}))["id"]
    else:
        if data.action == "publish":
            await publish_now(announcement_id, {"status": "draft"})

    done = {"draft": "Draft saved", "schedule": "Announcement scheduled", "publish": "Announcement published"}
    view = await admin_view(await get_or_404(announcement_id))
    return {"message": done[data.action], "announcement": view}


@admin_announcements_router.get("/{announcement_id}")
async def get_announcement(announcement_id: str, current_user: User = Depends(require_admin_role())):
    return await admin_view(await get_or_404(announcement_id))


@admin_announcements_router.put("/{announcement_id}")
async def edit_announcement(
    announcement_id: str, data: AnnouncementInput, current_user: User = Depends(require_admin_role())
):
    """Edit a draft or a scheduled announcement that has not gone out yet."""
    doc = await get_or_404(announcement_id)
    if doc.get("status") not in ("draft", "scheduled"):
        raise HTTPException(
            status_code=409, detail="This announcement has already been published. Use a correction instead."
        )
    if data.action != "draft":
        check_complete(data.title, data.description)
    check_dates(data.action, data.scheduled_at, data.expires_at)
    await check_images(data.images)

    changes = {
        **data.model_dump(exclude={"action", "request_id"}),
        "status": "scheduled" if data.action == "schedule" else "draft",
        "updated_at": utcnow(),
    }
    if data.action == "publish":
        changes["scheduled_at"] = None
    # Still unpublished at the moment of saving (the scheduler may have just published it)
    result = await db.announcements.update_one(
        {"id": announcement_id, "status": {"$in": ["draft", "scheduled"]}}, {"$set": changes}
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=409, detail="This announcement was just published and can no longer be edited.")
    if data.action == "publish":
        await publish_now(announcement_id, {"status": "draft"})
    await remove_unused_images([u for u in doc.get("images") or [] if u not in data.images])

    done = {"draft": "Draft saved", "schedule": "Announcement scheduled", "publish": "Announcement published"}
    return {"message": done[data.action], "announcement": await admin_view(await get_or_404(announcement_id))}


@admin_announcements_router.post("/{announcement_id}/publish")
async def publish_announcement(announcement_id: str, current_user: User = Depends(require_admin_role())):
    """Publish a draft (or a scheduled announcement) now."""
    doc = await get_or_404(announcement_id)
    if doc.get("status") not in ("draft", "scheduled"):
        raise HTTPException(status_code=409, detail="This announcement has already been published.")
    check_complete(doc.get("title"), doc.get("description"))
    check_dates("publish", None, doc.get("expires_at"))
    if not await publish_now(announcement_id, {"status": {"$in": ["draft", "scheduled"]}}, scheduled_at=None):
        raise HTTPException(status_code=409, detail="This announcement has already been published.")
    return {"message": "Announcement published", "announcement": await admin_view(await get_or_404(announcement_id))}


@admin_announcements_router.post("/{announcement_id}/cancel-schedule")
async def cancel_schedule(announcement_id: str, current_user: User = Depends(require_admin_role())):
    """Stop a scheduled announcement from going out. It is kept as a draft."""
    await get_or_404(announcement_id)
    result = await db.announcements.update_one(
        {"id": announcement_id, "status": "scheduled"},
        {"$set": {"status": "draft", "scheduled_at": None, "updated_at": utcnow()}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=409, detail="This announcement is not scheduled any more.")
    return {
        "message": "Schedule cancelled. The announcement is now a draft.",
        "announcement": await admin_view(await get_or_404(announcement_id)),
    }


@admin_announcements_router.post("/{announcement_id}/correct")
async def correct_announcement(
    announcement_id: str, data: CorrectionInput, current_user: User = Depends(require_admin_role())
):
    """Correct a published announcement. The earlier version is kept, readers see that it was
    updated, and nobody is notified again."""
    doc = await get_or_404(announcement_id)
    if current_status(doc) != "published":
        raise HTTPException(status_code=409, detail="Only a published announcement can be corrected.")
    check_complete(data.title, data.description)
    check_dates("publish", None, data.expires_at)
    await check_images(data.images)

    now = utcnow()
    earlier = {k: doc.get(k) for k in ("title", "description", "images", "priority", "expires_at")}
    result = await db.announcements.update_one(
        {"id": announcement_id, "status": "published", "updated_at": doc.get("updated_at")},
        {
            "$set": {**data.model_dump(exclude={"note"}), "corrected_at": now, "updated_at": now},
            "$push": {"revisions": {**earlier, "note": data.note, "replaced_at": now, "replaced_by": current_user.id}},
        },
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=409, detail="This announcement changed in the meantime. Please reopen it.")
    # Keep the text in the bell in step; read states and dates stay as they are
    await db.notifications.update_many(
        {"type": NOTIFICATION_TYPE, "data.announcement_id": announcement_id},
        {"$set": {"title": data.title, "message": excerpt(data.description), "data.priority": data.priority}},
    )
    return {"message": "Correction published", "announcement": await admin_view(await get_or_404(announcement_id))}


@admin_announcements_router.post("/{announcement_id}/archive")
async def archive_announcement(announcement_id: str, current_user: User = Depends(require_admin_role())):
    """Take a published or expired announcement out of users' lists, keeping its record and statistics."""
    await get_or_404(announcement_id)
    now = utcnow()
    result = await db.announcements.update_one(
        {"id": announcement_id, "status": {"$in": ["published", "expired"]}},
        {"$set": {"status": "archived", "archived_at": now, "updated_at": now}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=409, detail="Only published or expired announcements can be archived.")
    return {"message": "Announcement archived", "announcement": await admin_view(await get_or_404(announcement_id))}


@admin_announcements_router.delete("/{announcement_id}")
async def delete_draft(announcement_id: str, current_user: User = Depends(require_admin_role())):
    """Delete a draft nobody has received. Anything that went out is archived instead."""
    doc = await get_or_404(announcement_id)
    result = await db.announcements.delete_one({"id": announcement_id, "status": "draft", "published_at": None})
    if result.deleted_count == 0:
        raise HTTPException(status_code=409, detail="Only drafts can be deleted. Archive this announcement instead.")
    await remove_unused_images(doc.get("images") or [])
    return {"message": "Draft deleted"}


# =============================================================================
# CUSTOMER AND WORKER ROUTES
# =============================================================================


async def require_reader(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role not in (UserRole.CUSTOMER, UserRole.WORKER):
        raise HTTPException(status_code=403, detail="Announcements are shown to customers and workers.")
    return current_user


async def opened_ids(user_id: str, announcement_ids: List[str]) -> set:
    keys = {recipient_id(a, user_id): a for a in announcement_ids}
    records = await db.notifications.find(
        {"_id": {"$in": list(keys)}, "opened_at": {"$ne": None}}, {"_id": 1}
    ).to_list(length=None)
    return {keys[r["_id"]] for r in records}


async def visible_or_404(announcement_id: str, user: User) -> Dict[str, Any]:
    """Another audience's announcement looks exactly like one that does not exist."""
    doc = await db.announcements.find_one({**visible_filter(user), "id": announcement_id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=404, detail=UNAVAILABLE)
    return doc


@announcements_router.get("")
async def my_announcements(
    limit: int = Query(20, ge=1, le=50),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(require_reader),
):
    """Live announcements for the signed-in customer or worker, newest first."""
    query = visible_filter(current_user)
    docs = (
        await db.announcements.find(query, {"_id": 0})
        .sort([("published_at", -1), ("id", 1)])
        .skip(skip)
        .limit(limit)
        .to_list(length=None)
    )
    opened = await opened_ids(current_user.id, [d["id"] for d in docs])
    return {
        "announcements": [user_view(d, d["id"] in opened) for d in docs],
        "total": await db.announcements.count_documents(query),
    }


@announcements_router.get("/{announcement_id}")
async def announcement_detail(announcement_id: str, current_user: User = Depends(require_reader)):
    doc = await visible_or_404(announcement_id, current_user)
    opened = await opened_ids(current_user.id, [announcement_id])
    return user_view(doc, announcement_id in opened, full=True)


@announcements_router.put("/{announcement_id}/read")
async def mark_announcement_read(announcement_id: str, current_user: User = Depends(require_reader)):
    """Opening an announcement marks both it and its notification as read."""
    doc = await visible_or_404(announcement_id, current_user)
    # Someone who joined after it was published has no record yet: opening it creates one
    record = recipient_record(doc, current_user.id)
    record.pop("is_read")
    await db.notifications.update_one(
        {"_id": record["_id"]}, {"$set": {"is_read": True}, "$setOnInsert": record}, upsert=True
    )
    await db.notifications.update_one(
        {"_id": record["_id"], "opened_at": None}, {"$set": {"opened_at": utcnow()}}
    )
    return {"status": "marked_as_read"}
