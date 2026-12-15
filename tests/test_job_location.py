"""Job work locations: validation, privacy before hiring, exact location and route for
the currently assigned worker only, revocation, caching and Geoapify failure handling.

Geoapify is never called: tests replace geo_location._fetch_json with a stub."""
import asyncio
import json
import logging

import pytest
import requests

import geo_location
import job_location_routes
import server
from tests.helpers import DEMO_ADMIN, DEMO_CUSTOMER, DEMO_WORKER, create_open_job, hire, login, register
from tests.test_contract_bidding import FREELANCER, bid, end_bidding, make_worker

SITE = {
    "address": "Plot 12, 5th Cross Road, Indiranagar, Bengaluru, Karnataka 560038",
    "lat": 12.97194,
    "lng": 77.64115,
    "confirmed": True,
    "locality": "Indiranagar",
    "city": "Bengaluru",
    "district": "Bangalore Urban",
    "state": "Karnataka",
    "postcode": "560038",
    "country": "India",
    "place_id": "client-place",
}
AREA = "Indiranagar, Bengaluru, Bangalore Urban"
# Strings that must never reach a worker before hiring
SECRETS = ("5th Cross", "Plot 12", "560038", "12.97194", "77.64115", "client-place")


def run(coro):
    return asyncio.run(coro)


def leaks(payload) -> list:
    text = json.dumps(payload)
    return [s for s in SECRETS if s in text]


@pytest.fixture()
def geo(monkeypatch):
    """Stub Geoapify (server key 'configured') and record the calls made."""
    calls = {"reverse": 0, "routing": 0}

    def fake(path, params):
        if path == "/geocode/reverse":
            calls["reverse"] += 1
            return {"results": [{
                "formatted": f"Server address near {params['lat']},{params['lon']}",
                "suburb": "Indiranagar", "city": "Bengaluru", "state_district": "Bangalore Urban",
                "state": "Karnataka", "postcode": "560038", "country": "India",
                "lat": params["lat"], "lon": params["lon"], "place_id": "server-place",
            }]}
        if path == "/routing":
            calls["routing"] += 1
            calls["last_waypoints"] = params["waypoints"]
            return {"features": [{
                "properties": {"distance": 7400, "time": 1260},
                "geometry": {"type": "MultiLineString",
                             "coordinates": [[[77.60, 12.95], [77.62, 12.96], [77.64115, 12.97194]]]},
            }]}
        raise AssertionError(path)

    monkeypatch.setenv("GEOAPIFY_API_KEY", "stub-key")
    monkeypatch.setattr(geo_location, "_fetch_json", fake)
    geo_location.route_cache.clear()
    geo_location.reverse_cache.clear()
    job_location_routes._calls.clear()
    yield calls
    geo_location.route_cache.clear()
    geo_location.reverse_cache.clear()
    job_location_routes._calls.clear()


def post_job(client, headers, job_type="daily", location=None, **extra):
    return create_open_job(client, headers, type=job_type, location=location or SITE, **extra)


def worker(client, phone, name="Worker"):
    return make_worker(client, phone, FREELANCER, name)


def hire_daily(client, customer, job, worker_headers, worker_user):
    hire(client, customer, worker_headers, worker_user["id"], job)


def hire_contract(client, customer, job, worker_headers):
    placed = bid(client, job["id"], worker_headers)
    assert placed.status_code == 200, placed.text
    end_bidding(job["id"])
    response = client.post(f"/api/jobs/{job['id']}/contract/select",
                           json={"bid_id": placed.json()["id"]}, headers=customer)
    assert response.status_code == 200, response.text
    response = client.post(f"/api/jobs/{job['id']}/contract/accept", headers=worker_headers)
    assert response.status_code == 200, response.text


def hired_job(client, job_type, phone="9000000701"):
    customer, _ = login(client, DEMO_CUSTOMER)
    w_headers, w_user = worker(client, phone)
    job = post_job(client, customer, job_type)
    if job_type == "daily":
        hire_daily(client, customer, job, w_headers, w_user)
    else:
        hire_contract(client, customer, job, w_headers)
    return customer, job, w_headers, w_user


def location(client, job, headers):
    return client.get(f"/api/jobs/{job['id']}/location", headers=headers)


def route(client, job, headers, start=(12.93, 77.61)):
    return client.post(f"/api/jobs/{job['id']}/route",
                       json={"start_lat": start[0], "start_lng": start[1]}, headers=headers)


# =============================================================================
# CUSTOMER: saving the location
# =============================================================================


