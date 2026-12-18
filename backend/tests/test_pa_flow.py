# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
import asyncio
from datetime import datetime
from types import SimpleNamespace

from sqlalchemy import select
from test_pa_support import (  # noqa: F401  (client and offline are fixtures)
    add_event,
    answer,
    at,
    calendar,
    client,
    finished,
    make_project,
    make_user,
    offline,
    pending_decision,
    start_meeting,
    trio,
)


async def nodes_for(meeting_id: str) -> list:
    from app.core.db import SessionLocal
    from app.core.models import AgentNode

    async with SessionLocal() as session:
        rows = (await session.scalars(select(AgentNode).where(AgentNode.source == "pa"))).all()
    return [n for n in rows if (n.meta or {}).get("meeting_id") == meeting_id]


async def test_three_users_schedule_end_to_end(client):
    users = await trio(client)
    project_id = await make_project()
    await add_event(client, users[0], "Board call", at(14), at(14, 30))  # Alice busy for the first common slot
    meeting = await start_meeting(client, users, project_id=project_id)
    assert meeting["status"] == "collecting" and meeting["log"] == []  # returned before the work is done

    done = await finished(meeting)
    assert done["status"] == "scheduled"
    assert (done["slot_start"], done["slot_end"]) == (at(14, 30).isoformat(), at(15, 15).isoformat())
    assert {e["kind"] for e in done["log"]} >= {"request", "availability", "proposal", "reply", "confirm", "summary"}
    assert all(set(e) >= {"from", "to", "text", "at"} for e in done["log"])

    # Each statement also travels in typed form, so the UI can draw free ranges without parsing sentences.
    data = {kind: [e["data"] for e in done["log"] if e["kind"] == kind and "data" in e] for kind in
            ("availability", "proposal", "reply", "confirm")}
    assert sorted(d["user_id"] for d in data["availability"]) == sorted(u["id"] for u in users)
    for entry in data["availability"]:
        assert entry["slots"] and all(set(slot) == {"start", "end", "preferred"} for slot in entry["slots"])
    alice = next(d for d in data["availability"] if d["user_id"] == users[0]["id"])
    assert all(not (datetime.fromisoformat(slot["start"]) < at(14, 30) and datetime.fromisoformat(slot["end"]) > at(14))
               for slot in alice["slots"])  # her busy half hour is simply absent
    booked_slot = {"start": at(14, 30).isoformat(), "end": at(15, 15).isoformat()}
    assert data["proposal"] == [{"slot": booked_slot}] and data["confirm"] == [{"slot": booked_slot}]
    assert sorted((d["user_id"], d["accepted"], d["decided_by"]) for d in data["reply"]) == sorted(
        (u["id"], True, "pa") for u in users)
    assert all(set(e.get("data", {})) <= {"user_id", "slots", "slot", "accepted", "decided_by"} for e in done["log"])
    assert (await client.get(f"/api/pa/meetings/{meeting['id']}")).json() == done
    assert [m["id"] for m in (await client.get("/api/pa/meetings", params={"project_id": project_id})).json()] == [
        meeting["id"]
    ]

    for user in users:  # every PA wrote the event into its own owner's calendar
        booked = [e for e in await calendar(client, user) if e["meeting_id"] == meeting["id"]]
        assert [(e["title"], e["start"]) for e in booked] == [("Prep meeting", at(14, 30).isoformat())]

    memory = (await client.get(f"/api/projects/{project_id}/memory")).json()
    assert len(memory) == 1 and memory[0]["kind"] == "meeting" and "Prep meeting" in memory[0]["text"]
    assert set(memory[0]) >= {"id", "kind", "text", "created_at"}

    nodes = await nodes_for(meeting["id"])
    manager = next(n for n in nodes if n.parent_id is None)
    assert manager.name == "Temporary manager" and manager.status == "done" and manager.goal and manager.summary
    pas = [n for n in nodes if n.parent_id == manager.id]
    assert sorted(n.owner_user_id for n in pas) == sorted(u["id"] for u in users)
    assert all(n.status == "done" and "calendar" in n.summary for n in pas)
    # Inside everyone's working hours, so nobody had to be asked.
    assert (await client.get("/api/decisions")).json() == []


