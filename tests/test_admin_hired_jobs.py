import asyncio
from datetime import datetime, timedelta, timezone

import server
from tests.helpers import DEMO_ADMIN, DEMO_CUSTOMER, DEMO_WORKER, create_open_job, hire, login


def test_admin_sees_final_agreed_hiring_amount(client):
    customer_headers, customer = login(client, DEMO_CUSTOMER)
    worker_headers, worker = login(client, DEMO_WORKER)
    admin_headers, _ = login(client, DEMO_ADMIN)

    # Contractual: the final amount is the worker's accepted quotation
    job = create_open_job(client, customer_headers, type="contractual", title="Repaint balcony")
    bid = client.post(
        f"/api/jobs/{job['id']}/bid",
        json={"total_quotation": 4500, "estimated_completion_value": 3, "work_description": "Scrape and repaint the balcony"},
        headers=worker_headers,
    )
    assert bid.status_code == 200, bid.text
    asyncio.run(server.db.jobs.update_one(
        {"id": job["id"]}, {"$set": {"bidding_ends_at": datetime.now(timezone.utc) - timedelta(seconds=1)}}
    ))
    select = client.post(
        f"/api/jobs/{job['id']}/contract/select", json={"bid_id": bid.json()["id"]}, headers=customer_headers
    )
    assert select.status_code == 200, select.text
    accept = client.post(f"/api/jobs/{job['id']}/contract/accept", headers=worker_headers)
    assert accept.status_code == 200, accept.text

    # Daily: the fixed amount, exactly as before
    daily = create_open_job(client, customer_headers, title="Fix tap", budget_amount=900)
    hire(client, customer_headers, worker_headers, worker["id"], daily)

    response = client.get("/api/admin/hired-jobs", headers=admin_headers)
    assert response.status_code == 200, response.text
    rows = response.json()["hired_jobs"]
    row = next(r for r in rows if r["job_title"] == "Repaint balcony")
    assert row["final_amount"] == 4500
    assert row["amount_label"] == "Accepted quotation"
    assert row["customer"]["name"] == customer["name"]
    assert row["worker"]["name"] == worker["name"]
    assert row["status"] == "assigned"
    assert row["hired_at"]
    assert row["job_id"] == job["id"]

    daily_row = next(r for r in rows if r["job_title"] == "Fix tap")
    assert daily_row["final_amount"] == 900
    assert daily_row["amount_label"] is None and daily_row["worker_details"] is None

    participants = client.get(f"/api/jobs/{job['id']}/participants", headers=customer_headers).json()
    assert participants["assignment"]["final_amount"] == 4500

    assert client.get("/api/admin/hired-jobs", headers=customer_headers).status_code == 403
