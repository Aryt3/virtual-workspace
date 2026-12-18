from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import get_session
from .events import publish
from .models import User, to_dict

router = APIRouter(prefix="/api/users", tags=["users"])


async def current_user(
    x_user_id: str | None = Header(None), session: AsyncSession = Depends(get_session)
) -> User:
    """Hackathon auth: the frontend sends the picked user's id in X-User-Id."""
    user = await session.get(User, x_user_id) if x_user_id else None
    if not user:
        raise HTTPException(401, "Send a valid X-User-Id header")
    return user


class UserIn(BaseModel):
    name: str
    email: str
    expertise: list[str] = []
    phone_number: str | None = None
    timezone: str = "Europe/Vienna"
    work_start: str = "09:00"
    work_end: str = "17:00"
    pa_kind: str = "builtin"
    pa_config: dict = {}


class UserPatch(BaseModel):
    name: str | None = None
    expertise: list[str] | None = None
    phone_number: str | None = None
    timezone: str | None = None
    work_start: str | None = None
    work_end: str | None = None
    pa_kind: str | None = None
    pa_config: dict | None = None


@router.get("")
async def list_users(session: AsyncSession = Depends(get_session)) -> list[dict]:
    return [to_dict(u) for u in (await session.scalars(select(User).order_by(User.name))).all()]


@router.post("")
async def create_user(body: UserIn, session: AsyncSession = Depends(get_session)) -> dict:
    user = User(**body.model_dump())
    session.add(user)
    await session.commit()
    publish("global", "user.created", to_dict(user))
    return to_dict(user)


@router.patch("/{user_id}")
async def patch_user(user_id: str, body: UserPatch, session: AsyncSession = Depends(get_session)) -> dict:
    user = await session.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    for key, value in body.model_dump(exclude_unset=True).items():
        setattr(user, key, value)
    await session.commit()
    publish("global", "user.updated", to_dict(user))
    return to_dict(user)
