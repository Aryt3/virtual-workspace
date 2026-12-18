# ruff: noqa: F811  (the `client` fixture is imported from test_pa_support, then named as a parameter)
"""The MCP face of the connect module, driven through the real Streamable HTTP transport (in process)."""

import asyncio
from contextlib import asynccontextmanager

import httpx2
from mcp import Client
from mcp.client.streamable_http import streamable_http_client
from test_connect import connect, enqueue_availability, quick  # noqa: F401  (quick is a fixture)
from test_pa_support import at, client, offline, trio  # noqa: F401  (client and offline are fixtures)


@asynccontextmanager
async def mcp_client(headers: dict):
    """An MCP client talking to the app's /mcp route over ASGI, with the given HTTP headers."""
    from app.main import app

    http = httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="http://test", headers=headers,
                              timeout=30)
    async with http, Client(streamable_http_client("http://test/mcp", http_client=http)) as session:
        yield session


async def test_mcp_lists_exactly_the_documented_tools(client):
    from app.modules.connect.mcp_server import TOOL_NAMES

    ben = (await trio(client))[1]
    async with mcp_client(await connect(client, ben, "dots")) as mcp:
        tools = (await mcp.list_tools()).tools
    assert sorted(t.name for t in tools) == sorted(TOOL_NAMES) and len(TOOL_NAMES) == 12
    by_name = {t.name: t for t in tools}
    assert all(len(t.description) > 120 for t in tools)  # each says when to call it and what to send
    schema = by_name["reply_availability"].input_schema
    interval = schema["$defs"]["FreeInterval"]
    assert set(interval["properties"]) == {"start", "end"} and interval["additionalProperties"] is False
    assert set(schema["properties"]) == {"request_id", "free"}  # the token is never a tool argument
    assert "free time" in by_name["post_in_room"].description and "never" in by_name["post_in_room"].description


async def test_mcp_check_inbox_and_reply_availability(client):
    from app.modules.connect import inbox

    alice, ben, _ = await trio(client)
    ben_pa, alice_pa = await connect(client, ben, "grok"), await connect(client, alice, "dots")
    item = await enqueue_availability(ben)
    waiter = asyncio.create_task(inbox.wait(item["id"], 5))

    async with mcp_client(ben_pa) as mcp:
        checked = await mcp.call_tool("check_inbox", {})
        assert not checked.is_error
        [got] = checked.structured_content["items"]
        assert (got["id"], got["op"], got["params"]["duration_minutes"]) == (item["id"], "get_availability", 30)

        # Event details do not fit through the tool either: the argument schema refuses them.
        leaky = await mcp.call_tool("reply_availability", {"request_id": item["id"], "free": [
            {"start": at(9).isoformat(), "end": at(10).isoformat(), "title": "SECRET acquisition talks"}]})
        assert leaky.is_error
        naive = await mcp.call_tool("reply_availability", {"request_id": item["id"], "free": [
            {"start": "2027-01-11T09:00:00", "end": "2027-01-11T10:00:00"}]})
        assert naive.is_error and not waiter.done()

        replied = await mcp.call_tool("reply_availability", {"request_id": item["id"], "free": [
            {"start": at(9).isoformat(), "end": at(10).isoformat()}]})
        assert not replied.is_error and replied.structured_content["status"] == "answered"
        assert await waiter == {"free": [{"start": "2027-01-11T09:00:00Z", "end": "2027-01-11T10:00:00Z"}]}
        assert (await mcp.call_tool("check_inbox", {})).structured_content == {"items": []}
        again = await mcp.call_tool("reply_availability", {"request_id": item["id"], "free": []})
        assert again.is_error and "already answered" in again.content[0].text

        # Long poll through MCP: the call is held until a request arrives.
        poll = asyncio.create_task(mcp.call_tool("check_inbox", {"after": item["seq"], "wait_seconds": 20}))
        await asyncio.sleep(0.1)
        assert not poll.done()
        second = await enqueue_availability(ben)
        held = await asyncio.wait_for(poll, 3)
        assert [i["id"] for i in held.structured_content["items"]] == [second["id"]]

    # The token decides whose assistant is calling: Alice's sees nothing of Ben's and cannot answer for him.
    async with mcp_client(alice_pa) as mcp:
        assert (await mcp.call_tool("check_inbox", {})).structured_content == {"items": []}
        stolen = await mcp.call_tool("reply_availability", {"request_id": second["id"], "free": []})
        assert stolen.is_error and "No such request" in stolen.content[0].text
        assert (await mcp.call_tool("list_rooms", {})).structured_content == {"rooms": []}


async def test_mcp_rooms_tasks_and_agents(client):
    alice, ben, _ = await trio(client)
    ben_pa = await connect(client, ben, "dots")
    room = (await client.post("/api/pa/channels", json={"title": "Sync", "topic": "Pick a day",
                                                        "participant_ids": [alice["id"], ben["id"]]})).json()
    async with mcp_client(ben_pa) as mcp:
        rooms = (await mcp.call_tool("list_rooms", {})).structured_content["rooms"]
        assert [r["id"] for r in rooms] == [room["id"]]
        posted = await mcp.call_tool("post_in_room", {"room_id": room["id"], "text": "Ben prefers mornings."})
        assert posted.structured_content["from_kind"] == "pa"
        read = (await mcp.call_tool("read_room", {"room_id": room["id"], "after": 1})).structured_content
        assert [m["text"] for m in read["messages"]] == ["Ben prefers mornings."]
        assert (await mcp.call_tool("read_room", {"room_id": "nope"})).is_error
        assert (await mcp.call_tool("matching_tasks", {})).structured_content["offers"] == []
        assert (await mcp.call_tool("answer_decision", {"decision_id": "nope", "answer": "accept"})).is_error
        node = (await mcp.call_tool("report_agent", {"external_id": "a1", "name": "Scout", "status": "running",
                                                     "summary": "Looking"})).structured_content
        assert (node["source"], node["owner_user_id"], node["status"]) == ("dots", ben["id"], "running")
        offline_chat = (await mcp.call_tool("chat_with_manager", {"message": "hello"})).structured_content
        assert "cannot reach its model" in offline_chat["reply"]


async def test_mcp_refuses_requests_without_a_valid_token(client):
    ben = (await trio(client))[1]
    headers = await connect(client, ben, "dots")
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    accept = {"Accept": "application/json, text/event-stream"}
    assert (await client.post("/mcp", json=body, headers=accept)).status_code == 401
    assert (await client.post("/mcp", json=body, headers={**accept, "Authorization": "Bearer wsp_x"})).status_code == 401
    ok = await client.post("/mcp", json=body, headers={**accept, **headers, "Host": "workspace.example.com"})
    assert ok.status_code == 200 and "check_inbox" in ok.text  # served behind any hostname, token required
    await client.delete("/api/connect/token", headers={"X-User-Id": ben["id"]})
    assert (await client.post("/mcp", json=body, headers={**accept, **headers})).status_code == 401
