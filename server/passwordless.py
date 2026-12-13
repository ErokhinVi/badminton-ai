"""Optional, independent email-code and Google sign-in methods."""

import hmac
import os
import re
import secrets
import smtplib
import ssl
from contextlib import contextmanager
from dataclasses import dataclass
from email.message import EmailMessage
from time import time
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from google.auth import exceptions as google_errors
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token
from pydantic import BaseModel, Field, SecretStr, field_validator

from .auth import Profile, digest, get_profile, sign_in, store
from .storage import encode

router = APIRouter(prefix="/auth")
LIFETIME = 600
ATTEMPTS = 5
UNAVAILABLE = "Этот способ входа отключен."
INVALID_CODE = "Код неверный или уже не действует."
OTHER_METHOD = "Для этой почты уже есть аккаунт. Войдите прежним способом."
ADDRESS = re.compile(r"[a-z0-9._%+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+")


class Email(BaseModel):
    email: str = Field(max_length=254)

    @field_validator("email")
    @classmethod
    def normalize(cls, value):
        value = value.strip().lower()
        if not ADDRESS.fullmatch(value):
            raise ValueError("email")
        return value


class Verification(Email):
    code: SecretStr = Field(min_length=6, max_length=6)


class GoogleLogin(BaseModel):
    credential: SecretStr = Field(min_length=1, max_length=8192)


@dataclass(frozen=True, repr=False)
class MailSettings:
    host: str
    port: int
    username: str
    password: str
    sender: str
    key: bytes


def _mail():
    host = os.getenv("BADMINTON_SMTP_HOST", "").strip()
    port = os.getenv("BADMINTON_SMTP_PORT", "465").strip()
    username = os.getenv("BADMINTON_SMTP_USER", "").strip()
    password = os.getenv("BADMINTON_SMTP_PASSWORD", "")
    sender = os.getenv("BADMINTON_SMTP_FROM", "").strip().lower()
    secret = os.getenv("BADMINTON_CODE_SECRET", "").strip()
    if (
        not host
        or not username
        or not password.strip()
        or port not in ("465", "587")
        or not ADDRESS.fullmatch(sender)
        or len(secret) < 32
    ):
        return None
    return MailSettings(host, int(port), username, password, sender, secret.encode())


def _client_id():
    return os.getenv("BADMINTON_GOOGLE_CLIENT_ID", "").strip() or None


@router.get("/options")
def options():
    return {"emailCode": _mail() is not None, "googleClientId": _client_id()}


