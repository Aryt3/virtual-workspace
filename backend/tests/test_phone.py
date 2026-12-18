"""Phone module tests. The AgentPhone HTTP layer is replaced by httpx.MockTransport; nothing leaves the process."""

import asyncio
import hashlib
import hmac
import json
import time
from datetime import UTC, datetime

import httpx
import pytest

from app.core import decisions
from app.core.config import settings
from app.modules.phone import client as ap
from app.modules.phone import routes as phone_router
from app.modules.phone import service

SECRET = "whsec_test"


class FakeAgentPhone:
    """Records requests and answers like the real API."""

    def __init__(self):
        self.requests: list[tuple[str, str, dict]] = []
        self.call: dict = {}
        self.fail_with: tuple[int, dict, dict] | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        self.requests.append((request.method, request.url.path, body))
        if self.fail_with:
            status, payload, headers = self.fail_with
            return httpx.Response(status, json=payload, headers=headers)
        if request.method == "POST" and request.url.path == "/v1/messages":
            n = len(self.sent_sms())
            return httpx.Response(
                200,
                json={
                    "id": f"msg_{n}",
                    "status": "sent",
                    "channel": "sms",
                    "conversation_id": "conv_1",
                    "to_number": body["to_number"],
                },
            )
        if request.method == "POST" and request.url.path == "/v1/calls":
            return httpx.Response(200, json={"id": "call_1", "status": "queued"})
        if request.method == "GET" and request.url.path == "/v1/calls/call_1":
            return httpx.Response(200, json=self.call)
        if request.method == "GET" and request.url.path == "/v1/numbers":
            return httpx.Response(
                200, json={"data": [{"id": settings.agentphone_number_id, "phoneNumber": "+447441924703"}]}
            )
        return httpx.Response(404, json={"detail": "not found"})

    def sent_sms(self) -> list[dict]:
        return [b for m, p, b in self.requests if m == "POST" and p == "/v1/messages"]


@pytest.fixture
def fake(monkeypatch):
    fake = FakeAgentPhone()
    monkeypatch.setattr(
        ap, "client", lambda: ap.AgentPhoneClient(api_key="test", transport=httpx.MockTransport(fake.handler))
    )
    monkeypatch.setattr(settings, "agentphone_api_key", "test")
    monkeypatch.setattr(settings, "agentphone_agent_id", "agt_test")
    monkeypatch.setattr(settings, "agentphone_number_id", "num_test")
    monkeypatch.setattr(settings, "agentphone_webhook_secret", "")
    monkeypatch.setattr(settings, "twilio_number", "")  # no relay unless a test sets one up
    monkeypatch.setattr(settings, "anthropic_api_key", "")  # no LLM fallback in tests
    monkeypatch.setattr(service, "CALL_POLL_SECONDS", 0)
    phone_router._number_cache.clear()
    return fake


async def make_user(client, **fields) -> dict:
    body = {
        "name": "Ada Lovelace",
        "email": f"{time.time_ns()}@example.com",
        "phone_number": "+43 660 1234567",
        "work_start": "00:00",
        "work_end": "00:00",
        **fields,
    }
    return (await client.post("/api/users", json=body)).json()


def signed(body: bytes, secret: str = SECRET, ts: int | None = None, webhook_id: str = "wh_1") -> dict:
    ts = str(int(time.time()) if ts is None else ts)
    sig = "sha256=" + hmac.new(secret.encode(), ts.encode() + b"." + body, hashlib.sha256).hexdigest()
    return {
        "X-Webhook-Signature": sig,
        "X-Webhook-Timestamp": ts,
        "X-Webhook-ID": webhook_id,
        "Content-Type": "application/json",
    }


def sms_event(text: str, from_number: str = "+436601234567", conversation_id: str = "conv_1") -> dict:
    return {
        "event": "agent.message",
        "channel": "sms",
        "agentId": "agt_test",
        "data": {
            "messageId": "msg_in",
            "conversationId": conversation_id,
            "numberId": "num_test",
            "from": from_number,
            "to": "+447441924703",
            "message": text,
            "direction": "inbound",
        },
    }


