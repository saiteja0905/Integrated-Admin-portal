# Pydantic models for Sanyuth Features 1 - 5
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime, timezone
import uuid

# =============================================================================
# FEATURE 2: JOB CHAINING / DAY PLANNER MODELS
# =============================================================================

class PlannerTimelineItem(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    type: Literal["job", "travel", "suggestion"]
    job_id: Optional[str] = None
    title: str
    category: Optional[str] = None
    location: str
    # Exact coordinates only for the worker's own active, map-confirmed jobs
    lat: Optional[float] = None
    lng: Optional[float] = None
    start_time: str  # e.g., "10:00 AM"
    end_time: str    # e.g., "12:00 PM"
    estimated_duration_minutes: int
    estimated_earnings: float = 0.0
    # None when there are no confirmed coordinates to measure from (never guessed)
    distance_km: Optional[float] = None
    travel_time_minutes: Optional[int] = None
    status: str = "scheduled"  # "scheduled", "completed", "suggested"

class WorkerDayPlan(BaseModel):
    worker_id: str
    date: str  # e.g., "2026-10-04"
    total_estimated_earnings: float
    total_jobs_count: int
    timeline: List[PlannerTimelineItem]
    suggested_jobs: List[PlannerTimelineItem]

class QuickBidRequest(BaseModel):
    job_id: str
    bid_amount: float
    visiting_charge: float = 0.0
    message: str = "1-Tap Day Planner Bid"


# =============================================================================
# FEATURE 4: FAIR START FOR NEW WORKERS MODELS
# =============================================================================

class NewWorkerEligibility(BaseModel):
    worker_id: str
    worker_name: str
    kyc_verified: bool
    completed_jobs: int
    is_eligible: bool
    intro_jobs_remaining: int
    badge_label: str = "New on Sanyuth"
    quality_status: str = "good"  # "good", "paused_rating_too_low"
    rating_avg: float = 5.0

class NewWorkerBidHighlight(BaseModel):
    bid_id: str
    worker_id: str
    worker_name: str
    is_new_worker: bool
    intro_jobs_completed: int
    badge_labels: List[str] = ["New on Sanyuth", "ID Verified", "Intro Price"]


# =============================================================================
# FEATURE 5: ASK A PRO MODELS
# =============================================================================

class ProQuestion(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    customer_id: str
    customer_name: str
    title: str
    description: str
    category: str  # "plumbing", "electrical", "ac_service", "carpentry", etc.
    photo_urls: List[str] = []
    video_url: Optional[str] = None
    voice_note_url: Optional[str] = None
    language: str = "English"
    status: str = "open"  # "open", "answered", "closed"
    most_helpful_answer_id: Optional[str] = None
    answers_count: int = 0
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class ProQuestionCreate(BaseModel):
    title: str
    description: str
    category: str
    photo_urls: List[str] = []
    video_url: Optional[str] = None
    voice_note_url: Optional[str] = None
    language: str = "English"

class ProAnswer(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    question_id: str
    worker_id: str
    worker_name: str
    worker_rating: float = 5.0
    worker_trade: str = "Service Professional"
    answer_text: str
    is_most_helpful: bool = False
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class ProAnswerCreate(BaseModel):
    answer_text: str

class MarkHelpfulRequest(BaseModel):
    answer_id: str
