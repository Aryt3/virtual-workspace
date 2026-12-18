"""PA adapters. One small, transport-agnostic interface with four operations; `User.pa_kind` picks the class.

An adapter speaks for exactly one user. What it returns is restricted by `types.py` to free slots and
yes/no answers, whatever product sits behind it. `dots` and `grok` users are served through a PA inbox
that their outside assistant watches (`ExternalAdapter`).
"""

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import time
import uuid
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Protocol

import httpx

from app.core import decisions, events
from app.core.db import SessionLocal
from app.core.models import Decision, User

from . import slots
from .calendar import provider_for
from .render import fmt_slot
from .types import AvailabilityReply, AvailabilityRequest, ConfirmReply, Proposal, ProposalReply

log = logging.getLogger(__name__)

# Called with (status, summary) so whoever started the PA can show what it is doing.
Report = Callable[[str, str], Awaitable[None]]
# Called with one sentence that belongs in the record of whatever the PA is working on (the meeting log).
Note = Callable[[str], Awaitable[None]]

CONFIRM_TIMEOUT = 600.0  # seconds a PA waits for its human before treating the slot as declined
EXTERNAL_TIMEOUT = 60.0  # seconds an outside assistant has to answer one request before we answer locally
NUDGE_TIMEOUT = 10.0  # seconds for the optional "check your inbox now" webhook call


async def _silent(*_: str) -> None:
    return None


class ExternalInbox(Protocol):
    """Where requests for an outside assistant (a dot, a Grok Bot) wait until that assistant fetches them.

    The outside assistant always initiates: it watches its owner's inbox and replies there. Whatever
    provides the inbox registers itself with `set_external_inbox`; without one, external PAs answer locally.
    """

    def connected(self, user_id: str) -> bool:
        """Has this user given an outside assistant access (an active connection token)?"""

    async def enqueue(self, user: User, op: str, params: dict, node_id: str | None = None) -> dict:
        """Store one request; returns it as a dict with at least `id` and `op`."""

    async def wait(self, request_id: str, timeout: float) -> dict | None:
        """The validated reply, or None when the assistant did not answer in time."""


_inbox: ExternalInbox | None = None
_nudges: set[asyncio.Task] = set()


def set_external_inbox(inbox: ExternalInbox | None) -> None:
    global _inbox
    _inbox = inbox


class PAAdapter(ABC):
    kind = "abstract"
    stub = False

    def __init__(self, user: User, report: Report | None = None, note: Note | None = None):
        self.user = user
        self.report = report or _silent
        self.note = note or _silent
        self.node_id: str | None = None  # the agent-tree node showing this PA, when its starter made one

    @abstractmethod
    async def get_availability(self, request: AvailabilityRequest) -> AvailabilityReply:
        """Free time in the window. Free slots only."""

    @abstractmethod
    async def propose(self, proposal: Proposal) -> ProposalReply:
        """Would the owner take this slot? The PA decides, or asks its human when it should not decide alone."""

    @abstractmethod
    async def confirm(self, proposal: Proposal) -> ConfirmReply:
        """The slot is final: write it to the owner's calendar."""

    @abstractmethod
    async def notify(self, text: str) -> None:
        """One-way information for the owner (scheduled, cancelled, ...)."""


