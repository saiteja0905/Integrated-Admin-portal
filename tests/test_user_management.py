"""Admin User Management: all three account roles, details, strikes and suspension."""
import asyncio

import server
from tests.helpers import DEMO_ADMIN, DEMO_CUSTOMER, DEMO_WORKER, login, register
from tests.test_contract_bidding import BUSINESS, make_worker

USERS = "/api/admin/users"


def all_users(client, headers, **params):
    response = client.get(USERS, params={"limit": 100, **params}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def strike(client, headers, user_id, text="Repeated no-show", request_id=None):
    body = {"reason": "policy_violation", "description": text}
    if request_id:
        body["request_id"] = request_id
    return client.post(f"{USERS}/{user_id}/strike", json=body, headers=headers)


def snapshot(user_id):
    doc = asyncio.run(server.db.users.find_one({"id": user_id}, {"_id": 0}))
    doc.setdefault("status", "active")  # older records have no status field: active
    return doc


def test_all_existing_accounts_are_listed_with_their_roles(client):
    admin, _ = login(client, DEMO_ADMIN)
    rows = all_users(client, admin)
    total = asyncio.run(server.db.users.count_documents({}))
    assert len(rows) == total
    roles = {r["phone"]: r["role"] for r in rows if r["phone"]}
    assert roles["9876543210"] == "customer"
    assert roles["9876543211"] == "worker"
    assert roles["9876543212"] == "admin"
    # Authorized admin e-mail accounts are admins too, and their generated numbers are not shown
    admins = all_users(client, admin, role="admin")
    assert len(admins) >= 2 and all(r["role"] == "admin" for r in admins)
    assert all(r["phone"] is None for r in admins if r["id"].startswith("admin-"))
    assert {r["role"] for r in all_users(client, admin, role="worker")} == {"worker"}
    assert {r["role"] for r in all_users(client, admin, role="customer")} == {"customer"}
    worker = next(r for r in rows if r["role"] == "worker")
    assert worker["verification_status"] == "NOT_SUBMITTED"
    assert all(r["verification_status"] is None for r in rows if r["role"] != "worker")


def test_listing_is_paged_and_changes_nothing(client):
    admin, _ = login(client, DEMO_ADMIN)
    for i in range(5):
        assert register(client, phone=f"900000080{i}", name=f"Paged User {i}").status_code == 200
    before = asyncio.run(server.db.users.find({}, {"_id": 0}).to_list(None))
    first = client.get(USERS, params={"limit": 3, "skip": 0}, headers=admin).json()
    second = client.get(USERS, params={"limit": 3, "skip": 3}, headers=admin).json()
    assert len(first) == 3 and len(second) == 3
    assert not {r["id"] for r in first} & {r["id"] for r in second}
    client.get(f"{USERS}/{first[0]['id']}/activity", headers=admin)
    after = asyncio.run(server.db.users.find({}, {"_id": 0}).to_list(None))
    assert before == after
    assert "password_hash" not in first[0]


def test_customer_details_come_from_the_customer_profile(client):
    admin, _ = login(client, DEMO_ADMIN)
    response = register(client, phone="9000000811", name="Kavya Rao", email="kavya@example.com")
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    user_id = response.json()["user"]["id"]
    client.put("/api/customers/profile", json={"gender": "female", "city": "Guntur", "pin_code": "522001"}, headers=headers)
    data = client.get(f"{USERS}/{user_id}/activity", headers=admin).json()
    profile = data["customer_profile"]
    assert profile["name"] == "Kavya Rao" and profile["email"] == "kavya@example.com"
    assert profile["phone"] == "9000000811" and profile["gender"] == "female"
    assert profile["city"] == "Guntur" and profile["pin_code"] == "522001"
    assert data["worker_profile"] is None and data["user"]["role"] == "customer"

    # Google customers: the generated placeholder number is never shown as their mobile number
    google = client.post("/api/auth/google", json={"email": "g.admin.view@example.com", "name": "G View", "role": "customer"}).json()
    row = next(r for r in all_users(client, admin, search="g.admin.view") if r["id"] == google["user"]["id"])
    assert row["phone"] is None
    details = client.get(f"{USERS}/{google['user']['id']}/activity", headers=admin).json()
    assert details["customer_profile"]["phone"] is None and details["user"]["phone"] is None


def test_worker_details_use_the_worker_profile_photo_and_fields(client):
    admin, _ = login(client, DEMO_ADMIN)
    _, worker = make_worker(client, "9000000821", BUSINESS, "Suresh Kumar")
    row = next(r for r in all_users(client, admin, role="worker") if r["id"] == worker["id"])
    assert row["profile_photo_url"] == BUSINESS["profile_photo_url"]
    data = client.get(f"{USERS}/{worker['id']}/activity", headers=admin).json()
    w = data["worker_profile"]
    assert w["worker_type"] == "shop_based" and w["shop_name"] == "Sri Electrical Works"
    assert w["primary_skill"] == "Plumbing" and w["city"] == "Vijayawada"
    assert w["shop_address"] == "4-12 Eluru Road" and w["completed_jobs"] == 0
    assert data["user"]["verification_status"] == "NOT_SUBMITTED"
    assert data["customer_profile"] is None


def test_three_strikes_suspend_and_reactivation_keeps_history(client):
    admin, _ = login(client, DEMO_ADMIN)
    _, worker = login(client, DEMO_WORKER)
    wid = worker["id"]

    one = strike(client, admin, wid, "First warning").json()
    assert one["total_strikes"] == 1 and one["suspended"] is False
    two = strike(client, admin, wid, "Second warning").json()
    assert two["total_strikes"] == 2 and two["suspended"] is False
    assert snapshot(wid)["status"] == "active"
    three = strike(client, admin, wid, "Third warning").json()
    assert three["total_strikes"] == 3 and three["suspended"] is True
    assert snapshot(wid)["status"] == "suspended"
    assert client.post("/api/auth/login", json=DEMO_WORKER).status_code == 403

    # Reactivating keeps every strike on record
    assert client.put(f"{USERS}/{wid}/suspend", json={"suspend": False}, headers=admin).status_code == 200
    assert client.post("/api/auth/login", json=DEMO_WORKER).status_code == 200
    data = client.get(f"{USERS}/{wid}/activity", headers=admin).json()
    assert data["strike_count"] == 3
    assert sorted(s["description"] for s in data["strike_history"]) == ["First warning", "Second warning", "Third warning"]
    row = next(r for r in all_users(client, admin) if r["id"] == wid)
    assert row["strike_count"] == 3 and row["status"] == "active"
    assert asyncio.run(server.db.worker_profiles.find_one({"user_id": wid})) is not None


def test_direct_suspension_works_without_strikes(client):
    admin, _ = login(client, DEMO_ADMIN)
    _, customer = login(client, DEMO_CUSTOMER)
    before = snapshot(customer["id"])
    response = client.put(f"{USERS}/{customer['id']}/suspend", json={"suspend": True, "reason": "Fraud check"}, headers=admin)
    assert response.status_code == 200
    assert snapshot(customer["id"])["status"] == "suspended"
    assert client.post("/api/auth/login", json=DEMO_CUSTOMER).status_code == 403
    assert client.get(f"{USERS}/{customer['id']}/activity", headers=admin).json()["strike_count"] == 0
    client.put(f"{USERS}/{customer['id']}/suspend", json={"suspend": False}, headers=admin)
    after = snapshot(customer["id"])
    # The account is active again and the rest of the record is untouched
    assert after == before and after["status"] == "active"


def test_a_repeated_strike_request_records_one_strike(client):
    admin, _ = login(client, DEMO_ADMIN)
    _, customer = login(client, DEMO_CUSTOMER)
    first = strike(client, admin, customer["id"], request_id="req-123")
    again = strike(client, admin, customer["id"], request_id="req-123")
    assert first.status_code == 200 and again.status_code == 200
    assert again.json()["total_strikes"] == 1
    assert asyncio.run(server.db.user_strikes.count_documents({"user_id": customer["id"]})) == 1


def test_admin_accounts_cannot_be_struck_or_suspended(client):
    admin, _ = login(client, DEMO_ADMIN)
    other_admin = next(r for r in all_users(client, admin, role="admin") if r["id"].startswith("admin-"))
    assert strike(client, admin, other_admin["id"]).status_code == 400
    response = client.put(f"{USERS}/{other_admin['id']}/suspend", json={"suspend": True}, headers=admin)
    assert response.status_code == 400
    assert snapshot(other_admin["id"])["status"] == "active"
    assert asyncio.run(server.db.user_strikes.count_documents({"user_id": other_admin["id"]})) == 0


def test_user_management_is_admin_only(client):
    customer, user = login(client, DEMO_CUSTOMER)
    worker, _ = login(client, DEMO_WORKER)
    for headers in (customer, worker):
        assert client.get(USERS, headers=headers).status_code == 403
        assert client.get(f"{USERS}/{user['id']}/activity", headers=headers).status_code == 403
        assert strike(client, headers, user["id"]).status_code == 403
        assert client.put(f"{USERS}/{user['id']}/suspend", json={"suspend": True}, headers=headers).status_code == 403
