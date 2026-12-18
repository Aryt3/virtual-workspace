"""Questions for humans. Any module asks with `ask_user`; any channel (app, SMS, call) answers with `answer_decision`.

Channels register themselves with `register_channel`. The in-app channel is always on: every decision is
published on `user:{id}` and answerable via POST /api/decisions/{id}/answer.
"""

import asyncio
from collections.abc import Awaitable, Callable

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import SessionLocal, get_session
from .events import publish
from .models import Decision, now, to_dict

# A channel receives the stored decision as a dict and delivers it (e.g. sends an SMS). It must not block long.
Channel = Callable[[dict], Awaitable[None]]
_channels: dict[str, Channel] = {}
_waiters: dict[str, asyncio.Future] = {}


Handler = Callable[[dict], Awaitable[None]]
_handlers: dict[str, list[Handler]] = {}


def register_channel(name: str, channel: Channel) -> None:
    _channels[name] = channel


def on_answer(kind: str, handler: Handler) -> None:
    """Run `handler(decision_dict)` whenever a decision of this kind is answered, from any channel."""
    _handlers.setdefault(kind, []).append(handler)


async def ask_user(
    user_id: str,
    kind: str,
    question: str,
    options: list[str] | None = None,
    context: dict | None = None,
    channels: list[str] | None = None,
) -> dict:
    """Create a decision and deliver it. Returns immediately with the decision dict.

    `channels` names extra channels to use (e.g. ["sms"]); None means in-app only.
    """
    async with SessionLocal() as session:
        decision = Decision(
            user_id=user_id, kind=kind, question=question, options=options or [], context=context or {}
        )
        session.add(decision)
        await session.commit()
        data = to_dict(decision)
    publish([f"user:{user_id}", "global"], "decision.requested", data)
    for name in channels or []:
        if name in _channels:
            asyncio.create_task(_channels[name](data))
    return data


async def wait_for_answer(decision_id: str, timeout: float | None = None) -> str | None:
    """Block until the decision is answered. Returns the answer, or None on timeout."""
    # Register before reading, so an answer that lands during the read still wakes us.
    future = _waiters.setdefault(decision_id, asyncio.get_running_loop().create_future())
    async with SessionLocal() as session:
        decision = await session.get(Decision, decision_id)
        if decision and decision.status == "answered":
            _waiters.pop(decision_id, None)
            return decision.answer
    try:
        return await asyncio.wait_for(asyncio.shield(future), timeout)
    except TimeoutError:
        return None


async def answer_decision(decision_id: str, answer: str, via: str = "app") -> dict | None:
    """Record an answer. Returns the decision dict, or None if it does not exist or is already answered."""
    async with SessionLocal() as session:
        decision = await session.get(Decision, decision_id)
        if not decision or decision.status != "pending":
            return None
        decision.status, decision.answer, decision.answered_via, decision.answered_at = "answered", answer, via, now()
        await session.commit()
        data = to_dict(decision)
    publish([f"user:{data['user_id']}", "global"], "decision.answered", data)
    future = _waiters.pop(decision_id, None)
    if future and not future.done():
        future.set_result(answer)
    for handler in _handlers.get(data["kind"], []):
        asyncio.create_task(handler(data))
    return data


router = APIRouter(prefix="/api/decisions", tags=["decisions"])


class AnswerIn(BaseModel):
    answer: str


@router.get("")
async def list_decisions(
    user_id: str | None = None, status: str | None = None, session: AsyncSession = Depends(get_session)
) -> list[dict]:
    query = select(Decision).order_by(Decision.created_at.desc())
    if user_id:
        query = query.where(Decision.user_id == user_id)
    if status:
        query = query.where(Decision.status == status)
    return [to_dict(d) for d in (await session.scalars(query)).all()]


@router.post("/{decision_id}/answer")
async def answer(decision_id: str, body: AnswerIn) -> dict:
    data = await answer_decision(decision_id, body.answer, via="app")
    if not data:
        raise HTTPException(409, "Decision not found or already answered")
    return data
