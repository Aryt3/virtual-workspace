"""The temporary manager: spawned for one meeting, gone when it is settled.

PRIVACY BOUNDARY. This file must stay unable to read a calendar. It imports only the message types, the
slot arithmetic, the text renderer and the model wrapper; it reaches participants only through `PAHandle`
(four messages) and records its work through `ManagerIO`. `tests/test_pa_privacy.py` checks the imports.
"""

import asyncio
import logging
from collections.abc import Sequence

from app.core.config import settings

from . import llm, slots
from .render import availability_text, fmt_moment, fmt_slot, proposal_reply_text
from .types import AvailabilityRequest, Candidate, ManagerIO, MeetingRequest, PAHandle, Proposal

log = logging.getLogger(__name__)

ME = "Temporary manager"
EVERYONE = "All PAs"
PERMANENT = "Project manager"
MAX_ROUNDS = 4  # proposals before giving up
OPTIONS = 6  # candidates shown to the model per round
OPTIONS_WITH_REMARKS = 40  # when people said what they prefer, the model needs the later slots too

SYSTEM = (
    "You are a temporary meeting manager. You were created to schedule one meeting and you cannot see "
    "anyone's calendar or mail: you only know the free slots each participant's assistant sent you. "
    "Be brief and concrete."
)
CHOICE_SCHEMA = {
    "type": "object",
    "properties": {
        "index": {"type": "integer", "description": "Number of the chosen option."},
        "message": {"type": "string", "description": "One sentence to the assistants on why this slot."},
    },
    "required": ["index", "message"],
    "additionalProperties": False,
}


async def run_temporary_manager(req: MeetingRequest, pas: Sequence[PAHandle], io: ManagerIO) -> None:
    try:
        await _run(req, pas, io)
    except Exception:
        log.exception("temporary manager crashed for meeting %s", req.meeting_id)
        await _finish(req, pas, io, None, "the temporary manager hit an internal error", [])


async def _gather(pas: Sequence[PAHandle], call) -> dict:
    """Send the same message to every PA at once. A PA that errors counts as no answer (None)."""
    results = await asyncio.gather(*(call(pa) for pa in pas), return_exceptions=True)
    out = {}
    for pa, result in zip(pas, results):
        if isinstance(result, BaseException):
            log.warning("%s did not answer: %r", pa.label, result)
            result = None
        out[pa.user_id] = result
    return out


async def _run(req: MeetingRequest, pas: Sequence[PAHandle], io: ManagerIO) -> None:
    tz = req.display_tz
    names = {pa.user_id: pa.name for pa in pas}
    transcript: list[str] = []

    async def say(sender: str, to: str, text: str, kind: str, data: dict | None = None) -> None:
        transcript.append(f"{sender} -> {to}: {text}")
        await io.log(sender, to, text, kind, data)

    # 1. Ask every PA for free time.
    window = f"{fmt_moment(req.window_start, tz)} and {fmt_moment(req.window_end, tz)} ({tz})"
    note = f" Context from {req.organizer}: {req.note}" if req.note else ""
    await io.node("running", f"Asking {len(pas)} PAs for free time")
    await say(ME, EVERYONE,
              f"{req.organizer} needs \"{req.title}\" ({req.duration_minutes} min) with "
              f"{', '.join(names.values())}, between {window}.{note} Please send free time only, no event details.",
              "request")
    ask = AvailabilityRequest(meeting_id=req.meeting_id, window_start=req.window_start,
                              window_end=req.window_end, duration_minutes=req.duration_minutes)

    async def availability(pa: PAHandle):
        reply = await pa.get_availability(ask)
        await say(pa.label, ME, availability_text(pa.name, reply.slots, tz), "availability",
                  {"user_id": pa.user_id, "slots": [slot.model_dump(mode="json") for slot in reply.slots]})
        return reply

    replies = await _gather(pas, availability)
    silent = [names[uid] for uid, reply in replies.items() if reply is None]
    if silent:
        return await _finish(req, pas, io, None, f"no answer from the PA of {', '.join(silent)}", transcript)

    # 2. Intersect in plain code.
    remaining = slots.candidates({uid: reply.slots for uid, reply in replies.items()}, req.duration_minutes)
    if not remaining:
        await say(ME, EVERYONE, "There is no time in that window when everyone is free.", "note")
        return await _finish(req, pas, io, None, "no common free slot in the requested window", transcript)
    # 3. In a shared room the people get a moment to say what they prefer; elsewhere this returns at once.
    await io.discuss(len(remaining))
    await io.status("confirming")

    # 4. Propose, and fall through to the next slot when someone declines.
    declined: list[str] = []
    for round_no in range(1, MAX_ROUNDS + 1):
        await io.node("running", f"Proposal {round_no}: choosing among {len(remaining)} common slots")
        remarks = await io.remarks()
        shortlist = remaining[:OPTIONS_WITH_REMARKS if remarks else OPTIONS]
        choice, message = await _choose(req, shortlist, names, declined, remarks)
        when = fmt_slot(choice.start, choice.end, tz)
        await io.status("confirming", choice.start, choice.end)  # the slot on the table, for calendars to hold
        span = {"start": choice.start.isoformat(), "end": choice.end.isoformat()}
        await say(ME, EVERYONE, f"Proposal {round_no}: {when}. {message}", "proposal", {"slot": span})
        proposal = Proposal(meeting_id=req.meeting_id, title=req.title, start=choice.start, end=choice.end,
                            organizer=req.organizer, participants=tuple(names.values()))

        async def propose(pa: PAHandle, proposal: Proposal = proposal):
            reply = await pa.propose(proposal)
            await say(pa.label, ME, proposal_reply_text(pa.name, reply), "reply",
                      {"user_id": pa.user_id, "accepted": reply.status == "accepted", "decided_by": reply.decided_by})
            return reply

        await io.node("waiting", f"Proposed {when}; waiting for {len(pas)} PAs")
        answers = await _gather(pas, propose)
        if all(reply is not None and reply.status == "accepted" for reply in answers.values()):
            await _gather(pas, lambda pa, proposal=proposal: pa.confirm(proposal))
            await say(ME, EVERYONE, f"Confirmed: \"{req.title}\" on {when}. It is in every calendar.", "confirm",
                      {"slot": span})
            return await _finish(req, pas, io, choice, "", transcript)

        refused = [names[uid] for uid, reply in answers.items() if reply is None or reply.status != "accepted"]
        declined.append(f"{when} (declined for {', '.join(refused)})")
        # A slot overlapping one that was just refused would very likely be refused too.
        remaining = [c for c in remaining if c.end <= choice.start or c.start >= choice.end]
        if not remaining:
            await say(ME, EVERYONE, "No other common slot is left.", "note")
            return await _finish(req, pas, io, None, "every common slot was declined", transcript)

    await _finish(req, pas, io, None, f"no agreement after {MAX_ROUNDS} proposals", transcript)


