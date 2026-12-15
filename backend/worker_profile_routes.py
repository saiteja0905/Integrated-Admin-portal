"""Worker Profile Setup: save progress, create the profile, and edit it afterwards."""
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from server import User, UserRole, WorkerProfile, db, require_role

worker_profile_router = APIRouter(prefix="/api/workers/profile", tags=["worker_profile"])

PIN_CODE_RE = re.compile(r"^[1-9][0-9]{5}$")
TIME_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
WEEK_DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
OTHER_WORK_TYPE = "Other"

# Set during setup; changing them later needs Admin/support
LOCKED_FIELDS = {
    "worker_type": "Worker type",
    "worker_designation": "Shop owner / employee designation",
    "shop_name": "Shop / business name",
}
SHOP_FIELDS = (
    "shop_name", "shop_work_types", "shop_work_type_other", "shop_address", "shop_landmark",
    "shop_city", "shop_state", "shop_pin_code", "shop_services", "shop_opening_time",
    "shop_closing_time", "shop_description", "shop_photos",
)


def _clean_text(value: Optional[str], max_len: int) -> Optional[str]:
    if value is None:
        return None
    value = value.strip()
    if len(value) > max_len:
        raise ValueError(f"Must be at most {max_len} characters")
    return value or None


def _clean_list(values: Optional[List[str]], max_items: int, max_len: int) -> List[str]:
    cleaned: List[str] = []
    for value in values or []:
        value = (value or "").strip()
        if not value:
            continue
        if len(value) > max_len:
            raise ValueError(f"Each entry must be at most {max_len} characters")
        if value.lower() not in {c.lower() for c in cleaned}:
            cleaned.append(value)
    if len(cleaned) > max_items:
        raise ValueError(f"Choose at most {max_items}")
    return cleaned


def _upload_url(value: Optional[str]) -> Optional[str]:
    if value and not value.startswith("/uploads/"):
        raise ValueError("Photos must be uploaded through the app")
    return value


class ProfileDetailsUpdate(BaseModel):
    """Partial update: only fields the client sends are changed. Required-field checks
    happen when the profile is created (and on later edits of a created profile)."""

    model_config = ConfigDict(extra="ignore")

    profile_setup_step: Optional[int] = Field(default=None, ge=1, le=6)

    profile_photo_url: Optional[str] = None
    worker_type: Optional[Literal["freelancer", "shop_based"]] = None
    worker_designation: Optional[Literal["shop_owner", "employee"]] = None
    about_me: Optional[str] = None
    languages_known: Optional[List[str]] = None

    primary_skill: Optional[str] = None
    additional_skills: Optional[List[str]] = None
    experience_years: Optional[int] = Field(default=None, ge=0, le=80)
    skill_level: Optional[Literal["beginner", "intermediate", "expert"]] = None

    city: Optional[str] = None
    state: Optional[str] = None
    pin_code: Optional[str] = None
    service_radius_km: Optional[int] = Field(default=None, ge=1, le=200)
    service_mode: Optional[Literal["customer_location", "my_shop", "both"]] = None
    preferred_service_areas: Optional[List[str]] = None
    service_landmark: Optional[str] = None

    shop_name: Optional[str] = None
    shop_work_types: Optional[List[str]] = None
    shop_work_type_other: Optional[str] = None
    shop_address: Optional[str] = None
    shop_landmark: Optional[str] = None
    shop_city: Optional[str] = None
    shop_state: Optional[str] = None
    shop_pin_code: Optional[str] = None
    shop_services: Optional[List[str]] = None
    shop_opening_time: Optional[str] = None
    shop_closing_time: Optional[str] = None
    shop_description: Optional[str] = None
    shop_photos: Optional[List[str]] = None

    working_days: Optional[List[str]] = None
    working_hours_start: Optional[str] = None
    working_hours_end: Optional[str] = None
    starting_price: Optional[float] = Field(default=None, ge=0, le=10_000_000)
    service_description: Optional[str] = None

    @field_validator(
        "primary_skill", "city", "state", "shop_name", "shop_work_type_other",
        "shop_landmark", "shop_city", "shop_state", "service_landmark",
    )
    @classmethod
    def short_text(cls, value):
        return _clean_text(value, 120)

    @field_validator("shop_address")
    @classmethod
    def address_text(cls, value):
        return _clean_text(value, 300)

    @field_validator("about_me", "shop_description", "service_description")
    @classmethod
    def long_text(cls, value):
        return _clean_text(value, 1000)

    @field_validator("languages_known", "preferred_service_areas")
    @classmethod
    def short_lists(cls, value):
        return None if value is None else _clean_list(value, 15, 60)

    @field_validator("additional_skills", "shop_work_types", "shop_services")
    @classmethod
    def skill_lists(cls, value):
        return None if value is None else _clean_list(value, 25, 80)

    @field_validator("pin_code", "shop_pin_code")
    @classmethod
    def pin_code_format(cls, value):
        value = _clean_text(value, 6)
        if value and not PIN_CODE_RE.match(value):
            raise ValueError("Enter a valid 6-digit PIN code")
        return value

    @field_validator("shop_opening_time", "shop_closing_time", "working_hours_start", "working_hours_end")
    @classmethod
    def time_format(cls, value):
        value = _clean_text(value, 5)
        if value and not TIME_RE.match(value):
            raise ValueError("Enter a time as HH:MM")
        return value

    @field_validator("working_days")
    @classmethod
    def days(cls, value):
        if value is None:
            return None
        bad = [d for d in value if d not in WEEK_DAYS]
        if bad:
            raise ValueError("Unknown working day")
        return [d for d in WEEK_DAYS if d in value]

    @field_validator("profile_photo_url")
    @classmethod
    def photo_url(cls, value):
        return _upload_url(_clean_text(value, 300))

    @field_validator("shop_photos")
    @classmethod
    def shop_photo_urls(cls, value):
        if value is None:
            return None
        if len(value) > 6:
            raise ValueError("Add at most 6 shop photos")
        return [_upload_url(v) for v in value if v]


