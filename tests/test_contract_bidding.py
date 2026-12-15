"""Contractual job bidding: sealed one-time bids, customer-set deadlines,
customer selection and the three-hour acceptance window."""
import asyncio
from datetime import datetime, timedelta, timezone

import contract_bidding_routes
import server
from tests.helpers import DEMO_ADMIN, DEMO_CUSTOMER, DEMO_WORKER, create_open_job, hire, login, register

FREELANCER = {
    "profile_photo_url": "/uploads/p.jpg",
    "worker_type": "freelancer",
    "primary_skill": "Electrical",
    "additional_skills": ["Repair"],
    "experience_years": 6,
    "city": "Vijayawada",
    "state": "Andhra Pradesh",
    "pin_code": "520001",
    "service_mode": "customer_location",
}
BUSINESS = {
    **FREELANCER,
    "primary_skill": "Plumbing",
    "worker_type": "shop_based",
    "worker_designation": "shop_owner",
    "service_mode": "both",
    "shop_name": "Sri Electrical Works",
    "shop_work_types": ["Electrical"],
    "shop_address": "4-12 Eluru Road",
    "shop_city": "Vijayawada",
    "shop_state": "Andhra Pradesh",
    "shop_pin_code": "520002",
    "shop_services": ["House wiring"],
    "shop_opening_time": "09:00",
    "shop_closing_time": "19:00",
}
BID = {
    "total_quotation": 15000,
    "estimated_completion_value": 5,
    "estimated_completion_unit": "days",
    "work_description": "Complete house wiring with new switches and MCB board",
    "additional_notes": "Need access to the main meter",
}


def make_worker(client, phone, profile, name):
    body = register(client, phone=phone, role="worker", name=name).json()
    headers = {"Authorization": f"Bearer {body['access_token']}"}
    assert client.put("/api/workers/profile/details", json=profile, headers=headers).status_code == 200
    assert client.post("/api/workers/profile/setup/complete", headers=headers).status_code == 200
    return headers, body["user"]


def past(seconds=1):
    return datetime.now(timezone.utc) - timedelta(seconds=seconds)


def end_bidding(job_id):
    asyncio.run(server.db.jobs.update_one({"id": job_id}, {"$set": {"bidding_ends_at": past()}}))


def end_invitation(job_id):
    asyncio.run(server.db.jobs.update_one({"id": job_id}, {"$set": {"selection_expires_at": past()}}))


def sweep():
    return asyncio.run(contract_bidding_routes.sweep_due_contract_jobs())


