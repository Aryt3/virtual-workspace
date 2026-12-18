"""HTTP surface of the execution module. See docs/CONTRACT.md, "Module: execution"."""

import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.agent_tree import upsert_node
from app.core.db import get_session
from app.core.events import sse_response
from app.core.models import NODE_STATUSES, AgentNode, Project, Task, User, to_dict
from app.core.users import current_user

from . import seed
from .models import ACTIVE_STATUSES, ExecutionRun, ExecutionRunLog, ExecutionShare, run_dict, run_dicts
from .runner import RunError, log_dict, manager

router = APIRouter(prefix="/api", tags=["execution"])

Db = Annotated[AsyncSession, Depends(get_session)]
CurrentUser = Annotated[User, Depends(current_user)]


def with_depth(nodes: list[AgentNode], max_depth: int | None = None) -> list[dict]:
    """Node dicts with `depth` (0 for a root), parents before children, optionally cut at `max_depth`."""
    by_id = {node.id: node for node in nodes}
    depths: dict[str, int] = {}

    def depth_of(node_id: str, seen: tuple[str, ...] = ()) -> int:
        if node_id not in depths:
            parent_id = by_id[node_id].parent_id
            # A root, a parent outside this task, or a cycle all count as depth 0.
            is_root = not parent_id or parent_id not in by_id or parent_id in seen or parent_id == node_id
            depths[node_id] = 0 if is_root else depth_of(parent_id, (*seen, node_id)) + 1
        return depths[node_id]

    out = []
    for node in nodes:
        depth = depth_of(node.id)
        if max_depth is None or depth <= max_depth:
            out.append({**to_dict(node), "depth": depth})
    return sorted(out, key=lambda n: (n["depth"], n["created_at"]))


async def _task_nodes(session: AsyncSession, task_id: str) -> list[AgentNode]:
    query = select(AgentNode).where(AgentNode.task_id == task_id).order_by(AgentNode.created_at)
    return list((await session.scalars(query)).all())


async def _latest_run(session: AsyncSession, task_id: str) -> ExecutionRun | None:
    query = (
        select(ExecutionRun).where(ExecutionRun.task_id == task_id).order_by(ExecutionRun.created_at.desc())
    )
    return await session.scalar(query.limit(1))


async def _run_or_404(session: AsyncSession, run_id: str) -> ExecutionRun:
    run = await session.get(ExecutionRun, run_id)
    if not run:
        raise HTTPException(404, "Run not found")
    return run


