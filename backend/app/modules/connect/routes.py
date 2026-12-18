from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query

from app.core.models import User
from app.core.users import current_user

from . import auth, inbox

router = APIRouter(tags=["connect"])

Owner = Annotated[User, Depends(current_user)]  # the human, in the workspace UI (X-User-Id)
PA = Annotated[User, Depends(auth.pa_user)]  # the outside assistant, acting for the token's owner


def _raise(exc: Exception):
    raise HTTPException(exc.status, exc.detail) from None  # type: ignore[attr-defined]


# ---- for the owner: the connection token -------------------------------------------------------------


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
