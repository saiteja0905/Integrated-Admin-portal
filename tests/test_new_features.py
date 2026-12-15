# Pytest Test Suite for 5 New Sanyuth Features
import asyncio

import pytest
import server
from datetime import datetime, timezone
from tests.helpers import DEMO_CUSTOMER, DEMO_WORKER, DEMO_ADMIN, login, create_open_job

def test_hiring_works_without_scope_agreements(client):
    cust_headers, _ = login(client, DEMO_CUSTOMER)
    wrk_headers, wrk_user = login(client, DEMO_WORKER)

    job = create_open_job(client, cust_headers, title="Kitchen Leak Repair", budget_amount=1800)
    job_id = job["id"]
    client.post(f"/api/jobs/{job_id}/apply", json={"message": "I can fix it today"}, headers=wrk_headers)

    assign_res = client.post(f"/api/jobs/{job_id}/assign?worker_id={wrk_user['id']}", headers=cust_headers)
    assert assign_res.status_code == 200, assign_res.text

    participants = client.get(f"/api/jobs/{job_id}/participants", headers=cust_headers).json()
    assert participants["assignment"]["final_amount"] == 1800

    # The Scope Agreement feature has been removed: nothing is created on hire,
    # and its endpoints no longer exist.
    assert asyncio.run(server.db.scope_agreements.count_documents({})) == 0
    assert client.get(f"/api/agreements/job/{job_id}", headers=cust_headers).status_code == 404
    assert client.post(f"/api/agreements/{job_id}/agree", headers=cust_headers).status_code == 404
    assert client.post("/api/agreements", json={}, headers=cust_headers).status_code == 404
    admin_headers, _ = login(client, DEMO_ADMIN)
    assert client.get("/api/admin/scope-agreements", headers=admin_headers).status_code == 404


def test_job_chaining_day_planner(client):
    wrk_headers, wrk_user = login(client, DEMO_WORKER)

    # Fetch Day Planner
    plan_res = client.get("/api/planner/day-plan", headers=wrk_headers)
    assert plan_res.status_code == 200
    plan = plan_res.json()
    assert "timeline" in plan
    assert "suggested_jobs" in plan

    # Test 1-Tap Quick Bid on suggested job if present
    if plan["suggested_jobs"]:
        sugg = plan["suggested_jobs"][0]
        bid_res = client.post(
            "/api/planner/quick-bid",
            json={
                "job_id": sugg["job_id"],
                "bid_amount": sugg["estimated_earnings"],
                "visiting_charge": 0.0,
                "message": "Quick Bid test"
            },
            headers=wrk_headers
        )
        assert bid_res.status_code == 200
        assert "bid_id" in bid_res.json()


def test_family_mode_and_saved_addresses_are_removed(client):
    """Add Address / Saved Addresses and Family Booking no longer exist anywhere."""
    cust_headers, _ = login(client, DEMO_CUSTOMER)
    wrk_headers, _ = login(client, DEMO_WORKER)
    admin_headers, _ = login(client, DEMO_ADMIN)
    job = create_open_job(client, cust_headers)

    removed = [
        ("get", "/api/family/addresses", cust_headers),
        ("post", "/api/family/addresses", cust_headers),
        ("delete", "/api/family/addresses/some-id", cust_headers),
        ("post", "/api/family/bookings", cust_headers),
        ("get", f"/api/family/bookings/{job['id']}", wrk_headers),
        ("post", f"/api/family/bookings/{job['id']}/verify-otp", wrk_headers),
        ("post", f"/api/family/bookings/{job['id']}/status", wrk_headers),
        ("post", f"/api/family/bookings/{job['id']}/support", cust_headers),
        ("get", "/api/admin/family-bookings", admin_headers),
    ]
    for method, path, headers in removed:
        response = getattr(client, method)(path, headers=headers, **({"json": {}} if method == "post" else {}))
        assert response.status_code in (404, 405), (method, path, response.status_code)

    # Job responses no longer carry Family Booking fields (e.g. the default OTP)
    body = client.get(f"/api/jobs/{job['id']}", headers=cust_headers).json()
    for field in ("parent_name", "parent_phone", "parent_otp", "parent_otp_verified",
                  "preferred_language", "arrival_status"):
        assert field not in body

    # No saved-address demo data is seeded any more
    assert asyncio.run(server.db.list_collection_names()).count("family_addresses") == 0


def test_fair_start_new_worker_eligibility(client):
    wrk_headers, wrk_user = login(client, DEMO_WORKER)
    admin_headers, _ = login(client, DEMO_ADMIN)

    # Check eligibility
    elig_res = client.get("/api/fair-start/eligibility", headers=wrk_headers)
    assert elig_res.status_code == 200
    elig = elig_res.json()
    assert "is_eligible" in elig
    assert elig["badge_label"] == "New on Sanyuth"

    # Admin fair start view
    admin_res = client.get("/api/admin/fair-start", headers=admin_headers)
    assert admin_res.status_code == 200
    assert "eligible_new_workers" in admin_res.json()


def test_ask_a_pro_qa_flow(client):
    cust_headers, cust_user = login(client, DEMO_CUSTOMER)
    wrk_headers, wrk_user = login(client, DEMO_WORKER)

    # 1. Customer asks a question
    q_res = client.post(
        "/api/ask-pro/questions",
        json={
            "title": "Why does my fuse trip when turning on microwave?",
            "description": "Every time microwave starts, main circuit breaker trips.",
            "category": "electrical",
            "language": "English"
        },
        headers=cust_headers
    )
    assert q_res.status_code == 200
    q_id = q_res.json()["id"]

    # 2. List questions
    list_res = client.get("/api/ask-pro/questions?category=electrical")
    assert list_res.status_code == 200
    assert any(q["id"] == q_id for q in list_res.json())

    # 3. Verified worker answers
    ans_res = client.post(
        f"/api/ask-pro/questions/{q_id}/answers",
        json={"answer_text": "Your microwave has an internal short circuit or the breaker amperage rating is too low."},
        headers=wrk_headers
    )
    assert ans_res.status_code == 200
    ans_id = ans_res.json()["id"]

    # 4. Customer marks answer as Most Helpful
    mark_res = client.post(f"/api/ask-pro/answers/{ans_id}/mark-helpful", headers=cust_headers)
    assert mark_res.status_code == 200

    # 5. Verify worker score incremented
    score_res = client.get(f"/api/ask-pro/workers/{wrk_user['id']}/pro-score")
    assert score_res.status_code == 200
    assert score_res.json()["helpful_pro_points"] >= 1