async def _task_or_404(session: AsyncSession, task_id: str) -> Task:
    task = await session.get(Task, task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    return task


# ---- runs --------------------------------------------------------------------------------------------


@router.post("/tasks/{task_id}/deploy")
async def deploy(task_id: str, user: CurrentUser, session: Db) -> dict:
    task = await _task_or_404(session, task_id)
    project = await session.get(Project, task.project_id)
    await session.close()  # the run writes through its own sessions; do not hold this one open meanwhile
    try:
        return await manager.deploy(task, project, user.id)
    except RunError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/runs")
async def list_runs(
    session: Db, user_id: str | None = None, project_id: str | None = None, active: bool = False
) -> list[dict]:
    query = select(ExecutionRun).order_by(ExecutionRun.created_at.desc())
    if user_id:
        query = query.where(ExecutionRun.user_id == user_id)
    if project_id:
        query = query.where(ExecutionRun.project_id == project_id)
    if active:
        query = query.where(ExecutionRun.status.in_(ACTIVE_STATUSES))
    return await run_dicts(session, (await session.scalars(query)).all())


@router.get("/runs/{run_id}")
async def get_run(run_id: str, session: Db) -> dict:
    return await run_dict(session, await _run_or_404(session, run_id))


@router.get("/tasks/{task_id}/run")
async def get_task_run(task_id: str, session: Db) -> dict | None:
    """The task's newest run, or null. A task that was never deployed is not an error."""
    run = await _latest_run(session, task_id)
    return await run_dict(session, run) if run else None


class MessageIn(BaseModel):
    text: str = Field(min_length=1)


async def _control(action, run_id: str, session: AsyncSession, *args) -> dict:
    await _run_or_404(session, run_id)
    await session.close()
    try:
        return await action(run_id, *args)
    except RunError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/runs/{run_id}/pause")
async def pause_run(run_id: str, _: CurrentUser, session: Db) -> dict:
    return await _control(manager.pause, run_id, session)


@router.post("/runs/{run_id}/resume")
async def resume_run(run_id: str, _: CurrentUser, session: Db) -> dict:
    return await _control(manager.resume, run_id, session)


@router.post("/runs/{run_id}/stop")
async def stop_run(run_id: str, _: CurrentUser, session: Db) -> dict:
    return await _control(manager.stop, run_id, session)


@router.post("/runs/{run_id}/message")
async def message_run(
    run_id: str,
    body: MessageIn,
    _: CurrentUser,
    session: Db,
) -> dict:
    return await _control(manager.message, run_id, session, body.text)


@router.get("/runs/{run_id}/log")
async def run_log(run_id: str, session: Db, after: int = 0) -> list[dict]:
    await _run_or_404(session, run_id)
    query = (
        select(ExecutionRunLog)
        .where(ExecutionRunLog.run_id == run_id, ExecutionRunLog.seq > after)
        .order_by(ExecutionRunLog.seq)
    )
    return [log_dict(entry) for entry in (await session.scalars(query)).all()]


# ---- tree --------------------------------------------------------------------------------------------


@router.get("/tasks/{task_id}/tree")
async def task_tree(task_id: str, session: Db, depth: Annotated[int | None, Query(ge=0)] = None) -> dict:
    await _task_or_404(session, task_id)
    return {"nodes": with_depth(await _task_nodes(session, task_id), depth)}


class IngestIn(BaseModel):
    source: str = Field(min_length=1)
    external_id: str = Field(min_length=1)
    parent_external_id: str | None = None
    task_id: str | None = None
    project_id: str | None = None
    name: str = Field(min_length=1)
    role: str | None = None
    goal: str | None = None
    summary: str | None = None
    status: str


@router.post("/agent-nodes/ingest")
async def ingest_node(body: IngestIn, session: Db, x_user_id: Annotated[str | None, Header()] = None) -> dict:
    """An outside system (Dots, Grok, ...) reports an agent it spawned. Repeat the call to update the node."""
    if body.status not in NODE_STATUSES:
        raise HTTPException(422, f"status must be one of {', '.join(NODE_STATUSES)}")
    if body.source == "docker":
        raise HTTPException(422, "source 'docker' is reserved for agents this backend runs")
    fields = body.model_dump(exclude_unset=True, exclude={"parent_external_id"})

    existing = await session.scalar(
        select(AgentNode).where(AgentNode.source == body.source, AgentNode.external_id == body.external_id)
    )
    parent = None
    meta = dict((existing.meta if existing else None) or {})
    if body.parent_external_id:
        parent = await session.scalar(
            select(AgentNode).where(
                AgentNode.source == body.source, AgentNode.external_id == body.parent_external_id
            )
        )
        if parent:
            fields["parent_id"] = parent.id
            if (parent.meta or {}).get("run_id"):
                meta["run_id"] = parent.meta["run_id"]  # it works for the run its parent joined
        # Remember the link either way, so a parent reported after its child can still adopt it.
        meta["parent_external_id"] = body.parent_external_id

    if body.task_id:
        task = await _task_or_404(session, body.task_id)
        fields.setdefault("project_id", task.project_id)
    elif parent and not (existing and existing.task_id):
        fields["task_id"] = parent.task_id
        fields.setdefault("project_id", parent.project_id)
    if fields.get("project_id") and not await session.get(Project, fields["project_id"]):
        raise HTTPException(404, "Project not found")

    # A root reported for a task whose agents are at work joins that run's tree, under the lead. A node
    # that names a parent of its own is left alone, also while that parent has not been reported yet.
    task_id = fields.get("task_id") or (existing.task_id if existing else None)
    has_parent = bool(body.parent_external_id or (existing and (existing.meta or {}).get("parent_external_id")))
    if existing and existing.parent_id and not has_parent:
        # Under the lead of an earlier run it moves on to the current one; any other parent keeps it.
        holder = await session.get(AgentNode, existing.parent_id)
        has_parent = not (holder and holder.source == "docker")
    if task_id and not has_parent:
        active = await session.scalar(
            select(ExecutionRun)
            .where(ExecutionRun.task_id == task_id, ExecutionRun.status.in_(ACTIVE_STATUSES))
            .order_by(ExecutionRun.created_at.desc())
            .limit(1)
        )
        if active and active.root_node_id:
            fields["parent_id"] = active.root_node_id
            meta["run_id"] = active.id  # like the run's own agents, so it is shown and counted with this run
    if meta != ((existing.meta if existing else None) or {}):
        fields["meta"] = meta
    if x_user_id and await session.get(User, x_user_id):
        fields["owner_user_id"] = x_user_id

    node = await upsert_node(**fields)

    orphans = await session.scalars(
        select(AgentNode).where(
            AgentNode.source == body.source, AgentNode.parent_id.is_(None), AgentNode.id != node["id"]
        )
    )
    for orphan in orphans:
        if (orphan.meta or {}).get("parent_external_id") == body.external_id:
            adopted = {"parent_id": node["id"]}
            if not orphan.task_id and node["task_id"]:
                adopted |= {"task_id": node["task_id"], "project_id": node["project_id"]}
            if node["meta"].get("run_id"):
                adopted["meta"] = {**(orphan.meta or {}), "run_id": node["meta"]["run_id"]}
            await upsert_node(orphan.id, **adopted)
    # The agent counts of a run changed: of the one it joined, else of the task's newest.
    run_id = node["meta"].get("run_id")
    if not run_id and node["task_id"] and (run := await _latest_run(session, node["task_id"])):
        run_id = run.id
    if run_id:
        await manager.touch(run_id)
    return node


# ---- demo data ---------------------------------------------------------------------------------------


@router.post("/dev/seed/runs")
async def seed_runs() -> dict:
    """Dev mode only (the `/api/dev/` prefix): a finished and a waiting run for the seeded project."""
    return await seed.seed_runs()


# ---- share links -------------------------------------------------------------------------------------


@router.post("/tasks/{task_id}/share")
async def share_task(task_id: str, user: CurrentUser, session: Db) -> dict:
    await _task_or_404(session, task_id)
    share = await session.scalar(select(ExecutionShare).where(ExecutionShare.task_id == task_id))
    if not share:
        share = ExecutionShare(token=secrets.token_urlsafe(24), task_id=task_id, created_by=user.id)
        session.add(share)
        await session.commit()
    return {"token": share.token}


SHARED_HIDDEN = ("container_id", "preview_port")


@router.get("/shared/{token}")
async def shared_view(token: str, session: Db) -> dict:
    """Read-only view for someone outside the team. No auth: the token is the access."""
    share = await session.get(ExecutionShare, token)
    if not share:
        raise HTTPException(404, "Share link not found")
    task = await session.get(Task, share.task_id)
    if not task:
        raise HTTPException(404, "Share link not found")
    run = await _latest_run(session, share.task_id)
    run_data = None
    if run:
        run_data = _shared_run(await run_dict(session, run))
    nodes = await _task_nodes(session, share.task_id)
    # Names only: an outsider must not get the team's emails or phone numbers.
    people_ids = {task.assignee_id, run.user_id if run else None, *(n.owner_user_id for n in nodes)} - {None}
    people = [{"id": u.id, "name": u.name} for u in [await session.get(User, i) for i in people_ids] if u]
    return {"task": to_dict(task), "run": run_data, "nodes": with_depth(nodes), "people": people}


def _shared_run(run: dict) -> dict:
    """A run as a share link may see it: nothing that names the container or its host port."""
    return {k: v for k, v in run.items() if k not in SHARED_HIDDEN}


def _shared_event(event: dict) -> dict:
    """Events on a share link's stream carry the same shapes as its GET, so a run loses the same fields."""
    if event["type"] == "run.updated":
        return {**event, "data": _shared_run(event["data"])}
    return event


async def _shared_task_id(session: AsyncSession, token: str) -> str:
    share = await session.get(ExecutionShare, token)
    if not share:
        raise HTTPException(404, "Share link not found")
    return share.task_id


@router.get("/shared/{token}/events")
async def shared_events(token: str, request: Request, session: Db) -> StreamingResponse:
    """Live updates for a shared task, and only that task."""
    return sse_response(request, [f"task:{await _shared_task_id(session, token)}"], _shared_event)


@router.get("/shared/{token}/log")
async def shared_log(token: str, session: Db, after: int = 0) -> list[dict]:
    run = await _latest_run(session, await _shared_task_id(session, token))
    if not run:
        return []
    query = (
        select(ExecutionRunLog)
        .where(ExecutionRunLog.run_id == run.id, ExecutionRunLog.seq > after)
        .order_by(ExecutionRunLog.seq)
    )
    return [log_dict(entry) for entry in (await session.scalars(query)).all()]
