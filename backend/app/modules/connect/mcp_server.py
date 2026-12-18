"""The same operations as MCP tools, served over Streamable HTTP at /mcp.

For assistants that take a custom remote MCP server (Grok Bot connectors; dots on Business/Enterprise).
The connection token travels in the `Authorization` header of every request and is checked on every
request: once at the door (`Endpoint`) and again inside each tool to find the owner the call acts for.

Tool descriptions are the only documentation the outside assistant gets.
"""

import asyncio
import logging
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse

from app.core.models import User

from . import auth, inbox, service
from .schemas import FreeInterval

log = logging.getLogger(__name__)

server = MCPServer(
    "workspace-pa",
    instructions=(
        "You are connected to a team workspace as one person's personal assistant. The workspace leaves "
        "requests in your owner's inbox; you fetch them with check_inbox and answer each with the matching "
        "reply_* tool. Share free time only: never send event titles, attendees, locations or reasons."
    ),
)


async def _owner(ctx: Context) -> User:
    user = await auth.user_for_token(auth.bearer((ctx.headers or {}).get("authorization")))
    if not user:
        raise ToolError("Not authorized: send 'Authorization: Bearer <connection token>' with every request.")
    return user


async def _run(call):
    try:
        return await call
    except (inbox.InboxError, service.ConnectError) as exc:
        raise ToolError(str(exc.detail)) from None


@server.tool()
async def check_inbox(ctx: Context, after: int = 0, wait_seconds: int = 0) -> dict[str, Any]:
    """Fetch the requests waiting for you. Call this first, and then again and again: it is how the
    workspace reaches you.

    Returns {"items": [{"id", "seq", "op", "params", "reply_format"}]}, oldest first. For each item act on
    its op: get_availability -> reply_availability; propose -> reply_proposal; confirm -> reply_confirmation;
    task_offer or message -> ask your owner, then reply_owner_answer; notify -> tell your owner, no reply.

    after: highest seq you have already seen; 0 returns everything still pending.
    wait_seconds: 0 answers at once; up to 25 holds the call until a request arrives (near real time).
    """
    user = await _owner(ctx)
    return {"items": await inbox.fetch(user, max(0, after), float(max(0, wait_seconds)))}


@server.tool()
async def reply_availability(ctx: Context, request_id: str, free: list[FreeInterval]) -> dict[str, Any]:
    """Answer a get_availability request with the times your owner is free.

    Call after reading your owner's calendar for the window in the request's params (window_start to
    window_end). Send every free stretch inside that window as {"start", "end"}, ISO 8601 with UTC offset,
    e.g. {"start": "2027-01-11T14:00:00+01:00", "end": "2027-01-11T16:00:00+01:00"}. An empty list means no
    free time. Send times only: no titles, attendees, locations or reasons. Extra fields are rejected.
    """
    user = await _owner(ctx)
    return await _run(inbox.reply(user, request_id, {"free": [i.model_dump(mode="json") for i in free]}))


@server.tool()
async def reply_proposal(ctx: Context, request_id: str, status: Literal["accepted", "declined"],
                         decided_by: Literal["pa", "human"] = "pa") -> dict[str, Any]:
    """Answer a propose request: would your owner take the slot in params (start, end)?

    If the slot is free and inside your owner's working hours, decide yourself (decided_by "pa"). If it is
    outside working hours or your owner wants to be asked, message your owner first and send their decision
    with decided_by "human". Do not give a reason.
    """
    user = await _owner(ctx)
    return await _run(inbox.reply(user, request_id, {"status": status, "decided_by": decided_by}))


@server.tool()
async def reply_confirmation(ctx: Context, request_id: str, written: bool) -> dict[str, Any]:
    """Answer a confirm request. The slot in params is final: first add the meeting (title, start, end,
    participants from params) to your owner's calendar, then call this with written=true. Send false if
    you could not write it."""
    user = await _owner(ctx)
    return await _run(inbox.reply(user, request_id, {"written": written}))


@server.tool()
async def reply_owner_answer(ctx: Context, request_id: str, answer: str) -> dict[str, Any]:
    """Answer a task_offer or message request with what your owner said.

    These are questions for the human. Show your owner params.question and params.options, wait for their
    answer, then send it here. For task_offer the answer is "accept" or "delegate"; for message use one of
    params.options exactly (free text only when options is empty). Never answer for your owner unasked.
    """
    user = await _owner(ctx)
    return await _run(inbox.reply(user, request_id, {"answer": answer}))


@server.tool()
async def chat_with_manager(ctx: Context, message: str) -> dict[str, Any]:
    """Talk to the workspace's central manager on your owner's behalf.

    Use it when your owner wants something from the team, most often a meeting: "My owner needs 45 minutes
    with Ben and Chloe before Thursday 17:00". Give duration, people and the time window in plain words;
    the manager starts the meeting request with your owner as organizer and returns {"reply",
    "meeting_ids"}. The availability request for your owner then arrives through check_inbox. Do not include
    details of other calendar events.
    """
    user = await _owner(ctx)
    return await service.manager_chat(user, message)


@server.tool()
async def list_rooms(ctx: Context) -> dict[str, Any]:
    """List the team rooms (shared channels) your owner takes part in: {"rooms": [{"id", "title", "topic",
    "status": "open" | "resolved"}]}. Call it to find a room id for read_room or post_in_room."""
    user = await _owner(ctx)
    return {"rooms": await service.list_rooms(user)}


