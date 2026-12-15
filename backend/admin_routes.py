# Admin Portal Routes for Shidhaan Marketplace
import logging
import re
from datetime import datetime, timezone, timedelta
from typing import List, Optional, Dict, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status, Query
from pydantic import BaseModel, Field, ValidationError

from admin_models import (
    AdminRole,
    AdminDashboardStats,
    Dispute,
    DisputeAction,
    KYCVerification,
    PlatformConfig,
    UserStrike,
)

logger = logging.getLogger(__name__)

admin_router = APIRouter(prefix="/admin", tags=["admin"])

from server import get_current_user, User, UserRole, db, is_authorized_admin_email, AUTHORIZED_ADMIN_EMAILS
from contract_bidding_routes import worker_display_details
from customer_profile_routes import phone_is_placeholder, to_profile


# Payments that count as platform revenue
REVENUE_PAYMENT_STATUSES = ["succeeded", "recorded_cod"]
# Active strikes at which a user is suspended automatically
MAX_ACTIVE_STRIKES = 3


# Admin role validation
def require_admin_role(min_role: AdminRole = AdminRole.SUPPORT_STAFF):
    async def role_checker(current_user: User = Depends(get_current_user)):
        if current_user.role != UserRole.ADMIN:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Admin access required"
            )

        # In production, check specific admin role levels
        # For now, any admin can access
        return current_user
    return role_checker


