"""Execution: runs coding agents for a task in local Docker containers and exposes the agent tree."""

from app.core.decisions import on_answer

from . import (
    models,  # noqa: F401  (registers the module's tables)
    seed,
)
from .routes import router
from .runner import manager

on_answer("agent_blocked", seed.on_answer)


async def startup() -> None:
    await manager.recover()


__all__ = ["router", "startup"]
