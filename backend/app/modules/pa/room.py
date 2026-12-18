"""What happens after a human posts in a shared channel.

Bounded by construction: agents react only to human posts (never to each other), each human post triggers
at most one manager reply plus at most one post per PA, and `channels.MAX_AGENT_MESSAGES` caps the room.
"""

import asyncio
import logging
import re
from datetime import UTC, datetime

from sqlalchemy import select

from app.core import decisions
from app.core.config import settings
from app.core.db import SessionLocal
from app.core.models import Decision, User

from . import channels, llm, service, slots
from .adapters import adapter_for
from .render import availability_text, fmt_slot
from .types import AvailabilityRequest

log = logging.getLogger(__name__)
_tasks: set[asyncio.Task] = set()
_locks: dict[str, asyncio.Lock] = {}

_NO = re.compile(r"\b(no|nope|not|can't|cannot|cant|decline|won't|doesn't|unable|busy)\b", re.IGNORECASE)
_YES = re.compile(r"\b(yes|yep|ok|okay|confirm|confirmed|works|fine|sure|agreed|good)\b", re.IGNORECASE)

STANCE_SCHEMA = {
    "type": "object",
    "properties": {"stance": {"type": "string", "enum": ["confirm", "decline", "unclear"]}},
    "required": ["stance"],
    "additionalProperties": False,
}
REACT_SCHEMA = {
    "type": "object",
    "properties": {
        "reply": {"type": "string", "description": "What to post in the room. Empty to stay silent."},
        "action": {"type": "string", "enum": ["none", "check_availability", "schedule", "resolve"]},
        "title": {"type": "string", "description": "Meeting title, for schedule."},
        "duration_minutes": {"type": "integer"},
        "window_start": {"type": "string", "description": "ISO 8601 with offset; empty when not needed."},
        "window_end": {"type": "string", "description": "ISO 8601 with offset; empty when not needed."},
        "summary": {"type": "string", "description": "For resolve: what was decided, for long-term memory."},
    },
    "required": ["reply", "action", "title", "duration_minutes", "window_start", "window_end", "summary"],
    "additionalProperties": False,
}
REACT_SYSTEM = (
    "You are the manager of a shared channel in a team workspace. The humans and their personal assistants "
    "(PAs) can all read it. Your job: keep the conversation moving toward the channel's goal, call the "
    "decision, and close the channel when it is settled. You cannot see calendars; if timing matters, use "
    "check_availability (each PA posts free time for a window) or schedule (runs the full scheduling in this "
    "channel). Stay silent (empty reply, action none) when you have nothing to add. Be brief."
)


def keyword_stance(text: str) -> str:
    if _NO.search(text):
        return "decline"
    return "confirm" if _YES.search(text) else "unclear"


async def _stance(text: str, question: str) -> str:
    """The owner's PA reads its human's message: is it an answer to the open confirmation?"""
    answer = await llm.ask_json(
        settings.model_default,
        "You are a personal assistant reading your owner's message in a team channel.",
        f"You asked your owner: {question}\nThey wrote in the channel: {text!r}\n"
        "Is that a confirmation, a decline, or not clearly an answer?",
        STANCE_SCHEMA,
    )
    return answer["stance"] if answer and answer.get("stance") in ("confirm", "decline", "unclear") \
        else keyword_stance(text)


def on_human_message(channel_id: str, user_id: str, text: str) -> None:
    """Let the PAs and the manager react, in the background, one human message at a time per channel."""
    task = asyncio.create_task(_react_safely(channel_id, user_id, text))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def settle() -> None:
    """Wait until every pending reaction has run (tests and scripts)."""
    while _tasks:
        await asyncio.gather(*list(_tasks), return_exceptions=True)


async def _react_safely(channel_id: str, user_id: str, text: str) -> None:
    try:
        async with _locks.setdefault(channel_id, asyncio.Lock()):
            await _react(channel_id, user_id, text)
    except Exception:
        log.exception("reaction in channel %s failed", channel_id)


