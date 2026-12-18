"""Fake but believable calendars for the demo, until real Google / Outlook calendars are connected."""

import random
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.core.db import SessionLocal
from app.core.events import publish
from app.core.models import Project, Task, User

from .models import CalendarEvent, Meeting, MemoryEntry, meeting_dict
from .render import fmt_moment, fmt_slot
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


# ---- what the manager knows, and one meeting already booked -----------------------------------------

SEED_MEETING_ID = "seed-meeting-sync"
SEED_MEETING_TITLE = "Orders API walkthrough"
SEED_NOTES = [
    ("client", "Acme's product owner answers fastest by e-mail before 11:00; calls only Tuesday to Thursday."),
    ("decision", "Order and ticket ids are shown to customers as ACME-12345; the database keeps plain integers."),
    ("team", "Alan prefers design reviews in the morning; Grace is on call every second Friday."),
]
MANAGER, ALL_PAS, PERMANENT = "Temporary manager", "All PAs", "Project manager"
MEETING_TZ = "Europe/Vienna"


def seed_meeting_slot(today: date, busy: list[tuple[datetime, datetime]], after: datetime) -> datetime:
    """Half an hour on a weekday of this week: tomorrow when that is a weekday, else the last weekday.

    Prefers a time nobody has anything at, and one that is still ahead when the day is today."""
    tomorrow = today + timedelta(days=1)
    day = tomorrow if tomorrow.weekday() < 5 and today.weekday() < 5 else today - timedelta(days=max(0, today.weekday() - 4))
    starts = [datetime.combine(day, time(h, m), ZoneInfo(MEETING_TZ)) for h, m in ((14, 0), (15, 30), (11, 0), (16, 0), (10, 0))]

    def is_free(start: datetime) -> bool:
        end = start + timedelta(minutes=30)
        return not any(b_start < end and start < b_end for b_start, b_end in busy)

    ranked = sorted(starts, key=lambda start: (not is_free(start), start <= after))
    return ranked[0]


async def _project_people(session, project_id: str) -> list[User]:
    """The people on a project: whoever has a task in it, in the order they joined. At most three."""
    assignees = set((await session.scalars(
        select(Task.assignee_id).where(Task.project_id == project_id, Task.assignee_id.is_not(None))
    )).all())
    users = (await session.scalars(select(User).order_by(User.created_at))).all()
    return [u for u in users if u.id in assignees][:3]


