"""Module-private tables: one connection token per user and the PA inbox."""

from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import new_id, now


class ConnectToken(Base):
    """The credential an outside assistant presents. Only the SHA-256 of the token is stored."""

    __tablename__ = "connect_tokens"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), primary_key=True)  # one active token per user
    token_hash: Mapped[str] = mapped_column(String, unique=True, index=True)
    hint: Mapped[str] = mapped_column(String)  # last characters, so the owner can tell tokens apart
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class InboxItem(Base):
    """One request addressed to one user's PA. `seq` only ever grows, so a watcher can ask for "after N"."""

    __tablename__ = "connect_inbox"
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    id: Mapped[str] = mapped_column(String, unique=True, index=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    op: Mapped[str] = mapped_column(String)  # one of schemas.OPS
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String, default="pending", index=True)  # pending | answered | expired
    result: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    decision_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)  # task_offer / message
    node_id: Mapped[str | None] = mapped_column(String, nullable=True)  # agent-tree node following this request
    own_node: Mapped[bool] = mapped_column(Boolean, default=False)  # node is the PA's standing node, not a meeting's
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
