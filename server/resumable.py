"""Sequential 8 MiB uploads. The durable offset never leads the bytes on disk."""

import asyncio
import datetime
import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field, StrictBool, StrictInt
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from . import media
from .auth import store, user
from .storage import Store, encode, owned_match

router = APIRouter(prefix="/uploads")
logger = logging.getLogger(__name__)
Owner = Annotated[str, Depends(user)]
CHUNK_SIZE = 8 << 20
TTL = 24 * 3600
PER_USER = 3
MAX_PENDING = 16
SHA256 = r"^[0-9a-fA-F]{64}$"
CONFLICT = "Проверьте прогресс загрузки и продолжите с последнего принятого блока."
finish_slots = threading.BoundedSemaphore(2)
# Bound memory and serialize finish retries without a long SQLite writer lock.
_locks = [threading.Lock() for _ in range(64)]


class Upload(BaseModel):
    name: str = Field(min_length=1, max_length=512)
    size: StrictInt = Field(gt=0)
    fingerprint: str = Field(pattern=SHA256)
    reuse: StrictBool = False


def _part(storage: Store, uid: str) -> Path:
    return storage.path / "uploads" / (uid + ".part")


def discard_parts(storage: Store, ids):
    for uid in ids:
        try:
            _part(storage, uid).unlink(missing_ok=True)
        except PermissionError:
            # Windows may still have the file open during final verification.
            # The finalizer also checks for cancellation when it releases the file.
            logger.info("Deferring cleanup of an open upload")


def _expire(storage, sweep=False):
    cutoff = int(time.time()) - TTL
    with storage.connect(write=True) as db:
        stale = [row["id"] for row in db.execute("SELECT id FROM uploads WHERE updated<=?", (cutoff,))]
        db.execute("DELETE FROM uploads WHERE updated<=?", (cutoff,))
    discard_parts(storage, stale)
    if sweep:
        storage.retry_deletions()


async def sweeper(storage):
    while True:
        await asyncio.sleep(900)
        try:
            await run_in_threadpool(_expire, storage, True)
        except (OSError, sqlite3.Error) as exc:
            logger.warning("Upload cleanup failed (%s)", type(exc).__name__)


