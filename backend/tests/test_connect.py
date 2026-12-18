# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
"""Outside assistants (dots, Grok Bot) working through the PA inbox. Everything runs offline."""

import asyncio
import json
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import select
from test_pa_support import (  # noqa: F401  (client and offline are fixtures)
    at,
    calendar,
    client,
    finished,
    make_user,
    offline,
    start_meeting,
    trio,
)


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """An absent assistant is given up on after 0.4 s instead of a minute."""
    from app.modules.connect import inbox
    from app.modules.pa import adapters

    monkeypatch.setattr(adapters, "EXTERNAL_TIMEOUT", 0.4)
    monkeypatch.setattr(inbox, "TICK", 0.05)


async def connect(client, user: dict, kind: str | None = None, **config) -> dict:
    """Mark the user's PA as an outside product and give that product a token. Returns its auth headers."""
    if kind:
        res = await client.patch(f"/api/users/{user['id']}", json={"pa_kind": kind, "pa_config": config})
        assert res.status_code == 200, res.text
    res = await client.post("/api/connect/token", headers={"X-User-Id": user["id"]})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['token']}"}


async def user_row(user: dict):
    from app.core.db import SessionLocal
    from app.core.models import User

    async with SessionLocal() as session:
        return await session.get(User, user["id"])


class ExternalPA:
    """A stand-in for a dot: watches one inbox over HTTP and answers from a fixed list of free time."""

    def __init__(self, client, headers: dict, free: list[tuple], accept: bool = True):
        self.client, self.headers, self.free, self.accept = client, headers, free, accept
        self.seen: list[dict] = []
        self.task = asyncio.create_task(self.run())

    async def run(self) -> None:
        after = 0
        while True:
            res = await self.client.get("/api/connect/inbox", params={"after": after, "wait": 1},
                                        headers=self.headers)
            assert res.status_code == 200, res.text
            for item in res.json():
                after = max(after, item["seq"])
                self.seen.append(item)
                body = {
                    "get_availability": {"free": [{"start": s.isoformat(), "end": e.isoformat()}
                                                  for s, e in self.free]},
                    "propose": {"status": "accepted" if self.accept else "declined"},
                    "confirm": {"written": True},
                }.get(item["op"])
                if body:
                    res = await self.client.post(f"/api/connect/inbox/{item['id']}/reply", json=body,
                                                 headers=self.headers)
                    assert res.status_code == 200, res.text

    async def stop(self) -> list[str]:
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        return [item["op"] for item in self.seen]


async def enqueue_availability(user: dict) -> dict:
    from app.modules.connect import inbox

    return await inbox.enqueue(await user_row(user), "get_availability", {
        "meeting_id": "m1", "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat(),
        "duration_minutes": 30, "timezone": user["timezone"], "work_start": "09:00", "work_end": "17:00"})


# ---- token ------------------------------------------------------------------------------------------


async def test_token_is_shown_once_stored_hashed_rotated_and_revoked(client):
    from app.core.db import SessionLocal
    from app.modules.connect import auth
    from app.modules.connect.models import ConnectToken

    ben = (await trio(client))[1]
    me = {"X-User-Id": ben["id"]}
    assert (await client.post("/api/connect/token")).status_code == 401  # only a workspace user gets one
    assert (await client.get("/api/connect/token", headers=me)).json()["active"] is False
    created = (await client.post("/api/connect/token", headers=me)).json()
    token = created["token"]
    assert token.startswith("wsp_") and len(token) > 40 and created["active"] and created["hint"] == token[-4:]
    async with SessionLocal() as session:
        rows = (await session.scalars(select(ConnectToken))).all()
    assert len(rows) == 1 and token not in json.dumps([[r.user_id, r.token_hash, r.hint] for r in rows])
    status = (await client.get("/api/connect/token", headers=me)).json()
    assert status["active"] and "token" not in status
    assert (await auth.user_for_token(token)).id == ben["id"] and auth.connected(ben["id"])
    # Both times are served as UTC with an offset, like every other time in the API (SQLite stores them naive).
    used = (await client.get("/api/connect/token", headers=me)).json()
    for key in ("created_at", "last_used_at"):
        assert used[key].endswith("+00:00"), used
        assert abs(datetime.fromisoformat(used[key]) - datetime.now(UTC)) < timedelta(minutes=1)
    assert await auth.user_for_token("wsp_nope") is None and await auth.user_for_token(None) is None

    rotated = (await client.post("/api/connect/token", headers=me)).json()["token"]
    assert rotated != token and await auth.user_for_token(token) is None  # the old one is dead
    assert (await auth.user_for_token(rotated)).id == ben["id"]
    assert (await client.delete("/api/connect/token", headers=me)).json()["active"] is False
    assert await auth.user_for_token(rotated) is None and not auth.connected(ben["id"])


