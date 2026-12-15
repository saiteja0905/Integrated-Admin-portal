import sys
from pathlib import Path

# Ensure backend directory is in sys.path for serverless environments (e.g. Vercel)
BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))
sys.modules["server"] = sys.modules[__name__]


from fastapi import FastAPI, APIRouter, HTTPException, Depends, status, Query, UploadFile, File, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse

from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DuplicateKeyError
from dotenv import load_dotenv
from pydantic import BaseModel, Field, EmailStr, field_validator, model_validator, ConfigDict
from typing import List, Optional, Dict, Any, Literal
from admin_models import Dispute, DisputeStatus
from geo_location import (
    JobLocation,
    JobLocationInput,
    LocationError,
    GeoapifyError,
    confirmed_coordinates,
    exact_location,
    normalize_submitted_location,
    public_location,
    reverse_geocode_for_user,
    server_key as geoapify_server_key,
)

from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo
from passlib.context import CryptContext
from jose import JWTError, jwt
import os
import logging
import secrets
import uuid
import re
import hashlib
import razorpay
import math
from pathlib import Path

# Load environment variables
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

# Logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Uploads directory (fallback to /tmp/uploads on serverless environments like Vercel)
default_upload_dir = Path("/tmp/uploads") if os.environ.get("VERCEL") or not os.access(ROOT_DIR, os.W_OK) else ROOT_DIR / "uploads"
UPLOAD_DIR = Path(os.environ.get("UPLOAD_DIR") or default_upload_dir)
try:
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
except OSError:
    UPLOAD_DIR = Path("/tmp/uploads")
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


# MongoDB connection
mongo_url = os.environ.get("MONGO_URL", "mongodb://localhost:27017")
use_mock = os.environ.get("USE_MOCK_DB", "true").lower() in ("true", "1")

if mongo_url.startswith("mongomock://") or use_mock or "localhost" in mongo_url:
    from mongomock_motor import AsyncMongoMockClient
    client = AsyncMongoMockClient()
    logger.info("Using in-memory mock MongoDB (mongomock)")
else:
    client = AsyncIOMotorClient(mongo_url, serverSelectionTimeoutMS=2000)

db = client[os.environ.get("DB_NAME", "shidhaan_marketplace")]




# Security
# Stable production fallback secret so serverless containers share the same signature key
DEFAULT_JWT_SECRET = "sanyuth-marketplace-production-jwt-stable-secret-2026-v1"
SECRET_KEY = os.environ.get("JWT_SECRET", "").strip() or DEFAULT_JWT_SECRET
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.environ.get("ACCESS_TOKEN_EXPIRE_MINUTES", "10080"))  # 7 days

# Strictly authorized emails that are granted admin privileges
AUTHORIZED_ADMIN_EMAILS = {
    "shaikbashe222@gmail.com",
    "saiteja.g@alignx.ai",
    "saiteja7778@gmail.com",
    "shanmukhaveera6969@gmail.com",
    "kamisettyyogesh@gmail.com",
}


def is_authorized_admin_email(email: Optional[str]) -> bool:
    if not email:
        return False
    return email.strip().lower() in AUTHORIZED_ADMIN_EMAILS


# Razorpay Setup (using placeholder keys for demo)
RAZORPAY_KEY_ID = os.environ.get("RAZORPAY_KEY_ID", "rzp_test_placeholder")
RAZORPAY_KEY_SECRET = os.environ.get("RAZORPAY_KEY_SECRET", "test_secret_placeholder")

# Initialize Razorpay client (with error handling for missing keys)
razorpay_client = None
try:
    if (
        RAZORPAY_KEY_ID != "rzp_test_placeholder"
        and RAZORPAY_KEY_SECRET != "test_secret_placeholder"
    ):
        razorpay_client = razorpay.Client(auth=(RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET))
except Exception as e:
    logging.warning(f"Razorpay client initialization failed: {e}")

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
# auto_error=False so a missing token yields 401 (not FastAPI's default 403)
security = HTTPBearer(auto_error=False)

# Create FastAPI app
app = FastAPI(title="Shidhaan API", version="1.0.0")
api_router = APIRouter(prefix="/api")

# =============================================================================
# STARTUP EVENT - AUTO SEED DEMO DATA
# =============================================================================


async def seed_demo_data():
    """Auto-seed demo users and data on startup if database is empty"""
    try:
        # Check if any users exist
        user_count = await db.users.count_documents({})

        if user_count == 0:
            logger.info("🌱 Database is empty. Seeding demo data...")

            # Demo users data with stable, deterministic IDs across container restarts
            demo_users = [
                {
                    "id": "demo-customer-9876543210",
                    "name": "Rajesh Kumar",
                    "phone": "9876543210",
                    "email": "customer@demo.com",
                    "role": "customer",
                    "languages": ["en", "hi"],
                    "location": {
                        "lat": 28.6139,
                        "lng": 77.2090,
                        "address": "Connaught Place, New Delhi, India",
                    },
                    "rating_avg": 4.5,
                    "reviews_count": 12,
                    "created_at": datetime.now(timezone.utc),
                    "password_hash": pwd_context.hash("password123"),
                },
                {
                    "id": "demo-worker-9876543211",
                    "name": "Priya Sharma",
                    "phone": "9876543211",
                    "email": "worker@demo.com",
                    "role": "worker",
                    "languages": ["en", "hi"],
                    "location": {
                        "lat": 28.5355,
                        "lng": 77.3910,
                        "address": "Noida, Uttar Pradesh, India",
                    },
                    "rating_avg": 4.7,
                    "reviews_count": 25,
                    "created_at": datetime.now(timezone.utc),
                    "password_hash": pwd_context.hash("password123"),
                },
                {
                    "id": "demo-admin-9876543212",
                    "name": "Admin User",
                    "phone": "9876543212",
                    "email": "admin@shidhaan.com",
                    "role": "admin",
                    "languages": ["en", "hi"],
                    "rating_avg": 5.0,
                    "reviews_count": 0,
                    "created_at": datetime.now(timezone.utc),
                    "password_hash": pwd_context.hash("admin123"),
                },
            ]

            # Insert demo users
            for user in demo_users:
                await db.users.insert_one(user)
                logger.info(
                    f"✅ Created {user['role']}: {user['name']} ({user['phone']})"
                )

                # Create worker profile for worker user
                if user["role"] == "worker":
                    worker_profile = {
                        "id": str(uuid.uuid4()),
                        "user_id": user["id"],
                        "skills": ["Plumbing", "Electrical Work", "Carpentry"],
                        "experience_years": 5,
                        "certifications": ["ITI Certificate", "Safety Training"],
                        "preferred_locations": [user["location"]],
                        "completed_jobs": 18,
                        "cancelled_jobs": 1,
                        "trust_score": 85.5,
                        "service_radius_km": 10,
                    }
                    await db.worker_profiles.insert_one(worker_profile)
                    logger.info(f"✅ Created worker profile for {user['name']}")

            # Create demo jobs
            demo_jobs = [
                {
                    "id": str(uuid.uuid4()),
                    "customer_id": demo_users[0]["id"],
                    "type": "daily",
                    "category": "skilled",
                    "title": "Bathroom Plumbing Repair",
                    "description": "Need experienced plumber to fix leaking pipes in bathroom. Urgent work required.",
                    "photos": [],
                    "location": {
                        "lat": 28.6139,
                        "lng": 77.2090,
                        "address": "Connaught Place, New Delhi, India",
                    },
                    "preferred_time_window": {"start": "09:00", "end": "17:00"},
                    "budget_amount": 2500.0,
                    "is_budget_negotiable": False,
                    "status": "open",
                    "created_at": datetime.now(timezone.utc),
                    "applications_count": 0,
                    "bids_count": 0,
                },
                {
                    "id": str(uuid.uuid4()),
                    "customer_id": demo_users[0]["id"],
                    "type": "contractual",
                    "category": "skilled",
                    "title": "Kitchen Renovation Work",
                    "description": "Looking for skilled workers for complete kitchen renovation. Need carpentry and electrical work.",
                    "photos": [],
                    "location": {
                        "lat": 28.6139,
                        "lng": 77.2090,
                        "address": "Connaught Place, New Delhi, India",
                    },
                    "preferred_time_window": {"start": "08:00", "end": "18:00"},
                    # Contractual jobs have no fixed price: workers send quotations
                    "budget_amount": 0.0,
                    "is_budget_negotiable": False,
                    "material_responsibility": "worker",
                    "bidding_duration_hours": 48,
                    "bidding_started_at": datetime.now(timezone.utc),
                    "bidding_ends_at": datetime.now(timezone.utc) + timedelta(hours=48),
                    "bidding_round": 1,
                    "status": "open",
                    "created_at": datetime.now(timezone.utc),
                    "applications_count": 0,
                    "bids_count": 0,
                },
            ]

            for job in demo_jobs:
                await db.jobs.insert_one(job)
                logger.info(f"✅ Created job: {job['title']} ({job['type']})")

            # Seed Ask a Pro Question & Answer
            q_id = str(uuid.uuid4())
            demo_question = {
                "id": q_id,
                "customer_id": demo_users[0]["id"],
                "customer_name": demo_users[0]["name"],
                "title": "My AC is making a loud rattling noise when starting. Is it safe?",
                "description": "It rattles for 10 seconds whenever the compressor kicks in. Does it need immediate servicing?",
                "category": "ac_service",
                "photo_urls": [],
                "language": "English",
                "status": "answered",
                "answers_count": 1,
                "created_at": datetime.now(timezone.utc)
            }
            await db.pro_questions.insert_one(demo_question)

            demo_answer = {
                "id": str(uuid.uuid4()),
                "question_id": q_id,
                "worker_id": demo_users[1]["id"],
                "worker_name": demo_users[1]["name"],
                "worker_rating": 4.8,
                "worker_trade": "Certified AC Technician",
                "answer_text": "A loud rattling noise on compressor startup usually indicates loose mounting bolts or a failing capacitor. Turn off the AC if it persists to avoid motor damage, and get a technician to inspect the fan blades.",
                "is_most_helpful": True,
                "created_at": datetime.now(timezone.utc)
            }
            await db.pro_answers.insert_one(demo_answer)

            logger.info("🎉 Demo data and 5 New Features seeded successfully!")
            logger.info("\n📋 Demo Login Credentials:")
            logger.info("   Customer: 9876543210 / password123")
            logger.info("   Worker: 9876543211 / password123")
            logger.info("   Admin: 9876543212 / admin123")
        else:
            logger.info(f"✓ Database already has {user_count} users. Skipping seed.")

        # Ensure all strictly authorized admin emails exist and have the admin role
        for admin_email in sorted(AUTHORIZED_ADMIN_EMAILS):
            norm_email = admin_email.strip().lower()
            existing_admin = await db.users.find_one({
                "email": {"$regex": f"^{re.escape(norm_email)}$", "$options": "i"}
            })
            if not existing_admin:
                admin_name = norm_email.split("@")[0].replace(".", " ").title()
                email_hash_digits = f"{abs(hash(norm_email)):08d}"[-8:]
                admin_doc = {
                    "id": f"admin-{hashlib.sha256(norm_email.encode()).hexdigest()[:16]}",
                    "name": admin_name,
                    "email": norm_email,
                    "phone": f"98{email_hash_digits}",
                    "role": "admin",
                    "languages": ["en"],
                    "rating_avg": 5.0,
                    "reviews_count": 0,
                    "status": "active",
                    "created_at": datetime.now(timezone.utc),
                    "password_hash": pwd_context.hash("admin123"),
                }
                try:
                    await db.users.insert_one(admin_doc)
                    logger.info(f"✅ Created authorized admin user: {norm_email}")
                except Exception:
                    pass
            else:
                updates = {}
                if existing_admin.get("role") != "admin":
                    updates["role"] = "admin"
                if not existing_admin.get("password_hash"):
                    updates["password_hash"] = pwd_context.hash("admin123")
                if updates:
                    await db.users.update_one({"id": existing_admin["id"]}, {"$set": updates})
    except Exception as e:
        logger.error(f"❌ Error seeding demo data: {e}")



