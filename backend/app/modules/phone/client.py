"""Thin async client for the AgentPhone REST API (https://docs.agentphone.ai).

Only what the phone module needs: send a message, place/inspect/end a call, list numbers.
Errors follow the documented shapes: either `{"error": {"message", "code", ...}}` or a plain `{"detail": "..."}`.
"""

from __future__ import annotations

import httpx

from app.core.config import settings

BASE_URL = "https://api.agentphone.ai"


class AgentPhoneError(Exception):
    def __init__(self, status: int, message: str, code: str | None = None, retry_after: float | None = None):
        super().__init__(f"AgentPhone {status}: {message}" + (f" ({code})" if code else ""))
        self.status, self.message, self.code, self.retry_after = status, message, code, retry_after


class InsufficientBalance(AgentPhoneError):
    """402: balance too low, or outbound calling not unlocked by funding yet."""


class Conflict(AgentPhoneError):
    """409: number still activating (has Retry-After), number busy on another call, or DELIVERY_UNCONFIRMED."""


class RateLimited(AgentPhoneError):
    """429: endpoint throttle (Retry-After), call concurrency cap, or a messaging cap code."""


class NotConfigured(AgentPhoneError):
    def __init__(self):
        super().__init__(0, "AGENTPHONE_API_KEY is not set")


_ERRORS = {402: InsufficientBalance, 409: Conflict, 429: RateLimited}


def _raise_for(resp: httpx.Response) -> None:
    if resp.is_success:
        return
    message, code = resp.text[:500], None
    try:
        body = resp.json()
        if isinstance(body, dict):
            if isinstance(body.get("error"), dict):
                message = body["error"].get("message") or message
                code = body["error"].get("code")
            elif "detail" in body:
                message = str(body["detail"])
    except ValueError:
        pass
    retry_after = None
    if resp.headers.get("Retry-After"):
        try:
            retry_after = float(resp.headers["Retry-After"])
        except ValueError:
            pass
    raise _ERRORS.get(resp.status_code, AgentPhoneError)(resp.status_code, message, code, retry_after)


class AgentPhoneClient:
    def __init__(
        self, api_key: str | None = None, base_url: str = BASE_URL, transport=None, timeout: float = 15
    ):
        self.api_key = settings.agentphone_api_key if api_key is None else api_key
        self.base_url, self.transport, self.timeout = base_url, transport, timeout

    async def _request(self, method: str, path: str, **kwargs) -> dict | list | None:
        if not self.api_key:
            raise NotConfigured()
        async with httpx.AsyncClient(
            base_url=self.base_url,
            headers={"Authorization": f"Bearer {self.api_key}"},
            timeout=self.timeout,
            transport=self.transport,
        ) as http:
            try:
                resp = await http.request(method, path, **kwargs)
            except httpx.TimeoutException as exc:  # a POST may still have gone through
                raise AgentPhoneError(0, f"timeout: {exc}", code="TIMEOUT") from exc
            except httpx.HTTPError as exc:
                raise AgentPhoneError(0, f"network error: {exc}", code="NETWORK") from exc
        _raise_for(resp)
        return resp.json() if resp.content else None

    async def send_message(
        self, to_number: str, body: str, agent_id: str | None = None, number_id: str | None = None
    ) -> dict:
        """POST /v1/messages. Returns `{id, status, channel, conversation_id, ...}` (snake_case)."""
        payload = {"to_number": to_number, "body": body, "agent_id": agent_id or settings.agentphone_agent_id}
        if number_id or settings.agentphone_number_id:
            payload["number_id"] = number_id or settings.agentphone_number_id
        return await self._request("POST", "/v1/messages", json=payload)

    async def create_call(
        self,
        to_number: str,
        *,
        system_prompt: str | None = None,
        initial_greeting: str | None = None,
        agent_id: str | None = None,
        from_number_id: str | None = None,
        ring_timeout_seconds: int | None = None,
    ) -> dict:
        """POST /v1/calls. With `system_prompt`, the built-in LLM runs the conversation (hosted)."""
        payload: dict = {"agentId": agent_id or settings.agentphone_agent_id, "toNumber": to_number}
        if system_prompt is not None:
            payload["systemPrompt"] = system_prompt
        if initial_greeting is not None:
            payload["initialGreeting"] = initial_greeting
        if from_number_id or settings.agentphone_number_id:
            payload["fromNumberId"] = from_number_id or settings.agentphone_number_id
        if ring_timeout_seconds:
            payload["ringTimeoutSeconds"] = ring_timeout_seconds
        return await self._request("POST", "/v1/calls", json=payload)

    async def get_call(self, call_id: str) -> dict:
        """GET /v1/calls/{id}: status, durationSeconds, failureReason, transcripts[{transcript, response}]."""
        return await self._request("GET", f"/v1/calls/{call_id}")

    async def end_call(self, call_id: str) -> dict | None:
        return await self._request("POST", f"/v1/calls/{call_id}/end")

    async def list_numbers(self) -> list[dict]:
        data = await self._request("GET", "/v1/numbers")
        return data.get("data", []) if isinstance(data, dict) else (data or [])


def client() -> AgentPhoneClient:
    """Factory used by the service; tests monkeypatch this to inject a mock transport."""
    return AgentPhoneClient()
