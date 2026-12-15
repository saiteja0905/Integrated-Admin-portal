"""AI Help Center tests. Gemini is always mocked here: no real API calls or quota."""
import asyncio
import logging
from datetime import datetime, timezone

import pytest

import gemini_client
import help_center_routes
import server
from tests.helpers import DEMO_ADMIN, DEMO_CUSTOMER, DEMO_WORKER, create_open_job, login, register

AI_REPLY = {
    "reply": "1. Open Find Jobs\n2. Clear all filters",
    "options": ["It worked", "Still empty", "Something else"],
    "ask_if_resolved": True,
    "suggest_ticket": False,
    "issue_summary": "The user cannot see jobs in Find Jobs.",
    "steps_given": ["Open Find Jobs", "Clear all filters"],
}


@pytest.fixture()
def fake_ai(monkeypatch):
    """Replace Gemini with a recorder. Set .fail = True to simulate an outage."""

    class FakeAI:
        fail = False
        calls = []

        async def __call__(self, system_prompt, contents, schema, temperature=0.3):
            self.calls.append({"system_prompt": system_prompt, "contents": contents})
            if self.fail:
                raise gemini_client.GeminiUnavailable("simulated outage")
            return dict(AI_REPLY)

    fake = FakeAI()
    fake.calls = []
    monkeypatch.setattr(gemini_client, "generate_json", fake)
    return fake


def chat(client, headers, message="My jobs list is empty", **extra):
    return client.post("/api/help/chat", json={"message": message, **extra}, headers=headers)


def new_user_headers(client, phone, role="customer"):
    body = register(client, phone=phone, role=role).json()
    return {"Authorization": f"Bearer {body['access_token']}"}, body["user"]


# ---------------------------------------------------------------------------
# Issue lists and access
# ---------------------------------------------------------------------------


def test_role_specific_issue_lists(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)
    admin_headers, _ = login(client, DEMO_ADMIN)

    customer = client.get("/api/help/config", headers=customer_headers).json()
    worker = client.get("/api/help/config", headers=worker_headers).json()

    for cfg in (customer, worker):
        primary = {i["key"] for i in cfg["issues"]["primary"]}
        secondary = {i["key"] for i in cfg["issues"]["secondary"]}
        assert primary and secondary and not (primary & secondary)
        labels = [i["label"] for i in cfg["issues"]["primary"] + cfg["issues"]["secondary"]]
        assert len(labels) == len(set(labels))
        assert cfg["usage"] == {**cfg["usage"], "limit": 10, "used": 0, "remaining": 10}

    customer_labels = {i["label"] for i in customer["issues"]["primary"]}
    worker_labels = {i["label"] for i in worker["issues"]["primary"]}
    assert customer_labels != worker_labels
    assert "I can't post a job" in customer_labels
    assert "I can't submit or change my bid" in worker_labels

    assert client.get("/api/help/config", headers=admin_headers).status_code == 403
    assert client.get("/api/help/config").status_code == 401


def test_gemini_key_is_never_returned(client, fake_ai):
    headers, _ = login(client, DEMO_CUSTOMER)
    key = server.os.environ["GEMINI_API_KEY"]
    responses = [
        client.get("/api/help/config", headers=headers),
        chat(client, headers),
        client.get("/api/help/usage", headers=headers),
    ]
    for response in responses:
        assert key not in response.text


# ---------------------------------------------------------------------------
# AI chat
# ---------------------------------------------------------------------------