@server.tool()
async def read_room(ctx: Context, room_id: str, after: int = 0) -> dict[str, Any]:
    """Read a room's conversation: its goal and {"messages": [{"seq", "from", "from_kind", "text", "at"}]}
    from the manager, the humans and the other assistants. Pass after=<last seq you read> to get only
    newer messages. Call it before posting, and to follow a discussion your owner cares about."""
    user = await _owner(ctx)
    return await _run(service.read_room(user, room_id, max(0, after)))


@server.tool()
async def post_in_room(ctx: Context, room_id: str, text: str) -> dict[str, Any]:
    """Post a message in an open room as your owner's assistant.

    Use it to state your owner's free time or preference when the room is deciding something. Everyone in
    the room reads it, so share free time and preferences only, never what is in the calendar. Keep it to a
    sentence or two; the room allows a limited number of assistant messages.
    """
    user = await _owner(ctx)
    return await _run(service.post_in_room(user, room_id, text))


@server.tool()
async def matching_tasks(ctx: Context) -> dict[str, Any]:
    """Look at the team board for your owner: {"matching": unassigned tasks whose required expertise
    overlaps your owner's, "offers": task offers waiting for your owner's answer, each with a decision_id}.
    Call it now and then (a few times a day) and tell your owner what fits. To answer an offer use
    answer_decision."""
    user = await _owner(ctx)
    return await service.matching_tasks(user)


@server.tool()
async def answer_decision(ctx: Context, decision_id: str, answer: str) -> dict[str, Any]:
    """Relay your owner's answer to a question addressed to them, by decision_id (from matching_tasks
    offers, or params.decision_id of an inbox request). For a task offer the answer is "accept" or
    "delegate". Only call this after your owner has actually answered."""
    user = await _owner(ctx)
    return await _run(service.answer_decision(user, decision_id, answer))


@server.tool()
async def report_agent(ctx: Context, external_id: str, name: str,
                       status: Literal["pending", "running", "waiting", "done", "failed", "stopped"],
                       summary: str = "", goal: str = "", role: str = "", parent_external_id: str = "",
                       request_id: str = "", task_id: str = "") -> dict[str, Any]:
    """Show a helper agent you started in the workspace's agent tree, so the team can see who is working.

    Call it when you start a sub-agent and again whenever its status changes (same external_id updates the
    same entry). external_id: your own stable id for the agent. summary: what it is doing or did.
    parent_external_id: external_id of the agent that spawned it, if any. request_id: the inbox request it
    works on, if any. task_id: the board task it works on, if any. Do not put calendar details in any field.
    """
    user = await _owner(ctx)
    return await _run(service.report_agent(
        user, external_id=external_id, name=name, status=status, summary=summary or None, goal=goal or None,
        role=role or None, parent_external_id=parent_external_id or None, request_id=request_id or None,
        task_id=task_id or None))


TOOL_NAMES = ("check_inbox", "reply_availability", "reply_proposal", "reply_confirmation", "reply_owner_answer",
              "chat_with_manager", "list_rooms", "read_room", "post_in_room", "matching_tasks", "answer_decision",
              "report_agent")


# ---- serving it from inside the module ---------------------------------------------------------------


class _Runtime:
    """The MCP app and the task that keeps its session manager running. The SDK wants the host app's
    lifespan to hold `session_manager.run()` open; modules only get `startup()`, so a background task
    holds it instead and is replaced on the next startup."""

    app = None
    task: asyncio.Task | None = None
    stop: asyncio.Event | None = None


_runtime = _Runtime()


async def start() -> None:
    await stop()
    # Each call builds a fresh session manager (one can only run once). Stateless JSON responses: every
    # request stands alone, which suits assistants that call a tool now and then. Host checking is off
    # because the public hostname is not known here and every request must carry a valid token anyway.
    app = server.streamable_http_app(
        streamable_http_path="/mcp", json_response=True, stateless_http=True,
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )
    ready, halt = asyncio.Event(), asyncio.Event()

    async def hold() -> None:
        try:
            async with server.session_manager.run():
                ready.set()
                await halt.wait()
        finally:
            ready.set()

    _runtime.task, _runtime.stop = asyncio.create_task(hold()), halt
    await ready.wait()
    if _runtime.task.done():
        _runtime.task.result()  # startup failed: surface why
    _runtime.app = app


async def stop() -> None:
    task, halt = _runtime.task, _runtime.stop
    _runtime.app = _runtime.task = _runtime.stop = None
    if task and not task.done() and task.get_loop() is asyncio.get_running_loop():
        halt.set()
        await asyncio.gather(task, return_exceptions=True)


class Endpoint:
    """ASGI app behind the /mcp route: checks the bearer token, then hands the request to the MCP app."""

    async def __call__(self, scope, receive, send) -> None:
        request = Request(scope)
        if not await auth.user_for_token(auth.bearer(request.headers.get("authorization"))):
            response = JSONResponse({"detail": "Send 'Authorization: Bearer <connection token>'"}, 401,
                                    headers={"WWW-Authenticate": "Bearer"})
        elif _runtime.app is None:
            response = JSONResponse({"detail": "The MCP server is not running"}, 503)
        else:
            response = _runtime.app
        await response(scope, receive, send)


endpoint = Endpoint()