async def test_a_token_only_ever_acts_for_its_owner(client):
    from app.core import decisions

    alice, ben, chloe = await trio(client)
    alice_pa, ben_pa = await connect(client, alice, "dots"), await connect(client, ben, "grok")
    item = await enqueue_availability(ben)
    question = await decisions.ask_user(ben["id"], "agent_blocked", "Deploy now?", ["yes", "no"])
    room = (await client.post("/api/pa/channels", json={"title": "Ben and Chloe", "topic": "Budget",
                                                        "participant_ids": [ben["id"], chloe["id"]]})).json()

    # Alice's assistant sees none of it and can touch none of it; to her it simply does not exist.
    assert (await client.get("/api/connect/inbox", headers=alice_pa)).json() == []
    free = {"free": [{"start": at(9).isoformat(), "end": at(10).isoformat()}]}
    assert (await client.post(f"/api/connect/inbox/{item['id']}/reply", json=free, headers=alice_pa)).status_code == 404
    res = await client.post(f"/api/connect/decisions/{question['id']}/answer", json={"answer": "yes"},
                            headers=alice_pa)
    assert res.status_code == 404
    assert (await client.get("/api/connect/channels", headers=alice_pa)).json() == []
    assert (await client.get(f"/api/connect/channels/{room['id']}", headers=alice_pa)).status_code == 404
    res = await client.post(f"/api/connect/channels/{room['id']}/messages", json={"text": "hi"}, headers=alice_pa)
    assert res.status_code == 404
    assert (await client.get("/api/connect/tasks/matching", headers=alice_pa)).json()["offers"] == []
    # There is no route at all that returns a calendar, and the owner-only one does not take a token.
    assert (await client.get(f"/api/pa/calendar/{ben['id']}", headers=alice_pa)).status_code == 401

    # Ben's own assistant does see his request and his question, still pending and untouched.
    mine = (await client.get("/api/connect/inbox", headers=ben_pa)).json()
    assert [(i["op"], i["status"]) for i in mine] == [("get_availability", "pending"), ("message", "pending")]
    assert mine[1]["params"]["decision_id"] == question["id"] and mine[1]["params"]["options"] == ["yes", "no"]
    assert [c["id"] for c in (await client.get("/api/connect/channels", headers=ben_pa)).json()] == [room["id"]]


# ---- inbox ------------------------------------------------------------------------------------------


