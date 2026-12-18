"""PA adapters. One small, transport-agnostic interface with four operations; `User.pa_kind` picks the class.

An adapter speaks for exactly one user. What it returns is restricted by `types.py` to free slots and
yes/no answers, whatever product sits behind it.
"""

from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from datetime import datetime

from app.core import decisions, events
from app.core.db import SessionLocal
from app.core.models import Decision, User

from . import slots
from .calendar import provider_for
from .render import fmt_slot
from .types import AvailabilityReply, AvailabilityRequest, ConfirmReply, Proposal, ProposalReply

# Called with (status, summary) so whoever started the PA can show what it is doing.
Report = Callable[[str, str], Awaitable[None]]

CONFIRM_TIMEOUT = 600.0  # seconds a PA waits for its human before treating the slot as declined


async def _silent(status: str, summary: str) -> None:
    return None


class PAAdapter(ABC):
    kind = "abstract"
    stub = False

    def __init__(self, user: User, report: Report | None = None):
        self.user = user
        self.report = report or _silent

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

    def __init__(self, user: User, report: Report | None = None):
        super().__init__(user, report)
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


class _ExternalStub(BuiltinAdapter):
    """STUB. The real adapter will forward the four operations to the external PA product, which already
    holds the user's mail and calendar, and map its answers onto the reply types in `types.py`.

    Until that transport exists the stub answers from the local calendar exactly like the built-in PA, so a
    demo user marked `dots` or `grok` still schedules. Nothing here talks to Dots or Grok.
    """

    stub = True


class DotsAdapter(_ExternalStub):
    """STUB for Dots. See `_ExternalStub`; connection settings will come from `user.pa_config`."""

    kind = "dots"


class GrokAdapter(_ExternalStub):
    """STUB for the Grok bot. See `_ExternalStub`; connection settings will come from `user.pa_config`."""

    kind = "grok"


ADAPTERS: dict[str, type[PAAdapter]] = {"builtin": BuiltinAdapter, "dots": DotsAdapter, "grok": GrokAdapter}


def adapter_for(user: User, report: Report | None = None) -> PAAdapter:
    return ADAPTERS.get(user.pa_kind, BuiltinAdapter)(user, report)