def validate_complete_profile(p: Dict[str, Any]) -> List[Tuple[int, str, str]]:
    """Required details for a created profile, as (section, field, message)."""
    errors: List[Tuple[int, str, str]] = []

    def need(section: int, field: str, message: str):
        value = p.get(field)
        if value is None or value == "" or value == []:
            errors.append((section, field, message))

    need(1, "profile_photo_url", "Add a profile photo")
    need(1, "worker_type", "Choose your worker type")
    shop_based = p.get("worker_type") == "shop_based"
    if shop_based:
        need(1, "worker_designation", "Choose Shop Owner or Employee")

    need(2, "primary_skill", "Choose your primary skill")
    additional = [s for s in p.get("additional_skills") or [] if s.lower() != (p.get("primary_skill") or "").lower()]
    if not additional:
        errors.append((2, "additional_skills", "Choose at least one additional skill"))
    if p.get("experience_years") is None:
        errors.append((2, "experience_years", "Enter your years of experience"))

    need(3, "city", "Enter your city")
    need(3, "state", "Enter your state")
    need(3, "pin_code", "Enter your PIN code")
    need(3, "service_radius_km", "Enter your service radius")
    need(3, "service_mode", "Choose where you provide services")
    if not shop_based and p.get("service_mode") in ("my_shop", "both"):
        errors.append((3, "service_mode", "Freelancers provide services at the customer's location"))

    if shop_based:
        need(4, "shop_name", "Enter your shop / business name")
        need(4, "shop_work_types", "Choose the type of work your shop does")
        if OTHER_WORK_TYPE in (p.get("shop_work_types") or []):
            need(4, "shop_work_type_other", "Describe the other type of work")
        need(4, "shop_address", "Enter the shop address")
        need(4, "shop_city", "Enter the shop city")
        need(4, "shop_state", "Enter the shop state")
        need(4, "shop_pin_code", "Enter the shop PIN code")
        need(4, "shop_services", "Add at least one service your shop offers")
        need(4, "shop_opening_time", "Enter the opening time")
        need(4, "shop_closing_time", "Enter the closing time")
        if p.get("shop_opening_time") and p.get("shop_opening_time") == p.get("shop_closing_time"):
            errors.append((4, "shop_closing_time", "Closing time must be different from opening time"))

    start, end = p.get("working_hours_start"), p.get("working_hours_end")
    if bool(start) != bool(end):
        errors.append((5, "working_hours_end", "Enter both start and end of working hours, or neither"))
    return errors


def _error_detail(errors: List[Tuple[int, str, str]]) -> List[Dict[str, Any]]:
    return [{"loc": ["body", field], "msg": message, "section": section} for section, field, message in errors]


def _skills_from(profile: Dict[str, Any]) -> List[str]:
    skills: List[str] = []
    for skill in [profile.get("primary_skill")] + list(profile.get("additional_skills") or []):
        if skill and skill.lower() not in {s.lower() for s in skills}:
            skills.append(skill)
    return skills


async def _get_or_create_profile(user: User) -> Dict[str, Any]:
    doc = await db.worker_profiles.find_one({"user_id": user.id})
    if not doc:
        await db.worker_profiles.insert_one(WorkerProfile(user_id=user.id).model_dump())
        doc = await db.worker_profiles.find_one({"user_id": user.id})
    doc.pop("_id", None)
    return doc


