"""Настройки сервера из переменных окружения.

| Переменная | По умолчанию | Что это |
|---|---|---|
| BAI_DATA_DIR | ./data | база SQLite и файлы матчей |
| BAI_MODELS_DIR | ~/.cache/badminton-ai | веса моделей (rtmo-m.onnx, tracknetv3.onnx) |
| BAI_SMTP_HOST, BAI_SMTP_PORT, BAI_SMTP_USER, BAI_SMTP_PASSWORD, BAI_SMTP_FROM | нет, 587 | почта для кодов входа |
| BAI_PUBLIC_URL | пусто | адрес сайта: ссылка в письме, абсолютные ссылки на видео, Secure-cookie при https |
| BAI_WEB_DIR | ../web/out (рядом с server/) | собранный фронт; если папки нет, фронт не раздается |
| BAI_MAX_UPLOAD_GB | 8 | предел размера загружаемого видео |
| BAI_DEV | 1 | режим разработки: CORS для localhost:3000, код входа в ответе без SMTP |
| BAI_FFMPEG_THREADS | 0 (авто) | потоки ffmpeg при перекодировании |
| BAI_LLM_ADVICE | 0 | 1 = переписывать выводы отчета через Claude (нужен ключ Anthropic) |
| BAI_LLM_MODEL | claude-opus-5-5 | модель для выводов |
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

SERVER_DIR = Path(__file__).resolve().parents[1]


def _flag(value: str | None, default: bool) -> bool:
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() not in ("0", "false", "no", "off")


def _path(value: str | None, default: Path) -> Path:
    p = Path(value).expanduser() if value else default
    return p.resolve()


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    models_dir: Path
    web_dir: Path
    smtp_host: str | None
    smtp_port: int
    smtp_user: str | None
    smtp_password: str | None
    smtp_from: str | None
    public_url: str
    max_upload_bytes: int
    dev: bool
    ffmpeg_threads: int = 0
    llm_advice: bool = False
    llm_model: str = "claude-opus-5-5"
    session_days: int = 30
    code_ttl_s: int = 600
    code_max_attempts: int = 5
    code_requests_per_hour: int = 5
    code_requests_per_ip_hour: int = 30

    @property
    def db_path(self) -> Path:
        return self.data_dir / "bai.sqlite3"

    @property
    def matches_dir(self) -> Path:
        return self.data_dir / "matches"

    @property
    def tmp_dir(self) -> Path:
        return self.data_dir / "tmp"

    @property
    def smtp_enabled(self) -> bool:
        return bool(self.smtp_host)

    @property
    def secure_cookies(self) -> bool:
        return self.public_url.startswith("https://")

    def match_dir(self, match_id: str) -> Path:
        return self.matches_dir / match_id


def load_settings(env: Mapping[str, str] | None = None) -> Settings:
    e = os.environ if env is None else env
    gb = float(e.get("BAI_MAX_UPLOAD_GB") or 8)
    return Settings(
        data_dir=_path(e.get("BAI_DATA_DIR"), Path.cwd() / "data"),
        models_dir=_path(e.get("BAI_MODELS_DIR"), Path.home() / ".cache" / "badminton-ai"),
        web_dir=_path(e.get("BAI_WEB_DIR"), SERVER_DIR.parent / "web" / "out"),
        smtp_host=e.get("BAI_SMTP_HOST") or None,
        smtp_port=int(e.get("BAI_SMTP_PORT") or 587),
        smtp_user=e.get("BAI_SMTP_USER") or None,
        smtp_password=e.get("BAI_SMTP_PASSWORD") or None,
        smtp_from=e.get("BAI_SMTP_FROM") or e.get("BAI_SMTP_USER") or None,
        public_url=(e.get("BAI_PUBLIC_URL") or "").rstrip("/"),
        max_upload_bytes=int(gb * 1024**3),
        dev=_flag(e.get("BAI_DEV"), True),
        ffmpeg_threads=int(e.get("BAI_FFMPEG_THREADS") or 0),
        llm_advice=_flag(e.get("BAI_LLM_ADVICE"), False),
        llm_model=e.get("BAI_LLM_MODEL") or "claude-opus-5-5",
    )
