"""Slot arithmetic. Plain code, no model, no database: intervals in, intervals out."""

from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from .types import Candidate, Slot

Interval = tuple[datetime, datetime]


def parse_hhmm(value: str) -> time:
    hours, minutes = value.split(":")[:2]
    return time(int(hours), int(minutes))


def merge(intervals: Iterable[Interval]) -> list[Interval]:
    out: list[Interval] = []
    for start, end in sorted(i for i in intervals if i[0] < i[1]):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def intersect(a: Sequence[Interval], b: Sequence[Interval]) -> list[Interval]:
    """Both inputs must be merged (sorted, non-overlapping)."""
    out, i, j = [], 0, 0
    while i < len(a) and j < len(b):
        start, end = max(a[i][0], b[j][0]), min(a[i][1], b[j][1])
        if start < end:
            out.append((start, end))
        if a[i][1] < b[j][1]:
            i += 1
        else:
            j += 1
    return out


def subtract(a: Iterable[Interval], b: Iterable[Interval]) -> list[Interval]:
    cut = merge(b)
    out: list[Interval] = []
    for start, end in merge(a):
        cursor = start
        for busy_start, busy_end in cut:
            if busy_end <= cursor or busy_start >= end:
                continue
            if busy_start > cursor:
                out.append((cursor, busy_start))
            cursor = max(cursor, busy_end)
        if cursor < end:
            out.append((cursor, end))
    return out


def covers(intervals: Iterable[Interval], start: datetime, end: datetime) -> bool:
    return any(s <= start and end <= e for s, e in intervals)


def daily_windows(
    window_start: datetime, window_end: datetime, tz: str, day_start: time, day_end: time
) -> list[Interval]:
    """`day_start`-`day_end` in local time on every weekday, clipped to the window, as UTC intervals."""
    zone = ZoneInfo(tz)
    day = window_start.astimezone(zone).date() - timedelta(days=1)
    last = window_end.astimezone(zone).date()
    out: list[Interval] = []
    while day <= last:
        if day.weekday() < 5:
            start = datetime.combine(day, day_start, zone)
            end = datetime.combine(day, day_end, zone)
            if end <= start:  # hours that run past midnight
                end += timedelta(days=1)
            start, end = max(start, window_start), min(end, window_end)
            if start < end:
                out.append((start.astimezone(UTC), end.astimezone(UTC)))
        day += timedelta(days=1)
    return merge(out)


def stretch_hours(work_start: time, work_end: time) -> tuple[time, time]:
    """The widest hours a PA will even offer (flagged as not preferred): 2h earlier, 3h later, 06:00-22:00."""
    start, end = work_start.hour * 60 + work_start.minute, work_end.hour * 60 + work_end.minute
    if end <= start:
        return work_start, work_end
    early, late = min(start, max(start - 120, 6 * 60)), max(end, min(end + 180, 22 * 60))
    return time(early // 60, early % 60), time(late // 60, late % 60)


def in_working_hours(start: datetime, end: datetime, tz: str, work_start: str, work_end: str) -> bool:
    pad = timedelta(days=1)
    windows = daily_windows(start - pad, end + pad, tz, parse_hhmm(work_start), parse_hhmm(work_end))
    return covers(windows, start, end)


def free_slots(
    busy: Iterable[Interval],
    window_start: datetime,
    window_end: datetime,
    tz: str,
    work_start: str,
    work_end: str,
    duration_minutes: int = 0,
) -> list[Slot]:
    """Free time in the window. Inside working hours -> preferred; the stretch around them -> not preferred.

    Free blocks too short for the meeting are left out, so the reply says no more than it has to.
    """
    busy = merge(busy)
    start_t, end_t = parse_hhmm(work_start), parse_hhmm(work_end)
    work = daily_windows(window_start, window_end, tz, start_t, end_t)
    reachable = daily_windows(window_start, window_end, tz, *stretch_hours(start_t, end_t))
    preferred = subtract(work, busy)
    other = subtract(subtract(reachable, busy), work)
    need = timedelta(minutes=duration_minutes)
    usable = [block for block in merge([*preferred, *other]) if block[1] - block[0] >= need]
    slots = [Slot(start=s, end=e, preferred=True) for s, e in intersect(preferred, usable)]
    slots += [Slot(start=s, end=e, preferred=False) for s, e in intersect(other, usable)]
    return sorted(slots, key=lambda slot: slot.start)


def _ceil_to_grid(moment: datetime, step: timedelta) -> datetime:
    epoch = datetime(1970, 1, 1, tzinfo=UTC)
    return epoch + -(-(moment - epoch) // step) * step


def candidates(
    availability: Mapping[str, Sequence[Slot]], duration_minutes: int, step_minutes: int = 30, limit: int = 200
) -> list[Candidate]:
    """Start times that work for everyone, best first: fewest people outside working hours, then earliest."""
    if not availability:
        return []
    duration, step = timedelta(minutes=duration_minutes), timedelta(minutes=step_minutes)
    preferred = {uid: merge((s.start, s.end) for s in slots if s.preferred) for uid, slots in availability.items()}
    everything = [merge((s.start, s.end) for s in slots) for slots in availability.values()]
    common = everything[0]
    for other in everything[1:]:
        common = intersect(common, other)
    out: list[Candidate] = []
    for block_start, block_end in common:
        start = _ceil_to_grid(block_start, step)
        while start + duration <= block_end:
            end = start + duration
            outside = tuple(uid for uid, windows in preferred.items() if not covers(windows, start, end))
            out.append(Candidate(start=start, end=end, outside_hours_for=outside))
            start += step
    out.sort(key=lambda c: (len(c.outside_hours_for), c.start))
    return out[:limit]
