import asyncio

import server
from tests.helpers import DEMO_CUSTOMER, DEMO_WORKER, create_open_job, hire, login, register

PHOTO = "/uploads/profile.jpg"

FREELANCER = {
    "profile_photo_url": PHOTO,
    "worker_type": "freelancer",
    "primary_skill": "Plumbing",
    "additional_skills": ["Repair", "Cleaning"],
    "experience_years": 4,
    "city": "Hyderabad",
    "state": "Telangana",
    "pin_code": "500033",
    "service_radius_km": 15,
    "service_mode": "customer_location",
}

SHOP = {
    **FREELANCER,
    "worker_type": "shop_based",
    "worker_designation": "shop_owner",
    "service_mode": "both",
    "shop_name": "Sai Plumbing Works",
    "shop_work_types": ["Plumbing", "Other"],
    "shop_work_type_other": "Water tank cleaning",
    "shop_address": "12-3 Main Road, Ameerpet",
    "shop_landmark": "Near Metro Station",
    "shop_city": "Hyderabad",
    "shop_state": "Telangana",
    "shop_pin_code": "500016",
    "shop_services": ["Tap and leak repair", "Pipe fitting"],
    "shop_opening_time": "09:00",
    "shop_closing_time": "19:00",
}


def new_worker(client, phone):
    body = register(client, phone=phone, role="worker").json()
    return {"Authorization": f"Bearer {body['access_token']}"}


def me(client, headers):
    return client.get("/api/auth/me", headers=headers).json()


def save(client, headers, data):
    return client.put("/api/workers/profile/details", json=data, headers=headers)


def test_new_worker_must_complete_setup_but_existing_workers_do_not(client):
    headers = new_worker(client, "9000000301")
    assert me(client, headers)["worker_profile_setup_completed"] is False

    demo_headers, _ = login(client, DEMO_WORKER)
    assert me(client, demo_headers)["worker_profile_setup_completed"] is True  # existing account

    customer_headers, _ = login(client, DEMO_CUSTOMER)
    assert me(client, customer_headers)["worker_profile_setup_completed"] is None
    assert client.get("/api/workers/profile/setup", headers=customer_headers).status_code == 403

    setup = client.get("/api/workers/profile/setup", headers=headers).json()
    assert setup["setup_completed"] is False
    assert setup["account"]["phone"] == "9000000301"
    assert setup["profile"]["worker_type"] is None and setup["profile"]["about_me"] is None
    assert setup["profile"]["experience_years"] is None  # not a made-up 0

    # A draft can leave experience empty
    assert save(client, headers, {"experience_years": None, "primary_skill": "Painting"}).status_code == 200


def test_progress_is_saved_and_restored_with_partial_data(client):
    headers = new_worker(client, "9000000302")
    response = save(client, headers, {"worker_type": "freelancer", "primary_skill": "Painting", "profile_setup_step": 2})
    assert response.status_code == 200, response.text

    # A fresh login (e.g. after closing the browser) restores the saved progress
    relogin = client.post("/api/auth/login", json={"phone": "9000000302", "password": "secret123"}).json()
    profile = client.get(
        "/api/workers/profile/setup", headers={"Authorization": f"Bearer {relogin['access_token']}"}
    ).json()["profile"]
    assert profile["worker_type"] == "freelancer"
    assert profile["primary_skill"] == "Painting"
    assert profile["profile_setup_step"] == 2
    assert profile["profile_setup_completed"] is False


def test_create_freelancer_profile(client):
    headers = new_worker(client, "9000000303")
    # Shop details entered before switching to freelancer are discarded on creation
    assert save(client, headers, {**FREELANCER, "shop_name": "Old shop", "worker_designation": "employee"}).status_code == 200

    response = client.post("/api/workers/profile/setup/complete", headers=headers)
    assert response.status_code == 200, response.text
    profile = response.json()["profile"]
    assert response.json()["setup_completed"] is True
    assert profile["shop_name"] is None and profile["worker_designation"] is None
    assert profile["skills"] == ["Plumbing", "Repair", "Cleaning"]
    assert profile["about_me"] is None and profile["working_days"] == []  # skipped optional fields stay empty
    assert me(client, headers)["worker_profile_setup_completed"] is True

    # Repeated clicks are harmless
    again = client.post("/api/workers/profile/setup/complete", headers=headers)
    assert again.status_code == 200
    assert asyncio.run(server.db.worker_profiles.count_documents({"user_id": me(client, headers)["id"]})) == 1


def test_create_shop_profile_and_required_field_errors(client):
    headers = new_worker(client, "9000000304")
    incomplete = client.post("/api/workers/profile/setup/complete", headers=headers)
    assert incomplete.status_code == 422
    sections = {e["section"] for e in incomplete.json()["detail"]}
    assert sections == {1, 2, 3}

    assert save(client, headers, {**SHOP, "shop_services": []}).status_code == 200
    missing_services = client.post("/api/workers/profile/setup/complete", headers=headers)
    assert missing_services.status_code == 422
    assert [e["loc"][-1] for e in missing_services.json()["detail"]] == ["shop_services"]

    assert save(client, headers, {"shop_services": SHOP["shop_services"]}).status_code == 200
    created = client.post("/api/workers/profile/setup/complete", headers=headers)
    assert created.status_code == 200, created.text
    profile = created.json()["profile"]
    assert profile["worker_designation"] == "shop_owner"
    assert profile["shop_work_type_other"] == "Water tank cleaning"


