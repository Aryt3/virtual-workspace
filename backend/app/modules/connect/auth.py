"""Connection tokens. An outside assistant sends `Authorization: Bearer <token>` and from then on acts
strictly as that one user's PA. The token is shown once; we keep its hash."""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from fastapi import Header, HTTPException
from sqlalchemy import select

from app.core.db import SessionLocal
from app.core.models import User, now

from .models import ConnectToken

PREFIX = "wsp_"
_connected: set[str] = set()  # user ids with an active token; lets the PA adapters ask without a query


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def connected(user_id: str) -> bool:
    return user_id in _connected


async def load() -> None:
    async with SessionLocal() as session:
        ids = (await session.scalars(select(ConnectToken.user_id))).all()
    _connected.clear()
    _connected.update(ids)


async def issue(user_id: str) -> str:
    """Create the user's token, replacing (and so revoking) any earlier one. Returns it in clear, once."""
    token = PREFIX + secrets.token_urlsafe(32)
    async with SessionLocal() as session:
        row = await session.get(ConnectToken, user_id)
        if row:
            await session.delete(row)
            await session.flush()
        session.add(ConnectToken(user_id=user_id, token_hash=_hash(token), hint=token[-4:]))
        await session.commit()
    _connected.add(user_id)
    return token


async def revoke(user_id: str) -> bool:
    async with SessionLocal() as session:
        row = await session.get(ConnectToken, user_id)
        if row:
            await session.delete(row)
            await session.commit()
    _connected.discard(user_id)
    return bool(row)


def _iso(value: datetime | None) -> str | None:
    """SQLite hands back naive datetimes; every stored datetime is UTC, so say so (as core's `to_dict` does)."""
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).isoformat()


async def status(user_id: str) -> dict:
    async with SessionLocal() as session:
        row = await session.get(ConnectToken, user_id)
    if not row:
        return {"active": False, "hint": None, "created_at": None, "last_used_at": None}
    return {"active": True, "hint": row.hint, "created_at": _iso(row.created_at),
            "last_used_at": _iso(row.last_used_at)}


async def user_for_token(token: str | None) -> User | None:
    if not token or not token.startswith(PREFIX):
        return None
    async with SessionLocal() as session:
        row = await session.scalar(select(ConnectToken).where(ConnectToken.token_hash == _hash(token)))
        if not row:
            return None
        user = await session.get(User, row.user_id)
        last = row.last_used_at
        if last and last.tzinfo is None:
            last = last.replace(tzinfo=now().tzinfo)
        if user and (not last or now() - last > timedelta(minutes=1)):
            row.last_used_at = now()
            await session.commit()
        return user


def bearer(authorization: str | None) -> str | None:
    scheme, _, value = (authorization or "").partition(" ")
    return value.strip() if scheme.lower() == "bearer" and value.strip() else None


async def pa_user(authorization: str | None = Header(None)) -> User:
    """FastAPI dependency for every external endpoint: the owner of the presented token."""
    user = await user_for_token(bearer(authorization))
    if not user:
        raise HTTPException(401, "Send 'Authorization: Bearer <connection token>'",
                            headers={"WWW-Authenticate": "Bearer"})
    return user
