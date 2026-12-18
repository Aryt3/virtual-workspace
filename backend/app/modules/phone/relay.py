"""Calls to countries AgentPhone will not dial go through a Twilio number that forwards them.

AgentPhone calls the relay number, Twilio forwards the call to the person, and the person talks to the
AgentPhone voice agent as usual. One relay number forwards to one person at a time, so `dial_through`
points it at the destination and keeps other relayed calls waiting until Twilio has picked the call up.
"""

import asyncio
import logging
from urllib.parse import urlencode

import httpx

from app.core.config import settings

log = logging.getLogger(__name__)

TWILIO_API = "https://api.twilio.com/2010-04-01"
FORWARD_URL = "https://twimlets.com/forward"  # Twilio-hosted; answers with <Dial callerId=…>number</Dial>
RING_SECONDS = 30
# Twilio reads the forwarding target when the call arrives, a moment after AgentPhone accepts it.
SETTLE_SECONDS = 6.0

_lock = asyncio.Lock()
transport: httpx.AsyncBaseTransport | None = None  # tests swap this for a fake


def configured() -> bool:
    return bool(
        settings.twilio_account_sid
        and settings.twilio_api_key_sid
        and settings.twilio_api_key_secret
        and settings.twilio_number
        and settings.twilio_number_sid
    )


def needed(number: str) -> bool:
    return configured() and any(number.startswith(p) for p in settings.phone_relay_prefixes)


async def _point_at(number: str) -> None:
    # Without callerId the forwarded leg shows the original caller, which Austrian networks dropped.
    forward = f"{FORWARD_URL}?{urlencode({'PhoneNumber': number, 'CallerId': settings.twilio_number, 'Timeout': RING_SECONDS})}"
    url = f"{TWILIO_API}/Accounts/{settings.twilio_account_sid}/IncomingPhoneNumbers/{settings.twilio_number_sid}.json"
    async with httpx.AsyncClient(transport=transport, timeout=15) as http:
        resp = await http.post(
            url,
            data={"VoiceUrl": forward, "VoiceMethod": "GET"},
            auth=(settings.twilio_api_key_sid, settings.twilio_api_key_secret),
        )
    if resp.status_code >= 400:
        raise RelayError(f"Twilio relay could not be set ({resp.status_code})")


class RelayError(Exception):
    pass


async def dial_through(number: str, place_call):
    """Point the relay at `number`, then run `place_call(relay_number)` and return its result."""
    async with _lock:
        await _point_at(number)
        result = await place_call(settings.twilio_number)
        await asyncio.sleep(SETTLE_SECONDS)
        return result
