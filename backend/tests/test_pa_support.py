"""Helpers shared by the pa tests (not a test file itself)."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest

MON = datetime(2027, 1, 11, tzinfo=UTC)  # a Monday in winter: Vienna UTC+1, London UTC+0, New York UTC-5
SECRET = "SECRET acquisition talks with Globex"


def at(hour: int, minute: int = 0, day: int = 0) -> datetime:
    return MON + timedelta(days=day, hours=hour, minutes=minute)


@pytest.fixture
async def client(tmp_path):
    """Like conftest's `client`, but on a file database with one connection per session.

    conftest shares a single in-memory connection (StaticPool). The pa flow runs sessions concurrently
    (three PAs answering at once, plus the test polling over HTTP), and on a shared connection one session's
    rollback-on-close discards another's uncommitted insert. Separate connections behave like production.
    """
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    from app.core import db

    db.engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'pa.db'}", poolclass=NullPool,
                                    connect_args={"timeout": 30})
    db.SessionLocal.configure(bind=db.engine)
    from app.main import app

    async with app.router.lifespan_context(app), AsyncClient(transport=ASGITransport(app=app),
                                                             base_url="http://test") as c:
        yield c
    await db.engine.dispose()


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    """No model calls: every pa test runs on the deterministic fallbacks."""
    from app.modules.pa import adapters, llm, service

    monkeypatch.setattr(llm, "ENABLED", False)
    # Search windows are held against the clock; the tests' week must stay ahead of it whenever they run.
    monkeypatch.setattr(service, "current_time", lambda: MON - timedelta(days=3))
    monkeypatch.setattr(service, "ROOM_WINDOW_SECONDS", 0)  # room mode proposes at once unless a test opens it
    monkeypatch.setattr(adapters, "CONFIRM_TIMEOUT", 5.0)


async def make_user(client, name: str, tz: str, start: str = "09:00", end: str = "17:00", **extra) -> dict:
    body = {"name": name, "email": f"{name.lower()}@example.com", "timezone": tz, "work_start": start,
            "work_end": end, **extra}
    return (await client.post("/api/users", json=body)).json()


async def trio(client) -> list[dict]:
    """In-hours overlap of all three: 14:00-16:00 UTC."""
    return [await make_user(client, "Alice", "Europe/Vienna"), await make_user(client, "Ben", "Europe/London"),
            await make_user(client, "Chloe", "America/New_York")]


async def add_event(client, user: dict, title: str, start: datetime, end: datetime, **extra) -> dict:
    res = await client.post(f"/api/pa/calendar/{user['id']}/events", headers={"X-User-Id": user["id"]},
                            json={"title": title, "start": start.isoformat(), "end": end.isoformat(), **extra})
    assert res.status_code == 200, res.text
    return res.json()


async def calendar(client, user: dict) -> list[dict]:
    res = await client.get(f"/api/pa/calendar/{user['id']}", headers={"X-User-Id": user["id"]},
                           params={"start": at(0).isoformat(), "end": at(0, day=7).isoformat()})
    assert res.status_code == 200, res.text
    return res.json()


async def start_meeting(client, users: list[dict], **over) -> dict:
    body = {"title": "Prep meeting", "duration_minutes": 45, "participant_ids": [u["id"] for u in users],
            "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat(), **over}
    res = await client.post("/api/pa/meetings", json=body, headers={"X-User-Id": users[0]["id"]})
    assert res.status_code == 200, res.text
    return res.json()


async def finished(meeting: dict) -> dict:
    from app.modules.pa import service

    return await asyncio.wait_for(service.wait(meeting["id"]), timeout=10)


async def pending_decision(client, user: dict, seen: tuple[str, ...] = ()) -> dict:
    """Wait for the user's next open question."""
    for _ in range(500):
        rows = (await client.get("/api/decisions", params={"user_id": user["id"], "status": "pending"})).json()
        rows = [d for d in rows if d["id"] not in seen]
        if rows:
            return rows[0]
        await asyncio.sleep(0.01)
    raise AssertionError(f"no decision appeared for {user['name']}")


async def answer(client, decision: dict, value: str) -> None:
    res = await client.post(f"/api/decisions/{decision['id']}/answer", json={"answer": value})
    assert res.status_code == 200, res.text


async def make_project(name: str = "Northwind") -> str:
    from app.core.db import SessionLocal
    from app.core.models import Project

    async with SessionLocal() as session:
        project = Project(name=name)
        session.add(project)
        await session.commit()
        return project.id
