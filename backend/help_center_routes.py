"""AI Help Center: guided Gemini support chat, daily AI limit, and support tickets."""
import logging
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

import gemini_client
from help_center_content import ISSUES, build_system_prompt, issue_label
from server import User, UserRole, create_notification, db, get_current_user, require_role

logger = logging.getLogger(__name__)

help_router = APIRouter(prefix="/api", tags=["help_center"])

DAILY_AI_MESSAGE_LIMIT = 10
LIMIT_TIMEZONE = ZoneInfo("Asia/Kolkata")
HISTORY_MESSAGES_FOR_AI = 12

TICKET_STATUSES = ("open", "in_progress", "waiting_for_user", "resolved", "closed")
TICKET_PRIORITIES = ("low", "medium", "high", "urgent")
CLOSED_TICKET_STATUSES = ("resolved", "closed")

AI_UNAVAILABLE_MESSAGE = (
    "AI Support is temporarily unavailable. Please try again in a moment, "
    "or create a support ticket and our team will help you."
)
DAILY_LIMIT_MESSAGE = (
    f"You've used all {DAILY_AI_MESSAGE_LIMIT} AI Support messages for today. "
    "The limit resets at midnight (IST). You can still create a support ticket "
    "and our team will reply."
)

AI_REPLY_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "reply": {"type": "STRING"},
        "options": {"type": "ARRAY", "items": {"type": "STRING"}},
        "ask_if_resolved": {"type": "BOOLEAN"},
        "suggest_ticket": {"type": "BOOLEAN"},
        "issue_summary": {"type": "STRING"},
        "steps_given": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
    "required": ["reply", "options", "ask_if_resolved", "suggest_ticket", "issue_summary", "steps_given"],
}


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def require_help_user(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role not in (UserRole.CUSTOMER, UserRole.WORKER):
        raise HTTPException(status_code=403, detail="The Help Center is for customers and workers")
    return current_user


# =============================================================================
# DAILY AI MESSAGE LIMIT
# =============================================================================


_indexes_ready = False


async def ensure_help_indexes() -> None:
    """server.ensure_indexes only runs on an empty database, so create ours on first use."""
    global _indexes_ready
    if _indexes_ready:
        return
    specs = [
        ("ai_usage", [("user_id", 1), ("date", 1)], {"unique": True}),
        ("support_tickets", "ticket_number", {"unique": True}),
        ("support_tickets", "user_id", {}),
        ("help_conversations", "user_id", {}),
    ]
    for collection, key, options in specs:
        try:
            await db[collection].create_index(key, **options)
        except Exception as exc:  # an index problem must not take the Help Center down
            logger.warning("Could not create index on %s: %s", collection, type(exc).__name__)
    _indexes_ready = True


def usage_day(now: Optional[datetime] = None) -> str:
    """The Asia/Kolkata calendar day that a usage counter belongs to."""
    return (now or now_utc()).astimezone(LIMIT_TIMEZONE).date().isoformat()


def next_reset_at() -> str:
    tomorrow = datetime.now(LIMIT_TIMEZONE).date() + timedelta(days=1)
    return datetime(tomorrow.year, tomorrow.month, tomorrow.day, tzinfo=LIMIT_TIMEZONE).isoformat()


async def get_usage(user_id: str) -> Dict[str, Any]:
    doc = await db.ai_usage.find_one({"user_id": user_id, "date": usage_day()})
    used = min(int(doc["count"]) if doc else 0, DAILY_AI_MESSAGE_LIMIT)
    return {
        "limit": DAILY_AI_MESSAGE_LIMIT,
        "used": used,
        "remaining": DAILY_AI_MESSAGE_LIMIT - used,
        "resets_at": next_reset_at(),
    }


async def reserve_ai_message(user_id: str, day: str) -> bool:
    """Atomically take one of today's AI messages. False when the limit is reached."""
    await ensure_help_indexes()
    try:
        await db.ai_usage.update_one(
            {"user_id": user_id, "date": day},
            {"$setOnInsert": {"count": 0, "created_at": now_utc()}},
            upsert=True,
        )
    except DuplicateKeyError:
        pass  # another request created today's counter first
    reserved = await db.ai_usage.find_one_and_update(
        {"user_id": user_id, "date": day, "count": {"$lt": DAILY_AI_MESSAGE_LIMIT}},
        {"$inc": {"count": 1}, "$set": {"updated_at": now_utc()}},
        return_document=ReturnDocument.AFTER,
    )
    return reserved is not None


async def release_ai_message(user_id: str, day: str) -> None:
    """Give back a reserved message when the AI request failed."""
    await db.ai_usage.update_one(
        {"user_id": user_id, "date": day, "count": {"$gt": 0}}, {"$inc": {"count": -1}}
    )


# =============================================================================
# CONVERSATIONS
# =============================================================================


def public_conversation(conv: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": conv["id"],
        "issue_key": conv.get("issue_key"),
        "issue_label": conv.get("issue_label"),
        "status": conv.get("status", "active"),
        "ticket_id": conv.get("ticket_id"),
        "messages": conv.get("messages", []),
        "created_at": conv.get("created_at"),
        "updated_at": conv.get("updated_at"),
    }


async def get_own_conversation(conversation_id: str, user: User) -> Dict[str, Any]:
    conv = await db.help_conversations.find_one({"id": conversation_id, "user_id": user.id})
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    conv.pop("_id", None)
    return conv


def clean_text_list(values: Any, max_items: int, max_len: int) -> List[str]:
    if not isinstance(values, list):
        return []
    cleaned = []
    for value in values:
        if isinstance(value, str) and value.strip():
            text = value.strip()[:max_len]
            if text not in cleaned:
                cleaned.append(text)
    return cleaned[:max_items]


def normalize_ai_reply(raw: Dict[str, Any]) -> Dict[str, Any]:
    reply = raw.get("reply") if isinstance(raw, dict) else None
    if not isinstance(reply, str) or not reply.strip():
        raise gemini_client.GeminiUnavailable("reply field missing")
    return {
        "reply": reply.strip()[:4000],
        "options": clean_text_list(raw.get("options"), 4, 80),
        "ask_if_resolved": bool(raw.get("ask_if_resolved")),
        "suggest_ticket": bool(raw.get("suggest_ticket")),
        "issue_summary": str(raw.get("issue_summary") or "").strip()[:600],
        "steps_given": clean_text_list(raw.get("steps_given"), 8, 200),
    }


async def user_context(user: User) -> Dict[str, Any]:
    """Non-personal account facts that help the AI troubleshoot."""
    context: Dict[str, Any] = {"role": user.role, "account_status": user.status}
    if user.role == UserRole.WORKER:
        context["identity_verification_status"] = user.verification_status or "NOT_SUBMITTED"
    return context


class ChatRequest(BaseModel):
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    issue_key: Optional[str] = Field(default=None, max_length=60)
    message: str = Field(min_length=1, max_length=1000)

    @field_validator("message")
    @classmethod
    def message_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Message cannot be empty")
        return value


@help_router.get("/help/config")
async def get_help_config(current_user: User = Depends(require_help_user)):
    return {
        "issues": ISSUES[current_user.role],
        "usage": await get_usage(current_user.id),
        "ai_available": gemini_client.is_configured(),
    }


@help_router.get("/help/usage")
async def get_help_usage(current_user: User = Depends(require_help_user)):
    return await get_usage(current_user.id)


@help_router.get("/help/conversations/current")
async def get_current_conversation(current_user: User = Depends(require_help_user)):
    """The user's most recent active conversation from the last 24 hours, if any."""
    conv = await db.help_conversations.find_one(
        {
            "user_id": current_user.id,
            "status": "active",
            "updated_at": {"$gte": now_utc() - timedelta(hours=24)},
        },
        sort=[("updated_at", -1)],
    )
    return {"conversation": public_conversation(conv) if conv else None}


@help_router.get("/help/conversations/{conversation_id}")
async def get_conversation(conversation_id: str, current_user: User = Depends(require_help_user)):
    return public_conversation(await get_own_conversation(conversation_id, current_user))


@help_router.post("/help/chat")
async def help_chat(payload: ChatRequest, current_user: User = Depends(require_help_user)):
    if payload.conversation_id:
        conv = await get_own_conversation(payload.conversation_id, current_user)
        if conv.get("status") != "active":
            raise HTTPException(
                status_code=409, detail="This conversation has ended. Please start a new one."
            )
    else:
        issue_key = payload.issue_key
        if issue_key and not issue_label(current_user.role, issue_key):
            raise HTTPException(status_code=400, detail="Unknown issue")
        conv = {
            "id": str(uuid.uuid4()),
            "user_id": current_user.id,
            "role": current_user.role,
            "issue_key": issue_key,
            "issue_label": issue_label(current_user.role, issue_key) if issue_key else None,
            "status": "active",
            "messages": [],
            "issue_summary": "",
            "steps_given": [],
            "created_at": now_utc(),
        }

    day = usage_day()
    if not await reserve_ai_message(current_user.id, day):
        raise HTTPException(status_code=429, detail=DAILY_LIMIT_MESSAGE)

    history = conv["messages"][-HISTORY_MESSAGES_FOR_AI:]
    contents = [
        {"role": "user" if m["role"] == "user" else "model", "parts": [{"text": m["content"]}]}
        for m in history
    ]
    contents.append({"role": "user", "parts": [{"text": payload.message}]})
    system_prompt = build_system_prompt(
        role=current_user.role,
        issue_label=conv.get("issue_label"),
        context=await user_context(current_user),
        steps_already_given=conv.get("steps_given", []),
    )

    try:
        ai = normalize_ai_reply(await gemini_client.generate_json(system_prompt, contents, AI_REPLY_SCHEMA))
    except gemini_client.GeminiUnavailable:
        await release_ai_message(current_user.id, day)
        raise HTTPException(status_code=503, detail=AI_UNAVAILABLE_MESSAGE)

    timestamp = now_utc()
    user_message = {"id": str(uuid.uuid4()), "role": "user", "content": payload.message, "created_at": timestamp}
    assistant_message = {
        "id": str(uuid.uuid4()),
        "role": "assistant",
        "content": ai["reply"],
        "options": ai["options"],
        "ask_if_resolved": ai["ask_if_resolved"],
        "suggest_ticket": ai["suggest_ticket"],
        "created_at": timestamp,
    }
    steps = conv.get("steps_given", []) + [s for s in ai["steps_given"] if s not in conv.get("steps_given", [])]
    conv["messages"] = conv["messages"] + [user_message, assistant_message]
    conv["steps_given"] = steps[-30:]
    if ai["issue_summary"]:
        conv["issue_summary"] = ai["issue_summary"]
    conv["updated_at"] = timestamp
    await db.help_conversations.replace_one({"id": conv["id"]}, conv, upsert=True)

    return {
        "conversation": public_conversation(conv),
        "reply": assistant_message,
        "usage": await get_usage(current_user.id),
    }


@help_router.post("/help/conversations/{conversation_id}/resolve")
async def resolve_conversation(conversation_id: str, current_user: User = Depends(require_help_user)):
    conv = await get_own_conversation(conversation_id, current_user)
    if conv.get("status") == "active":
        await db.help_conversations.update_one(
            {"id": conversation_id},
            {"$set": {"status": "resolved", "resolved_at": now_utc(), "updated_at": now_utc()}},
        )
        conv["status"] = "resolved"
    return public_conversation(conv)


# =============================================================================
# SUPPORT TICKETS
# =============================================================================


def ticket_event(action: str, actor: User, **details: Any) -> Dict[str, Any]:
    return {
        "id": str(uuid.uuid4()),
        "action": action,
        "actor_role": actor.role,
        "actor_name": actor.name,
        "details": details,
        "created_at": now_utc(),
    }


async def new_ticket_number() -> str:
    await ensure_help_indexes()
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(10):
        number = "SUP-" + "".join(secrets.choice(alphabet) for _ in range(6))
        if not await db.support_tickets.find_one({"ticket_number": number}, {"_id": 1}):
            return number
    raise HTTPException(status_code=500, detail="Could not create a ticket number. Please try again.")


async def find_ticket_for(ticket_id: str, user: User) -> Dict[str, Any]:
    query: Dict[str, Any] = {"id": ticket_id}
    if user.role != UserRole.ADMIN:
        query["user_id"] = user.id
    ticket = await db.support_tickets.find_one(query)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")
    ticket.pop("_id", None)
    return ticket


async def related_job_title(job_id: str, user: User) -> str:
    job = await db.jobs.find_one({"id": job_id}, {"_id": 0, "id": 1, "title": 1, "customer_id": 1})
    if not job:
        raise HTTPException(status_code=400, detail="Related job not found")
    if user.role == UserRole.CUSTOMER:
        allowed = job["customer_id"] == user.id
    else:
        allowed = bool(
            await db.assignments.find_one({"job_id": job_id, "worker_id": user.id}, {"_id": 1})
            or await db.applications.find_one({"job_id": job_id, "worker_id": user.id}, {"_id": 1})
            or await db.bids.find_one({"job_id": job_id, "worker_id": user.id}, {"_id": 1})
        )
    if not allowed:
        raise HTTPException(status_code=400, detail="You can only link your own jobs to a ticket")
    return job.get("title") or "Job"


class TicketCreate(BaseModel):
    title: str = Field(min_length=3, max_length=120)
    description: str = Field(min_length=10, max_length=3000)
    category: str = Field(default="other", max_length=60)
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    job_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("title", "description")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip()


class TicketMessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)
    client_message_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("body")
    @classmethod
    def body_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Message cannot be empty")
        return value


