"""In-process pub/sub that feeds the browser over SSE. This is how every live update reaches the UI.

Topics: "global", "project:{id}", "task:{id}", "user:{id}".
"""

import asyncio
import json
from collections import defaultdict
from collections.abc import AsyncIterator, Callable

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse

PING_SECONDS = 15.0  # a comment line keeps proxies and the browser from timing out a quiet stream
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


def sse_response(
    request: Request, topic_list: list[str], transform: Callable[[dict], dict | None] | None = None
) -> StreamingResponse:
    """An SSE response following the given topics. Modules use this to offer a stream scoped to what they allow.

    `transform` sees every event before it is sent and returns what this reader may get: the event, a
    reduced copy of it, or None to hold it back. It must not change the event it was given, which other
    subscribers share.
    """

    async def gen():
        # Read the queue directly: wrapping `anext(subscribe(...))` in wait_for would cancel the generator on
        # the first quiet ping interval, unsubscribe it and end the stream with an error.
        queue: asyncio.Queue = asyncio.Queue()
        for topic in topic_list:
            _subscribers[topic].add(queue)
        try:
            yield ": connected\n\n"
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=PING_SECONDS)
                    if transform and (event := transform(event)) is None:
                        continue
                    yield f"event: {event['type']}\ndata: {json.dumps(event)}\n\n"
                except TimeoutError:
                    if await request.is_disconnected():
                        break
                    yield ": ping\n\n"
        finally:
            for topic in topic_list:
                _subscribers[topic].discard(queue)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@router.get("/stream")
async def stream(request: Request, topics: str = Query("global")) -> StreamingResponse:
    """SSE. `topics` is comma-separated, e.g. `project:abc,user:xyz`."""
    return sse_response(request, [t for t in topics.split(",") if t])
