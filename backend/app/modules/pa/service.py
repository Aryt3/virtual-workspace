"""The central manager's side of scheduling: accept a request, spawn a temporary manager for it, and give
that manager its only two things: PA handles to message and a place to record its work."""

import asyncio
import logging
import os
from datetime import datetime, timedelta

from sqlalchemy import select

from app.core import events
from app.core.agent_tree import upsert_node
from app.core.db import SessionLocal
from app.core.models import Project, User, now

from . import channels, manager, slots
from .adapters import adapter_for
from .models import Channel, ChannelMessage, Meeting, meeting_dict, utc
from .render import availability_text, fmt_slot, proposal_reply_text
from .types import (
    AvailabilityReply,
    AvailabilityRequest,
    ConfirmReply,
    MeetingRequest,
    Proposal,
    ProposalReply,
)

log = logging.getLogger(__name__)

ACTIVE = ("collecting", "confirming")
# Room mode: how long people have to say what they prefer before the manager proposes. 0 skips the wait.
ROOM_WINDOW_SECONDS = float(os.environ.get("PA_ROOM_WINDOW_SECONDS", "20"))
_tasks: dict[str, asyncio.Task] = {}
_rooms: dict[str, "ChannelIO"] = {}  # meetings whose room is waiting for remarks right now


def _topics(meeting: dict) -> list[str]:
    out = ["global", *(f"user:{uid}" for uid in meeting["participant_ids"])]
    if meeting["project_id"]:
        out.append(f"project:{meeting['project_id']}")
    return out


async def get_meeting(meeting_id: str) -> dict | None:
    async with SessionLocal() as session:
        meeting = await session.get(Meeting, meeting_id)
        return meeting_dict(meeting) if meeting else None


async def list_meetings(project_id: str | None = None, user_id: str | None = None) -> list[dict]:
    async with SessionLocal() as session:
        query = select(Meeting).order_by(Meeting.created_at.desc())
        if project_id:
            query = query.where(Meeting.project_id == project_id)
        rows = [meeting_dict(m) for m in (await session.scalars(query)).all()]
    return [m for m in rows if not user_id or user_id in m["participant_ids"]]


async def active_meeting_for_channel(channel_id: str) -> dict | None:
    async with SessionLocal() as session:
        meeting = await session.scalar(
            select(Meeting).where(Meeting.channel_id == channel_id, Meeting.status.in_(ACTIVE))
        )
        return meeting_dict(meeting) if meeting else None


async def wait(meeting_id: str) -> dict | None:
    """Wait for a meeting's temporary manager to end (tests and scripts)."""
    task = _tasks.get(meeting_id)
    if task:
        await asyncio.shield(task)
    return await get_meeting(meeting_id)


class MeetingIO:
    """ManagerIO for the brokered flow: everything lands in the meeting's log and status."""

    def __init__(self, meeting: dict, node_id: str):
        self.meeting_id, self.project_id, self.node_id = meeting["id"], meeting["project_id"], node_id
        self._lock = asyncio.Lock()

    async def _update(self, **fields) -> dict:
        async with self._lock, SessionLocal() as session:
            meeting = await session.get(Meeting, self.meeting_id)
            entry = fields.pop("log_entry", None)
            if entry:
                meeting.log = [*meeting.log, entry]
            for key, value in fields.items():
                setattr(meeting, key, value)
            await session.commit()
            data = meeting_dict(meeting)
        events.publish(_topics(data), "meeting.updated", data)
        return data

    async def log(self, sender: str, to: str, text: str, kind: str = "message", data: dict | None = None) -> None:
        entry = {"from": sender, "to": to, "text": text, "at": now().isoformat(), "kind": kind}
        if data:
            entry["data"] = data
        await self._update(log_entry=entry)

    async def status(self, status: str, slot_start: datetime | None = None, slot_end: datetime | None = None,
                     summary: str | None = None) -> None:
        fields = {"status": status, "slot_start": utc(slot_start), "slot_end": utc(slot_end)}
        if summary is not None:
            fields["summary"] = summary
        await self._update(**fields)

    async def node(self, status: str, summary: str) -> None:
        await upsert_node(self.node_id, status=status, summary=summary)

    async def remember(self, kind: str, text: str) -> None:
        await channels.remember(self.project_id, kind, text, self.meeting_id)

    async def remarks(self) -> list[str]:
        return []

    async def discuss(self, options: int) -> None:
        return None  # brokered: nobody else is listening


