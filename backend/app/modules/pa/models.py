"""Module-private tables. All datetimes are stored in UTC."""

from datetime import UTC, datetime

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import new_id, now


def utc(value: datetime | None) -> datetime | None:
    """SQLite hands datetimes back naive; they were stored as UTC."""
    if value is None:
        return None
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def iso(value: datetime | None) -> str | None:
    return utc(value).isoformat() if value else None


class CalendarEvent(Base):
    """The built-in PA's calendar. Only `calendar.py` reads this table."""

    __tablename__ = "pa_calendar_events"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String)
    start: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    attendees: Mapped[list] = mapped_column(JSON, default=list)
    notes: Mapped[str] = mapped_column(Text, default="")
    source: Mapped[str] = mapped_column(String, default="user")  # user | seed | meeting
    meeting_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Meeting(Base):
    __tablename__ = "pa_meetings"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    organizer_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    title: Mapped[str] = mapped_column(String)
    note: Mapped[str] = mapped_column(Text, default="")
    duration_minutes: Mapped[int] = mapped_column(Integer)
    participant_ids: Mapped[list] = mapped_column(JSON, default=list)
    window_start: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    window_end: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String, default="collecting")  # collecting|confirming|scheduled|failed
    slot_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    slot_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    summary: Mapped[str] = mapped_column(Text, default="")
    log: Mapped[list] = mapped_column(JSON, default=list)  # [{from, to, text, at, kind}]
    manager_node_id: Mapped[str | None] = mapped_column(String, nullable=True)
    mode: Mapped[str] = mapped_column(String, default="brokered")  # brokered | channel
    channel_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    # Set while a room-mode meeting waits for people to weigh in: {until, seconds, ready_user_ids}.
    discussion: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class MemoryEntry(Base):
    """The permanent manager's memory. Temporary managers write one entry when they finish."""

    __tablename__ = "pa_memory"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    kind: Mapped[str] = mapped_column(String, default="meeting")
    text: Mapped[str] = mapped_column(Text)
    meeting_id: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Channel(Base):
    """A shared room: the manager, every participant's PA and the humans all read and post."""

    __tablename__ = "pa_channels"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String)
    topic: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String, default="open")  # open | resolved
    participant_ids: Mapped[list] = mapped_column(JSON, default=list)
    meeting_id: Mapped[str | None] = mapped_column(String, nullable=True)  # set when opened for one meeting
    summary: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ChannelMessage(Base):
    __tablename__ = "pa_channel_messages"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    channel_id: Mapped[str] = mapped_column(ForeignKey("pa_channels.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer, default=0)
    from_kind: Mapped[str] = mapped_column(String)  # manager | pa | human
    from_user_id: Mapped[str | None] = mapped_column(String, nullable=True)  # owner, for pa and human
    text: Mapped[str] = mapped_column(Text)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


def message_dict(message: ChannelMessage) -> dict:
    return {"id": message.id, "channel_id": message.channel_id, "from_kind": message.from_kind,
            "from_user_id": message.from_user_id, "text": message.text, "at": iso(message.at)}


def channel_dict(channel: Channel, messages: list[ChannelMessage] | None = None) -> dict:
    out = {"id": channel.id, "title": channel.title, "topic": channel.topic, "status": channel.status,
           "participant_ids": channel.participant_ids, "project_id": channel.project_id,
           "meeting_id": channel.meeting_id, "summary": channel.summary, "created_at": iso(channel.created_at)}
    if messages is not None:
        out["messages"] = [message_dict(m) for m in messages]
    return out


def event_dict(event: CalendarEvent) -> dict:
    return {
        "id": event.id,
        "user_id": event.user_id,
        "title": event.title,
        "start": iso(event.start),
        "end": iso(event.end),
        "attendees": event.attendees,
        "notes": event.notes,
        "source": event.source,
        "meeting_id": event.meeting_id,
    }


def meeting_dict(meeting: Meeting) -> dict:
    return {
        "id": meeting.id,
        "project_id": meeting.project_id,
        "organizer_id": meeting.organizer_id,
        "title": meeting.title,
        "note": meeting.note,
        "duration_minutes": meeting.duration_minutes,
        "participant_ids": meeting.participant_ids,
        "window_start": iso(meeting.window_start),
        "window_end": iso(meeting.window_end),
        "status": meeting.status,
        "slot_start": iso(meeting.slot_start),
        "slot_end": iso(meeting.slot_end),
        "summary": meeting.summary,
        "log": meeting.log,
        "manager_node_id": meeting.manager_node_id,
        "mode": meeting.mode,
        "channel_id": meeting.channel_id,
        "discussion": meeting.discussion,
        "created_at": iso(meeting.created_at),
        "updated_at": iso(meeting.updated_at),
    }


def memory_dict(entry: MemoryEntry) -> dict:
    return {"id": entry.id, "kind": entry.kind, "text": entry.text, "meeting_id": entry.meeting_id,
            "created_at": iso(entry.created_at)}