class TicketAdminUpdate(BaseModel):
    status: Optional[Literal["open", "in_progress", "waiting_for_user", "resolved", "closed"]] = None
    priority: Optional[Literal["low", "medium", "high", "urgent"]] = None
    resolution: Optional[str] = Field(default=None, max_length=2000)


def ticket_summary(ticket: Dict[str, Any]) -> Dict[str, Any]:
    keys = (
        "id", "ticket_number", "title", "category", "category_label", "status", "priority",
        "user_id", "user_name", "user_role", "job_title", "created_at", "updated_at",
    )
    summary = {k: ticket.get(k) for k in keys}
    messages = ticket.get("messages", [])
    summary["message_count"] = len(messages)
    summary["last_message_role"] = messages[-1]["sender_role"] if messages else None
    return summary


@help_router.post("/support/tickets")
async def create_ticket(payload: TicketCreate, current_user: User = Depends(require_help_user)):
    category_label = issue_label(current_user.role, payload.category)
    if payload.category != "other" and not category_label:
        raise HTTPException(status_code=400, detail="Unknown ticket category")

    conv = None
    if payload.conversation_id:
        conv = await get_own_conversation(payload.conversation_id, current_user)
        if conv.get("ticket_id"):
            raise HTTPException(
                status_code=409, detail="A support ticket was already created for this conversation"
            )

    job_title = await related_job_title(payload.job_id, current_user) if payload.job_id else None
    timestamp = now_utc()
    ticket = {
        "id": str(uuid.uuid4()),
        "ticket_number": await new_ticket_number(),
        "user_id": current_user.id,
        "user_name": current_user.name,
        "user_role": current_user.role,
        "title": payload.title,
        "category": payload.category,
        "category_label": category_label or "Other",
        "description": payload.description,
        "conversation_id": conv["id"] if conv else None,
        "ai_summary": (conv or {}).get("issue_summary") or None,
        "troubleshooting_steps": (conv or {}).get("steps_given", []),
        "ai_conversation": [
            {"role": m["role"], "content": m["content"], "created_at": m["created_at"]}
            for m in (conv or {}).get("messages", [])
        ],
        "job_id": payload.job_id,
        "job_title": job_title,
        "priority": "medium",
        "status": "open",
        "resolution": None,
        "resolved_at": None,
        "messages": [],
        "history": [ticket_event("created", current_user)],
        "created_at": timestamp,
        "updated_at": timestamp,
    }
    await db.support_tickets.insert_one(ticket)
    ticket.pop("_id", None)

    if conv:
        await db.help_conversations.update_one(
            {"id": conv["id"]},
            {"$set": {"status": "escalated", "ticket_id": ticket["id"], "updated_at": timestamp}},
        )

    admins = await db.users.find({"role": UserRole.ADMIN}, {"_id": 0, "id": 1}).to_list(length=100)
    for admin in admins:
        await create_notification(
            admin["id"],
            "support_ticket",
            "New support ticket",
            f"{ticket['ticket_number']}: {ticket['title']} (from a {current_user.role})",
            {"ticket_id": ticket["id"]},
        )
    return ticket