class ChannelIO(MeetingIO):
    """ManagerIO for channel mode: the manager's own messages are also posted in the room. PAs post their
    own replies there (see `ChannelPA`), and what humans say in the room comes back through `remarks`."""

    def __init__(self, meeting: dict, node_id: str, names: dict[str, str]):
        super().__init__(meeting, node_id)
        self.channel_id, self.names = meeting["channel_id"], names
        self.since = datetime.fromisoformat(meeting["created_at"])
        self._ready: set[str] = set()
        self._go = asyncio.Event()
        self._until, self._seconds = "", 0.0

    async def log(self, sender: str, to: str, text: str, kind: str = "message", data: dict | None = None) -> None:
        await super().log(sender, to, text, kind, data)
        if sender == manager.ME:
            await channels.post(self.channel_id, "manager", None, text)

    async def remarks(self) -> list[str]:
        async with SessionLocal() as session:
            rows = await session.scalars(
                select(ChannelMessage)
                .where(ChannelMessage.channel_id == self.channel_id, ChannelMessage.from_kind == "human")
                .order_by(ChannelMessage.seq.desc())
                .limit(10)
            )
            return [f"{self.names.get(m.from_user_id, 'Someone')}: {m.text}" for m in reversed(rows.all())]

    async def discuss(self, options: int) -> None:
        """The point of a room: before the first proposal, the people in it get a short window to say what
        they prefer. It ends when the time is up, when every participant has posted, or on "go ahead"."""
        seconds = ROOM_WINDOW_SECONDS
        if seconds <= 0:
            return
        async with SessionLocal() as session:  # whoever already spoke while the PAs were answering
            spoke = await session.scalars(
                select(ChannelMessage.from_user_id).where(
                    ChannelMessage.channel_id == self.channel_id, ChannelMessage.from_kind == "human",
                    ChannelMessage.at >= self.since)
            )
            self._ready = set(spoke.all()) & set(self.names)
        if self._ready >= set(self.names):
            return
        _rooms[self.meeting_id] = self
        try:
            times = "1 time works" if options == 1 else f"{options} times work"
            await self.log(
                manager.ME, manager.EVERYONE,
                f"Everyone's free time is in and {times} for all of you. If you have a preference, say it here: "
                f"I will propose in {seconds:g} seconds, or sooner once everyone has spoken.", "note",
            )
            await self.node("running", "Waiting for remarks in the room before proposing")
            self._until, self._seconds = (now() + timedelta(seconds=seconds)).isoformat(), seconds
            await self._publish_window()
            try:
                await asyncio.wait_for(self._go.wait(), seconds)
            except TimeoutError:
                pass
        finally:
            _rooms.pop(self.meeting_id, None)
            await self._update(discussion=None)

    async def _publish_window(self) -> None:
        await self._update(discussion={"until": self._until, "seconds": self._seconds,
                                       "ready_user_ids": sorted(self._ready)})

    async def heard(self, user_id: str, go_ahead: bool = False) -> None:
        """Someone posted in the room during the window, or pressed "go ahead"."""
        if user_id in self.names and user_id not in self._ready:
            self._ready.add(user_id)
            if self._until and not self._go.is_set():
                await self._publish_window()
        if go_ahead or self._ready >= set(self.names):
            self._go.set()


async def weigh_in(meeting_id: str, user_id: str, go_ahead: bool = False) -> None:
    """A person spoke in a meeting's room, or asked the manager to go ahead. No-op when no window is open."""
    io = _rooms.get(meeting_id)
    if io:
        await io.heard(user_id, go_ahead)


