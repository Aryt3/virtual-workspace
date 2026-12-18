"""Turn typed PA replies into the sentences shown in logs and channels. Input is slots and literals only,
so nothing written here can contain calendar details."""

from collections.abc import Sequence
from datetime import datetime
from zoneinfo import ZoneInfo

from .types import ProposalReply, Slot


def fmt_slot(start: datetime, end: datetime, tz: str) -> str:
    zone = ZoneInfo(tz)
    start, end = start.astimezone(zone), end.astimezone(zone)
    day = f"{start:%a} {start.day} {start:%b}"
    tail = f"{end:%H:%M}" if end.date() == start.date() else f"{end:%a} {end:%H:%M}"
    return f"{day} {start:%H:%M}–{tail} {start:%Z}"


def fmt_moment(moment: datetime, tz: str) -> str:
    moment = moment.astimezone(ZoneInfo(tz))
    return f"{moment:%a} {moment.day} {moment:%b} {moment:%H:%M}"


def availability_text(name: str, slots: Sequence[Slot], tz: str, limit: int = 6) -> str:
    preferred = [s for s in slots if s.preferred]
    extra = len(slots) - len(preferred)
    if not slots:
        return f"{name} has no free time in that window."
    shown = "; ".join(fmt_slot(s.start, s.end, tz) for s in preferred[:limit])
    more = f" (+{len(preferred) - limit} more)" if len(preferred) > limit else ""
    text = f"{name} is free: {shown}{more}." if preferred else f"{name} has no free time inside working hours."
    if extra:
        text += f" Outside working hours, {extra} more window{'s' if extra != 1 else ''} could work if {name} agrees."
    return text


def proposal_reply_text(name: str, reply: ProposalReply) -> str:
    if reply.status == "accepted":
        return f"Works for {name}." if reply.decided_by == "pa" else f"{name} confirmed personally."
    if reply.decided_by == "human":
        return f"{name} declined this slot."
    if reply.decided_by == "timeout":
        return f"{name} did not answer in time, so this slot is out."
    return f"{name} is not free at that time any more."
