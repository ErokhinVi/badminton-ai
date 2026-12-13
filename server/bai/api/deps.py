"""Общие зависимости роутов: настройки, база, текущий пользователь."""
from __future__ import annotations

import hashlib

from fastapi import HTTPException, Request

from ..config import Settings
from ..db import Database

SESSION_COOKIE = "bai_session"


def settings_of(request: Request) -> Settings:
    return request.app.state.settings


def db_of(request: Request) -> Database:
    return request.app.state.db


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def current_user(request: Request) -> dict | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    return db_of(request).session_user(token_hash(token))


def require_user(request: Request) -> dict:
    user = current_user(request)
    if user is None:
        raise HTTPException(401, "Нужно войти")
    return user


def can_view(row: dict | None, user: dict | None) -> bool:
    """Матч виден владельцу, а пример — всем."""
    if row is None:
        return False
    return bool(row["example"]) or (user is not None and row["user_id"] == user["id"])
