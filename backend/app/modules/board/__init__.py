"""Board module: projects, Kanban tasks, delegation offers, the project-manager planner and demo seed."""

from app.core.config import settings
from app.core.decisions import on_answer

from . import models as _models  # noqa: F401  (registers board tables before create_all)
from . import starter
from .routes import router
from .service import handle_task_offer_answer

on_answer("task_offer", handle_task_offer_answer)



async def startup() -> None:
    if settings.starter_project:
        await starter.ensure()


__all__ = ["router", "startup"]