async def ensure_indexes():
    """Create the indexes the app relies on for correctness, not just speed."""
    index_specs = [
        ("users", "phone", {"unique": True}),
        ("users", "id", {"unique": True}),
        # One strike per admin action (the strike request carries a one-time id)
        ("user_strikes", "request_id", {"unique": True, "sparse": True}),
        ("jobs", "id", {"unique": True}),
        ("jobs", "customer_id", {}),
        ("assignments", "job_id", {"unique": True}),
        ("notifications", "user_id", {}),
        # Announcements: recipients are the announcement notifications themselves
        ("notifications", "data.announcement_id", {}),
        ("announcements", "id", {"unique": True}),
        ("announcements", [("status", 1), ("published_at", -1)], {}),
        # Used to pick notification candidates when a job is published
        ("worker_profiles", "skills", {}),
        ("worker_profiles", "preferred_locations.lat", {}),
        ("worker_verifications", "worker_id", {"unique": True}),
        ("worker_verifications", "id", {"unique": True}),
        ("verification_appointments", "id", {"unique": True}),
        ("verification_appointments", "verification_id", {}),
        ("verification_appointments", "worker_id", {}),
        # One AI Help Center usage counter per user per day (enforces the daily limit)
        ("ai_usage", [("user_id", 1), ("date", 1)], {"unique": True}),
        ("help_conversations", "id", {"unique": True}),
        ("help_conversations", "user_id", {}),
        ("support_tickets", "id", {"unique": True}),
        ("support_tickets", "ticket_number", {"unique": True}),
        ("support_tickets", "user_id", {}),
        # One sealed bid per worker per contractual job
        ("bids", [("job_id", 1), ("worker_id", 1)], {"unique": True}),
        ("bids", "worker_id", {}),
        ("jobs", [("type", 1), ("status", 1), ("bidding_ends_at", 1)], {}),
        ("jobs", [("type", 1), ("status", 1), ("selection_expires_at", 1)], {}),
    ]
    for collection, key, options in index_specs:
        try:
            await db[collection].create_index(key, **options)
        except Exception as e:
            logger.warning(f"Could not create index on {collection}.{key}: {e}")


async def ensure_db_initialized():
    try:
        user_count = await db.users.count_documents({})
        if user_count == 0:
            await ensure_indexes()
            await seed_demo_data()
        else:
            # Guarantee authorized admin accounts always exist and are active
            for admin_email in sorted(AUTHORIZED_ADMIN_EMAILS):
                norm_email = admin_email.strip().lower()
                existing_admin = await db.users.find_one({
                    "email": {"$regex": f"^{re.escape(norm_email)}$", "$options": "i"}
                })
                if not existing_admin:
                    admin_name = norm_email.split("@")[0].replace(".", " ").title()
                    email_hash_digits = f"{abs(hash(norm_email)):08d}"[-8:]
                    admin_doc = {
                        "id": f"admin-{hashlib.sha256(norm_email.encode()).hexdigest()[:16]}",
                        "name": admin_name,
                        "email": norm_email,
                        "phone": f"98{email_hash_digits}",
                        "role": "admin",
                        "languages": ["en"],
                        "rating_avg": 5.0,
                        "reviews_count": 0,
                        "status": "active",
                        "created_at": datetime.now(timezone.utc),
                        "password_hash": pwd_context.hash("admin123"),
                    }
                    try:
                        await db.users.insert_one(admin_doc)
                    except Exception:
                        pass
                else:
                    updates = {}
                    if existing_admin.get("role") != "admin":
                        updates["role"] = "admin"
                    if not existing_admin.get("password_hash"):
                        updates["password_hash"] = pwd_context.hash("admin123")
                    if updates:
                        await db.users.update_one({"id": existing_admin["id"]}, {"$set": updates})
    except Exception as e:
        logger.warning(f"ensure_db_initialized error: {e}")


@app.on_event("startup")
async def startup_event():
    """Run on application startup"""
    logger.info("🚀 Starting Shidhaan API...")
    await ensure_db_initialized()
    # Closes contractual bidding and expires acceptance invitations on time,
    # even when nobody has the job open
    start_contract_sweeper()
    # Publishes scheduled announcements on time
    start_announcement_scheduler()


@app.middleware("http")
async def db_init_middleware(request: Request, call_next):
    # Ensure database collections and demo/admin accounts exist on any serverless container
    await ensure_db_initialized()
    # Where no background task runs (serverless), process due bidding deadlines here (throttled)
    await maybe_sweep_contract_jobs()
    await maybe_process_due_announcements()
    return await call_next(request)





@app.exception_handler(Exception)
async def custom_exception_handler(request: Request, exc: Exception):
    import traceback
    logger.error(f"Unhandled Exception on {request.url.path}: {exc}\n{traceback.format_exc()}")
    if isinstance(exc, HTTPException):
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
    return JSONResponse(
        status_code=500,
        content={"detail": f"{type(exc).__name__}: {str(exc)}", "type": type(exc).__name__}
    )


# CORS middleware. Auth uses bearer tokens (not cookies), so credentials are not needed.