async def _react(channel_id: str, user_id: str, text: str) -> None:
    channel = await channels.get_channel(channel_id)
    if not channel or channel["status"] != "open":
        return
    meeting = await service.active_meeting_for_channel(channel_id)
    if meeting:
        # Scheduling is running here. If this person's PA is waiting for their yes/no, this may be it.
        async with SessionLocal() as session:
            pending = (await session.scalars(
                select(Decision).where(Decision.user_id == user_id, Decision.kind == "meeting_confirm",
                                       Decision.status == "pending")
            )).all()
        for decision in pending:
            if (decision.context or {}).get("meeting_id") == meeting["id"]:
                stance = await _stance(text, decision.question)
                if stance != "unclear":
                    await decisions.answer_decision(decision.id, stance, via="channel")
        # Anything else is a remark the temporary manager reads before its next proposal.
        await service.weigh_in(meeting["id"], user_id)
        return

    async with SessionLocal() as session:
        users = {u.id: u for u in (await session.scalars(
            select(User).where(User.id.in_(channel["participant_ids"])))).all()}
    if not llm.available():
        if text.strip().lower() in ("/resolve", "resolved", "done"):
            await _close(channel, f"Closed by {users[user_id].name}.")
        return
    answer = await llm.ask_json(settings.model_heavy, REACT_SYSTEM, _room_prompt(channel, users), REACT_SCHEMA)
    if not answer:
        return
    if answer["reply"].strip():
        await channels.post(channel_id, "manager", None, answer["reply"].strip())
    try:
        if answer["action"] == "resolve":
            await _close(channel, answer["summary"].strip() or answer["reply"].strip() or "Resolved.")
        elif answer["action"] in ("check_availability", "schedule"):
            start = datetime.fromisoformat(answer["window_start"])
            end = datetime.fromisoformat(answer["window_end"])
            minutes = max(5, min(int(answer["duration_minutes"] or 30), 480))
            if start.tzinfo is None or end.tzinfo is None or end <= start:
                raise ValueError("bad window")
            start, end = service.clamp_window(start, end)  # never look for time in the past
            if answer["action"] == "schedule":
                await service.request_meeting(
                    organizer_id=user_id, title=answer["title"].strip() or channel["title"], duration_minutes=minutes,
                    participant_ids=channel["participant_ids"], window_start=start, window_end=end,
                    project_id=channel["project_id"], note=channel["topic"], mode="channel", channel_id=channel_id,
                )
            else:
                await check_availability(channel, users, start, end, minutes, users[user_id].timezone)
    except (ValueError, LookupError, KeyError):
        log.warning("channel manager proposed an action that could not run: %r", answer)


def _room_prompt(channel: dict, users: dict[str, User]) -> str:
    def who(message: dict) -> str:
        if message["from_kind"] == "manager":
            return "Manager (you)"
        name = users[message["from_user_id"]].name if message["from_user_id"] in users else "Someone"
        return f"{name}'s PA" if message["from_kind"] == "pa" else name

    people = "\n".join(f"- {u.name}: {u.timezone}, works {u.work_start}-{u.work_end}" for u in users.values())
    lines = "\n".join(f"{who(m)}: {m['text']}" for m in channel["messages"][-30:])
    return (
        f"Channel: {channel['title']}\nGoal: {channel['topic']}\nNow: {datetime.now(UTC).isoformat(timespec='minutes')}\n"
        f"Participants:\n{people}\n\nConversation so far:\n{lines}\n\nReact to the last human message."
    )


async def check_availability(channel: dict, users: dict[str, User], start: datetime, end: datetime,
                             minutes: int, tz: str) -> list:
    """Every PA posts its owner's free time (free/busy is all it reads); the overlap is computed in code."""
    request = AvailabilityRequest(meeting_id=f"channel:{channel['id']}", window_start=start, window_end=end,
                                  duration_minutes=minutes)
    availability = {}
    for uid in channel["participant_ids"]:
        async def note(text: str, uid: str = uid) -> None:  # e.g. an outside assistant that is away
            await channels.post(channel["id"], "pa", uid, text)

        reply = await adapter_for(users[uid], note=note).get_availability(request)
        availability[uid] = reply.slots
        await channels.post(channel["id"], "pa", uid, availability_text(users[uid].name, reply.slots, tz))
    options = slots.candidates(availability, minutes)
    inside = [c for c in options if not c.outside_hours_for]
    shown = sorted((inside or options)[:3], key=lambda c: c.start)
    best = "; ".join(fmt_slot(c.start, c.end, tz) for c in shown)
    if not options:
        text = f"There is no {minutes}-minute slot in that window when everyone is free."
    elif inside:
        text = f"Everyone is free for {minutes} min at: {best}."
    else:
        text = f"Only outside someone's working hours, everyone is free for {minutes} min at: {best}."
    await channels.post(channel["id"], "manager", None, text)
    return options


async def _close(channel: dict, summary: str) -> None:
    await channels.post(channel["id"], "manager", None, f"Closing this channel. {summary}")
    await channels.resolve(channel["id"], summary)


async def open_channel(title: str, topic: str, participant_ids: list[str], project_id: str | None) -> dict:
    """Create a free-standing channel; the manager opens with the goal."""
    async with SessionLocal() as session:
        users = {u.id: u for u in (await session.scalars(select(User).where(User.id.in_(participant_ids)))).all()}
    missing = set(participant_ids) - set(users)
    if missing:
        raise LookupError(f"Unknown user(s): {', '.join(sorted(missing))}")
    channel = await channels.create_channel(title, topic, participant_ids, project_id)
    names = ", ".join(users[uid].name for uid in participant_ids)
    await channels.post(
        channel["id"], "manager", None,
        f"Goal: {topic or title}. In this room: {names} and their PAs. PAs speak for their owners and share "
        "free time and preferences only, never what is in a calendar. I will call the decision and close the "
        "channel once it is settled.",
    )
    return await channels.get_channel(channel["id"])