def clean(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Drop MongoDB's ObjectId so the document can be serialized to JSON."""
    doc.pop("_id", None)
    return doc


async def get_user_or_404(user_id: str) -> Dict[str, Any]:
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user


# The demo admin account is an admin by its phone number (see server.issue_token)
DEMO_ADMIN_PHONE = "9876543212"
# Authorized admin accounts created automatically get a generated 98xxxxxxxx number
GENERATED_ADMIN_PHONE_RE = re.compile(r"^98[0-9]{8}$")
AUTO_SUSPEND_REASON = f"Automatically suspended after {MAX_ACTIVE_STRIKES} strikes"


def effective_role(doc: Dict[str, Any]) -> str:
    """The role the account actually gets when it signs in (same rules as server.issue_token)."""
    if is_authorized_admin_email(doc.get("email")) or doc.get("phone") == DEMO_ADMIN_PHONE:
        return UserRole.ADMIN
    role = str(doc.get("role") or "").strip().lower()
    return UserRole.WORKER if role == UserRole.WORKER else UserRole.CUSTOMER


def admin_account_filter() -> Dict[str, Any]:
    emails = "|".join(re.escape(e) for e in sorted(AUTHORIZED_ADMIN_EMAILS))
    return {"$or": [
        {"email": {"$regex": f"^({emails})$", "$options": "i"}},
        {"phone": DEMO_ADMIN_PHONE},
    ]}


def display_phone(doc: Dict[str, Any], role: str) -> Optional[str]:
    """The real mobile number, or None when the account only has a generated one."""
    phone = doc.get("phone")
    if role == UserRole.ADMIN:
        generated = str(doc.get("id", "")).startswith("admin-") and GENERATED_ADMIN_PHONE_RE.match(phone or "")
        return None if generated or not phone else phone
    return None if phone_is_placeholder(doc) else phone


async def strike_counts(user_ids: List[str]) -> Dict[str, int]:
    counts: Dict[str, int] = {}
    if not user_ids:
        return counts
    async for strike in db.user_strikes.find({"user_id": {"$in": user_ids}}, {"_id": 0, "user_id": 1}):
        counts[strike["user_id"]] = counts.get(strike["user_id"], 0) + 1
    return counts


# Request / response models
class AdminUserView(BaseModel):
    """One row of the User Management table."""
    id: str
    name: str = "User"
    email: Optional[str] = None
    phone: Optional[str] = None  # None when the account has no real mobile number
    role: str
    status: str = "active"
    profile_photo_url: Optional[str] = None
    verification_status: Optional[str] = None  # workers only
    is_verified: bool = False
    kyc_verified: bool = False
    rating_avg: float = 0.0
    reviews_count: int = 0
    strike_count: int = 0
    created_at: Optional[Any] = None


class StrikeRequest(BaseModel):
    reason: str = Field(default="policy_violation", max_length=100)
    description: str = Field(min_length=1, max_length=2000)
    severity: Literal["low", "medium", "high", "critical"] = "medium"
    # One id per admin action: resending the same request never records a second strike
    request_id: Optional[str] = Field(default=None, max_length=100)


class SuspendRequest(BaseModel):
    suspend: bool = True
    reason: str = Field(default="", max_length=500)


class VerifyRequest(BaseModel):
    verified: bool = True


class KYCDecision(BaseModel):
    status: Literal["approved", "rejected"]
    notes: str = Field(default="", max_length=2000)


class ModerationRequest(BaseModel):
    action: Literal["approve", "reject", "flag"]
    reason: str = Field(default="", max_length=500)


class AssignDisputeRequest(BaseModel):
    admin_id: str


class DisputeActionRequest(BaseModel):
    action_type: str = Field(min_length=1, max_length=50)
    details: Dict[str, Any] = {}
    notes: str = Field(default="", max_length=2000)


class ConfigUpdate(BaseModel):
    value: Any
    category: str = Field(min_length=1, max_length=50)
    description: str = Field(default="", max_length=500)


# =============================================================================
# DASHBOARD & ANALYTICS
# =============================================================================

@admin_router.get("/dashboard", response_model=AdminDashboardStats)
async def get_admin_dashboard(current_user: User = Depends(require_admin_role())):
    """Get comprehensive admin dashboard statistics"""

    # Get user counts
    total_users = await db.users.count_documents({})
    total_customers = await db.users.count_documents({"role": "customer"})
    total_workers = await db.users.count_documents({"role": "worker"})

    # Get job counts
    active_jobs = await db.jobs.count_documents({"status": {"$in": ["open", "assigned", "in_progress"]}})
    completed_jobs = await db.jobs.count_documents({"status": "completed"})

    # Counting a collection that doesn't exist yet simply returns 0
    pending_disputes = await db.disputes.count_documents({"status": {"$in": ["open", "under_review"]}})
    pending_kyc = await db.kyc_verifications.count_documents({"overall_status": "pending"})

    # Get revenue data
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    month_start = today.replace(day=1)

    async def revenue_since(start: datetime) -> float:
        result = await db.payments.aggregate([
            {"$match": {"created_at": {"$gte": start}, "status": {"$in": REVENUE_PAYMENT_STATUSES}}},
            {"$group": {"_id": None, "total": {"$sum": "$amount"}}},
        ]).to_list(1)
        return float(result[0]["total"]) if result else 0.0

    revenue_today = await revenue_since(today)
    revenue_month = await revenue_since(month_start)

    # Get top performing workers (exclude _id: ObjectId is not JSON serializable)
    top_workers_pipeline = [
        {"$match": {"role": "worker"}},
        {"$sort": {"rating_avg": -1, "reviews_count": -1}},
        {"$limit": 5},
        {"$project": {"_id": 0, "id": 1, "name": 1, "rating_avg": 1, "reviews_count": 1}}
    ]

    top_workers = await db.users.aggregate(top_workers_pipeline).to_list(5)

    # Get recent activities
    recent_activities = [
        {"type": "job_posted", "description": "New plumbing job posted", "time": "2 hours ago"},
        {"type": "worker_joined", "description": "New worker registered", "time": "4 hours ago"},
        {"type": "payment_completed", "description": "Payment of ₹2500 completed", "time": "6 hours ago"}
    ]

    return AdminDashboardStats(
        total_users=total_users,
        total_customers=total_customers,
        total_workers=total_workers,
        active_jobs=active_jobs,
        completed_jobs=completed_jobs,
        pending_disputes=pending_disputes,
        pending_kyc=pending_kyc,
        total_revenue_today=revenue_today,
        total_revenue_month=revenue_month,
        top_performing_workers=top_workers,
        recent_activities=recent_activities
    )

# =============================================================================
# USER MANAGEMENT
# =============================================================================

@admin_router.get("/users", response_model=List[AdminUserView])
async def get_all_users(
    role: Optional[str] = None,
    status: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(require_admin_role())
):
    """All customer, worker and admin accounts, with filtering, search and paging. Read only."""
    conditions: List[Dict[str, Any]] = []

    # Roles follow the same rules as sign-in, so every account is listed under its real role
    if role == UserRole.ADMIN:
        conditions.append(admin_account_filter())
    elif role == UserRole.WORKER:
        conditions += [{"role": UserRole.WORKER}, {"$nor": [admin_account_filter()]}]
    elif role == UserRole.CUSTOMER:
        conditions += [{"role": {"$ne": UserRole.WORKER}}, {"$nor": [admin_account_filter()]}]

    if status == "suspended":
        conditions.append({"status": "suspended"})
    elif status == "active":
        conditions.append({"status": {"$ne": "suspended"}})

    if search and search.strip():
        pattern = re.escape(search.strip())
        conditions.append({"$or": [
            {"name": {"$regex": pattern, "$options": "i"}},
            {"phone": {"$regex": pattern, "$options": "i"}},
            {"email": {"$regex": pattern, "$options": "i"}}
        ]})

    filter_dict: Dict[str, Any] = {"$and": conditions} if conditions else {}
    users = (
        await db.users.find(filter_dict, {"_id": 0, "password_hash": 0})
        .sort([("created_at", -1), ("id", 1)])
        .skip(skip)
        .limit(limit)
        .to_list(limit)
    )

    roles = {u["id"]: effective_role(u) for u in users}
    worker_ids = [uid for uid, r in roles.items() if r == UserRole.WORKER]
    worker_photos = {
        p["user_id"]: p.get("profile_photo_url")
        for p in await db.worker_profiles.find(
            {"user_id": {"$in": worker_ids}}, {"_id": 0, "user_id": 1, "profile_photo_url": 1}
        ).to_list(length=None)
    } if worker_ids else {}
    strikes = await strike_counts([u["id"] for u in users if roles[u["id"]] != UserRole.ADMIN])

    rows = []
    for user in users:
        user_role = roles[user["id"]]
        is_worker = user_role == UserRole.WORKER
        rows.append(AdminUserView(
            id=user["id"],
            name=user.get("name") or "User",
            email=user.get("email") or None,
            phone=display_phone(user, user_role),
            role=user_role,
            status=user.get("status") or "active",
            # Workers: the photo from their worker profile; customers/admins: their account picture
            profile_photo_url=worker_photos.get(user["id"]) if is_worker else user.get("profile_photo_url"),
            verification_status=(user.get("verification_status") or "NOT_SUBMITTED") if is_worker else None,
            is_verified=bool(user.get("is_verified")),
            kyc_verified=bool(user.get("kyc_verified")),
            rating_avg=float(user.get("rating_avg") or 0.0),
            reviews_count=int(user.get("reviews_count") or 0),
            strike_count=strikes.get(user["id"], 0),
            created_at=user.get("created_at"),
        ))
    return rows


def worker_details_view(profile: Dict[str, Any]) -> Dict[str, Any]:
    """The worker-profile fields an admin needs to identify and understand the worker."""
    keys = (
        "profile_photo_url", "worker_type", "worker_designation", "shop_name", "primary_skill",
        "additional_skills", "skills", "shop_work_types", "shop_work_type_other", "skill_level",
        "experience_years", "city", "state", "pin_code", "service_mode", "preferred_service_areas",
        "service_landmark", "service_radius_km", "shop_address", "shop_landmark", "shop_city",
        "shop_state", "shop_pin_code", "completed_jobs", "cancelled_jobs",
    )
    return {k: profile.get(k) for k in keys}


@admin_router.get("/users/{user_id}/activity")
async def get_user_activity(
    user_id: str,
    current_user: User = Depends(require_admin_role())
):
    """Get user activity timeline"""

    # Get user info
    user = await get_user_or_404(user_id)

    # Get user's jobs
    jobs = []
    if user["role"] == "customer":
        jobs = await db.jobs.find({"customer_id": user_id}).sort("created_at", -1).limit(10).to_list(10)

    # Get applications/bids
    applications = await db.applications.find({"worker_id": user_id}).sort("created_at", -1).limit(10).to_list(10)
    bids = await db.bids.find({"worker_id": user_id}).sort("created_at", -1).limit(10).to_list(10)

    # Get payments
    payments = await db.payments.find({
        "$or": [{"payer_id": user_id}, {"payee_id": user_id}]
    }).sort("created_at", -1).limit(10).to_list(10)

    # Get reviews
    reviews_given = await db.reviews.find({"reviewer_user_id": user_id}).sort("created_at", -1).limit(5).to_list(5)
    reviews_received = await db.reviews.find({"reviewee_user_id": user_id}).sort("created_at", -1).limit(5).to_list(5)

    active_strikes = await db.user_strikes.count_documents({"user_id": user_id, "is_active": True})

    user_view = {k: v for k, v in user.items() if k not in ("password_hash", "_id")}
    user_view["status"] = user.get("status") or "active"
    role = effective_role(user)
    user_view["role"] = role
    user_view["phone"] = display_phone(user, role)

    # Strike history is kept for good; the count includes strikes from before a reactivation
    strike_docs = await db.user_strikes.find({"user_id": user_id}, {"_id": 0}).sort("issued_at", -1).to_list(length=None)
    issuers = {
        u["id"]: u.get("name")
        for u in await db.users.find(
            {"id": {"$in": list({s.get("issued_by") for s in strike_docs})}}, {"_id": 0, "id": 1, "name": 1}
        ).to_list(length=None)
    } if strike_docs else {}
    strike_history = [
        {
            "id": s.get("id"),
            "reason": s.get("reason"),
            "description": s.get("description"),
            "severity": s.get("severity"),
            "issued_at": s.get("issued_at"),
            "issued_by_name": issuers.get(s.get("issued_by")) or "Admin",
        }
        for s in strike_docs
    ]

    # Customers: the details of their Customer Profile. Workers: their Worker Profile.
    customer_profile = to_profile(user).model_dump() if role == UserRole.CUSTOMER else None
    worker_profile = None
    if role == UserRole.WORKER:
        profile = await db.worker_profiles.find_one({"user_id": user_id}, {"_id": 0}) or {}
        worker_profile = worker_details_view(profile)
        worker_profile["display_line"] = (worker_display_details(profile) or {}).get("display_line")
        user_view["verification_status"] = user.get("verification_status") or "NOT_SUBMITTED"

    return {
        "user": user_view,
        "customer_profile": customer_profile,
        "worker_profile": worker_profile,
        "strike_count": len(strike_docs),
        "strike_history": strike_history,
        "active_strikes": active_strikes,
        "jobs_posted": len(jobs) if user["role"] == "customer" else 0,
        "applications_sent": len(applications),
        "bids_placed": len(bids),
        "payments_made": len([p for p in payments if p["payer_id"] == user_id]),
        "payments_received": len([p for p in payments if p["payee_id"] == user_id]),
        "reviews_given": len(reviews_given),
        "reviews_received": len(reviews_received),
        "recent_jobs": [clean(j) for j in jobs[:5]],
        "recent_applications": [clean(a) for a in applications[:5]],
        "recent_reviews": [clean(r) for r in reviews_received[:5]]
    }

@admin_router.post("/users/{user_id}/strike")
async def issue_user_strike(
    user_id: str,
    strike_data: StrikeRequest,
    current_user: User = Depends(require_admin_role())
):
    """Issue a strike to a customer or worker. The third strike suspends the account."""
    target = await get_user_or_404(user_id)
    if effective_role(target) == UserRole.ADMIN:
        raise HTTPException(status_code=400, detail="Admin accounts cannot receive strikes")

    strike = UserStrike(
        user_id=user_id,
        reason=strike_data.reason,
        description=strike_data.description.strip(),
        severity=strike_data.severity,
        issued_by=current_user.id
    )
    doc = strike.model_dump()
    created = True
    if strike_data.request_id:
        # A repeated request (double click, network retry) finds the strike it already made
        doc["request_id"] = strike_data.request_id
        result = await db.user_strikes.update_one(
            {"user_id": user_id, "request_id": strike_data.request_id},
            {"$setOnInsert": doc},
            upsert=True,
        )
        created = result.upserted_id is not None
    else:
        await db.user_strikes.insert_one(doc)

    # Every strike counts, including strikes recorded before the account was reactivated
    strike_count = await db.user_strikes.count_documents({"user_id": user_id})

    suspended = False
    if strike_count >= MAX_ACTIVE_STRIKES:
        result = await db.users.update_one(
            {"id": user_id, "status": {"$ne": "suspended"}},
            {"$set": {
                "status": "suspended",
                "suspended_at": datetime.now(timezone.utc),
                "suspended_by": current_user.id,
                "suspension_reason": AUTO_SUSPEND_REASON,
            }}
        )
        suspended = result.modified_count > 0

    return {
        "message": "Strike issued successfully" if created else "This strike was already recorded",
        "total_strikes": strike_count,
        "suspended": suspended,
        "status": "suspended" if suspended else (target.get("status") or "active"),
    }

@admin_router.put("/users/{user_id}/suspend")
async def set_user_suspension(
    user_id: str,
    request: SuspendRequest,
    current_user: User = Depends(require_admin_role())
):
    """Suspend or reactivate a customer or worker account. Strikes and all data are kept."""
    target = await get_user_or_404(user_id)
    if target["id"] == current_user.id:
        raise HTTPException(status_code=400, detail="You cannot suspend your own account")
    if effective_role(target) == UserRole.ADMIN:
        raise HTTPException(status_code=400, detail="Admin accounts cannot be suspended here")

    if request.suspend:
        await db.users.update_one(
            {"id": user_id},
            {"$set": {
                "status": "suspended",
                "suspended_at": datetime.now(timezone.utc),
                "suspended_by": current_user.id,
                "suspension_reason": request.reason,
            }}
        )
        return {"message": "User suspended successfully", "status": "suspended"}

    # Reactivation only changes the account status: the strike history and count stay as they are
    await db.users.update_one(
        {"id": user_id},
        {
            "$set": {"status": "active"},
            "$unset": {"suspended_at": "", "suspended_by": "", "suspension_reason": ""},
        }
    )
    return {"message": "User reactivated successfully", "status": "active"}

@admin_router.put("/users/{user_id}/verify")
async def set_user_verification(
    user_id: str,
    request: VerifyRequest,
    current_user: User = Depends(require_admin_role())
):
    """Mark a user as verified (or remove verification)"""
    result = await db.users.update_one(
        {"id": user_id},
        {"$set": {
            "kyc_verified": request.verified,
            "verified_by": current_user.id,
            "verified_at": datetime.now(timezone.utc),
        }}
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="User not found")

    return {
        "message": "User verified successfully" if request.verified else "User verification removed",
        "kyc_verified": request.verified,
    }

# =============================================================================
# KYC MANAGEMENT
# =============================================================================

@admin_router.get("/kyc/pending", response_model=List[KYCVerification])
async def get_pending_kyc(
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(require_admin_role())
):
    """Get all pending KYC verifications"""

    kyc_docs = await db.kyc_verifications.find(
        {"overall_status": "pending"}
    ).skip(skip).limit(limit).to_list(limit)

    results = []
    for kyc in kyc_docs:
        try:
            results.append(KYCVerification(**clean(kyc)))
        except ValidationError as e:
            logger.warning(f"Skipping malformed KYC record {kyc.get('id')}: {e}")
    return results

@admin_router.put("/kyc/{kyc_id}/verify")
async def verify_kyc(
    kyc_id: str,
    decision: KYCDecision,
    current_user: User = Depends(require_admin_role())
):
    """Approve or reject KYC verification"""

    kyc_doc = await db.kyc_verifications.find_one({"id": kyc_id})
    if not kyc_doc:
        raise HTTPException(status_code=404, detail="KYC record not found")

    await db.kyc_verifications.update_one(
        {"id": kyc_id},
        {"$set": {
            "overall_status": decision.status,
            "verification_notes": decision.notes,
            "verified_by": current_user.id,
            "verified_at": datetime.now(timezone.utc)
        }}
    )

    # Update user verification status
    await db.users.update_one(
        {"id": kyc_doc["user_id"]},
        {"$set": {"kyc_verified": decision.status == "approved"}}
    )

    return {"message": f"KYC {decision.status} successfully"}

# =============================================================================
# JOB MANAGEMENT
# =============================================================================

@admin_router.get("/jobs/moderation")
async def get_jobs_for_moderation(
    status: str = "pending",
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(require_admin_role())
):
    """Get jobs that need content moderation"""

    # Get flagged jobs
    flagged_content = await db.content_flags.find({
        "content_type": "job_post",
        "status": status
    }).skip(skip).limit(limit).to_list(limit)

    job_ids = [flag["content_id"] for flag in flagged_content]

    jobs = {}
    if job_ids:
        job_docs = await db.jobs.find({"id": {"$in": job_ids}}).to_list(len(job_ids))
        jobs = {job["id"]: clean(job) for job in job_docs}

    # Combine job data with flag information
    return [
        {"flag": clean(flag), "job": jobs[flag["content_id"]]}
        for flag in flagged_content
        if flag["content_id"] in jobs
    ]

@admin_router.put("/jobs/{job_id}/moderate")
async def moderate_job_content(
    job_id: str,
    moderation: ModerationRequest,
    current_user: User = Depends(require_admin_role())
):
    """Approve, reject, or flag job content"""

    job = await db.jobs.find_one({"id": job_id})
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")

    # Update content flag status
    await db.content_flags.update_many(
        {"content_id": job_id, "content_type": "job_post"},
        {"$set": {
            "status": "resolved" if moderation.action == "approve" else "rejected",
            "reviewed_by": current_user.id,
            "reviewed_at": datetime.now(timezone.utc),
            "action_taken": moderation.action
        }}
    )

    # Take action on the job
    if moderation.action == "reject":
        await db.jobs.update_one(
            {"id": job_id},
            {"$set": {"status": "rejected", "moderation_reason": moderation.reason}}
        )
    elif moderation.action == "flag":
        await db.jobs.update_one(
            {"id": job_id},
            {"$set": {"is_flagged": True, "flag_reason": moderation.reason}}
        )

    past_tense = {"approve": "approved", "reject": "rejected", "flag": "flagged"}
    return {"message": f"Job {past_tense[moderation.action]} successfully"}

# =============================================================================
# DISPUTE MANAGEMENT
# =============================================================================

def normalize_dispute(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Map legacy field names (raised_by/against) onto the Dispute model."""
    clean(doc)
    doc.setdefault("complainant_id", doc.get("raised_by", ""))
    doc.setdefault("respondent_id", doc.get("against", ""))
    doc.setdefault("category", "other")
    return doc


@admin_router.get("/disputes", response_model=List[Dispute])
async def get_disputes(
    status: Optional[str] = None,
    severity: Optional[str] = None,
    assigned_to: Optional[str] = None,
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(require_admin_role())
):
    """Get disputes with filtering"""

    filter_dict = {}
    if status:
        filter_dict["status"] = status
    if severity:
        filter_dict["severity"] = severity
    if assigned_to:
        filter_dict["assigned_to"] = assigned_to

    disputes = await db.disputes.find(filter_dict).sort("created_at", -1).skip(skip).limit(limit).to_list(limit)

    results = []
    for dispute in disputes:
        try:
            results.append(Dispute(**normalize_dispute(dispute)))
        except ValidationError as e:
            # One malformed record must not take down the whole list
            logger.warning(f"Skipping malformed dispute {dispute.get('id')}: {e}")
    return results

@admin_router.put("/disputes/{dispute_id}/assign")
async def assign_dispute(
    dispute_id: str,
    assignment: AssignDisputeRequest,
    current_user: User = Depends(require_admin_role())
):
    """Assign dispute to an admin"""

    result = await db.disputes.update_one(
        {"id": dispute_id},
        {"$set": {
            "assigned_to": assignment.admin_id,
            "status": "under_review"
        }}
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Dispute not found")

    return {"message": "Dispute assigned successfully"}

@admin_router.post("/disputes/{dispute_id}/action")
async def take_dispute_action(
    dispute_id: str,
    action_data: DisputeActionRequest,
    current_user: User = Depends(require_admin_role())
):
    """Take action on a dispute"""

    dispute = await db.disputes.find_one({"id": dispute_id})
    if not dispute:
        raise HTTPException(status_code=404, detail="Dispute not found")

    action = DisputeAction(
        dispute_id=dispute_id,
        admin_id=current_user.id,
        action_type=action_data.action_type,
        action_details=action_data.details,
        notes=action_data.notes
    )

    await db.dispute_actions.insert_one(action.model_dump())

    # Update dispute status
    new_status = "resolved" if action_data.action_type in ["refund", "resolve"] else "under_review"
    await db.disputes.update_one(
        {"id": dispute_id},
        {"$set": {
            "status": new_status,
            "resolved_by": current_user.id if new_status == "resolved" else None,
            "resolved_at": datetime.now(timezone.utc) if new_status == "resolved" else None
        }}
    )

    return {"message": "Action taken successfully"}

# =============================================================================
# ANALYTICS
# =============================================================================

@admin_router.get("/analytics/revenue")
async def get_revenue_analytics(
    period: str = "month",  # "day", "week", "month", "year"
    current_user: User = Depends(require_admin_role())
):
    """Get revenue analytics for different time periods"""

    now = datetime.now(timezone.utc)

    if period == "day":
        start_date = now - timedelta(days=30)
        group_by = {"$dateToString": {"format": "%Y-%m-%d", "date": "$created_at"}}
    elif period == "week":
        start_date = now - timedelta(weeks=12)
        group_by = {"$dateToString": {"format": "%Y-W%V", "date": "$created_at"}}
    elif period == "month":
        start_date = now - timedelta(days=365)
        group_by = {"$dateToString": {"format": "%Y-%m", "date": "$created_at"}}
    else:  # year
        start_date = now - timedelta(days=365*3)
        group_by = {"$dateToString": {"format": "%Y", "date": "$created_at"}}

    pipeline = [
        {"$match": {
            "created_at": {"$gte": start_date},
            "status": {"$in": REVENUE_PAYMENT_STATUSES}
        }},
        {"$group": {
            "_id": group_by,
            "total_revenue": {"$sum": "$amount"},
            "transaction_count": {"$sum": 1}
        }},
        {"$sort": {"_id": 1}}
    ]

    results = await db.payments.aggregate(pipeline).to_list(100)

    return {
        "period": period,
        "data": results,
        "total_revenue": sum(r["total_revenue"] for r in results),
        "total_transactions": sum(r["transaction_count"] for r in results)
    }

@admin_router.get("/analytics/jobs")
async def get_job_analytics(current_user: User = Depends(require_admin_role())):
    """Get job-related analytics"""

    # Job completion rates
    total_jobs = await db.jobs.count_documents({})
    completed_jobs = await db.jobs.count_documents({"status": "completed"})
    completion_rate = (completed_jobs / total_jobs * 100) if total_jobs > 0 else 0

    # Average job values by category
    category_pipeline = [
        {"$group": {
            "_id": "$category",
            "avg_amount": {"$avg": "$budget_amount"},
            "job_count": {"$sum": 1}
        }},
        {"$sort": {"job_count": -1}}
    ]

    category_stats = await db.jobs.aggregate(category_pipeline).to_list(100)

    # Jobs by status
    status_pipeline = [
        {"$group": {
            "_id": "$status",
            "count": {"$sum": 1}
        }}
    ]

    status_stats = await db.jobs.aggregate(status_pipeline).to_list(100)

    return {
        "total_jobs": total_jobs,
        "completed_jobs": completed_jobs,
        "completion_rate": round(completion_rate, 2),
        "category_stats": category_stats,
        "status_distribution": status_stats
    }

# =============================================================================
# CONFIGURATION MANAGEMENT
# =============================================================================

@admin_router.get("/config")
async def get_platform_config(
    category: Optional[str] = None,
    current_user: User = Depends(require_admin_role())
):
    """Get platform configuration"""

    filter_dict = {}
    if category:
        filter_dict["category"] = category

    configs = await db.platform_config.find(filter_dict, {"_id": 0}).to_list(100)

    return configs

@admin_router.put("/config/{config_key}")
async def update_platform_config(
    config_key: str,
    config_data: ConfigUpdate,
    current_user: User = Depends(require_admin_role(AdminRole.OPERATIONS_ADMIN))
):
    """Update platform configuration"""

    config = PlatformConfig(
        key=config_key,
        value=config_data.value,
        category=config_data.category,
        description=config_data.description,
        updated_by=current_user.id
    )

    await db.platform_config.update_one(
        {"key": config_key},
        {"$set": config.model_dump()},
        upsert=True
    )

    return {"message": "Configuration updated successfully"}

# =============================================================================
# ADMIN MONITORING FOR 5 NEW FEATURES
# =============================================================================

@admin_router.get("/hired-jobs")
async def admin_list_hired_jobs(
    limit: int = Query(200, ge=1, le=500),
    current_user: User = Depends(require_admin_role())
):
    """Jobs with a hired worker and the final amount they were hired for."""
    assignments = (
        await db.assignments.find({}, {"_id": 0})
        .sort("accepted_at", -1)
        .limit(limit)
        .to_list(length=None)
    )
    job_ids = [a["job_id"] for a in assignments]
    jobs = {
        j["id"]: j
        for j in await db.jobs.find(
            {"id": {"$in": job_ids}},
            {"_id": 0, "id": 1, "title": 1, "type": 1, "status": 1, "customer_id": 1},
        ).to_list(length=None)
    }
    user_ids = {a["worker_id"] for a in assignments} | {
        j["customer_id"] for j in jobs.values()
    }
    users = {
        u["id"]: u
        for u in await db.users.find(
            {"id": {"$in": list(user_ids)}}, {"_id": 0, "id": 1, "name": 1, "phone": 1}
        ).to_list(length=None)
    }

    def person(user_id: Optional[str]) -> Dict[str, Any]:
        user = users.get(user_id) or {}
        return {"name": user.get("name") or "Unknown user", "phone": user.get("phone")}

    # Worker type / business details come from the existing worker profiles
    contract_worker_ids = [
        a["worker_id"] for a in assignments
        if (jobs.get(a["job_id"]) or {}).get("type") == "contractual"
    ]
    profiles = {
        p["user_id"]: p
        for p in await db.worker_profiles.find(
            {"user_id": {"$in": contract_worker_ids}}, {"_id": 0}
        ).to_list(length=None)
    } if contract_worker_ids else {}

    hired_jobs = []
    for assignment in assignments:
        job = jobs.get(assignment["job_id"])
        if not job:
            continue
        final_amount = assignment.get("final_amount")
        is_contract = job.get("type") == "contractual"
        details = worker_display_details(profiles.get(assignment.get("worker_id"))) if is_contract else None
        hired_jobs.append({
            "assignment_id": assignment.get("id"),
            "job_id": job.get("id"),
            "job_title": job.get("title") or "Untitled job",
            "job_type": job.get("type"),
            "status": job.get("status"),
            "customer": person(job.get("customer_id")),
            "worker": person(assignment.get("worker_id")),
            # Contractual: the accepted quotation; daily: the fixed amount (unchanged)
            "final_amount": float(final_amount) if final_amount is not None else None,
            "amount_label": "Accepted quotation" if is_contract else None,
            "worker_details": (details or {}).get("display_line") or None,
            "hired_at": assignment.get("accepted_at"),
        })
    return {"hired_jobs": hired_jobs, "total": len(hired_jobs)}


@admin_router.get("/job-chaining")
async def admin_get_job_chaining_analytics(
    current_user: User = Depends(require_admin_role())
):
    """Get job chaining worker utilization metrics"""
    workers = await db.users.find({"role": "worker"}, {"_id": 0, "id": 1, "name": 1}).to_list(100)
    assignments = await db.assignments.find({}, {"_id": 0}).to_list(200)

    # Calculate chained workers (workers with >= 2 assigned jobs)
    counts = {}
    for a in assignments:
        wid = a["worker_id"]
        counts[wid] = counts.get(wid, 0) + 1

    chained_count = len([w for w, c in counts.items() if c >= 2])
    return {
        "total_workers": len(workers),
        "workers_with_chained_jobs": chained_count,
        "average_jobs_per_active_worker": round(len(assignments) / max(1, len(counts)), 2)
    }


@admin_router.get("/fair-start")
async def admin_get_fair_start_overview(
    current_user: User = Depends(require_admin_role())
):
    """Overview of new worker eligibility and introductory job progress"""
    workers = await db.users.find({"role": "worker"}, {"_id": 0}).to_list(100)
    new_workers = []
    for w in workers:
        prof = await db.worker_profiles.find_one({"user_id": w["id"]})
        completed = prof.get("completed_jobs", 0) if prof else 0
        if completed < 5:
            new_workers.append({
                "worker_id": w["id"],
                "name": w.get("name"),
                "completed_jobs": completed,
                "intro_jobs_remaining": 5 - completed,
                "is_eligible": True
            })
    return {
        "eligible_new_workers": new_workers,
        "total_eligible": len(new_workers)
    }


@admin_router.get("/ask-pro")
async def admin_get_ask_pro_moderation(
    current_user: User = Depends(require_admin_role())
):
    """Ask a Pro Q&A moderation overview"""
    questions = await db.pro_questions.find({}, {"_id": 0}).to_list(100)
    answers = await db.pro_answers.find({}, {"_id": 0}).to_list(100)
    return {
        "questions": questions,
        "answers": answers,
        "total_questions": len(questions),
        "total_answers": len(answers),
        "answered_questions": len([q for q in questions if q.get("status") == "answered"])
    }

