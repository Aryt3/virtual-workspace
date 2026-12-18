"""The model layer. The runner only sees `ModelClient`, so tests script a fake and never call the API."""

from dataclasses import dataclass, field
from typing import Any, Protocol

from app.core.llm import anthropic_client

# Streaming is used so a long turn cannot hit the HTTP timeout; this is well under both models' output limit.
MAX_TOKENS = 64_000


@dataclass
class ToolCall:
    id: str
    name: str
    input: dict


@dataclass
class ModelTurn:
    content: list[Any]  # goes back into the history exactly as received (thinking blocks included)
    stop_reason: str  # end_turn | tool_use | max_tokens | refusal | pause_turn | ...
    text: str = ""
    thinking: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    detail: str = ""  # explanation when stop_reason is "refusal"


class ModelClient(Protocol):
    async def turn(
        self, *, model: str, system: str, messages: list[dict], tools: list[dict]
    ) -> ModelTurn: ...


class AnthropicModel:
    """One Messages API call per turn. No temperature, thinking budget or forced tool choice: these models reject them."""

    async def turn(self, *, model: str, system: str, messages: list[dict], tools: list[dict]) -> ModelTurn:
        async with anthropic_client().messages.stream(
            model=model,
            max_tokens=MAX_TOKENS,
            system=system,
            messages=messages,
            tools=tools,
            thinking={"type": "adaptive", "display": "summarized"},  # summaries feed the run log
            # The history only grows, so each turn reads the previous turn's prefix from the cache.
            cache_control={"type": "ephemeral"},
        ) as stream:
            message = await stream.get_final_message()
        turn = ModelTurn(content=message.content, stop_reason=message.stop_reason or "end_turn")
        texts, thoughts = [], []
        for block in message.content:
            if block.type == "text":
                texts.append(block.text)
            elif block.type == "thinking" and block.thinking:
                thoughts.append(block.thinking)
            elif block.type == "tool_use":
                turn.tool_calls.append(ToolCall(block.id, block.name, dict(block.input or {})))
        turn.text, turn.thinking = "\n".join(texts).strip(), "\n".join(thoughts).strip()
        if turn.stop_reason == "refusal":
            details = getattr(message, "stop_details", None)
            turn.detail = getattr(details, "explanation", None) or getattr(details, "category", None) or ""
        return turn