async def test_meeting_updates_are_published_live(client):
    from app.core import events

    users = await trio(client)
    stream = events.subscribe([f"user:{users[2]['id']}"])
    first = asyncio.ensure_future(anext(stream))
    await asyncio.sleep(0)
    done = await finished(await start_meeting(client, users))
    seen = [await first]
    for _ in range(len(done["log"])):
        seen.append(await anext(stream))
    await stream.aclose()
    updates = [e["data"] for e in seen if e["type"] == "meeting.updated"]
    assert len(updates) >= 6 and [len(u["log"]) for u in updates] == sorted(len(u["log"]) for u in updates)


async def test_decline_falls_through_to_next_slot(client):
    users = await trio(client)
    await client.patch(f"/api/users/{users[1]['id']}", json={"pa_config": {"always_ask": True}})
    meeting = await start_meeting(client, users)

    first = await pending_decision(client, users[1])
    assert first["kind"] == "meeting_confirm" and first["options"] == ["confirm", "decline"]
    assert first["context"]["meeting_id"] == meeting["id"] and first["context"]["slot_start"] == at(14).isoformat()
    # While it is being confirmed, the meeting carries the slot on the table, so calendars can show a hold.
    held = (await client.get(f"/api/pa/meetings/{meeting['id']}")).json()
    assert (held["status"], held["slot_start"], held["slot_end"]) == ("confirming", at(14).isoformat(), at(14, 45).isoformat())
    await answer(client, first, "decline")

    second = await pending_decision(client, users[1], seen=(first["id"],))
    assert second["context"]["slot_start"] == at(15).isoformat()  # 14:30 overlaps the refused slot, so skipped
    assert (await client.get(f"/api/pa/meetings/{meeting['id']}")).json()["slot_start"] == at(15).isoformat()
    await answer(client, second, "confirm")

    done = await finished(meeting)
    assert done["status"] == "scheduled" and done["slot_start"] == at(15).isoformat()
    texts = " | ".join(e["text"] for e in done["log"])
    assert "Ben declined this slot" in texts and "Proposal 2" in texts and "Ben confirmed personally" in texts
    for user in users:
        assert [e["start"] for e in await calendar(client, user)] == [at(15).isoformat()]


async def test_no_common_slot_fails(client):
    users = await trio(client)
    project_id = await make_project()
    await add_event(client, users[2], "Offsite", at(0), at(0, day=1))  # Chloe is out all day
    done = await finished(await start_meeting(client, users, project_id=project_id))
    assert done["status"] == "failed" and done["slot_start"] is None
    assert "no common free slot" in done["summary"]
    assert [len(await calendar(client, u)) for u in users] == [0, 0, 1]  # nothing was booked
    memory = (await client.get(f"/api/projects/{project_id}/memory")).json()
    assert [m["kind"] for m in memory] == ["meeting_failed"]
    assert {n.status for n in await nodes_for(done["id"]) if n.parent_id is None} == {"failed"}


async def test_outside_working_hours_asks_the_human(client):
    alice = await make_user(client, "Alice", "Europe/Vienna")
    kenji = await make_user(client, "Kenji", "Asia/Tokyo")
    meeting = await start_meeting(client, [alice, kenji], duration_minutes=30)
    decision = await pending_decision(client, alice)  # 07:00 in Vienna: early for Alice, fine for Kenji
    assert decision["kind"] == "meeting_confirm" and "outside your working hours" in decision["question"]
    assert (await client.get("/api/decisions", params={"user_id": kenji["id"]})).json() == []
    await answer(client, decision, "confirm")
    done = await finished(meeting)
    assert done["status"] == "scheduled" and done["slot_start"] == at(6).isoformat()


async def test_unanswered_confirmation_counts_as_decline(client, monkeypatch):
    from app.modules.pa import adapters

    monkeypatch.setattr(adapters, "CONFIRM_TIMEOUT", 0.05)
    alice = await make_user(client, "Alice", "Europe/Vienna", pa_config={"always_ask": True})
    ben = await make_user(client, "Ben", "Europe/London")
    done = await finished(await start_meeting(client, [alice, ben], window_end=at(11).isoformat()))
    assert done["status"] == "failed" and "did not answer in time" in " ".join(e["text"] for e in done["log"])
    assert done["slot_start"] is None and done["slot_end"] is None  # the hold is gone with the proposal
    assert {d["status"] for d in (await client.get("/api/decisions")).json()} == {"expired"}


