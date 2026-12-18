from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.db import SessionLocal
from app.core.models import User
from app.core.users import current_user

from . import channels, chat, room, seed, service
from .calendar import MeetingEvent, provider_for
from .models import MemoryEntry, memory_dict
from .slots import merge

router = APIRouter(tags=["pa"])


def _aware(moment: datetime, tz: str) -> datetime:
    """A time without an offset is taken to be in the given user's time zone."""
    return moment if moment.tzinfo else moment.replace(tzinfo=ZoneInfo(tz))


def _query_time(value: str | None, default: datetime, tz: str) -> datetime:
    if not value:
        return default
    try:  # a '+' in a query string arrives as a space
        return _aware(datetime.fromisoformat(value.strip().replace(" ", "+")), tz)
    except ValueError:
        raise HTTPException(422, f"Not an ISO 8601 date-time: {value}") from None


def _owner(user_id: str, user: User) -> None:
    if user.id != user_id:
        raise HTTPException(403, "A calendar is visible to its owner only")


# ---- calendar (owner only) --------------------------------------------------------------------------


class EventIn(BaseModel):
    title: str
    start: datetime
    end: datetime
    attendees: list[str] = []
    notes: str = ""


@router.get("/api/pa/calendar/{user_id}")
async def get_calendar(user_id: str, start: str | None = None, end: str | None = None,
                       user: User = Depends(current_user)) -> list[dict]:  # noqa: B008
    _owner(user_id, user)
    now = datetime.now(UTC)
    begin = _query_time(start, now - timedelta(days=1), user.timezone)
    return await provider_for(user).list_events(
        user_id, begin, _query_time(end, begin + timedelta(days=14), user.timezone)
    )


@router.post("/api/pa/calendar/{user_id}/events")
async def add_event(user_id: str, body: EventIn, user: User = Depends(current_user)) -> dict:  # noqa: B008
    _owner(user_id, user)
    start, end = _aware(body.start, user.timezone), _aware(body.end, user.timezone)
    if end <= start:
        raise HTTPException(422, "end must be after start")
    return await provider_for(user).create_event(user_id, body.title, start, end, body.attendees, body.notes)


class EventPatch(BaseModel):
    title: str | None = Field(None, min_length=1)
    start: datetime | None = None
    end: datetime | None = None
    attendees: list[str] | None = None
    notes: str | None = None


MEETING_EVENT = "This event belongs to a scheduled meeting and cannot be changed here"


@router.patch("/api/pa/calendar/{user_id}/events/{event_id}")
async def edit_event(user_id: str, event_id: str, body: EventPatch,
                     user: User = Depends(current_user)) -> dict:  # noqa: B008
    _owner(user_id, user)
    changes = {key: value for key, value in body.model_dump(exclude_unset=True).items() if value is not None}
    for key in ("start", "end"):
        if key in changes:
            changes[key] = _aware(changes[key], user.timezone)
    try:
        event = await provider_for(user).update_event(user_id, event_id, changes)
    except MeetingEvent:
        raise HTTPException(409, MEETING_EVENT) from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    if not event:
        raise HTTPException(404, "Event not found")
    return event


@router.delete("/api/pa/calendar/{user_id}/events/{event_id}")
async def remove_event(user_id: str, event_id: str, user: User = Depends(current_user)) -> dict:  # noqa: B008
    _owner(user_id, user)
    try:
        found = await provider_for(user).delete_event(user_id, event_id)
    except MeetingEvent:
        raise HTTPException(409, MEETING_EVENT) from None
    if not found:
        raise HTTPException(404, "Event not found")
    return {"ok": True}


@router.get("/api/pa/availability")
async def team_availability(user_ids: str, start: str | None = None, end: str | None = None,
                            user: User = Depends(current_user)) -> dict:  # noqa: B008
    """Busy time of teammates for the team calendar: merged intervals and nothing else.

    The response type cannot carry a title, attendee or note, so the team view stays inside the privacy rule.
    """
    begin = _query_time(start, datetime.now(UTC), user.timezone)
    finish = _query_time(end, begin + timedelta(days=7), user.timezone)
    if finish <= begin or finish - begin > timedelta(days=62):
        raise HTTPException(422, "end must be after start and within 62 days")
    busy: dict[str, list[dict]] = {}
    async with SessionLocal() as session:
        for user_id in dict.fromkeys(u for u in user_ids.split(",") if u):
            person = await session.get(User, user_id)
            if not person:
                continue
            events = await provider_for(person).list_events(user_id, begin, finish)
            merged = merge((datetime.fromisoformat(e["start"]), datetime.fromisoformat(e["end"])) for e in events)
            busy[user_id] = [{"start": a.isoformat(), "end": b.isoformat()} for a, b in merged]
    return {"start": begin.isoformat(), "end": finish.isoformat(), "busy": busy}


# ---- meetings ---------------------------------------------------------------------------------------


class MeetingIn(BaseModel):
    title: str
    duration_minutes: int = Field(ge=5, le=480)
    participant_ids: list[str] = Field(min_length=1)
    window_start: datetime
    window_end: datetime
    project_id: str | None = None
    note: str = ""
    mode: str = "brokered"


