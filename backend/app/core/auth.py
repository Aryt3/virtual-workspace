"""Username/password accounts and login sessions.

The browser sends `Authorization: Bearer <token>` (or `?access_token=` for EventSource, which cannot set headers).
`AuthMiddleware` turns a valid token into a trusted `X-User-Id` header, so the rest of the app keeps reading that.
A client-supplied `X-User-Id` is only believed in dev mode.
"""

import hashlib
import hmac
import re
import secrets
import time
from datetime import timedelta
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from .config import settings
from .db import SessionLocal, get_session
from .events import publish
from .models import AuthSession, User, now, to_dict
from .users import current_user

SESSION_DAYS = 30
TOKEN_PREFIX = "vw_"
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")
MIN_PASSWORD = 8
MAX_FAILURES, LOCK_SECONDS = 5, 60
_failures: dict[str, tuple[int, float]] = {}  # username -> (count, time of last failure)

# Reachable without a login. /api/connect and /mcp carry their own per-PA token.
PUBLIC_PREFIXES = ("/api/health", "/api/auth/", "/api/shared/", "/api/phone/webhook", "/api/connect/", "/mcp")
DEV_ONLY_PREFIXES = ("/api/dev/", "/api/pa/seed")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    try:
        _, salt, digest = (stored or "").split("$")
        candidate = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
        return hmac.compare_digest(candidate.hex(), digest)
    except ValueError:
        return False


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def create_session(session: AsyncSession, user_id: str) -> str:
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    session.add(
        AuthSession(token_hash=_hash_token(token), user_id=user_id, expires_at=now() + timedelta(days=SESSION_DAYS))
    )
    await session.commit()
    return token


async def user_id_for_token(token: str) -> str | None:
    if not token.startswith(TOKEN_PREFIX):
        return None
    async with SessionLocal() as session:
        row = await session.get(AuthSession, _hash_token(token))
        if not row:
            return None
        expires = row.expires_at if row.expires_at.tzinfo else row.expires_at.replace(tzinfo=now().tzinfo)
        return row.user_id if expires > now() else None


class AuthMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] == "OPTIONS":
            return await self.app(scope, receive, send)
        path: str = scope["path"]
        headers = [(k, v) for k, v in scope["headers"] if k != b"x-user-id"]
        claimed = next((v.decode() for k, v in scope["headers"] if k == b"x-user-id"), None)
        authorization = next((v.decode() for k, v in scope["headers"] if k == b"authorization"), "")
        token = authorization[7:] if authorization.lower().startswith("bearer ") else ""
        if not token:
            token = parse_qs(scope.get("query_string", b"").decode()).get("access_token", [""])[0]

        user_id = await user_id_for_token(token) if token else None
        if not user_id and settings.dev_mode:
            user_id = claimed
        if user_id:
            headers.append((b"x-user-id", user_id.encode()))
        scope = {**scope, "headers": headers}

        needs_login = path.startswith("/api/") and not path.startswith(PUBLIC_PREFIXES)
        dev_only = path.startswith(DEV_ONLY_PREFIXES)
        if not settings.dev_mode and (dev_only or (needs_login and not user_id)):
            status, detail = (404, "Not found") if dev_only else (401, "Sign in first")
            return await JSONResponse({"detail": detail}, status_code=status)(scope, receive, send)
        await self.app(scope, receive, send)


router = APIRouter(prefix="/api/auth", tags=["auth"])


class SignupIn(BaseModel):
    username: str
    password: str
    name: str
    email: str | None = None
    invite_code: str | None = None


class LoginIn(BaseModel):
    username: str
    password: str


class PasswordIn(BaseModel):
    current_password: str
    new_password: str


class DevLoginIn(BaseModel):
    user_id: str


def _check_password_rules(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise HTTPException(422, f"Password must be at least {MIN_PASSWORD} characters")


@router.get("/config")
async def config(session: AsyncSession = Depends(get_session)) -> dict:
    """What the sign-in page needs. In dev mode it also lists accounts for one-click demo login."""
    demo = []
    if settings.dev_mode:
        users = (await session.scalars(select(User).order_by(User.name))).all()
        demo = [{"id": u.id, "name": u.name, "expertise": u.expertise} for u in users]
    return {
        "dev_mode": settings.dev_mode,
        "demo_users": demo,
        "min_password": MIN_PASSWORD,
        "invite_required": bool(settings.signup_code),
    }


@router.post("/signup")
async def signup(body: SignupIn, session: AsyncSession = Depends(get_session)) -> dict:
    if settings.signup_code and not secrets.compare_digest(
        (body.invite_code or "").strip().encode(), settings.signup_code.encode()
    ):
        raise HTTPException(403, "That invite code is not valid")
    username = body.username.strip().lower()
    if not USERNAME_RE.match(username):
        raise HTTPException(422, "Username: 3-32 characters, letters, digits, dot, dash or underscore")
    _check_password_rules(body.password)
    if not body.name.strip():
        raise HTTPException(422, "Name is required")
    email = (body.email or f"{username}@users.local").strip().lower()
    if await session.scalar(select(User).where((User.username == username) | (User.email == email))):
        raise HTTPException(409, "That username or email is already taken")
    user = User(name=body.name.strip(), email=email, username=username, password_hash=hash_password(body.password))
    session.add(user)
    await session.commit()
    publish("global", "user.created", to_dict(user))
    return {"token": await create_session(session, user.id), "user": to_dict(user)}


@router.post("/login")
async def login(body: LoginIn, session: AsyncSession = Depends(get_session)) -> dict:
    username = body.username.strip().lower()
    count, last = _failures.get(username, (0, 0.0))
    if count >= MAX_FAILURES and time.monotonic() - last < LOCK_SECONDS:
        raise HTTPException(429, "Too many attempts. Try again in a minute.")
    user = await session.scalar(select(User).where(User.username == username))
    if not user or not verify_password(body.password, user.password_hash):
        _failures[username] = (count + 1 if time.monotonic() - last < LOCK_SECONDS else 1, time.monotonic())
        raise HTTPException(401, "Wrong username or password")
    _failures.pop(username, None)
    return {"token": await create_session(session, user.id), "user": to_dict(user)}


@router.post("/dev-login")
async def dev_login(body: DevLoginIn, session: AsyncSession = Depends(get_session)) -> dict:
    """One-click login as any account, for demos. Dev mode only."""
    user = await session.get(User, body.user_id) if settings.dev_mode else None
    if not user:
        raise HTTPException(404, "Not found")
    return {"token": await create_session(session, user.id), "user": to_dict(user)}


@router.get("/me")
async def me(user: User = Depends(current_user)) -> dict:
    return to_dict(user)


@router.post("/password")
async def change_password(
    body: PasswordIn, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)
) -> dict:
    if user.password_hash and not verify_password(body.current_password, user.password_hash):
        raise HTTPException(401, "Current password is wrong")
    _check_password_rules(body.new_password)
    row = await session.get(User, user.id)
    row.password_hash = hash_password(body.new_password)
    await session.execute(delete(AuthSession).where(AuthSession.user_id == user.id))  # sign out everywhere
    await session.commit()
    return {"token": await create_session(session, user.id)}


@router.post("/logout")
async def logout(user: User = Depends(current_user), session: AsyncSession = Depends(get_session)) -> dict:
    await session.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    await session.commit()
    return {"ok": True}
