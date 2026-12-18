"""Everything that crosses the PA <-> manager boundary.

The privacy rule of this module is enforced here, by shape: a PA's replies are built only from datetimes,
booleans and fixed literals. There is no string field an event title, attendee or reason could travel in.
`tests/test_pa_privacy.py` asserts that, so adding a free-text field to a reply fails the build.
"""

from datetime import datetime
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict


class _Frozen(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


# ---- manager -> PA ----------------------------------------------------------------------------------


class AvailabilityRequest(_Frozen):
    meeting_id: str
    window_start: datetime
    window_end: datetime
    duration_minutes: int


class Proposal(_Frozen):
    meeting_id: str
    title: str
    start: datetime
    end: datetime
    organizer: str
    participants: tuple[str, ...]  # display names


# ---- PA -> manager (no free text, by design) --------------------------------------------------------


class Slot(_Frozen):
    """A stretch of time the owner is free. `preferred` is False outside the owner's working hours."""

    start: datetime
    end: datetime
    preferred: bool = True


class AvailabilityReply(_Frozen):
    slots: tuple[Slot, ...]


class ProposalReply(_Frozen):
    status: Literal["accepted", "declined"]
    decided_by: Literal["pa", "human", "timeout"] = "pa"


class ConfirmReply(_Frozen):
    written: bool


REPLY_TYPES = (Slot, AvailabilityReply, ProposalReply, ConfirmReply)


# ---- what the temporary manager works with ----------------------------------------------------------


class Candidate(_Frozen):
    start: datetime
    end: datetime
    outside_hours_for: tuple[str, ...] = ()  # user ids for whom this is outside working hours


class MeetingRequest(_Frozen):
    meeting_id: str
    title: str
    duration_minutes: int
    window_start: datetime
    window_end: datetime
    organizer: str
    note: str = ""
    display_tz: str = "UTC"


class PAHandle(Protocol):
    """One participant's PA as the manager sees it: an address to send the four messages to."""

    user_id: str
    name: str  # the owner's name
    label: str  # e.g. "Ben's PA"

    async def get_availability(self, request: AvailabilityRequest) -> AvailabilityReply: ...
    async def propose(self, proposal: Proposal) -> ProposalReply: ...
    async def confirm(self, proposal: Proposal) -> ConfirmReply: ...
    async def notify(self, text: str) -> None: ...


class ManagerIO(Protocol):
    """Where the temporary manager records its work. The only thing it can read back is what humans
    said out loud in a shared channel (`remarks`); there is no path from here to a calendar."""

    async def log(self, sender: str, to: str, text: str, kind: str = "message",
                  data: dict | None = None) -> None:
        """`data` is the same statement in typed form for the UI (free slots, the proposed slot, yes/no),
        built from the reply types above and never from free text."""
    async def status(self, status: str, slot_start: datetime | None = None, slot_end: datetime | None = None,
                     summary: str | None = None) -> None: ...
    async def node(self, status: str, summary: str) -> None: ...
    async def remember(self, kind: str, text: str) -> None: ...
    async def remarks(self) -> list[str]: ...
    async def discuss(self, options: int) -> None:
        """Called once free time is in and `options` common slots exist, before the first proposal. Returns
        when the manager should go on: at once when brokered, after the people had their say in a room."""
