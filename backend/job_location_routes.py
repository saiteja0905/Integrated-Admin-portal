"""Exact work-location endpoints (Geoapify reverse geocoding and routing, server side).

- POST /api/geo/reverse              customer: address for a dragged map pin
- GET  /api/geo/config               whether server-side map lookups are configured
- GET  /api/jobs/{job_id}/location   owner, admin or the CURRENTLY assigned worker
- POST /api/jobs/{job_id}/route      the currently assigned worker: route preview

Assignment is checked against the database on every request using the authenticated
user, never an id from the client, so a cancelled, completed or reassigned worker
loses access immediately. Responses are sent with Cache-Control: no-store, private,
so exact locations never land in a shared cache.
"""
import time
from collections import defaultdict, deque
from typing import Any, Deque, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

import server
from geo_location import (
    CoordinatesInput,
    GeoapifyError,
    RouteRequest,
    confirmed_coordinates,
    exact_location,
    fetch_route,
    google_maps_directions_url,
    reverse_geocode_for_user,
    route_cache,
    server_key,
    valid_coordinates,
    within_service_area,
)
from server import JobStatus, JobType, User, UserRole, get_current_user

job_location_router = APIRouter(prefix="/api", tags=["job_location"])

NO_STORE_HEADERS = {"Cache-Control": "no-store, private, max-age=0", "Pragma": "no-cache"}
ACTIVE_ASSIGNMENT_STATUSES = (JobStatus.ASSIGNED, JobStatus.IN_PROGRESS)
NOT_ASSIGNED_MESSAGE = (
    "The exact work location is shared only with the worker currently hired for this job."
)

# Simple per-user limits that protect the Geoapify quota (calls per window)
RATE_LIMITS = {"reverse": (60, 600), "route": (30, 600)}
_calls: Dict[tuple, Deque[float]] = defaultdict(deque)


def private_json(payload: Dict[str, Any], status_code: int = 200) -> JSONResponse:
    return JSONResponse(jsonable_encoder(payload), status_code=status_code, headers=NO_STORE_HEADERS)


def fail(status_code: int, detail: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail=detail, headers=NO_STORE_HEADERS)


def geo_failure(exc: GeoapifyError) -> HTTPException:
    # "No result" is a problem with the input spot, not a missing resource
    return fail(422 if exc.status_code == 404 else exc.status_code, exc.message)


def check_rate_limit(kind: str, user_id: str) -> None:
    limit, window = RATE_LIMITS[kind]
    now = time.monotonic()
    calls = _calls[(kind, user_id)]
    while calls and now - calls[0] > window:
        calls.popleft()
    if len(calls) >= limit:
        raise fail(429, "Too many map requests. Please wait a few minutes and try again.")
    calls.append(now)


async def load_job(job_id: str, user: User) -> Dict[str, Any]:
    job = await server.db.jobs.find_one({"id": job_id}, {"_id": 0})
    if not job:
        raise fail(404, "Job not found")
    if (
        job.get("status") == JobStatus.DRAFT
        and job.get("customer_id") != user.id
        and user.role != UserRole.ADMIN
    ):
        raise fail(404, "Job not found")
    return job


async def current_assignment(job: Dict[str, Any], user: User) -> Optional[Dict[str, Any]]:
    """The assignment that makes `user` the job's current worker, read fresh from the DB."""
    if user.role != UserRole.WORKER:
        return None
    if job.get("status") not in ACTIVE_ASSIGNMENT_STATUSES:
        return None
    assignment = await server.db.assignments.find_one({"job_id": job["id"]}, {"_id": 0})
    if not assignment or assignment.get("worker_id") != user.id:
        return None
    if job.get("type") == JobType.CONTRACTUAL and job.get("assigned_worker_id") != user.id:
        return None
    return assignment


@job_location_router.get("/geo/config")
async def geo_config(current_user: User = Depends(get_current_user)):
    """Booleans only; the key itself never leaves the server."""
    return {"server_geocoding_enabled": bool(server_key())}


@job_location_router.post("/geo/reverse")
async def reverse_geocode_pin(
    coords: CoordinatesInput, current_user: User = Depends(get_current_user)
):
    if current_user.role != UserRole.CUSTOMER:
        raise fail(403, "Only customers posting a job can look up addresses.")
    if not valid_coordinates(coords.lat, coords.lng) or not within_service_area(coords.lat, coords.lng):
        raise fail(422, "Please choose a spot in India.")
    check_rate_limit("reverse", current_user.id)
    try:
        place = await reverse_geocode_for_user(current_user.id, round(coords.lat, 6), round(coords.lng, 6))
    except GeoapifyError as exc:
        raise geo_failure(exc)
    return private_json(place)


@job_location_router.get("/jobs/{job_id}/location")
async def get_exact_job_location(job_id: str, current_user: User = Depends(get_current_user)):
    job = await load_job(job_id, current_user)
    if current_user.role == UserRole.ADMIN:
        viewer = "admin"
    elif current_user.role == UserRole.CUSTOMER and job.get("customer_id") == current_user.id:
        viewer = "owner"
    elif await current_assignment(job, current_user):
        viewer = "assigned_worker"
    else:
        raise fail(403, NOT_ASSIGNED_MESSAGE)

    location = exact_location(job.get("location"))
    confirmed = location["location_status"] == "confirmed"
    return private_json(
        {
            "job_id": job["id"],
            "viewer": viewer,
            "location": location,
            "google_maps_url": google_maps_directions_url(location) if viewer == "assigned_worker" else None,
            "can_route": viewer == "assigned_worker" and confirmed,
        }
    )


@job_location_router.post("/jobs/{job_id}/route")
async def get_route_to_job(
    job_id: str, route_request: RouteRequest, current_user: User = Depends(get_current_user)
):
    job = await load_job(job_id, current_user)
    assignment = await current_assignment(job, current_user)
    if not assignment:
        raise fail(403, NOT_ASSIGNED_MESSAGE)

    destination = confirmed_coordinates(job.get("location"))
    if not destination:
        raise fail(
            409,
            "This job's address was not confirmed on a map, so a route can't be calculated. "
            "Use Navigate to search the address in Google Maps.",
        )
    if not valid_coordinates(route_request.start_lat, route_request.start_lng):
        raise fail(422, "The starting point has invalid coordinates.")
    start = (round(route_request.start_lat, 6), round(route_request.start_lng, 6))

    key = route_cache.key(current_user.id, job["id"], str(assignment.get("id")), destination, start)
    route = route_cache.get(key)
    cached = route is not None
    if route is None:
        check_rate_limit("route", current_user.id)
        try:
            route = await fetch_route(start, destination)
        except GeoapifyError as exc:
            raise geo_failure(exc)
        route_cache.set(key, route)

    location = exact_location(job.get("location"))
    return private_json(
        {
            **route,
            "cached": cached,
            "start": {"lat": start[0], "lng": start[1]},
            "destination": {"lat": destination[0], "lng": destination[1]},
            "google_maps_url": google_maps_directions_url(location),
        }
    )