class BuiltinAdapter(PAAdapter):
    """Our own PA. Works on whatever `calendar.provider_for(user)` returns."""

    kind = "builtin"

    def __init__(self, user: User, report: Report | None = None, note: Note | None = None):
        super().__init__(user, report, note)
        self.calendar = provider_for(user)

    async def _busy(self, start, end, ignore_meeting_id: str | None = None) -> list[slots.Interval]:
        events_ = await self.calendar.list_events(self.user.id, start, end)
        return [
            (datetime.fromisoformat(e["start"]), datetime.fromisoformat(e["end"]))
            for e in events_
            if not (ignore_meeting_id and e["meeting_id"] == ignore_meeting_id)
        ]

    async def get_availability(self, request: AvailabilityRequest) -> AvailabilityReply:
        busy = await self._busy(request.window_start, request.window_end)
        free = slots.free_slots(busy, request.window_start, request.window_end, self.user.timezone,
                                self.user.work_start, self.user.work_end, request.duration_minutes)
        return AvailabilityReply(slots=tuple(free))

    async def propose(self, proposal: Proposal) -> ProposalReply:
        user = self.user
        if await self._busy(proposal.start, proposal.end, ignore_meeting_id=proposal.meeting_id):
            return ProposalReply(status="declined")
        in_hours = slots.in_working_hours(proposal.start, proposal.end, user.timezone, user.work_start, user.work_end)
        config = user.pa_config or {}
        if in_hours and not config.get("always_ask"):
            return ProposalReply(status="accepted")

        when = fmt_slot(proposal.start, proposal.end, user.timezone)
        why = (f"That is outside your working hours ({user.work_start}–{user.work_end})." if not in_hours
               else "You asked to confirm every meeting yourself.")
        await self.report("waiting", f"Asking {user.name} to confirm {when}")
        decision = await decisions.ask_user(
            user.id,
            "meeting_confirm",
            f"{proposal.organizer} wants \"{proposal.title}\" on {when}. {why} Confirm?",
            ["confirm", "decline"],
            {"meeting_id": proposal.meeting_id, "slot_start": proposal.start.isoformat(),
             "slot_end": proposal.end.isoformat()},
            channels=config.get("channels"),  # e.g. ["sms"]; in-app only unless the user opted in
        )
        answer = await decisions.wait_for_answer(decision["id"], timeout=CONFIRM_TIMEOUT)
        if answer is None:
            async with SessionLocal() as session:
                row = await session.get(Decision, decision["id"])
                if row and row.status == "pending":
                    row.status = "expired"
                    await session.commit()
            return ProposalReply(status="declined", decided_by="timeout")
        accepted = answer.strip().lower() == "confirm"
        return ProposalReply(status="accepted" if accepted else "declined", decided_by="human")

    async def confirm(self, proposal: Proposal) -> ConfirmReply:
        await self.calendar.create_event(
            self.user.id, proposal.title, proposal.start, proposal.end,
            attendees=list(proposal.participants), notes=f"Scheduled by your PA for {proposal.organizer}.",
            source="meeting", meeting_id=proposal.meeting_id,
        )
        return ConfirmReply(written=True)

    async def notify(self, text: str) -> None:
        events.publish(f"user:{self.user.id}", "pa.notification", {"user_id": self.user.id, "text": text})


def nudge_headers(key: str, body: str, message_id: str | None = None, timestamp: int | None = None) -> dict:
    """Headers for the wake-up call. A `whsec_` key is a signing secret (Standard Webhooks, which Grok
    routines use): the call is signed with it. Any other key is sent as a bearer token."""
    headers = {"Content-Type": "application/json"}
    if not key.startswith("whsec_"):
        return headers | {"Authorization": f"Bearer {key}"}
    message_id = message_id or f"msg_{uuid.uuid4().hex}"
    stamp = str(timestamp or int(time.time()))
    secret = base64.b64decode(key.removeprefix("whsec_"))
    digest = hmac.new(secret, f"{message_id}.{stamp}.{body}".encode(), hashlib.sha256).digest()
    signature = base64.b64encode(digest).decode()
    return headers | {"webhook-id": message_id, "webhook-timestamp": stamp, "webhook-signature": f"v1,{signature}"}


async def post_nudge(url: str, key: str, payload: dict) -> None:
    """Tell an assistant that can be woken by webhook to look at its inbox now. Best effort."""
    try:
        if not url.startswith(("https://", "http://")):
            raise ValueError("webhook_url must be an http(s) URL")
        body = json.dumps(payload, separators=(",", ":"))
        async with httpx.AsyncClient(timeout=NUDGE_TIMEOUT) as client:
            response = await client.post(url, content=body, headers=nudge_headers(key, body))
        if response.status_code >= 400:  # a 2xx only means "accepted"; the answer arrives through the inbox
            log.warning("nudge for request %s was refused: HTTP %s", payload.get("request_id"), response.status_code)
    except Exception as exc:  # noqa: BLE001  (a failed nudge must never fail the request)
        log.warning("nudge for request %s failed: %r", payload.get("request_id"), exc)


