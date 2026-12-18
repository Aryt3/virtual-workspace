from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.core.models import User
from app.core.users import current_user

from . import auth, inbox, instructions, service
from .mcp_server import endpoint as mcp_endpoint

router = APIRouter(tags=["connect"])

Owner = Annotated[User, Depends(current_user)]  # the human, in the workspace UI (X-User-Id)
PA = Annotated[User, Depends(auth.pa_user)]  # the outside assistant, acting for the token's owner


def _raise(exc: Exception):
    raise HTTPException(exc.status, exc.detail) from None  # type: ignore[attr-defined]


# ---- for the owner: token and setup text -------------------------------------------------------------


@router.post("/api/connect/token")
async def create_token(user: Owner) -> dict:
    """Create the caller's connection token, or rotate it. The token is in this response and nowhere else."""
    token = await auth.issue(user.id)
    return {"token": token, **await auth.status(user.id)}


@router.get("/api/connect/token")
async def token_status(user: Owner) -> dict:
    return await auth.status(user.id)


@router.delete("/api/connect/token")
async def revoke_token(user: Owner) -> dict:
    await auth.revoke(user.id)
    return await auth.status(user.id)


@router.get("/api/connect/instructions")
async def setup_instructions(user: Owner, kind: str | None = None) -> dict:
    """Text for the owner to paste into their dot or Grok Bot. `kind` defaults to the user's `pa_kind`."""
    kind = kind or user.pa_kind
    product = inbox.PRODUCTS.get(kind, "assistant")
    return {"kind": kind, "token": await auth.status(user.id), **instructions.build(user, product)}


# ---- for the outside assistant: inbox ----------------------------------------------------------------


@router.get("/api/connect/inbox")
async def get_inbox(user: PA, after: Annotated[int, Query(ge=0)] = 0,
                    wait: Annotated[float, Query(ge=0)] = 0) -> list[dict]:
    """Pending requests for this PA with `seq` above `after`. `wait` long-polls, capped at 25 seconds."""
    return await inbox.fetch(user, after, wait)


@router.post("/api/connect/inbox/{item_id}/reply")
async def reply(item_id: str, user: PA, body: Annotated[Any, Body()]) -> dict:
    """The body's shape depends on the request's op (see its `reply_format`). Unknown fields are rejected."""
    if isinstance(body, list):  # an availability reply may be the bare list of free intervals
        body = {"free": body}
    try:
        return await inbox.reply(user, item_id, body)
    except inbox.InboxError as exc:
        _raise(exc)


# ---- manager and rooms -------------------------------------------------------------------------------


class ChatIn(BaseModel):
    message: str = Field(min_length=1)


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


@router.post("/api/connect/manager/chat")
async def manager_chat(body: ChatIn, user: PA) -> dict:
    return await service.manager_chat(user, body.message)


@router.get("/api/connect/channels")
async def list_channels(user: PA) -> list[dict]:
    return await service.list_rooms(user)


@router.get("/api/connect/channels/{channel_id}")
async def read_channel(channel_id: str, user: PA, after: Annotated[int, Query(ge=0)] = 0) -> dict:
    try:
        return await service.read_room(user, channel_id, after)
    except service.ConnectError as exc:
        _raise(exc)


@router.post("/api/connect/channels/{channel_id}/messages")
async def post_message(channel_id: str, body: MessageIn, user: PA) -> dict:
    try:
        return await service.post_in_room(user, channel_id, body.text)
    except service.ConnectError as exc:
        _raise(exc)


# ---- board, decisions, agent tree --------------------------------------------------------------------


class AnswerIn(BaseModel):
    answer: str = Field(min_length=1)


class AgentIn(BaseModel):
    external_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    status: str
    role: str | None = None
    goal: str | None = None
    summary: str | None = None
    parent_external_id: str | None = None
    request_id: str | None = None
    task_id: str | None = None
    project_id: str | None = None


@router.get("/api/connect/tasks/matching")
async def matching_tasks(user: PA) -> dict:
    return await service.matching_tasks(user)


@router.post("/api/connect/decisions/{decision_id}/answer")
async def answer_decision(decision_id: str, body: AnswerIn, user: PA) -> dict:
    try:
        return await service.answer_decision(user, decision_id, body.answer)
    except service.ConnectError as exc:
        _raise(exc)


@router.post("/api/connect/agents")
async def report_agent(body: AgentIn, user: PA) -> dict:
    try:
        return await service.report_agent(user, **body.model_dump())
    except service.ConnectError as exc:
        _raise(exc)


# ---- MCP (Streamable HTTP) ---------------------------------------------------------------------------

# A plain Starlette route whose endpoint is an ASGI app: `include_router` carries it into the main app, so
# the MCP server sits at /mcp without any change to main.py.
router.add_route("/mcp", mcp_endpoint, methods=["GET", "POST", "DELETE"], include_in_schema=False)