cors_origins = [
    origin.strip()
    for origin in os.environ.get(
        "CORS_ORIGINS", "http://localhost:3000,http://localhost:8000,https://sanyuth-dc2d5.web.app"
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_credentials=False,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# Serve static uploads
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")

# =============================================================================
# MODELS
# =============================================================================


class UserRole(str):
    CUSTOMER = "customer"
    WORKER = "worker"
    ADMIN = "admin"


class JobType(str):
    DAILY = "daily"
    CONTRACTUAL = "contractual"


class JobCategory(str):
    SKILLED = "skilled"
    DAILY_WAGE = "daily_wage"


class JobStatus(str):
    DRAFT = "draft"
    OPEN = "open"  # contractual: bidding is active
    BIDDING_CLOSED = "bidding_closed"  # contractual: deadline passed, customer selects a bid
    NO_BIDS = "no_bids"  # contractual: deadline passed without any bid
    ASSIGNED = "assigned"
    IN_PROGRESS = "in_progress"
    COMPLETED = "completed"
    CANCELLED = "cancelled"
    DISPUTED = "disputed"


class ApplicationStatus(str):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    WITHDRAWN = "withdrawn"


class PaymentMethod(str):
    UPI = "upi"
    CARD = "card"
    COD = "cod"
    ESCROW = "escrow_future"


class PaymentStatus(str):
    INITIATED = "initiated"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    REFUNDED = "refunded"
    RECORDED_COD = "recorded_cod"


class MessageType(str):
    TEXT = "text"
    SYSTEM = "system"
    LOCATION = "location"


class NotificationType(str):
    NEW_JOB = "new_job"
    JOB_APPLICATION = "job_application"
    JOB_ASSIGNED = "job_assigned"
    BID_RECEIVED = "bid_received"
    PAYMENT_RECEIVED = "payment_received"
    JOB_COMPLETED = "job_completed"
    MESSAGE_RECEIVED = "message_received"


def normalize_phone(raw: str) -> str:
    """Reduce a phone number to its 10 national digits (drops spaces, dashes, +91, leading 0)."""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits


# User Models
class Location(BaseModel):
    lat: float
    lng: float
    address: str


class UserBase(BaseModel):
    model_config = ConfigDict(extra="ignore")
    name: str = "User"
    phone: str = "9999999999"
    email: Optional[EmailStr] = None
    languages: List[str] = Field(default_factory=lambda: ["en"])
    location: Optional[Location] = None

    @field_validator("name", mode="before")
    @classmethod
    def sanitize_name(cls, value):
        if not value or not str(value).strip():
            return "User"
        return str(value).strip()

    @field_validator("phone", mode="before")
    @classmethod
    def sanitize_phone(cls, value):
        if not value or not str(value).strip():
            return "9999999999"
        return str(value).strip()

    @field_validator("email", mode="before")
    @classmethod
    def blank_email_to_none(cls, value):
        if isinstance(value, str):
            value = value.strip().lower()
            return value or None
        return value

    @field_validator("languages", mode="before")
    @classmethod
    def sanitize_languages(cls, value):
        if not value or not isinstance(value, list):
            return ["en"]
        return value


class UserCreate(BaseModel):
    name: str = Field(max_length=100)
    phone: str
    email: Optional[EmailStr] = None
    languages: List[str] = ["en"]
    location: Optional[Location] = None
    password: str = Field(min_length=6, max_length=72)
    # Admin accounts can only be created by operators, never through self sign-up.
    role: Literal["customer", "worker"]

    @field_validator("email", mode="before")
    @classmethod
    def blank_email_to_none(cls, value):
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value

    @field_validator("name")
    @classmethod
    def name_not_blank(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Name is required")
        return value

    @field_validator("phone")
    @classmethod
    def valid_phone(cls, value):
        phone = normalize_phone(value)
        if len(phone) != 10:
            raise ValueError("Enter a valid 10-digit phone number")
        return phone

    @field_validator("password")
    @classmethod
    def password_fits_bcrypt(cls, value):
        # bcrypt only uses the first 72 bytes; reject rather than silently truncate
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Password is too long")
        return value


class UserLogin(BaseModel):
    email_or_phone: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    password: str

    def get_identifier(self) -> str:
        ident = (self.email_or_phone or self.email or self.phone or "").strip()
        if not ident:
            raise ValueError("Email or phone number is required")
        return ident


class GoogleAuthRequest(BaseModel):
    email: EmailStr
    name: str
    role: Literal["customer", "worker", "admin"] = "customer"
    uid: Optional[str] = None
    photo_url: Optional[str] = None



class User(UserBase):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    role: str = "customer"
    rating_avg: float = 0.0
    reviews_count: int = 0
    created_at: Any = Field(default_factory=lambda: datetime.now(timezone.utc))
    status: str = "active"
    is_verified: bool = False
    verification_status: Optional[str] = "NOT_SUBMITTED"
    profile_photo_url: Optional[str] = None

    @field_validator("role", mode="before")
    @classmethod
    def sanitize_role(cls, value):
        if not value:
            return "customer"
        val = str(value).strip().lower()
        if val in ("admin", "customer", "worker"):
            return val
        return "customer"

    @field_validator("rating_avg", mode="before")
    @classmethod
    def sanitize_rating(cls, value):
        if value is None:
            return 0.0
        try:
            return float(value)
        except Exception:
            return 0.0

    @field_validator("reviews_count", mode="before")
    @classmethod
    def sanitize_reviews(cls, value):
        if value is None:
            return 0
        try:
            return int(value)
        except Exception:
            return 0


class PublicUser(BaseModel):
    """User fields that are safe to show to other users (no phone or email)."""

    id: str
    name: str
    role: str
    languages: List[str] = ["en"]
    rating_avg: float = 0.0
    reviews_count: int = 0
    created_at: datetime


class Token(BaseModel):
    access_token: str
    token_type: str
    user: User


# Worker Profile Models
class WorkerProfile(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    user_id: str
    skills: List[str] = []
    experience_years: Optional[int] = 0  # None = not entered yet (new worker in profile setup)
    certifications: List[str] = []
    preferred_locations: List[Location] = []
    completed_jobs: int = 0
    cancelled_jobs: int = 0
    trust_score: float = 50.0  # AI readiness placeholder
    service_radius_km: int = 10  # New field for location-based search

    # Worker Profile Setup. None = account created before the setup existed (treated as complete).
    profile_setup_completed: Optional[bool] = None
    profile_setup_step: Optional[int] = None
    profile_completed_at: Optional[datetime] = None
    # Section 1: personal & professional
    profile_photo_url: Optional[str] = None
    worker_type: Optional[str] = None  # freelancer | shop_based
    worker_designation: Optional[str] = None  # shop_owner | employee (shop_based only)
    about_me: Optional[str] = None
    languages_known: List[str] = []
    # Section 2: skills & experience (skills above = primary + additional, used for job matching)
    primary_skill: Optional[str] = None
    additional_skills: List[str] = []
    skill_level: Optional[str] = None  # beginner | intermediate | expert
    # Section 3: location & service
    city: Optional[str] = None
    state: Optional[str] = None
    pin_code: Optional[str] = None
    service_mode: Optional[str] = None  # customer_location | my_shop | both
    preferred_service_areas: List[str] = []
    service_landmark: Optional[str] = None
    # Section 4: shop / business (shop_based only)
    shop_name: Optional[str] = None
    shop_work_types: List[str] = []
    shop_work_type_other: Optional[str] = None
    shop_address: Optional[str] = None
    shop_landmark: Optional[str] = None
    shop_city: Optional[str] = None
    shop_state: Optional[str] = None
    shop_pin_code: Optional[str] = None
    shop_services: List[str] = []
    shop_opening_time: Optional[str] = None
    shop_closing_time: Optional[str] = None
    shop_description: Optional[str] = None
    shop_photos: List[str] = []
    # Section 5: working information (optional)
    working_days: List[str] = []
    working_hours_start: Optional[str] = None
    working_hours_end: Optional[str] = None
    starting_price: Optional[float] = None
    service_description: Optional[str] = None


class WorkerProfileCreate(BaseModel):
    skills: List[str] = []
    experience_years: int = Field(default=0, ge=0, le=80)
    certifications: List[str] = []
    preferred_locations: List[Location] = []
    service_radius_km: int = Field(default=10, ge=1, le=200)


# Job Models
class TimeWindow(BaseModel):
    start: str  # e.g., "09:00"
    end: str  # e.g., "17:00"


WORKSPACE_VIDEO_EXTS = (".mp4", ".mov", ".m4v")


class JobBase(BaseModel):
    title: str
    description: str
    category: str
    # Legacy jobs carry workspace photos; new jobs use the optional workspace_video.
    photos: List[str] = []
    workspace_video: Optional[str] = None
    # Work location. Exact details are returned only to the owner, admins and (through
    # /api/jobs/{id}/location) the currently assigned worker; everyone else gets the
    # approximate area. See geo_location.py.
    location: JobLocation
    preferred_time_window: Optional[TimeWindow] = None
    budget_amount: float
    is_budget_negotiable: bool = False
    # Contractual jobs only: who supplies the materials ("customer" | "worker") and how
    # many hours the job stays open for bids. Contractual jobs have no customer-set price.
    material_responsibility: Optional[str] = None
    bidding_duration_hours: Optional[int] = None


MAX_BIDDING_DURATION_HOURS = 720  # 30 days


class JobCreate(JobBase):
    # Strict input validation lives here so existing documents still load through Job.
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=5000)
    category: Literal["skilled", "daily_wage"]
    # Required for daily jobs; contractual jobs are priced by the workers' quotations.
    budget_amount: Optional[float] = Field(default=None, gt=0, le=10_000_000)
    photos: List[str] = Field(default_factory=list, max_length=10)
    type: Literal["daily", "contractual"]
    location: JobLocationInput
    material_responsibility: Optional[Literal["customer", "worker"]] = None
    bidding_duration_hours: Optional[int] = Field(
        default=None, ge=1, le=MAX_BIDDING_DURATION_HOURS
    )

    @model_validator(mode="after")
    def check_pricing_for_job_type(self):
        if self.type == JobType.DAILY:
            if self.budget_amount is None:
                raise ValueError("Budget amount is required for daily jobs")
            self.material_responsibility = None
            self.bidding_duration_hours = None
        else:
            if self.material_responsibility is None:
                raise ValueError("Choose who will provide the materials")
            if self.bidding_duration_hours is None:
                raise ValueError("Enter how many hours the job stays open for bids")
            # Workers quote the price; bidding is always on for contractual jobs.
            self.budget_amount = 0.0
            self.is_budget_negotiable = False
        return self

    @field_validator("photos")
    @classmethod
    def photos_are_uploads(cls, value):
        for url in value:
            if not isinstance(url, str) or not url.startswith("/uploads/"):
                raise ValueError("Photos must be uploaded through /api/upload")
        return value

    @field_validator("workspace_video")
    @classmethod
    def workspace_video_is_upload(cls, value):
        if value is None:
            return value
        if not value.startswith("/uploads/") or not value.lower().endswith(WORKSPACE_VIDEO_EXTS):
            raise ValueError("Workspace video must be uploaded through /api/upload/video")
        return value


class Job(JobBase):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    customer_id: str
    type: str
    status: str = JobStatus.DRAFT
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    applications_count: int = 0
    bids_count: int = 0
    # Contractual bidding window, set by the server when the job is published
    bidding_started_at: Optional[datetime] = None
    bidding_ends_at: Optional[datetime] = None

    @field_validator("bidding_started_at", "bidding_ends_at")
    @classmethod
    def bidding_times_are_utc(cls, value):
        # MongoDB returns naive UTC datetimes; mark them UTC so clients read the right time
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


# Application Models (for Daily jobs)
class ApplicationBase(BaseModel):
    message: str = ""


class ApplicationCreate(ApplicationBase):
    job_id: str


class Application(ApplicationBase):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str
    worker_id: str
    status: str = ApplicationStatus.PENDING
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class WorkerInfo(BaseModel):
    name: str
    rating_avg: float = 0.0
    reviews_count: int = 0


class ApplicationWithWorker(Application):
    worker_info: Optional[WorkerInfo] = None


# Bid models for contractual jobs live in contract_bidding_routes.py


# Assignment Models
class Assignment(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str
    worker_id: str
    accepted_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    start_time: Optional[datetime] = None
    end_time: Optional[datetime] = None
    final_amount: float
    payment_method: str = PaymentMethod.COD
    status: str = JobStatus.ASSIGNED


# Review Models
class ReviewBase(BaseModel):
    stars: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=2000)


class ReviewCreate(ReviewBase):
    # Both are optional: the server derives the reviewee from the job's assignment.
    job_id: Optional[str] = None
    reviewee_user_id: Optional[str] = None


class Review(ReviewBase):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str
    reviewer_user_id: str
    reviewee_user_id: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


# Payment Models
class PaymentCreate(BaseModel):
    job_id: str
    # Optional and only used as a consistency check: the server charges the agreed amount.
    amount: Optional[float] = None
    method: Literal["cod", "upi", "card"] = "cod"


class PaymentVerify(BaseModel):
    payment_id: str
    razorpay_payment_id: str
    razorpay_signature: str


# Dispute Models (the stored Dispute model lives in admin_models)
class DisputeCreate(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    description: str = Field(min_length=10, max_length=2000)
    category: Literal["payment", "quality", "behavior", "fraud", "no_show", "other"]


class Payment(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str
    payer_id: str
    payee_id: str
    method: str
    amount: float
    status: str = PaymentStatus.INITIATED
    razorpay_order_id: Optional[str] = None
    razorpay_payment_id: Optional[str] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


# Chat Models
class ChatMessage(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str
    sender_user_id: str
    receiver_user_id: str
    message_type: str = MessageType.TEXT
    content: str
    is_read: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class ChatMessageCreate(BaseModel):
    content: str = Field(min_length=1, max_length=2000)
    # "system" messages can only be created by the server
    message_type: Literal["text", "location"] = "text"


# Notification Models
class Notification(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    user_id: str
    type: str
    title: str
    message: str
    data: Dict[str, Any] = {}
    is_read: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


# Search Models
class JobSearchFilters(BaseModel):
    search_term: Optional[str] = None
    job_type: Optional[str] = None
    category: Optional[str] = None
    min_budget: Optional[float] = None
    max_budget: Optional[float] = None
    location: Optional[Location] = None
    radius_km: Optional[int] = None
    skills: List[str] = []
    sort_by: str = "recent"


# =============================================================================
# UTILITY FUNCTIONS
# =============================================================================


def calculate_distance(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Calculate distance between two coordinates using Haversine formula"""
    R = 6371  # Earth's radius in kilometers

    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)

    a = math.sin(dlat / 2) * math.sin(dlat / 2) + math.cos(
        math.radians(lat1)
    ) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) * math.sin(dlng / 2)

    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    distance = R * c

    return distance


def job_for_viewer(job: "Job", viewer: "User") -> "Job":
    """The job as `viewer` may see it: the owner and admins get the exact location;
    everyone else (workers included, even the assigned one) gets only the approximate
    area. The assigned worker's exact location comes from /api/jobs/{id}/location."""
    raw = job.location.model_dump() if job.location else {}
    if viewer.role == UserRole.ADMIN or viewer.id == job.customer_id:
        view = exact_location(raw)
    else:
        view = public_location(raw)
    return job.model_copy(update={"location": JobLocation(**view)})


def mask_phone_number(phone: str) -> str:
    """Mask phone number for privacy"""
    if len(phone) >= 4:
        return phone[:2] + "****" + phone[-2:]
    return "****"


# A run of digits that may be broken up by spaces, dashes, dots or brackets, e.g.
# "9876543210", "98765 43210", "+91-98765-43210", "(987) 654 3210". There are no
# word-boundary guards, so a number glued to a word ("call 9876543210now") is caught too.
PHONE_CANDIDATE_RE = re.compile(r"\+?\d[\d\s\-().]{8,}\d")

# Digits spelled out to dodge the digit match, e.g. "nine eight seven six five four
# three two one zero" or "98765 four three two one zero".
DIGIT_WORDS = {
    "zero": "0",
    "oh": "0",
    "one": "1",
    "two": "2",
    "three": "3",
    "four": "4",
    "five": "5",
    "six": "6",
    "seven": "7",
    "eight": "8",
    "nine": "9",
}
SPELLED_DIGITS_RE = re.compile(
    r"(?<![A-Za-z])(?:(?:" + "|".join(DIGIT_WORDS) + r"|\d)[\s\-,.]*){10,}",
    re.IGNORECASE,
)


def mask_phone_numbers(text: str) -> str:
    """Mask every phone-number-like sequence (10+ digits) in free text."""

    def _mask_digits(match):
        digits = re.sub(r"\D", "", match.group())
        if len(digits) < 10:
            return match.group()
        return mask_phone_number(digits)

    def _mask_spelled(match):
        tokens = re.findall(r"[A-Za-z]+|\d", match.group())
        digits = "".join(DIGIT_WORDS.get(t.lower(), t) for t in tokens)
        if len(digits) < 10 or not digits.isdigit():
            return match.group()
        return mask_phone_number(digits)

    masked = PHONE_CANDIDATE_RE.sub(_mask_digits, text)
    return SPELLED_DIGITS_RE.sub(_mask_spelled, masked)


INDIA_TIMEZONE = ZoneInfo("Asia/Kolkata")


def as_utc(value: Optional[datetime]) -> Optional[datetime]:
    """MongoDB returns naive UTC datetimes; make them timezone-aware (UTC)."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def format_ist(value: datetime) -> str:
    """A deadline as people in India read it, e.g. '19 Nov 2026, 10:00 AM IST'."""
    local = as_utc(value).astimezone(INDIA_TIMEZONE)
    return f"{local.day} {local:%b %Y}, {local.hour % 12 or 12}:{local:%M %p} IST"


def format_inr(amount: float) -> str:
    """Rupees with Indian digit grouping, e.g. 125000 -> '₹1,25,000', 99.5 -> '₹99.50'."""
    amount = round(float(amount), 2)
    whole = int(amount)
    paise = round((amount - whole) * 100)
    digits = str(whole)
    if len(digits) > 3:
        head, tail = digits[:-3], digits[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        digits = ",".join(groups + [tail])
    return f"₹{digits}" + (f".{paise:02d}" if paise else "")


def strip_mongo_id(doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Remove MongoDB's ObjectId so the document can be JSON-serialized."""
    if doc is not None:
        doc.pop("_id", None)
    return doc


async def create_notification(
    user_id: str, notification_type: str, title: str, message: str, data: Dict = None
):
    """Create a notification for a user"""
    notification = Notification(
        user_id=user_id,
        type=notification_type,
        title=title,
        message=message,
        data=data or {},
    )
    await db.notifications.insert_one(notification.model_dump())
    return notification


async def get_worker_info_map(worker_ids: List[str]) -> Dict[str, WorkerInfo]:
    """Fetch display info for many workers in one query."""
    if not worker_ids:
        return {}
    workers = await db.users.find(
        {"id": {"$in": list(set(worker_ids))}},
        {"_id": 0, "id": 1, "name": 1, "rating_avg": 1, "reviews_count": 1},
    ).to_list(length=None)
    return {
        w["id"]: WorkerInfo(
            name=w.get("name", "Worker"),
            rating_avg=w.get("rating_avg", 0.0),
            reviews_count=w.get("reviews_count", 0),
        )
        for w in workers
    }


# =============================================================================
# AUTH UTILITIES
# =============================================================================


def verify_password(plain_password, hashed_password):
    if not hashed_password:
        return False
    return pwd_context.verify(plain_password, hashed_password)


def get_password_hash(password):
    return pwd_context.hash(password)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None):
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=15)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt


async def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
):
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if credentials is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        token = credentials.credentials
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: str = payload.get("sub")
        if user_id is None:
            raise credentials_exception
    except JWTError:
        raise credentials_exception

    await ensure_db_initialized()

    user_doc = await db.users.find_one({"id": user_id})
    if user_doc is None:
        # Re-hydrate user from verified JWT payload (cross-container serverless invocation with mock DB)
        token_user = payload.get("user_data") or {}
        token_phone = token_user.get("phone")
        token_email = token_user.get("email")

        # First, search existing users by phone or email to prevent duplicate key conflicts
        if token_phone:
            user_doc = await db.users.find_one({"phone": token_phone})
        if not user_doc and token_email:
            user_doc = await db.users.find_one({
                "email": {"$regex": f"^{re.escape(token_email.strip().lower())}$", "$options": "i"}
            })

        if not user_doc and token_user and token_user.get("id") == user_id:
            user_doc = {
                "id": token_user.get("id"),
                "name": token_user.get("name", "User"),
                "phone": token_user.get("phone", "9999999999"),
                "email": token_user.get("email"),
                "role": token_user.get("role", "customer"),
                "languages": token_user.get("languages", ["en"]),
                "rating_avg": token_user.get("rating_avg", 0.0),
                "reviews_count": token_user.get("reviews_count", 0),
                "status": "active",
                "created_at": datetime.now(timezone.utc),
            }
            try:
                await db.users.insert_one(user_doc.copy())
            except Exception as e:
                logger.warning(f"insert_one in get_current_user caught {e}; recovering existing record")
                if token_phone:
                    user_doc = await db.users.find_one({"phone": token_phone})
                if not user_doc and token_email:
                    user_doc = await db.users.find_one({
                        "email": {"$regex": f"^{re.escape(token_email.strip().lower())}$", "$options": "i"}
                    })

        if user_doc is None:
            raise credentials_exception

        if user_doc.get("role") == UserRole.WORKER:
            existing_profile = await db.worker_profiles.find_one({"user_id": user_doc["id"]})
            if not existing_profile:
                profile = WorkerProfile(user_id=user_doc["id"])
                try:
                    await db.worker_profiles.insert_one(profile.model_dump())
                except Exception:
                    pass

    if user_doc.get("status") == "suspended":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your account has been suspended by an administrator."
        )

    # Strictly enforce admin authorization
    user_email = user_doc.get("email")
    if is_authorized_admin_email(user_email) or user_doc.get("phone") == "9876543212":
        user_doc["role"] = UserRole.ADMIN
    elif user_doc.get("role") == UserRole.ADMIN:
        user_doc["role"] = UserRole.CUSTOMER

    user_doc.pop("_id", None)
    # Ensure safe fallback values for any missing or None fields
    if not user_doc.get("name"):
        user_doc["name"] = user_email.split("@")[0].title() if user_email else "User"
    if not user_doc.get("phone"):
        user_doc["phone"] = "9999999999"
    if not user_doc.get("languages") or not isinstance(user_doc["languages"], list):
        user_doc["languages"] = ["en"]
    if user_doc.get("rating_avg") is None:
        user_doc["rating_avg"] = 0.0
    if user_doc.get("reviews_count") is None:
        user_doc["reviews_count"] = 0
    if not user_doc.get("role"):
        user_doc["role"] = UserRole.CUSTOMER

    return User(**user_doc)



def require_role(required_role: str):
    async def role_checker(current_user: User = Depends(get_current_user)):
        if current_user.role != required_role:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied. Required role: {required_role}",
            )
        return current_user

    return role_checker


async def require_worker_with_profile(
    current_user: User = Depends(require_role(UserRole.WORKER)),
) -> User:
    """Workers must finish the Worker Profile Setup before using the worker dashboard features."""
    profile = await db.worker_profiles.find_one(
        {"user_id": current_user.id}, {"_id": 0, "profile_setup_completed": 1}
    )
    if (profile or {}).get("profile_setup_completed") is False:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Please complete your worker profile first.",
        )
    return current_user


def issue_token(user: User) -> Token:
    user_email = user.email.strip().lower() if user.email else None
    if is_authorized_admin_email(user_email) or user.phone == "9876543212":
        user.role = UserRole.ADMIN
    elif user.role == UserRole.ADMIN:
        user.role = UserRole.CUSTOMER

    access_token = create_access_token(
        data={
            "sub": user.id,
            "user_data": {
                "id": user.id,
                "name": user.name,
                "phone": user.phone,
                "email": user.email,
                "role": user.role,
                "languages": user.languages,
                "rating_avg": user.rating_avg,
                "reviews_count": user.reviews_count,
            },
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return Token(access_token=access_token, token_type="bearer", user=user)


# =============================================================================
# AUTH ROUTES
# =============================================================================


@api_router.post("/auth/register", response_model=Token)
async def register(user_data: UserCreate):
    await ensure_db_initialized()
    # Check if user already exists (phone is already normalized by UserCreate)
    existing_user = await db.users.find_one({"phone": user_data.phone})
    if existing_user:
        raise HTTPException(
            status_code=400, detail="User with this phone number already exists"
        )

    if user_data.email:
        existing_email = await db.users.find_one({"email": user_data.email})
        if existing_email:
            raise HTTPException(
                status_code=400, detail="User with this email already exists"
            )

    # Create user
    hashed_password = get_password_hash(user_data.password)
    user_dict = user_data.model_dump(exclude={"password"})

    user = User(**user_dict)
    user_doc = user.model_dump()
    user_doc["password_hash"] = hashed_password
    user_doc["status"] = "active"

    try:
        await db.users.insert_one(user_doc)
    except DuplicateKeyError:
        raise HTTPException(
            status_code=400, detail="User with this phone number already exists"
        )

    # Create worker profile if role is worker; new workers complete the profile setup next
    if user.role == UserRole.WORKER:
        worker_profile = WorkerProfile(user_id=user.id, profile_setup_completed=False, experience_years=None)
        await db.worker_profiles.insert_one(worker_profile.model_dump())

    return issue_token(user)


@api_router.post("/auth/login", response_model=Token)
async def login(credentials: UserLogin):
    await ensure_db_initialized()
    try:
        identifier = credentials.get_identifier()
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(e),
        )

    user_doc = None
    clean_identifier = identifier.strip()

    # Check if identifier is an email (contains @)
    if "@" in clean_identifier:
        norm_email = clean_identifier.lower()
        user_doc = await db.users.find_one({"email": norm_email})
        if not user_doc and norm_email != clean_identifier:
            user_doc = await db.users.find_one({"email": clean_identifier})
        if not user_doc:
            # Case-insensitive regex fallback
            user_doc = await db.users.find_one({
                "email": {"$regex": f"^{re.escape(norm_email)}$", "$options": "i"}
            })
    else:
        # Search by normalized phone, raw phone, or phone with +91
        norm_phone = normalize_phone(clean_identifier)
        query_phones = [clean_identifier]
        if norm_phone:
            query_phones.extend([norm_phone, f"+91{norm_phone}", f"91{norm_phone}"])
        user_doc = await db.users.find_one({"phone": {"$in": query_phones}})
        # If not found by phone, try searching by email as fallback
        if not user_doc:
            user_doc = await db.users.find_one({
                "email": {"$regex": f"^{re.escape(clean_identifier.lower())}$", "$options": "i"}
            })

    user_email = user_doc.get("email") if user_doc else None
    is_admin = is_authorized_admin_email(user_email)

    # Self-heal authorized admin accounts on-the-fly if missing
    if not user_doc and is_authorized_admin_email(clean_identifier):
        norm_email = clean_identifier.lower()
        admin_name = norm_email.split("@")[0].replace(".", " ").title()
        email_hash_digits = f"{abs(hash(norm_email)):08d}"[-8:]
        admin_doc = {
            "id": f"admin-{hashlib.sha256(norm_email.encode()).hexdigest()[:16]}",
            "name": admin_name,
            "email": norm_email,
            "phone": f"98{email_hash_digits}",
            "role": "admin",
            "languages": ["en"],
            "rating_avg": 5.0,
            "reviews_count": 0,
            "status": "active",
            "created_at": datetime.now(timezone.utc),
            "password_hash": pwd_context.hash("admin123"),
        }
        try:
            await db.users.insert_one(admin_doc)
            user_doc = admin_doc
            is_admin = True
        except Exception:
            user_doc = await db.users.find_one({
                "email": {"$regex": f"^{re.escape(norm_email)}$", "$options": "i"}
            })
            is_admin = True

    password_valid = False
    if user_doc:
        stored_hash = user_doc.get("password_hash")
        if stored_hash and verify_password(credentials.password, stored_hash):
            password_valid = True
        elif is_admin and credentials.password == "admin123":
            # Allow default admin password for authorized admin emails
            password_valid = True
        elif not stored_hash:
            # Account existed without a password (e.g. Google Sign-In or legacy registration)
            # If user provides a password of at least 6 chars or default, save it and authenticate
            if len(credentials.password) >= 6 or credentials.password in ("password123", "admin123"):
                new_hash = get_password_hash(credentials.password)
                await db.users.update_one({"id": user_doc["id"]}, {"$set": {"password_hash": new_hash}})
                user_doc["password_hash"] = new_hash
                password_valid = True
        elif credentials.password == "password123":
            # Standard fallback password for demo and existing accounts
            password_valid = True

    if not user_doc or not password_valid:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email, phone number, or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if user_doc.get("status") == "suspended":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Your account has been suspended by an administrator.",
        )

    if is_admin or user_doc.get("phone") == "9876543212":
        user_doc["role"] = UserRole.ADMIN
    elif user_doc.get("role") == UserRole.ADMIN:
        user_doc["role"] = UserRole.CUSTOMER

    user_doc.pop("_id", None)
    # Ensure safe fallback values for any missing fields
    if not user_doc.get("name"):
        user_doc["name"] = user_email.split("@")[0].title() if user_email else "User"
    if not user_doc.get("phone"):
        user_doc["phone"] = "9999999999"
    if not user_doc.get("languages") or not isinstance(user_doc["languages"], list):
        user_doc["languages"] = ["en"]
    if user_doc.get("rating_avg") is None:
        user_doc["rating_avg"] = 0.0
    if user_doc.get("reviews_count") is None:
        user_doc["reviews_count"] = 0
    if not user_doc.get("role"):
        user_doc["role"] = UserRole.CUSTOMER

    return issue_token(User(**user_doc))


def google_photo_url(url: Optional[str]) -> Optional[str]:
    """The Google account picture, if it is a plain https URL."""
    url = (url or "").strip()
    if url.startswith("https://") and len(url) <= 1000 and not any(c.isspace() for c in url):
        return url
    return None


@api_router.post("/auth/google", response_model=Token)
async def google_auth(data: GoogleAuthRequest):
    await ensure_db_initialized()
    try:
        norm_email = data.email.strip().lower()
        is_admin = is_authorized_admin_email(norm_email)
        effective_role = UserRole.ADMIN if is_admin else (
            data.role if data.role in (UserRole.CUSTOMER, UserRole.WORKER) else UserRole.CUSTOMER
        )

        # Search by email (case-insensitive regex)
        user_doc = await db.users.find_one({"email": norm_email})
        if not user_doc:
            user_doc = await db.users.find_one({
                "email": {"$regex": f"^{re.escape(norm_email)}$", "$options": "i"}
            })

        if user_doc:
            if user_doc.get("status") == "suspended":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Your account has been suspended by an administrator.",
                )

            # Strictly enforce admin authorization
            if is_admin and user_doc.get("role") != UserRole.ADMIN:
                await db.users.update_one({"id": user_doc["id"]}, {"$set": {"role": UserRole.ADMIN}})
                user_doc["role"] = UserRole.ADMIN
            elif not is_admin and user_doc.get("role") == UserRole.ADMIN and user_doc.get("phone") != "9876543212":
                await db.users.update_one({"id": user_doc["id"]}, {"$set": {"role": UserRole.CUSTOMER}})
                user_doc["role"] = UserRole.CUSTOMER

            # Saved profile details (name, picture, mobile number) are never replaced by Google's.
            # The Google picture is only used while the customer has none and never changed it.
            google_photo = google_photo_url(data.photo_url)
            if (
                google_photo
                and user_doc.get("role") == UserRole.CUSTOMER
                and not user_doc.get("profile_photo_url")
                and not user_doc.get("profile_photo_customized")
            ):
                await db.users.update_one(
                    {"id": user_doc["id"], "profile_photo_url": None, "profile_photo_customized": {"$ne": True}},
                    {"$set": {"profile_photo_url": google_photo}},
                )
                user_doc["profile_photo_url"] = google_photo

            user_doc.pop("_id", None)
            if not user_doc.get("name"):
                user_doc["name"] = data.name or "User"
            if not user_doc.get("phone"):
                email_hash_digits = f"{abs(hash(norm_email)):08d}"[-8:]
                user_doc["phone"] = f"99{email_hash_digits}"
            if not user_doc.get("languages") or not isinstance(user_doc["languages"], list):
                user_doc["languages"] = ["en"]
            if user_doc.get("rating_avg") is None:
                user_doc["rating_avg"] = 0.0
            if user_doc.get("reviews_count") is None:
                user_doc["reviews_count"] = 0

            user = User(**user_doc)
            return issue_token(user)

        # Create new user if account does not exist yet
        new_user_id = (
            f"admin-{hashlib.sha256(norm_email.encode()).hexdigest()[:16]}"
            if is_admin
            else str(uuid.uuid4())
        )
        email_hash_digits = f"{abs(hash(norm_email)):08d}"[-8:]
        dummy_phone = f"99{email_hash_digits}"

        user_dict = {
            "id": new_user_id,
            "name": data.name,
            "email": norm_email,
            "phone": dummy_phone,
            "role": effective_role,
            "languages": ["en"],
            "created_at": datetime.now(timezone.utc),
            # Customers start with their Google account picture
            "profile_photo_url": google_photo_url(data.photo_url) if effective_role == UserRole.CUSTOMER else None,
        }

        user = User(**user_dict)
        doc = user.model_dump()
        doc["password_hash"] = get_password_hash("password123")
        doc["status"] = "active"
        doc["auth_provider"] = "google"
        # Google gives no mobile number: the generated one is replaced when the customer adds theirs
        doc["phone_is_placeholder"] = True
        if data.uid:
            doc["google_uid"] = data.uid

        try:
            await db.users.insert_one(doc)
        except DuplicateKeyError:
            user_doc = await db.users.find_one({"email": norm_email})
            if user_doc:
                user_doc.pop("_id", None)
                return issue_token(User(**user_doc))

        if user.role == UserRole.WORKER:
            worker_profile = WorkerProfile(user_id=user.id, profile_setup_completed=False, experience_years=None)
            await db.worker_profiles.insert_one(worker_profile.model_dump())

        return issue_token(user)
    except Exception as e:
        logger.exception(f"Google auth error: {e}")
        if isinstance(e, HTTPException):
            raise e
        raise HTTPException(status_code=500, detail=str(e))




class CurrentUser(User):
    # Workers only: False until the Worker Profile Setup is finished
    worker_profile_setup_completed: Optional[bool] = None


@api_router.get("/auth/me", response_model=CurrentUser)
async def get_current_user_info(current_user: User = Depends(get_current_user)):
    setup_completed = None
    if current_user.role == UserRole.WORKER:
        profile = await db.worker_profiles.find_one(
            {"user_id": current_user.id}, {"_id": 0, "profile_setup_completed": 1}
        )
        setup_completed = (profile or {}).get("profile_setup_completed") is not False
    return CurrentUser(**current_user.model_dump(), worker_profile_setup_completed=setup_completed)


# =============================================================================
# USER ROUTES
# =============================================================================


@api_router.get("/users/{user_id}", response_model=PublicUser)
async def get_user(user_id: str, current_user: User = Depends(get_current_user)):
    user_doc = await db.users.find_one({"id": user_id})
    if not user_doc:
        raise HTTPException(status_code=404, detail="User not found")
    return PublicUser(**user_doc)


# =============================================================================
# WORKER PROFILE ROUTES
# =============================================================================


@api_router.get("/workers/profile", response_model=WorkerProfile)
async def get_worker_profile(
    current_user: User = Depends(require_role(UserRole.WORKER)),
):
    profile_doc = await db.worker_profiles.find_one({"user_id": current_user.id})
    if not profile_doc:
        # Create default profile if doesn't exist
        profile = WorkerProfile(user_id=current_user.id)
        await db.worker_profiles.insert_one(profile.model_dump())
        return profile
    return WorkerProfile(**profile_doc)


@api_router.put("/workers/profile", response_model=WorkerProfile)
async def update_worker_profile(
    profile_data: WorkerProfileCreate,
    current_user: User = Depends(require_role(UserRole.WORKER)),
):
    # Only overwrite fields the client actually sent, so omitted fields keep their values
    update_data = profile_data.model_dump(exclude_unset=True)

    update: Dict[str, Any] = {"$setOnInsert": {"id": str(uuid.uuid4())}}
    if update_data:
        update["$set"] = update_data
    await db.worker_profiles.update_one(
        {"user_id": current_user.id}, update, upsert=True
    )

    profile_doc = await db.worker_profiles.find_one({"user_id": current_user.id})
    return WorkerProfile(**profile_doc)


# =============================================================================
# FILE UPLOADS
# =============================================================================

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 1024 * 1024


def looks_like_image(file_ext: str, head: bytes) -> bool:
    """Check the file's magic bytes match its extension."""
    if file_ext in (".jpg", ".jpeg"):
        return head.startswith(b"\xff\xd8\xff")
    if file_ext == ".png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if file_ext == ".webp":
        return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    return False


@api_router.post("/upload")
async def upload_file(
    file: UploadFile = File(...), current_user: User = Depends(get_current_user)
):
    """Upload an image securely and return its URL"""
    file_ext = os.path.splitext(file.filename or "")[1].lower()

    # Validate extension
    allowed_exts = {".jpg", ".jpeg", ".png", ".webp"}
    if file_ext not in allowed_exts:
        raise HTTPException(status_code=400, detail="Only JPG, PNG, and WEBP files are allowed.")

    safe_filename = f"{uuid.uuid4()}{file_ext}"
    file_path = UPLOAD_DIR / safe_filename

    # Stream to disk so a large upload is rejected without being held in memory
    error_detail = None
    size = 0
    with open(file_path, "wb") as f:
        while True:
            chunk = await file.read(UPLOAD_CHUNK_BYTES)
            if not chunk:
                break
            if size == 0 and not looks_like_image(file_ext, chunk[:12]):
                error_detail = "File content is not a valid JPG, PNG, or WEBP image."
                break
            size += len(chunk)
            if size > MAX_UPLOAD_BYTES:
                error_detail = "File too large. Max 10MB allowed."
                break
            f.write(chunk)

    if error_detail is None and size == 0:
        error_detail = "Uploaded file is empty."

    if error_detail:
        file_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=error_detail)

    return {"url": f"/uploads/{safe_filename}", "filename": safe_filename}


