# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
"""Outside assistants (dots, Grok Bot) working through the PA inbox. Everything runs offline."""

import asyncio
import json
import time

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
    assert await auth.user_for_token("wsp_nope") is None and await auth.user_for_token(None) is None

    rotated = (await client.post("/api/connect/token", headers=me)).json()["token"]
    assert rotated != token and await auth.user_for_token(token) is None  # the old one is dead
    assert (await auth.user_for_token(rotated)).id == ben["id"]
    assert (await client.delete("/api/connect/token", headers=me)).json()["active"] is False
    assert await auth.user_for_token(rotated) is None and not auth.connected(ben["id"])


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
