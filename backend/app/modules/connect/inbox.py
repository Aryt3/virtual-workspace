"""The PA inbox: requests addressed to one user's outside assistant, which fetches and answers them.

We never reach into the outside product. The pa module's adapters `enqueue` a request and `wait`; the
assistant `fetch`es (optionally long-polling) and `reply`s. Open questions for the owner (decisions) are
mirrored into the same inbox so the assistant can relay them.
"""

import asyncio
import json
import logging
import time
from collections import defaultdict
from datetime import timedelta

from pydantic import ValidationError
from sqlalchemy import select

from app.core import decisions
from app.core.agent_tree import upsert_node
from app.core.db import SessionLocal
from app.core.models import AgentNode, Decision, User, now

from . import auth
from .models import InboxItem
from .schemas import PARAMS, REPLIES, REPLY_FORMAT

log = logging.getLogger(__name__)

LONG_POLL_MAX = 25.0  # seconds; stays under the usual 30 s proxy and tool timeouts
TICK = 1.0  # how often a waiting long poll looks for new questions for the owner
PENDING_TTL = timedelta(hours=24)  # a request nobody picked up is dropped after this
KEEP_AFTER_TIMEOUT = {"confirm"}  # still worth doing late: the real calendar should get the meeting
PRODUCTS = {"dots": "dot", "grok": "Grok Bot"}

_waiters: dict[str, asyncio.Future] = {}
_signals: dict[str, asyncio.Event] = {}
_sync_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


class InboxError(Exception):
    def __init__(self, status: int, detail):
        super().__init__(str(detail))
        self.status, self.detail = status, detail


def product(user: User) -> str:
    return PRODUCTS.get(user.pa_kind, "assistant")


def source(user: User) -> str:
    return user.pa_kind if user.pa_kind in PRODUCTS else "external"


def connected(user_id: str) -> bool:
    return auth.connected(user_id)


def item_dict(item: InboxItem) -> dict:
    return {
        "id": item.id, "seq": item.seq, "op": item.op, "params": item.params, "status": item.status,
        "result": item.result, "created_at": item.created_at.isoformat(),
        "answered_at": item.answered_at.isoformat() if item.answered_at else None,
        "reply_format": REPLY_FORMAT[item.op],
    }


async def _get(session, item_id: str) -> InboxItem | None:
    return await session.scalar(select(InboxItem).where(InboxItem.id == item_id))


async def _track(item: InboxItem, status: str, summary: str) -> None:
    """Keep the agent-tree node that stands for the outside assistant in step with the request."""
    if not item.node_id:
        return
    try:
        if not item.own_node:  # a meeting's PA node: once that PA is finished, late traffic leaves it alone
            async with SessionLocal() as session:
                node = await session.get(AgentNode, item.node_id)
            if not node or node.status in ("done", "failed", "stopped"):
                return
        await upsert_node(item.node_id, status=status, summary=summary)
    except Exception:
        log.exception("could not update agent node %s", item.node_id)


async def standing_node(user: User) -> str:
    """The outside assistant itself in the agent tree, for requests that no meeting node stands for."""
    node = await upsert_node(
        source=source(user), external_id=f"{user.id}:pa", owner_user_id=user.id,
        name=f"{user.name}'s {product(user)}", role="outside personal assistant",
        goal=f"Watches {user.name}'s PA inbox and answers for {user.name}, sharing free time only.",
    )
    return node["id"]


def _signal(user_id: str) -> None:
    event = _signals.pop(user_id, None)
    if event:
        event.set()


async def enqueue(user: User, op: str, params: dict, node_id: str | None = None,
                  decision_id: str | None = None) -> dict:
    """Put a request in the user's PA inbox and wake anyone long-polling it."""
    params = PARAMS[op].model_validate(params).model_dump(mode="json")
    own_node = node_id is None
    if own_node:
        node_id = await standing_node(user)
    async with SessionLocal() as session:
        item = InboxItem(user_id=user.id, op=op, params=params, node_id=node_id, own_node=own_node,
                         decision_id=decision_id)
        session.add(item)
        await session.commit()
        data = item_dict(item)
    await _track(item, "waiting", f"\"{op}\" is waiting in the inbox for {user.name}'s {product(user)}")
    _signal(user.id)
    return data


async def wait(item_id: str, timeout: float) -> dict | None:
    """Block until the outside assistant replies. Returns the validated reply, or None on timeout."""
    future = _waiters.setdefault(item_id, asyncio.get_running_loop().create_future())
    async with SessionLocal() as session:  # registered first, so a reply landing during this read wakes us
        item = await _get(session, item_id)
    try:
        if item and item.status == "answered":
            return item.result
        return await asyncio.wait_for(asyncio.shield(future), timeout)
    except TimeoutError:
        pass
    finally:
        _waiters.pop(item_id, None)
    async with SessionLocal() as session:
        item = await _get(session, item_id)
        if not item:
            return None
        if item.status == "answered":
            return item.result
        if item.status == "pending" and item.op not in KEEP_AFTER_TIMEOUT:
            item.status = "expired"
            await session.commit()
    await _track(item, "stopped" if item.own_node else "running",
                 f"No answer to \"{item.op}\" in time; the workspace answered from its own calendar")
    return None