@pytest.mark.parametrize("job_type", ["daily", "contractual"])
def test_confirmed_location_is_saved_with_address_parts(client, job_type):
    customer, _ = login(client, DEMO_CUSTOMER)
    job = post_job(client, customer, job_type)

    stored = run(server.db.jobs.find_one({"id": job["id"]}))["location"]
    assert stored["location_status"] == "confirmed"
    assert (stored["lat"], stored["lng"]) == (SITE["lat"], SITE["lng"])
    for field in ("address", "locality", "city", "district", "state", "postcode", "country"):
        assert stored[field] == SITE[field]
    assert "confirmed" not in stored  # the client flag is not stored as-is

    # The owner sees the exact location
    mine = client.get(f"/api/jobs/{job['id']}", headers=customer).json()["location"]
    assert mine["lat"] == SITE["lat"] and mine["address"] == SITE["address"]
    assert mine["is_approximate"] is False
    own = location(client, job, customer)
    assert own.status_code == 200 and own.json()["viewer"] == "owner"


@pytest.mark.parametrize(
    "bad",
    [
        {"lat": None, "lng": None},  # "confirmed" without coordinates
        {"lat": 123.0, "lng": 77.6},  # out of range
        {"lat": 51.5074, "lng": -0.1278},  # outside India
        {"lat": 28.6139, "lng": 77.2090},  # the old Delhi placeholder
        {"lat": 17.44, "lng": 78.38},  # the old family-booking placeholder
    ],
)
def test_confirmed_flag_alone_is_not_trusted(client, bad):
    customer, _ = login(client, DEMO_CUSTOMER)
    payload = {
        "type": "daily", "category": "skilled", "title": "Fix tap", "description": "Leaking",
        "budget_amount": 900, "location": {**SITE, **bad},
    }
    response = client.post("/api/jobs", json=payload, headers=customer)
    assert response.status_code == 422, response.text


def test_unconfirmed_location_keeps_text_but_never_coordinates(client):
    customer, _ = login(client, DEMO_CUSTOMER)
    job = post_job(client, customer, location={**SITE, "confirmed": False})
    stored = run(server.db.jobs.find_one({"id": job["id"]}))["location"]
    assert stored["location_status"] == "unverified"
    assert stored["lat"] is None and stored["lng"] is None
    assert stored["address"] == SITE["address"]

    response = client.post("/api/jobs", json={
        "type": "daily", "category": "skilled", "title": "x", "description": "y",
        "budget_amount": 900, "location": {"address": "   "},
    }, headers=customer)
    assert response.status_code == 422


def test_server_fills_address_parts_from_its_own_lookup(client, geo):
    customer, _ = login(client, DEMO_CUSTOMER)
    job = post_job(client, customer, location={**SITE, "locality": "Made Up Place", "district": "Nowhere"})
    stored = run(server.db.jobs.find_one({"id": job["id"]}))["location"]
    assert geo["reverse"] == 1
    assert stored["locality"] == "Indiranagar" and stored["district"] == "Bangalore Urban"
    assert stored["address"] == SITE["address"]  # the address the customer confirmed


def test_customer_pin_lookup(client, geo):
    customer, _ = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)
    response = client.post("/api/geo/reverse", json={"lat": 12.97, "lng": 77.64}, headers=customer)
    assert response.status_code == 200
    assert response.headers["cache-control"].startswith("no-store")
    body = response.json()
    assert body["locality"] == "Indiranagar" and body["city"] == "Bengaluru" and body["lat"] == 12.97
    # Only customers; only real spots in India
    assert client.post("/api/geo/reverse", json={"lat": 12.97, "lng": 77.64}, headers=worker_headers).status_code == 403
    assert client.post("/api/geo/reverse", json={"lat": 51.5, "lng": -0.1}, headers=customer).status_code == 422


def test_pin_lookups_are_cached_per_customer_only(client, geo):
    customer, me = login(client, DEMO_CUSTOMER)
    spot = {"lat": SITE["lat"], "lng": SITE["lng"]}
    first = client.post("/api/geo/reverse", json=spot, headers=customer)
    again = client.post("/api/geo/reverse", json=spot, headers=customer)
    assert first.status_code == again.status_code == 200
    assert again.json() == first.json() and geo["reverse"] == 1  # same customer, same spot: one call

    # Another customer never gets the first customer's cached lookup
    other = register(client, phone="9000000799", name="Other Customer")
    assert other.status_code == 200, other.text
    other_headers = {"Authorization": f"Bearer {other.json()['access_token']}"}
    assert client.post("/api/geo/reverse", json=spot, headers=other_headers).status_code == 200
    assert geo["reverse"] == 2

    # Posting the job at the pin the customer already looked up reuses that lookup
    job = post_job(client, customer)
    assert geo["reverse"] == 2
    assert run(server.db.jobs.find_one({"id": job["id"]}))["location"]["locality"] == "Indiranagar"

    # Cache hits still count towards the customer's rate limit
    assert len(job_location_routes._calls[("reverse", me["id"])]) == 2


