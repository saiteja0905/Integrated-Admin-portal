"""Customer Profile: view and edit the signed-in customer's own profile.

Profile details live on the customer's existing `users` record; there is no separate
collection. Field rules (enforced here, not only in the UI):
- Full name: editable.
- Mobile number: fixed once real. Google sign-in accounts start with a generated
  placeholder number, which the customer can replace once with their real number.
- Email: fixed once present. Customers without one can add it once.
- Photo, gender, date of birth and address fields: optional and editable.
"""
import re
from datetime import date, datetime, timezone
from typing import Any, Dict, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, EmailStr, field_validator
from pymongo.errors import DuplicateKeyError

from server import UPLOAD_DIR, User, UserRole, db, normalize_phone, require_role

customer_profile_router = APIRouter(prefix="/api/customers/profile", tags=["customer_profile"])

GENDERS = ("male", "female", "other", "prefer_not_to_say")
PIN_CODE_RE = re.compile(r"^[1-9][0-9]{5}$")
UPLOADED_PHOTO_RE = re.compile(r"^/uploads/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$")
# Google sign-in accounts created before `phone_is_placeholder` existed got a generated 99xxxxxxxx number
LEGACY_GOOGLE_PHONE_RE = re.compile(r"^99[0-9]{8}$")
DEFAULT_PHONE = "9999999999"
OLDEST_BIRTH_YEAR = 1900


def phone_is_placeholder(doc: Dict[str, Any]) -> bool:
    """True when the account has no real mobile number yet (Google sign-in accounts)."""
    flag = doc.get("phone_is_placeholder")
    if flag is not None:
        return bool(flag)
    phone = doc.get("phone") or ""
    if not phone or phone == DEFAULT_PHONE:
        return True
    return bool(doc.get("google_uid")) and bool(LEGACY_GOOGLE_PHONE_RE.match(phone))


def auth_provider(doc: Dict[str, Any]) -> str:
    if doc.get("auth_provider") == "google" or doc.get("google_uid"):
        return "google"
    return "password"


class CustomerProfile(BaseModel):
    id: str
    name: str
    profile_photo_url: Optional[str] = None
    gender: Optional[str] = None
    date_of_birth: Optional[str] = None
    phone: Optional[str] = None  # None until a Google sign-in customer adds a real number
    phone_editable: bool
    email: Optional[str] = None
    email_editable: bool
    address: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    pin_code: Optional[str] = None
    auth_provider: str
    mobile_number_missing: bool


def to_profile(doc: Dict[str, Any]) -> CustomerProfile:
    placeholder = phone_is_placeholder(doc)
    return CustomerProfile(
        id=doc["id"],
        name=doc.get("name") or "User",
        profile_photo_url=doc.get("profile_photo_url"),
        gender=doc.get("gender"),
        date_of_birth=doc.get("date_of_birth"),
        phone=None if placeholder else doc.get("phone"),
        phone_editable=placeholder,
        email=doc.get("email") or None,
        email_editable=not doc.get("email"),
        address=doc.get("address"),
        city=doc.get("city"),
        state=doc.get("state"),
        pin_code=doc.get("pin_code"),
        auth_provider=auth_provider(doc),
        mobile_number_missing=placeholder,
    )


def _clean_text(value: Optional[str], max_len: int) -> Optional[str]:
    if value is None:
        return None
    value = re.sub(r"\s+", " ", str(value)).strip()
    if len(value) > max_len:
        raise ValueError(f"Must be at most {max_len} characters")
    return value or None


class CustomerProfileUpdate(BaseModel):
    """Fields a customer may send. Anything else (role, password, ...) is rejected."""

    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    profile_photo_url: Optional[str] = None
    gender: Optional[str] = None
    date_of_birth: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[EmailStr] = None
    address: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    pin_code: Optional[str] = None

    @field_validator("name")
    @classmethod
    def valid_name(cls, value):
        value = _clean_text(value, 100)
        if not value:
            raise ValueError("Full name is required")
        return value

    @field_validator("profile_photo_url")
    @classmethod
    def valid_photo(cls, value):
        return (value or "").strip() or None

    @field_validator("gender", mode="before")
    @classmethod
    def valid_gender(cls, value):
        if value in (None, ""):
            return None
        if value not in GENDERS:
            raise ValueError("Choose a gender from the list")
        return value

    @field_validator("date_of_birth", mode="before")
    @classmethod
    def valid_dob(cls, value):
        if value in (None, ""):
            return None
        try:
            born = date.fromisoformat(str(value).strip())
        except ValueError:
            raise ValueError("Enter a valid date of birth")
        if born > datetime.now(timezone.utc).date():
            raise ValueError("Date of birth cannot be in the future")
        if born.year < OLDEST_BIRTH_YEAR:
            raise ValueError("Enter a valid date of birth")
        return born.isoformat()

    @field_validator("phone", mode="before")
    @classmethod
    def valid_phone(cls, value):
        if value in (None, ""):
            return None
        phone = normalize_phone(str(value))
        if len(phone) != 10:
            raise ValueError("Enter a valid 10-digit mobile number")
        return phone

    @field_validator("email", mode="before")
    @classmethod
    def blank_email(cls, value):
        if isinstance(value, str):
            return value.strip().lower() or None
        return value

    @field_validator("address")
    @classmethod
    def valid_address(cls, value):
        return _clean_text(value, 300)

    @field_validator("city", "state")
    @classmethod
    def valid_place(cls, value):
        return _clean_text(value, 100)

    @field_validator("pin_code", mode="before")
    @classmethod
    def valid_pin(cls, value):
        if value in (None, ""):
            return None
        value = str(value).strip()
        if not PIN_CODE_RE.match(value):
            raise ValueError("Enter a valid 6-digit PIN code")
        return value