async def _sync_decisions(user: User) -> None:
    """Mirror the owner's open questions into the inbox, and retire mirrors answered somewhere else."""
    async with _sync_locks[user.id]:
        async with SessionLocal() as session:
            open_ = (await session.scalars(
                select(Decision).where(Decision.user_id == user.id, Decision.status == "pending"))).all()
            mirrors = (await session.scalars(
                select(InboxItem).where(InboxItem.user_id == user.id, InboxItem.decision_id.is_not(None)))).all()
            known = {m.decision_id for m in mirrors}
            new = [d for d in open_ if d.id not in known]
            stale = [m for m in mirrors if m.status == "pending" and m.decision_id not in {d.id for d in open_}]
            for mirror in stale:
                decision = await session.get(Decision, mirror.decision_id)
                answered = decision is not None and decision.status == "answered"
                mirror.status = "answered" if answered else "expired"
                if answered:
                    mirror.result = {"answer": decision.answer, "via": decision.answered_via}
                    mirror.answered_at = now()
            if stale:
                await session.commit()
        for decision in new:
            await enqueue(user, "task_offer" if decision.kind == "task_offer" else "message", {
                "decision_id": decision.id, "kind": decision.kind, "question": decision.question,
                "options": decision.options or [], "context": decision.context or {},
            }, decision_id=decision.id)


async def fetch(user: User, after: int = 0, wait_seconds: float = 0.0) -> list[dict]:
    """Pending requests with `seq` above `after`. With `wait_seconds`, holds the call until one arrives."""
    deadline = time.monotonic() + max(0.0, min(wait_seconds, LONG_POLL_MAX))
    while True:
        signal = _signals.setdefault(user.id, asyncio.Event())  # taken before the read: no lost wake-up
        await _sync_decisions(user)
        async with SessionLocal() as session:
            rows = (await session.scalars(
                select(InboxItem)
                .where(InboxItem.user_id == user.id, InboxItem.status == "pending", InboxItem.seq > after)
                .order_by(InboxItem.seq))).all()
            cutoff = now() - PENDING_TTL
            fresh, tracked = [], []
            for item in rows:
                created = item.created_at if item.created_at.tzinfo else item.created_at.replace(tzinfo=cutoff.tzinfo)
                if created < cutoff:
                    item.status = "expired"
                    continue
                fresh.append(item)
                if item.delivered_at is None:
                    item.delivered_at = now()
                    tracked.append(item)
            out = [item_dict(item) for item in fresh]
            for item in fresh:
                if item.op == "notify":  # one-way: handing it over is all there is to do
                    item.status, item.result, item.answered_at = "answered", {"delivered": True}, now()
            await session.commit()
        remaining = deadline - time.monotonic()
        if out or remaining <= 0:
            break
        try:
            await asyncio.wait_for(signal.wait(), min(remaining, TICK))
        except TimeoutError:
            pass
    for item in tracked:
        done = item.op == "notify"
        await _track(item, "done" if done and item.own_node else "running",
                     f"{user.name}'s {product(user)} " + ("was told: " + item.params["text"] if done
                                                           else f"picked up \"{item.op}\""))
    return out


async def reply(user: User, item_id: str, body) -> dict:
    """Validate and store the assistant's answer, then wake whoever is waiting for it."""
    async with SessionLocal() as session:
        item = await _get(session, item_id)
    if not item or item.user_id != user.id:  # someone else's request looks exactly like a missing one
        raise InboxError(404, "No such request in your inbox")
    if item.op == "notify":
        return item_dict(item)
    if item.status != "pending":
        late = " The workspace already answered for your owner because no reply came in time." \
            if item.status == "expired" else ""
        raise InboxError(409, f"This request is already {item.status}.{late}")
    try:
        result = REPLIES[item.op].model_validate(body).model_dump(mode="json")
    except ValidationError as exc:
        raise InboxError(422, {"expected": REPLY_FORMAT[item.op],
                               "errors": json.loads(exc.json(include_url=False, include_input=False))}) from None
    closed_elsewhere = False
    if item.decision_id:
        closed_elsewhere = not await decisions.answer_decision(item.decision_id, result["answer"], via=source(user))
    async with SessionLocal() as session:
        item = await _get(session, item_id)
        if closed_elsewhere:
            item.status = "expired"
        else:
            item.status, item.result, item.answered_at = "answered", result, now()
        await session.commit()
        data = item_dict(item)
    if closed_elsewhere:
        raise InboxError(409, "That question was already answered or withdrawn.")
    future = _waiters.pop(item_id, None)
    if future and not future.done():
        future.set_result(result)
    await _track(item, "done" if item.own_node else "running",
                 f"{user.name}'s {product(user)} answered \"{item.op}\"")
    return data