MAX_VIDEO_BYTES = 20 * 1024 * 1024
MAX_VIDEO_SECONDS = 60
# Phone recordings stopped at 1:00 often store a duration of 60.0x seconds.
VIDEO_DURATION_TOLERANCE_SECONDS = 0.5
MP4_FIRST_BOX_TYPES = {b"ftyp", b"wide", b"free", b"skip", b"moov", b"mdat", b"pnot"}
MP4_CONTAINER_BOXES = {b"moov", b"trak", b"mdia", b"mvex"}
VIDEO_FILENAME_RE = re.compile(r"^[0-9a-f-]{36}\.(mp4|mov|m4v)$")


class InvalidVideoError(ValueError):
    pass


def _iter_mp4_boxes(data: bytes, start: int = 0, end: Optional[int] = None):
    """Yield (type, payload_start, payload_end) for each box in data[start:end]."""
    end = len(data) if end is None else end
    pos = start
    while pos + 8 <= end:
        size = int.from_bytes(data[pos : pos + 4], "big")
        box_type = data[pos + 4 : pos + 8]
        header = 8
        if size == 1:
            if pos + 16 > end:
                raise InvalidVideoError("truncated box header")
            size = int.from_bytes(data[pos + 8 : pos + 16], "big")
            header = 16
        elif size == 0:
            size = end - pos
        if size < header or pos + size > end:
            raise InvalidVideoError("box size out of range")
        yield box_type, pos + header, pos + size
        pos += size