VERIFIED_STATUSES = ("FULLY_VERIFIED", "VERIFIED")


async def _setup_response(user: User, doc: Dict[str, Any]) -> Dict[str, Any]:
    # Read fresh values: ratings and verification change after the session token was issued
    user_doc = await db.users.find_one(
        {"id": user.id},
        {"_id": 0, "rating_avg": 1, "reviews_count": 1, "verification_status": 1, "is_verified": 1},
    ) or {}
    assignments = await db.assignments.find({"worker_id": user.id}, {"_id": 0, "job_id": 1}).to_list(length=None)
    job_ids = [a["job_id"] for a in assignments]
    jobs_completed = (
        await db.jobs.count_documents({"id": {"$in": job_ids}, "status": "completed"}) if job_ids else 0
    )
    reviews_count = int(user_doc.get("reviews_count") or 0)
    verification_status = user_doc.get("verification_status") or "NOT_SUBMITTED"
    return {
        "profile": WorkerProfile(**doc).model_dump(),
        "account": {"name": user.name, "email": user.email, "phone": user.phone},
        "setup_completed": doc.get("profile_setup_completed") is not False,
        "stats": {
            "jobs_completed": jobs_completed,
            "average_rating": round(float(user_doc.get("rating_avg") or 0), 1) if reviews_count else None,
            "reviews_count": reviews_count,
        },
        "verification": {
            "status": verification_status,
            "is_verified": bool(user_doc.get("is_verified")) or verification_status in VERIFIED_STATUSES,
        },
    }


@worker_profile_router.get("/setup")
async def get_profile_setup(current_user: User = Depends(require_role(UserRole.WORKER))):
    return await _setup_response(current_user, await _get_or_create_profile(current_user))


@worker_profile_router.put("/details")
async def save_profile_details(
    payload: ProfileDetailsUpdate, current_user: User = Depends(require_role(UserRole.WORKER))
):
    """Save setup progress, or edit a created profile (locked fields stay unchanged)."""
    doc = await _get_or_create_profile(current_user)
    updates = payload.model_dump(exclude_unset=True)
    # Job matching needs a service radius, so a blank value keeps the stored one
    if "service_radius_km" in updates and updates["service_radius_km"] is None:
        updates.pop("service_radius_km")
    created = doc.get("profile_setup_completed") is True
    in_setup = doc.get("profile_setup_completed") is False

    if not in_setup:
        updates.pop("profile_setup_step", None)
        for field, label in LOCKED_FIELDS.items():
            current = doc.get(field)
            if field in updates and current not in (None, "") and updates[field] != current:
                raise HTTPException(
                    status_code=403,
                    detail=f"{label} can't be changed after your profile is created. Please contact support.",
                )

    merged = {**doc, **updates}
    if created:
        errors = validate_complete_profile(merged)
        if errors:
            raise HTTPException(status_code=422, detail=_error_detail(errors))

    if "primary_skill" in updates or "additional_skills" in updates:
        updates["skills"] = _skills_from(merged)

    if updates:
        await db.worker_profiles.update_one({"user_id": current_user.id}, {"$set": updates})
    return await _setup_response(current_user, await _get_or_create_profile(current_user))


@worker_profile_router.post("/setup/complete")
async def complete_profile_setup(current_user: User = Depends(require_role(UserRole.WORKER))):
    doc = await _get_or_create_profile(current_user)
    if doc.get("profile_setup_completed") is not False:
        # Already created (or a repeated click): nothing to do
        return await _setup_response(current_user, doc)

    errors = validate_complete_profile(doc)
    if errors:
        raise HTTPException(status_code=422, detail=_error_detail(errors))

    updates: Dict[str, Any] = {
        "profile_setup_completed": True,
        "profile_completed_at": datetime.now(timezone.utc),
        "skills": _skills_from(doc),
        "additional_skills": [s for s in doc.get("additional_skills") or [] if s.lower() != doc["primary_skill"].lower()],
    }
    if doc.get("worker_type") == "freelancer":
        updates["worker_designation"] = None
        for field in SHOP_FIELDS:
            updates[field] = [] if isinstance(doc.get(field), list) else None
    elif OTHER_WORK_TYPE not in (doc.get("shop_work_types") or []):
        updates["shop_work_type_other"] = None

    # Conditional update so concurrent clicks complete the profile only once
    await db.worker_profiles.update_one(
        {"user_id": current_user.id, "profile_setup_completed": False}, {"$set": updates}
    )
    return await _setup_response(current_user, await _get_or_create_profile(current_user))