def test_validation_rules(client):
    headers = new_worker(client, "9000000305")
    assert save(client, headers, {"pin_code": "12345"}).status_code == 422
    assert save(client, headers, {"shop_opening_time": "25:00"}).status_code == 422
    assert save(client, headers, {"worker_type": "agency"}).status_code == 422
    assert save(client, headers, {"profile_photo_url": "https://evil.example/x.jpg"}).status_code == 422
    assert save(client, headers, {"working_days": ["funday"]}).status_code == 422
    assert save(client, headers, {"service_radius_km": 500}).status_code == 422

    # Freelancers can't choose shop-based service modes
    assert save(client, headers, {**FREELANCER, "service_mode": "my_shop"}).status_code == 200
    errors = client.post("/api/workers/profile/setup/complete", headers=headers).json()["detail"]
    assert [e["loc"][-1] for e in errors] == ["service_mode"]


def test_locked_fields_and_editing_after_creation(client):
    headers = new_worker(client, "9000000306")
    save(client, headers, SHOP)
    assert client.post("/api/workers/profile/setup/complete", headers=headers).status_code == 200

    for change in ({"worker_type": "freelancer"}, {"shop_name": "New Name"}, {"worker_designation": "employee"}):
        response = save(client, headers, change)
        assert response.status_code == 403, change
        assert "contact support" in response.json()["detail"]

    # Optional details can be filled in later, and permitted fields edited
    updated = save(
        client,
        headers,
        {
            "about_me": "15 years of plumbing work",
            "languages_known": ["Telugu", "Hindi"],
            "working_days": ["sat", "mon"],
            "working_hours_start": "08:00",
            "working_hours_end": "18:00",
            "starting_price": 300,
            "additional_skills": ["Repair", "Painting"],
            "shop_name": SHOP["shop_name"],  # unchanged locked value is fine
        },
    )
    assert updated.status_code == 200, updated.text
    profile = updated.json()["profile"]
    assert profile["working_days"] == ["mon", "sat"]
    assert profile["skills"] == ["Plumbing", "Repair", "Painting"]
    assert profile["profile_setup_completed"] is True

    # Required details can't be blanked out after creation
    assert save(client, headers, {"city": ""}).status_code == 422
    assert save(client, headers, {"working_hours_end": None}).status_code == 422


def test_worker_features_blocked_until_profile_is_created(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    headers = new_worker(client, "9000000307")
    daily = create_open_job(client, customer_headers, title="Fix fan")
    contract = create_open_job(client, customer_headers, title="Rewire house", type="contractual")

    blocked = [
        client.get("/api/worker/dashboard-data", headers=headers),
        client.get("/api/worker/applications", headers=headers),
        client.post(f"/api/jobs/{daily['id']}/apply", json={"message": "hi"}, headers=headers),
        client.post(
            f"/api/jobs/{contract['id']}/bid",
            json={"total_quotation": 500, "estimated_completion_value": 2, "work_description": "Rewire all rooms"},
            headers=headers,
        ),
    ]
    for response in blocked:
        assert response.status_code == 403
        assert "complete your worker profile" in response.json()["detail"]

    save(client, headers, FREELANCER)
    assert client.post("/api/workers/profile/setup/complete", headers=headers).status_code == 200
    assert client.get("/api/worker/dashboard-data", headers=headers).status_code == 200
    assert client.post(f"/api/jobs/{daily['id']}/apply", json={"message": "hi"}, headers=headers).status_code == 200

    # Existing workers (no setup flag) keep full access
    demo_headers, _ = login(client, DEMO_WORKER)
    assert client.get("/api/worker/dashboard-data", headers=demo_headers).status_code == 200


def test_profile_stats_and_verification_come_from_real_data(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    headers = new_worker(client, "9000000308")
    save(client, headers, FREELANCER)
    client.post("/api/workers/profile/setup/complete", headers=headers)
    worker = me(client, headers)

    setup = client.get("/api/workers/profile/setup", headers=headers).json()
    assert setup["stats"] == {"jobs_completed": 0, "average_rating": None, "reviews_count": 0}
    assert setup["verification"] == {"status": "NOT_SUBMITTED", "is_verified": False}

    job = create_open_job(client, customer_headers, title="Install geyser")
    hire(client, customer_headers, headers, worker["id"], job)
    paid = client.post(
        "/api/payments/create-order", json={"job_id": job["id"], "method": "cod"}, headers=customer_headers
    )
    assert paid.status_code == 200, paid.text
    review = client.post(f"/api/jobs/{job['id']}/review", json={"stars": 4, "comment": "Good"}, headers=customer_headers)
    assert review.status_code == 200, review.text

    stats = client.get("/api/workers/profile/setup", headers=headers).json()["stats"]
    assert stats == {"jobs_completed": 1, "average_rating": 4.0, "reviews_count": 1}

    asyncio.run(server.db.users.update_one(
        {"id": worker["id"]}, {"$set": {"verification_status": "PENDING_VERIFICATION"}}
    ))
    verification = client.get("/api/workers/profile/setup", headers=headers).json()["verification"]
    assert verification == {"status": "PENDING_VERIFICATION", "is_verified": False}


def test_existing_profile_api_still_works(client):
    headers, _ = login(client, DEMO_WORKER)
    response = client.put(
        "/api/workers/profile", json={"experience_years": 6, "service_radius_km": 20}, headers=headers
    )
    assert response.status_code == 200
    assert response.json()["experience_years"] == 6