async def seed_project_state(project_id: str | None = None) -> dict:
    """Manager notes and one scheduled meeting with its transcript, for `project_id` or else the oldest
    project that has a team (two people with tasks). Idempotent.

    Written as rows: no manager runs and no PA is asked, so this needs no model call."""
    out: dict = {"memory_added": 0, "meeting_id": None}
    async with SessionLocal() as session:
        if await session.get(Meeting, SEED_MEETING_ID):
            return out | {"meeting_id": SEED_MEETING_ID}
        project, people = None, []
        candidates = (await session.scalars(select(Project).order_by(Project.created_at))).all()
        for candidate in [p for p in candidates if not project_id or p.id == project_id]:
            people = await _project_people(session, candidate.id)
            if len(people) >= 2:
                project = candidate
                break
        if not project:
            return out
        for i, (kind, text) in enumerate(SEED_NOTES):
            session.add(MemoryEntry(id=f"seed-note-{i}", project_id=project.id, kind=kind, text=text,
                                    created_at=datetime.now(UTC) - timedelta(days=len(SEED_NOTES) - i)))
        out["memory_added"] = len(SEED_NOTES)
        ids = [u.id for u in people]
        rows = await session.scalars(select(CalendarEvent).where(CalendarEvent.user_id.in_(ids)))
        busy = [(e.start.replace(tzinfo=e.start.tzinfo or UTC), e.end.replace(tzinfo=e.end.tzinfo or UTC)) for e in rows]
        asked = datetime.now(UTC) - timedelta(hours=3)
        start = seed_meeting_slot(datetime.now(ZoneInfo(MEETING_TZ)).date(), busy, datetime.now(UTC))
        end = start + timedelta(minutes=30)
        window_start = datetime.combine(start.date() - timedelta(days=start.weekday()), time(9), ZoneInfo(MEETING_TZ))
        window_end = window_start + timedelta(days=4, hours=9)
        names, when = ", ".join(u.name for u in people), fmt_slot(start, end, MEETING_TZ)
        slot = {"start": start.astimezone(UTC).isoformat(), "end": end.astimezone(UTC).isoformat()}
        summary = (f'"{SEED_MEETING_TITLE}" (30 min) is scheduled for {when} with {names}. '
                   "Every PA accepted on the first proposal.")

        def entry(minute: float, sender: str, to: str, kind: str, text: str, data: dict | None = None) -> dict:
            at = (asked + timedelta(minutes=minute)).isoformat()
            return {"from": sender, "to": to, "text": text, "at": at, "kind": kind} | ({"data": data} if data else {})

        log = [entry(0, MANAGER, ALL_PAS, "request",
                     f'{people[0].name} needs "{SEED_MEETING_TITLE}" (30 min) with {names}, between '
                     f"{fmt_moment(window_start, MEETING_TZ)} and {fmt_moment(window_end, MEETING_TZ)} ({MEETING_TZ}). "
                     "Please send free time only, no event details.")]
        for i, user in enumerate(people):
            # Each PA names the slot and one other stretch of the same day; nothing about what else is there.
            other = start + timedelta(hours=2 if i % 2 else -2)
            free = sorted([(start, end + timedelta(minutes=30)), (other, other + timedelta(hours=1))])
            log.append(entry(0.3 + i * 0.2, f"{user.name}'s PA", MANAGER, "availability",
                             f"{user.name} is free: " + "; ".join(fmt_slot(a, b, MEETING_TZ) for a, b in free) + ".",
                             {"user_id": user.id, "slots": [{"start": a.astimezone(UTC).isoformat(),
                                                             "end": b.astimezone(UTC).isoformat(),
                                                             "preferred": True} for a, b in free]}))
        log.append(entry(1.2, MANAGER, ALL_PAS, "proposal",
                         f"Proposal 1: {when}. Everyone is free and it is inside working hours for all.", {"slot": slot}))
        for i, user in enumerate(people):
            log.append(entry(1.5 + i * 0.1, f"{user.name}'s PA", MANAGER, "reply", f"Works for {user.name}.",
                             {"user_id": user.id, "accepted": True, "decided_by": "pa"}))
        log.append(entry(2, MANAGER, ALL_PAS, "confirm",
                         f'Confirmed: "{SEED_MEETING_TITLE}" on {when}. It is in every calendar.', {"slot": slot}))
        log.append(entry(2.4, MANAGER, PERMANENT, "summary", summary))

        meeting = Meeting(id=SEED_MEETING_ID, project_id=project.id, organizer_id=ids[0], title=SEED_MEETING_TITLE,
                          duration_minutes=30, participant_ids=ids, window_start=window_start.astimezone(UTC),
                          window_end=window_end.astimezone(UTC), status="scheduled",
                          slot_start=start.astimezone(UTC), slot_end=end.astimezone(UTC), summary=summary, log=log,
                          created_at=asked, updated_at=asked + timedelta(minutes=3))
        session.add(meeting)
        for user in people:
            session.add(CalendarEvent(user_id=user.id, title=SEED_MEETING_TITLE, start=start.astimezone(UTC),
                                      end=end.astimezone(UTC), attendees=[u.name for u in people if u.id != user.id],
                                      source="meeting", meeting_id=SEED_MEETING_ID))
        session.add(MemoryEntry(id="seed-note-meeting", project_id=project.id, kind="meeting", text=summary,
                                meeting_id=SEED_MEETING_ID, created_at=asked + timedelta(minutes=3)))
        await session.commit()
        data = meeting_dict(meeting)
    publish(["global", f"project:{data['project_id']}", *(f"user:{uid}" for uid in ids)], "meeting.updated", data)
    return out | {"meeting_id": SEED_MEETING_ID, "memory_added": out["memory_added"] + 1}