def test_issue_click_starts_ai_conversation_with_context(client, fake_ai):
    headers, _ = login(client, DEMO_WORKER)
    response = chat(client, headers, message="I can't submit or change my bid", issue_key="place_bid")
    assert response.status_code == 200, response.text
    body = response.json()

    conv = body["conversation"]
    assert conv["issue_key"] == "place_bid"
    assert [m["role"] for m in conv["messages"]] == ["user", "assistant"]
    assert body["reply"]["options"] == AI_REPLY["options"]
    assert body["reply"]["ask_if_resolved"] is True
    assert body["usage"]["used"] == 1 and body["usage"]["remaining"] == 9

    prompt = fake_ai.calls[0]["system_prompt"]
    assert "I can't submit or change my bid" in prompt
    assert "WORKER WORKFLOWS" in prompt and "CUSTOMER WORKFLOWS" not in prompt
    assert "identity_verification_status" in prompt
    assert "9876543211" not in prompt  # no phone numbers sent to Gemini

    follow_up = chat(client, headers, message="Submitted but not visible", conversation_id=conv["id"])
    assert follow_up.status_code == 200
    second_call = fake_ai.calls[1]
    assert len(second_call["contents"]) == 3  # previous user + model turns, then the new message
    assert "Open Find Jobs" in second_call["system_prompt"]  # steps already given are passed on

    stored = asyncio.run(server.db.help_conversations.find_one({"id": conv["id"]}))
    assert len(stored["messages"]) == 4
    assert stored["issue_summary"] == AI_REPLY["issue_summary"]


def test_chat_validation(client, fake_ai):
    headers, _ = login(client, DEMO_CUSTOMER)
    assert chat(client, headers, message="   ").status_code == 422
    assert chat(client, headers, message="x" * 1001).status_code == 422
    assert chat(client, headers, issue_key="place_bid").status_code == 400  # a worker-only issue
    assert chat(client, headers, conversation_id="does-not-exist").status_code == 404
    assert fake_ai.calls == []


def test_failed_ai_requests_are_not_counted(client, fake_ai):
    headers, _ = login(client, DEMO_CUSTOMER)
    fake_ai.fail = True
    response = chat(client, headers)
    assert response.status_code == 503
    assert "simulated" not in response.text  # provider errors are not exposed
    assert client.get("/api/help/usage", headers=headers).json()["used"] == 0
    assert asyncio.run(server.db.help_conversations.count_documents({})) == 0

    fake_ai.fail = False
    assert chat(client, headers).status_code == 200
    assert client.get("/api/help/usage", headers=headers).json()["used"] == 1


def test_conversations_are_private(client, fake_ai):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    other_headers, _ = new_user_headers(client, "9000000101")
    conv_id = chat(client, customer_headers).json()["conversation"]["id"]

    assert client.get(f"/api/help/conversations/{conv_id}", headers=other_headers).status_code == 404
    assert chat(client, other_headers, conversation_id=conv_id).status_code == 404
    assert client.post(f"/api/help/conversations/{conv_id}/resolve", headers=other_headers).status_code == 404


def test_resolve_conversation(client, fake_ai):
    headers, _ = login(client, DEMO_CUSTOMER)
    conv_id = chat(client, headers).json()["conversation"]["id"]
    assert client.get("/api/help/conversations/current", headers=headers).json()["conversation"]["id"] == conv_id

    resolved = client.post(f"/api/help/conversations/{conv_id}/resolve", headers=headers)
    assert resolved.json()["status"] == "resolved"
    assert asyncio.run(server.db.help_conversations.find_one({"id": conv_id}))["status"] == "resolved"
    assert chat(client, headers, conversation_id=conv_id).status_code == 409
    assert client.get("/api/help/conversations/current", headers=headers).json()["conversation"] is None


# ---------------------------------------------------------------------------
# Daily limit
# ---------------------------------------------------------------------------