async def test_inbox_long_poll_wakes_on_a_new_request_and_reply_reaches_the_waiter(client):
    from app.modules.connect import inbox

    ben = (await trio(client))[1]
    pa = await connect(client, ben, "dots")

    started = time.monotonic()
    assert (await client.get("/api/connect/inbox", headers=pa)).json() == []  # no wait: answers at once
    assert (await client.get("/api/connect/inbox", params={"wait": 0.2}, headers=pa)).json() == []
    assert 0.2 <= time.monotonic() - started < 1.5
    assert (await client.get("/api/connect/inbox", params={"wait": -1}, headers=pa)).status_code == 422

    started = time.monotonic()
    poll = asyncio.create_task(client.get("/api/connect/inbox", params={"wait": 20}, headers=pa))
    await asyncio.sleep(0.1)
    assert not poll.done()
    item = await enqueue_availability(ben)
    got = (await asyncio.wait_for(poll, 2)).json()
    assert time.monotonic() - started < 2  # woken by the request, not by the 20 s running out
    assert [i["id"] for i in got] == [item["id"]] and got[0]["seq"] == item["seq"] >= 1
    assert got[0]["params"]["window_start"] == at(0).isoformat().replace("+00:00", "Z")
    assert "free" in got[0]["reply_format"]

    waiter = asyncio.create_task(inbox.wait(item["id"], 5))
    await asyncio.sleep(0.05)
    body = [{"start": "2027-01-11T10:00:00+01:00", "end": "2027-01-11T12:00:00+01:00"}]  # a bare list is fine
    answered = await client.post(f"/api/connect/inbox/{item['id']}/reply", json=body, headers=pa)
    assert answered.status_code == 200 and answered.json()["status"] == "answered"
    assert await waiter == {"free": [{"start": "2027-01-11T10:00:00+01:00", "end": "2027-01-11T12:00:00+01:00"}]}

    # Sequence numbers only grow, `after` skips what was seen, and answered requests are gone.
    second = await enqueue_availability(ben)
    assert second["seq"] > item["seq"]
    assert [i["id"] for i in (await client.get("/api/connect/inbox", headers=pa)).json()] == [second["id"]]
    assert (await client.get("/api/connect/inbox", params={"after": second["seq"]}, headers=pa)).json() == []
    assert (await client.post(f"/api/connect/inbox/{item['id']}/reply", json=body, headers=pa)).status_code == 409

    # Nobody answers the second one: the waiter gives up, the request expires, a late reply is refused.
    assert await inbox.wait(second["id"], 0.05) is None
    late = await client.post(f"/api/connect/inbox/{second['id']}/reply", json=body, headers=pa)
    assert late.status_code == 409 and "expired" in late.json()["detail"]
    assert (await client.get("/api/connect/inbox", headers=pa)).json() == []


async def test_availability_reply_takes_free_intervals_and_nothing_else(client):
    ben = (await trio(client))[1]
    pa = await connect(client, ben, "dots")
    item = await enqueue_availability(ben)
    url = f"/api/connect/inbox/{item['id']}/reply"
    slot = {"start": at(9).isoformat(), "end": at(10).isoformat()}
    rejected = [
        {"free": [{**slot, "title": "SECRET acquisition talks"}]},  # event details inside an interval
        {"free": [slot], "busy": [{**slot, "title": "Dentist"}]},  # or next to the list
        {"free": [slot], "note": "busy with Globex until 9"},
        [{**slot, "attendees": ["Hank Scorpio"]}],
        {"free": [{"start": "2027-01-11T09:00:00", "end": "2027-01-11T10:00:00"}]},  # no UTC offset
        {"free": [{"start": slot["end"], "end": slot["start"]}]},  # backwards
        {"free": "mornings"},
        {"slots": [slot]},
        "free all day",
    ]
    for body in rejected:
        res = await client.post(url, json=body, headers=pa)
        assert res.status_code == 422, body
        assert "free" in res.json()["detail"]["expected"]
        assert "SECRET" not in res.text and "Hank" not in res.text and "Globex" not in res.text  # not echoed
    assert (await client.get("/api/connect/inbox", headers=pa)).json()[0]["status"] == "pending"  # nothing stored
    assert (await client.post(url, json={"free": [slot]}, headers=pa)).status_code == 200

    from app.modules.connect import schemas

    for model in schemas.REPLIES.values():  # every reply shape is closed
        assert model.model_config["extra"] == "forbid"
    assert set(schemas.FreeInterval.model_fields) == {"start", "end"}
    assert set(schemas.AvailabilityReply.model_fields) == {"free"}


# ---- meetings ---------------------------------------------------------------------------------------