def contract(client, job_id, headers):
    response = client.get(f"/api/jobs/{job_id}/contract", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def bid(client, job_id, headers, **overrides):
    return client.post(f"/api/jobs/{job_id}/bid", json={**BID, **overrides}, headers=headers)


def notifications(client, headers):
    return client.get("/api/notifications?limit=100", headers=headers).json()


def titles(client, headers):
    return [n["title"] for n in notifications(client, headers)]


def contains_amount(obj, amount):
    """True if any number anywhere in the response equals `amount` (no string matching,
    so timestamps such as '.150000' microseconds can't cause false positives)."""
    if isinstance(obj, dict):
        return any(contains_amount(v, amount) for v in obj.values())
    if isinstance(obj, list):
        return any(contains_amount(v, amount) for v in obj)
    return isinstance(obj, (int, float)) and not isinstance(obj, bool) and obj == amount


def parse(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def two_bids(client):
    """A closed contractual job with bids from a freelancer and a business worker."""
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    ravi_headers, ravi = make_worker(client, "9000000501", FREELANCER, "Ravi Kumar")
    suresh_headers, suresh = make_worker(client, "9000000502", BUSINESS, "Suresh Kumar")
    job = create_open_job(client, customer_headers, type="contractual", title="House Wiring",
                          material_responsibility="worker")
    ravi_bid = bid(client, job["id"], ravi_headers).json()
    suresh_bid = bid(client, job["id"], suresh_headers, total_quotation=12000).json()
    end_bidding(job["id"])
    return {
        "job": job, "customer": customer_headers,
        "ravi": (ravi_headers, ravi, ravi_bid), "suresh": (suresh_headers, suresh, suresh_bid),
    }


def test_contractual_job_takes_materials_and_duration_instead_of_a_price(client):
    headers, _ = login(client, DEMO_CUSTOMER)
    base = {
        "type": "contractual", "category": "skilled", "title": "Kitchen renovation",
        "description": "Full kitchen renovation", "location": {"lat": 16.5, "lng": 80.6, "address": "Vijayawada"},
    }
    def create(**extra):
        return client.post("/api/jobs", json={**base, **extra}, headers=headers)

    assert create(bidding_duration_hours=24).status_code == 422  # materials missing
    assert create(material_responsibility="customer").status_code == 422  # duration missing
    for bad in (0, -5, 1.5, "abc", 10_000):
        assert create(material_responsibility="customer", bidding_duration_hours=bad).status_code == 422, bad
    assert create(material_responsibility="someone", bidding_duration_hours=24).status_code == 422

    # No customer-set price, and no bidding/negotiable toggle: bidding is always on
    job = create(material_responsibility="customer", bidding_duration_hours=37,
                 budget_amount=50000, is_budget_negotiable=True).json()
    assert job["budget_amount"] == 0 and job["is_budget_negotiable"] is False
    assert job["material_responsibility"] == "customer" and job["bidding_duration_hours"] == 37

    # Daily jobs are unchanged: a fixed budget is still required and no bidding fields are set
    daily = {**base, "type": "daily"}
    assert client.post("/api/jobs", json=daily, headers=headers).status_code == 422
    daily_job = client.post("/api/jobs", json={**daily, "budget_amount": 1200,
                                                  "material_responsibility": "worker",
                                                  "bidding_duration_hours": 5}, headers=headers).json()
    assert daily_job["budget_amount"] == 1200
    assert daily_job["material_responsibility"] is None and daily_job["bidding_duration_hours"] is None


def test_publishing_sets_the_bidding_deadline_on_the_server(client):
    headers, _ = login(client, DEMO_CUSTOMER)
    before = datetime.now(timezone.utc)
    job = create_open_job(client, headers, type="contractual", title="Rewire flat", bidding_duration_hours=24)
    after = datetime.now(timezone.utc)

    fetched = client.get(f"/api/jobs/{job['id']}", headers=headers).json()
    started, ends = parse(fetched["bidding_started_at"]), parse(fetched["bidding_ends_at"])
    assert ends - started == timedelta(hours=24)  # e.g. 10:00 on 18 Nov -> 10:00 on 19 Nov
    assert before - timedelta(seconds=1) <= started <= after + timedelta(seconds=1)
    assert fetched["status"] == "open"
    assert "Contractual job posted" in titles(client, headers)

    # 48 hours stays open exactly 48 hours
    job48 = create_open_job(client, headers, type="contractual", title="Paint house", bidding_duration_hours=48)
    fetched48 = client.get(f"/api/jobs/{job48['id']}", headers=headers).json()
    assert parse(fetched48["bidding_ends_at"]) - parse(fetched48["bidding_started_at"]) == timedelta(hours=48)


def test_worker_submits_one_sealed_bid_that_cannot_change(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    ravi_headers, _ = make_worker(client, "9000000511", FREELANCER, "Ravi Kumar")
    suresh_headers, _ = make_worker(client, "9000000512", BUSINESS, "Suresh Kumar")
    job = create_open_job(client, customer_headers, type="contractual", title="House Wiring",
                          material_responsibility="worker")

    # Workers see the job details, material responsibility and deadline before bidding
    view = contract(client, job["id"], ravi_headers)
    assert view["can_bid"] is True and view["my_bid"] is None
    assert view["material_label"] == "Worker should provide materials"
    assert view["bidding_ends_at"]

    for invalid in ({"total_quotation": 0}, {"estimated_completion_value": 0},
                    {"work_description": "short"}, {"estimated_completion_unit": "years"}):
        assert bid(client, job["id"], ravi_headers, **invalid).status_code == 422, invalid

    first = bid(client, job["id"], ravi_headers)
    assert first.status_code == 200, first.text
    assert first.json()["status_label"] == "Submitted – waiting for the customer's decision"
    assert first.json()["estimated_completion"] == "5 days"

    # No resubmission, no edit, no withdrawal
    duplicate = bid(client, job["id"], ravi_headers, total_quotation=9000)
    assert duplicate.status_code == 409
    assert "cannot be edited" in duplicate.json()["detail"]
    assert client.put(f"/api/jobs/{job['id']}/bid", json=BID, headers=ravi_headers).status_code == 405
    assert client.delete(f"/api/jobs/{job['id']}/bid", headers=ravi_headers).status_code == 405
    stored = asyncio.run(server.db.bids.find({"job_id": job["id"]}).to_list(None))
    assert len(stored) == 1 and stored[0]["total_quotation"] == 15000

    # The worker sees only their own bid
    view = contract(client, job["id"], ravi_headers)
    assert view["can_bid"] is False and view["my_bid"]["total_quotation"] == 15000
    assert "bids" not in view

    assert bid(client, job["id"], suresh_headers, total_quotation=12000).status_code == 200
    suresh_view = contract(client, job["id"], suresh_headers)
    assert suresh_view["my_bid"]["total_quotation"] == 12000 and "bids" not in suresh_view
    assert not contains_amount(suresh_view, 15000)
    assert client.get(f"/api/jobs/{job['id']}/bids", headers=suresh_headers).status_code == 403

    # Bid notifications for the worker; one updated bid-count notification for the customer
    assert "Bid submitted" in titles(client, ravi_headers)
    submitted = next(n for n in notifications(client, ravi_headers) if n["title"] == "Bid submitted")
    assert "₹15,000 for 'House Wiring'" in submitted["message"]  # Indian format, no ".00"
    count_notes = [n for n in notifications(client, customer_headers) if n["type"] == "bid_received"]
    assert len(count_notes) == 1
    assert count_notes[0]["message"].startswith("2 bids received")
    assert "₹" not in count_notes[0]["message"]


def test_customer_sees_each_bid_live_while_bidding_is_open(client):
    customer, _ = login(client, DEMO_CUSTOMER)
    ravi_headers, _ = make_worker(client, "9000000521", FREELANCER, "Ravi Kumar")
    suresh_headers, _ = make_worker(client, "9000000522", BUSINESS, "Suresh Kumar")
    job = create_open_job(client, customer, type="contractual", title="House Wiring")

    view = contract(client, job["id"], customer)
    assert view["status"] == "open" and view["bids"] == [] and view["selection_locked"] is False

    # The first bid is visible to the owner immediately, while the timer is running
    assert bid(client, job["id"], ravi_headers).status_code == 200
    view = contract(client, job["id"], customer)
    assert view["status"] == "open" and view["bids_count"] == 1
    assert [b["worker"]["name"] for b in view["bids"]] == ["Ravi Kumar"]
    first = view["bids"][0]
    assert first["total_quotation"] == 15000 and first["estimated_completion"] == "5 days"
    assert first["work_description"].startswith("Complete house wiring")
    assert first["additional_notes"] == "Need access to the main meter"
    assert first["worker"]["display_line"] == "Freelancer · Vijayawada"
    assert first["worker"]["primary_skill"] == "Electrical"

    # Later bids show up too, with the business details from the worker's profile
    assert bid(client, job["id"], suresh_headers, total_quotation=12000).status_code == 200
    view = contract(client, job["id"], customer)
    assert view["bids_count"] == 2 and len(view["bids"]) == 2
    suresh = next(b for b in view["bids"] if b["worker"]["name"] == "Suresh Kumar")
    assert suresh["total_quotation"] == 12000
    assert suresh["worker"]["display_line"] == "Business · Sri Electrical Works · Vijayawada"
    assert "phone" not in str(view) and "email" not in str(view)
    listed = client.get(f"/api/jobs/{job['id']}/bids", headers=customer)
    assert listed.status_code == 200 and len(listed.json()) == 2

    # Every eligible bid can be hired right away, while the timer is still running
    assert view["selection_locked"] is False and view["selection_locked_message"] is None
    assert all(b["can_select"] for b in view["bids"])
    assert all(b["status"] == "pending" for b in view["bids"])

    # Workers still see only their own bid; other customers see nothing
    for worker_headers in (ravi_headers, suresh_headers):
        worker_view = contract(client, job["id"], worker_headers)
        assert "bids" not in worker_view and worker_view["my_bid"]
        assert client.get(f"/api/jobs/{job['id']}/bids", headers=worker_headers).status_code == 403
    assert not contains_amount(contract(client, job["id"], suresh_headers), 15000)
    other = register(client, phone="9000000599", role="customer").json()
    other_headers = {"Authorization": f"Bearer {other['access_token']}"}
    assert client.get(f"/api/jobs/{job['id']}/contract", headers=other_headers).status_code == 403
    assert client.get(f"/api/jobs/{job['id']}/bids", headers=other_headers).status_code == 403
    assert client.post(f"/api/jobs/{job['id']}/contract/select", json={"bid_id": first["id"]},
                       headers=other_headers).status_code == 404

    # The customer hires before the deadline; bidding stays open while the worker decides
    selected = client.post(f"/api/jobs/{job['id']}/contract/select", json={"bid_id": first["id"]}, headers=customer)
    assert selected.status_code == 200, selected.text
    assert client.post(f"/api/jobs/{job['id']}/contract/accept", headers=ravi_headers).status_code == 200
    assert client.get(f"/api/jobs/{job['id']}", headers=customer).json()["status"] == "assigned"


def test_bids_are_revealed_after_the_deadline_with_worker_details(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]

    view = contract(client, job_id, customer)
    assert view["status"] == "bidding_closed" and view["bids_visible"] is True
    assert view["awaiting_selection"] is True
    by_name = {b["worker"]["name"]: b for b in view["bids"]}
    ravi, suresh = by_name["Ravi Kumar"], by_name["Suresh Kumar"]
    assert ravi["worker"]["display_line"] == "Freelancer · Vijayawada"
    assert ravi["worker"]["primary_skill"] == "Electrical"
    assert suresh["worker"]["display_line"] == "Business · Sri Electrical Works · Vijayawada"
    assert suresh["worker"]["shop_name"] == "Sri Electrical Works"
    assert ravi["total_quotation"] == 15000 and suresh["total_quotation"] == 12000
    assert ravi["estimated_completion"] == "5 days"
    assert ravi["work_description"].startswith("Complete house wiring")
    assert ravi["additional_notes"] == "Need access to the main meter"
    assert all(b["can_select"] for b in view["bids"])
    # No contact details in the comparison
    assert "9000000501" not in str(view) and "phone" not in str(view) and "email" not in str(view)

    assert "Bidding closed – bids ready for review" in titles(client, customer)
    # Bidding is closed: no new bids
    late_headers, _ = make_worker(client, "9000000503", FREELANCER, "Late Worker")
    late = bid(client, job_id, late_headers)
    assert late.status_code == 400 and "closed" in late.json()["detail"]
    # The marketplace no longer lists the job as open
    open_ids = [j["id"] for j in client.get("/api/jobs?status=open&limit=100", headers=late_headers).json()]
    assert job_id not in open_ids


def test_selected_worker_accepts_and_the_job_is_assigned(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    ravi_headers, ravi, ravi_bid = setup["ravi"]
    suresh_headers, _, suresh_bid = setup["suresh"]

    # The customer chooses (not the lowest quotation: Ravi quoted more than Suresh)
    selected = client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]}, headers=customer)
    assert selected.status_code == 200, selected.text
    expires = parse(selected.json()["expires_at"])
    assert timedelta(hours=2, minutes=59) < expires - datetime.now(timezone.utc) <= timedelta(hours=3)

    view = contract(client, job_id, ravi_headers)
    assert view["invitation"]["is_active"] is True
    assert view["my_bid"]["status_label"] == "Selected – awaiting your acceptance"
    assert "You have been selected!" in titles(client, ravi_headers)

    # Nobody else can act on this invitation, and the customer can't select twice
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=suresh_headers).status_code == 409
    assert client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": suresh_bid["id"]},
                       headers=customer).status_code == 409
    # The old direct-hire endpoint can't bypass the acceptance step
    assert client.post(f"/api/jobs/{job_id}/assign", params={"worker_id": ravi["id"]},
                       headers=customer).status_code == 400

    accepted = client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers)
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["final_amount"] == 15000
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers).status_code == 409

    job = client.get(f"/api/jobs/{job_id}", headers=customer).json()
    assert job["status"] == "assigned"
    participants = client.get(f"/api/jobs/{job_id}/participants", headers=customer).json()
    assert participants["worker"]["id"] == ravi["id"]
    assert participants["assignment"]["final_amount"] == 15000

    view = contract(client, job_id, customer)
    assert view["assigned"]["worker_name"] == "Ravi Kumar" and view["assigned"]["final_amount"] == 15000
    assert contract(client, job_id, suresh_headers)["my_bid"]["status_label"] == "Not Selected"
    assert contract(client, job_id, ravi_headers)["my_bid"]["status_label"] == "Selected – Accepted"

    assert "Worker accepted – job assigned" in titles(client, customer)
    assert "Job Assigned to You!" in titles(client, ravi_headers)
    assert "Another worker was selected" in titles(client, suresh_headers)

    # Messaging works for the hired pair, as for any assigned job
    sent = client.post(f"/api/jobs/{job_id}/messages", json={"content": "When can you start?"}, headers=customer)
    assert sent.status_code == 200, sent.text

    # Admin Contract Management
    admin_headers, _ = login(client, DEMO_ADMIN)
    rows = client.get("/api/admin/hired-jobs", headers=admin_headers).json()["hired_jobs"]
    row = next(r for r in rows if r["job_id"] == job_id)
    assert row["worker_details"] == "Freelancer · Vijayawada"
    assert row["final_amount"] == 15000 and row["amount_label"] == "Accepted quotation"
    history = contract(client, job_id, admin_headers)
    assert {b["status"] for b in history["bids"]} == {"accepted", "rejected"}