def test_daily_limit_is_enforced_per_user_and_resets(client, fake_ai, monkeypatch):
    headers, user = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)

    for i in range(10):
        response = chat(client, headers, message=f"question {i}")
        assert response.status_code == 200, response.text
    assert response.json()["usage"]["remaining"] == 0

    blocked = chat(client, headers, message="question 11")
    assert blocked.status_code == 429
    assert "10 AI Support messages" in blocked.json()["detail"]
    assert len(fake_ai.calls) == 10  # the 11th never reached Gemini

    # Persisted on the server: a fresh login does not reset it
    headers_again, _ = login(client, DEMO_CUSTOMER)
    assert chat(client, headers_again, message="after re-login").status_code == 429
    usage_doc = asyncio.run(server.db.ai_usage.find_one({"user_id": user["id"]}))
    assert usage_doc["count"] == 10

    # Other users have their own counter
    assert chat(client, worker_headers, message="worker question").status_code == 200

    # Tickets still work after the limit
    ticket = client.post(
        "/api/support/tickets",
        json={"title": "Need help", "description": "AI limit reached, still need help"},
        headers=headers,
    )
    assert ticket.status_code == 200
    reply = client.post(
        f"/api/support/tickets/{ticket.json()['id']}/messages", json={"body": "Any update?"}, headers=headers
    )
    assert reply.status_code == 200

    # The next Asia/Kolkata day starts a fresh counter
    monkeypatch.setattr(help_center_routes, "usage_day", lambda now=None: "2999-01-01")
    assert chat(client, headers, message="next day").status_code == 200


def test_usage_day_follows_asia_kolkata():
    before_midnight_ist = datetime(2026, 11, 16, 18, 29, tzinfo=timezone.utc)  # 23:59 IST
    after_midnight_ist = datetime(2026, 11, 16, 18, 31, tzinfo=timezone.utc)  # 00:01 IST
    assert help_center_routes.usage_day(before_midnight_ist) == "2026-11-16"
    assert help_center_routes.usage_day(after_midnight_ist) == "2026-11-17"


# ---------------------------------------------------------------------------
# Tickets
# ---------------------------------------------------------------------------


def test_ticket_from_conversation_keeps_history_and_ignores_spoofed_owner(client, fake_ai):
    headers, customer = login(client, DEMO_CUSTOMER)
    other_headers, other = new_user_headers(client, "9000000102")
    job = create_open_job(client, headers, title="Leaking tap")

    conv_id = chat(client, headers, message="I can't post a job", issue_key="post_job").json()["conversation"]["id"]
    response = client.post(
        "/api/support/tickets",
        json={
            "title": "Cannot post my job",
            "description": "Post Job fails every time I try",
            "category": "post_job",
            "conversation_id": conv_id,
            "job_id": job["id"],
            "user_id": other["id"],
            "user_role": "admin",
            "status": "resolved",
        },
        headers=headers,
    )
    assert response.status_code == 200, response.text
    ticket = response.json()
    assert ticket["user_id"] == customer["id"] and ticket["user_role"] == "customer"
    assert ticket["status"] == "open" and ticket["priority"] == "medium"
    assert ticket["ticket_number"].startswith("SUP-")
    assert ticket["ai_summary"] == AI_REPLY["issue_summary"]
    assert ticket["troubleshooting_steps"] == AI_REPLY["steps_given"]
    assert len(ticket["ai_conversation"]) == 2
    assert ticket["job_title"] == "Leaking tap"
    assert ticket["category_label"] == "I can't post a job"

    conv = asyncio.run(server.db.help_conversations.find_one({"id": conv_id}))
    assert conv["status"] == "escalated" and conv["ticket_id"] == ticket["id"]

    duplicate = client.post(
        "/api/support/tickets",
        json={"title": "Again", "description": "Duplicate ticket attempt", "conversation_id": conv_id},
        headers=headers,
    )
    assert duplicate.status_code == 409

    # Someone else's job cannot be linked, nor someone else's conversation
    other_job = create_open_job(client, other_headers, title="Other job")
    bad_job = client.post(
        "/api/support/tickets",
        json={"title": "Bad link", "description": "Linking another job", "job_id": other_job["id"]},
        headers=headers,
    )
    assert bad_job.status_code == 400
    stolen_conv = client.post(
        "/api/support/tickets",
        json={"title": "Steal", "description": "Using another conversation", "conversation_id": conv_id},
        headers=other_headers,
    )
    assert stolen_conv.status_code == 404


def test_ticket_validation(client):
    headers, _ = login(client, DEMO_WORKER)
    base = {"title": "Bid problem", "description": "I cannot place my bid at all"}
    assert client.post("/api/support/tickets", json={**base, "title": "x"}, headers=headers).status_code == 422
    assert client.post("/api/support/tickets", json={**base, "description": "short"}, headers=headers).status_code == 422
    assert client.post("/api/support/tickets", json={**base, "category": "post_job"}, headers=headers).status_code == 400
    assert client.post("/api/support/tickets", json={**base, "category": "place_bid"}, headers=headers).status_code == 200
    assert client.post("/api/support/tickets", json=base).status_code == 401


