"""Tables private to the execution module."""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import new_id, now

RUN_STATUSES = ("starting", "running", "waiting", "paused", "done", "failed", "stopped")
ACTIVE_STATUSES = ("starting", "running", "waiting", "paused")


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
