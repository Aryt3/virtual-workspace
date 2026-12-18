from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.models import TASK_STATUSES, AgentNode, Project, Task, User, to_dict

from . import planner, seed, service
from .models import BoardOffer

router = APIRouter(prefix="/api", tags=["board"])
Session = Annotated[AsyncSession, Depends(get_session)]


# ---------- projects ----------


class ProjectIn(BaseModel):
    name: str
    client: str = ""
    description: str = ""
    repo_url: str | None = None


@router.get("/projects")
async def list_projects(session: Session) -> list[dict]:
    return [to_dict(p) for p in (await session.scalars(select(Project).order_by(Project.created_at))).all()]


@router.post("/projects")
async def create_project(body: ProjectIn, session: Session) -> dict:
    project = Project(**body.model_dump())
    session.add(project)
    await session.commit()
    data = to_dict(project)
    service.publish_project("project.created", data)
    return data


async def _project_or_404(session: AsyncSession, project_id: str) -> Project:
    project = await session.get(Project, project_id)
    if not project:
        raise HTTPException(404, "Project not found")
    return project


@router.get("/projects/{project_id}")
async def get_project(project_id: str, session: Session) -> dict:
    return to_dict(await _project_or_404(session, project_id))


# ---------- tasks ----------


class TaskIn(BaseModel):
    title: str
    description: str = ""
    status: str = "backlog"
    position: float | None = None
    assignee_id: str | None = None
    required_expertise: list[str] = []


class TaskPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    status: str | None = None
    position: float | None = None
    assignee_id: str | None = None
    required_expertise: list[str] | None = None


def _check_status(status: str | None) -> None:
    if status is not None and status not in TASK_STATUSES:
        raise HTTPException(422, f"status must be one of {', '.join(TASK_STATUSES)}")


async def _check_user(session: AsyncSession, user_id: str | None) -> None:
    if user_id and not await session.get(User, user_id):
        raise HTTPException(422, "assignee_id is not a known user")


@router.get("/projects/{project_id}/tasks")
async def list_tasks(project_id: str, session: Session) -> list[dict]:
    await _project_or_404(session, project_id)
    query = select(Task).where(Task.project_id == project_id).order_by(Task.status, Task.position)
    return [to_dict(t) for t in (await session.scalars(query)).all()]


@router.post("/projects/{project_id}/tasks")
async def create_task(project_id: str, body: TaskIn, session: Session) -> dict:
    await _project_or_404(session, project_id)
    _check_status(body.status)
    await _check_user(session, body.assignee_id)
    return await service.create_task(session, project_id, **body.model_dump())


@router.get("/tasks/{task_id}")
async def get_task(task_id: str, session: Session) -> dict:
    task = await session.get(Task, task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    return to_dict(task)


@router.patch("/tasks/{task_id}")
async def patch_task(task_id: str, body: TaskPatch, session: Session) -> dict:
    task = await session.get(Task, task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    changes = body.model_dump(exclude_unset=True)
    for key in ("title", "status", "position", "required_expertise", "description"):
        if key in changes and changes[key] is None:
            raise HTTPException(422, f"{key} cannot be null")
    _check_status(changes.get("status"))
    await _check_user(session, changes.get("assignee_id"))
    old_assignee = task.assignee_id
    if "status" in changes and "position" not in changes and changes["status"] != task.status:
        changes["position"] = await service.next_position(session, task.project_id, changes["status"])
    for key, value in changes.items():
        setattr(task, key, value)
    await session.commit()
    data = to_dict(task)
    service.publish_task("task.updated", data, [old_assignee])
    return data


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: str, session: Session) -> dict:
    task = await session.get(Task, task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    data = to_dict(task)
    # Detach agent nodes so the FK does not block deletion (their history stays in the tree).
    await session.execute(update(AgentNode).where(AgentNode.task_id == task_id).values(task_id=None))
    await session.execute(delete(BoardOffer).where(BoardOffer.task_id == task_id))
    await session.delete(task)
    await session.commit()
    service.publish_task("task.deleted", data)
    return data


@router.get("/users/{user_id}/tasks")
async def user_tasks(user_id: str, session: Session) -> list[dict]:
    query = (
        select(Task)
        .where(or_(Task.assignee_id == user_id, Task.offered_to_id == user_id))
        .order_by(Task.updated_at.desc())
    )
    return [to_dict(t) for t in (await session.scalars(query)).all()]


# ---------- delegation ----------


class OfferIn(BaseModel):
    user_id: str | None = None
    channels: list[str] | None = None


@router.post("/tasks/{task_id}/offer")
async def offer(task_id: str, body: OfferIn | None = None) -> dict:
    """Returns `{task, decision}`."""
    body = body or OfferIn()
    try:
        return await service.offer_task(task_id, body.user_id, body.channels)
    except service.OfferError as exc:
        raise HTTPException(exc.status, exc.detail) from exc


@router.get("/tasks/{task_id}/candidates")
async def candidates(task_id: str, session: Session) -> list[dict]:
    """Ranked people for a task (extra helper for the UI): `[{user, overlap, open_tasks, delegated}]`."""
    task = await session.get(Task, task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    delegated = await service.delegated_user_ids(session, task_id)
    ranked = await service.rank_candidates(session, task)
    return [{**r, "user": to_dict(r["user"]), "delegated": r["user"].id in delegated} for r in ranked]


# ---------- planner ----------


class PlanIn(BaseModel):
    brief: str


@router.post("/projects/{project_id}/plan")
async def plan(project_id: str, body: PlanIn) -> list[dict]:
    try:
        return await planner.plan_project(project_id, body.brief)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"Planner failed: {exc}") from exc


# ---------- dev ----------


@router.post("/dev/seed")
async def dev_seed() -> dict:
    return await seed.seed()