def test_business_worker_details_in_admin_hired_jobs(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    suresh_headers, _, suresh_bid = setup["suresh"]
    client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": suresh_bid["id"]}, headers=customer)
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=suresh_headers).status_code == 200
    admin_headers, _ = login(client, DEMO_ADMIN)
    row = next(r for r in client.get("/api/admin/hired-jobs", headers=admin_headers).json()["hired_jobs"]
               if r["job_id"] == job_id)
    assert row["worker_details"] == "Business · Sri Electrical Works · Vijayawada"
    assert row["final_amount"] == 12000


def test_invitation_expires_after_three_hours_and_customer_selects_another(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    ravi_headers, _, ravi_bid = setup["ravi"]
    suresh_headers, _, suresh_bid = setup["suresh"]

    client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]}, headers=customer)
    end_invitation(job_id)

    # Processed by the background sweep even when nobody opens the job
    assert sweep() == 1
    assert "Selected worker did not respond" in titles(client, customer)
    assert "Invitation expired" in titles(client, ravi_headers)

    # The expired invitation can't be accepted (old notification / stale screen)
    late = client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers)
    assert late.status_code == 409 and "expired" in late.json()["detail"]
    assert contract(client, job_id, ravi_headers)["my_bid"]["status_label"] == "Invitation Expired"

    view = contract(client, job_id, customer)
    by_name = {b["worker"]["name"]: b for b in view["bids"]}
    assert by_name["Ravi Kumar"]["status"] == "expired" and by_name["Ravi Kumar"]["can_select"] is False
    assert by_name["Suresh Kumar"]["can_select"] is True
    assert view["active_invitation"] is None

    # Nothing is assigned automatically; the customer picks the next worker
    assert client.get(f"/api/jobs/{job_id}", headers=customer).json()["status"] == "bidding_closed"
    reselect = client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": suresh_bid["id"]}, headers=customer)
    assert reselect.status_code == 200, reselect.text
    ravi_notes = [n for n in notifications(client, ravi_headers) if n["title"] == "Another worker was selected"]
    assert len(ravi_notes) == 1 and "no response" in ravi_notes[0]["message"]
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers).status_code == 409

    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=suresh_headers).status_code == 200
    # The expired worker is not notified a second time
    ravi_notes = [n for n in notifications(client, ravi_headers) if n["title"] == "Another worker was selected"]
    assert len(ravi_notes) == 1


