"""Execution: runs coding agents for a task in local Docker containers and exposes the agent tree."""

from . import models  # noqa: F401  (registers the module's tables)
from .routes import router
from .runner import manager


async def startup() -> None:
    await manager.recover()


__all__ = ["router", "startup"]
