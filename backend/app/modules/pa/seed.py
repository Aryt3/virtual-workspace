"""Fake but believable calendars for the demo, until real Google / Outlook calendars are connected."""

import random
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.core.db import SessionLocal
from app.core.models import User

from .models import CalendarEvent
from .slots import parse_hhmm

DEMO_USERS = [
    {"name": "Alice Novak", "email": "alice@demo.workspace", "expertise": ["product", "frontend"],
     "timezone": "Europe/Vienna", "work_start": "09:00", "work_end": "17:00"},
    {"name": "Ben Carter", "email": "ben@demo.workspace", "expertise": ["python", "backend"],
     "timezone": "Europe/London", "work_start": "09:00", "work_end": "17:30"},
    {"name": "Chloe Martin", "email": "chloe@demo.workspace", "expertise": ["design", "research"],
     "timezone": "America/New_York", "work_start": "08:00", "work_end": "16:00"},
]
TITLES = [
    ("1:1 with manager", 30), ("Sprint planning", 60), ("Design review", 60), ("Client call: Northwind", 45),
    ("Interview: backend candidate", 60), ("Budget sync", 30), ("Focus block: proposal draft", 90),
    ("Dentist", 60), ("Roadmap workshop", 90), ("Vendor demo", 45), ("Performance review prep", 30),
    ("School pickup", 45), ("Physio appointment", 60), ("Contract negotiation: Globex", 60),
]
CUSTOMER_MEETING = "Customer meeting: Northwind kickoff"


def customer_meeting_start(today: date) -> datetime:
    """Thursday of next week, 15:00 Vienna time: the same instant in every demo calendar."""
    next_monday = today + timedelta(days=7 - today.weekday())
    return datetime.combine(next_monday + timedelta(days=3), time(15), ZoneInfo("Europe/Vienna"))


def build_events(user: User, today: date | None = None) -> list[dict]:
    """About three weeks of weekday events in the user's own time zone. Same user, same calendar."""
    today = today or datetime.now(UTC).date()
    zone, rng = ZoneInfo(user.timezone), random.Random(user.email)
    work_start, work_end = parse_hhmm(user.work_start), parse_hhmm(user.work_end)
    out: list[dict] = []

    def add(day: date, at: time, minutes: int, title: str, attendees: list[str] | None = None) -> None:
        start = datetime.combine(day, at, zone)
        out.append({"title": title, "start": start.astimezone(UTC),
                    "end": (start + timedelta(minutes=minutes)).astimezone(UTC), "attendees": attendees or []})

    for offset in range(-2, 19):
        day = today + timedelta(days=offset)
        if day.weekday() >= 5:
            continue
        add(day, (datetime.combine(day, work_start) + timedelta(minutes=30)).time(), 15, "Team standup")
        add(day, time(12, 30), 45, "Lunch")
        taken: set[int] = set()
        for _ in range(rng.randint(1, 3)):
            title, minutes = rng.choice(TITLES)
            first, last = work_start.hour + 1, max(work_start.hour + 2, work_end.hour - 2)
            hour = rng.randint(first, last)
            if hour in taken or hour == 12:
                continue
            taken.update({hour, hour + 1})
            add(day, time(hour, rng.choice([0, 30])), minutes, title)
    start = customer_meeting_start(today)
    out.append({"title": CUSTOMER_MEETING, "start": start.astimezone(UTC),
                "end": (start + timedelta(hours=1)).astimezone(UTC), "attendees": ["Northwind team"]})
    return sorted(out, key=lambda e: e["start"])


async def seed_calendars(force: bool = False) -> dict[str, int]:
    """Give every user without calendar events a seeded calendar. Returns {user_id: events added}."""
    added: dict[str, int] = {}
    async with SessionLocal() as session:
        for user in (await session.scalars(select(User))).all():
            count = await session.scalar(
                select(func.count()).select_from(CalendarEvent).where(CalendarEvent.user_id == user.id)
            )
            if count and not force:
                continue
            events = build_events(user)
            session.add_all(CalendarEvent(user_id=user.id, source="seed", **event) for event in events)
            added[user.id] = len(events)
        await session.commit()
    return added


async def seed_demo_users() -> list[str]:
    """Create the three demo users unless their e-mail already exists. Returns the ids of all three."""
    ids = []
    async with SessionLocal() as session:
        for spec in DEMO_USERS:
            user = await session.scalar(select(User).where(User.email == spec["email"]))
            if not user:
                user = User(**spec)
                session.add(user)
                await session.flush()
            ids.append(user.id)
        await session.commit()
    return ids
