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
    # Optional Twilio number that forwards calls to countries AgentPhone will not dial (see phone/relay.py).
    twilio_account_sid: str = ""
    twilio_api_key_sid: str = ""
    twilio_api_key_secret: str = ""
    twilio_number: str = ""
    twilio_number_sid: str = ""
    phone_relay_prefixes: list[str] = ["+43"]
    public_base_url: str = "http://localhost:8000"
    model_default: str = "claude-opus-5-5"
    model_heavy: str = "claude-mythos-5-2"
    # Dev mode: requests may identify the user with a bare X-User-Id header, nothing returns 401,
    # and the demo seed and one-click demo login are available. Never enable on a public server.
    dev_mode: bool = False
    # When set, creating an account needs this code. Set it on any public server.
    signup_code: str = ""
    # Create a first project with familiar tasks when the workspace has none (see board/starter.py).
    starter_project: bool = False
    cors_origins: list[str] = ["http://localhost:5173"]


settings = Settings()