class ExternalAdapter(BuiltinAdapter):
    """A PA that lives in an outside product which already holds the owner's real calendar and mail.

    We cannot reach into such a product, so each operation is put in the owner's PA inbox and the adapter
    waits for the outside assistant to fetch it and reply. When no assistant is connected, or it does not
    answer within `EXTERNAL_TIMEOUT`, the adapter answers like the built-in PA from the workspace's own copy
    of the calendar and says so through `note`, so a meeting never hangs on an absent assistant.

    Replies are mapped onto the types in `types.py`: free intervals and yes/no, nothing else.
    """

    product = "outside assistant"

    def __init__(self, user: User, report: Report | None = None, note: Note | None = None):
        super().__init__(user, report, note)
        self.absent = False  # set after the first missed request: later ones are not waited for
        self._noted = False

    @property
    def stub(self) -> bool:
        """True while nothing outside is connected, i.e. the local calendar stands in for the assistant."""
        return not (_inbox and self.user.id and _inbox.connected(self.user.id))

    async def _note_once(self, text: str) -> None:
        if not self._noted:
            self._noted = True
            await self.note(text)

    async def _send(self, op: str, params: dict) -> dict | None:
        try:
            item = await _inbox.enqueue(self.user, op, params, node_id=self.node_id)
            await self._nudge(item)
            return item
        except Exception:
            log.exception("could not queue %s for %s's %s", op, self.user.name, self.product)
            return None

    async def _nudge(self, item: dict) -> None:
        """Hook for products that can be told to check their inbox now. Must not block or raise."""

    async def _ask(self, op: str, params: dict) -> dict | None:
        """Queue one request and wait for the outside assistant's reply. None means: answer locally."""
        name = self.user.name
        if self.stub:
            await self._note_once(f"{name} has no {self.product} connected yet, so the workspace calendar "
                                  f"answers for {name}.")
            return None
        if self.absent:
            return None
        item = await self._send(op, params)
        # An assistant that only checks every few minutes needs longer; its owner sets that in pa_config.
        timeout = float((self.user.pa_config or {}).get("reply_timeout_seconds") or EXTERNAL_TIMEOUT)
        reply = await _inbox.wait(item["id"], timeout) if item else None
        if reply is None:
            self.absent = True
            await self._note_once(f"{name}'s {self.product} did not answer within {timeout:g} s, so "
                                  f"the workspace calendar answers for {name} in this request.")
        return reply

    async def get_availability(self, request: AvailabilityRequest) -> AvailabilityReply:
        reply = await self._ask("get_availability", {
            **request.model_dump(mode="json"), "timezone": self.user.timezone,
            "work_start": self.user.work_start, "work_end": self.user.work_end,
        })
        if reply is None:
            return await super().get_availability(request)
        # The assistant sends free intervals; everything else in the window counts as busy. From there on
        # the same arithmetic as the built-in PA applies (working hours, minimum length).
        free = [(datetime.fromisoformat(i["start"]), datetime.fromisoformat(i["end"])) for i in reply["free"]]
        busy = slots.subtract([(request.window_start, request.window_end)], free)
        return AvailabilityReply(slots=tuple(slots.free_slots(
            busy, request.window_start, request.window_end, self.user.timezone, self.user.work_start,
            self.user.work_end, request.duration_minutes)))

    async def propose(self, proposal: Proposal) -> ProposalReply:
        if (self.user.pa_config or {}).get("always_ask"):
            # The owner confirms every meeting in person: the question goes to their own inbox, not the assistant's.
            return await super().propose(proposal)
        reply = await self._ask("propose", proposal.model_dump(mode="json"))
        if reply is None:
            return await super().propose(proposal)
        return ProposalReply(status=reply["status"], decided_by=reply.get("decided_by", "pa"))

    async def confirm(self, proposal: Proposal) -> ConfirmReply:
        """The outside assistant writes the owner's real calendar. The workspace keeps its own copy as well,
        which is what answers the next time the assistant is away."""
        if not self.stub:
            params = proposal.model_dump(mode="json")
            if self.absent:  # leave it in the inbox for when the assistant is back; do not wait again
                await self._send("confirm", params)
            else:
                await self._ask("confirm", params)
        return await super().confirm(proposal)

    async def notify(self, text: str) -> None:
        if not self.stub:
            await self._send("notify", {"text": text})
        await super().notify(text)


class DotsAdapter(ExternalAdapter):
    """A ChatGPT dot. It can only pull: it watches the inbox on a schedule or with a long poll."""

    kind = "dots"
    product = "dot"


class GrokAdapter(ExternalAdapter):
    """A Grok Bot. It watches the inbox like a dot; if the owner stored a routine webhook in
    `pa_config` (`webhook_url`, `webhook_key`), it is also told at once that something is waiting."""

    kind = "grok"
    product = "Grok Bot"

    async def _nudge(self, item: dict) -> None:
        config = self.user.pa_config or {}
        url, key = config.get("webhook_url"), config.get("webhook_key")
        if url and key:
            task = asyncio.create_task(post_nudge(url, key, {"request_id": item["id"], "op": item["op"]}))
            _nudges.add(task)
            task.add_done_callback(_nudges.discard)


ADAPTERS: dict[str, type[PAAdapter]] = {"builtin": BuiltinAdapter, "dots": DotsAdapter, "grok": GrokAdapter}


def adapter_for(user: User, report: Report | None = None, note: Note | None = None) -> PAAdapter:
    return ADAPTERS.get(user.pa_kind, BuiltinAdapter)(user, report, note)