@help_router.get("/support/tickets")
async def list_my_tickets(current_user: User = Depends(require_help_user)):
    tickets = (
        await db.support_tickets.find({"user_id": current_user.id})
        .sort("updated_at", -1)
        .to_list(length=200)
    )
    return [ticket_summary(t) for t in tickets]


@help_router.get("/support/tickets/{ticket_id}")
async def get_ticket(ticket_id: str, current_user: User = Depends(get_current_user)):
    return await find_ticket_for(ticket_id, current_user)


@help_router.post("/support/tickets/{ticket_id}/messages")
async def add_ticket_message(
    ticket_id: str, payload: TicketMessageCreate, current_user: User = Depends(get_current_user)
):
    ticket = await find_ticket_for(ticket_id, current_user)
    is_admin = current_user.role == UserRole.ADMIN
    if not is_admin and ticket["status"] in CLOSED_TICKET_STATUSES:
        raise HTTPException(status_code=409, detail="This ticket is closed. Reopen it to send a message.")

    if payload.client_message_id and any(
        m.get("client_message_id") == payload.client_message_id for m in ticket.get("messages", [])
    ):
        return ticket

    timestamp = now_utc()
    message = {
        "id": str(uuid.uuid4()),
        "client_message_id": payload.client_message_id,
        "sender_id": current_user.id,
        "sender_role": current_user.role,
        "sender_name": current_user.name,
        "body": payload.body,
        "created_at": timestamp,
    }
    updates: Dict[str, Any] = {"updated_at": timestamp}
    events = []
    if is_admin and ticket["status"] in ("open", "in_progress"):
        updates["status"] = "waiting_for_user"
    elif not is_admin and ticket["status"] == "waiting_for_user":
        updates["status"] = "in_progress"
    if "status" in updates:
        events.append(ticket_event("status_changed", current_user, **{"from": ticket["status"], "to": updates["status"]}))

    await db.support_tickets.update_one(
        {"id": ticket_id},
        {"$set": updates, "$push": {"messages": message, "history": {"$each": events}}},
    )

    if is_admin:
        await create_notification(
            ticket["user_id"],
            "support_ticket",
            "Support replied to your ticket",
            f"{ticket['ticket_number']}: {ticket['title']}",
            {"ticket_id": ticket_id},
        )
    return await find_ticket_for(ticket_id, current_user)