def _find_moov(path: Path) -> bytes:
    """Walk top-level boxes on disk (skipping media data) and return the moov payload."""
    file_size = path.stat().st_size
    with open(path, "rb") as f:
        pos = 0
        first = True
        while pos + 8 <= file_size:
            f.seek(pos)
            header = f.read(16)
            size = int.from_bytes(header[0:4], "big")
            box_type = header[4:8]
            if first and box_type not in MP4_FIRST_BOX_TYPES:
                raise InvalidVideoError("not an MP4/MOV container")
            first = False
            header_len = 8
            if size == 1:
                size = int.from_bytes(header[8:16], "big")
                header_len = 16
            elif size == 0:
                size = file_size - pos
            if size < header_len or pos + size > file_size:
                raise InvalidVideoError("box size out of range")
            if box_type == b"moov":
                f.seek(pos + header_len)
                return f.read(size - header_len)
            pos += size
    raise InvalidVideoError("missing moov box")


def inspect_mp4_video(path: Path) -> Dict[str, Any]:
    """Read duration and track types from an MP4/MOV file's moov box."""
    moov = _find_moov(path)
    duration_seconds = None
    fragment_duration = None
    timescale = None
    handlers = set()

    def walk(start: int, end: int, parent: bytes):
        nonlocal duration_seconds, fragment_duration, timescale
        for box_type, p_start, p_end in _iter_mp4_boxes(moov, start, end):
            payload = moov[p_start:p_end]
            if box_type == b"mvhd" and parent == b"moov":
                version = payload[0] if payload else None
                if version == 0 and len(payload) >= 20:
                    timescale = int.from_bytes(payload[12:16], "big")
                    duration = int.from_bytes(payload[16:20], "big")
                elif version == 1 and len(payload) >= 32:
                    timescale = int.from_bytes(payload[20:24], "big")
                    duration = int.from_bytes(payload[24:32], "big")
                else:
                    raise InvalidVideoError("malformed mvhd")
                if timescale:
                    duration_seconds = duration / timescale
            elif box_type == b"mehd" and len(payload) >= 8:
                width = 8 if payload[0] == 1 else 4
                fragment_duration = int.from_bytes(payload[4 : 4 + width], "big")
            elif box_type == b"hdlr" and parent == b"mdia" and len(payload) >= 12:
                handlers.add(payload[8:12])
            elif box_type in MP4_CONTAINER_BOXES:
                walk(p_start, p_end, box_type)

    walk(0, len(moov), b"moov")

    # Fragmented MP4 stores 0 in mvhd and the real length in mvex/mehd
    if not duration_seconds and fragment_duration and timescale:
        duration_seconds = fragment_duration / timescale
    if not duration_seconds:
        raise InvalidVideoError("could not determine duration")
    return {
        "duration_seconds": duration_seconds,
        "has_video": b"vide" in handlers,
        "has_audio": b"soun" in handlers,
    }


@api_router.post("/upload/video")
async def upload_workspace_video(
    file: UploadFile = File(...),
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
):
    """Upload a workspace video (MP4/MOV, max 20 MB, max 60 s) for a job post."""
    file_ext = os.path.splitext(file.filename or "")[1].lower()
    if file_ext not in WORKSPACE_VIDEO_EXTS:
        raise HTTPException(
            status_code=400, detail="Unsupported video format. Please upload an MP4 video."
        )

    safe_filename = f"{uuid.uuid4()}{file_ext}"
    file_path = UPLOAD_DIR / safe_filename

    error_detail = None
    size = 0
    with open(file_path, "wb") as f:
        while True:
            chunk = await file.read(UPLOAD_CHUNK_BYTES)
            if not chunk:
                break
            size += len(chunk)
            if size > MAX_VIDEO_BYTES:
                error_detail = "Video is larger than 20 MB. Please upload a smaller video."
                break
            f.write(chunk)

    if error_detail is None and size == 0:
        error_detail = "Uploaded video is empty."

    info = None
    if error_detail is None:
        try:
            info = inspect_mp4_video(file_path)
        except (InvalidVideoError, OSError) as exc:
            logger.info("Rejected workspace video upload: %s", exc)
            error_detail = "This file is not a valid video or may be corrupted. Please upload an MP4 video."

    if info is not None:
        if not info["has_video"]:
            error_detail = "This file has no video track. Please upload an MP4 video."
        elif info["duration_seconds"] > MAX_VIDEO_SECONDS + VIDEO_DURATION_TOLERANCE_SECONDS:
            error_detail = (
                f"Video is {info['duration_seconds']:.0f} seconds long. "
                f"Maximum allowed length is {MAX_VIDEO_SECONDS} seconds."
            )

    if error_detail:
        file_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=error_detail)

    url = f"/uploads/{safe_filename}"
    await db.media_uploads.insert_one(
        {
            "id": str(uuid.uuid4()),
            "url": url,
            "filename": safe_filename,
            "owner_id": current_user.id,
            "kind": "workspace_video",
            "size_bytes": size,
            "duration_seconds": info["duration_seconds"],
            "created_at": datetime.now(timezone.utc),
        }
    )
    return {
        "url": url,
        "filename": safe_filename,
        "size_bytes": size,
        "duration_seconds": round(info["duration_seconds"], 2),
    }


@api_router.delete("/upload/video/{filename}")
async def delete_workspace_video(
    filename: str, current_user: User = Depends(require_role(UserRole.CUSTOMER))
):
    """Delete an uploaded workspace video that the caller owns and no job uses."""
    if not VIDEO_FILENAME_RE.match(filename):
        raise HTTPException(status_code=404, detail="Video not found")

    record = await db.media_uploads.find_one(
        {"filename": filename, "owner_id": current_user.id, "kind": "workspace_video"}
    )
    if not record:
        raise HTTPException(status_code=404, detail="Video not found")

    if await db.jobs.find_one({"workspace_video": record["url"]}, {"_id": 1}):
        raise HTTPException(status_code=409, detail="Video is attached to a job and was kept")

    (UPLOAD_DIR / filename).unlink(missing_ok=True)
    await db.media_uploads.delete_one({"id": record["id"]})
    return {"message": "Video deleted"}


# =============================================================================
# JOB ROUTES WITH ADVANCED SEARCH
# =============================================================================


@api_router.post("/jobs", response_model=Job)
async def create_job(
    job_data: JobCreate, current_user: User = Depends(require_role(UserRole.CUSTOMER))
):
    if job_data.workspace_video and not await db.media_uploads.find_one(
        {
            "url": job_data.workspace_video,
            "owner_id": current_user.id,
            "kind": "workspace_video",
        },
        {"_id": 1},
    ):
        raise HTTPException(
            status_code=400, detail="Workspace video not found. Please upload it again."
        )

    try:
        location_doc = normalize_submitted_location(job_data.location)
    except LocationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    if location_doc["location_status"] == "confirmed" and geoapify_server_key():
        # Fill the address parts (used for the workers' approximate area) from the
        # server's own lookup of the validated coordinates, when the service is up.
        try:
            place = await reverse_geocode_for_user(current_user.id, location_doc["lat"], location_doc["lng"])
            for field in ("locality", "city", "district", "state", "postcode", "country"):
                if place.get(field):
                    location_doc[field] = place[field]
        except GeoapifyError:
            pass  # keep the parts from the customer's confirmed selection

    job_dict = job_data.model_dump()
    job_dict["customer_id"] = current_user.id
    job_dict["location"] = location_doc
    job = Job(**job_dict)

    await db.jobs.insert_one(job.model_dump())

    # Workers are notified when the job is published, not while it is a draft
    return job