def test_expiry_is_enforced_on_accept_even_before_any_sweep(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    ravi_headers, _, ravi_bid = setup["ravi"]
    client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]}, headers=customer)
    end_invitation(job_id)
    response = client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers)
    assert response.status_code == 409
    assert client.get(f"/api/jobs/{job_id}", headers=customer).json()["status"] == "bidding_closed"


def test_declined_invitation_lets_the_customer_choose_again(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    ravi_headers, _, ravi_bid = setup["ravi"]
    suresh_headers, _, suresh_bid = setup["suresh"]

    client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]}, headers=customer)
    assert client.post(f"/api/jobs/{job_id}/contract/decline", headers=ravi_headers).status_code == 200
    assert "Selected worker declined" in titles(client, customer)
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers).status_code == 409
    assert client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]},
                       headers=customer).status_code == 400  # declined bids can't be re-selected
    assert client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": suresh_bid["id"]},
                       headers=customer).status_code == 200
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=suresh_headers).status_code == 200


def test_only_the_job_owner_can_select(client):
    setup = two_bids(client)
    job_id = setup["job"]["id"]
    ravi_headers, _, ravi_bid = setup["ravi"]
    other = register(client, phone="9000000598", role="customer").json()
    other_headers = {"Authorization": f"Bearer {other['access_token']}"}
    assert client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]},
                       headers=other_headers).status_code == 404
    assert client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]},
                       headers=ravi_headers).status_code == 403