@contextmanager
def _database(request):
    # BEGIN IMMEDIATE serializes quota reservations, code consumption and sign-in.
    with store(request).connect(write=True) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS login_identity (
            provider TEXT NOT NULL, subject TEXT NOT NULL,
            owner TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY(provider, subject))""")
        db.execute("""CREATE TABLE IF NOT EXISTS login_code (
            mailbox TEXT PRIMARY KEY, mac BLOB NOT NULL,
            expires INTEGER NOT NULL, remaining INTEGER NOT NULL)""")
        db.execute("CREATE TABLE IF NOT EXISTS login_limit (bucket TEXT, stamp INTEGER)")
        db.execute("CREATE INDEX IF NOT EXISTS login_rate ON login_limit(bucket, stamp)")
        now = int(time())
        db.execute("DELETE FROM login_limit WHERE stamp<=?", (now - 3600,))
        db.execute("DELETE FROM login_code WHERE expires<=?", (now,))
        yield db, now


def _limit(db, now, action, identifier, maximum, seconds):
    bucket = digest(action + ":" + identifier)
    count = db.execute(
        "SELECT COUNT(*) FROM login_limit WHERE bucket=? AND stamp>?", (bucket, now - seconds)
    ).fetchone()[0]
    if count >= maximum:
        raise HTTPException(429, "Слишком много попыток. Попробуйте позже.")
    db.execute("INSERT INTO login_limit VALUES (?,?)", (bucket, now))


def _ip(request):
    return request.client.host if request.client else "local"


def _deliver(settings, email, code):
    message = EmailMessage()
    message["From"] = settings.sender
    message["To"] = email
    message["Subject"] = "Код для входа в Badminton AI"
    message.set_content(
        f"{code}\n\nКод действует 10 минут. Никому его не сообщайте.\n"
        "Если вы не запрашивали код, просто удалите письмо."
    )
    context = ssl.create_default_context()
    if settings.port == 465:
        connection = smtplib.SMTP_SSL(settings.host, 465, timeout=10, context=context)
    else:
        connection = smtplib.SMTP(settings.host, 587, timeout=10)
    with connection as smtp:
        if settings.port == 587:
            smtp.starttls(context=context)
        smtp.login(settings.username, settings.password)
        smtp.send_message(message, from_addr=settings.sender, to_addrs=[email])


def _mac(settings, mailbox, expires, code):
    return hmac.digest(settings.key, f"{mailbox}:{expires}:{code}".encode(), "sha256")


@router.post("/code")
def send_code(body: Email, request: Request):
    settings = _mail()
    if settings is None:
        raise HTTPException(404, UNAVAILABLE)
    mailbox = digest(body.email)
    with _database(request) as (db, now):
        _limit(db, now, "send-ip", _ip(request), 20, 3600)
        _limit(db, now, "resend", mailbox, 1, 60)
        _limit(db, now, "send", mailbox, 5, 3600)
        code = f"{secrets.randbelow(1_000_000):06d}"
        expires = now + LIFETIME
        mac = _mac(settings, mailbox, expires, code)
        # A resend immediately revokes the previous code. A pending code cannot sign in.
        db.execute("INSERT OR REPLACE INTO login_code VALUES (?,?,?,0)", (mailbox, mac, expires))
    try:
        _deliver(settings, body.email, code)
    except Exception:  # noqa: BLE001
        # SMTP errors may include part of the message. Expose neither body nor traceback.
        raise HTTPException(503, "Не удалось отправить код. Попробуйте через минуту.") from None
    with _database(request) as (db, _):
        active = db.execute(
            "UPDATE login_code SET remaining=? WHERE mailbox=? AND mac=?", (ATTEMPTS, mailbox, mac)
        )
        if not active.rowcount:
            raise HTTPException(409, "Запросите новый код.")
    return {"ok": True}


def _login(db, request, response, provider, subject, email):
    row = db.execute(
        "SELECT owner FROM login_identity WHERE provider=? AND subject=?", (provider, subject)
    ).fetchone()
    if row:
        owner = row["owner"]
    else:
        if db.execute("SELECT 1 FROM users WHERE email=?", (email,)).fetchone():
            return None
        owner = uuid4().hex
        profile = Profile(name=email.split("@")[0]).model_dump()
        # auth.login can run its usual scrypt calculation, but no hex hash equals '!'.
        locked = secrets.token_hex(16) + "$!"
        db.execute("INSERT INTO users VALUES (?,?,?,?)", (owner, email, locked, encode(profile)))
        db.execute("INSERT INTO login_identity VALUES (?,?,?)", (provider, subject, owner))
    sign_in(db, request, response, owner)
    return get_profile(db, owner)


@router.post("/verify")
def verify(body: Verification, request: Request, response: Response):
    settings = _mail()
    if settings is None:
        raise HTTPException(404, UNAVAILABLE)
    mailbox = digest(body.email)
    with _database(request) as (db, now):
        _limit(db, now, "verify", _ip(request), 30, LIFETIME)
        row = db.execute("SELECT * FROM login_code WHERE mailbox=? AND remaining>0", (mailbox,)).fetchone()
        code = body.code.get_secret_value()
        valid = row and hmac.compare_digest(row["mac"], _mac(settings, mailbox, row["expires"], code))
        if valid:
            db.execute("DELETE FROM login_code WHERE mailbox=?", (mailbox,))
            profile = _login(db, request, response, "email", mailbox, body.email)
        elif row:
            db.execute("UPDATE login_code SET remaining=remaining-1 WHERE mailbox=?", (mailbox,))
    # Error responses must not roll back a spent attempt or an already consumed code.
    if not valid:
        raise HTTPException(401, INVALID_CODE)
    if not profile:
        raise HTTPException(409, OTHER_METHOD)
    return profile


@router.post("/google")
def google(body: GoogleLogin, request: Request, response: Response):
    client_id = _client_id()
    if not client_id:
        raise HTTPException(404, UNAVAILABLE)
    with _database(request) as (db, now):
        _limit(db, now, "google", _ip(request), 30, LIFETIME)
    try:
        claims = id_token.verify_oauth2_token(
            body.credential.get_secret_value(), GoogleRequest(), audience=client_id
        )
        subject = claims["sub"]
        if (
            claims["aud"] != client_id
            or claims["email_verified"] is not True
            or not isinstance(subject, str)
            or not 1 <= len(subject) <= 255
        ):
            raise ValueError()
        email = Email(email=claims["email"]).email
    except google_errors.TransportError:
        raise HTTPException(503, "Google временно недоступен. Попробуйте позже.") from None
    except (google_errors.GoogleAuthError, KeyError, TypeError, ValueError):
        raise HTTPException(401, "Не удалось подтвердить вход через Google.") from None
    with _database(request) as (db, _):
        profile = _login(db, request, response, "google", subject, email)
    if not profile:
        raise HTTPException(409, OTHER_METHOD)
    return profile
