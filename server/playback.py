"""Short-lived, single-video access for native players that don't send browser cookies."""

import secrets
import time
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from .auth import COOKIE, digest, session_key, store, user
from .storage import Store

router = APIRouter(prefix="/matches")
TTL = 30 * 60
PER_SESSION = 32


def initialize(storage: Store):
    with storage.connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS playback (
                digest TEXT PRIMARY KEY,
                session TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
                match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
                expires INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS playback_session ON playback(session);
            CREATE INDEX IF NOT EXISTS playback_match ON playback(match_id);
            CREATE INDEX IF NOT EXISTS playback_expiry ON playback(expires);
        """)
        db.execute("DELETE FROM playback WHERE expires<=?", (int(time.time()),))


def safe_access_log(record):
    # Local and production launchers disable access logging. Also protect a
    # manual uvicorn invocation with its default request log enabled.
    return "/playback.mp4" not in record.getMessage()


@router.post("/{mid}/playback")
def issue(request: Request, mid: str, owner: Annotated[str, Depends(user)]):
    storage = store(request)
    session = session_key(request)
    now = int(time.time())
    with storage.connect(write=True) as db:
        row = db.execute(
            "SELECT m.status,s.expires FROM matches m JOIN sessions s ON s.owner=m.owner "
            "WHERE m.id=? AND m.owner=? AND s.digest=? AND s.expires>?",
            (mid, owner, session, now),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Матч не найден.")
        if row["status"] == "preparing" or not (storage.media / mid / "video.mp4").is_file():
            raise HTTPException(409, "Видео пока недоступно.")
        token = secrets.token_urlsafe(32)
        expires = min(now + TTL, row["expires"])
        db.execute("DELETE FROM playback WHERE expires<=?", (now,))
        db.execute("INSERT INTO playback VALUES (?,?,?,?)", (digest(token), session, mid, expires))
        db.execute(
            "DELETE FROM playback WHERE rowid IN (SELECT rowid FROM playback "
            "WHERE session=? ORDER BY rowid DESC LIMIT -1 OFFSET ?)",
            (session, PER_SESSION),
        )
    return {"url": f"/api/matches/{mid}/playback.mp4?t={token}", "expires": expires}


def video_file(request: Request, mid: str):
    storage = store(request)
    tokens = request.query_params.getlist("t")
    invalid = HTTPException(404, "Ссылка на запись недействительна. Откройте матч заново.")
    if len(tokens) != 1 or len(tokens[0]) != 43:
        raise invalid
    now = int(time.time())
    # A new lookup for every Range also catches session expiry without a
    # logout request. Logout, account and match deletion cascade to playback.
    with storage.connect() as db:
        row = db.execute(
            "SELECT p.session FROM playback p JOIN sessions s ON p.session=s.digest "
            "JOIN matches m ON m.id=p.match_id AND m.owner=s.owner "
            "WHERE p.digest=? AND p.match_id=? AND p.expires>? AND s.expires>?",
            (digest(tokens[0]), mid, now, now),
        ).fetchone()
    if not row or (COOKIE in request.cookies and session_key(request) != row["session"]):
        raise invalid
    path = storage.media / mid / "video.mp4"
    if not path.is_file():
        raise invalid
    try:
        yield path
    finally:
        storage.discard_if_deleted(mid)


@router.api_route("/{mid}/playback.mp4", methods=["GET", "HEAD"])
def playback(path: Annotated[Path, Depends(video_file)]):
    return FileResponse(path, media_type="video/mp4", headers={"Cross-Origin-Resource-Policy": "same-origin"})