def test_no_bids_closes_the_job_and_customer_can_repost_or_cancel(client):
    customer, _ = login(client, DEMO_CUSTOMER)
    job = create_open_job(client, customer, type="contractual", title="Garden wall", bidding_duration_hours=6)
    end_bidding(job["id"])
    assert sweep() == 1
    view = contract(client, job["id"], customer)
    assert view["status"] == "no_bids" and view["status_label"] == "No bids received"
    assert view["can_repost"] is True and view["can_cancel"] is True
    assert "No bids received" in titles(client, customer)

    reposted = client.post(f"/api/jobs/{job['id']}/contract/repost",
                           json={"bidding_duration_hours": 12}, headers=customer)
    assert reposted.status_code == 200, reposted.text
    fetched = client.get(f"/api/jobs/{job['id']}", headers=customer).json()
    assert fetched["status"] == "open" and fetched["bidding_duration_hours"] == 12
    assert parse(fetched["bidding_ends_at"]) - parse(fetched["bidding_started_at"]) == timedelta(hours=12)
    assert client.post(f"/api/jobs/{job['id']}/contract/repost", json={"bidding_duration_hours": 0},
                       headers=customer).status_code == 422

    end_bidding(job["id"])
    assert contract(client, job["id"], customer)["status"] == "no_bids"
    assert client.post(f"/api/jobs/{job['id']}/contract/cancel", headers=customer).status_code == 200
    assert client.get(f"/api/jobs/{job['id']}", headers=customer).json()["status"] == "cancelled"


def test_bids_waiting_for_selection_stay_available(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    # Bids exist but the customer hasn't selected: the job waits in "bidding closed"
    sweep()
    sweep()
    view = contract(client, job_id, customer)
    assert view["status"] == "bidding_closed" and view["awaiting_selection"] is True
    assert view["can_repost"] is False
    closed_notes = [n for n in notifications(client, customer) if n["type"] == "bidding_closed"]
    assert len(closed_notes) == 1  # no duplicate notifications from repeated sweeps


def test_daily_jobs_keep_the_apply_and_hire_flow(client):
    customer, _ = login(client, DEMO_CUSTOMER)
    worker_headers, worker = login(client, DEMO_WORKER)
    job = create_open_job(client, customer, title="Fix fan", budget_amount=700)
    assert job["bidding_ends_at"] is None and job["material_responsibility"] is None
    hire(client, customer, worker_headers, worker["id"], job)
    participants = client.get(f"/api/jobs/{job['id']}/participants", headers=customer).json()
    assert participants["assignment"]["final_amount"] == 700
    # Bidding endpoints don't apply to daily jobs
    assert bid(client, job["id"], worker_headers).status_code == 400
    assert client.get(f"/api/jobs/{job['id']}/contract", headers=customer).status_code == 400


def test_day_planner_quick_bid_cannot_bypass_the_quotation(client):
    customer, _ = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)
    job = create_open_job(client, customer, type="contractual", title="Roof repair")
    response = client.post("/api/planner/quick-bid", json={"job_id": job["id"], "bid_amount": 100},
                           headers=worker_headers)
    assert response.status_code == 400