async def test_brokered_meeting_with_builtin_dots_and_silent_grok(client, monkeypatch):
    """Alice: built-in PA. Ben: a dot that answers over HTTP. Chloe: a Grok Bot that never shows up."""
    from app.core.db import SessionLocal
    from app.core.models import AgentNode
    from app.modules.pa import adapters

    nudges = []

    async def nudge(url, key, payload):
        nudges.append((url, key, payload))

    monkeypatch.setattr(adapters, "post_nudge", nudge)
    alice, ben, chloe = users = await trio(client)
    ben_pa = await connect(client, ben, "dots")
    await connect(client, chloe, "grok", webhook_url="https://grok.example/hook", webhook_key="k-123")
    # In the workspace Ben looks free all day; only his dot knows he is not free before 15:00 UTC.
    dot = ExternalPA(client, ben_pa, free=[(at(15), at(16, 30))])

    meeting = await start_meeting(client, users)
    done = await finished(meeting)
    await asyncio.sleep(0.1)  # let the dot read the closing notice
    seen = await dot.stop()

    assert done["status"] == "scheduled"
    assert (done["slot_start"], done["slot_end"]) == (at(15).isoformat(), at(15, 45).isoformat())
    assert seen == ["get_availability", "propose", "confirm", "notify"]
    availability = dot.seen[0]["params"]
    assert availability["meeting_id"] == meeting["id"] and availability["duration_minutes"] == 45
    assert dot.seen[1]["params"]["title"] == "Prep meeting" and dot.seen[1]["params"]["organizer"] == "Alice"

    log = [(e["from"], e["kind"], e["text"]) for e in done["log"]]
    notes = [text for sender, kind, text in log if kind == "note"]
    missed = "Chloe's Grok Bot did not answer within 0.4 s, so the workspace calendar answers for Chloe in this request."
    assert notes == [missed] and ("Chloe's PA", "note", missed) in log
    assert ("Ben's PA", "availability", "Ben is free: Mon 11 Jan 16:00–17:30 CET.") in log
    assert {kind for _, kind, _ in log} >= {"request", "availability", "proposal", "reply", "confirm", "summary"}
    for user in users:  # the workspace's own calendars all hold the meeting, whoever answered
        assert [e["start"] for e in await calendar(client, user)] == [at(15).isoformat()]

    # Chloe's Grok Bot was nudged for everything that was queued for it.
    assert [(url, key, payload["op"]) for url, key, payload in nudges] == [
        ("https://grok.example/hook", "k-123", "get_availability"), ("https://grok.example/hook", "k-123", "confirm"),
        ("https://grok.example/hook", "k-123", "notify")]
    assert all(set(payload) == {"request_id", "op"} for _, _, payload in nudges)
    # What Chloe's bot missed is no longer asked for; the booking and the notice still wait for it.
    chloe_pa = {"Authorization": (await connect(client, chloe))["Authorization"]}
    assert [i["op"] for i in (await client.get("/api/connect/inbox", headers=chloe_pa)).json()] == ["confirm", "notify"]

    async with SessionLocal() as session:
        nodes = [n for n in (await session.scalars(select(AgentNode))).all()
                 if (n.meta or {}).get("meeting_id") == meeting["id"]]
    by_owner = {n.owner_user_id: n for n in nodes if n.parent_id}
    assert {uid: n.source for uid, n in by_owner.items()} == {alice["id"]: "pa", ben["id"]: "dots",
                                                              chloe["id"]: "grok"}
    assert all(n.status == "done" for n in by_owner.values()) and not by_owner[ben["id"]].meta["stub"]


async def test_a_failing_nudge_is_logged_and_never_raises(caplog):
    from app.modules.pa import adapters

    await adapters.post_nudge("http://127.0.0.1:1/hook", "k", {"request_id": "r1", "op": "propose"})  # refused
    await adapters.post_nudge("file:///etc/passwd", "k", {"request_id": "r2", "op": "propose"})  # not http(s)
    assert [r.levelname for r in caplog.records if "nudge" in r.message] == ["WARNING", "WARNING"]