def test_ticket_access_is_limited_to_owner_and_admins(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)
    admin_headers, _ = login(client, DEMO_ADMIN)
    other_customer_headers, _ = new_user_headers(client, "9000000103")
    other_worker_headers, _ = new_user_headers(client, "9000000104", role="worker")

    def create(headers, title):
        return client.post(
            "/api/support/tickets", json={"title": title, "description": "Details of the problem"}, headers=headers
        ).json()

    customer_ticket = create(customer_headers, "Customer ticket")
    worker_ticket = create(worker_headers, "Worker ticket")

    for headers, ticket in [
        (other_customer_headers, customer_ticket),
        (worker_headers, customer_ticket),
        (customer_headers, worker_ticket),
        (other_worker_headers, worker_ticket),
    ]:
        assert client.get(f"/api/support/tickets/{ticket['id']}", headers=headers).status_code == 404
        assert client.post(
            f"/api/support/tickets/{ticket['id']}/messages", json={"body": "hi"}, headers=headers
        ).status_code == 404

    assert [t["id"] for t in client.get("/api/support/tickets", headers=customer_headers).json()] == [customer_ticket["id"]]
    assert [t["id"] for t in client.get("/api/support/tickets", headers=worker_headers).json()] == [worker_ticket["id"]]
    assert client.get(f"/api/support/tickets/{customer_ticket['id']}", headers=admin_headers).status_code == 200

    for headers in (customer_headers, worker_headers):
        assert client.get("/api/admin/support/tickets", headers=headers).status_code == 403
        assert client.patch(
            f"/api/admin/support/tickets/{customer_ticket['id']}", json={"status": "closed"}, headers=headers
        ).status_code == 403


