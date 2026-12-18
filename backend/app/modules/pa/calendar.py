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


class CalendarProvider(Protocol):
    async def list_events(self, user_id: str, start: datetime, end: datetime) -> list[dict]:
        """Events overlapping [start, end), oldest first. Dicts shaped like `models.event_dict`."""
        ...

    async def create_event(self, user_id: str, title: str, start: datetime, end: datetime,
                           attendees: list[str] | None = None, notes: str = "", source: str = "user",
                           meeting_id: str | None = None) -> dict: ...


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


_local = LocalCalendarProvider()


def provider_for(user: User) -> CalendarProvider:
    """Pick the calendar backend for a user. `user.pa_config["calendar"]` will select Google/Outlook later."""
    return _local