# A bid with a visiting charge: total quotation = visiting charge + project quotation
SPLIT_BID = {**{k: v for k, v in BID.items() if k != "total_quotation"}, "visiting_charge": 300, "project_quotation": 5000}


def amounts(view):
    return {b["worker"]["name"]: (b["visiting_charge"], b["project_quotation"], b["total_quotation"]) for b in view["bids"]}


def test_visiting_charge_and_project_quotation_make_the_total(client):
    customer, _ = login(client, DEMO_CUSTOMER)
    ravi_headers, _ = make_worker(client, "9000000521", FREELANCER, "Ravi Kumar")
    suresh_headers, _ = make_worker(client, "9000000522", BUSINESS, "Suresh Kumar")
    job_id = create_open_job(client, customer, type="contractual", title="Kitchen Wiring",
                             material_responsibility="worker")["id"]
    url = f"/api/jobs/{job_id}/bid"

    # The server works out the total itself and refuses a total that does not add up
    assert client.post(url, json={**SPLIT_BID, "total_quotation": 9999}, headers=ravi_headers).status_code == 422
    for bad in ({"visiting_charge": -1}, {"project_quotation": 0}, {"project_quotation": None},
                {"visiting_charge": 1, "project_quotation": 10_000_000}):
        assert client.post(url, json={**SPLIT_BID, **bad}, headers=ravi_headers).status_code == 422, bad
    assert contract(client, job_id, customer)["bids"] == []

    submitted = client.post(url, json={**SPLIT_BID, "total_quotation": 5300}, headers=ravi_headers)
    assert submitted.status_code == 200, submitted.text
    body = submitted.json()
    assert (body["visiting_charge"], body["project_quotation"], body["total_quotation"]) == (300, 5000, 5300)
    # Without a total the server adds it up; a visiting charge of 0 is allowed
    other = client.post(url, json={**SPLIT_BID, "visiting_charge": 0, "project_quotation": 4800}, headers=suresh_headers)
    assert other.status_code == 200 and other.json()["total_quotation"] == 4800
    # Still one bid per worker
    assert client.post(url, json=SPLIT_BID, headers=ravi_headers).status_code == 409

    stored = asyncio.run(server.db.bids.find_one({"id": body["id"]}))
    assert (stored["visiting_charge"], stored["project_quotation"], stored["total_quotation"]) == (300, 5000, 5300)
    assert stored["bid_amount"] + stored["visiting_charge"] == stored["total_quotation"]

    # The customer sees every worker's breakdown during bidding, after it closes and after assignment
    expected = {"Ravi Kumar": (300, 5000, 5300), "Suresh Kumar": (0, 4800, 4800)}
    assert amounts(contract(client, job_id, customer)) == expected
    listed = client.get(f"/api/jobs/{job_id}/bids", headers=customer).json()
    assert amounts({"bids": listed}) == expected
    mine = contract(client, job_id, ravi_headers)["my_bid"]
    assert (mine["visiting_charge"], mine["project_quotation"], mine["total_quotation"]) == (300, 5000, 5300)

    end_bidding(job_id)
    view = contract(client, job_id, customer)
    assert amounts(view) == expected
    ravi_bid = next(b for b in view["bids"] if b["worker"]["name"] == "Ravi Kumar")
    assert client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": ravi_bid["id"]}, headers=customer).status_code == 200
    assert amounts(contract(client, job_id, customer)) == expected

    # If the project goes ahead, the agreed amount is the total quotation
    accepted = client.post(f"/api/jobs/{job_id}/contract/accept", headers=ravi_headers)
    assert accepted.status_code == 200 and accepted.json()["final_amount"] == 5300
    view = contract(client, job_id, customer)
    assert amounts(view) == expected
    assert (view["assigned"]["final_amount"], view["assigned"]["visiting_charge"], view["assigned"]["project_quotation"]) == (5300, 300, 5000)
    assert client.get(f"/api/jobs/{job_id}/participants", headers=customer).json()["assignment"]["final_amount"] == 5300

    # Complete & Pay still charges exactly the agreed amount
    pay = "/api/payments/create-order"
    assert client.post(pay, json={"job_id": job_id, "method": "cod", "amount": 5000}, headers=customer).status_code == 400
    assert client.post(pay, json={"job_id": job_id, "method": "cod", "amount": 5300}, headers=customer).status_code == 200

    admin_headers, _ = login(client, DEMO_ADMIN)
    assert amounts(contract(client, job_id, admin_headers)) == expected