# =============================================================================
# WORKERS BEFORE HIRING: approximate area only, in every API
# =============================================================================


@pytest.mark.parametrize("job_type", ["daily", "contractual"])
def test_workers_see_only_the_approximate_area_before_hiring(client, job_type):
    customer, _ = login(client, DEMO_CUSTOMER)
    w_headers, w_user = worker(client, "9000000711")
    # The worker works in this area, so they are also notified about the job
    assert client.put("/api/workers/profile", json={
        "skills": ["Painting"], "service_radius_km": 20,
        "preferred_locations": [{"lat": 12.97, "lng": 77.64, "address": "Indiranagar"}],
    }, headers=w_headers).status_code == 200
    job = post_job(client, customer, job_type, title="Painting the hall")

    if job_type == "daily":
        assert client.post(f"/api/jobs/{job['id']}/apply", json={"message": "Hi"}, headers=w_headers).status_code == 200
    else:
        assert bid(client, job["id"], w_headers).status_code == 200

    responses = {
        "list": client.get("/api/jobs", headers=w_headers),
        "search": client.post("/api/jobs/search", json={"search_term": "Painting"}, headers=w_headers),
        "radius": client.post("/api/jobs/search", json={
            "location": {"lat": 12.97, "lng": 77.64, "address": "me"}, "radius_km": 10, "sort_by": "distance",
        }, headers=w_headers),
        "detail": client.get(f"/api/jobs/{job['id']}", headers=w_headers),
        "applications": client.get("/api/worker/applications", headers=w_headers),
        "dashboard": client.get("/api/worker/dashboard-data", headers=w_headers),
        "notifications": client.get("/api/notifications?limit=100", headers=w_headers),
        "planner": client.get("/api/planner/day-plan", headers=w_headers),
    }
    if job_type == "contractual":
        responses["contract"] = client.get(f"/api/jobs/{job['id']}/contract", headers=w_headers)

    for name, response in responses.items():
        assert response.status_code == 200, (name, response.text)
        assert leaks(response.json()) == [], (name, leaks(response.json()))

    detail = responses["detail"].json()["location"]
    assert detail["address"] == AREA and detail["is_approximate"] is True
    assert detail["lat"] is None and detail["lng"] is None and detail["postcode"] is None
    listed = [j for j in responses["radius"].json() if j["id"] == job["id"]]
    assert listed and listed[0]["location"]["address"] == AREA  # radius search still works
    assert any(n.get("data", {}).get("job_id") == job["id"] for n in responses["notifications"].json())

    # The exact-location endpoints refuse an applicant who is not hired
    assert location(client, job, w_headers).status_code == 403
    assert route(client, job, w_headers).status_code == 403


def test_area_label_for_older_free_text_addresses():
    label = geo_location.approximate_area_label
    assert label({"address": "Connaught Place, New Delhi, India", "lat": 28.6139, "lng": 77.209}) == "New Delhi, India"
    assert label({"address": "Flat 4B, 12 MG Road, Indiranagar, Bengaluru 560038"}) == "Indiranagar"
    assert label({"address": "House 12 Street 5"}) == geo_location.APPROXIMATE_FALLBACK_LABEL
    assert label(None) == geo_location.APPROXIMATE_FALLBACK_LABEL


# =============================================================================
# THE ASSIGNED WORKER
# =============================================================================