# ---------------------------------------------------------------- parsing


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        ("1", "accept"),
        ("2", "delegate"),
        (" 1. ", "accept"),
        ("option 2", "delegate"),
        ("two", "delegate"),
        ("accept", "accept"),
        ("ACCEPT", "accept"),
        ("Delegate", "delegate"),
        ("acc", "accept"),
        ("yes", "accept"),
        ("Yes please", "accept"),
        ("ok", "accept"),
        ("no", "delegate"),
        ("nope", "delegate"),
        ("I'll accept it, thanks", "accept"),
        ("please delegate this one", "delegate"),
        ("3", None),
        ("maybe later", None),
        ("", None),
        ("accept or delegate?", None),
    ],
)
def test_parse_answer(reply, expected):
    assert service.parse_answer(reply, ["accept", "delegate"]) == expected


def test_parse_answer_free_text_and_other_options():
    assert service.parse_answer("Use the blue one", []) == "Use the blue one"
    assert service.parse_answer("b", ["A", "B"]) == "B"
    assert service.parse_answer("2", ["Option A: retry", "Option B: skip"]) == "Option B: skip"
    assert service.parse_answer("yes", ["confirm", "decline"]) == "confirm"
    assert service.parse_answer("no", ["confirm", "decline"]) == "decline"


def test_sms_text_and_segments():
    assert service.sms_segments("x" * 160) == 1
    assert service.sms_segments("x" * 161) == 2
    assert service.sms_segments("ü" * 70) == 1  # ü is GSM-7
    assert service.sms_segments("ł" * 71) == 2  # forces UCS-2
    assert service.to_sms_text("It’s “done” — ok…") == 'It\'s "done" - ok...'
    text = service.format_question_sms(
        {"question": "Task X matches your skills", "options": ["accept", "delegate"]}
    )
    assert text == "Workspace PA: Task X matches your skills\nReply 1 = accept, 2 = delegate"


# ---------------------------------------------------------------- working hours


@pytest.mark.parametrize(
    ("tz", "start", "end", "utc", "inside"),
    [
        ("Europe/Vienna", "09:00", "17:00", "2026-12-18T08:30:00", True),  # 09:30 Vienna (UTC+1)
        ("Europe/Vienna", "09:00", "17:00", "2026-12-18T16:00:00", False),  # 17:00 Vienna, end is exclusive
        ("Europe/Vienna", "09:00", "17:00", "2026-07-18T07:30:00", True),  # 09:30 Vienna in summer (UTC+2)
        ("America/New_York", "09:00", "17:00", "2026-12-18T13:00:00", False),  # 08:00 New York
        ("America/New_York", "09:00", "17:00", "2026-12-18T15:00:00", True),  # 10:00 New York
        ("Asia/Tokyo", "09:00", "17:00", "2026-12-18T23:30:00", False),  # 08:30 next day in Tokyo
        ("Asia/Kolkata", "09:00", "18:00", "2026-12-18T03:45:00", True),  # 09:15 Kolkata (UTC+5:30)
        ("Europe/London", "22:00", "06:00", "2026-12-18T23:00:00", True),  # overnight window
        ("Europe/London", "22:00", "06:00", "2026-12-18T12:00:00", False),
        ("Not/AZone", "09:00", "17:00", "2026-12-18T10:00:00", True),  # bad zone falls back to UTC
    ],
)
def test_working_hours(tz, start, end, utc, inside):
    at = datetime.fromisoformat(utc).replace(tzinfo=UTC)
    user = {"timezone": tz, "work_start": start, "work_end": end}
    assert service.in_working_hours(user, at) is inside


async def test_outside_hours_sends_nothing(client, fake):
    # a window that is never "now": one minute long, twelve hours away from the current UTC time
    hour = (datetime.now(UTC).hour + 12) % 24
    user = await make_user(client, timezone="UTC", work_start=f"{hour:02d}:00", work_end=f"{hour:02d}:01")
    decision = await decisions.ask_user(user["id"], "task_offer", "Take task X?", ["accept", "delegate"])
    result = await service.deliver_sms(decision["id"])
    assert result["sent"] is False and "working hours" in result["reason"]
    assert fake.requests == []


async def test_no_phone_number_sends_nothing(client, fake):
    user = await make_user(client, phone_number=None)
    decision = await decisions.ask_user(user["id"], "task_offer", "Take task X?", ["accept", "delegate"])
    assert (await service.deliver_call(decision["id"]))["reason"] == "user has no phone number"
    assert fake.requests == []


# ---------------------------------------------------------------- SMS round trip