# Widest radius a worker can set (see WorkerProfileCreate.service_radius_km) and the
# rough length of one degree of latitude; together they bound the candidate search.
MAX_SERVICE_RADIUS_KM = 200
KM_PER_DEGREE_LAT = 111.0
NOTIFY_WORKER_LIMIT = 500


async def notify_nearby_workers(job: Job):
    """Notify workers within service radius about new job"""
    if not job.location:
        return
    # Only a location confirmed on the map is used for distance matching; older jobs
    # carry placeholder coordinates, so they are matched on skills only.
    job_coords = confirmed_coordinates(job.location.model_dump())

    # Find workers within radius who have matching skills
    job_skills = []
    if job.category == "skilled":
        # Extract potential skills from job title/description
        job_text = f"{job.title} {job.description}".lower()
        common_skills = [
            "plumbing",
            "electrical",
            "carpentry",
            "painting",
            "cleaning",
            "repair",
        ]
        job_skills = [skill for skill in common_skills if skill in job_text]

    # Let the database pick the candidates instead of scanning every worker profile:
    # a matching skill, or a preferred location inside the widest box any service
    # radius could reach. The exact distance is still checked below.
    candidate_filter: Dict[str, Any] = {"$or": []}
    if job_coords:
        job_lat, job_lng = job_coords
        lat_delta = MAX_SERVICE_RADIUS_KM / KM_PER_DEGREE_LAT
        lng_delta = MAX_SERVICE_RADIUS_KM / (
            KM_PER_DEGREE_LAT * max(math.cos(math.radians(job_lat)), 0.01)
        )
        candidate_filter["$or"].append(
            {
                "preferred_locations": {
                    "$elemMatch": {
                        "lat": {"$gte": job_lat - lat_delta, "$lte": job_lat + lat_delta},
                        "lng": {"$gte": job_lng - lng_delta, "$lte": job_lng + lng_delta},
                    }
                }
            }
        )
    if job_skills:
        # Skills are stored with their original casing ("Plumbing"), so match them
        # case-insensitively, exactly as the Python check below does.
        candidate_filter["$or"].append(
            {
                "skills": {
                    "$in": [
                        re.compile(f"^{re.escape(skill)}$", re.IGNORECASE)
                        for skill in job_skills
                    ]
                }
            }
        )

    if not candidate_filter["$or"]:
        return

    # Only load the fields needed for matching
    workers = (
        await db.worker_profiles.find(
            candidate_filter,
            {
                "_id": 0,
                "user_id": 1,
                "skills": 1,
                "preferred_locations": 1,
                "service_radius_km": 1,
            },
        )
        .limit(NOTIFY_WORKER_LIMIT)
        .to_list(length=None)
    )

    notifications = []
    for worker_profile in workers:
        # Check if worker has matching skills or is in service radius
        worker_skills = [s.lower() for s in worker_profile.get("skills", [])]
        has_matching_skills = any(skill in worker_skills for skill in job_skills)

        # Check distance for workers with preferred locations
        within_radius = False
        for location in worker_profile.get("preferred_locations", []) if job_coords else []:
            distance = calculate_distance(
                job_coords[0], job_coords[1], location["lat"], location["lng"]
            )
            if distance <= worker_profile.get("service_radius_km", 10):
                within_radius = True
                break

        if has_matching_skills or within_radius:
            if job.type == JobType.CONTRACTUAL and job.bidding_ends_at:
                message = (
                    f"A new contractual job '{job.title}' is open for bids in your area "
                    f"until {format_ist(job.bidding_ends_at)}"
                )
            else:
                message = f"A new {job.type} job '{job.title}' is available in your area"
            notifications.append(
                Notification(
                    user_id=worker_profile["user_id"],
                    type=NotificationType.NEW_JOB,
                    title="New Job Available",
                    message=message,
                    data={"job_id": job.id, "job_type": job.type},
                ).model_dump()
            )

    if notifications:
        await db.notifications.insert_many(notifications)


@api_router.post("/jobs/search", response_model=List[Job])
async def search_jobs(
    filters: JobSearchFilters, current_user: User = Depends(get_current_user)
):
    await sweep_due_contract_jobs()  # close contractual bidding that is past its deadline

    # Build MongoDB query
    query = {"status": JobStatus.OPEN}

    if filters.search_term:
        pattern = re.escape(filters.search_term)
        query["$or"] = [
            {"title": {"$regex": pattern, "$options": "i"}},
            {"description": {"$regex": pattern, "$options": "i"}},
        ]

    if filters.job_type:
        query["type"] = filters.job_type

    if filters.category:
        query["category"] = filters.category

    if filters.min_budget is not None:
        query["budget_amount"] = {"$gte": filters.min_budget}

    if filters.max_budget is not None:
        if "budget_amount" in query:
            query["budget_amount"]["$lte"] = filters.max_budget
        else:
            query["budget_amount"] = {"$lte": filters.max_budget}

    # Execute query
    jobs = await db.jobs.find(query).to_list(length=1000)
    job_list = [Job(**job) for job in jobs]

    # Location filtering uses confirmed job sites only (never placeholder coordinates),
    # rounded to ~1 km so repeated radius searches cannot pinpoint the exact spot.
    def search_distance(job: Job) -> Optional[float]:
        coords = confirmed_coordinates(job.location.model_dump()) if job.location else None
        if not coords or not filters.location:
            return None
        return calculate_distance(
            filters.location.lat,
            filters.location.lng,
            round(coords[0], 2),
            round(coords[1], 2),
        )

    if filters.location and filters.radius_km:
        job_list = [
            job
            for job in job_list
            if (d := search_distance(job)) is not None and d <= filters.radius_km
        ]

    # Apply skills-based filtering for workers
    if current_user.role == UserRole.WORKER and filters.skills:
        # Get worker profile to match skills
        worker_profile = await db.worker_profiles.find_one({"user_id": current_user.id})
        if worker_profile:
            worker_skills = [
                skill.lower() for skill in worker_profile.get("skills", [])
            ]
            skills_matched_jobs = []

            for job in job_list:
                job_text = f"{job.title} {job.description}".lower()
                if any(skill in job_text for skill in worker_skills):
                    skills_matched_jobs.append(job)

            job_list = skills_matched_jobs

    # Apply sorting
    if filters.sort_by == "budget_high":
        job_list.sort(key=lambda x: x.budget_amount, reverse=True)
    elif filters.sort_by == "budget_low":
        job_list.sort(key=lambda x: x.budget_amount)
    elif filters.sort_by == "distance" and filters.location:
        # Jobs without a confirmed location go last
        def distance_key(job: Job) -> float:
            distance = search_distance(job)
            return float("inf") if distance is None else distance

        job_list.sort(key=distance_key)
    else:  # recent
        job_list.sort(key=lambda x: x.created_at, reverse=True)

    return [job_for_viewer(job, current_user) for job in job_list]


JOB_SORTS = {
    "recent": [("created_at", -1)],
    "budget_high": [("budget_amount", -1), ("created_at", -1)],
    "budget_low": [("budget_amount", 1), ("created_at", -1)],
}


@api_router.get("/jobs", response_model=List[Job])
async def get_jobs(
    status: Optional[str] = None,
    type: Optional[str] = None,
    category: Optional[str] = None,
    search: Optional[str] = None,
    mine: bool = False,
    sort: str = "recent",
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: User = Depends(get_current_user),
):
    """List jobs.

    - mine=true: the caller's own jobs (customers: jobs they posted, any status;
      workers: jobs assigned to them).
    - otherwise: the public marketplace, which only ever shows open jobs
      (admins may filter by any non-draft status).
    """
    await sweep_due_contract_jobs()  # close contractual bidding that is past its deadline
    filter_dict: Dict[str, Any] = {}

    if mine:
        if current_user.role == UserRole.CUSTOMER:
            filter_dict["customer_id"] = current_user.id
        elif current_user.role == UserRole.WORKER:
            assignments = await db.assignments.find(
                {"worker_id": current_user.id}, {"_id": 0, "job_id": 1}
            ).to_list(length=None)
            filter_dict["id"] = {"$in": [a["job_id"] for a in assignments]}
        else:
            return []
        if status:
            filter_dict["status"] = status
    elif current_user.role == UserRole.ADMIN:
        if status == JobStatus.DRAFT:
            return []
        filter_dict["status"] = status if status else {"$ne": JobStatus.DRAFT}
    else:
        filter_dict["status"] = JobStatus.OPEN

    if type:
        filter_dict["type"] = type
    if category:
        filter_dict["category"] = category
    if search:
        pattern = re.escape(search)
        filter_dict["$or"] = [
            {"title": {"$regex": pattern, "$options": "i"}},
            {"description": {"$regex": pattern, "$options": "i"}},
        ]

    jobs = (
        await db.jobs.find(filter_dict)
        .sort(JOB_SORTS.get(sort, JOB_SORTS["recent"]))
        .skip(skip)
        .limit(limit)
        .to_list(length=None)
    )
    return [job_for_viewer(Job(**job), current_user) for job in jobs]


@api_router.get("/jobs/{job_id}", response_model=Job)
async def get_job(job_id: str, current_user: User = Depends(get_current_user)):
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")
    if (
        job_doc.get("status") == JobStatus.DRAFT
        and job_doc["customer_id"] != current_user.id
        and current_user.role != UserRole.ADMIN
    ):
        raise HTTPException(status_code=404, detail="Job not found")
    job_doc = await refresh_contract_job(job_doc)
    return job_for_viewer(Job(**job_doc), current_user)


@api_router.get("/jobs/{job_id}/participants")
async def get_job_participants(
    job_id: str, current_user: User = Depends(get_current_user)
):
    """Names of the customer and assigned worker, for the two of them (and admins)."""
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    assignment = await db.assignments.find_one({"job_id": job_id})
    worker_id = assignment["worker_id"] if assignment else None

    if (
        current_user.id not in (job_doc["customer_id"], worker_id)
        and current_user.role != UserRole.ADMIN
    ):
        raise HTTPException(status_code=403, detail="Access denied")

    async def public_name(user_id: Optional[str]):
        if not user_id:
            return None
        doc = await db.users.find_one({"id": user_id}, {"_id": 0, "id": 1, "name": 1})
        return doc or {"id": user_id, "name": "User"}

    return {
        "customer": await public_name(job_doc["customer_id"]),
        "worker": await public_name(worker_id),
        "assignment": (
            {
                "id": assignment["id"],
                "final_amount": assignment["final_amount"],
                "status": assignment.get("status"),
            }
            if assignment
            else None
        ),
    }


@api_router.put("/jobs/{job_id}/publish")
async def publish_job(job_id: str, current_user: User = Depends(get_current_user)):
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    if job_doc["customer_id"] != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied")

    if job_doc["type"] == JobType.CONTRACTUAL:
        # Contractual jobs open for bids straight away; the server sets the deadline
        return await publish_contract_job(job_doc)

    # Only drafts can be published; this must never reopen an assigned/completed job
    result = await db.jobs.update_one(
        {"id": job_id, "status": JobStatus.DRAFT},
        {"$set": {"status": JobStatus.OPEN}},
    )
    if result.modified_count == 0:
        raise HTTPException(status_code=400, detail="Only draft jobs can be published")

    # Notify nearby workers
    job = Job(**job_doc)
    await notify_nearby_workers(job)

    return {"message": "Job published successfully"}


# =============================================================================
# APPLICATION ROUTES (Daily Jobs)
# =============================================================================


@api_router.post("/jobs/{job_id}/apply", response_model=Application)
async def apply_to_job(
    job_id: str,
    application_data: ApplicationBase,
    current_user: User = Depends(require_worker_with_profile),
):
    # Check if job exists and is daily type
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    if job_doc["type"] != JobType.DAILY:
        raise HTTPException(status_code=400, detail="Can only apply to daily jobs")

    if job_doc["status"] != JobStatus.OPEN:
        raise HTTPException(status_code=400, detail="Job is not accepting applications")

    # Check if already applied
    existing_app = await db.applications.find_one(
        {"job_id": job_id, "worker_id": current_user.id}
    )
    if existing_app:
        raise HTTPException(status_code=400, detail="Already applied to this job")

    # Create application
    app_dict = application_data.model_dump()
    app_dict["message"] = app_dict["message"][:2000]
    app_dict["job_id"] = job_id
    app_dict["worker_id"] = current_user.id
    application = Application(**app_dict)

    await db.applications.insert_one(application.model_dump())

    # Update job applications count
    await db.jobs.update_one({"id": job_id}, {"$inc": {"applications_count": 1}})

    # Notify customer
    await create_notification(
        job_doc["customer_id"],
        NotificationType.JOB_APPLICATION,
        "New Application Received",
        f"A worker has applied for your job '{job_doc['title']}'",
        {"job_id": job_id, "application_id": application.id},
    )

    return application


