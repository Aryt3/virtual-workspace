from functools import cache

from anthropic import AsyncAnthropic

from .config import settings


@cache
def anthropic_client() -> AsyncAnthropic:
    return AsyncAnthropic(api_key=settings.anthropic_api_key or None)