@help_router.post("/support/tickets/{ticket_id}/reopen")
async def reopen_ticket(ticket_id: str, current_user: User = Depends(require_help_user)):
    ticket = await find_ticket_for(ticket_id, current_user)
    if ticket["status"] not in CLOSED_TICKET_STATUSES:
        raise HTTPException(status_code=409, detail="Only resolved or closed tickets can be reopened")
    await db.support_tickets.update_one(
        {"id": ticket_id},
        {
            "$set": {"status": "open", "updated_at": now_utc()},
            "$push": {"history": ticket_event("reopened", current_user, **{"from": ticket["status"], "to": "open"})},
        },
    )
    return await find_ticket_for(ticket_id, current_user)


# =============================================================================
# ADMIN TICKET MANAGEMENT
# =============================================================================


@help_router.get("/admin/support/tickets")
async def admin_list_tickets(
    role: Optional[Literal["customer", "worker"]] = None,
    status: Optional[Literal["open", "in_progress", "waiting_for_user", "resolved", "closed"]] = None,
    priority: Optional[Literal["low", "medium", "high", "urgent"]] = None,
    search: Optional[str] = Query(default=None, max_length=100),
    limit: int = Query(200, ge=1, le=500),
    current_user: User = Depends(require_role(UserRole.ADMIN)),
):
    query: Dict[str, Any] = {}
    if role:
        query["user_role"] = role
    if status:
        query["status"] = status
    if priority:
        query["priority"] = priority
    if search and search.strip():
        term = search.strip()
        pattern = re.escape(term)
        query["$or"] = [
            {"ticket_number": {"$regex": pattern, "$options": "i"}},
            {"id": term},
            {"user_id": term},
            {"user_name": {"$regex": pattern, "$options": "i"}},
            {"title": {"$regex": pattern, "$options": "i"}},
        ]

    tickets = await db.support_tickets.find(query).sort("updated_at", -1).limit(limit).to_list(length=None)
    counts = {s: 0 for s in TICKET_STATUSES}
    for t in await db.support_tickets.find({}, {"_id": 0, "status": 1}).to_list(length=None):
        if t.get("status") in counts:
            counts[t["status"]] += 1
    return {"tickets": [ticket_summary(t) for t in tickets], "status_counts": counts}


