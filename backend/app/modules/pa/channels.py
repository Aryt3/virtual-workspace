"""Shared channels: one room where the manager coordinates and every participant's PA and human can read
and post. This file is storage and fan-out only; who says what is decided in `service.py` and `room.py`."""

import asyncio
from collections import defaultdict

from sqlalchemy import func, select

from app.core import events
from app.core.db import SessionLocal

from .models import Channel, ChannelMessage, MemoryEntry, channel_dict, memory_dict, message_dict

MAX_AGENT_MESSAGES = 80  # manager + PA posts per channel; past this the agents stay silent

_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)


def topics(channel: dict) -> list[str]:
    out = ["global", *(f"user:{uid}" for uid in channel["participant_ids"])]
    if channel["project_id"]:
        out.append(f"project:{channel['project_id']}")
    return out


async def remember(project_id: str | None, kind: str, text: str, meeting_id: str | None = None) -> dict:
    """Append to the permanent manager's memory."""
    async with SessionLocal() as session:
        entry = MemoryEntry(project_id=project_id, kind=kind, text=text, meeting_id=meeting_id)
        session.add(entry)
        await session.commit()
        return memory_dict(entry)


async def get_channel(channel_id: str, with_messages: bool = True) -> dict | None:
    async with SessionLocal() as session:
        channel = await session.get(Channel, channel_id)
        if not channel:
            return None
        messages = None
        if with_messages:
            rows = await session.scalars(
                select(ChannelMessage).where(ChannelMessage.channel_id == channel_id).order_by(ChannelMessage.seq)
            )
            messages = list(rows.all())
        return channel_dict(channel, messages)


async def list_channels(project_id: str | None = None, user_id: str | None = None) -> list[dict]:
    async with SessionLocal() as session:
        query = select(Channel).order_by(Channel.created_at.desc())
        if project_id:
            query = query.where(Channel.project_id == project_id)
        rows = [channel_dict(c) for c in (await session.scalars(query)).all()]
    return [c for c in rows if not user_id or user_id in c["participant_ids"]]


async def create_channel(title: str, topic: str, participant_ids: list[str], project_id: str | None = None,
                         meeting_id: str | None = None) -> dict:
    async with SessionLocal() as session:
        channel = Channel(title=title, topic=topic, participant_ids=participant_ids, project_id=project_id,
                          meeting_id=meeting_id)
        session.add(channel)
        await session.commit()
        data = channel_dict(channel, [])
    events.publish(topics(data), "channel.updated", data)
    return data


async def post(channel_id: str, from_kind: str, from_user_id: str | None, text: str) -> dict | None:
    """Add a message and tell everyone in the room. Agent posts beyond the cap are dropped (returns None)."""
    async with _locks[channel_id], SessionLocal() as session:
        channel = await session.get(Channel, channel_id)
        if not channel:
            return None
        count = lambda *where: session.scalar(
            select(func.count()).select_from(ChannelMessage).where(ChannelMessage.channel_id == channel_id, *where)
        )
        if from_kind != "human" and await count(ChannelMessage.from_kind != "human") >= MAX_AGENT_MESSAGES:
            return None
        message = ChannelMessage(channel_id=channel_id, seq=(await count()) + 1, from_kind=from_kind,
                                 from_user_id=from_user_id, text=text)
        session.add(message)
        await session.commit()
        data, room = message_dict(message), channel_dict(channel)
    events.publish(topics(room), "channel.message", data)
    return data


async def resolve(channel_id: str, summary: str, write_memory: bool = True) -> dict | None:
    """Close the room. The summary goes into the permanent manager's memory unless the caller already did."""
    async with SessionLocal() as session:
        channel = await session.get(Channel, channel_id)
        if not channel:
            return None
        channel.status, channel.summary = "resolved", summary
        await session.commit()
        data = channel_dict(channel)
    if write_memory:
        await remember(data["project_id"], "channel", f"Channel \"{data['title']}\": {summary}")
    events.publish(topics(data), "channel.updated", data)
    return data
