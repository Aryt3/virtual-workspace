"""A user's own PA as a tool-using Claude agent. It works for one person and sees only that person's data."""

import json
import logging
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.llm import anthropic_client
from app.core.models import Decision, User, to_dict

from . import llm, service
from .calendar import provider_for

log = logging.getLogger(__name__)

MAX_TURNS = 8
HISTORY_MESSAGES = 20
_history: dict[str, list[dict]] = {}  # user_id -> plain-text turns; in memory is enough for the demo

TOOLS = [
    {
        "name": "get_my_calendar",
        "description": "List your owner's own calendar events between two moments. Call this to find an event "
                       "they refer to (for example 'the customer meeting next week') or to see how busy they are.",
        "input_schema": {
            "type": "object",
            "properties": {
                "start": {"type": "string", "description": "ISO 8601 date-time with UTC offset"},
                "end": {"type": "string", "description": "ISO 8601 date-time with UTC offset"},
            },
            "required": ["start", "end"],
        },
    },
    {
        "name": "request_meeting",
        "description": "Ask the central manager to schedule a meeting. It finds a time with the other people's "
                       "PAs without anyone's calendar being shared, and runs in the background; you get the "
                       "meeting id back immediately. Your owner is always included. Call this when the owner "
                       "asks for a meeting with colleagues.",
        "input_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "duration_minutes": {"type": "integer"},
                "participant_ids": {"type": "array", "items": {"type": "string"},
                                    "description": "User ids of the other participants, from the team list."},
                "window_start": {"type": "string", "description": "Earliest start, ISO 8601 with UTC offset"},
                "window_end": {"type": "string", "description": "Latest end, ISO 8601 with UTC offset"},
                "note": {"type": "string", "description": "Preferences in the owner's words, without private "
                                                          "calendar details of the owner."},
                "mode": {"type": "string", "enum": ["brokered", "channel"],
                         "description": "brokered (default): PAs talk to the manager privately. channel: the "
                                        "scheduling happens in a shared room the humans can read and join."},
            },
            "required": ["title", "duration_minutes", "participant_ids", "window_start", "window_end"],
        },
    },
    {
        "name": "list_my_pending_decisions",
        "description": "List questions that are waiting for your owner's answer (meeting confirmations, task "
                       "offers, blocked agents).",
        "input_schema": {"type": "object", "properties": {}},
    },
]


def _moment(value: str, zone: ZoneInfo) -> datetime:
    moment = datetime.fromisoformat(value.strip().replace(" ", "+"))
    return moment if moment.tzinfo else moment.replace(tzinfo=zone)


async def _system(user: User) -> str:
    async with SessionLocal() as session:
        team = (await session.scalars(select(User).where(User.id != user.id).order_by(User.name))).all()
    roster = "\n".join(f"- {u.name} (id {u.id}, {u.timezone})" for u in team) or "- nobody else yet"
    now = datetime.now(ZoneInfo(user.timezone))
    return (
        f"You are the personal assistant of {user.name} in a team workspace. You work only for {user.name}: "
        f"you can read their calendar and their open decisions, and you can ask the central manager to schedule "
        f"meetings. Other people's calendars are not visible to you; their own PAs answer for them.\n"
        f"Now: {now:%A %Y-%m-%d %H:%M} ({user.timezone}). Working hours: {user.work_start}-{user.work_end}.\n"
        f"Team:\n{roster}\n"
        "When asked to set up a meeting, work out the window yourself (look in the calendar if it depends on "
        "another event), call request_meeting once, and tell the owner it is being arranged. Do not put titles "
        "or details of the owner's other events into the meeting note. Keep answers short and in plain text."
    )