async def test_sms_decision_round_trip(client, fake, monkeypatch):
    monkeypatch.setattr(settings, "agentphone_webhook_secret", SECRET)
    user = await make_user(client)
    decision = await decisions.ask_user(
        user["id"],
        "task_offer",
        "Task X matches your skills. Accept or delegate?",
        ["accept", "delegate"],
        context={"task_id": "t1"},
        channels=["sms"],
    )
    for _ in range(50):  # the channel runs as a task
        if fake.sent_sms():
            break
        await asyncio.sleep(0.01)
    [question] = fake.sent_sms()
    assert question["to_number"] == "+436601234567"
    assert question["number_id"] == "num_test" and question["agent_id"] == "agt_test"
    assert "Reply 1 = accept, 2 = delegate" in question["body"]

    waiter = asyncio.create_task(decisions.wait_for_answer(decision["id"], timeout=5))
    await asyncio.sleep(0.05)  # let the waiter register (core checks the DB before it registers its future)
    body = json.dumps(sms_event("1")).encode()
    res = await client.post("/api/phone/webhook", content=body, headers=signed(body))
    assert res.status_code == 200 and res.json() == {"ok": True}
    assert await waiter == "accept"

    stored = (await client.get(f"/api/decisions?user_id={user['id']}")).json()[0]
    assert stored["answered_via"] == "sms" and stored["answer"] == "accept"
    confirmation = fake.sent_sms()[-1]
    assert confirmation["body"].startswith("Got it: accept")

    status = (await client.get("/api/phone/status")).json()
    assert status["spent_today_usd"] == pytest.approx(0.14)  # question + confirmation, one segment each
    assert status["number"] == "+447441924703" and status["daily_cap_usd"] == service.DAILY_CAP_USD


async def test_sms_reply_by_number_when_conversation_unknown(client, fake):
    user = await make_user(client)
    decision = await decisions.ask_user(user["id"], "agent_blocked", "Agent Y is blocked", ["A", "B"])
    assert (await service.deliver_sms(decision["id"]))["sent"]
    body = json.dumps(sms_event("b", conversation_id="other")).encode()
    assert (await client.post("/api/phone/webhook", content=body)).status_code == 200  # unsigned: dev mode
    assert await decisions.wait_for_answer(decision["id"], timeout=1) == "B"


async def test_unclear_sms_reply_asks_again(client, fake):
    user = await make_user(client)
    decision = await decisions.ask_user(user["id"], "task_offer", "Take it?", ["accept", "delegate"])
    await service.deliver_sms(decision["id"])
    body = json.dumps(sms_event("hmm what is this")).encode()
    await client.post("/api/phone/webhook", content=body, headers={"X-Webhook-ID": "a"})
    assert "didn't get that" in fake.sent_sms()[-1]["body"]
    body = json.dumps(sms_event("2")).encode()
    await client.post("/api/phone/webhook", content=body, headers={"X-Webhook-ID": "b"})
    assert await decisions.wait_for_answer(decision["id"], timeout=1) == "delegate"


async def test_sms_reply_after_in_app_answer(client, fake):
    user = await make_user(client)
    decision = await decisions.ask_user(user["id"], "task_offer", "Take it?", ["accept", "delegate"])
    await service.deliver_sms(decision["id"])
    await client.post(f"/api/decisions/{decision['id']}/answer", json={"answer": "delegate"})
    body = json.dumps(sms_event("1")).encode()
    await client.post("/api/phone/webhook", content=body)
    stored = (await client.get(f"/api/decisions?user_id={user['id']}")).json()[0]
    assert stored["answer"] == "delegate" and stored["answered_via"] == "app"
    assert fake.sent_sms()[-1]["body"].startswith("Already answered")


# ---------------------------------------------------------------- call


async def test_call_resolves_from_polled_transcript(client, fake):
    user = await make_user(client)
    decision = await decisions.ask_user(user["id"], "task_offer", "Take task X?", ["accept", "delegate"])
    fake.call = {
        "id": "call_1",
        "status": "completed",
        "endedAt": "2026-12-18T12:00:40Z",
        "durationSeconds": 40,
        "transcripts": [
            {"transcript": "Hello?", "response": "Would you accept or delegate task X?"},
            {"transcript": "Delegate it please", "response": "Got it, I will record delegate."},
        ],
    }
    result = await service.deliver_call(decision["id"], watch=False)
    assert result == {"sent": True, "call_id": "call_1", "status": "queued"}
    _, _, call_body = next(r for r in fake.requests if r[1] == "/v1/calls")
    assert call_body["toNumber"] == "+436601234567" and "Take task X?" in call_body["systemPrompt"]
    await service.watch_call("call_1")
    assert await decisions.wait_for_answer(decision["id"], timeout=1) == "delegate"
    assert (await service.spent_today()) == pytest.approx(0.22)  # reserve of 0.66 corrected to one minute