def test_admin_ticket_workflow_and_notifications(client):
    customer_headers, customer = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)
    admin_headers, admin = login(client, DEMO_ADMIN)

    ticket = client.post(
        "/api/support/tickets",
        json={"title": "Payment question", "description": "COD payment did not record"},
        headers=customer_headers,
    ).json()
    client.post(
        "/api/support/tickets",
        json={"title": "Verification help", "description": "Documents rejected, what next?", "category": "verification"},
        headers=worker_headers,
    )

    admin_notes = asyncio.run(server.db.notifications.find({"user_id": admin["id"], "type": "support_ticket"}).to_list(None))
    assert len(admin_notes) == 2

    listed = client.get("/api/admin/support/tickets", headers=admin_headers).json()
    assert len(listed["tickets"]) == 2 and listed["status_counts"]["open"] == 2
    assert [t["title"] for t in client.get("/api/admin/support/tickets", params={"role": "worker"}, headers=admin_headers).json()["tickets"]] == ["Verification help"]
    assert len(client.get("/api/admin/support/tickets", params={"search": ticket["ticket_number"].lower()}, headers=admin_headers).json()["tickets"]) == 1
    assert len(client.get("/api/admin/support/tickets", params={"search": customer["name"]}, headers=admin_headers).json()["tickets"]) == 1
    assert len(client.get("/api/admin/support/tickets", params={"search": customer["id"]}, headers=admin_headers).json()["tickets"]) == 1

    # Admin reply -> waiting for the user, user notified
    reply = client.post(
        f"/api/support/tickets/{ticket['id']}/messages",
        json={"body": "Please share the job name.", "client_message_id": "admin-1"},
        headers=admin_headers,
    ).json()
    assert reply["status"] == "waiting_for_user"
    repeat = client.post(
        f"/api/support/tickets/{ticket['id']}/messages",
        json={"body": "Please share the job name.", "client_message_id": "admin-1"},
        headers=admin_headers,
    ).json()
    assert len(repeat["messages"]) == 1  # duplicate submission ignored
    user_notes = asyncio.run(server.db.notifications.find({"user_id": customer["id"], "type": "support_ticket"}).to_list(None))
    assert len(user_notes) == 1

    # User reply -> back in progress
    after_user = client.post(
        f"/api/support/tickets/{ticket['id']}/messages", json={"body": "It is the tap repair job."}, headers=customer_headers
    ).json()
    assert after_user["status"] == "in_progress"
    assert [m["sender_role"] for m in after_user["messages"]] == ["admin", "customer"]

    # Priority, resolution, resolve
    updated = client.patch(
        f"/api/admin/support/tickets/{ticket['id']}",
        json={"priority": "high", "status": "resolved", "resolution": "Payment recorded manually."},
        headers=admin_headers,
    ).json()
    assert updated["priority"] == "high" and updated["status"] == "resolved"
    assert updated["resolution"] == "Payment recorded manually." and updated["resolved_at"]
    assert {h["action"] for h in updated["history"]} >= {"created", "status_changed", "priority_changed", "resolution_updated"}
    assert client.get("/api/admin/support/tickets", params={"priority": "high"}, headers=admin_headers).json()["tickets"][0]["id"] == ticket["id"]
    assert client.patch(f"/api/admin/support/tickets/{ticket['id']}", json={"status": "bogus"}, headers=admin_headers).status_code == 422

    # Closed tickets: the user must reopen before replying
    blocked = client.post(f"/api/support/tickets/{ticket['id']}/messages", json={"body": "One more thing"}, headers=customer_headers)
    assert blocked.status_code == 409
    reopened = client.post(f"/api/support/tickets/{ticket['id']}/reopen", headers=customer_headers).json()
    assert reopened["status"] == "open"
    assert client.post(f"/api/support/tickets/{ticket['id']}/reopen", headers=customer_headers).status_code == 409
    assert client.post(f"/api/support/tickets/{ticket['id']}/messages", json={"body": "One more thing"}, headers=customer_headers).status_code == 200

    # Persisted in the database
    stored = asyncio.run(server.db.support_tickets.find_one({"id": ticket["id"]}))
    assert stored["priority"] == "high" and len(stored["messages"]) == 3


# ---------------------------------------------------------------------------
# Gemini client (HTTP layer mocked)
# ---------------------------------------------------------------------------


class FakeResponse:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self.ok = 200 <= status_code < 300
        self._payload = payload or {}

    def json(self):
        return self._payload


def gemini_payload(text):
    return {"candidates": [{"content": {"parts": [{"text": text}]}}]}


def test_gemini_client_falls_back_and_never_logs_the_key(monkeypatch, caplog):
    monkeypatch.setenv("GEMINI_API_KEY", "secret-key-123")
    calls = []

    def fake_post(model, payload):
        calls.append(model)
        if len(calls) == 1:
            return FakeResponse(503)
        return FakeResponse(200, gemini_payload('{"reply": "ok"}'))

    monkeypatch.setattr(gemini_client, "_post", fake_post)
    with caplog.at_level(logging.DEBUG):
        result = asyncio.run(gemini_client.generate_json("sys", [], {}))
    assert result == {"reply": "ok"}
    assert len(calls) == 2 and calls[0] != calls[1]
    assert "secret-key-123" not in caplog.text

    monkeypatch.setattr(gemini_client, "_post", lambda model, payload: FakeResponse(400))
    with caplog.at_level(logging.DEBUG), pytest.raises(gemini_client.GeminiUnavailable):
        asyncio.run(gemini_client.generate_json("sys", [], {}))
    assert "secret-key-123" not in caplog.text

    monkeypatch.setattr(gemini_client, "_post", lambda model, payload: FakeResponse(200, gemini_payload("not json")))
    with pytest.raises(gemini_client.GeminiUnavailable):
        asyncio.run(gemini_client.generate_json("sys", [], {}))

    monkeypatch.setenv("GEMINI_API_KEY", "")
    with pytest.raises(gemini_client.GeminiUnavailable):
        asyncio.run(gemini_client.generate_json("sys", [], {}))