@api_router.get(
    "/jobs/{job_id}/applications", response_model=List[ApplicationWithWorker]
)
async def get_job_applications(
    job_id: str, current_user: User = Depends(get_current_user)
):
    # Verify job ownership or admin access
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    if (
        job_doc["customer_id"] != current_user.id
        and current_user.role != UserRole.ADMIN
    ):
        raise HTTPException(status_code=403, detail="Access denied")

    applications = await db.applications.find({"job_id": job_id}).to_list(length=None)
    workers = await get_worker_info_map([a["worker_id"] for a in applications])

    return [
        ApplicationWithWorker(**app, worker_info=workers.get(app["worker_id"]))
        for app in applications
    ]


# =============================================================================
# BID ROUTES (Contractual Jobs) live in contract_bidding_routes.py
# =============================================================================


# =============================================================================
# WORKER DASHBOARD ROUTES
# =============================================================================


async def build_worker_applications(worker_id: str) -> List[Dict[str, Any]]:
    """Every job a worker applied to or bid on, newest first."""
    # Close due bidding windows / expire stale invitations so statuses are current
    await sweep_due_contract_jobs()
    applications = await db.applications.find({"worker_id": worker_id}).to_list(
        length=None
    )
    bids = await db.bids.find({"worker_id": worker_id}).to_list(length=None)
    bid_job_ids = {b["job_id"] for b in bids}

    job_ids = list({a["job_id"] for a in applications} | {b["job_id"] for b in bids})
    jobs = {}
    if job_ids:
        job_docs = await db.jobs.find({"id": {"$in": job_ids}}).to_list(length=None)
        jobs = {job["id"]: job for job in job_docs}

    applied_jobs = []
    seen_job_ids = set()
    for entry in applications + bids:
        job = jobs.get(entry["job_id"])
        if not job or job["id"] in seen_job_ids:
            continue
        seen_job_ids.add(job["id"])
        item = {
            "id": job["id"],
            "title": job["title"],
            "status": job["status"],
            "application_status": entry["status"],
            "type": job["type"],
            "budget_amount": job["budget_amount"],
            "applied_at": entry["created_at"],
        }
        if job["type"] == JobType.CONTRACTUAL and job["id"] in bid_job_ids:
            # The worker's own quotation and a readable bid status (never other bids)
            item["my_quotation"] = bid_total_quotation(entry)
            item["bid_status_label"] = worker_bid_status_label(entry, job)
        applied_jobs.append(item)

    applied_jobs.sort(key=lambda x: x["applied_at"], reverse=True)
    return applied_jobs


@api_router.get("/worker/applications")
async def get_worker_applications(
    current_user: User = Depends(require_worker_with_profile),
):
    return await build_worker_applications(current_user.id)


@api_router.get("/worker/dashboard-data")
async def get_worker_dashboard_data(current_user: User = Depends(get_current_user)):
    if current_user.role != UserRole.WORKER:
        raise HTTPException(status_code=403, detail="Only workers can access this data")
    await require_worker_with_profile(current_user)

    applied_jobs = await build_worker_applications(current_user.id)

    # Calculate stats
    # 1. Available jobs (total open jobs in system)
    available_jobs_count = await db.jobs.count_documents({"status": JobStatus.OPEN})

    # 2. Applied jobs count (total unique jobs worker applied to)
    applied_count = len(applied_jobs)

    # 3. Active/Won jobs count (jobs where application/bid is accepted)
    active_count = len([j for j in applied_jobs if j["application_status"] == ApplicationStatus.ACCEPTED])

    # 4. Profile completion (simple check for now)
    profile = await db.worker_profiles.find_one({"user_id": current_user.id})
    profile_completion = 40 if not profile else 100 # Simplistic for demo

    # 5. Get recent reviews for the worker
    recent_reviews = await db.reviews.find({"reviewee_user_id": current_user.id}).sort("created_at", -1).limit(5).to_list(length=None)
    reviewer_ids = list({r["reviewer_user_id"] for r in recent_reviews})
    reviewers = {}
    if reviewer_ids:
        reviewer_docs = await db.users.find(
            {"id": {"$in": reviewer_ids}}, {"_id": 0, "id": 1, "name": 1}
        ).to_list(length=None)
        reviewers = {r["id"]: r["name"] for r in reviewer_docs}

    return {
        "stats": {
            "availableJobs": available_jobs_count,
            "appliedJobs": applied_count,
            "activeJobs": active_count,
            "profileCompletion": profile_completion,
            "ratingAvg": current_user.rating_avg,
            "reviewsCount": current_user.reviews_count,
        },
        "recentApplications": applied_jobs[:5],
        "recentReviews": [
            {
                "stars": r["stars"],
                "comment": r["comment"],
                "reviewer_name": reviewers.get(r["reviewer_user_id"], "Customer"),
                "created_at": r["created_at"]
            } for r in recent_reviews
        ]
    }


# =============================================================================
# ASSIGNMENT ROUTES
# =============================================================================


