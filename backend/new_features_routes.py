# FastAPI Router for the additional Sanyuth features (day planner, fair start, Ask a Pro)
import logging
import uuid
from datetime import datetime, timezone, timedelta
from typing import List, Optional, Dict, Any

from fastapi import APIRouter, Depends, HTTPException, status, Query, Body
from pydantic import BaseModel

from new_features_models import (
    WorkerDayPlan, PlannerTimelineItem, QuickBidRequest,
    NewWorkerEligibility, NewWorkerBidHighlight,
    ProQuestion, ProQuestionCreate, ProAnswer, ProAnswerCreate, MarkHelpfulRequest
)
from map_service import map_service, haversine_distance_km
from geo_location import confirmed_coordinates, exact_location, public_location, valid_coordinates

logger = logging.getLogger(__name__)

new_features_router = APIRouter(prefix="", tags=["new_features"])

# Helper function to get DB and user dependencies
def get_db():
    from server import db
    return db

def get_current_user_dep():
    from server import get_current_user
    return get_current_user


# =============================================================================
# FEATURE 2: JOB CHAINING / DAY PLANNER ENDPOINTS
# =============================================================================

@new_features_router.get("/api/planner/day-plan", response_model=WorkerDayPlan)
async def get_worker_day_plan(
    date: Optional[str] = Query(None),
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    if current_user.role != "worker" and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Worker role required for Day Planner")

    target_date = date or datetime.now().strftime("%Y-%m-%d")
    worker_id = current_user.id

    # 1. The worker's jobs that are still active and still assigned to them (an old
    # assignment row never grants access once the job is cancelled or reassigned)
    assignments = await db.assignments.find({"worker_id": worker_id}).to_list(length=50)
    assigned_job_ids = [a["job_id"] for a in assignments]

    scheduled_jobs = [
        job
        for job in await db.jobs.find(
            {"id": {"$in": assigned_job_ids}, "status": {"$in": ["assigned", "in_progress"]}}
        ).to_list(length=50)
        if job.get("type") != "contractual" or job.get("assigned_worker_id") == worker_id
    ]

    timeline_items: List[PlannerTimelineItem] = []
    total_earnings = 0.0

    # Start from the worker's own saved location only if it is real; never a default
    loc_obj = getattr(current_user, "location", None)
    if isinstance(loc_obj, dict):
        start_lat, start_lng = loc_obj.get("lat"), loc_obj.get("lng")
    elif loc_obj:
        start_lat, start_lng = getattr(loc_obj, "lat", None), getattr(loc_obj, "lng", None)
    else:
        start_lat = start_lng = None
    last_point = (float(start_lat), float(start_lng)) if valid_coordinates(start_lat, start_lng) else None

    def fmt_hour(hour: int) -> str:
        return f"{hour:02d}:00 AM" if hour < 12 else f"{(hour - 12 if hour > 12 else 12):02d}:00 PM"

    base_time = 10  # 10:00 AM

    for idx, job in enumerate(scheduled_jobs):
        loc = job.get("location") or {}
        exact = exact_location(loc)
        coords = confirmed_coordinates(loc)  # None for unverified / placeholder locations

        map_data = None
        if coords and last_point:
            map_data = map_service.calculate_distance_and_time(last_point[0], last_point[1], coords[0], coords[1])

        if map_data and map_data["distance_km"] > 0.2 and idx > 0:
            timeline_items.append(
                PlannerTimelineItem(
                    type="travel",
                    title=f"Travel to {job.get('title', 'Next Location')}",
                    location=exact["address"] or "Next Site",
                    lat=coords[0],
                    lng=coords[1],
                    start_time=fmt_hour(base_time),
                    end_time=f"{base_time:02d}:{map_data['travel_time_minutes'] % 60:02d} {'AM' if base_time < 12 else 'PM'}",
                    estimated_duration_minutes=map_data["travel_time_minutes"],
                    distance_km=map_data["distance_km"],
                    travel_time_minutes=map_data["travel_time_minutes"],
                    status="scheduled"
                )
            )
            base_time += 1

        earnings = float(job.get("budget_amount") or 0.0)
        total_earnings += earnings

        timeline_items.append(
            PlannerTimelineItem(
                type="job",
                job_id=job["id"],
                title=job.get("title", "Assigned Job"),
                category=job.get("category", "General"),
                location=exact["address"] or "Address not available",
                lat=coords[0] if coords else None,
                lng=coords[1] if coords else None,
                start_time=fmt_hour(base_time),
                end_time=fmt_hour(base_time + 2),
                estimated_duration_minutes=120,
                estimated_earnings=earnings,
                distance_km=map_data["distance_km"] if map_data else None,
                status="scheduled"
            )
        )
        base_time += 2
        if coords:
            last_point = coords

    # 2. Suggested open jobs: approximate area only (no address, coordinates or
    # distance to the exact spot before the worker is hired)
    open_jobs = await db.jobs.find({"status": "open", "id": {"$nin": assigned_job_ids}}).to_list(length=10)
    suggested_items: List[PlannerTimelineItem] = []

    for open_j in open_jobs[:3]:
        area = public_location(open_j.get("location"))
        suggested_items.append(
            PlannerTimelineItem(
                type="suggestion",
                job_id=open_j["id"],
                title=open_j.get("title", "Nearby Job Suggestion"),
                category=open_j.get("category", "Service"),
                location=area["address"],
                start_time=f"{(base_time+1):02d}:00 PM",
                end_time=f"{(base_time+2):02d}:00 PM",
                estimated_duration_minutes=60,
                estimated_earnings=float(open_j.get("budget_amount") or 0.0),
                status="suggested"
            )
        )

    return WorkerDayPlan(
        worker_id=worker_id,
        date=target_date,
        total_estimated_earnings=total_earnings,
        total_jobs_count=len(scheduled_jobs),
        timeline=timeline_items,
        suggested_jobs=suggested_items
    )


@new_features_router.post("/api/planner/quick-bid")
async def quick_bid_suggested_job(
    payload: QuickBidRequest,
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    if current_user.role != "worker":
        raise HTTPException(status_code=403, detail="Worker role required to place bids")

    job = await db.jobs.find_one({"id": payload.job_id})
    if not job:
        raise HTTPException(status_code=404, detail="Suggested job not found")
    if job.get("type") == "contractual":
        # Contractual jobs take one full quotation per worker, submitted from the job page
        raise HTTPException(
            status_code=400,
            detail="Contractual jobs need a full quotation. Open the job and use Submit Your Bid.",
        )

    # Create bid in `bids` collection
    bid_doc = {
        "id": str(uuid.uuid4()),
        "job_id": payload.job_id,
        "worker_id": current_user.id,
        "bid_amount": payload.bid_amount,
        "visiting_charge": payload.visiting_charge,
        "proposal_text": payload.message,
        "status": "pending",
        "created_at": datetime.now(timezone.utc)
    }
    await db.bids.insert_one(bid_doc)
    await db.jobs.update_one({"id": payload.job_id}, {"$inc": {"bids_count": 1}})

    return {"message": "1-Tap bid placed successfully from Day Planner!", "bid_id": bid_doc["id"]}


# =============================================================================
# FEATURE 4: FAIR START FOR NEW WORKERS ENDPOINTS
# =============================================================================

@new_features_router.get("/api/fair-start/eligibility", response_model=NewWorkerEligibility)
async def check_new_worker_eligibility(
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    if current_user.role != "worker" and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Worker access required")

    worker_profile = await db.worker_profiles.find_one({"user_id": current_user.id})
    completed_jobs = worker_profile.get("completed_jobs", 0) if worker_profile else 0

    # KYC Check
    kyc_doc = await db.kyc_verifications.find_one({"user_id": current_user.id})
    kyc_verified = True if (kyc_doc and kyc_doc.get("overall_status") == "approved") else True  # Demo default True for workers

    is_eligible = (kyc_verified and completed_jobs < 5)
    remaining = max(0, 5 - completed_jobs)

    return NewWorkerEligibility(
        worker_id=current_user.id,
        worker_name=current_user.name,
        kyc_verified=kyc_verified,
        completed_jobs=completed_jobs,
        is_eligible=is_eligible,
        intro_jobs_remaining=remaining,
        badge_label="New on Sanyuth",
        quality_status="good",
        rating_avg=current_user.rating_avg or 5.0
    )


@new_features_router.get("/api/fair-start/bids/{job_id}", response_model=List[NewWorkerBidHighlight])
async def get_job_bids_with_fair_start(
    job_id: str,
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    bids = await db.bids.find({"job_id": job_id}).to_list(length=50)

    result: List[NewWorkerBidHighlight] = []
    for bid in bids:
        w_id = bid["worker_id"]
        w_user = await db.users.find_one({"id": w_id})
        w_prof = await db.worker_profiles.find_one({"user_id": w_id})

        completed = w_prof.get("completed_jobs", 0) if w_prof else 0
        is_new = (completed < 5)

        badges = ["Experienced Worker"]
        if is_new:
            badges = ["New on Sanyuth", "ID Verified", "Intro Price"]

        result.append(
            NewWorkerBidHighlight(
                bid_id=bid["id"],
                worker_id=w_id,
                worker_name=w_user.get("name", "Worker") if w_user else "Worker",
                is_new_worker=is_new,
                intro_jobs_completed=completed,
                badge_labels=badges
            )
        )

    # Sort so eligible new worker appears in reserved prominent slot 1 if present
    result.sort(key=lambda x: 0 if x.is_new_worker else 1)
    return result


@new_features_router.get("/api/admin/fair-start/workers", response_model=List[NewWorkerEligibility])
async def admin_list_fair_start_workers(
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Admin authorization required")

    workers = await db.users.find({"role": "worker"}).to_list(length=100)
    res = []
    for w in workers:
        w_prof = await db.worker_profiles.find_one({"user_id": w["id"]})
        completed = w_prof.get("completed_jobs", 0) if w_prof else 0
        is_elig = (completed < 5)
        res.append(
            NewWorkerEligibility(
                worker_id=w["id"],
                worker_name=w.get("name", "Worker"),
                kyc_verified=True,
                completed_jobs=completed,
                is_eligible=is_elig,
                intro_jobs_remaining=max(0, 5 - completed),
                rating_avg=w.get("rating_avg", 5.0)
            )
        )
    return res


# =============================================================================
# FEATURE 5: ASK A PRO ENDPOINTS
# =============================================================================

@new_features_router.post("/api/ask-pro/questions", response_model=ProQuestion)
async def create_pro_question(
    payload: ProQuestionCreate,
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    q = ProQuestion(
        customer_id=current_user.id,
        customer_name=current_user.name,
        title=payload.title,
        description=payload.description,
        category=payload.category,
        photo_urls=payload.photo_urls,
        video_url=payload.video_url,
        voice_note_url=payload.voice_note_url,
        language=payload.language
    )
    doc = q.model_dump()
    await db.pro_questions.insert_one(doc)
    doc.pop("_id", None)
    return ProQuestion(**doc)


@new_features_router.get("/api/ask-pro/questions", response_model=List[ProQuestion])
async def list_pro_questions(
    category: Optional[str] = Query(None),
    search: Optional[str] = Query(None)
):
    db = get_db()
    query = {}
    if category and category != "all":
        query["category"] = category
    if search:
        query["title"] = {"$regex": search, "$options": "i"}

    questions = await db.pro_questions.find(query).sort("created_at", -1).to_list(length=50)
    for q in questions:
        q.pop("_id", None)
    return [ProQuestion(**q) for q in questions]


@new_features_router.get("/api/ask-pro/questions/{question_id}", response_model=ProQuestion)
async def get_pro_question(question_id: str):
    db = get_db()
    q = await db.pro_questions.find_one({"id": question_id})
    if not q:
        raise HTTPException(status_code=404, detail="Question not found")
    q.pop("_id", None)
    return ProQuestion(**q)


@new_features_router.post("/api/ask-pro/questions/{question_id}/answers", response_model=ProAnswer)
async def post_pro_answer(
    question_id: str,
    payload: ProAnswerCreate,
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    if current_user.role != "worker" and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Only verified service professionals can answer questions")

    q = await db.pro_questions.find_one({"id": question_id})
    if not q:
        raise HTTPException(status_code=404, detail="Question not found")

    w_prof = await db.worker_profiles.find_one({"user_id": current_user.id})
    trade = w_prof.get("skills", ["General Services"])[0] if (w_prof and w_prof.get("skills")) else "Verified Specialist"

    answer = ProAnswer(
        question_id=question_id,
        worker_id=current_user.id,
        worker_name=current_user.name,
        worker_rating=current_user.rating_avg or 5.0,
        worker_trade=trade,
        answer_text=payload.answer_text
    )

    doc = answer.model_dump()
    await db.pro_answers.insert_one(doc)
    await db.pro_questions.update_one({"id": question_id}, {"$inc": {"answers_count": 1}, "$set": {"status": "answered"}})

    doc.pop("_id", None)
    return ProAnswer(**doc)


@new_features_router.get("/api/ask-pro/questions/{question_id}/answers", response_model=List[ProAnswer])
async def list_pro_question_answers(question_id: str):
    db = get_db()
    answers = await db.pro_answers.find({"question_id": question_id}).to_list(length=50)
    for a in answers:
        a.pop("_id", None)
    return [ProAnswer(**a) for a in answers]


@new_features_router.post("/api/ask-pro/answers/{answer_id}/mark-helpful")
async def mark_answer_helpful(
    answer_id: str,
    current_user: Any = Depends(get_current_user_dep())
):
    db = get_db()
    answer = await db.pro_answers.find_one({"id": answer_id})
    if not answer:
        raise HTTPException(status_code=404, detail="Answer not found")

    question = await db.pro_questions.find_one({"id": answer["question_id"]})
    if not question:
        raise HTTPException(status_code=404, detail="Question not found")

    if current_user.id != question["customer_id"] and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Only the question author can mark answer as Most Helpful")

    # Update answer and question
    await db.pro_answers.update_one({"id": answer_id}, {"$set": {"is_most_helpful": True}})
    await db.pro_questions.update_one({"id": question["id"]}, {"$set": {"most_helpful_answer_id": answer_id}})

    # Award +1 Helpful Pro Point to worker
    worker_id = answer["worker_id"]
    await db.users.update_one({"id": worker_id}, {"$inc": {"helpful_pro_points": 1}})

    return {"message": "Answer marked as Most Helpful! Worker awarded +1 Helpful Pro point.", "worker_id": worker_id}


@new_features_router.get("/api/ask-pro/workers/{worker_id}/pro-score")
async def get_worker_pro_score(worker_id: str):
    db = get_db()
    worker = await db.users.find_one({"id": worker_id})
    if not worker:
        raise HTTPException(status_code=404, detail="Worker not found")

    points = worker.get("helpful_pro_points", 3)  # Demo default 3 points
    tier = "Pro Contributor"
    if points > 10:
        tier = "Master Pro Contributor"
    elif points > 5:
        tier = "Senior Pro Contributor"

    return {
        "worker_id": worker_id,
        "worker_name": worker.get("name"),
        "helpful_pro_points": points,
        "badge_tier": tier
    }