def test_bids_made_before_the_visiting_charge_still_show_correctly(client):
    setup = two_bids(client)  # sent the old way: a total only
    job_id, customer = setup["job"]["id"], setup["customer"]
    assert amounts(contract(client, job_id, customer)) == {
        "Ravi Kumar": (0, 15000, 15000), "Suresh Kumar": (0, 12000, 12000)}
    # An even older record kept an amount plus a visiting charge, with no total
    asyncio.run(server.db.bids.insert_one({
        "id": "older-bid", "job_id": job_id, "worker_id": "someone", "bid_amount": 4000,
        "visiting_charge": 200, "status": "pending", "created_at": datetime.now(timezone.utc)}))
    older = next(b for b in contract(client, job_id, customer)["bids"] if b["id"] == "older-bid")
    assert (older["visiting_charge"], older["project_quotation"], older["total_quotation"]) == (200, 4000, 4200)


# --- Hiring before the bidding deadline --------------------------------------------------


def open_job_with_bids(client, *workers):
    """A contractual job whose bidding is still open, with one bid per (phone, profile, name)."""
    customer, _ = login(client, DEMO_CUSTOMER)
    job = create_open_job(client, customer, type="contractual", title="Kitchen Renovation")
    bids = []
    for phone, profile, name in workers:
        headers, user = make_worker(client, phone, profile, name)
        response = bid(client, job["id"], headers)
        assert response.status_code == 200, response.text
        bids.append((headers, user, response.json()))
    return customer, job, bids


def select(client, job_id, bid_id, headers):
    return client.post(f"/api/jobs/{job_id}/contract/select", json={"bid_id": bid_id}, headers=headers)


def test_customer_hires_before_the_deadline_and_bidding_ends_on_acceptance(client):
    customer, job, bids = open_job_with_bids(
        client,
        ("9000000601", FREELANCER, "Worker A"),
        ("9000000602", BUSINESS, "Worker B"),
    )
    (a_headers, a, a_bid), (b_headers, b, b_bid) = bids
    job_id = job["id"]
    ends = contract(client, job_id, customer)["bidding_ends_at"]
    assert parse(ends) > datetime.now(timezone.utc) + timedelta(hours=23)

    assert select(client, job_id, a_bid["id"], customer).status_code == 200
    view = contract(client, job_id, customer)
    # Bidding keeps running (same deadline) while Worker A decides
    assert view["status"] == "open" and view["bidding_ends_at"] == ends
    assert view["active_invitation"]["bid_id"] == a_bid["id"]
    assert not any(x["can_select"] for x in view["bids"])
    assert contract(client, job_id, a_headers)["invitation"]["is_active"] is True
    assert "You have been selected!" in titles(client, a_headers)

    # A second hire (double click, or another bid) cannot create a second invitation
    assert select(client, job_id, a_bid["id"], customer).status_code == 409
    assert select(client, job_id, b_bid["id"], customer).status_code == 409

    # Other workers can still bid until the deadline
    c_headers, _ = make_worker(client, "9000000603", FREELANCER, "Worker C")
    assert bid(client, job_id, c_headers, total_quotation=9000).status_code == 200

    # Worker A accepts: the job is assigned, bidding ends and nobody else can be hired
    accepted = client.post(f"/api/jobs/{job_id}/contract/accept", headers=a_headers)
    assert accepted.status_code == 200, accepted.text
    view = contract(client, job_id, customer)
    assert view["status"] == "assigned" and view["assigned"]["bid_id"] == a_bid["id"]
    assert parse(view["bidding_closed_at"]) < parse(ends)
    assert {x["worker"]["name"]: x["status"] for x in view["bids"]} == {
        "Worker A": "accepted", "Worker B": "rejected", "Worker C": "rejected"}
    assert not any(x["can_select"] for x in view["bids"])
    assert select(client, job_id, b_bid["id"], customer).status_code == 400
    d_headers, _ = make_worker(client, "9000000604", FREELANCER, "Worker D")
    late = bid(client, job_id, d_headers)
    assert late.status_code == 400 and "closed" in late.json()["detail"]
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=b_headers).status_code == 409
    assignment = asyncio.run(server.db.assignments.find_one({"job_id": job_id}))
    assert assignment["worker_id"] == a["id"] and assignment["final_amount"] == 15000
    assert "Another worker was selected" in titles(client, b_headers)