async def test_dot_can_decline_and_the_meeting_moves_on(client):
    alice, ben, _ = await trio(client)
    dot = ExternalPA(client, await connect(client, ben, "dots"), free=[(at(9), at(17))], accept=False)
    done = await finished(await start_meeting(client, [alice, ben], window_end=at(10).isoformat()))
    await dot.stop()
    assert done["status"] == "failed" and "Ben is not free at that time any more." in [e["text"] for e in done["log"]]
    assert await calendar(client, ben) == []


async def test_external_pa_without_a_token_answers_locally_at_once(client):
    alice, ben, _ = await trio(client)
    await client.patch(f"/api/users/{ben['id']}", json={"pa_kind": "dots"})
    started = time.monotonic()
    done = await finished(await start_meeting(client, [alice, ben]))
    assert done["status"] == "scheduled" and time.monotonic() - started < 0.4  # nobody was waited for
    assert [e["text"] for e in done["log"] if e["kind"] == "note"] == [
        "Ben has no dot connected yet, so the workspace calendar answers for Ben."]


# ---- rooms ------------------------------------------------------------------------------------------


async def test_outside_pa_reads_and_posts_in_its_owners_rooms(client):
    from app.modules.pa import room

    alice, ben, chloe = await trio(client)
    ben_pa = await connect(client, ben, "dots")
    opened = (await client.post("/api/pa/channels", json={"title": "Sync", "topic": "Find time this week",
                                                          "participant_ids": [alice["id"], ben["id"]]})).json()

    rooms = (await client.get("/api/connect/channels", headers=ben_pa)).json()
    assert [(r["id"], r["status"]) for r in rooms] == [(opened["id"], "open")]
    read = (await client.get(f"/api/connect/channels/{opened['id']}", headers=ben_pa)).json()
    assert [(m["seq"], m["from"]) for m in read["messages"]] == [(1, "Manager")] and read["topic"] == "Find time this week"
    assert {p["name"] for p in read["participants"]} == {"Alice", "Ben"}

    posted = await client.post(f"/api/connect/channels/{opened['id']}/messages",
                               json={"text": "Ben is free Tuesday after 14:00."}, headers=ben_pa)
    assert posted.status_code == 200
    assert (posted.json()["from_kind"], posted.json()["from_user_id"]) == ("pa", ben["id"])
    newer = (await client.get(f"/api/connect/channels/{opened['id']}", params={"after": 1}, headers=ben_pa)).json()
    assert [(m["from"], m["mine"], m["text"]) for m in newer["messages"]] == [
        ("Ben's PA", True, "Ben is free Tuesday after 14:00.")]
    # The humans see it in the room like any other PA message.
    seen = (await client.get(f"/api/pa/channels/{opened['id']}")).json()["messages"][-1]
    assert seen["from_kind"] == "pa" and seen["text"] == "Ben is free Tuesday after 14:00."

    # When the room asks every PA for free time, Ben's dot answers through its inbox and that is what is posted.
    dot = ExternalPA(client, ben_pa, free=[(at(15), at(16))])
    people = {u["id"]: await user_row(u) for u in (alice, ben)}
    options = await room.check_availability(opened, people, at(0), at(0, day=1), 30, "UTC")
    assert await dot.stop() == ["get_availability"]
    assert [c.start for c in options] == [at(15), at(15, 30)]
    texts = [m["text"] for m in (await client.get(f"/api/pa/channels/{opened['id']}")).json()["messages"]]
    assert "Ben is free: Mon 11 Jan 15:00–16:00 UTC." in texts

    # Chloe is not in this room, so neither is her assistant; and a resolved room takes no more posts.
    chloe_pa = await connect(client, chloe, "grok")
    assert (await client.get(f"/api/connect/channels/{opened['id']}", headers=chloe_pa)).status_code == 404
    from app.modules.pa import channels

    await channels.resolve(opened["id"], "Tuesday it is.")
    res = await client.post(f"/api/connect/channels/{opened['id']}/messages", json={"text": "ok"}, headers=ben_pa)
    assert res.status_code == 409