async def test_calendar_is_owner_only(client):
    alice, ben = (await trio(client))[:2]
    await add_event(client, alice, "Dentist", at(9), at(10))
    assert [e["title"] for e in await calendar(client, alice)] == ["Dentist"]
    url = f"/api/pa/calendar/{alice['id']}"
    assert (await client.get(url, headers={"X-User-Id": ben["id"]})).status_code == 403
    assert (await client.get(url)).status_code == 401
    body = {"title": "x", "start": at(9).isoformat(), "end": at(10).isoformat()}
    assert (await client.post(f"{url}/events", json=body, headers={"X-User-Id": ben["id"]})).status_code == 403


async def test_calendar_events_can_be_edited_and_deleted_by_their_owner(client):
    users = await trio(client)
    alice, ben = users[:2]
    mine, other = {"X-User-Id": alice["id"]}, {"X-User-Id": ben["id"]}
    event = await add_event(client, alice, "Dentist", at(9), at(10), notes="bring x-rays")
    url = f"/api/pa/calendar/{alice['id']}/events/{event['id']}"

    moved = await client.patch(url, json={"title": "Dentist (moved)", "start": at(11).isoformat(),
                                          "end": at(12).isoformat()}, headers=mine)
    assert moved.status_code == 200, moved.text
    assert moved.json() == {**event, "title": "Dentist (moved)", "start": at(11).isoformat(),
                            "end": at(12).isoformat()}  # notes and the rest are untouched
    assert (await client.patch(url, json={"notes": ""}, headers=mine)).json()["notes"] == ""
    assert [(e["title"], e["start"]) for e in await calendar(client, alice)] == [("Dentist (moved)", at(11).isoformat())]

    assert (await client.patch(url, json={"end": at(10).isoformat()}, headers=mine)).status_code == 422
    assert (await client.patch(url, json={"title": ""}, headers=mine)).status_code == 422
    assert (await client.patch(url, json={"title": "x"}, headers=other)).status_code == 403
    assert (await client.delete(url, headers=other)).status_code == 403
    assert (await client.patch(url, json={"title": "x"})).status_code == 401
    # Ben cannot reach it through his own calendar either.
    foreign = f"/api/pa/calendar/{ben['id']}/events/{event['id']}"
    assert (await client.patch(foreign, json={"title": "x"}, headers=other)).status_code == 404
    assert (await client.delete(foreign, headers=other)).status_code == 404

    # An event a scheduled meeting wrote follows the meeting: neither edited nor deleted here.
    done = await finished(await start_meeting(client, users))
    booked = next(e for e in await calendar(client, alice) if e["meeting_id"] == done["id"])
    locked = f"/api/pa/calendar/{alice['id']}/events/{booked['id']}"
    assert (await client.patch(locked, json={"title": "x"}, headers=mine)).status_code == 409
    assert (await client.delete(locked, headers=mine)).status_code == 409
    assert booked in await calendar(client, alice)

    assert (await client.delete(url, headers=mine)).json() == {"ok": True}
    assert (await client.delete(url, headers=mine)).status_code == 404
    assert [e["id"] for e in await calendar(client, alice)] == [booked["id"]]


