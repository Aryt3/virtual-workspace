"""In-process pub/sub that feeds the browser over SSE. This is how every live update reaches the UI.

Topics: "global", "project:{id}", "task:{id}", "user:{id}".
"""

import asyncio
import json
from collections import defaultdict
from collections.abc import AsyncIterator

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse

_subscribers: dict[str, set[asyncio.Queue]] = defaultdict(set)


def publish(topics: str | list[str], type: str, data: dict) -> None:
    """Fan an event out to every subscriber of the given topics. Never blocks."""
    if isinstance(topics, str):
        topics = [topics]
    seen: set[int] = set()
    for topic in topics:
        event = {"type": type, "topic": topic, "data": data}
        for queue in _subscribers[topic]:
            if id(queue) not in seen:  # one copy per subscriber even if it follows several topics
                seen.add(id(queue))
                queue.put_nowait(event)


async def subscribe(topics: list[str]) -> AsyncIterator[dict]:
    queue: asyncio.Queue = asyncio.Queue()
    for topic in topics:
        _subscribers[topic].add(queue)
    try:
        while True:
            yield await queue.get()
    finally:
        for topic in topics:
            _subscribers[topic].discard(queue)


router = APIRouter(prefix="/api/events", tags=["events"])


@router.get("/stream")
async def stream(request: Request, topics: str = Query("global")) -> StreamingResponse:
    """SSE. `topics` is comma-separated, e.g. `project:abc,user:xyz`."""
    topic_list = [t for t in topics.split(",") if t]

    async def gen():
        yield ": connected\n\n"
        sub = subscribe(topic_list)
        try:
            while True:
                try:
                    event = await asyncio.wait_for(anext(sub), timeout=15)
                    yield f"event: {event['type']}\ndata: {json.dumps(event)}\n\n"
                except TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": ping\n\n"
        finally:
            await sub.aclose()

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