class PAAgent:
    """A participant's PA as the temporary manager sees it (`types.PAHandle`), kept visible in the agent tree."""

    def __init__(self, user: User, meeting: dict, parent_node_id: str, io: MeetingIO | None = None):
        self.user, self.meeting, self.parent_node_id, self.io = user, meeting, parent_node_id, io
        self.user_id, self.name, self.label = user.id, user.name, f"{user.name}'s PA"
        self.adapter = adapter_for(user, self._report, self._note)
        self.node_id: str | None = None
        self.finished = False

    async def start(self) -> None:
        # A connected outside assistant shows in the tree under its own source (dots, grok).
        external = self.adapter.kind != "builtin" and not self.adapter.stub
        node = await upsert_node(
            source=self.adapter.kind if external else "pa", external_id=f"meeting:{self.meeting['id']}:pa:{self.user_id}",
            parent_id=self.parent_node_id, project_id=self.meeting["project_id"], owner_user_id=self.user_id,
            name=self.label, role=f"personal assistant ({self.adapter.kind})",
            goal=f"Speak for {self.name} while \"{self.meeting['title']}\" is scheduled, sharing free time only.",
            summary="Waiting for the manager's request", status="pending",
            meta={"pa_kind": self.adapter.kind, "stub": self.adapter.stub, "meeting_id": self.meeting["id"]},
        )
        self.node_id = self.adapter.node_id = node["id"]

    async def _report(self, status: str, summary: str) -> None:
        if self.node_id:
            await upsert_node(self.node_id, status=status, summary=summary)

    async def _note(self, text: str) -> None:
        """Something about this PA that belongs in the meeting log (e.g. its outside assistant was away)."""
        if self.io:
            await self.io.log(self.label, manager.ME, text, "note", {"user_id": self.user_id})

    async def get_availability(self, request: AvailabilityRequest) -> AvailabilityReply:
        await self._report("running", f"Checking {self.name}'s calendar")
        reply = await self.adapter.get_availability(request)
        await self._report("running", f"Sent {len(reply.slots)} free windows, no event details")
        return reply

    async def propose(self, proposal: Proposal) -> ProposalReply:
        when = fmt_slot(proposal.start, proposal.end, self.user.timezone)
        await self._report("running", f"Reviewing {when}")
        reply = await self.adapter.propose(proposal)
        who = self.name if reply.decided_by == "human" else "PA"
        await self._report("running", f"{reply.status.capitalize()} {when} (decided by {who})")
        return reply

    async def confirm(self, proposal: Proposal) -> ConfirmReply:
        reply = await self.adapter.confirm(proposal)
        when = fmt_slot(proposal.start, proposal.end, self.user.timezone)
        self.finished = True
        await self._report("done", f"Added \"{proposal.title}\" to {self.name}'s calendar: {when}")
        return reply

    async def notify(self, text: str) -> None:
        await self.adapter.notify(text)

    async def close(self, ok: bool) -> None:
        if not self.finished:
            await self._report("done" if ok else "stopped", "Meeting was not scheduled; calendar unchanged")


class ChannelPA(PAAgent):
    """The same PA in a shared channel: it posts its own answers in the room for everyone to read.

    What it can say is still built from the typed replies (free slots, yes/no), so the room never sees
    event titles, attendees or reasons from a PA.
    """

    async def _say(self, text: str) -> None:
        await channels.post(self.meeting["channel_id"], "pa", self.user_id, text)

    async def _note(self, text: str) -> None:
        await super()._note(text)
        await self._say(text)

    async def get_availability(self, request: AvailabilityRequest) -> AvailabilityReply:
        reply = await super().get_availability(request)
        hours = f" {self.name} works {self.user.work_start}–{self.user.work_end} {self.user.timezone}."
        await self._say(availability_text(self.name, reply.slots, self.meeting["display_tz"]) + hours)
        return reply

    async def _report(self, status: str, summary: str) -> None:
        await super()._report(status, summary)
        if status == "waiting":  # only speaks up when there is something the room should know
            await self._say(f"{self.name} needs to confirm this one personally. {self.name}, you can answer here.")

    async def propose(self, proposal: Proposal) -> ProposalReply:
        reply = await super().propose(proposal)
        await self._say(proposal_reply_text(self.name, reply))
        return reply


SEARCH_GRID = timedelta(minutes=30)  # slots are proposed on the half hour


def current_time() -> datetime:
    """The clock the search window is held against. Its own function so tests can set the time."""
    return now()


def clamp_window(window_start: datetime, window_end: datetime) -> tuple[datetime, datetime]:
    """The part of a search window that is still ahead, starting on the grid. A slot must never be proposed
    in the past, which a window that starts earlier today would otherwise allow.

    Raises ValueError when nothing of the window is left.
    """
    window_start, window_end = utc(window_start), utc(window_end)
    if window_end <= window_start:
        raise ValueError("window_end must be after window_start")
    window_start = max(window_start, slots.ceil_to_grid(current_time(), SEARCH_GRID))
    if window_end <= window_start:
        raise ValueError("The window is already over: window_end must be in the future")
    return window_start, window_end