@help_router.patch("/admin/support/tickets/{ticket_id}")
async def admin_update_ticket(
    ticket_id: str,
    payload: TicketAdminUpdate,
    current_user: User = Depends(require_role(UserRole.ADMIN)),
):
    ticket = await find_ticket_for(ticket_id, current_user)
    timestamp = now_utc()
    updates: Dict[str, Any] = {}
    events = []

    if payload.priority and payload.priority != ticket.get("priority"):
        updates["priority"] = payload.priority
        events.append(ticket_event("priority_changed", current_user, **{"from": ticket.get("priority"), "to": payload.priority}))

    resolution = payload.resolution.strip() if payload.resolution else None
    if resolution and resolution != ticket.get("resolution"):
        updates["resolution"] = resolution
        events.append(ticket_event("resolution_updated", current_user))

    if payload.status and payload.status != ticket["status"]:
        updates["status"] = payload.status
        if payload.status == "resolved":
            updates["resolved_at"] = timestamp
        elif payload.status not in CLOSED_TICKET_STATUSES:
            updates["resolved_at"] = None
        action = "reopened" if ticket["status"] in CLOSED_TICKET_STATUSES and payload.status not in CLOSED_TICKET_STATUSES else "status_changed"
        events.append(ticket_event(action, current_user, **{"from": ticket["status"], "to": payload.status}))

    if not updates:
        return ticket

    updates["updated_at"] = timestamp
    await db.support_tickets.update_one(
        {"id": ticket_id}, {"$set": updates, "$push": {"history": {"$each": events}}}
    )

    if updates.get("status") in CLOSED_TICKET_STATUSES:
        await create_notification(
            ticket["user_id"],
            "support_ticket",
            f"Your support ticket was {updates['status']}",
            f"{ticket['ticket_number']}: {ticket['title']}",
            {"ticket_id": ticket_id},
        )
    return await find_ticket_for(ticket_id, current_user)
