import hashlib
import hmac
import json
import logging
import re
import time
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError

from app.core import decisions
from app.core.config import settings
from app.core.db import SessionLocal
from app.core.models import User

from . import client as ap
from . import service
from .models import PhoneWebhookEvent

log = logging.getLogger("app.modules.phone")
router = APIRouter(prefix="/api/phone", tags=["phone"])

SIGNATURE_TOLERANCE_SECONDS = 300


def verify_signature(
    raw_body: bytes, signature: str | None, timestamp: str | None, secret: str, now: float | None = None
) -> bool:
    """AgentPhone scheme: `sha256=` + HMAC-SHA256(secret, f"{timestamp}.{raw_body}"), timestamp within 5 min."""
    if not secret or not isinstance(raw_body, bytes):
        return False
    if not timestamp or not re.fullmatch(r"[0-9]{1,12}", timestamp):
        return False
    if not signature or not re.fullmatch(r"sha256=[0-9a-f]{64}", signature):
        return False
    if abs((time.time() if now is None else now) - int(timestamp)) > SIGNATURE_TOLERANCE_SECONDS:
        return False
    expected = hmac.new(
        secret.encode(), timestamp.encode("ascii") + b"." + raw_body, hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest("sha256=" + expected, signature)


@router.post("/webhook")
async def webhook(request: Request, background: BackgroundTasks) -> dict:
    """AgentPhone events. Verifies, de-duplicates and acknowledges at once; the work runs after the response."""
    raw = await request.body()
    secret = settings.agentphone_webhook_secret
    if secret:
        if not verify_signature(
            raw,
            request.headers.get("X-Webhook-Signature"),
            request.headers.get("X-Webhook-Timestamp"),
            secret,
        ):
            raise HTTPException(401, "Invalid webhook signature")
    else:
        log.warning("phone: AGENTPHONE_WEBHOOK_SECRET is empty, accepting an unsigned webhook (dev only)")
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(400, "Body is not JSON") from exc
    if not isinstance(payload, dict):
        raise HTTPException(400, "Body is not a JSON object")

    webhook_id = request.headers.get("X-Webhook-ID")
    if webhook_id:
        async with SessionLocal() as session:
            session.add(PhoneWebhookEvent(id=webhook_id, event=str(payload.get("event", ""))))
            try:
                await session.commit()
            except IntegrityError:
                return {"ok": True, "duplicate": True}

    if payload.get("event") == "agent.message" and payload.get("channel") == "voice":
        # Only happens if the agent is switched to webhook voice mode; our calls run hosted.
        return {"text": "Sorry, please answer in the workspace app. Goodbye.", "hangup": True}

    background.add_task(service.handle_event, payload)
    return {"ok": True}


_number_cache: dict[str, str] = {}


async def _our_number() -> str | None:
    number_id = settings.agentphone_number_id
    if not number_id:
        return None
    if number_id not in _number_cache:
        try:
            for number in await ap.client().list_numbers():
                if number.get("id") == number_id:
                    _number_cache[number_id] = number.get("phoneNumber")
        except ap.AgentPhoneError as exc:  # network trouble must not break /status
            log.warning("phone: could not list numbers: %s", exc)
    return _number_cache.get(number_id)


@router.get("/status")
async def status() -> dict:
    spent = await service.spent_today()
    return {
        "number": await _our_number(),
        "number_id": settings.agentphone_number_id or None,
        "agent_id": settings.agentphone_agent_id or None,
        "spent_today_usd": spent,
        "daily_cap_usd": service.DAILY_CAP_USD,
        "remaining_today_usd": round(max(0.0, service.DAILY_CAP_USD - spent), 4),
        "enabled": bool(settings.agentphone_api_key and settings.agentphone_agent_id),
        "webhook_signed": bool(settings.agentphone_webhook_secret),
        "prices_usd": {
            "sms_segment": service.SMS_SEGMENT_USD,
            "call_minute": service.CALL_PER_MINUTE_USD,
        },
    }


class TestIn(BaseModel):
    user_id: str
    mode: Literal["sms", "call"] = "sms"


@router.post("/test")
async def test(body: TestIn) -> dict:
    """Send a real test question to a user. Skips the working-hours gate; the cap and phone number still apply."""
    async with SessionLocal() as session:
        user = await session.get(User, body.user_id)
    if not user:
        raise HTTPException(404, "User not found")
    decision = await decisions.ask_user(
        user.id,
        "phone_test",
        "Test from your workspace assistant: did this reach you?",
        ["yes", "no"],
        context={"test": True, "mode": body.mode},
    )
    deliver = service.deliver_sms if body.mode == "sms" else service.deliver_call
    result = await deliver(decision["id"], force_hours=True)
    return {"decision_id": decision["id"], "mode": body.mode, **result}