async def _choose(req: MeetingRequest, options: Sequence[Candidate], names: dict[str, str],
                  declined: Sequence[str], remarks: Sequence[str]) -> tuple[Candidate, str]:
    """Model picks among candidates that code already proved feasible. Fallback: the first (best, earliest)."""

    def outside(candidate: Candidate) -> str:
        who = ", ".join(names[uid] for uid in candidate.outside_hours_for)
        return f" (outside working hours for {who}; they will be asked personally)" if who else ""

    fallback = "Earliest time that works for everyone." + (outside(options[0]) and " One person will be asked.")
    if len(options) == 1 and not llm.available():
        return options[0], fallback
    lines = [f"{i}. {fmt_slot(c.start, c.end, req.display_tz)}{outside(c)}" for i, c in enumerate(options, 1)]
    prompt = (
        f"Meeting: \"{req.title}\", {req.duration_minutes} minutes, requested by {req.organizer}.\n"
        f"Participants: {', '.join(names.values())}.\n"
        + (f"Organizer's note: {req.note}\n" if req.note else "")
        + (f"Already declined: {'; '.join(declined)}\n" if declined else "")
        + ("Said by people in the shared channel:\n" + "\n".join(f"- {r}" for r in remarks) + "\n" if remarks else "")
        + "Everyone is free in each of these options:\n" + "\n".join(lines) + "\n\n"
        "Choose one. Prefer options inside everyone's working hours and honour the note and any remarks. "
        "The message must not repeat the date or time; the system adds it."
    )
    answer = await llm.ask_json(settings.model_heavy, SYSTEM, prompt, CHOICE_SCHEMA)
    try:
        index = int(answer["index"])
        message = str(answer["message"]).strip()
        if 1 <= index <= len(options) and message:
            return options[index - 1], message
    except (TypeError, KeyError, ValueError):
        pass
    return options[0], fallback


async def _finish(req: MeetingRequest, pas: Sequence[PAHandle], io: ManagerIO, slot: Candidate | None,
                  reason: str, transcript: Sequence[str]) -> None:
    """Report the outcome, leave a note in the permanent manager's memory, and end."""
    people = ", ".join(pa.name for pa in pas)
    if slot:
        when = fmt_slot(slot.start, slot.end, req.display_tz)
        await io.status("scheduled", slot.start, slot.end)
        fallback = f"Scheduled \"{req.title}\" ({req.duration_minutes} min) for {when} with {people}."
        outcome = f"SCHEDULED for {when}"
    else:
        await io.status("failed")
        fallback = f"Could not schedule \"{req.title}\" with {people}: {reason}."
        outcome = f"FAILED: {reason}"
    await io.node("running", "Writing a summary for the project manager")
    summary = None
    if transcript:
        summary = await llm.ask_text(
            settings.model_heavy, SYSTEM,
            f"You have finished. Outcome: {outcome}.\nMeeting: \"{req.title}\" requested by {req.organizer}.\n"
            "Transcript:\n" + "\n".join(transcript) + "\n\n"
            "Write the note the permanent project manager keeps in memory: two or three plain sentences with the "
            "outcome, the exact time and time zone if scheduled, who had to be asked or declined, and anything "
            "worth knowing next time. No preamble, no markdown.",
        )
    summary = summary or fallback
    await io.remember("meeting" if slot else "meeting_failed", summary)
    await io.log(ME, PERMANENT, summary, "summary")
    notice = fallback if slot else f"{fallback} Nothing was added to your calendar."
    await _gather(pas, lambda pa: pa.notify(notice))
    await io.status("scheduled" if slot else "failed", slot.start if slot else None, slot.end if slot else None,
                    summary=summary)
    await io.node("done" if slot else "failed", summary)