def initialize(storage: Store):
    directory = storage.path / "uploads"
    directory.mkdir(exist_ok=True)
    with storage.connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS uploads (
                id TEXT PRIMARY KEY,
                owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                size INTEGER NOT NULL,
                fingerprint TEXT NOT NULL,
                offset INTEGER NOT NULL DEFAULT 0,
                hashes TEXT NOT NULL DEFAULT '[]',
                updated INTEGER NOT NULL,
                match_id TEXT REFERENCES matches(id) ON DELETE CASCADE
            );
            CREATE UNIQUE INDEX IF NOT EXISTS uploads_active ON uploads(owner,size,fingerprint)
                WHERE match_id IS NULL;
            CREATE INDEX IF NOT EXISTS uploads_age ON uploads(updated);
            CREATE TRIGGER IF NOT EXISTS remember_part_delete AFTER DELETE ON uploads
            WHEN OLD.match_id IS NULL
            BEGIN
                INSERT OR IGNORE INTO pending_deletion VALUES ('part',OLD.id);
            END;
        """)
    _expire(storage, sweep=True)
    with storage.connect(write=True) as db:
        active = db.execute("SELECT * FROM uploads WHERE match_id IS NULL").fetchall()
        for row in active:
            # A crash can land between the atomic rename and SQLite commit.
            # Restore the partial file before accepting a resumed transfer.
            part = _part(storage, row["id"])
            original = storage.media / row["id"] / "original"
            if not part.exists() and original.is_file():
                original.replace(part)
            _reconcile(db, storage, row)


def _row(db, owner, uid):
    row = db.execute(
        "SELECT * FROM uploads WHERE owner=? AND id=? AND updated>?",
        (owner, uid, int(time.time()) - TTL),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Загрузка не найдена или истек срок хранения. Выберите файл заново.")
    return row


def _status(row):
    return {
        "id": row["id"],
        "size": row["size"],
        "offset": row["offset"],
        "chunkSize": CHUNK_SIZE,
        "hashes": json.loads(row["hashes"]),
        "matchId": row["match_id"],
    }


def _reconcile(db, storage, row, good=None):
    if row["match_id"]:
        return row
    path = _part(storage, row["id"])
    size = path.stat().st_size if path.is_file() else 0
    offset = min(row["offset"], size, good if good is not None else size)
    if offset != row["size"]:
        offset -= offset % CHUNK_SIZE
    if size > offset:
        with path.open("r+b") as output:
            output.truncate(offset)
    if offset != row["offset"]:
        hashes = json.loads(row["hashes"])[: offset // CHUNK_SIZE]
        db.execute("UPDATE uploads SET offset=?, hashes=? WHERE id=?", (offset, encode(hashes), row["id"]))
        return _row(db, row["owner"], row["id"])
    return row


@router.get("")
def pending(request: Request, owner: Owner):
    with store(request).connect() as db:
        rows = db.execute(
            "SELECT id,size,offset,updated FROM uploads "
            "WHERE owner=? AND match_id IS NULL AND updated>? ORDER BY updated DESC,rowid DESC",
            (owner, int(time.time()) - TTL),
        )
        return [dict(row) for row in rows]


@router.post("")
def start(body: Upload, request: Request, owner: Owner):
    if body.size > media.MAX_BYTES:
        raise HTTPException(413, media.TOO_LARGE)
    if not body.name.lower().endswith((".mp4", ".mov")):
        raise HTTPException(422, media.INVALID_VIDEO)
    storage = store(request)
    _expire(storage)
    with storage.connect(write=True) as db:
        params = (owner, body.size, body.fingerprint.lower())
        row = db.execute(
            "SELECT * FROM uploads WHERE owner=? AND size=? AND fingerprint=? AND match_id IS NULL",
            params,
        ).fetchone()
        if row:
            return _status(_reconcile(db, storage, row))
        if body.reuse:
            # The sample is only a hint. A participating client must compare
            # every block hash locally before opening an existing match.
            completed = db.execute(
                "SELECT u.*,m.status FROM uploads u JOIN matches m ON m.id=u.match_id AND m.owner=u.owner "
                "WHERE u.owner=? AND u.size=? AND u.fingerprint=? AND m.status!='error' "
                "ORDER BY u.updated DESC,u.rowid DESC LIMIT 1",
                params,
            ).fetchone()
            if completed:
                folder = storage.media / completed["match_id"]
                if (folder / "video.mp4").is_file() or (
                    completed["status"] == "preparing" and (folder / "original").is_file()
                ):
                    return _status(completed)
        total, own, reserved = db.execute(
            "SELECT count(*), coalesce(sum(owner=?),0), coalesce(sum(size-offset),0) "
            "FROM uploads WHERE match_id IS NULL",
            (owner,),
        ).fetchone()
        if own >= PER_USER:
            raise HTTPException(429, "Завершите или отмените одну из трех начатых загрузок.")
        if total >= MAX_PENDING:
            raise HTTPException(429, "Сервер занят загрузкой видео. Попробуйте позже.")
        media.check_space(storage.path, reserved + body.size)
        if not db.execute("SELECT 1 FROM users WHERE id=?", (owner,)).fetchone():
            raise HTTPException(401, "Войдите в аккаунт.")
        uid = uuid4().hex
        db.execute(
            "INSERT INTO uploads (id,owner,size,fingerprint,updated) VALUES (?,?,?,?,?)",
            (uid, *params, int(time.time())),
        )
        return _status(_row(db, owner, uid))


def _state(storage, owner, uid):
    with storage.connect(write=True) as db:
        return _status(_reconcile(db, storage, _row(db, owner, uid)))


@router.get("/{uid}")
def status(request: Request, uid: str, owner: Owner):
    return _state(store(request), owner, uid)


def _commit(storage, owner, uid, offset, data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise HTTPException(422, "Контрольная сумма блока не совпала. Отправьте блок еще раз.")
    with storage.connect(write=True) as db:
        state = _status(_row(db, owner, uid))
        if offset < state["offset"] and state["hashes"][offset // CHUNK_SIZE] == digest:
            return state
        if state["matchId"] or offset != state["offset"]:
            raise HTTPException(409, CONFLICT)
        path = _part(storage, uid)
        media.check_space(path.parent, len(data))
        with path.open("r+b" if offset else "wb") as target:
            target.seek(offset)
            target.write(data)
            target.truncate()
            target.flush()
            os.fsync(target.fileno())
        state["hashes"].append(digest)
        state["offset"] += len(data)
        db.execute(
            "UPDATE uploads SET offset=?, hashes=?, updated=? WHERE id=?",
            (state["offset"], encode(state["hashes"]), int(time.time()), uid),
        )
        return state


@router.put("/{uid}")
async def put(
    request: Request,
    uid: str,
    owner: Owner,
    offset: Annotated[int, Query(ge=0)],
    checksum: Annotated[str, Header(alias="X-Chunk-SHA256", pattern=SHA256)],
):
    storage = store(request)
    state = await run_in_threadpool(_state, storage, owner, uid)
    if offset % CHUNK_SIZE or offset >= state["size"] or offset > state["offset"]:
        raise HTTPException(409, CONFLICT)
    expected = min(CHUNK_SIZE, state["size"] - offset)
    with media.capacity(media.upload_slots):
        data = bytearray()
        try:
            async for chunk in request.stream():
                if len(data) + len(chunk) > expected:
                    raise HTTPException(413, "Блок больше ожидаемого размера.")
                data.extend(chunk)
        except ClientDisconnect:
            raise HTTPException(400, "Загрузка прервана.") from None
        if len(data) != expected:
            raise HTTPException(422, "Блок получен не полностью. Повторите отправку.")
        return await run_in_threadpool(_commit, storage, owner, uid, offset, data, checksum.lower())


def create_match(db, owner: str, mid: str, seconds: float):
    today = datetime.date.today()
    db.execute(
        "INSERT INTO matches(id,owner,title,date,duration,status,stage) "
        "VALUES(?,?,?,?,?,'preparing','Готовим видео для просмотра')",
        (mid, owner, f"Матч {today:%d.%m.%Y}", today.isoformat(), seconds),
    )
    return owned_match(db, owner, mid)


def _verified(path, state):
    offset = 0
    with path.open("rb") as source:
        for digest in state["hashes"]:
            block = source.read(CHUNK_SIZE)
            if hashlib.sha256(block).hexdigest() != digest:
                break
            offset += len(block)
    return offset


def _finish(request, storage, owner, uid):
    state = _state(storage, owner, uid)
    if state["matchId"]:
        with storage.connect() as db:
            return owned_match(db, owner, state["matchId"])
    if state["offset"] != state["size"]:
        raise HTTPException(409, CONFLICT)
    part = _part(storage, uid)
    try:
        good = _verified(part, state)
        if good != state["size"]:
            with storage.connect(write=True) as db:
                _reconcile(db, storage, _row(db, owner, uid), good)
            raise HTTPException(409, CONFLICT)
        try:
            seconds = media.duration(part)
        except HTTPException as exc:
            if exc.status_code == 422:
                # Retrying the same invalid file would permanently occupy a slot.
                with storage.connect(write=True) as db:
                    _row(db, owner, uid)
                    db.execute("DELETE FROM uploads WHERE id=?", (uid,))
            raise
        folder = storage.media / uid
        original = folder / "original"
        moved = False
        try:
            with storage.connect(write=True) as db:
                _row(db, owner, uid)  # cancellation / account removal during verification
                result = create_match(db, owner, uid, seconds)
                db.execute(
                    "UPDATE uploads SET match_id=?, updated=? WHERE id=?",
                    (uid, int(time.time()), uid),
                )
                folder.mkdir(exist_ok=True)
                part.replace(original)
                moved = True
        except BaseException:
            if moved:
                original.replace(part)
            raise
        request.app.state.jobs.submit(uid, "preparing")
        return result
    except FileNotFoundError:
        # A concurrent DELETE removes the row and may win the race to open().
        _state(storage, owner, uid)
        raise HTTPException(409, CONFLICT) from None
    finally:
        with storage.connect() as db:
            pending = db.execute("SELECT 1 FROM uploads WHERE id=? AND match_id IS NULL", (uid,)).fetchone()
        if not pending:
            discard_parts(storage, [uid])


@router.post("/{uid}/finish")
def finish(request: Request, uid: str, owner: Owner):
    with media.capacity(finish_slots, wait=1), _locks[hash(uid) % len(_locks)]:
        return _finish(request, store(request), owner, uid)


@router.delete("/{uid}")
def cancel(request: Request, uid: str, owner: Owner):
    storage = store(request)
    with storage.connect(write=True) as db:
        if _row(db, owner, uid)["match_id"]:
            raise HTTPException(409, "Файл уже загружен. Удалите матч в списке.")
        db.execute("DELETE FROM uploads WHERE id=?", (uid,))
    discard_parts(storage, [uid])
    return {"ok": True}
