"""Tables private to the execution module."""

from collections import Counter
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import AgentNode, new_id, now, to_dict

RUN_STATUSES = ("starting", "running", "waiting", "paused", "done", "failed", "stopped")
ACTIVE_STATUSES = ("starting", "running", "waiting", "paused")
# Ids of the demo seed's runs start with this. Such a run has rows but no container and no agent loop.
SEED_PREFIX = "seed-"


class ExecutionRun(Base):
    """One deployment of a task: a container plus the tree of agents working in it."""

    __tablename__ = "execution_runs"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    task_id: Mapped[str] = mapped_column(ForeignKey("tasks.id"), index=True)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    status: Mapped[str] = mapped_column(String, default="starting")  # one of RUN_STATUSES
    preview_url: Mapped[str | None] = mapped_column(String, nullable=True)
    root_node_id: Mapped[str | None] = mapped_column(String, nullable=True)
    container_id: Mapped[str | None] = mapped_column(String, nullable=True)
    preview_port: Mapped[int | None] = mapped_column(Integer, nullable=True)  # host port
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ExecutionRunLog(Base):
    """Everything the agents of a run said and did, in order."""

    __tablename__ = "execution_run_logs"
    __table_args__ = (UniqueConstraint("run_id", "seq"),)
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(ForeignKey("execution_runs.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    node_id: Mapped[str | None] = mapped_column(String, nullable=True)
    # system | user | thinking | message | tool_call | tool_result | error
    kind: Mapped[str] = mapped_column(String)
    text: Mapped[str] = mapped_column(Text, default="")
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ExecutionShare(Base):
    """A token that gives read-only access to one task's run and tree."""

    __tablename__ = "execution_shares"
    token: Mapped[str] = mapped_column(String, primary_key=True)
    task_id: Mapped[str] = mapped_column(ForeignKey("tasks.id"), index=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


async def run_dicts(session: AsyncSession, runs: Sequence[ExecutionRun]) -> list[dict]:
    """The JSON shape of runs: the row plus how many agents each has, in total and per status.

    A run's agents carry its id in `meta.run_id`: the container agents, and agents reported from outside
    that joined the run. An outside agent that joined no run belongs to the task and counts for the task's
    newest run. A paused agent (`waiting` with activity "Paused") is counted as `paused`, the way every
    screen shows it.

    `preview_live` says whether the run's container is still up: the preview still answers and, on a finished
    run, the lead can still be messaged. It stands in for `container_id`, which a share link must not see.
    """
    if not runs:
        return []
    task_ids = {run.task_id for run in runs}
    newest: dict[str, str] = {}  # task -> its newest run
    rows = await session.execute(
        select(ExecutionRun.task_id, ExecutionRun.id)
        .where(ExecutionRun.task_id.in_(task_ids))
        .order_by(ExecutionRun.created_at)
    )
    for task_id, run_id in rows:
        newest[task_id] = run_id
    counts: dict[str, Counter] = {run.id: Counter() for run in runs}
    nodes = await session.execute(
        select(AgentNode.task_id, AgentNode.status, AgentNode.meta).where(AgentNode.task_id.in_(task_ids))
    )
    for task_id, status, meta in nodes:
        run_id = (meta or {}).get("run_id") or newest.get(task_id)
        if run_id in counts:
            paused = status == "waiting" and (meta or {}).get("activity") == "Paused"
            counts[run_id]["paused" if paused else status] += 1
    return [
        {
            **to_dict(run),
            "preview_live": bool(run.container_id),
            "demo": run.id.startswith(SEED_PREFIX),
            "agent_count": sum(counts[run.id].values()),
            "agent_counts": dict(counts[run.id]),
        }
        for run in runs
    ]


async def run_dict(session: AsyncSession, run: ExecutionRun) -> dict:
    return (await run_dicts(session, [run]))[0]
