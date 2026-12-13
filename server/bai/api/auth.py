"""Вход по почте и одноразовому коду из 6 цифр."""
from __future__ import annotations

import hashlib
import hmac
import logging
import re
import secrets
import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, field_validator

from .. import mailer
from .deps import SESSION_COOKIE, current_user, db_of, require_user, settings_of, token_hash

log = logging.getLogger("bai.auth")
router = APIRouter(prefix="/api")

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _norm_email(v: str) -> str:
    v = v.strip().lower()
    if len(v) > 254 or not EMAIL_RE.match(v):
        raise ValueError("Проверьте адрес почты")
    return v


class CodeRequest(BaseModel):
    email: str

    _email = field_validator("email")(_norm_email)


class VerifyRequest(BaseModel):
    email: str
    code: str

    _email = field_validator("email")(_norm_email)

    @field_validator("code")
    @classmethod
    def _code(cls, v: str) -> str:
        return re.sub(r"\s", "", v)


class User(BaseModel):
    id: str
    email: str
    name: str | None = None


class MePatch(BaseModel):
    name: str | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()[:60]
        return v or None


def _code_hash(secret: str, email: str, code: str) -> str:
    return hmac.new(secret.encode(), f"{email}:{code}".encode(), hashlib.sha256).hexdigest()


def _user_out(row: dict) -> User:
    return User(id=row["id"], email=row["email"], name=row.get("name"))


@router.post("/auth/request-code")
def request_code(body: CodeRequest, request: Request) -> dict:
    s, db = settings_of(request), db_of(request)
    if not s.smtp_enabled and not s.dev:
        raise HTTPException(503, "Вход по почте пока не настроен")
    ip = request.client.host if request.client else None
    hour_ago = time.time() - 3600
    if db.count_code_requests(since=hour_ago, email=body.email) >= s.code_requests_per_hour:
        raise HTTPException(429, "Слишком много кодов за час. Попробуйте позже")
    if ip and db.count_code_requests(since=hour_ago, ip=ip) >= s.code_requests_per_ip_hour:
        raise HTTPException(429, "Слишком много запросов. Попробуйте позже")
    db.log_code_request(body.email, ip)
    code = f"{secrets.randbelow(10**6):06d}"
    db.put_code(body.email, _code_hash(db.secret(), body.email, code), time.time() + s.code_ttl_s)
    if s.smtp_enabled:
        try:
            mailer.send_code(s, body.email, code)
        except Exception:
            log.exception("не отправилось письмо с кодом на %s", body.email)
            db.delete_code(body.email)
            raise HTTPException(502, "Не получилось отправить письмо. Попробуйте еще раз")
        return {"ok": True}
    log.warning("SMTP не настроен. Код входа для %s: %s", body.email, code)
    return {"ok": True, "dev_code": code}


@router.post("/auth/verify")
def verify(body: VerifyRequest, request: Request, response: Response) -> User:
    s, db = settings_of(request), db_of(request)
    row = db.get_code(body.email)
    if row is None or row["expires_at"] < time.time():
        raise HTTPException(400, "Код устарел. Запросите новый")
    if row["attempts"] >= s.code_max_attempts:
        raise HTTPException(429, "Слишком много попыток. Запросите новый код")
    if not hmac.compare_digest(row["code_hash"], _code_hash(db.secret(), body.email, body.code)):
        db.add_code_attempt(body.email)
        raise HTTPException(400, "Неверный код")
    db.delete_code(body.email)
    user = db.upsert_user(body.email)
    token = secrets.token_urlsafe(32)
    max_age = s.session_days * 86400
    db.create_session(token_hash(token), user["id"], time.time() + max_age)
    response.set_cookie(
        SESSION_COOKIE, token, max_age=max_age, httponly=True, samesite="lax", secure=s.secure_cookies, path="/",
    )
    return _user_out(user)


@router.post("/auth/logout")
def logout(request: Request, response: Response) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        db_of(request).delete_session(token_hash(token))
    response.delete_cookie(SESSION_COOKIE, path="/", httponly=True, samesite="lax", secure=settings_of(request).secure_cookies)
    return {"ok": True}


@router.get("/me")
def me(user: dict = Depends(require_user)) -> User:
    return _user_out(user)


@router.patch("/me")
def patch_me(body: MePatch, request: Request, user: dict = Depends(require_user)) -> User:
    db = db_of(request)
    db.set_user_name(user["id"], body.name)
    return _user_out(db.get_user(user["id"]))  # type: ignore[arg-type]


__all__ = ["router", "current_user"]
