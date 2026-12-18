"""Calendar access for the built-in PA, behind a small provider interface.

Today there is one provider: our own table. Google / Outlook providers implement the same two methods later.
Only PA-side code (adapters, the owner's chat, the owner-only HTTP routes) may import this module; the
manager never does.
"""

from datetime import datetime
from typing import Protocol

from sqlalchemy import select

from app.core.db import SessionLocal
from app.core.models import User

from .models import CalendarEvent, event_dict, utc


class MeetingEvent(Exception):
    """The event was written for a scheduled meeting. It follows the meeting and is not changed by hand."""


class CalendarProvider(Protocol):
    async def list_events(self, user_id: str, start: datetime, end: datetime) -> list[dict]:
        """Events overlapping [start, end), oldest first. Dicts shaped like `models.event_dict`."""
        ...

    async def create_event(self, user_id: str, title: str, start: datetime, end: datetime,
                           attendees: list[str] | None = None, notes: str = "", source: str = "user",
                           meeting_id: str | None = None) -> dict: ...

    async def update_event(self, user_id: str, event_id: str, changes: dict) -> dict | None:
        """Change `title`, `start`, `end`, `notes` or `attendees` of the user's own event. None if it is
        not theirs; `MeetingEvent` for a meeting's event; `ValueError` if it would end before it starts."""
        ...

    async def delete_event(self, user_id: str, event_id: str) -> bool:
        """False if the user has no such event; `MeetingEvent` for a meeting's event."""
        ...


class LocalCalendarProvider:
    """Calendar stored in `pa_calendar_events`."""

    async def list_events(self, user_id: str, start: datetime, end: datetime) -> list[dict]:
        async with SessionLocal() as session:
            rows = await session.scalars(
                select(CalendarEvent)
                .where(CalendarEvent.user_id == user_id, CalendarEvent.start < utc(end), CalendarEvent.end > utc(start))
                .order_by(CalendarEvent.start)
            )
            return [event_dict(row) for row in rows.all()]

    async def create_event(self, user_id: str, title: str, start: datetime, end: datetime,
                           attendees: list[str] | None = None, notes: str = "", source: str = "user",
                           meeting_id: str | None = None) -> dict:
        async with SessionLocal() as session:
            if meeting_id:  # writing a scheduled meeting twice must not duplicate it
                existing = await session.scalar(
                    select(CalendarEvent).where(
                        CalendarEvent.user_id == user_id, CalendarEvent.meeting_id == meeting_id
                    )
                )
                if existing:
                    return event_dict(existing)
            event = CalendarEvent(user_id=user_id, title=title, start=utc(start), end=utc(end),
                                  attendees=attendees or [], notes=notes, source=source, meeting_id=meeting_id)
            session.add(event)
            await session.commit()
            return event_dict(event)

    @staticmethod
    async def _own(session, user_id: str, event_id: str) -> CalendarEvent | None:
        event = await session.get(CalendarEvent, event_id)
        if not event or event.user_id != user_id:
            return None
        if event.meeting_id or event.source == "meeting":
            raise MeetingEvent
        return event

    async def update_event(self, user_id: str, event_id: str, changes: dict) -> dict | None:
        async with SessionLocal() as session:
            event = await self._own(session, user_id, event_id)
            if not event:
                return None
            for key in ("title", "notes", "attendees"):
                if key in changes:
                    setattr(event, key, changes[key])
            start, end = utc(changes.get("start", event.start)), utc(changes.get("end", event.end))
            if end <= start:
                raise ValueError("end must be after start")
            event.start, event.end = start, end
            await session.commit()
            return event_dict(event)

    async def delete_event(self, user_id: str, event_id: str) -> bool:
        async with SessionLocal() as session:
            event = await self._own(session, user_id, event_id)
            if not event:
                return False
            await session.delete(event)
            await session.commit()
            return True


_local = LocalCalendarProvider()


def provider_for(user: User) -> CalendarProvider:
    """Pick the calendar backend for a user. `user.pa_config["calendar"]` will select Google/Outlook later."""
    return _local
