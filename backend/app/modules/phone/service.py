"""Phone channels for decisions: SMS and outbound calls through AgentPhone.

Flow:
- core.decisions calls `sms_channel` / `call_channel` with the decision dict.
- Each delivery is gated: the user has a number, it is inside their working hours, and the daily cap allows it.
  Otherwise nothing is sent and the reason is logged; the decision stays answerable in-app.
- SMS: the question goes out with numbered options and a PhoneSession remembers the conversation. The reply
  arrives on the webhook (`handle_event`), is mapped to an option and resolves the decision.
- Call: hosted mode with a per-call systemPrompt. The answer is read from the transcript, either from the
  `agent.call_ended` webhook or by polling GET /v1/calls/{id} (works without a public webhook).
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
from datetime import UTC, datetime, time
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import anthropic
from sqlalchemy import func, select

from app.core import decisions
from app.core.config import settings
from app.core.db import SessionLocal
from app.core.llm import anthropic_client
from app.core.models import Decision, User, now

from . import client as ap
from . import relay
from .models import PhoneSession, PhoneSpend

log = logging.getLogger("app.modules.phone")

# --- cost model (USD). Account credit is ~$24, so keep this conservative. ---
DAILY_CAP_USD = 2.00
SMS_SEGMENT_USD = 0.07  # UK outbound SMS, per segment
CALL_PER_MINUTE_USD = 0.22  # hosted voice (we always pass systemPrompt, so the built-in LLM runs the call)
CALL_RESERVE_MINUTES = 3  # reserved against the cap when a call is placed; corrected when it ends
CALL_MIN_CHARGE_USD = 0.01
MAX_CALL_SECONDS = 150  # the watcher ends a call that runs longer than this
CALL_POLL_SECONDS = 10.0
CALL_RING_TIMEOUT_SECONDS = 30

TERMINAL_CALL_STATUSES = {
    "completed",
    "failed",
    "busy",
    "no-answer",
    "no_answer",
    "canceled",
    "cancelled",
    "ended",
}


class CapExceeded(Exception):
    pass


# ---------------------------------------------------------------- helpers


def normalize_number(number: str | None) -> str:
    if not number:
        return ""
    digits = re.sub(r"[^\d]", "", number)
    return f"+{digits}" if digits else ""


def utc_day(at: datetime | None = None) -> str:
    return (at or now()).astimezone(UTC).strftime("%Y-%m-%d")


_GSM7 = set(
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§"
    "¿abcdefghijklmnopqrstuvwxyzäöñüà"
)
_GSM7_EXT = set("^{}\\[~]|€")
_ASCII_FOLD = {"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", " ": " "}


def to_sms_text(text: str) -> str:
    """Fold common typographic characters to ASCII so the message stays GSM-7 (160 chars per segment)."""
    return "".join(_ASCII_FOLD.get(ch, ch) for ch in text)


def sms_segments(text: str) -> int:
    if all(ch in _GSM7 or ch in _GSM7_EXT for ch in text):
        units = sum(2 if ch in _GSM7_EXT else 1 for ch in text)
        single, multi = 160, 153
    else:
        units = sum(2 if ord(ch) > 0xFFFF else 1 for ch in text)  # UTF-16 code units
        single, multi = 70, 67
    return 1 if units <= single else math.ceil(units / multi)


def sms_cost(text: str) -> float:
    return round(sms_segments(text) * SMS_SEGMENT_USD, 4)


def call_cost(duration_seconds: float | None) -> float:
    if not duration_seconds:
        return CALL_MIN_CHARGE_USD
    return round(max(CALL_MIN_CHARGE_USD, math.ceil(duration_seconds / 60) * CALL_PER_MINUTE_USD), 4)


def _parse_hhmm(value: str | None, default: time) -> time:
    try:
        hours, minutes = (value or "").split(":")[:2]
        return time(int(hours), int(minutes))
    except (ValueError, TypeError):
        return default


def in_working_hours(user: User | dict, at: datetime | None = None) -> bool:
    """True if `at` (default: now) falls inside the user's work_start..work_end in their timezone.

    Windows that cross midnight (e.g. 22:00-06:00) are supported; equal start and end means always.
    """
    get = user.get if isinstance(user, dict) else lambda k, d=None: getattr(user, k, d)
    try:
        tz = ZoneInfo(get("timezone") or "UTC")
    except (ZoneInfoNotFoundError, ValueError):  # unknown or malformed zone name
        log.warning("phone: unknown timezone %r for user %s, using UTC", get("timezone"), get("id"))
        tz = ZoneInfo("UTC")
    local = (at or now()).astimezone(tz).time().replace(second=0, microsecond=0)
    start = _parse_hhmm(get("work_start"), time(9, 0))
    end = _parse_hhmm(get("work_end"), time(17, 0))
    if start == end:
        return True
    if start < end:
        return start <= local < end
    return local >= start or local < end


# ---------------------------------------------------------------- answer parsing

_NUMBER_WORDS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "first": 1,
    "second": 2,
    "third": 3,
}
_YES = {
    "yes",
    "y",
    "yep",
    "yeah",
    "ya",
    "ok",
    "okay",
    "sure",
    "accept",
    "accepted",
    "take",
    "confirm",
    "approve",
}
_NO = {"no", "n", "nope", "nah", "pass", "decline", "reject", "delegate", "skip"}
_YES_OPTIONS = ("accept", "confirm", "yes", "approve", "a")
_NO_OPTIONS = ("delegate", "decline", "no", "reject", "b")


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9_:\-]+", text.lower())


def parse_answer(text: str, options: list[str]) -> str | None:
    """Map a free-form reply to one of `options` without an LLM. Returns None if unsure.

    Understands "1", "option 2", "two", the option text itself, a unique prefix ("acc"), a reply that
    mentions exactly one option, and yes/no words for accept/confirm vs delegate/decline style options.
    With no options the decision is free text, so the reply itself is the answer.
    """
    text = (text or "").strip()
    if not text:
        return None
    if not options:
        return text
    lowered = [o.lower() for o in options]
    words = _words(text)
    if not words:
        return None

    # numbers: "1", "#2", "option 2", "two"
    first = words[0] if words[0] not in ("option", "number", "no.") else (words[1] if len(words) > 1 else "")
    index = int(first) if first.isdigit() else _NUMBER_WORDS.get(first)
    if index is not None and len(words) <= 3:
        return options[index - 1] if 1 <= index <= len(options) else None

    joined = " ".join(words)
    for option, low in zip(options, lowered, strict=True):
        if joined == low or text.lower() == low:
            return option

    # a unique prefix of one option ("acc", "deleg")
    if len(words) == 1 and len(words[0]) >= 3:
        hits = [o for o, low in zip(options, lowered, strict=True) if low.startswith(words[0])]
        if len(hits) == 1:
            return hits[0]

    # the reply mentions exactly one option ("I'll accept it")
    mentioned = [
        o for o, low in zip(options, lowered, strict=True) if re.search(rf"\b{re.escape(low)}\b", joined)
    ]
    if len(mentioned) == 1:
        return mentioned[0]

    # yes / no words, only for short replies
    if len(words) <= 4:
        yes, no = any(w in _YES for w in words), any(w in _NO for w in words)
        if yes != no:
            wanted = _YES_OPTIONS if yes else _NO_OPTIONS
            for candidate in wanted:
                if candidate in lowered:
                    return options[lowered.index(candidate)]
            if len(options) == 2:
                return options[0] if yes else options[1]
    return None


async def classify_with_llm(text: str, options: list[str], question: str) -> str | None:
    """Last resort for replies the parser cannot map. Returns an option or None. Never raises."""
    if not options or not settings.anthropic_api_key or not text.strip():
        return None
    prompt = (
        "A person was asked a question by text message or phone and replied. Decide which option they chose.\n"
        f"Question: {question}\nOptions: {', '.join(options)}\nReply: {text[:2000]}\n\n"
        "Answer with exactly one option, copied verbatim, or NONE if the reply does not clearly pick one."
    )
    try:
        response = await anthropic_client().messages.create(
            model=settings.model_default,
            max_tokens=2000,
            output_config={"effort": "low"},
            messages=[{"role": "user", "content": prompt}],
        )
    except anthropic.AnthropicError as exc:  # network, auth, overload: the decision stays in-app anyway
        log.warning("phone: LLM classification failed: %s", exc)
        return None
    if response.stop_reason == "refusal":
        return None
    answer = "".join(b.text for b in response.content if getattr(b, "type", "") == "text").strip().strip(".")
    return parse_answer(answer, options) if answer and answer.upper() != "NONE" else None


async def resolve_reply(text: str, options: list[str], question: str) -> str | None:
    return parse_answer(text, options) or await classify_with_llm(text, options, question)


# ---------------------------------------------------------------- spend / cap

_lock: asyncio.Lock | None = None
_lock_loop = None


def _spend_lock() -> asyncio.Lock:
    global _lock, _lock_loop
    loop = asyncio.get_running_loop()
    if _lock is None or _lock_loop is not loop:
        _lock, _lock_loop = asyncio.Lock(), loop
    return _lock


async def spent_today(day: str | None = None) -> float:
    async with SessionLocal() as session:
        total = await session.scalar(
            select(func.coalesce(func.sum(PhoneSpend.est_cost_usd), 0.0)).where(
                PhoneSpend.day == (day or utc_day())
            )
        )
    return round(float(total or 0.0), 4)


async def reserve(kind: str, to_number: str, cost: float, user_id=None, decision_id=None, note="") -> str:
    """Record an outbound action before sending it. Raises CapExceeded if it would pass the daily cap."""
    async with _spend_lock():
        spent = await spent_today()
        if spent + cost > DAILY_CAP_USD + 1e-9:
            raise CapExceeded(
                f"daily cap ${DAILY_CAP_USD:.2f} reached (spent ${spent:.2f}, needs ${cost:.2f})"
            )
        async with SessionLocal() as session:
            row = PhoneSpend(
                kind=kind,
                to_number=to_number,
                est_cost_usd=cost,
                user_id=user_id,
                decision_id=decision_id,
                note=note,
                day=utc_day(),
            )
            session.add(row)
            await session.commit()
            return row.id


async def settle(
    spend_id: str,
    *,
    status: str,
    cost: float | None = None,
    external_id: str | None = None,
    note: str | None = None,
) -> None:
    async with SessionLocal() as session:
        row = await session.get(PhoneSpend, spend_id)
        if not row:
            return
        row.status = status
        if cost is not None:
            row.est_cost_usd = cost
        if external_id:
            row.external_id = external_id
        if note:
            row.note = (row.note + " " + note).strip()[:1000]
        await session.commit()


async def send_sms(to_number: str, body: str, *, user_id=None, decision_id=None, number_id=None) -> dict:
    """Send one SMS through the cap. Returns the AgentPhone message dict. Raises CapExceeded / AgentPhoneError."""
    body = to_sms_text(body)
    spend_id = await reserve("sms", to_number, sms_cost(body), user_id, decision_id)
    try:
        result = await ap.client().send_message(to_number, body, number_id=number_id)
    except ap.AgentPhoneError as exc:
        # rejected by the API: nothing was sent (except DELIVERY_UNCONFIRMED, where it may have been)
        sent_maybe = exc.code in ("DELIVERY_UNCONFIRMED", "TIMEOUT")
        await settle(spend_id, status="failed", cost=None if sent_maybe else 0.0, note=str(exc))
        raise
    await settle(spend_id, status="sent", external_id=result.get("id"))
    return result


# ---------------------------------------------------------------- delivery


async def _load(decision_id: str) -> tuple[Decision | None, User | None]:
    async with SessionLocal() as session:
        decision = await session.get(Decision, decision_id)
        user = await session.get(User, decision.user_id) if decision else None
        return decision, user


def _gate(user: User | None, force_hours: bool) -> str | None:
    if not settings.agentphone_api_key or not settings.agentphone_agent_id:
        return "AgentPhone is not configured (AGENTPHONE_API_KEY / AGENTPHONE_AGENT_ID)"
    if not user:
        return "user not found"
    if not normalize_number(user.phone_number):
        return "user has no phone number"
    if not force_hours and not in_working_hours(user):
        return f"outside working hours ({user.work_start}-{user.work_end} {user.timezone})"
    return None


def format_question_sms(decision: dict | Decision) -> str:
    get = decision.get if isinstance(decision, dict) else lambda k: getattr(decision, k)
    question = " ".join(str(get("question")).split())
    options = get("options") or []
    if options:
        choices = ", ".join(f"{i} = {o}" for i, o in enumerate(options, 1))
        tail = f"\nReply {choices}"
    else:
        tail = "\nReply with your answer."
    budget = 300 - len(tail) - len("Workspace PA: ")
    if len(question) > budget:
        question = question[: budget - 3].rstrip() + "..."
    return f"Workspace PA: {question}{tail}"


async def _close_open_sessions(phone_number: str, channel: str, keep: str | None = None) -> None:
    async with SessionLocal() as session:
        rows = (
            await session.scalars(
                select(PhoneSession).where(
                    PhoneSession.phone_number == phone_number,
                    PhoneSession.channel == channel,
                    PhoneSession.status == "open",
                )
            )
        ).all()
        for row in rows:
            if row.id != keep:
                row.status, row.note = "closed", "superseded by a newer question"
        await session.commit()


async def deliver_sms(decision_id: str, force_hours: bool = False) -> dict:
    decision, user = await _load(decision_id)
    if not decision or decision.status != "pending":
        return {"sent": False, "reason": "decision is not pending"}
    reason = _gate(user, force_hours)
    if reason:
        log.info("phone: sms for decision %s skipped: %s", decision_id, reason)
        return {"sent": False, "reason": reason}
    number = normalize_number(user.phone_number)
    try:
        result = await send_sms(
            number, format_question_sms(decision), user_id=user.id, decision_id=decision.id
        )
    except (CapExceeded, ap.AgentPhoneError) as exc:
        log.warning("phone: sms for decision %s not sent: %s", decision_id, exc)
        return {"sent": False, "reason": str(exc)}
    # One open SMS question per number: a bare "1" can only refer to the latest question.
    await _close_open_sessions(number, "sms")
    async with SessionLocal() as session:
        session.add(
            PhoneSession(
                decision_id=decision.id,
                user_id=user.id,
                channel="sms",
                phone_number=number,
                external_id=result.get("id"),
                conversation_id=result.get("conversation_id"),
            )
        )
        await session.commit()
    log.info(
        "phone: sms for decision %s sent to user %s (message %s)", decision_id, user.id, result.get("id")
    )
    return {"sent": True, "message_id": result.get("id"), "status": result.get("status")}


def call_prompt(decision: Decision, user: User) -> tuple[str, str]:
    options = decision.options or []
    if options:
        listed = "; ".join(f"option {i}: {o}" for i, o in enumerate(options, 1))
        choose = (
            f"The options are {listed}. Read them out. When the person picks one, say exactly "
            '"Got it, I will record <option>." using the option word as written, then say goodbye and end the call.'
        )
    else:
        choose = (
            'Listen to their answer, repeat it back as "Got it, I will record: <their answer>.", '
            "then say goodbye and end the call."
        )
    system = (
        f"You are the workspace personal assistant of {user.name}. You are calling them about one decision that "
        f"is waiting for them. The question is: {decision.question}\n{choose}\n"
        "If they are unsure, want to decide later, or the line is bad, tell them they can answer in the app and "
        "end the call. Do not discuss anything else. Keep the whole call under one minute. "
        "If you reach voicemail, leave a one-sentence message that a decision is waiting in the app and hang up."
    )
    greeting = f"Hi {user.name.split()[0] if user.name else ''}, this is your workspace assistant with a quick decision."
    return system, greeting


_tasks: set[asyncio.Task] = set()


def _spawn(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return task


async def deliver_call(decision_id: str, force_hours: bool = False, watch: bool = True) -> dict:
    decision, user = await _load(decision_id)
    if not decision or decision.status != "pending":
        return {"sent": False, "reason": "decision is not pending"}
    reason = _gate(user, force_hours)
    if reason:
        log.info("phone: call for decision %s skipped: %s", decision_id, reason)
        return {"sent": False, "reason": reason}
    number = normalize_number(user.phone_number)
    try:
        spend_id = await reserve(
            "call",
            number,
            round(CALL_RESERVE_MINUTES * CALL_PER_MINUTE_USD, 4),
            user.id,
            decision.id,
            note="reserved; corrected when the call ends",
        )
    except CapExceeded as exc:
        log.warning("phone: call for decision %s not placed: %s", decision_id, exc)
        return {"sent": False, "reason": str(exc)}
    system, greeting = call_prompt(decision, user)
    try:

        async def place(to: str) -> dict:
            return await ap.client().create_call(
                to,
                system_prompt=system,
                initial_greeting=greeting,
                ring_timeout_seconds=CALL_RING_TIMEOUT_SECONDS,
            )

        result = await (relay.dial_through(number, place) if relay.needed(number) else place(number))
    except (ap.AgentPhoneError, relay.RelayError) as exc:
        await settle(spend_id, status="failed", cost=0.0, note=str(exc))
        log.warning("phone: call for decision %s not placed: %s", decision_id, exc)
        return {"sent": False, "reason": str(exc)}
    call_id = result.get("id") or result.get("callId")
    await settle(spend_id, status="sent", external_id=call_id)
    async with SessionLocal() as session:
        session.add(
            PhoneSession(
                decision_id=decision.id,
                user_id=user.id,
                channel="call",
                phone_number=number,
                external_id=call_id,
            )
        )
        await session.commit()
    log.info("phone: call for decision %s placed to user %s (call %s)", decision_id, user.id, call_id)
    if watch and call_id:
        _spawn(watch_call(call_id))
    return {"sent": True, "call_id": call_id, "status": result.get("status")}


async def sms_channel(decision: dict) -> None:
    """Registered with core.decisions as channel "sms"."""
    try:
        await deliver_sms(decision["id"])
    except Exception:
        log.exception("phone: sms channel failed for decision %s", decision.get("id"))


async def call_channel(decision: dict) -> None:
    """Registered with core.decisions as channel "call"."""
    try:
        await deliver_call(decision["id"])
    except Exception:
        log.exception("phone: call channel failed for decision %s", decision.get("id"))


# ---------------------------------------------------------------- inbound


async def _find_sms_session(conversation_id: str | None, from_number: str) -> PhoneSession | None:
    async with SessionLocal() as session:
        if conversation_id:
            row = await session.scalar(
                select(PhoneSession)
                .where(PhoneSession.conversation_id == conversation_id, PhoneSession.status == "open")
                .order_by(PhoneSession.created_at.desc())
                .limit(1)
            )
            if row:
                return row
        return await session.scalar(
            select(PhoneSession)
            .where(
                PhoneSession.phone_number == from_number,
                PhoneSession.channel == "sms",
                PhoneSession.status == "open",
            )
            .order_by(PhoneSession.created_at.desc())
            .limit(1)
        )


async def _set_session(session_id: str, status: str, note: str = "") -> None:
    async with SessionLocal() as session:
        row = await session.get(PhoneSession, session_id)
        if row:
            row.status = status
            if note:
                row.note = note[:1000]
            await session.commit()


async def _reply(to_number: str, body: str, number_id: str | None, user_id=None, decision_id=None) -> None:
    try:
        await send_sms(to_number, body, user_id=user_id, decision_id=decision_id, number_id=number_id)
    except (CapExceeded, ap.AgentPhoneError) as exc:
        log.warning("phone: reply to %s not sent: %s", user_id or "unknown user", exc)


async def handle_inbound_sms(data: dict) -> None:
    from_number = normalize_number(data.get("from"))
    text = (data.get("message") or "").strip()
    number_id = data.get("numberId")
    row = await _find_sms_session(data.get("conversationId"), from_number)
    if not row:
        log.info("phone: inbound sms with no open question, ignored")
        return
    decision, _user = await _load(row.decision_id)
    if not decision:
        await _set_session(row.id, "closed", "decision missing")
        return
    if decision.status != "pending":
        await _set_session(row.id, "closed", f"already answered via {decision.answered_via}")
        await _reply(
            from_number,
            f"Already answered in the {decision.answered_via or 'app'}: {decision.answer}.",
            number_id,
            row.user_id,
            decision.id,
        )
        return
    answer = await resolve_reply(text, decision.options or [], decision.question)
    if answer is None:
        if "clarified" in (row.note or ""):
            log.info("phone: second unclear reply for decision %s, leaving it in-app", decision.id)
            return
        await _set_session(row.id, "open", "clarified")
        choices = ", ".join(f"{i} = {o}" for i, o in enumerate(decision.options or [], 1))
        await _reply(
            from_number, f"Sorry, I didn't get that. Reply {choices}.", number_id, row.user_id, decision.id
        )
        return
    result = await decisions.answer_decision(decision.id, answer, via="sms")
    if result is None:  # answered elsewhere in the meantime
        await _set_session(row.id, "closed", "answered elsewhere")
        return
    await _set_session(row.id, "resolved", f"answer: {answer}")
    log.info("phone: decision %s answered via sms: %s", decision.id, answer)
    await _reply(
        from_number, f"Got it: {answer}. Recorded in your workspace.", number_id, row.user_id, decision.id
    )


_RECORD_RE = re.compile(r"i will record:?\s*(.+?)[.!]?$", re.IGNORECASE)


def _turns_from_call(call: dict) -> list[tuple[str, str]]:
    """Normalize both transcript shapes: webhook [{role, content}] and GET call [{transcript, response}]."""
    turns: list[tuple[str, str]] = []
    transcript = call.get("transcript") if isinstance(call.get("transcript"), list) else None
    if transcript is not None:
        for item in transcript:
            role = "agent" if item.get("role") in ("agent", "assistant") else "user"
            turns.append((role, item.get("content") or ""))
        return turns
    for item in call.get("transcripts") or []:
        if item.get("transcript"):
            turns.append(("user", item["transcript"]))
        if item.get("response"):
            turns.append(("agent", item["response"]))
    return turns


async def answer_from_transcript(
    turns: list[tuple[str, str]], options: list[str], question: str, summary: str = ""
) -> str | None:
    # 1. the agent confirmed: "Got it, I will record accept."
    for role, content in reversed(turns):
        if role == "agent":
            match = _RECORD_RE.search(content.strip())
            if match:
                picked = parse_answer(match.group(1), options)
                if picked:
                    return picked
    # 2. a user turn that maps cleanly, latest first
    for role, content in reversed(turns):
        if role == "user" and options:
            picked = parse_answer(content, options)
            if picked:
                return picked
    # 3. the LLM over the whole call
    text = "\n".join(f"{role}: {content}" for role, content in turns)
    if summary:
        text += f"\nsummary: {summary}"
    return await classify_with_llm(text, options, question) if options else None


async def finish_call(call: dict) -> None:
    """Resolve the decision behind a finished call and correct its spend. Safe to call twice."""
    call_id = call.get("callId") or call.get("id")
    if not call_id:
        return
    async with SessionLocal() as session:
        spend = await session.scalar(select(PhoneSpend).where(PhoneSpend.external_id == call_id))
        if spend and spend.status != "done":
            spend.status = "done"
            spend.est_cost_usd = call_cost(call.get("durationSeconds"))
            if call.get("failureReason"):
                spend.note = (spend.note + f" failure: {call['failureReason']}").strip()
        row = await session.scalar(
            select(PhoneSession).where(PhoneSession.external_id == call_id, PhoneSession.channel == "call")
        )
        await session.commit()
    if not row or row.status != "open":
        return
    status = call.get("status") or ""
    if status in ("failed", "busy", "no-answer", "no_answer", "canceled", "cancelled"):
        reason = call.get("failureReason") or status
        log.warning("phone: call %s for decision %s did not connect: %s", call_id, row.decision_id, reason)
        await _set_session(row.id, "failed", reason)
        return
    decision, _user = await _load(row.decision_id)
    if not decision or decision.status != "pending":
        await _set_session(row.id, "closed", "decision no longer pending")
        return
    answer = await answer_from_transcript(
        _turns_from_call(call), decision.options or [], decision.question, call.get("summary") or ""
    )
    if answer is None:
        log.info("phone: call %s ended without a clear answer for decision %s", call_id, decision.id)
        await _set_session(row.id, "failed", "no clear answer in transcript")
        return
    if await decisions.answer_decision(decision.id, answer, via="call"):
        log.info("phone: decision %s answered via call: %s", decision.id, answer)
        await _set_session(row.id, "resolved", f"answer: {answer}")
    else:
        await _set_session(row.id, "closed", "answered elsewhere")


async def watch_call(call_id: str) -> None:
    """Poll a placed call until it ends; end it if it runs past MAX_CALL_SECONDS. Works without a webhook."""
    waited = 0.0
    ended_by_us = False
    while waited <= MAX_CALL_SECONDS + 120:
        await asyncio.sleep(CALL_POLL_SECONDS)
        waited += CALL_POLL_SECONDS or 1
        try:
            call = await ap.client().get_call(call_id)
        except ap.AgentPhoneError as exc:
            log.warning("phone: polling call %s failed: %s", call_id, exc)
            continue
        if call.get("endedAt") or call.get("status") in TERMINAL_CALL_STATUSES:
            await finish_call(call)
            return
        if waited >= MAX_CALL_SECONDS and not ended_by_us:
            log.warning("phone: call %s ran past %ss, ending it", call_id, MAX_CALL_SECONDS)
            ended_by_us = True
            try:
                await ap.client().end_call(call_id)
            except ap.AgentPhoneError as exc:
                log.warning("phone: could not end call %s: %s", call_id, exc)
    log.warning("phone: gave up watching call %s", call_id)


async def handle_event(payload: dict) -> None:
    """Background work for one verified, de-duplicated webhook delivery."""
    try:
        event = payload.get("event")
        channel = payload.get("channel")
        data = payload.get("data") or {}
        if event == "agent.message" and channel in ("sms", "mms", "rcs", "imessage", "whatsapp"):
            if data.get("direction", "inbound") == "inbound":
                await handle_inbound_sms(data)
        elif event == "agent.call_ended":
            await finish_call(data)
        else:
            log.debug("phone: webhook event %s/%s ignored", event, channel)
    except Exception:
        log.exception("phone: webhook processing failed")