def test_early_hire_decline_and_no_response_let_the_customer_choose_again(client):
    customer, job, bids = open_job_with_bids(
        client,
        ("9000000611", FREELANCER, "Worker A"),
        ("9000000612", BUSINESS, "Worker B"),
        ("9000000613", FREELANCER, "Worker C"),
    )
    (a_headers, _, a_bid), (b_headers, _, b_bid), (c_headers, c, c_bid) = bids
    job_id = job["id"]

    # Worker A declines while bidding is open
    assert select(client, job_id, a_bid["id"], customer).status_code == 200
    assert client.post(f"/api/jobs/{job_id}/contract/decline", headers=a_headers).status_code == 200
    view = contract(client, job_id, customer)
    assert view["status"] == "open" and view["active_invitation"] is None
    assert {x["worker"]["name"]: x["can_select"] for x in view["bids"]} == {
        "Worker A": False, "Worker B": True, "Worker C": True}

    # Worker B does not respond within 3 hours (still before the bidding deadline)
    assert select(client, job_id, b_bid["id"], customer).status_code == 200
    end_invitation(job_id)
    sweep()
    view = contract(client, job_id, customer)
    assert view["status"] == "open" and view["active_invitation"] is None
    assert next(x for x in view["bids"] if x["id"] == b_bid["id"])["status"] == "expired"
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=b_headers).status_code == 409
    assert "Selected worker did not respond" in titles(client, customer)

    # The customer hires Worker C; the deadline passes while C is deciding
    assert select(client, job_id, c_bid["id"], customer).status_code == 200
    end_bidding(job_id)
    sweep()
    view = contract(client, job_id, customer)
    assert view["status"] == "bidding_closed" and view["active_invitation"]["bid_id"] == c_bid["id"]
    closed = next(n for n in notifications(client, customer) if n["title"] == "Bidding closed – bids ready for review")
    assert "still has until" in closed["message"]
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=c_headers).status_code == 200
    assert contract(client, job_id, customer)["status"] == "assigned"


def test_hiring_after_the_deadline_still_works(client):
    setup = two_bids(client)
    job_id, customer = setup["job"]["id"], setup["customer"]
    assert contract(client, job_id, customer)["status"] == "bidding_closed"
    assert select(client, job_id, setup["suresh"][2]["id"], customer).status_code == 200
    assert client.post(f"/api/jobs/{job_id}/contract/accept", headers=setup["suresh"][0]).status_code == 200
    assert contract(client, job_id, customer)["status"] == "assigned"


def test_only_the_owner_can_hire_early_and_only_bids_of_that_job(client):
    customer, job, bids = open_job_with_bids(client, ("9000000621", FREELANCER, "Worker A"))
    a_headers, _, a_bid = bids[0]
    other = register(client, phone="9000000629", role="customer").json()
    other_headers = {"Authorization": f"Bearer {other['access_token']}"}
    assert select(client, job["id"], a_bid["id"], other_headers).status_code == 404
    assert select(client, job["id"], a_bid["id"], a_headers).status_code == 403
    # A bid from another job cannot be used on this one
    _, job2, bids2 = open_job_with_bids(client, ("9000000622", FREELANCER, "Worker B"))
    assert select(client, job["id"], bids2[0][2]["id"], customer).status_code == 404
    assert asyncio.run(server.db.jobs.find_one({"id": job["id"]})).get("selected_bid_id") is None


def test_existing_records_can_be_hired_early_without_any_migration(client):
    """Jobs and bids saved before this change (older fields, missing profile details)."""
    customer, user = login(client, DEMO_CUSTOMER)
    job = create_open_job(client, customer, type="contractual", title="Full house rewiring")
    job_id = job["id"]
    # A worker with only the basic profile (no worker type, city or photo) and an older
    # bid record without total, estimated completion or description fields
    plain = register(client, phone="9000000631", role="worker", name="Priya Sharma").json()
    asyncio.run(server.db.bids.insert_one({
        "id": "existing-bid", "job_id": job_id, "worker_id": plain["user"]["id"], "bid_amount": 5000,
        "visiting_charge": 200, "status": "pending", "created_at": datetime.now(timezone.utc)}))
    asyncio.run(server.db.jobs.update_one({"id": job_id}, {"$set": {"bids_count": 1}}))
    before = asyncio.run(server.db.bids.find_one({"id": "existing-bid"}, {"_id": 0}))

    view = contract(client, job_id, customer)
    existing = view["bids"][0]
    assert view["status"] == "open" and existing["can_select"] is True
    assert (existing["visiting_charge"], existing["project_quotation"], existing["total_quotation"]) == (200, 5000, 5200)
    assert existing["estimated_completion"] is None and existing["work_description"] == ""
    assert existing["worker"]["name"] == "Priya Sharma"
    assert existing["worker"]["city"] is None and existing["worker"]["worker_type_label"] is None
    # Reading it changed nothing
    assert asyncio.run(server.db.bids.find_one({"id": "existing-bid"}, {"_id": 0})) == before

    assert select(client, job_id, "existing-bid", customer).status_code == 200
    stored = asyncio.run(server.db.bids.find_one({"id": "existing-bid"}, {"_id": 0}))
    # Only the hiring fields change; the amounts stay exactly as they were
    assert stored["status"] == "selected"
    assert {k: stored[k] for k in ("bid_amount", "visiting_charge")} == {"bid_amount": 5000, "visiting_charge": 200}
    assert "total_quotation" not in stored


def test_jobs_without_a_deadline_still_close_when_a_worker_is_selected(client):
    customer, job, bids = open_job_with_bids(client, ("9000000641", FREELANCER, "Worker A"))
    asyncio.run(server.db.jobs.update_one({"id": job["id"]}, {"$set": {"bidding_ends_at": None}}))
    assert select(client, job["id"], bids[0][2]["id"], customer).status_code == 200
    assert contract(client, job["id"], customer)["status"] == "bidding_closed"
