"""Module-private tables for the board."""

from datetime import datetime

from sqlalchemy import JSON, DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import new_id, now


class BoardOffer(Base):
    """One offer of a task to a user. Doubles as the delegation history: a user with an
    `outcome == "delegated"` row for a task is never offered that task again."""

    __tablename__ = "board_offers"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    task_id: Mapped[str] = mapped_column(String, index=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    decision_id: Mapped[str] = mapped_column(String, index=True)
    channels: Mapped[list] = mapped_column(JSON, default=list)
    outcome: Mapped[str] = mapped_column(
        String, default="pending"
    )  # pending | accepted | delegated | superseded
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
