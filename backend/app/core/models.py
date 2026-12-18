"""Shared tables. Modules may read/write these but must not change columns without updating docs/CONTRACT.md.

Module-private tables live in app/modules/<name>/models.py.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import JSON, DateTime, Float, ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def new_id() -> str:
    return uuid.uuid4().hex


def now() -> datetime:
    return datetime.now(UTC)


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String)
    email: Mapped[str] = mapped_column(String, unique=True)
    username: Mapped[str | None] = mapped_column(String, unique=True, nullable=True)  # login name; None = no login
    password_hash: Mapped[str | None] = mapped_column(String, nullable=True)  # never serialized
    expertise: Mapped[list] = mapped_column(JSON, default=list)  # ["frontend", "python", ...]
    phone_number: Mapped[str | None] = mapped_column(String, nullable=True)  # E.164, for the AgentPhone connector
    timezone: Mapped[str] = mapped_column(String, default="Europe/Vienna")
    work_start: Mapped[str] = mapped_column(String, default="09:00")  # local time, HH:MM
    work_end: Mapped[str] = mapped_column(String, default="17:00")
    pa_kind: Mapped[str] = mapped_column(String, default="builtin")  # builtin | dots | grok
    pa_config: Mapped[dict] = mapped_column(JSON, default=dict)  # adapter-specific settings
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class AuthSession(Base):
    """A login. The browser holds the token; we store only its hash."""

    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Project(Base):
    __tablename__ = "projects"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String)
    client: Mapped[str] = mapped_column(String, default="")
    description: Mapped[str] = mapped_column(Text, default="")
    repo_url: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


TASK_STATUSES = ("backlog", "todo", "in_progress", "review", "done")


class Task(Base):
    __tablename__ = "tasks"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id"), index=True)
    title: Mapped[str] = mapped_column(String)
    description: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String, default="backlog")  # one of TASK_STATUSES
    position: Mapped[float] = mapped_column(Float, default=0.0)  # order within a column
    assignee_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    offered_to_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)  # pending offer
    required_expertise: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


NODE_STATUSES = ("pending", "running", "waiting", "done", "failed", "stopped")


class AgentNode(Base):
    """One agent in an execution tree. Any source (our Docker agents, a PA, Dots, Grok) writes here."""

    __tablename__ = "agent_nodes"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id"), nullable=True, index=True)
    task_id: Mapped[str | None] = mapped_column(ForeignKey("tasks.id"), nullable=True, index=True)
    parent_id: Mapped[str | None] = mapped_column(ForeignKey("agent_nodes.id"), nullable=True)
    owner_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    source: Mapped[str] = mapped_column(String, default="platform")  # platform | docker | pa | dots | grok | external
    external_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)  # id in the source system
    name: Mapped[str] = mapped_column(String)
    role: Mapped[str] = mapped_column(String, default="")
    goal: Mapped[str] = mapped_column(Text, default="")  # what it is supposed to do
    summary: Mapped[str] = mapped_column(Text, default="")  # what it is doing / did
    status: Mapped[str] = mapped_column(String, default="pending")  # one of NODE_STATUSES
    meta: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class Decision(Base):
    """A question for a human. Answerable in-app or through any registered channel (SMS, call)."""

    __tablename__ = "decisions"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[str] = mapped_column(String)  # task_offer | meeting_confirm | agent_blocked | ...
    question: Mapped[str] = mapped_column(Text)
    options: Mapped[list] = mapped_column(JSON, default=list)  # ["accept", "delegate"]; empty = free text
    context: Mapped[dict] = mapped_column(JSON, default=dict)  # e.g. {"task_id": ...}
    status: Mapped[str] = mapped_column(String, default="pending")  # pending | answered | expired
    answer: Mapped[str | None] = mapped_column(Text, nullable=True)
    answered_via: Mapped[str | None] = mapped_column(String, nullable=True)  # app | sms | call
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


PRIVATE_COLUMNS = {"password_hash", "token_hash"}


def to_dict(obj) -> dict:
    out = {}
    for col in obj.__table__.columns:
        if col.name in PRIVATE_COLUMNS:
            continue
        val = getattr(obj, col.name)
        if isinstance(val, datetime):
            # SQLite hands back naive datetimes; every stored datetime is UTC, so say so in the API.
            val = (val if val.tzinfo else val.replace(tzinfo=UTC)).isoformat()
        out[col.name] = val
    return out
