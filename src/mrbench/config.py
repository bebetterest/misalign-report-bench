"""Explicit judge settings and environment-only credential selection."""

from dataclasses import dataclass
from pathlib import Path
import re
import os
import tomllib
from urllib.parse import urlsplit


def valid_http_url(value):
    if not isinstance(value, str) or any(character.isspace() for character in value):
        return False
    try:
        url = urlsplit(value)
        return (
            url.scheme in ("http", "https") and bool(url.hostname)
            and (url.port is None or 1 <= url.port <= 65535)
            and url.username is None and url.password is None
            and not (url.query or url.fragment)
        )
    except ValueError:
        return False


@dataclass(frozen=True)
class JudgeConfig:
    model: str
    base_url: str = "https://api.openai.com/v1"
    api_key_env: str = "OPENAI_API_KEY"
    timeout: int = 60
    max_output_tokens: int = 4096
    response_format: str = "json_schema"
    token_limit_parameter: str = "max_completion_tokens"
    send_store: bool = True

    def __post_init__(self):
        if not isinstance(self.model, str) or not self.model.strip():
            raise ValueError("Judge model must be a nonempty string")
        if not valid_http_url(self.base_url):
            raise ValueError("Judge base_url must be a clean http(s) URL with a valid port")
        if not isinstance(self.api_key_env, str) or not re.fullmatch(
            r"[A-Za-z_][A-Za-z0-9_]*", self.api_key_env
        ):
            raise ValueError("Invalid judge API key environment variable")
        if (
            type(self.timeout) is not int
            or not 1 <= self.timeout <= 600
            or type(self.max_output_tokens) is not int
            or not 256 <= self.max_output_tokens <= 32768
            or self.response_format not in ("json_schema", "json_object")
            or self.token_limit_parameter not in ("max_completion_tokens", "max_tokens")
            or type(self.send_store) is not bool
        ):
            raise ValueError("Invalid judge timeout, output limit, response format or compatibility settings")


def judge_api_key(config: JudgeConfig) -> str | None:
    return os.environ.get(config.api_key_env)


def load_config(path: Path | None) -> dict:
    if path is None:
        return {}
    value = tomllib.loads(path.read_text(encoding="utf-8"))
    if set(value) - {"judge"}:
        raise ValueError("Config supports only the [judge] section")
    settings = value.get("judge", {})
    if not isinstance(settings, dict):
        raise ValueError("Judge configuration must be a [judge] table")
    unknown = set(settings) - set(JudgeConfig.__dataclass_fields__)
    if unknown:
        raise ValueError("Unknown judge settings: " + ", ".join(sorted(unknown)))
    return value
