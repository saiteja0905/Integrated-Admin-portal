"""Announcements: admin management, audiences, scheduling, notifications and read status."""
import asyncio
import io
import time
from datetime import datetime, timedelta, timezone

import pytest

import announcement_routes
import server
from tests.helpers import DEMO_ADMIN, DEMO_CUSTOMER, DEMO_WORKER, login, register

ADMIN = "/api/admin/announcements"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


@pytest.fixture()
def people(client):
    admin, _ = login(client, DEMO_ADMIN)
    customer, customer_user = login(client, DEMO_CUSTOMER)
    worker, worker_user = login(client, DEMO_WORKER)
    return {
        "admin": admin, "customer": customer, "worker": worker,
        "customer_id": customer_user["id"], "worker_id": worker_user["id"],
    }


def soon(**delta):
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


def create(client, headers, expect=200, **fields):
    body = {"title": "Holiday hours", "description": "Support is closed on Monday.", "action": "publish", **fields}
    time.sleep(0.02)  # so no two share a publication time and "newest first" is well defined
    response = client.post(ADMIN, json=body, headers=headers)
    assert response.status_code == expect, response.text
    return response.json()["announcement"] if expect == 200 else response.json()


def upload(client, headers, content=PNG, name="a.png"):
    return client.post(f"{ADMIN}/images", files={"file": (name, io.BytesIO(content), "image/png")}, headers=headers)