@pytest.mark.parametrize("job_type", ["daily", "contractual"])
def test_assigned_worker_gets_exact_location_route_and_navigate(client, geo, job_type):
    customer, job, w_headers, _ = hired_job(client, job_type)

    response = location(client, job, w_headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"].startswith("no-store")
    body = response.json()
    assert body["viewer"] == "assigned_worker" and body["can_route"] is True
    assert body["location"]["address"] == SITE["address"]
    assert (body["location"]["lat"], body["location"]["lng"]) == (SITE["lat"], SITE["lng"])
    assert body["google_maps_url"] == (
        f"https://www.google.com/maps/dir/?api=1&destination={SITE['lat']},{SITE['lng']}"
    )

    first = route(client, job, w_headers)
    assert first.status_code == 200, first.text
    assert first.headers["cache-control"].startswith("no-store")
    data = first.json()
    assert data["distance_km"] == 7.4 and data["duration_minutes"] == 21
    assert data["geometry"][0] == [12.95, 77.60] and data["cached"] is False
    assert data["destination"] == {"lat": SITE["lat"], "lng": SITE["lng"]}
    assert geo["last_waypoints"] == f"12.93,77.61|{SITE['lat']},{SITE['lng']}"

    # The same start again is served from the private cache (no second Geoapify call)
    again = route(client, job, w_headers)
    assert again.json()["cached"] is True and geo["routing"] == 1
    # A different start is a new route
    assert route(client, job, w_headers, start=(12.90, 77.58)).json()["cached"] is False
    assert geo["routing"] == 2

    # The general job endpoints still show only the area, even to the hired worker
    assert client.get(f"/api/jobs/{job['id']}", headers=w_headers).json()["location"]["is_approximate"] is True


@pytest.mark.parametrize("job_type", ["daily", "contractual"])
def test_other_users_cannot_get_the_exact_location(client, geo, job_type):
    customer, job, w_headers, _ = hired_job(client, job_type)
    other_headers, _ = worker(client, "9000000721", "Other Worker")
    other_customer = register(client, phone="9000000722", role="customer").json()
    other_customer_headers = {"Authorization": f"Bearer {other_customer['access_token']}"}
    admin, _ = login(client, DEMO_ADMIN)

    for headers in (other_headers, other_customer_headers):
        denied = location(client, job, headers)
        assert denied.status_code == 403 and leaks(denied.json()) == []
        assert route(client, job, headers).status_code == 403
    assert location(client, job, admin).json()["viewer"] == "admin"
    assert route(client, job, customer).status_code == 403  # routes are for the hired worker
    assert geo["routing"] == 0


@pytest.mark.parametrize("job_type", ["daily", "contractual"])
def test_access_is_revoked_on_cancel_completion_and_reassignment(client, geo, job_type):
    customer, job, w_headers, w_user = hired_job(client, job_type)
    assert route(client, job, w_headers).status_code == 200  # now cached for this worker

    for status in ("cancelled", "completed", "disputed"):
        run(server.db.jobs.update_one({"id": job["id"]}, {"$set": {"status": status}}))
        assert location(client, job, w_headers).status_code == 403, status
        assert route(client, job, w_headers).status_code == 403, status  # cached route too
    run(server.db.jobs.update_one({"id": job["id"]}, {"$set": {"status": "in_progress"}}))
    assert location(client, job, w_headers).status_code == 200

    # Reassign the job to a different worker (as the existing hire flows do: the job's
    # single assignment row is replaced)
    new_headers, new_user = worker(client, "9000000731", "New Worker")
    assignment = run(server.db.assignments.find_one({"job_id": job["id"]}))
    run(server.db.assignments.update_one(
        {"job_id": job["id"]}, {"$set": {"worker_id": new_user["id"], "id": "new-assignment"}}
    ))
    if job_type == "contractual":
        run(server.db.jobs.update_one({"id": job["id"]}, {"$set": {"assigned_worker_id": new_user["id"]}}))

    assert location(client, job, w_headers).status_code == 403
    assert route(client, job, w_headers).status_code == 403
    assert location(client, job, new_headers).status_code == 200
    calls_before = geo["routing"]
    new_route = route(client, job, new_headers)  # same start as the old worker's cached route
    assert new_route.json()["cached"] is False and geo["routing"] == calls_before + 1
    assert assignment["worker_id"] == w_user["id"]


def test_contract_job_needs_matching_assigned_worker(client, geo):
    _, job, w_headers, _ = hired_job(client, "contractual")
    run(server.db.jobs.update_one({"id": job["id"]}, {"$set": {"assigned_worker_id": "someone-else"}}))
    assert location(client, job, w_headers).status_code == 403


def test_route_cache_keys_are_private():
    cache = geo_location.PrivateRouteCache()
    dest, start = (12.97, 77.64), (12.93, 77.61)
    cache.set(cache.key("worker-a", "job", "assignment", dest, start), {"distance_km": 1})
    assert cache.get(cache.key("worker-b", "job", "assignment", dest, start)) is None
    assert cache.get(cache.key("worker-a", "job", "other-assignment", dest, start)) is None
    assert cache.get(cache.key("worker-a", "job", "assignment", (12.98, 77.64), start)) is None
    assert cache.get(cache.key("worker-a", "other-job", "assignment", dest, start)) is None
    assert cache.get(cache.key("worker-a", "job", "assignment", dest, (12.931, 77.61))) is None
    assert cache.get(cache.key("worker-a", "job", "assignment", dest, start)) == {"distance_km": 1}


# =============================================================================
# UNVERIFIED (OLDER) LOCATIONS: never mapped, routed or measured
# =============================================================================


def test_placeholder_coordinates_are_never_used(client, geo):
    customer, _ = login(client, DEMO_CUSTOMER)
    w_headers, w_user = worker(client, "9000000741")
    # An older job, saved with the hardcoded Delhi coordinates
    job = post_job(client, customer, location={"address": "Connaught Place, New Delhi, India", "lat": 28.6139, "lng": 77.209})
    run(server.db.jobs.update_one({"id": job["id"]}, {"$set": {"location": {
        "address": "Connaught Place, New Delhi, India", "lat": 28.6139, "lng": 77.209,
    }}}))

    near_delhi = client.post("/api/jobs/search", json={
        "location": {"lat": 28.6139, "lng": 77.209, "address": "me"}, "radius_km": 50,
    }, headers=w_headers).json()
    assert job["id"] not in [j["id"] for j in near_delhi]  # no distance from fake coordinates

    hire_daily(client, customer, job, w_headers, w_user)
    body = location(client, job, w_headers).json()
    assert body["location"]["location_status"] == "unverified"
    assert body["location"]["lat"] is None and body["can_route"] is False
    assert body["google_maps_url"] == (
        "https://www.google.com/maps/dir/?api=1&destination=Connaught%20Place%2C%20New%20Delhi%2C%20India"
    )
    blocked = route(client, job, w_headers)
    assert blocked.status_code == 409 and geo["routing"] == 0

    plan = client.get("/api/planner/day-plan", headers=w_headers).json()
    item = next(i for i in plan["timeline"] if i.get("job_id") == job["id"])
    assert item["lat"] is None and item["distance_km"] is None

    # The owner sees the text, without the fake coordinates
    own = client.get(f"/api/jobs/{job['id']}", headers=customer).json()["location"]
    assert own["lat"] is None and own["location_status"] == "unverified"


# =============================================================================
# GEOAPIFY FAILURES AND KEY SAFETY
# =============================================================================


def test_missing_server_key_gives_a_clear_error_and_no_fake_route(client):
    customer, job, w_headers, _ = hired_job(client, "daily")  # conftest leaves the key empty
    response = route(client, job, w_headers)
    assert response.status_code == 503 and "not configured" in response.json()["detail"]
    pin = client.post("/api/geo/reverse", json={"lat": 12.97, "lng": 77.64}, headers=customer)
    assert pin.status_code == 503
    assert client.get("/api/geo/config", headers=customer).json() == {"server_geocoding_enabled": False}


def test_geoapify_errors_never_expose_the_key(client, monkeypatch, caplog):
    secret = "SECRET-GEO-KEY-123"
    monkeypatch.setenv("GEOAPIFY_API_KEY", secret)
    geo_location.route_cache.clear()
    geo_location.reverse_cache.clear()

    def boom(url, params=None, timeout=None):
        raise requests.ConnectionError(f"failed: {url}?apiKey={params['apiKey']}")

    # Patched before posting the job, so even the server's own lookup on create fails safely
    monkeypatch.setattr(geo_location._http, "get", boom)
    with caplog.at_level(logging.DEBUG):
        customer, job, w_headers, _ = hired_job(client, "daily")
        response = route(client, job, w_headers)
        pin = client.post("/api/geo/reverse", json={"lat": 12.97, "lng": 77.64}, headers=customer)
        config = client.get("/api/geo/config", headers=customer)
    assert response.status_code == 502 and pin.status_code == 502
    for r in (response, pin, config):
        assert secret not in r.text
    assert secret not in caplog.text

    class Unauthorized:
        status_code = 401

    monkeypatch.setattr(geo_location._http, "get", lambda *a, **k: Unauthorized())
    rejected = route(client, job, w_headers)
    assert rejected.status_code == 503 and "invalid" in rejected.json()["detail"]
    assert "distance_km" not in rejected.json()


def test_no_route_found_is_reported_without_numbers(client, monkeypatch):
    monkeypatch.setenv("GEOAPIFY_API_KEY", "stub-key")
    monkeypatch.setattr(geo_location, "_fetch_json", lambda path, params: {"features": []})
    geo_location.route_cache.clear()
    _, job, w_headers, _ = hired_job(client, "daily")
    response = route(client, job, w_headers)
    assert response.status_code == 422 and "distance_km" not in response.json()
