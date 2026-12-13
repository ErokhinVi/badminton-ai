import base64
import hashlib
import json
import re
import secrets
import sqlite3
import time
from threading import BoundedSemaphore
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from .storage import Store, encode

router = APIRouter()
COOKIE = "badminton_session"
SESSION_SECONDS = 30 * 24 * 3600
password_slots = BoundedSemaphore(2)


class Credentials(BaseModel):
    email: str = Field(max_length=254)
    password: SecretStr = Field(min_length=8, max_length=256)
    name: str = Field(default="", max_length=80)

    @field_validator("email")
    @classmethod
    def normalized(cls, value: str):
        value = value.strip().casefold()
        if not re.fullmatch(r"[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+", value):
            raise ValueError("email")
        return value


class Profile(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, strict=True)
    name: str = Field(default="Игрок", min_length=1, max_length=80)
    photo: str = Field(default="", max_length=1_000_000)
    hand: int = Field(default=0, ge=0, le=1)
    solo: bool = False
    partners: str = Field(default="", max_length=1000)
    level: int = Field(default=0, ge=0, le=3)
    consent: bool = False

    @field_validator("photo")
    @classmethod
    def jpeg(cls, value: str):
        if value:
            prefix, _, data = value.partition(",")
            raw = base64.b64decode(data, validate=True)
            if (
                prefix != "data:image/jpeg;base64"
                or not raw.startswith(b"\xff\xd8\xff")
                or not raw.endswith(b"\xff\xd9")
            ):
                raise ValueError("jpeg")
        return value


def store(request: Request) -> Store:
    return request.app.state.store


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(password: str, salt: str) -> str:
    if not password_slots.acquire(timeout=1):
        raise HTTPException(429, "Сервер занят. Попробуйте через несколько секунд.", {"Retry-After": "5"})
    try:
        key = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**15, r=8, p=2, maxmem=64 << 20)
    finally:
        password_slots.release()
    return salt + "$" + key.hex()


def limit_attempts(request: Request, email: str):
    # Reserve quota before scrypt. Only trust the IP supplied by the ASGI server.
    address = request.client.host if request.client else "local"
    ip = digest(address)
    pair = digest(address + "\0" + email)
    now = int(time.time())
    with store(request).connect(write=True) as db:
        db.execute("CREATE TABLE IF NOT EXISTS password_attempts (ip TEXT, pair TEXT, stamp INTEGER)")
        db.execute("CREATE INDEX IF NOT EXISTS password_ip ON password_attempts(ip, stamp)")
        db.execute("CREATE INDEX IF NOT EXISTS password_expiry ON password_attempts(stamp)")
        db.execute("DELETE FROM password_attempts WHERE stamp<=?", (now - 300,))
        attempts, same_login = db.execute(
            "SELECT count(*), coalesce(sum(pair=?), 0) FROM password_attempts WHERE ip=?", (pair, ip)
        ).fetchone()
        if attempts >= 60 or same_login >= 12:
            raise HTTPException(
                429, "Слишком много попыток. Попробуйте через 5 минут.", {"Retry-After": "300"}
            )
        db.execute("INSERT INTO password_attempts VALUES (?,?,?)", (ip, pair, now))


def session_key(request: Request):
    return digest(request.cookies.get(COOKIE, ""))


def user(request: Request) -> str:
    with store(request).connect() as db:
        row = db.execute(
            "SELECT owner FROM sessions WHERE digest=? AND expires>?",
            (session_key(request), int(time.time())),
        ).fetchone()
    if not row:
        raise HTTPException(401, "Войдите в аккаунт.")
    return row["owner"]


@router.get("/session")
def current_session(request: Request):
    if COOKIE not in request.cookies:
        return False
    try:
        user(request)
        return True
    except HTTPException as error:
        if error.status_code != 401:
            raise
        return False


def sign_in(db, request, response, owner):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    db.execute("DELETE FROM sessions WHERE expires<=? OR digest=?", (now, session_key(request)))
    db.execute("INSERT INTO sessions VALUES (?,?,?)", (digest(token), owner, now + SESSION_SECONDS))
    response.set_cookie(
        COOKIE,
        token,
        max_age=SESSION_SECONDS,
        path="/api",
        secure=request.url.scheme == "https",
        httponly=True,
        samesite="strict",
    )


@router.post("/register")
def register(body: Credentials, request: Request, response: Response):
    # Keep sign-in available for accounts registered before stricter validation.
    if not re.fullmatch(r"[^\s@\x00-\x1f<>;,]{1,64}@[\w-]+(?:\.[\w-]+)+", body.email):
        raise HTTPException(422, "Введите адрес электронной почты.")
    limit_attempts(request, body.email)
    owner = uuid4().hex
    name = body.name.strip() or body.email.split("@")[0][:80]
    profile = Profile(name=name).model_dump()
    hashed = password_hash(body.password.get_secret_value(), secrets.token_hex(16))
    with store(request).connect(write=True) as db:
        try:
            db.execute("INSERT INTO users VALUES (?,?,?,?)", (owner, body.email, hashed, encode(profile)))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Аккаунт с этой почтой уже есть.")
        sign_in(db, request, response, owner)
    return {"email": body.email, **profile}


@router.post("/login")
def login(body: Credentials, request: Request, response: Response):
    limit_attempts(request, body.email)
    with store(request).connect() as db:
        row = db.execute("SELECT id, password FROM users WHERE email=?", (body.email,)).fetchone()
    salt = row["password"].split("$")[0] if row else "00" * 16
    hashed = password_hash(body.password.get_secret_value(), salt)
    if not row or not secrets.compare_digest(hashed, row["password"]):
        raise HTTPException(401, "Проверьте почту и пароль.")
    with store(request).connect(write=True) as db:
        profile = get_profile(db, row["id"])
        sign_in(db, request, response, row["id"])
    return profile


@router.post("/logout")
def logout(request: Request, response: Response):
    with store(request).connect(write=True) as db:
        db.execute("DELETE FROM sessions WHERE digest=?", (session_key(request),))
    response.delete_cookie(COOKIE, path="/api")
    return {"ok": True}


def get_profile(db, owner: str):
    row = db.execute("SELECT email, profile FROM users WHERE id=?", (owner,)).fetchone()
    if not row:
        raise HTTPException(401, "Войдите в аккаунт.")
    return {"email": row["email"], **json.loads(row["profile"])}


@router.get("/me")
def me(request: Request, owner: str = Depends(user)):
    with store(request).connect() as db:
        return get_profile(db, owner)


@router.patch("/me")
def update_profile(body: Profile, request: Request, owner: str = Depends(user)):
    with store(request).connect(write=True) as db:
        profile = get_profile(db, owner)
        email = profile.pop("email")
        profile.update(body.model_dump(exclude_unset=True))
        db.execute("UPDATE users SET profile=? WHERE id=?", (encode(profile), owner))
    return {"email": email, **profile}


@router.delete("/me")
def delete_account(request: Request, response: Response, owner: str = Depends(user)):
    from .resumable import discard_parts

    storage = store(request)
    with storage.connect(write=True) as db:
        ids = db.execute("SELECT id FROM matches WHERE owner=?", (owner,)).fetchall()
        pending = db.execute("SELECT id FROM uploads WHERE owner=? AND match_id IS NULL", (owner,)).fetchall()
        db.execute("DELETE FROM users WHERE id=?", (owner,))
    response.delete_cookie(COOKIE, path="/api")
    discard_parts(storage, (row["id"] for row in pending))
    for row in ids:
        storage.discard(row["id"])
    return {"ok": True}