@router.post("/api/pa/meetings")
async def create_meeting(body: MeetingIn, x_user_id: str | None = Header(None)) -> dict:
    """Start a temporary manager for this meeting. The organizer is the caller, else the first participant."""
    async with SessionLocal() as session:
        organizer = await session.get(User, x_user_id) if x_user_id else None
        organizer = organizer or await session.get(User, body.participant_ids[0])
    if not organizer:
        raise HTTPException(404, "Unknown organizer or participant")
    try:
        return await service.request_meeting(
            organizer_id=organizer.id, title=body.title, duration_minutes=body.duration_minutes,
            participant_ids=body.participant_ids, window_start=_aware(body.window_start, organizer.timezone),
            window_end=_aware(body.window_end, organizer.timezone), project_id=body.project_id, note=body.note,
            mode=body.mode,
        )
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.get("/api/pa/meetings")
async def list_meetings(project_id: str | None = None, user_id: str | None = None) -> list[dict]:
    return await service.list_meetings(project_id, user_id)


@router.get("/api/pa/meetings/{meeting_id}")
async def get_meeting(meeting_id: str) -> dict:
    meeting = await service.get_meeting(meeting_id)
    if not meeting:
        raise HTTPException(404, "Meeting not found")
    return meeting


@router.post("/api/pa/meetings/{meeting_id}/go-ahead")
async def go_ahead(meeting_id: str, user: User = Depends(current_user)) -> dict:  # noqa: B008
    """End a room-mode meeting's remark window now, so the manager proposes. Harmless when none is open."""
    meeting = await service.get_meeting(meeting_id)
    if not meeting:
        raise HTTPException(404, "Meeting not found")
    if user.id not in (*meeting["participant_ids"], meeting["organizer_id"]):
        raise HTTPException(403, "Only people in this meeting can move it on")
    await service.weigh_in(meeting_id, user.id, go_ahead=True)
    return await service.get_meeting(meeting_id)


# ---- shared channels --------------------------------------------------------------------------------


class ChannelIn(BaseModel):
    title: str
    topic: str = ""
    participant_ids: list[str] = Field(min_length=1)
    project_id: str | None = None


class MessageIn(BaseModel):
    text: str = Field(min_length=1)


@router.post("/api/pa/channels")
async def create_channel(body: ChannelIn) -> dict:
    try:
        return await room.open_channel(body.title, body.topic, list(dict.fromkeys(body.participant_ids)),
                                       body.project_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from None


@router.get("/api/pa/channels")
async def list_channels(project_id: str | None = None, user_id: str | None = None) -> list[dict]:
    return await channels.list_channels(project_id, user_id)


@router.get("/api/pa/channels/{channel_id}")
async def get_channel(channel_id: str) -> dict:
    channel = await channels.get_channel(channel_id)
    if not channel:
        raise HTTPException(404, "Channel not found")
    return channel


@router.post("/api/pa/channels/{channel_id}/messages")
async def post_message(channel_id: str, body: MessageIn, user: User = Depends(current_user)) -> dict:  # noqa: B008
    """A human posts as themselves; their PA, the other PAs and the manager react in the background."""
    channel = await channels.get_channel(channel_id, with_messages=False)
    if not channel:
        raise HTTPException(404, "Channel not found")
    if user.id not in channel["participant_ids"]:
        raise HTTPException(403, "Only participants can post in this channel")
    message = await channels.post(channel_id, "human", user.id, body.text.strip())
    room.on_human_message(channel_id, user.id, body.text.strip())
    return message


# ---- the user's own PA ------------------------------------------------------------------------------


class ChatIn(BaseModel):
    message: str
    project_id: str | None = None


@router.post("/api/pa/chat")
async def pa_chat(body: ChatIn, user: User = Depends(current_user)) -> dict:  # noqa: B008
    return await chat.chat(user, body.message, body.project_id)


# ---- permanent manager's memory ---------------------------------------------------------------------


@router.get("/api/projects/{project_id}/memory")
async def project_memory(project_id: str) -> list[dict]:
    async with SessionLocal() as session:
        rows = await session.scalars(
            select(MemoryEntry).where(MemoryEntry.project_id == project_id).order_by(MemoryEntry.created_at)
        )
        return [memory_dict(row) for row in rows.all()]


# ---- demo data --------------------------------------------------------------------------------------


class SeedIn(BaseModel):
    demo_users: bool = False
    project_id: str | None = None


@router.post("/api/pa/seed")
async def seed_demo(body: SeedIn | None = None) -> dict:
    """Fill empty calendars with fake events; with `demo_users`, also create Alice, Ben and Chloe.

    One project (`project_id`, or else the oldest one with a team) also gets a few manager notes and one
    scheduled meeting with its transcript, once."""
    user_ids = await seed.seed_demo_users() if body and body.demo_users else []
    calendars = await seed.seed_calendars()
    return {"demo_user_ids": user_ids, "calendars_seeded": calendars, **await seed.seed_project_state(body.project_id if body else None)}