async def test_no_slot_is_proposed_in_the_past(client, monkeypatch):
    from app.modules.pa import service

    users = await trio(client)  # all three are in working hours 14:00-16:00 UTC
    # The window starts at midnight, but it is already 14:10: the search starts at the next half hour.
    monkeypatch.setattr(service, "current_time", lambda: at(14, 10))
    done = await finished(await start_meeting(client, users))
    assert done["status"] == "scheduled"
    assert done["window_start"] == at(14, 30).isoformat() and done["slot_start"] == at(14, 30).isoformat()
    assert all(datetime.fromisoformat(slot["start"]) >= at(14, 30)
               for e in done["log"] if e["kind"] == "availability" for slot in e["data"]["slots"])

    # A window that is over, or has less than the grid step left, is refused.
    monkeypatch.setattr(service, "current_time", lambda: at(1, 5, day=1))
    over = {"title": "x", "duration_minutes": 30, "participant_ids": [users[0]["id"]],
            "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat()}
    res = await client.post("/api/pa/meetings", json=over)
    assert res.status_code == 422 and "already over" in res.json()["detail"]
    assert (await client.post("/api/pa/meetings", json={**over, "window_end": at(1, 20, day=1).isoformat()})
            ).status_code == 422
    assert (await client.post("/api/pa/meetings", json={**over, "window_end": at(3, day=1).isoformat()})
            ).status_code == 200


async def test_bad_requests(client):
    users = await trio(client)
    base = {"title": "x", "duration_minutes": 30, "participant_ids": [users[0]["id"]],
            "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat()}
    post = lambda **over: client.post("/api/pa/meetings", json={**base, **over})
    assert (await post(participant_ids=["nope"])).status_code == 404
    assert (await post(window_end=at(0).isoformat())).status_code == 422
    assert (await post(mode="telepathy")).status_code == 422
    assert (await post(project_id="nope")).status_code == 404
    assert (await client.get("/api/pa/meetings/nope")).status_code == 404


async def test_adapter_is_chosen_by_pa_kind(client):
    from app.core.models import User
    from app.modules.pa import adapters

    assert type(adapters.adapter_for(User(name="a", email="a", pa_kind="builtin"))) is adapters.BuiltinAdapter
    for kind, cls in (("dots", adapters.DotsAdapter), ("grok", adapters.GrokAdapter)):
        adapter = adapters.adapter_for(User(name="a", email="a", pa_kind=kind))
        assert type(adapter) is cls and adapter.stub and adapter.kind == kind
    # A user on an external PA still schedules (the stub answers from the local calendar for now).
    users = await trio(client)
    await client.patch(f"/api/users/{users[1]['id']}", json={"pa_kind": "dots"})
    done = await finished(await start_meeting(client, users))
    assert done["status"] == "scheduled"
    assert any(n.meta.get("stub") and n.meta.get("pa_kind") == "dots" for n in await nodes_for(done["id"]))


async def test_seed_gives_empty_calendars_events(client):
    seeded = (await client.post("/api/pa/seed", json={"demo_users": True})).json()
    assert len(seeded["demo_user_ids"]) == 3 and set(seeded["calendars_seeded"]) == set(seeded["demo_user_ids"])
    assert all(count > 20 for count in seeded["calendars_seeded"].values())
    again = (await client.post("/api/pa/seed", json={"demo_users": True})).json()
    assert again["demo_user_ids"] == seeded["demo_user_ids"] and again["calendars_seeded"] == {}


async def test_pa_chat_runs_tools_and_starts_a_meeting(client, monkeypatch):
    """The chat loop with a scripted model: it looks at the calendar, then requests the meeting."""
    from app.modules.pa import chat, llm, service

    users = await trio(client)
    await add_event(client, users[0], "Customer meeting", at(15, day=3), at(16, day=3))
    calls = []

    def tool(name, **args):
        return SimpleNamespace(type="tool_use", id=f"tu_{len(calls)}", name=name, input=args)

    script = [
        SimpleNamespace(stop_reason="tool_use", content=[
            tool("get_my_calendar", start=at(0).isoformat(), end=at(0, day=5).isoformat()),
            tool("list_my_pending_decisions")]),
        SimpleNamespace(stop_reason="tool_use", content=[tool(
            "request_meeting", title="Prep", duration_minutes=45, participant_ids=[users[1]["id"], users[2]["id"]],
            window_start=at(0).isoformat(), window_end=at(15, day=3).isoformat(), note="before the customer meeting")]),
        SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text="I am arranging it.")]),
    ]

    class FakeMessages:
        async def create(self, **kwargs):
            calls.append({**kwargs, "messages": list(kwargs["messages"])})
            assert "temperature" not in kwargs and "tool_choice" not in kwargs and "thinking" not in kwargs
            return script[len(calls) - 1]

    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(chat, "anthropic_client", lambda: SimpleNamespace(messages=FakeMessages()))
    monkeypatch.setattr(llm, "ask_json", lambda *a, **k: _none())
    monkeypatch.setattr(llm, "ask_text", lambda *a, **k: _none())

    res = await client.post("/api/pa/chat", json={"message": "45 min prep with Ben and Chloe before the customer "
                                                             "meeting"}, headers={"X-User-Id": users[0]["id"]})
    body = res.json()
    assert body["reply"] == "I am arranging it."
    assert body["tools_used"] == ["get_my_calendar", "list_my_pending_decisions", "request_meeting"]
    first_results = calls[1]["messages"][-1]["content"]
    assert "Customer meeting" in first_results[0]["content"] and first_results[1]["content"] == "[]"
    assert users[1]["id"] in calls[0]["system"]  # the team roster lets the PA resolve "Ben" to an id
    done = await service.wait(body["meeting_ids"][0])
    assert done["status"] == "scheduled" and done["organizer_id"] == users[0]["id"]
    assert done["participant_ids"] == [u["id"] for u in users] and done["note"] == "before the customer meeting"
    assert (await client.post("/api/pa/chat", json={"message": "hi"})).status_code == 401


async def _none():
    return None