def mine(client, headers):
    response = client.get("/api/announcements", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["announcements"]


def bell(client, headers, announcement_id):
    rows = client.get("/api/notifications?limit=100", headers=headers).json()
    return [n for n in rows if n["type"] == "announcement" and n["data"]["announcement_id"] == announcement_id]


def set_times(announcement_id, **values):
    asyncio.run(server.db.announcements.update_one({"id": announcement_id}, {"$set": values}))


def run_scheduler():
    return asyncio.run(announcement_routes.process_due_announcements())


def test_each_audience_sees_and_is_notified_of_only_its_own(client, people):
    everyone = create(client, people["admin"], title="For all")["id"]
    customers = create(client, people["admin"], title="For customers", target_audience="customers")["id"]
    workers = create(client, people["admin"], title="For workers", target_audience="workers")["id"]

    # Newest first
    assert [a["id"] for a in mine(client, people["customer"])] == [customers, everyone]
    assert [a["id"] for a in mine(client, people["worker"])] == [workers, everyone]

    assert len(bell(client, people["customer"], everyone)) == 1 and len(bell(client, people["worker"], everyone)) == 1
    assert bell(client, people["customer"], workers) == [] and bell(client, people["worker"], customers) == []

    # Direct access by id is refused too
    for headers, other in ((people["customer"], workers), (people["worker"], customers)):
        assert client.get(f"/api/announcements/{other}", headers=headers).status_code == 404
        assert client.put(f"/api/announcements/{other}/read", headers=headers).status_code == 404
    assert bell(client, people["customer"], workers) == []

    # Admins are not recipients
    admins = [u["id"] for u in client.get("/api/admin/users?role=admin&limit=100", headers=people["admin"]).json()]
    count = asyncio.run(server.db.notifications.count_documents({"type": "announcement", "user_id": {"$in": admins}}))
    assert count == 0


def test_only_admins_can_manage(client, people):
    draft = create(client, people["admin"], action="draft")["id"]
    for headers in (people["customer"], people["worker"], {}):
        expected = 403 if headers else 401
        calls = [
            client.get(ADMIN, headers=headers), client.get(f"{ADMIN}/{draft}", headers=headers),
            client.post(ADMIN, json={"title": "x"}, headers=headers),
            client.put(f"{ADMIN}/{draft}", json={"title": "x"}, headers=headers),
            client.post(f"{ADMIN}/{draft}/publish", headers=headers),
            client.post(f"{ADMIN}/{draft}/archive", headers=headers),
            client.post(f"{ADMIN}/{draft}/cancel-schedule", headers=headers),
            client.post(f"{ADMIN}/{draft}/correct", json={"title": "x", "note": "y"}, headers=headers),
            client.delete(f"{ADMIN}/{draft}", headers=headers), upload(client, headers),
        ]
        assert [c.status_code for c in calls] == [expected] * len(calls)
    assert client.get("/api/announcements", headers=people["admin"]).status_code == 403
    # A draft is invisible to users
    assert client.get(f"/api/announcements/{draft}", headers=people["customer"]).status_code == 404


def test_opening_syncs_the_bell_and_the_statistics(client, people):
    a = create(client, people["admin"])
    total = a["stats"]["total_recipients"]
    assert total == 2 and a["stats"]["read_count"] == 0

    # Reading only the bell entry does not count as having read the announcement
    note = bell(client, people["worker"], a["id"])[0]
    assert note["is_read"] is False
    client.put(f"/api/notifications/{note['id']}/read", headers=people["worker"])
    assert mine(client, people["worker"])[0]["is_read"] is False

    for _ in range(2):  # opening it again changes nothing
        assert client.put(f"/api/announcements/{a['id']}/read", headers=people["customer"]).status_code == 200
    assert mine(client, people["customer"])[0]["is_read"] is True
    notes = bell(client, people["customer"], a["id"])
    assert len(notes) == 1 and notes[0]["is_read"] is True

    stats = client.get(f"{ADMIN}/{a['id']}", headers=people["admin"]).json()["stats"]
    assert stats == {"total_recipients": 2, "read_count": 1, "unread_count": 1, "read_percentage": 50.0}


def test_someone_who_joins_later_can_read_it_and_is_counted_once(client, people):
    a = create(client, people["admin"])
    token = register(client, phone="9000000301").json()["access_token"]
    late = {"Authorization": f"Bearer {token}"}
    assert mine(client, late)[0]["is_read"] is False
    for _ in range(2):
        assert client.put(f"/api/announcements/{a['id']}/read", headers=late).status_code == 200
    assert mine(client, late)[0]["is_read"] is True
    stats = client.get(f"{ADMIN}/{a['id']}", headers=people["admin"]).json()["stats"]
    assert stats["total_recipients"] == 3 and stats["read_count"] == 1


def test_suspended_accounts_are_not_recipients(client, people):
    client.put(f"/api/admin/users/{people['worker_id']}/suspend", json={"suspend": True}, headers=people["admin"])
    assert create(client, people["admin"])["stats"]["total_recipients"] == 1


def test_scheduled_publishing_happens_once(client, people):
    a = create(client, people["admin"], action="schedule", scheduled_at=soon(hours=2), expires_at=soon(hours=5))
    assert a["status"] == "scheduled" and a["stats"] is None
    assert run_scheduler() == 0
    assert mine(client, people["customer"]) == [] and bell(client, people["customer"], a["id"]) == []

    set_times(a["id"], scheduled_at=datetime.now(timezone.utc) - timedelta(seconds=5))
    assert run_scheduler() == 1
    assert run_scheduler() == 0
    published = client.get(f"{ADMIN}/{a['id']}", headers=people["admin"]).json()
    assert published["status"] == "published" and published["stats"]["total_recipients"] == 2
    assert len(bell(client, people["customer"], a["id"])) == 1

    # An interrupted delivery is finished later without notifying anyone twice or losing read states
    client.put(f"/api/announcements/{a['id']}/read", headers=people["customer"])
    asyncio.run(server.db.notifications.delete_one({"user_id": people["worker_id"], "type": "announcement"}))
    set_times(a["id"], notified_at=None)
    run_scheduler()
    notes = bell(client, people["customer"], a["id"])
    assert len(notes) == 1 and notes[0]["is_read"] is True
    assert len(bell(client, people["worker"], a["id"])) == 1


def test_simultaneous_publishing_notifies_each_person_once(client, people):
    a = create(client, people["admin"], action="draft")

    async def race():
        attempts = [announcement_routes.publish_now(a["id"], {"status": "draft"}) for _ in range(5)]
        published = [p for p in await asyncio.gather(*attempts) if p]
        await asyncio.gather(*(announcement_routes.deliver(published[0]) for _ in range(5)))
        return len(published)

    assert asyncio.run(race()) == 1
    assert len(bell(client, people["customer"], a["id"])) == 1 and len(bell(client, people["worker"], a["id"])) == 1


def test_sending_the_same_form_twice_creates_one_announcement(client, people):
    first = create(client, people["admin"], request_id="form-12345")
    again = create(client, people["admin"], request_id="form-12345")
    assert again["id"] == first["id"] and len(mine(client, people["customer"])) == 1
    assert len(bell(client, people["customer"], first["id"])) == 1


def test_scheduled_for_a_period_that_passed_is_never_sent(client, people):
    a = create(client, people["admin"], action="schedule", scheduled_at=soon(hours=1), expires_at=soon(hours=2))
    past = datetime.now(timezone.utc)
    set_times(a["id"], scheduled_at=past - timedelta(hours=2), expires_at=past - timedelta(hours=1))
    assert run_scheduler() == 0
    assert client.get(f"{ADMIN}/{a['id']}", headers=people["admin"]).json()["status"] == "expired"
    assert bell(client, people["customer"], a["id"]) == []


def test_edit_and_cancel_a_schedule(client, people):
    a = create(client, people["admin"], action="schedule", scheduled_at=soon(hours=2))
    body = {"title": "New title", "description": "Changed", "action": "schedule", "scheduled_at": soon(hours=3)}
    assert client.put(f"{ADMIN}/{a['id']}", json=body, headers=people["admin"]).json()["announcement"]["title"] == "New title"
    cancelled = client.post(f"{ADMIN}/{a['id']}/cancel-schedule", headers=people["admin"]).json()["announcement"]
    assert cancelled["status"] == "draft" and cancelled["scheduled_at"] is None
    assert client.post(f"{ADMIN}/{a['id']}/cancel-schedule", headers=people["admin"]).status_code == 409
    assert run_scheduler() == 0


def test_expired_and_archived_leave_the_active_lists_but_keep_their_record(client, people):
    a = create(client, people["admin"], expires_at=soon(hours=1))
    b = create(client, people["admin"])
    assert len(mine(client, people["customer"])) == 2
    set_times(a["id"], expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
    archived = client.post(f"{ADMIN}/{b['id']}/archive", headers=people["admin"]).json()["announcement"]
    assert archived["status"] == "archived" and archived["archived_at"]
    assert mine(client, people["customer"]) == []
    for item in (a, b):
        response = client.get(f"/api/announcements/{item['id']}", headers=people["customer"])
        assert response.status_code == 404 and "no longer available" in response.json()["detail"]

    listing = client.get(ADMIN, params={"status": "expired"}, headers=people["admin"]).json()
    assert [x["id"] for x in listing["announcements"]] == [a["id"]]
    assert listing["announcements"][0]["stats"]["total_recipients"] == 2
    assert listing["summary"] == {"total": 2, "published": 0, "scheduled": 0, "draft": 0}


def test_drafts_publish_once_and_only_drafts_are_deleted(client, people):
    a = create(client, people["admin"], action="draft", description="")
    assert client.post(f"{ADMIN}/{a['id']}/publish", headers=people["admin"]).status_code == 400
    client.put(f"{ADMIN}/{a['id']}", json={"title": "T", "description": "D"}, headers=people["admin"])
    assert client.post(f"{ADMIN}/{a['id']}/publish", headers=people["admin"]).status_code == 200
    assert client.post(f"{ADMIN}/{a['id']}/publish", headers=people["admin"]).status_code == 409
    assert len(bell(client, people["worker"], a["id"])) == 1
    assert client.put(f"{ADMIN}/{a['id']}", json={"title": "x"}, headers=people["admin"]).status_code == 409
    assert client.delete(f"{ADMIN}/{a['id']}", headers=people["admin"]).status_code == 409

    draft = create(client, people["admin"], action="draft")
    assert client.delete(f"{ADMIN}/{draft['id']}", headers=people["admin"]).status_code == 200
    assert client.get(f"{ADMIN}/{draft['id']}", headers=people["admin"]).status_code == 404


def test_a_correction_keeps_the_earlier_version_and_does_not_notify_again(client, people):
    a = create(client, people["admin"], title="Holiday on Monday")
    client.put(f"/api/announcements/{a['id']}/read", headers=people["customer"])
    body = {"title": "Holiday on Tuesday", "description": "Support is closed on Tuesday."}
    assert client.post(f"{ADMIN}/{a['id']}/correct", json=body, headers=people["admin"]).status_code == 422
    fixed = client.post(f"{ADMIN}/{a['id']}/correct", json={**body, "note": "Wrong day"}, headers=people["admin"]).json()
    revision = fixed["announcement"]["revisions"][0]
    assert revision["title"] == "Holiday on Monday" and revision["note"] == "Wrong day"
    seen = client.get(f"/api/announcements/{a['id']}", headers=people["customer"]).json()
    assert seen["title"] == "Holiday on Tuesday" and seen["corrected_at"] and "revisions" not in seen
    notes = bell(client, people["customer"], a["id"])
    assert len(notes) == 1 and notes[0]["is_read"] is True and notes[0]["title"] == "Holiday on Tuesday"


@pytest.mark.parametrize("fields", [
    {"title": ""}, {"title": "   "}, {"title": "x" * 151}, {"description": ""}, {"description": "x" * 5001},
    {"target_audience": "admins"}, {"priority": "high"},
    {"action": "schedule"}, {"action": "schedule", "scheduled_at": "2020-01-01T00:00:00Z"},
    {"expires_at": "2020-01-01T00:00:00Z"},
    {"action": "schedule", "scheduled_at": "2090-01-02T00:00:00Z", "expires_at": "2090-01-01T00:00:00Z"},
    {"images": ["https://example.com/a.png"]},
    {"images": ["/uploads/00000000-0000-0000-0000-000000000000.png"]},
])
def test_invalid_announcements_are_rejected(client, people, fields):
    response = client.post(
        ADMIN, json={"title": "T", "description": "D", "action": "publish", **fields}, headers=people["admin"]
    )
    assert response.status_code in (400, 422), response.text
    assert asyncio.run(server.db.announcements.count_documents({})) == 0


def test_images_up_to_two_and_unused_files_are_removed(client, people):
    assert upload(client, people["admin"], b"not an image").status_code == 400
    assert upload(client, people["admin"], name="a.gif").status_code == 400
    one, two, three = (upload(client, people["admin"]).json()["url"] for _ in range(3))
    on_disk = lambda url: (server.UPLOAD_DIR / url.rsplit("/", 1)[1]).exists()  # noqa: E731

    create(client, people["admin"], expect=422, images=[one, two, three])
    assert create(client, people["admin"], images=[])["images"] == []
    draft = create(client, people["admin"], action="draft", images=[one, two])
    assert draft["images"] == [one, two]

    # Files in use are kept; removing one from the draft deletes only that file
    name = one.rsplit("/", 1)[1]
    client.delete(f"{ADMIN}/images/{name}", headers=people["admin"])
    assert on_disk(one)
    body = {"title": "T", "description": "D", "images": [two], "action": "publish"}
    published = client.put(f"{ADMIN}/{draft['id']}", json=body, headers=people["admin"]).json()["announcement"]
    assert published["images"] == [two] and not on_disk(one) and on_disk(two)

    detail = client.get(f"/api/announcements/{published['id']}", headers=people["worker"]).json()
    assert detail["images"] == [two] and client.get(two).status_code == 200
    # A correction that swaps the image keeps the file the earlier version shows
    body = {"title": "T", "description": "D", "images": [three], "note": "Better photo"}
    assert client.post(f"{ADMIN}/{published['id']}/correct", json=body, headers=people["admin"]).status_code == 200
    client.delete(f"{ADMIN}/images/{two.rsplit('/', 1)[1]}", headers=people["admin"])
    assert on_disk(two) and on_disk(three)

    # Other people's uploads cannot be removed through this endpoint
    other = client.post("/api/upload", files={"file": ("p.png", io.BytesIO(PNG), "image/png")}, headers=people["customer"]).json()
    assert client.delete(f"{ADMIN}/images/{other['filename']}", headers=people["admin"]).status_code == 404
    assert on_disk(other["url"])


def test_search_and_filters(client, people):
    create(client, people["admin"], title="Diwali offer", target_audience="customers", priority="urgent")
    create(client, people["admin"], title="Safety gear", target_audience="workers", action="draft")
    get = lambda **p: [a["title"] for a in client.get(ADMIN, params=p, headers=people["admin"]).json()["announcements"]]  # noqa: E731
    assert get(search="diwali") == ["Diwali offer"] and get(search="([") == []
    assert get(status="draft") == ["Safety gear"] and get(audience="customers") == ["Diwali offer"]
    assert get(priority="urgent") == ["Diwali offer"] and len(get()) == 2


def test_other_notifications_are_untouched(client, people):
    asyncio.run(server.create_notification(people["customer_id"], "job_application", "New application", "Someone applied"))
    a = create(client, people["admin"])
    client.put(f"/api/announcements/{a['id']}/read", headers=people["customer"])
    unread = client.get("/api/notifications?unread_only=true", headers=people["customer"]).json()
    assert [n["type"] for n in unread] == ["job_application"]
