"""Module-private tables of the phone module."""

from datetime import datetime

from sqlalchemy import DateTime, Float, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.models import new_id, now


class PhoneSpend(Base):
    """One outbound SMS or call with its estimated cost. Drives the daily cap."""

    __tablename__ = "phone_spend"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String)  # sms | call
    to_number: Mapped[str] = mapped_column(String)
    user_id: Mapped[str | None] = mapped_column(String, nullable=True)
    decision_id: Mapped[str | None] = mapped_column(String, nullable=True)
    external_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)  # message / call id
    est_cost_usd: Mapped[float] = mapped_column(Float, default=0.0)
    status: Mapped[str] = mapped_column(String, default="pending")  # pending | sent | failed | done
    note: Mapped[str] = mapped_column(Text, default="")
    day: Mapped[str] = mapped_column(String, index=True)  # UTC date YYYY-MM-DD, the cap's window
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class PhoneSession(Base):
    """Which decision an SMS conversation or a call is about, so a reply can resolve it."""

    __tablename__ = "phone_sessions"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    decision_id: Mapped[str] = mapped_column(String, index=True)
    user_id: Mapped[str] = mapped_column(String)
    channel: Mapped[str] = mapped_column(String)  # sms | call
    phone_number: Mapped[str] = mapped_column(String, index=True)  # the user's number, E.164
    external_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)  # message / call id
    conversation_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    status: Mapped[str] = mapped_column(String, default="open")  # open | resolved | failed | closed
    note: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class PhoneWebhookEvent(Base):
    """Seen X-Webhook-ID values, so retried deliveries are acknowledged without repeating side effects."""

    __tablename__ = "phone_webhook_events"
    id: Mapped[str] = mapped_column(String, primary_key=True)  # X-Webhook-ID
    event: Mapped[str] = mapped_column(String, default="")
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