async def run_tool(user: User, name: str, args: dict, project_id: str | None, meetings: list[str]) -> str:
    zone = ZoneInfo(user.timezone)
    if name == "get_my_calendar":
        start, end = _moment(args["start"], zone), _moment(args["end"], zone)
        events = await provider_for(user).list_events(user.id, start, min(end, start + timedelta(days=62)))
        rows = [{"title": e["title"],
                 "start": datetime.fromisoformat(e["start"]).astimezone(zone).isoformat(timespec="minutes"),
                 "end": datetime.fromisoformat(e["end"]).astimezone(zone).isoformat(timespec="minutes"),
                 "attendees": e["attendees"]} for e in events]
        return json.dumps(rows)
    if name == "request_meeting":
        meeting = await service.request_meeting(
            organizer_id=user.id,
            title=args["title"],
            duration_minutes=int(args["duration_minutes"]),
            participant_ids=[user.id, *args.get("participant_ids", [])],
            window_start=_moment(args["window_start"], zone),
            window_end=_moment(args["window_end"], zone),
            project_id=project_id,
            note=args.get("note", ""),
            mode=args.get("mode", "brokered"),
        )
        meetings.append(meeting["id"])
        return json.dumps({"meeting_id": meeting["id"], "status": meeting["status"],
                           "channel_id": meeting["channel_id"],
                           "info": "A temporary manager is arranging it now; progress is shown live."})
    if name == "list_my_pending_decisions":
        async with SessionLocal() as session:
            rows = (await session.scalars(
                select(Decision).where(Decision.user_id == user.id, Decision.status == "pending")
            )).all()
        return json.dumps([{k: v for k, v in to_dict(d).items() if k in ("id", "kind", "question", "options")}
                           for d in rows])
    raise ValueError(f"Unknown tool {name}")


async def chat(user: User, message: str, project_id: str | None = None, *, system: str | None = None,
               tools: list[dict] | None = None, history_key: str | None = None) -> dict:
    """One user message in, the PA's answer out. Simple loop: call the model, run its tools, repeat.

    `system`, `tools` (a subset of `TOOLS`) and `history_key` let another front door reuse the loop with its
    own persona and a separate conversation, still acting for `user` only.
    """
    if not llm.available():
        return {"reply": "Your PA cannot reach its model right now. You can still request a meeting directly.",
                "meeting_ids": [], "tools_used": []}
    tools = TOOLS if tools is None else tools
    history = _history.setdefault(history_key or user.id, [])
    messages: list[dict] = [*history, {"role": "user", "content": message}]
    meetings: list[str] = []
    used: list[str] = []
    reply = ""
    try:
        system = system or await _system(user)
        for _ in range(MAX_TURNS):
            response = await anthropic_client().messages.create(
                model=settings.model_default, max_tokens=8000, system=system, tools=tools, messages=messages
            )
            reply = "".join(block.text for block in response.content if block.type == "text").strip() or reply
            if response.stop_reason == "pause_turn":
                messages.append({"role": "assistant", "content": response.content})
                continue
            if response.stop_reason != "tool_use":
                break
            messages.append({"role": "assistant", "content": response.content})
            results = []
            for block in response.content:
                if block.type != "tool_use":
                    continue
                used.append(block.name)
                try:
                    if block.name not in {tool["name"] for tool in tools}:
                        raise ValueError(f"Unknown tool {block.name}")
                    result = {"type": "tool_result", "tool_use_id": block.id,
                              "content": await run_tool(user, block.name, block.input, project_id, meetings)}
                except Exception as exc:  # noqa: BLE001  (the model can correct itself)
                    result = {"type": "tool_result", "tool_use_id": block.id, "content": f"Error: {exc}",
                              "is_error": True}
                results.append(result)
            messages.append({"role": "user", "content": results})
    except Exception:
        log.exception("PA chat failed for user %s", user.id)
        reply = reply or "Sorry, I could not finish that. Please try again."
    reply = reply or "Done."
    history += [{"role": "user", "content": message}, {"role": "assistant", "content": reply}]
    del history[:-HISTORY_MESSAGES]
    return {"reply": reply, "meeting_ids": meetings, "tools_used": used,
            "at": datetime.now(UTC).isoformat()}