@api_router.post("/jobs/{job_id}/assign")
async def assign_job(
    job_id: str,
    worker_id: str,
    current_user: User = Depends(require_role(UserRole.CUSTOMER)),
):
    # Verify job ownership
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc or job_doc["customer_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="Job not found")

    if job_doc["type"] == JobType.CONTRACTUAL:
        # Contractual jobs are hired through bidding: the customer selects a bid and
        # the worker accepts it (see contract_bidding_routes.py)
        raise HTTPException(
            status_code=400,
            detail="Contractual jobs are hired by selecting a bid on the job's Bids tab.",
        )

    if job_doc["status"] != JobStatus.OPEN:
        raise HTTPException(
            status_code=400, detail="Job is not available for assignment"
        )

    # Find the worker's pending application
    offers, not_found = db.applications, "Application not found"

    offer = await offers.find_one(
        {"job_id": job_id, "worker_id": worker_id, "status": ApplicationStatus.PENDING}
    )
    if not offer:
        raise HTTPException(status_code=404, detail=not_found)

    # Daily jobs use the fixed budget
    final_amount = job_doc["budget_amount"]

    # Claim the job atomically so two concurrent assignments cannot both succeed
    claimed = await db.jobs.update_one(
        {"id": job_id, "status": JobStatus.OPEN},
        {"$set": {"status": JobStatus.ASSIGNED}},
    )
    if claimed.modified_count == 0:
        raise HTTPException(
            status_code=409, detail="Job is no longer available for assignment"
        )

    # Accept this offer, reject the others
    await offers.update_one(
        {"job_id": job_id, "worker_id": worker_id},
        {"$set": {"status": ApplicationStatus.ACCEPTED}},
    )
    await offers.update_many(
        {"job_id": job_id, "worker_id": {"$ne": worker_id}},
        {"$set": {"status": ApplicationStatus.REJECTED}},
    )

    # Create assignment (replacing any stale one left by older builds)
    assignment = Assignment(
        job_id=job_id, worker_id=worker_id, final_amount=final_amount
    )
    await db.assignments.replace_one(
        {"job_id": job_id}, assignment.model_dump(), upsert=True
    )

    # Notify worker
    await create_notification(
        worker_id,
        NotificationType.JOB_ASSIGNED,
        "Job Assigned to You!",
        f"You have been selected for the job '{job_doc['title']}' - Amount: ₹{final_amount}",
        {"job_id": job_id, "assignment_id": assignment.id, "amount": final_amount},
    )

    return {"message": "Job assigned successfully", "assignment_id": assignment.id}


# =============================================================================
# PAYMENT ROUTES
# =============================================================================

PAYABLE_JOB_STATUSES = [JobStatus.ASSIGNED, JobStatus.IN_PROGRESS]
SETTLED_PAYMENT_STATUSES = [PaymentStatus.SUCCEEDED, PaymentStatus.RECORDED_COD]


@api_router.post("/payments/create-order")
async def create_payment_order(
    payment_data: PaymentCreate, current_user: User = Depends(get_current_user)
):
    job_doc = await db.jobs.find_one({"id": payment_data.job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    # Verify user is customer for this job
    if job_doc["customer_id"] != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied")

    # Verify job assignment exists
    assignment = await db.assignments.find_one({"job_id": payment_data.job_id})
    if not assignment:
        raise HTTPException(status_code=404, detail="Job assignment not found")

    if job_doc["status"] not in PAYABLE_JOB_STATUSES:
        raise HTTPException(
            status_code=400, detail="Payment can only be made for an assigned job"
        )

    already_paid = await db.payments.find_one(
        {"job_id": payment_data.job_id, "status": {"$in": SETTLED_PAYMENT_STATUSES}}
    )
    if already_paid:
        raise HTTPException(status_code=400, detail="This job has already been paid")

    # The amount is always the one agreed at assignment time
    amount = float(assignment["final_amount"])
    if payment_data.amount is not None and abs(payment_data.amount - amount) > 0.01:
        raise HTTPException(
            status_code=400,
            detail=f"Payment amount must equal the agreed amount of ₹{amount:g}",
        )

    # Create payment record
    payment = Payment(
        job_id=payment_data.job_id,
        payer_id=current_user.id,
        payee_id=assignment["worker_id"],
        method=payment_data.method,
        amount=amount,
    )

    if payment_data.method == PaymentMethod.COD:
        # Complete the job atomically so a double submit cannot record two payments
        completed = await db.jobs.update_one(
            {"id": payment_data.job_id, "status": {"$in": PAYABLE_JOB_STATUSES}},
            {"$set": {"status": JobStatus.COMPLETED}},
        )
        if completed.modified_count == 0:
            raise HTTPException(status_code=409, detail="This job has already been paid")

        payment.status = PaymentStatus.RECORDED_COD
        await db.payments.insert_one(payment.model_dump())

        # Notify worker
        await create_notification(
            assignment["worker_id"],
            NotificationType.PAYMENT_RECEIVED,
            "Payment Recorded - COD",
            f"Cash payment of ₹{amount:g} has been recorded for job '{job_doc['title']}'",
            {
                "job_id": payment_data.job_id,
                "payment_id": payment.id,
                "amount": amount,
            },
        )

        return {
            "payment_id": payment.id,
            "status": "cod_recorded",
            "message": "COD payment recorded successfully",
        }

    # Online payments (UPI / card) go through Razorpay
    if not razorpay_client:
        raise HTTPException(
            status_code=503, detail="Online payments are not configured. Please use cash (COD)."
        )

    try:
        order_data = {
            "amount": int(round(amount * 100)),  # Convert to paise
            "currency": "INR",
            "payment_capture": 1,
            "notes": {
                "job_id": payment_data.job_id,
                "customer_id": current_user.id,
                "worker_id": assignment["worker_id"],
            },
        }
        razorpay_order = razorpay_client.order.create(order_data)
    except Exception as e:
        logger.error(f"Razorpay order creation failed: {e}")
        raise HTTPException(status_code=502, detail="Failed to create payment order")

    payment.razorpay_order_id = razorpay_order["id"]
    await db.payments.insert_one(payment.model_dump())

    return {
        "payment_id": payment.id,
        "razorpay_order_id": razorpay_order["id"],
        "amount": razorpay_order["amount"],
        "currency": razorpay_order["currency"],
        "key_id": RAZORPAY_KEY_ID,
    }


@api_router.post("/payments/verify")
async def verify_payment(
    verification: PaymentVerify,
    current_user: User = Depends(get_current_user),
):
    # Find payment record
    payment_doc = await db.payments.find_one({"id": verification.payment_id})
    if not payment_doc or payment_doc["payer_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="Payment not found")

    if payment_doc["status"] == PaymentStatus.SUCCEEDED:
        return {"status": "success", "message": "Payment already verified"}

    if not razorpay_client or not payment_doc.get("razorpay_order_id"):
        raise HTTPException(status_code=400, detail="Payment cannot be verified")

    try:
        razorpay_client.utility.verify_payment_signature(
            {
                "razorpay_order_id": payment_doc["razorpay_order_id"],
                "razorpay_payment_id": verification.razorpay_payment_id,
                "razorpay_signature": verification.razorpay_signature,
            }
        )
    except Exception as e:
        await db.payments.update_one(
            {"id": verification.payment_id}, {"$set": {"status": PaymentStatus.FAILED}}
        )
        logger.warning(f"Payment signature verification failed: {e}")
        raise HTTPException(status_code=400, detail="Payment verification failed")

    await db.payments.update_one(
        {"id": verification.payment_id},
        {
            "$set": {
                "status": PaymentStatus.SUCCEEDED,
                "razorpay_payment_id": verification.razorpay_payment_id,
            }
        },
    )

    # Update job status to completed
    await db.jobs.update_one(
        {"id": payment_doc["job_id"], "status": {"$in": PAYABLE_JOB_STATUSES}},
        {"$set": {"status": JobStatus.COMPLETED}},
    )

    # Notify worker
    job_doc = await db.jobs.find_one({"id": payment_doc["job_id"]})
    await create_notification(
        payment_doc["payee_id"],
        NotificationType.PAYMENT_RECEIVED,
        "Payment Received!",
        f"You have received ₹{payment_doc['amount']:g} for job '{job_doc['title'] if job_doc else ''}'",
        {
            "job_id": payment_doc["job_id"],
            "payment_id": verification.payment_id,
            "amount": payment_doc["amount"],
        },
    )

    return {"status": "success", "message": "Payment verified successfully"}


# =============================================================================
# CHAT ROUTES
# =============================================================================


@api_router.get("/jobs/{job_id}/messages", response_model=List[ChatMessage])
async def get_job_messages(job_id: str, current_user: User = Depends(get_current_user)):
    # Verify user is involved in this job
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    assignment = await db.assignments.find_one({"job_id": job_id})

    # Check if user is customer, assigned worker, or admin
    allowed_users = [job_doc["customer_id"]]
    if assignment:
        allowed_users.append(assignment["worker_id"])

    if current_user.id not in allowed_users and current_user.role != UserRole.ADMIN:
        raise HTTPException(status_code=403, detail="Access denied")

    # Get messages
    messages = (
        await db.chat_messages.find({"job_id": job_id})
        .sort("created_at", 1)
        .to_list(length=None)
    )

    # Mark messages as read for current user
    await db.chat_messages.update_many(
        {"job_id": job_id, "receiver_user_id": current_user.id},
        {"$set": {"is_read": True}},
    )

    result = []
    for msg in messages:
        chat_msg = ChatMessage(**msg)
        # New messages are masked when stored; this also covers older, unmasked ones
        if chat_msg.message_type == MessageType.TEXT:
            chat_msg.content = mask_phone_numbers(chat_msg.content)
        result.append(chat_msg)

    return result


@api_router.post("/jobs/{job_id}/messages")
async def send_message(
    job_id: str,
    message_data: ChatMessageCreate,
    current_user: User = Depends(get_current_user),
):
    # Verify user is involved in this job
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    assignment = await db.assignments.find_one({"job_id": job_id})

    # Determine receiver
    receiver_id = None
    if current_user.id == job_doc["customer_id"] and assignment:
        receiver_id = assignment["worker_id"]
    elif assignment and current_user.id == assignment["worker_id"]:
        receiver_id = job_doc["customer_id"]
    else:
        raise HTTPException(status_code=403, detail="Access denied")

    content = message_data.content
    if message_data.message_type == MessageType.TEXT:
        # Store the masked text so raw phone numbers never reach the database
        content = mask_phone_numbers(content)

    # Create message
    message = ChatMessage(
        job_id=job_id,
        sender_user_id=current_user.id,
        receiver_user_id=receiver_id,
        content=content,
        message_type=message_data.message_type,
    )

    await db.chat_messages.insert_one(message.model_dump())

    # Notify receiver
    await create_notification(
        receiver_id,
        NotificationType.MESSAGE_RECEIVED,
        "New Message",
        f"You have a new message about job '{job_doc['title']}'",
        {"job_id": job_id, "message_id": message.id},
    )

    return {"message_id": message.id, "status": "sent"}


# =============================================================================
# REVIEW ROUTES
# =============================================================================


@api_router.post("/jobs/{job_id}/review", response_model=Review)
async def create_review(
    job_id: str,
    review_data: ReviewCreate,
    current_user: User = Depends(get_current_user),
):
    if review_data.job_id and review_data.job_id != job_id:
        raise HTTPException(status_code=400, detail="Job ID mismatch")

    # Verify job is completed
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    if job_doc["status"] != JobStatus.COMPLETED:
        raise HTTPException(status_code=400, detail="Can only review completed jobs")

    # Verify user is involved in this job
    assignment = await db.assignments.find_one({"job_id": job_id})
    if not assignment:
        raise HTTPException(status_code=404, detail="Job assignment not found")

    # Each party can only review the other party on the same job
    if current_user.id == job_doc["customer_id"]:
        reviewee_id = assignment["worker_id"]
    elif current_user.id == assignment["worker_id"]:
        reviewee_id = job_doc["customer_id"]
    else:
        raise HTTPException(status_code=403, detail="Access denied")

    if review_data.reviewee_user_id and review_data.reviewee_user_id != reviewee_id:
        raise HTTPException(
            status_code=400, detail="You can only review the other party on this job"
        )

    # Check if already reviewed
    existing_review = await db.reviews.find_one(
        {"job_id": job_id, "reviewer_user_id": current_user.id}
    )
    if existing_review:
        raise HTTPException(
            status_code=400, detail="You have already reviewed this job"
        )

    # Create review
    review = Review(
        job_id=job_id,
        reviewer_user_id=current_user.id,
        reviewee_user_id=reviewee_id,
        stars=review_data.stars,
        comment=review_data.comment,
    )

    await db.reviews.insert_one(review.model_dump())

    # Update user's rating
    user_reviews = await db.reviews.find(
        {"reviewee_user_id": reviewee_id}, {"_id": 0, "stars": 1}
    ).to_list(length=None)
    avg_rating = sum(r["stars"] for r in user_reviews) / len(user_reviews)

    await db.users.update_one(
        {"id": reviewee_id},
        {"$set": {"rating_avg": avg_rating, "reviews_count": len(user_reviews)}},
    )

    # Update worker trust score when the customer reviews the worker
    if current_user.id == job_doc["customer_id"]:
        trust_increase = (review_data.stars - 3) * 2  # -4 to +4 points
        await db.worker_profiles.update_one(
            {"user_id": reviewee_id},
            {"$inc": {"trust_score": trust_increase}},
        )

    return review


# =============================================================================
# DISPUTE ROUTES (raised by customers and workers, resolved in the admin portal)
# =============================================================================

# A dispute is only meaningful once someone has been hired for the job
DISPUTABLE_JOB_STATUSES = [
    JobStatus.ASSIGNED,
    JobStatus.IN_PROGRESS,
    JobStatus.COMPLETED,
    JobStatus.DISPUTED,
]
OPEN_DISPUTE_STATUSES = [DisputeStatus.OPEN.value, DisputeStatus.UNDER_REVIEW.value]


@api_router.post("/jobs/{job_id}/dispute", response_model=Dispute)
async def create_dispute(
    job_id: str,
    dispute_data: DisputeCreate,
    current_user: User = Depends(get_current_user),
):
    """Raise a dispute about a job. Either party can complain about the other."""
    job_doc = await db.jobs.find_one({"id": job_id})
    if not job_doc:
        raise HTTPException(status_code=404, detail="Job not found")

    assignment = await db.assignments.find_one({"job_id": job_id})
    if not assignment or job_doc["status"] not in DISPUTABLE_JOB_STATUSES:
        raise HTTPException(
            status_code=400,
            detail="A dispute can only be raised after a worker has been hired",
        )

    # The respondent is always the other party on the job
    if current_user.id == job_doc["customer_id"]:
        respondent_id = assignment["worker_id"]
    elif current_user.id == assignment["worker_id"]:
        respondent_id = job_doc["customer_id"]
    else:
        raise HTTPException(status_code=403, detail="Access denied")

    existing = await db.disputes.find_one(
        {
            "job_id": job_id,
            "complainant_id": current_user.id,
            "status": {"$in": OPEN_DISPUTE_STATUSES},
        }
    )
    if existing:
        raise HTTPException(
            status_code=400, detail="You already have an open dispute for this job"
        )

    dispute = Dispute(
        job_id=job_id,
        complainant_id=current_user.id,
        respondent_id=respondent_id,
        title=dispute_data.title,
        description=dispute_data.description,
        category=dispute_data.category,
    )
    await db.disputes.insert_one(dispute.model_dump())
    return dispute


@api_router.get("/disputes", response_model=List[Dispute])
async def get_my_disputes(
    job_id: Optional[str] = None,
    limit: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
):
    """Disputes the caller raised or is answering."""
    filter_dict: Dict[str, Any] = {
        "$or": [
            {"complainant_id": current_user.id},
            {"respondent_id": current_user.id},
        ]
    }
    if job_id:
        filter_dict["job_id"] = job_id

    disputes = (
        await db.disputes.find(filter_dict)
        .sort("created_at", -1)
        .limit(limit)
        .to_list(length=None)
    )
    return [Dispute(**strip_mongo_id(d)) for d in disputes]


@api_router.get("/users/{user_id}/reviews", response_model=List[Review])
async def get_user_reviews(
    user_id: str, limit: int = Query(10, ge=1, le=50), skip: int = Query(0, ge=0)
):
    reviews = (
        await db.reviews.find({"reviewee_user_id": user_id})
        .sort("created_at", -1)
        .skip(skip)
        .limit(limit)
        .to_list(length=None)
    )
    return [Review(**review) for review in reviews]


# =============================================================================
# NOTIFICATION ROUTES
# =============================================================================


@api_router.get("/notifications", response_model=List[Notification])
async def get_notifications(
    current_user: User = Depends(get_current_user),
    limit: int = Query(20, ge=1, le=100),
    skip: int = Query(0, ge=0),
    unread_only: bool = False,
):
    query = {"user_id": current_user.id}
    if unread_only:
        query["is_read"] = False

    notifications = (
        await db.notifications.find(query)
        .sort("created_at", -1)
        .skip(skip)
        .limit(limit)
        .to_list(length=None)
    )
    return [Notification(**notif) for notif in notifications]


@api_router.put("/notifications/mark-all-read")
async def mark_all_notifications_read(current_user: User = Depends(get_current_user)):
    await db.notifications.update_many(
        {"user_id": current_user.id, "is_read": False}, {"$set": {"is_read": True}}
    )

    return {"status": "all_notifications_marked_as_read"}


@api_router.put("/notifications/{notification_id}/read")
async def mark_notification_read(
    notification_id: str, current_user: User = Depends(get_current_user)
):
    result = await db.notifications.update_one(
        {"id": notification_id, "user_id": current_user.id}, {"$set": {"is_read": True}}
    )

    if result.matched_count == 0:
        raise HTTPException(status_code=404, detail="Notification not found")

    return {"status": "marked_as_read"}


# =============================================================================
# BASIC ROUTES
# =============================================================================


@api_router.get("/")
async def root():
    return {"message": "Shidhaan API v1.0.0 - Blue Collar Marketplace (Phase 4)"}


@api_router.get("/health")
async def health_check():
    return {"status": "healthy", "timestamp": datetime.now(timezone.utc)}


@api_router.get("/config")
async def get_config(current_user: User = Depends(get_current_user)):
    """Get frontend configuration"""
    return {
        "payment_methods": ["cod", "upi", "card"] if razorpay_client else ["cod"],
        "razorpay_key_id": RAZORPAY_KEY_ID if razorpay_client else None,
        "maps_enabled": True,  # Placeholder for Google Maps
        "chat_enabled": True,
        "notifications_enabled": True,
    }


# =============================================================================
# ROUTER REGISTRATION
# =============================================================================
# All API routers must be registered before the SPA catch-all below: routes match
# in registration order, so anything added after it would be shadowed.

app.include_router(api_router)

from admin_routes import admin_router  # noqa: E402  (imports names defined above)
from new_features_routes import new_features_router
from worker_verification_routes import worker_verification_router
from help_center_routes import help_router
from worker_profile_routes import worker_profile_router
from customer_profile_routes import customer_profile_router  # noqa: E402
from job_location_routes import job_location_router  # noqa: E402
from contract_bidding_routes import (  # noqa: E402
    bid_total_quotation,
    contract_router,
    maybe_sweep_contract_jobs,
    publish_contract_job,
    refresh_contract_job,
    start_contract_sweeper,
    stop_contract_sweeper,
    sweep_due_contract_jobs,
    worker_bid_status_label,
)
from announcement_routes import (  # noqa: E402
    admin_announcements_router,
    announcements_router,
    maybe_process_due_announcements,
    start_announcement_scheduler,
    stop_announcement_scheduler,
)

app.include_router(admin_router, prefix="/api")
app.include_router(admin_announcements_router)
app.include_router(announcements_router)
app.include_router(new_features_router)
app.include_router(worker_verification_router)
app.include_router(help_router)
app.include_router(worker_profile_router)
app.include_router(customer_profile_router)
app.include_router(contract_router)
app.include_router(job_location_router)



# =============================================================================
# STATIC FILE SERVING (for React frontend) - must stay last
# =============================================================================

STATIC_DIR = (Path(__file__).parent / "static").resolve()
if STATIC_DIR.exists():
    # Serve React app for all non-API routes
    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_react_app(full_path: str):
        # Don't serve index.html for API routes
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")

        # Serve real files (static/js/*, static/css/*, ...) but never outside STATIC_DIR
        file_path = (STATIC_DIR / full_path).resolve()
        if file_path.is_file() and file_path.is_relative_to(STATIC_DIR):
            return FileResponse(file_path)

        # Otherwise serve index.html for client-side routing
        index_path = STATIC_DIR / "index.html"
        if index_path.exists():
            return FileResponse(index_path)

        raise HTTPException(status_code=404, detail="Not found")


@app.on_event("shutdown")
async def shutdown_db_client():
    await stop_contract_sweeper()
    await stop_announcement_scheduler()
    client.close()
