# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
import asyncio
from datetime import UTC, datetime, timedelta

from test_pa_support import (  # noqa: F401  (client and offline are fixtures)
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


async def say(client, channel_id: str, user: dict, text: str) -> dict:
    from app.modules.pa import room

    res = await client.post(f"/api/pa/channels/{channel_id}/messages", json={"text": text},
                            headers={"X-User-Id": user["id"]})
    assert res.status_code == 200, res.text
    await room.settle()
    return res.json()


async def test_channel_mode_schedules_in_a_shared_room(client):
    from app.core import events

    users = await trio(client)
    project_id = await make_project()
    stream = events.subscribe([f"project:{project_id}"])
    first = asyncio.ensure_future(anext(stream))  # the subscription starts with the first read
    await asyncio.sleep(0)
    meeting = await start_meeting(client, users, mode="channel", project_id=project_id)
    assert meeting["mode"] == "channel" and meeting["channel_id"]
    done = await finished(meeting)
    assert done["status"] == "scheduled" and done["slot_start"] == at(14).isoformat()

    channel = (await client.get(f"/api/pa/channels/{meeting['channel_id']}")).json()
    assert channel["status"] == "resolved" and channel["summary"] == done["summary"]
    assert channel["participant_ids"] == [u["id"] for u in users] and channel["project_id"] == project_id
    messages = channel["messages"]
    assert all(set(m) >= {"id", "from_kind", "from_user_id", "text", "at"} for m in messages)
    assert messages[0]["from_kind"] == "manager" and "Prep meeting" in messages[0]["text"]  # opens with the goal
    assert [m["from_kind"] for m in messages[-2:]] == ["manager", "manager"]
    assert "Confirmed" in messages[-2]["text"] and messages[-1]["text"] == done["summary"]  # decides, then closes
    by_pa = [m for m in messages if m["from_kind"] == "pa"]
    assert {m["from_user_id"] for m in by_pa} == {u["id"] for u in users}
    assert len(by_pa) == 6  # each PA: its free time, then its answer; nothing else to add
    assert any("is free" in m["text"] and "works 09:00–17:00" in m["text"] for m in by_pa)
    for user in users:
        assert [e["start"] for e in await calendar(client, user)] == [at(14).isoformat()]

    # One memory entry (the meeting's), and the room shows up in listings.
    assert [m["kind"] for m in (await client.get(f"/api/projects/{project_id}/memory")).json()] == ["meeting"]
    listed = (await client.get("/api/pa/channels", params={"project_id": project_id, "user_id": users[1]["id"]})).json()
    assert [c["id"] for c in listed] == [channel["id"]] and "messages" not in listed[0]
    assert (await client.get("/api/pa/channels", params={"user_id": "someone-else"})).json() == []

    seen = [await first] + [await anext(stream) for _ in range(len(messages) + 20)]
    await stream.aclose()
    posted = [e["data"] for e in seen if e["type"] == "channel.message"]
    assert posted and all(e["channel_id"] == channel["id"] for e in posted)
    assert "channel.updated" in {e["type"] for e in seen}


async def test_human_answers_in_the_room(client, monkeypatch):
    from app.modules.pa import manager

    users = await trio(client)
    ben, chloe = users[1], users[2]
    await client.patch(f"/api/users/{ben['id']}", json={"pa_config": {"always_ask": True}})
    heard = []
    choose = manager._choose

    async def spy(req, options, names, declined, remarks):
        heard.append(list(remarks))
        return await choose(req, options, names, declined, remarks)

    monkeypatch.setattr(manager, "_choose", spy)
    meeting = await start_meeting(client, users, mode="channel")
    room_id = meeting["channel_id"]

    first = await pending_decision(client, ben)
    await say(client, room_id, chloe, "Later in the afternoon would suit me better.")  # a remark, not an answer
    assert (await client.get("/api/decisions", params={"status": "pending"})).json()[0]["id"] == first["id"]
    await say(client, room_id, ben, "No, I can't make that one.")
    second = await pending_decision(client, ben, seen=(first["id"],))
    await say(client, room_id, ben, "ok, that works")

    done = await finished(meeting)
    assert done["status"] == "scheduled" and done["slot_start"] == at(15).isoformat()
    answered = (await client.get("/api/decisions", params={"user_id": ben["id"]})).json()
    assert {(d["id"], d["answer"], d["answered_via"]) for d in answered} == {
        (first["id"], "decline", "channel"), (second["id"], "confirm", "channel")}
    # The manager read what the humans said before its second proposal.
    assert heard[0] == [] and heard[1][0] == "Chloe: Later in the afternoon would suit me better."
    messages = (await client.get(f"/api/pa/channels/{room_id}")).json()["messages"]
    texts = [(m["from_kind"], m["text"]) for m in messages]
    assert ("pa", "Ben needs to confirm this one personally. Ben, you can answer here.") in texts
    assert ("pa", "Ben declined this slot.") in texts and ("pa", "Ben confirmed personally.") in texts
    assert [m["from_user_id"] for m in messages if m["from_kind"] == "human"] == [chloe["id"], ben["id"], ben["id"]]


async def test_free_standing_channel(client, monkeypatch):
    from app.modules.pa import llm, room, service

    users = await trio(client)
    project_id = await make_project()
    await add_event(client, users[0], "Board call", at(14), at(15))
    res = await client.post("/api/pa/channels", json={"title": "Kickoff timing", "topic": "Agree when to hold the "
                            "kickoff", "participant_ids": [u["id"] for u in users], "project_id": project_id})
    channel = res.json()
    assert channel["status"] == "open" and channel["messages"][0]["from_kind"] == "manager"
    assert "Agree when to hold the kickoff" in channel["messages"][0]["text"]
    url = f"/api/pa/channels/{channel['id']}"
    outsider = (await client.post("/api/users", json={"name": "Zed", "email": "zed@example.com"})).json()
    assert (await client.post(f"{url}/messages", json={"text": "hi"}, headers={"X-User-Id": outsider["id"]})).status_code == 403
    assert (await client.post(f"{url}/messages", json={"text": "hi"})).status_code == 401
    assert (await client.post("/api/pa/channels", json={"title": "x", "participant_ids": ["nope"]})).status_code == 404

    # Offline the manager has nothing to add, so a human post gets no agent reply.
    await say(client, channel["id"], users[0], "Morning all")
    assert len((await client.get(url)).json()["messages"]) == 2

    # With a (scripted) model the manager keeps things moving: PAs post free time, code finds the overlap.
    script = [
        {"reply": "Let me check Monday.", "action": "check_availability", "title": "", "duration_minutes": 30,
         "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat(), "summary": ""},
        {"reply": "I will book it.", "action": "schedule", "title": "Kickoff", "duration_minutes": 30,
         "window_start": at(0).isoformat(), "window_end": at(0, day=1).isoformat(), "summary": ""},
        {"reply": "", "action": "resolve", "title": "", "duration_minutes": 0, "window_start": "", "window_end": "",
         "summary": "Kickoff agreed for Monday afternoon."},
    ]
    prompts = []

    async def scripted(model, system, prompt, schema, **kwargs):
        if schema is room.REACT_SCHEMA:
            prompts.append(prompt)
            return script[len(prompts) - 1]
        return None

    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(llm, "ask_json", scripted)
    monkeypatch.setattr(llm, "ask_text", lambda *a, **k: scripted(None, None, None, None))

    await say(client, channel["id"], users[1], "When could we all do 30 minutes on Monday?")
    messages = (await client.get(url)).json()["messages"]
    assert [m["from_kind"] for m in messages[-5:]] == ["manager", "pa", "pa", "pa", "manager"]
    assert messages[-1]["text"] == "Everyone is free for 30 min at: Mon 11 Jan 15:00–15:30 GMT; Mon 11 Jan 15:30–16:00 GMT."  # Ben's time zone
    assert "Morning all" in prompts[0] and "Ben: When could we all" in prompts[0]

    await say(client, channel["id"], users[1], "Great, book it.")
    meeting = (await service.list_meetings(project_id))[0]
    done = await finished(meeting)
    assert done["status"] == "scheduled" and done["channel_id"] == channel["id"] and done["title"] == "Kickoff"
    assert done["slot_start"] == at(15).isoformat() and done["organizer_id"] == users[1]["id"]
    assert (await client.get(url)).json()["status"] == "open"  # the room outlives a meeting arranged inside it

    await say(client, channel["id"], users[2], "Thanks, we are done here.")
    closed = (await client.get(url)).json()
    assert closed["status"] == "resolved" and closed["summary"] == "Kickoff agreed for Monday afternoon."
    memory = (await client.get(f"/api/projects/{project_id}/memory")).json()
    assert [m["kind"] for m in memory] == ["meeting", "channel"] and "Kickoff agreed" in memory[1]["text"]

    # A resolved room is quiet: nobody reacts any more.
    before = len(closed["messages"])
    await say(client, channel["id"], users[0], "one more thing")
    assert len((await client.get(url)).json()["messages"]) == before + 1 and len(prompts) == 3


async def test_offline_resolve_and_agent_message_cap(client, monkeypatch):
    from app.modules.pa import channels

    users = await trio(client)
    ids = [u["id"] for u in users]
    channel = (await client.post("/api/pa/channels", json={"title": "Quick one", "participant_ids": ids})).json()
    await say(client, channel["id"], users[0], "/resolve")
    assert (await client.get(f"/api/pa/channels/{channel['id']}")).json()["status"] == "resolved"

    monkeypatch.setattr(channels, "MAX_AGENT_MESSAGES", 4)
    done = await finished(await start_meeting(client, users, mode="channel"))
    assert done["status"] == "scheduled"  # the scheduling itself does not depend on the room
    messages = (await client.get(f"/api/pa/channels/{done['channel_id']}")).json()["messages"]
    assert len(messages) == 4


async def window_open(client, meeting: dict) -> dict:
    """Wait until the manager has opened the room for remarks."""
    for _ in range(500):
        current = (await client.get(f"/api/pa/meetings/{meeting['id']}")).json()
        if current["discussion"]:
            return current
        await asyncio.sleep(0.01)
    raise AssertionError("the remark window never opened")


async def test_room_waits_for_people_before_proposing(client, monkeypatch):
    from app.core import events
    from app.modules.pa import service

    monkeypatch.setattr(service, "ROOM_WINDOW_SECONDS", 30)
    users = await trio(client)
    stream = events.subscribe([f"user:{users[0]['id']}"])
    first = asyncio.ensure_future(anext(stream))
    await asyncio.sleep(0)
    meeting = await start_meeting(client, users, mode="channel")
    waiting = await window_open(client, meeting)

    # Free time is in, nothing is proposed yet, and the state the UI counts down from is published.
    assert waiting["status"] == "collecting" and waiting["slot_start"] is None
    kinds = [e["kind"] for e in waiting["log"]]
    assert kinds.count("availability") == 3 and "proposal" not in kinds and kinds[-1] == "note"
    window = waiting["discussion"]
    assert window["seconds"] == 30 and window["ready_user_ids"] == []
    assert datetime.fromisoformat(window["until"]) > datetime.now(UTC) + timedelta(seconds=20)
    room = (await client.get(f"/api/pa/channels/{meeting['channel_id']}")).json()
    assert room["messages"][-1]["from_kind"] == "manager" and "30 seconds" in room["messages"][-1]["text"]
    seen = [await first]
    while not seen[-1]["data"].get("discussion"):
        seen.append(await asyncio.wait_for(anext(stream), 5))
    await stream.aclose()
    assert seen[-1]["type"] == "meeting.updated"

    # Speaking in the room marks that person as heard, but two others have not spoken: still waiting.
    await say(client, meeting["channel_id"], users[2], "After 15:00 would be better for me.")
    current = (await client.get(f"/api/pa/meetings/{meeting['id']}")).json()
    assert current["discussion"]["ready_user_ids"] == [users[2]["id"]] and current["status"] == "collecting"

    # "Go ahead" is for people in the meeting only, and ends the wait at once.
    url = f"/api/pa/meetings/{meeting['id']}/go-ahead"
    outsider = (await client.post("/api/users", json={"name": "Zed", "email": "zed@example.com"})).json()
    assert (await client.post(url, headers={"X-User-Id": outsider["id"]})).status_code == 403
    assert (await client.post(url)).status_code == 401
    assert (await client.post("/api/pa/meetings/nope/go-ahead", headers={"X-User-Id": users[0]["id"]})).status_code == 404
    assert (await client.post(url, headers={"X-User-Id": users[0]["id"]})).status_code == 200
    done = await asyncio.wait_for(service.wait(meeting["id"]), timeout=5)  # far sooner than the 30 s window
    assert done["status"] == "scheduled" and done["discussion"] is None
    again = await client.post(url, headers={"X-User-Id": users[0]["id"]})  # nothing to move on any more
    assert again.status_code == 200 and again.json()["status"] == "scheduled"


async def test_room_window_ends_when_everyone_spoke_or_time_is_up(client, monkeypatch):
    from app.modules.pa import manager, service

    heard = []
    choose = manager._choose

    async def spy(req, options, names, declined, remarks):
        heard.append((list(remarks), len(options)))
        return await choose(req, options, names, declined, remarks)

    monkeypatch.setattr(manager, "_choose", spy)
    monkeypatch.setattr(service, "ROOM_WINDOW_SECONDS", 30)
    users = await trio(client)
    meeting = await start_meeting(client, users, mode="channel")
    await window_open(client, meeting)
    for user in users:
        await say(client, meeting["channel_id"], user, f"{user['name']} here, any time is fine.")
    done = await asyncio.wait_for(service.wait(meeting["id"]), timeout=5)
    assert done["status"] == "scheduled" and done["discussion"] is None
    # The manager chose with all three remarks in hand, and with more than the usual shortlist to honour them.
    assert [r.split(":")[0] for r in heard[0][0]] == ["Alice", "Ben", "Chloe"]
    assert heard[0][1] > manager.OPTIONS

    # Nobody says anything: the window closes by itself.
    monkeypatch.setattr(service, "ROOM_WINDOW_SECONDS", 0.2)
    quiet = await start_meeting(client, users, mode="channel", title="Quiet one",
                                window_start=at(0, day=1).isoformat(), window_end=at(0, day=2).isoformat())
    done = await asyncio.wait_for(service.wait(quiet["id"]), timeout=5)
    assert done["status"] == "scheduled" and done["discussion"] is None
    assert any("0.2 seconds" in e["text"] for e in done["log"])
    assert heard[-1][0] == []  # remarks made in another meeting's room are not this one's
