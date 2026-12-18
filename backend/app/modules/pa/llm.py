"""Thin wrappers around the Claude API. Every call returns None on failure so callers can fall back to
deterministic behaviour; scheduling must never depend on a model being reachable."""

import json
import logging
import os

from app.core.config import settings
from app.core.llm import anthropic_client

log = logging.getLogger(__name__)

ENABLED = os.environ.get("PA_LLM", "on").lower() not in ("off", "0", "false")


def available() -> bool:
    return ENABLED and bool(settings.anthropic_api_key)


def _text(response) -> str:
    return "".join(block.text for block in response.content if block.type == "text").strip()


async def ask_text(model: str, system: str, prompt: str, effort: str = "low", timeout: float = 90) -> str | None:
    if not available():
        return None
    try:
        response = await anthropic_client().with_options(timeout=timeout, max_retries=1).messages.create(
            model=model,
            max_tokens=4000,
            system=system,
            output_config={"effort": effort},
            messages=[{"role": "user", "content": prompt}],
        )
        return _text(response) or None
    except Exception:
        log.exception("PA model call failed; using fallback")
        return None


async def ask_json(model: str, system: str, prompt: str, schema: dict, effort: str = "low",
                   timeout: float = 90) -> dict | None:
    """One structured answer matching `schema` (JSON Schema with additionalProperties: false)."""
    if not available():
        return None
    try:
        response = await anthropic_client().with_options(timeout=timeout, max_retries=1).messages.create(
            model=model,
            max_tokens=4000,
            system=system,
            output_config={"effort": effort, "format": {"type": "json_schema", "schema": schema}},
            messages=[{"role": "user", "content": prompt}],
        )
        return json.loads(_text(response))
    except Exception:
        log.exception("PA model call failed; using fallback")
        return None
