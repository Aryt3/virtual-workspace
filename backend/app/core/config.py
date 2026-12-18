from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=REPO_ROOT / ".env", extra="ignore")

    database_url: str = "sqlite+aiosqlite:///./dev.db"
    anthropic_api_key: str = ""
    agentphone_api_key: str = ""
    agentphone_webhook_secret: str = ""
    agentphone_agent_id: str = ""
    agentphone_number_id: str = ""
    public_base_url: str = "http://localhost:8000"
    model_default: str = "claude-opus-5-5"
    model_heavy: str = "claude-mythos-5-2"
    # Dev mode: requests may identify the user with a bare X-User-Id header, nothing returns 401,
    # and the demo seed and one-click demo login are available. Never enable on a public server.
    dev_mode: bool = False
    cors_origins: list[str] = ["http://localhost:5173"]


settings = Settings()
