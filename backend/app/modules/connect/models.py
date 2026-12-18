"""Module-private tables: one connection token per user."""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import now


class ConnectToken(Base):
    """The credential an outside assistant presents. Only the SHA-256 of the token is stored."""

    __tablename__ = "connect_tokens"
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), primary_key=True)  # one active token per user
    token_hash: Mapped[str] = mapped_column(String, unique=True, index=True)
    hint: Mapped[str] = mapped_column(String)  # last characters, so the owner can tell tokens apart
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
