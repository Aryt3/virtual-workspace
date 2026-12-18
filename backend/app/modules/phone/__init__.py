"""phone: AgentPhone connector. Decision channels "sms" and "call", webhook, status and test endpoints."""

import logging

from app.core import decisions
from app.core.config import settings

from . import models as _models  # noqa: F401  (registers phone_* tables)
from .routes import router
from .service import call_channel, sms_channel

decisions.register_channel("sms", sms_channel)
decisions.register_channel("call", call_channel)

log = logging.getLogger("app.modules.phone")


async def startup() -> None:
    if not settings.agentphone_api_key:
        log.warning("phone: AGENTPHONE_API_KEY not set, sms/call channels will skip every decision")
    if not settings.agentphone_webhook_secret:
        log.warning("phone: AGENTPHONE_WEBHOOK_SECRET not set, the webhook accepts unsigned requests")


__all__ = ["router", "startup"]
