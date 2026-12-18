import asyncio


async def test_health(client):
    assert (await client.get("/api/health")).json()["ok"] is True


async def test_user_and_decision_flow(client):
    from app.core import decisions

    user = (await client.post("/api/users", json={"name": "Ada", "email": "ada@example.com"})).json()
    decision = await decisions.ask_user(user["id"], "task_offer", "Take it?", ["accept", "delegate"])
    waiter = asyncio.create_task(decisions.wait_for_answer(decision["id"], timeout=2))
    await asyncio.sleep(0)
    res = await client.post(f"/api/decisions/{decision['id']}/answer", json={"answer": "accept"})
    assert res.status_code == 200
    assert await waiter == "accept"
    assert (await client.post(f"/api/decisions/{decision['id']}/answer", json={"answer": "x"})).status_code == 409


async def test_agent_tree_upsert(client):
    from app.core.agent_tree import upsert_node

    a = await upsert_node(name="lead", source="dots", external_id="d1", status="running")
    b = await upsert_node(source="dots", external_id="d1", name="lead", status="done")
    assert a["id"] == b["id"] and b["status"] == "done"


async def test_event_stream_survives_quiet_periods(monkeypatch):
    """A stream must keep delivering after a ping (no events for PING_SECONDS)."""
    import asyncio

    from app.core import events

    class FakeRequest:
        async def is_disconnected(self):
            return False

    monkeypatch.setattr(events, "PING_SECONDS", 0.05)
    response = await events.stream(FakeRequest(), topics="global")
    body = response.body_iterator
    assert (await anext(body)).startswith(": connected")
    assert await anext(body) == ": ping\n\n"
    assert await anext(body) == ": ping\n\n"
    events.publish("global", "test.event", {"n": 1})
    chunk = await asyncio.wait_for(anext(body), 1)
    assert chunk.startswith("event: test.event")
    await body.aclose()
    assert not any(events._subscribers["global"])
