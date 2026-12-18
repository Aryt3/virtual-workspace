"""Everything that crosses the boundary to an outside assistant, by shape.

Params are what we send with each inbox request; reply models are what we accept back. Replies forbid
unknown fields, and an availability reply has room for datetimes only, so event details cannot be sent
even by mistake. This mirrors `pa/types.py`: free time only.
"""

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

OPS = ("get_availability", "propose", "confirm", "notify", "task_offer", "message")


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---- what we send ------------------------------------------------------------------------------------


class AvailabilityParams(_Strict):
    meeting_id: str
    window_start: datetime
    window_end: datetime
    duration_minutes: int
    timezone: str  # the owner's, as set in the workspace
    work_start: str
    work_end: str


class ProposalParams(_Strict):
    """For `propose` (would the owner take this slot?) and `confirm` (it is final: write it down)."""

    meeting_id: str
    title: str
    start: datetime
    end: datetime
    organizer: str
    participants: list[str]


class NotifyParams(_Strict):
    text: str


class QuestionParams(_Strict):
    """For `task_offer` and `message`: a question for the owner that the PA relays."""

    decision_id: str
    kind: str
    question: str
    options: list[str]
    context: dict


PARAMS = {"get_availability": AvailabilityParams, "propose": ProposalParams, "confirm": ProposalParams,
          "notify": NotifyParams, "task_offer": QuestionParams, "message": QuestionParams}


# ---- what we accept back -----------------------------------------------------------------------------


class FreeInterval(_Strict):
    """A stretch of time the owner is free. Two instants and nothing else."""

    start: AwareDatetime = Field(description="ISO 8601 with UTC offset, e.g. 2027-01-11T14:00:00+01:00")
    end: AwareDatetime = Field(description="ISO 8601 with UTC offset; must be after start")

    @model_validator(mode="after")
    def _ordered(self):
        if self.end <= self.start:
            raise ValueError("end must be after start")
        return self


class AvailabilityReply(_Strict):
    free: list[FreeInterval] = Field(max_length=500)


class ProposalReply(_Strict):
    status: Literal["accepted", "declined"]
    decided_by: Literal["pa", "human"] = "pa"


class ConfirmReply(_Strict):
    written: bool


class OwnerAnswer(_Strict):
    answer: str = Field(min_length=1, max_length=2000)


class Ack(_Strict):
    pass


REPLIES = {"get_availability": AvailabilityReply, "propose": ProposalReply, "confirm": ConfirmReply,
           "notify": Ack, "task_offer": OwnerAnswer, "message": OwnerAnswer}

REPLY_FORMAT = {
    "get_availability": 'Reply {"free": [{"start": ISO, "end": ISO}, ...]}: every stretch inside the window when '
                        "your owner is free, with UTC offsets. No titles, attendees, locations or reasons; any "
                        "other field is rejected. An empty list means no free time.",
    "propose": 'Reply {"status": "accepted" | "declined", "decided_by": "pa" | "human"}. Decide yourself when the '
               'slot is free and inside working hours; otherwise ask your owner and send "human".',
    "confirm": 'The slot is final. Add the meeting to your owner\'s calendar, then reply {"written": true} '
               "(false if you could not).",
    "notify": "Information for your owner. Pass it on. No reply needed.",
    "task_offer": 'Ask your owner, then reply {"answer": "accept"} or {"answer": "delegate"}.',
    "message": 'Ask your owner, then reply {"answer": "..."} with one of the options (or free text if there '
               "are none).",
}