async def _load_customer(user_id: str) -> Dict[str, Any]:
    doc = await db.users.find_one({"id": user_id}, {"_id": 0, "password_hash": 0})
    if not doc:
        raise HTTPException(status_code=404, detail="Customer account not found")
    return doc


@customer_profile_router.get("", response_model=CustomerProfile)
async def get_customer_profile(current_user: User = Depends(require_role(UserRole.CUSTOMER))):
    return to_profile(await _load_customer(current_user.id))


@customer_profile_router.put("", response_model=CustomerProfile)
async def update_customer_profile(
    data: CustomerProfileUpdate,
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
):
    doc = await _load_customer(current_user.id)
    sent = data.model_dump(exclude_unset=True)
    updates: Dict[str, Any] = {}

    if "name" in sent:
        if data.name is None:
            raise HTTPException(status_code=400, detail="Full name is required")
        if data.name != doc.get("name"):
            updates["name"] = data.name
            # Google sign-in never replaces a name the customer chose
            updates["name_customized"] = True

    if "profile_photo_url" in sent:
        photo = data.profile_photo_url
        if photo != doc.get("profile_photo_url"):
            if photo is not None:
                if not UPLOADED_PHOTO_RE.match(photo):
                    raise HTTPException(status_code=400, detail="Profile pictures must be uploaded through the app.")
                if not (UPLOAD_DIR / photo.rsplit("/", 1)[-1]).is_file():
                    raise HTTPException(status_code=400, detail="That picture could not be found. Please upload it again.")
            updates["profile_photo_url"] = photo
            # Google sign-in never brings back a picture the customer replaced or removed
            updates["profile_photo_customized"] = True

    for field in ("gender", "date_of_birth", "address", "city", "state", "pin_code"):
        if field in sent and sent[field] != doc.get(field):
            updates[field] = sent[field]

    new_phone = None
    if "phone" in sent and data.phone is not None:
        if not phone_is_placeholder(doc):
            if data.phone != doc.get("phone"):
                raise HTTPException(status_code=400, detail="Your mobile number cannot be changed.")
        else:
            other = await db.users.find_one({"phone": data.phone, "id": {"$ne": doc["id"]}}, {"_id": 0, "id": 1})
            if other:
                raise HTTPException(status_code=400, detail="This mobile number is already registered to another account.")
            new_phone = data.phone

    new_email = None
    if "email" in sent and data.email is not None:
        current_email = (doc.get("email") or "").lower()
        if current_email:
            if data.email != current_email:
                raise HTTPException(status_code=400, detail="Your email address cannot be changed.")
        else:
            other = await db.users.find_one(
                {"email": {"$regex": f"^{re.escape(data.email)}$", "$options": "i"}, "id": {"$ne": doc["id"]}},
                {"_id": 0, "id": 1},
            )
            if other:
                raise HTTPException(status_code=400, detail="This email address is already registered to another account.")
            new_email = data.email

    now = datetime.now(timezone.utc)
    # Mobile number and email can be set only once: the filters make a second, concurrent save fail
    if new_phone:
        try:
            result = await db.users.update_one(
                {"id": doc["id"], "phone": doc.get("phone")},
                {"$set": {"phone": new_phone, "phone_is_placeholder": False, "profile_updated_at": now}},
            )
        except DuplicateKeyError:
            raise HTTPException(status_code=400, detail="This mobile number is already registered to another account.")
        if result.matched_count == 0:
            raise HTTPException(status_code=409, detail="Your mobile number was already saved. Please refresh the page.")

    if new_email:
        result = await db.users.update_one(
            {"id": doc["id"], "$or": [{"email": None}, {"email": ""}]},
            {"$set": {"email": new_email, "profile_updated_at": now}},
        )
        if result.matched_count == 0:
            raise HTTPException(status_code=409, detail="Your email address was already saved. Please refresh the page.")

    if updates:
        updates["profile_updated_at"] = now
        await db.users.update_one({"id": doc["id"]}, {"$set": updates})

    return to_profile(await _load_customer(current_user.id))
