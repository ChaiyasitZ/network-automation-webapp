from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / ".data"
DATA_DIR.mkdir(parents=True, exist_ok=True)


class Settings(BaseSettings):
    app_name: str = "Cisco NetAuto & AI Guard"
    app_env: str = "development"
    session_secret_key: str = "dev-netauto-session-secret-change-in-prod"
    session_max_age_seconds: int = 8 * 3600
    fernet_secret_key: str = ""

    database_url: str = f"sqlite:///{(DATA_DIR / 'netauto.db').as_posix()}"

    gemini_api_key: str = ""
    gemini_model: str = "gemini-4-hydrogen"
    gemini_store_interactions: bool = False
    gemini_timeout_seconds: int = 25

    netmiko_conn_timeout: int = 12
    netmiko_read_timeout: int = 30

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
