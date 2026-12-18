# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
"""The privacy boundary: a manager never learns what is in a calendar, only when people are free."""

import ast
import json
import typing
from datetime import datetime
from pathlib import Path

from sqlalchemy import select
from test_pa_support import (  # noqa: F401  (client and offline are fixtures)
    SECRET,
    add_event,
    answer,
    at,
    calendar,
    client,
    finished,
    make_project,
    offline,
    pending_decision,
    start_meeting,
    trio,
)

PA = Path(__file__).resolve().parents[1] / "app" / "modules" / "pa"
SECRETS = ("SECRET", "Globex", "acquisition", "Hank Scorpio", "bring the term sheet")


def imports(module: str) -> set[str]:
    """Names a pa file imports: 'pa.x' for siblings, the dotted name for everything else."""
    found = set()
    for node in ast.walk(ast.parse((PA / f"{module}.py").read_text())):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level:
            found.update(f"pa.{node.module}" if node.module else f"pa.{alias.name}" for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            found.add(node.module)
    return found


def test_manager_code_path_cannot_reach_a_calendar():
    seen, todo = set(), ["manager"]
    while todo:  # the manager and everything it imports from this package, transitively
        module = todo.pop()
        seen.add(module)
        todo += [name[3:] for name in imports(module) if name.startswith("pa.") and name[3:] not in seen]
    assert seen == {"manager", "llm", "slots", "render", "types"}
    external = set().union(*(imports(m) for m in seen)) - {f"pa.{m}" for m in seen}
    # No database, no ORM models, no calendar provider, no adapters: nothing that can read an event.
    banned = ("sqlalchemy", "app.core.db", "app.core.models", "app.modules")
    assert not [name for name in external if name.startswith(banned)]
    assert external <= {"asyncio", "logging", "json", "os", "collections.abc", "datetime", "typing", "zoneinfo",
                        "pydantic", "app.core.config", "app.core.llm"}

    from app.modules.pa import manager
    from app.modules.pa.types import ManagerIO, PAHandle

    public = lambda proto: {n for n, v in vars(proto).items() if callable(v) and not n.startswith("_")}
    assert public(PAHandle) == {"get_availability", "propose", "confirm", "notify"}  # its only tools
    assert public(ManagerIO) == {"log", "status", "node", "remember", "remarks", "discuss"}
    assert not any("calendar" in name.lower() or "event" in name.lower() for name in vars(manager))


def test_pa_replies_cannot_carry_event_details():
    from app.modules.pa.adapters import PAAdapter
    from app.modules.pa.types import REPLY_TYPES, AvailabilityReply, ConfirmReply, ProposalReply, Slot

    def leaves(annotation):
        if typing.get_origin(annotation) is typing.Literal:
            return {"literal"}
        args = [a for a in typing.get_args(annotation) if a is not Ellipsis]
        return set().union(*(leaves(a) for a in args)) if args else {annotation}

    for model in REPLY_TYPES:
        assert model.model_config["extra"] == "forbid" and model.model_config["frozen"]
        for field in model.model_fields.values():
            assert leaves(field.annotation) <= {datetime, bool, "literal", Slot}, (model, field)  # no str anywhere
    hints = {name: typing.get_type_hints(getattr(PAAdapter, name))["return"]
             for name in ("get_availability", "propose", "confirm", "notify")}
    assert hints == {"get_availability": AvailabilityReply, "propose": ProposalReply, "confirm": ConfirmReply,
                     "notify": type(None)}


class Recorder:
    """Wraps what the temporary manager is given and keeps a copy of everything that reaches it."""

    def __init__(self, monkeypatch):
        from app.core import events
        from app.modules.pa import llm, manager

        self.seen: list = []
        run = manager.run_temporary_manager
        recorder = self

        class Tap:
            def __init__(self, inner):
                self._inner = inner

            def __getattr__(self, name):
                value = getattr(self._inner, name)
                if not callable(value):
                    return value

                async def call(*args, **kwargs):
                    result = await value(*args, **kwargs)
                    recorder.seen.append([name, repr(args), repr(kwargs), repr(result)])
                    return result

                return call

        async def tapped(req, pas, io):
            recorder.seen.append(repr(req))
            await run(req, [Tap(pa) for pa in pas], Tap(io))

        async def prompt(*args, **kwargs):  # what would be sent to the manager's model
            recorder.seen.append(["model", repr(args), repr(kwargs)])

        monkeypatch.setattr(manager, "run_temporary_manager", tapped)
        monkeypatch.setattr(llm, "available", lambda: True)
        monkeypatch.setattr(llm, "ask_json", prompt)
        monkeypatch.setattr(llm, "ask_text", prompt)
        publish = events.publish
        monkeypatch.setattr(events, "publish", lambda topics, type, data: (
            recorder.seen.append([str(topics), type, data]), publish(topics, type, data))[1])


async def everything_outside_alices_calendar(client, users, recorder) -> str:
    from app.core.db import SessionLocal
    from app.core.models import AgentNode, Decision, to_dict
    from app.modules.pa.models import ChannelMessage, MemoryEntry, memory_dict, message_dict

    async with SessionLocal() as session:
        rows = [to_dict(n) for n in (await session.scalars(select(AgentNode))).all()]
        rows += [to_dict(d) for d in (await session.scalars(select(Decision))).all()]
        rows += [memory_dict(m) for m in (await session.scalars(select(MemoryEntry))).all()]
        rows += [message_dict(m) for m in (await session.scalars(select(ChannelMessage))).all()]
    return json.dumps([
        recorder.seen, rows, (await client.get("/api/pa/meetings")).json(), (await client.get("/api/pa/channels")).json(),
        [await calendar(client, user) for user in users[1:]],
    ], default=str)


async def setup(client) -> list[dict]:
    users = await trio(client)
    await add_event(client, users[0], SECRET, at(14), at(14, 30), attendees=["Hank Scorpio"],
                    notes="bring the term sheet")
    await client.patch(f"/api/users/{users[1]['id']}", json={"pa_config": {"always_ask": True}})  # a human step too
    return users


def check(dump: str, done: dict) -> None:
    assert done["status"] == "scheduled" and done["slot_start"] == at(14, 30).isoformat()  # the event was respected
    assert "Prep meeting" in dump and "is free" in dump and "model" in dump  # the dump is not empty by accident
    for secret in SECRETS:
        assert secret not in dump


async def test_secret_event_never_reaches_the_manager_or_the_log(client, monkeypatch):
    recorder = Recorder(monkeypatch)
    users = await setup(client)
    meeting = await start_meeting(client, users, project_id=await make_project())
    await answer(client, await pending_decision(client, users[1]), "confirm")
    done = await finished(meeting)
    check(await everything_outside_alices_calendar(client, users, recorder), done)
    assert any(step[0] == "get_availability" for step in recorder.seen if isinstance(step, list))
    # Control: the owner, and only the owner, does see it.
    mine = json.dumps(await calendar(client, users[0]))
    assert all(secret in mine for secret in SECRETS)


async def test_secret_event_never_reaches_a_shared_channel(client, monkeypatch):
    from app.core.db import SessionLocal
    from app.core.models import User
    from app.modules.pa import room

    recorder = Recorder(monkeypatch)
    users = await setup(client)
    meeting = await start_meeting(client, users, mode="channel")
    await answer(client, await pending_decision(client, users[1]), "confirm")
    done = await finished(meeting)

    # A free-standing room where every PA is asked for its owner's free time.
    channel = (await client.post("/api/pa/channels", json={"title": "Sync", "topic": "Find time",
                                                           "participant_ids": [u["id"] for u in users]})).json()
    async with SessionLocal() as session:
        people = {u.id: u for u in (await session.scalars(select(User))).all()}
    options = await room.check_availability(channel, people, at(0), at(0, day=1), 30, "UTC")
    assert options and all(not (c.start < at(14, 30) and c.end > at(14)) for c in options)

    dump = await everything_outside_alices_calendar(client, users, recorder)
    check(dump, done)
    assert "channel.message" in dump and "Alice is free" in dump