# ---- manager ----------------------------------------------------------------------------------------


async def test_outside_pa_asks_the_manager_for_a_meeting(client, monkeypatch):
    from app.modules.pa import chat, llm, service

    alice, ben, chloe = await trio(client)
    ben_pa = await connect(client, ben, "dots")
    offline_reply = (await client.post("/api/connect/manager/chat", json={"message": "hi"}, headers=ben_pa)).json()
    assert "cannot reach its model" in offline_reply["reply"] and offline_reply["meeting_ids"] == []

    calls = []
    script = [
        SimpleNamespace(stop_reason="tool_use", content=[SimpleNamespace(
            type="tool_use", id="tu_1", name="request_meeting", input={
                "title": "Planning", "duration_minutes": 45, "participant_ids": [alice["id"], chloe["id"]],
                "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat()})]),
        SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text="It is being arranged.")]),
    ]

    class FakeMessages:
        async def create(self, **kwargs):
            calls.append(kwargs)
            return script[len(calls) - 1]

    async def none(*args, **kwargs):
        return None

    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(chat, "anthropic_client", lambda: SimpleNamespace(messages=FakeMessages()))
    monkeypatch.setattr(llm, "ask_json", none)
    monkeypatch.setattr(llm, "ask_text", none)
    dot = ExternalPA(client, ben_pa, free=[(at(15), at(16, 30))])

    res = await client.post("/api/connect/manager/chat", headers=ben_pa,
                            json={"message": "My owner needs 45 minutes with Alice and Chloe on Monday"})
    body = res.json()
    assert body["reply"] == "It is being arranged." and body["tools_used"] == ["request_meeting"]
    assert "central manager" in calls[0]["system"] and "Ben" in calls[0]["system"] and alice["id"] in calls[0]["system"]
    assert [tool["name"] for tool in calls[0]["tools"]] == ["request_meeting", "list_my_pending_decisions"]  # no calendar
    done = await asyncio.wait_for(service.wait(body["meeting_ids"][0]), 10)
    await dot.stop()
    assert done["status"] == "scheduled" and done["organizer_id"] == ben["id"]
    assert done["participant_ids"] == [ben["id"], alice["id"], chloe["id"]]
    assert done["slot_start"] == at(15).isoformat()  # the dot that asked also answered for Ben


# ---- board, decisions, agent tree -------------------------------------------------------------------


async def test_board_watcher_and_task_offer(client):
    alice, ben, chloe = await trio(client)
    await client.patch(f"/api/users/{ben['id']}", json={"expertise": ["Python", "backend"]})
    ben_pa = await connect(client, ben, "dots")
    alice_pa = await connect(client, alice, "grok")
    project = (await client.post("/api/projects", json={"name": "Northwind"})).json()

    async def task(title, skills, **extra):
        res = await client.post(f"/api/projects/{project['id']}/tasks",
                                json={"title": title, "required_expertise": skills, **extra})
        assert res.status_code == 200, res.text
        return res.json()

    api = await task("Build the API", ["python"])
    await task("Draw the logo", ["design"])
    await task("Already taken", ["python"], assignee_id=chloe["id"])
    offered = (await client.post(f"/api/tasks/{api['id']}/offer", json={"user_id": ben["id"]})).json()

    board = (await client.get("/api/connect/tasks/matching", headers=ben_pa)).json()
    assert [(t["title"], t["matching_expertise"]) for t in board["matching"]] == [("Build the API", ["python"])]
    assert [(o["decision_id"], o["task"]["title"]) for o in board["offers"]] == [
        (offered["decision"]["id"], "Build the API")]
    assert (await client.get("/api/connect/tasks/matching", headers=alice_pa)).json() == {
        "expertise": [], "matching": [], "offers": []}

    # The offer is also in the inbox as a question to relay; the dot sends back what Ben said.
    [item] = (await client.get("/api/connect/inbox", headers=ben_pa)).json()
    assert item["op"] == "task_offer" and item["params"]["decision_id"] == offered["decision"]["id"]
    bad = await client.post(f"/api/connect/inbox/{item['id']}/reply", json={"answer": "accept", "why": "x"},
                            headers=ben_pa)
    assert bad.status_code == 422
    assert (await client.post(f"/api/connect/inbox/{item['id']}/reply", json={"answer": "accept"},
                              headers=ben_pa)).status_code == 200
    decision = (await client.get("/api/decisions", params={"user_id": ben["id"]})).json()[0]
    assert (decision["status"], decision["answer"], decision["answered_via"]) == ("answered", "accept", "dots")
    for _ in range(100):  # the board reacts to the answer in the background
        tasks = (await client.get(f"/api/projects/{project['id']}/tasks")).json()
        if next(t for t in tasks if t["id"] == api["id"])["assignee_id"]:
            break
        await asyncio.sleep(0.01)
    assert next(t for t in tasks if t["id"] == api["id"])["assignee_id"] == ben["id"]

    # The direct route does the same for a question answered in the app in the meantime: 409, not a second answer.
    logo = (await client.post(f"/api/tasks/{tasks[1]['id']}/offer", json={"user_id": ben["id"]})).json()["decision"]
    res = await client.post(f"/api/connect/decisions/{logo['id']}/answer", json={"answer": "delegate"}, headers=ben_pa)
    assert res.status_code == 200 and res.json()["answered_via"] == "dots"
    res = await client.post(f"/api/connect/decisions/{logo['id']}/answer", json={"answer": "accept"}, headers=ben_pa)
    assert res.status_code == 409



async def test_reported_sub_agents_join_the_tree_under_their_owners_pa(client):
    from app.core.db import SessionLocal
    from app.core.models import AgentNode

    alice, ben, _ = await trio(client)
    ben_pa, alice_pa = await connect(client, ben, "dots"), await connect(client, alice, "grok")
    # Sub-agents the dot reports land in the tree under Ben's dot, whatever source or owner it claims.
    reported = await client.post("/api/connect/agents", headers=ben_pa, json={
        "external_id": "researcher-1", "name": "Calendar reader", "status": "running", "summary": "Reading"})
    assert reported.status_code == 200, reported.text
    child = await client.post("/api/connect/agents", headers=ben_pa, json={
        "external_id": "researcher-2", "parent_external_id": "researcher-1", "name": "Helper", "status": "done"})
    await client.post("/api/connect/agents", headers=alice_pa, json={
        "external_id": "researcher-1", "name": "Alice's own", "status": "failed"})  # same id, other owner
    bad = await client.post("/api/connect/agents", headers=ben_pa, json={
        "external_id": "x", "name": "x", "status": "dancing"})
    assert bad.status_code == 422
    async with SessionLocal() as session:
        nodes = {n.id: n for n in (await session.scalars(select(AgentNode))).all()}
    node, sub = nodes[reported.json()["id"]], nodes[child.json()["id"]]
    assert (node.source, node.owner_user_id, node.status, node.name) == ("dots", ben["id"], "running", "Calendar reader")
    assert nodes[node.parent_id].name == "Ben's dot" and nodes[node.parent_id].source == "dots"
    assert sub.parent_id == node.id and sub.owner_user_id == ben["id"]
    assert sorted(n.source for n in nodes.values() if "researcher-1" in (n.external_id or "")) == ["dots", "grok"]


async def test_a_reported_agent_joins_the_run_of_its_task(client):
    from app.core.agent_tree import upsert_node
    from app.core.db import SessionLocal
    from app.modules.execution.models import ExecutionRun

    _, ben, _ = await trio(client)
    ben_pa = await connect(client, ben, "dots")
    project = (await client.post("/api/projects", json={"name": "Shop"})).json()
    task = (await client.post(f"/api/projects/{project['id']}/tasks", json={"title": "Landing page"})).json()
    lead = await upsert_node(source="docker", name="Lead", status="running", task_id=task["id"],
                             project_id=project["id"])
    async with SessionLocal() as session:
        session.add(ExecutionRun(task_id=task["id"], project_id=project["id"], user_id=ben["id"],
                                 status="running", root_node_id=lead["id"]))
        await session.commit()

    body = {"external_id": "writer", "name": "Copy writer", "status": "running", "task_id": task["id"]}
    first = (await client.post("/api/connect/agents", headers=ben_pa, json=body)).json()
    assert first["parent_id"] == lead["id"] and first["source"] == "dots" and first["owner_user_id"] == ben["id"]
    again = (await client.post("/api/connect/agents", headers=ben_pa, json={**body, "summary": "Drafting"})).json()
    assert again["id"] == first["id"] and again["parent_id"] == lead["id"]
    tree = (await client.get(f"/api/tasks/{task['id']}/tree")).json()["nodes"]
    assert {n["name"]: n["depth"] for n in tree} == {"Lead": 0, "Copy writer": 1}


# ---- instructions -----------------------------------------------------------------------------------


async def test_setup_instructions_for_the_owner(client):
    from app.core.config import settings

    ben = (await trio(client))[1]
    assert (await client.get("/api/connect/instructions")).status_code == 401
    await client.patch(f"/api/users/{ben['id']}", json={"pa_kind": "grok"})
    body = (await client.get("/api/connect/instructions", headers={"X-User-Id": ben["id"]})).json()
    base = settings.public_base_url.rstrip("/")
    assert body["kind"] == "grok" and body["product"] == "Grok Bot" and body["token"]["active"] is False
    assert body["base_url"] == base and body["mcp_url"] == f"{base}/mcp"
    for text in (body["http"], body["mcp"]):
        assert "Ben" in text and body["token_placeholder"] in text and "free time only" in text
        assert "Authorization: Bearer" in text and f"{base}/mcp" in text and "webhook" in text
    assert f"{base}/api/connect/inbox?after=<seq>&wait=25" in body["http"] and "/reply" in body["http"]
    assert "check_inbox" in body["mcp"] and "reply_availability" in body["mcp"]
    dots = (await client.get("/api/connect/instructions", params={"kind": "dots"},
                             headers={"X-User-Id": ben["id"]})).json()
    assert dots["product"] == "dot" and "scheduled task" in dots["http"] and "webhook" not in dots["http"]


# ---- the door ---------------------------------------------------------------------------------------


async def test_every_external_endpoint_requires_a_valid_token(client):
    ben = (await trio(client))[1]
    good = await connect(client, ben, "dots")
    token = good["Authorization"].removeprefix("Bearer ")
    paths = (("GET", "/api/connect/inbox"), ("POST", "/api/connect/inbox/x/reply"),
             ("POST", "/api/connect/manager/chat"), ("GET", "/api/connect/channels"),
             ("GET", "/api/connect/channels/x"), ("POST", "/api/connect/channels/x/messages"),
             ("GET", "/api/connect/tasks/matching"), ("POST", "/api/connect/decisions/x/answer"),
             ("POST", "/api/connect/agents"), ("POST", "/mcp"), ("GET", "/mcp"))
    for bad in ({}, {"Authorization": "Bearer wsp_nope"}, {"Authorization": token}, {"X-User-Id": ben["id"]}):
        for method, path in paths:
            assert (await client.request(method, path, headers=bad, json={})).status_code == 401, (bad, path)
    assert (await client.get("/api/connect/inbox", headers=good)).status_code == 200
    await client.post("/api/connect/token", headers={"X-User-Id": ben["id"]})  # rotated: the old token is dead
    for method, path in paths:
        assert (await client.request(method, path, headers=good, json={})).status_code == 401, path