async def request_meeting(
    *,
    organizer_id: str,
    title: str,
    duration_minutes: int,
    participant_ids: list[str],
    window_start: datetime,
    window_end: datetime,
    project_id: str | None = None,
    note: str = "",
    mode: str = "brokered",
    channel_id: str | None = None,
) -> dict:
    """Central manager entry point. Stores the request, spawns a temporary manager, returns at once."""
    participant_ids = list(dict.fromkeys(participant_ids))
    if mode not in ("brokered", "channel"):
        raise ValueError("mode must be 'brokered' or 'channel'")
    if not participant_ids:
        raise ValueError("participant_ids must not be empty")
    window_start, window_end = clamp_window(window_start, window_end)
    if not 5 <= duration_minutes <= 8 * 60:
        raise ValueError("duration_minutes must be between 5 and 480")
    async with SessionLocal() as session:
        found = (await session.scalars(select(User.id).where(User.id.in_([*participant_ids, organizer_id])))).all()
        missing = {*participant_ids, organizer_id} - set(found)
        if missing:
            raise LookupError(f"Unknown user(s): {', '.join(sorted(missing))}")
        if project_id and not await session.get(Project, project_id):
            raise LookupError("Unknown project")
        if channel_id and not await session.get(Channel, channel_id):
            raise LookupError("Unknown channel")
        meeting = Meeting(project_id=project_id, organizer_id=organizer_id, title=title, note=note,
                          duration_minutes=duration_minutes, participant_ids=participant_ids,
                          window_start=window_start, window_end=window_end, mode=mode, channel_id=channel_id)
        session.add(meeting)
        await session.commit()
        if mode == "channel" and not channel_id:
            room = await channels.create_channel(f"Scheduling: {title}", note or f"Find a time for \"{title}\".",
                                                 participant_ids, project_id, meeting_id=meeting.id)
            meeting.channel_id = room["id"]
            await session.commit()
        data = meeting_dict(meeting)
    events.publish(_topics(data), "meeting.updated", data)
    task = asyncio.create_task(_run_meeting(data["id"]))
    _tasks[data["id"]] = task
    task.add_done_callback(lambda _: _tasks.pop(data["id"], None))
    return data


async def _run_meeting(meeting_id: str) -> None:
    """Spawn the temporary manager for one meeting and clean up after it."""
    try:
        meeting = await get_meeting(meeting_id)
        async with SessionLocal() as session:
            rows = (await session.scalars(select(User).where(User.id.in_([*meeting["participant_ids"],
                                                                         meeting["organizer_id"]])))).all()
        users = {u.id: u for u in rows}
        organizer = users[meeting["organizer_id"]]
        meeting["display_tz"] = organizer.timezone
        in_channel = meeting["mode"] == "channel"
        node = await upsert_node(
            source="pa", external_id=f"meeting:{meeting_id}:manager", project_id=meeting["project_id"],
            owner_user_id=organizer.id, name="Temporary manager", role="meeting manager",
            goal=f"Schedule \"{meeting['title']}\" ({meeting['duration_minutes']} min) for {organizer.name} "
                 "by messaging each participant's PA. No access to calendars or mail.",
            summary="Starting", status="running",
            meta={"meeting_id": meeting_id, "mode": meeting["mode"], "channel_id": meeting["channel_id"]},
        )
        names = {uid: users[uid].name for uid in meeting["participant_ids"]}
        io = ChannelIO(meeting, node["id"], names) if in_channel else MeetingIO(meeting, node["id"])
        await io._update(manager_node_id=node["id"])
        handle = ChannelPA if in_channel else PAAgent
        pas = [handle(users[uid], meeting, node["id"], io) for uid in meeting["participant_ids"]]
        for pa in pas:
            await pa.start()
        request = MeetingRequest(
            meeting_id=meeting_id, title=meeting["title"], duration_minutes=meeting["duration_minutes"],
            window_start=datetime.fromisoformat(meeting["window_start"]),
            window_end=datetime.fromisoformat(meeting["window_end"]),
            organizer=organizer.name, note=meeting["note"], display_tz=organizer.timezone,
        )
        await manager.run_temporary_manager(request, pas, io)
        final = await get_meeting(meeting_id)
        for pa in pas:
            await pa.close(final["status"] == "scheduled")
        if in_channel:
            room = await channels.get_channel(meeting["channel_id"], with_messages=False)
            if room and room["meeting_id"] == meeting_id:  # opened for this meeting, so the manager closes it
                await channels.resolve(room["id"], final["summary"], write_memory=False)
    except Exception:
        log.exception("meeting %s failed to run", meeting_id)
        async with SessionLocal() as session:
            meeting_row = await session.get(Meeting, meeting_id)
            if meeting_row and meeting_row.status in ACTIVE:
                meeting_row.status = "failed"
                await session.commit()
                data = meeting_dict(meeting_row)
                events.publish(_topics(data), "meeting.updated", data)