async def test_call_ended_webhook_resolves_and_failed_call_does_not(client, fake):
    user = await make_user(client)
    decision = await decisions.ask_user(user["id"], "task_offer", "Take task X?", ["accept", "delegate"])
    await service.deliver_call(decision["id"], watch=False)
    event = {
        "event": "agent.call_ended",
        "channel": "voice",
        "data": {
            "callId": "call_1",
            "status": "completed",
            "durationSeconds": 25,
            "transcript": [
                {"role": "agent", "content": "Accept or delegate?"},
                {"role": "user", "content": "accept"},
            ],
        },
    }
    body = json.dumps(event).encode()
    await client.post("/api/phone/webhook", content=body, headers={"X-Webhook-ID": "call_ended_call_1"})
    assert await decisions.wait_for_answer(decision["id"], timeout=1) == "accept"

    other = await decisions.ask_user(user["id"], "task_offer", "Take task Z?", ["accept", "delegate"])
    fake.requests.clear()
    await service.deliver_call(other["id"], watch=False)
    await service.finish_call(
        {"id": "call_1", "status": "failed", "failureReason": "Destination not permitted"}
    )
    assert await decisions.wait_for_answer(other["id"], timeout=0.05) is None


# ---------------------------------------------------------------- cap


async def test_daily_cap(client, fake, monkeypatch):
    monkeypatch.setattr(service, "DAILY_CAP_USD", 0.15)  # two one-segment SMS
    user = await make_user(client)
    d1 = await decisions.ask_user(user["id"], "task_offer", "One?", ["accept", "delegate"])
    d2 = await decisions.ask_user(user["id"], "task_offer", "Two?", ["accept", "delegate"])
    d3 = await decisions.ask_user(user["id"], "task_offer", "Three?", ["accept", "delegate"])
    assert (await service.deliver_sms(d1["id"]))["sent"]
    assert (await service.deliver_sms(d2["id"]))["sent"]
    third = await service.deliver_sms(d3["id"])
    assert third["sent"] is False and "daily cap" in third["reason"]
    assert len(fake.sent_sms()) == 2
    # a call reserves three minutes up front, which does not fit either
    assert "daily cap" in (await service.deliver_call(d3["id"]))["reason"]
    status = (await client.get("/api/phone/status")).json()
    assert status["spent_today_usd"] == pytest.approx(0.14) and status[
        "remaining_today_usd"
    ] == pytest.approx(0.01)


async def test_rejected_send_costs_nothing_and_errors_are_typed(client, fake):
    user = await make_user(client)
    decision = await decisions.ask_user(user["id"], "task_offer", "One?", ["accept", "delegate"])
    fake.fail_with = (402, {"detail": "Insufficient balance"}, {})
    result = await service.deliver_call(decision["id"], watch=False)
    assert result["sent"] is False and "Insufficient balance" in result["reason"]
    assert await service.spent_today() == 0

    c = ap.AgentPhoneClient(api_key="k", transport=httpx.MockTransport(fake.handler))
    fake.fail_with = (409, {"detail": "Number is activating"}, {"Retry-After": "30"})
    with pytest.raises(ap.Conflict) as conflict:
        await c.create_call("+441234")
    assert conflict.value.retry_after == 30
    fake.fail_with = (429, {"error": {"message": "Too many", "code": "CONVERSATION_AWAITING_REPLY"}}, {})
    with pytest.raises(ap.RateLimited) as limited:
        await c.send_message("+441234", "hi")
    assert limited.value.code == "CONVERSATION_AWAITING_REPLY"


# ---------------------------------------------------------------- webhook security


def test_verify_signature():
    body = b'{"event":"agent.message"}'
    headers = signed(body)
    sig, ts = headers["X-Webhook-Signature"], headers["X-Webhook-Timestamp"]
    assert phone_router.verify_signature(body, sig, ts, SECRET)
    assert not phone_router.verify_signature(body + b" ", sig, ts, SECRET)  # body changed
    assert not phone_router.verify_signature(body, sig, ts, "other")  # wrong secret
    assert not phone_router.verify_signature(body, sig, ts, SECRET, now=int(ts) + 301)  # stale
    assert not phone_router.verify_signature(body, sig, ts, SECRET, now=int(ts) - 301)  # from the future
    assert not phone_router.verify_signature(body, None, ts, SECRET)
    assert not phone_router.verify_signature(body, sig.removeprefix("sha256="), ts, SECRET)
    assert not phone_router.verify_signature(body, sig, "abc", SECRET)


async def test_webhook_rejects_bad_and_stale(client, fake, monkeypatch):
    monkeypatch.setattr(settings, "agentphone_webhook_secret", SECRET)
    body = json.dumps(sms_event("1")).encode()
    assert (await client.post("/api/phone/webhook", content=body)).status_code == 401  # unsigned
    assert (
        await client.post("/api/phone/webhook", content=body, headers=signed(body, secret="wrong"))
    ).status_code == 401
    stale = signed(body, ts=int(time.time()) - 600)
    assert (await client.post("/api/phone/webhook", content=body, headers=stale)).status_code == 401
    assert (await client.post("/api/phone/webhook", content=body, headers=signed(body))).status_code == 200


async def test_webhook_dedupe(client, fake, monkeypatch):
    calls = []

    async def record(payload):
        calls.append(payload)

    monkeypatch.setattr(service, "handle_event", record)
    monkeypatch.setattr(settings, "agentphone_webhook_secret", SECRET)
    body = json.dumps(sms_event("1")).encode()
    first = await client.post("/api/phone/webhook", content=body, headers=signed(body, webhook_id="wh_dup"))
    again = await client.post("/api/phone/webhook", content=body, headers=signed(body, webhook_id="wh_dup"))
    other = await client.post("/api/phone/webhook", content=body, headers=signed(body, webhook_id="wh_new"))
    assert first.json() == {"ok": True} and again.json() == {"ok": True, "duplicate": True}
    assert other.json() == {"ok": True}
    assert len(calls) == 2


# ---------------------------------------------------------------- endpoints


async def test_test_endpoint_ignores_hours_but_not_number(client, fake):
    hour = (datetime.now(UTC).hour + 12) % 24
    user = await make_user(client, timezone="UTC", work_start=f"{hour:02d}:00", work_end=f"{hour:02d}:01")
    res = (await client.post("/api/phone/test", json={"user_id": user["id"], "mode": "sms"})).json()
    assert res["sent"] is True and res["mode"] == "sms"
    assert "did this reach you?" in fake.sent_sms()[0]["body"]
    nobody = await make_user(client, phone_number=None)
    res = (await client.post("/api/phone/test", json={"user_id": nobody["id"], "mode": "call"})).json()
    assert res["sent"] is False
    assert (await client.post("/api/phone/test", json={"user_id": "nope", "mode": "sms"})).status_code == 404


async def test_status_when_unconfigured(client, fake, monkeypatch):
    monkeypatch.setattr(settings, "agentphone_api_key", "")
    status = (await client.get("/api/phone/status")).json()
    assert status["enabled"] is False and status["spent_today_usd"] == 0


async def test_call_to_a_blocked_country_goes_through_the_relay(client, fake, monkeypatch):
    from app.modules.phone import relay

    twilio: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        twilio.append(request)
        return httpx.Response(200, json={})

    for key, value in {
        "twilio_account_sid": "AC_test",
        "twilio_api_key_sid": "SK_test",
        "twilio_api_key_secret": "secret",
        "twilio_number": "+18005550100",
        "twilio_number_sid": "PN_test",
    }.items():
        monkeypatch.setattr(settings, key, value)
    monkeypatch.setattr(relay, "transport", httpx.MockTransport(handler))
    monkeypatch.setattr(relay, "SETTLE_SECONDS", 0)

    user = await make_user(client)
    await client.patch(f"/api/users/{user['id']}", json={"phone_number": "+43660000000"}, headers={"X-User-Id": user["id"]})
    decision = await decisions.ask_user(user["id"], "task_offer", "Take task X?", ["accept", "delegate"])
    result = await service.deliver_call(decision["id"], force_hours=True, watch=False)

    assert result["sent"] is True
    # Twilio was pointed at the person, showing the relay number as caller...
    assert twilio[0].url.path.endswith("/IncomingPhoneNumbers/PN_test.json")
    form = dict(httpx.QueryParams(twilio[0].content.decode()))
    assert "PhoneNumber=%2B43660000000" in form["VoiceUrl"] and "CallerId=%2B18005550100" in form["VoiceUrl"]
    # ...and AgentPhone dialled the relay, not the person.
    _, _, call_body = next(r for r in fake.requests if r[1] == "/v1/calls")
    assert call_body["toNumber"] == "+18005550100"
