"""SQLite: пользователи, коды входа, сессии, матчи. Миграции по PRAGMA user_version при старте.

Каждый вызов открывает свое соединение: так безопасно из потоков FastAPI, очереди и подготовки видео.
"""
from __future__ import annotations

import json
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

MIGRATIONS: list[str] = [
    # 1: начальная схема
    """
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT,
        created_at REAL NOT NULL
    );
    CREATE TABLE login_codes (
        email TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        expires_at REAL NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at REAL NOT NULL
    );
    CREATE TABLE code_requests (
        email TEXT NOT NULL,
        ip TEXT,
        at REAL NOT NULL
    );
    CREATE INDEX code_requests_email ON code_requests(email, at);
    CREATE INDEX code_requests_ip ON code_requests(ip, at);
    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at REAL NOT NULL,
        expires_at REAL NOT NULL
    );
    CREATE TABLE matches (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        format TEXT NOT NULL DEFAULT 'doubles',
        status TEXT NOT NULL,
        progress REAL,
        stage TEXT,
        error TEXT,
        example INTEGER NOT NULL DEFAULT 0,
        source_path TEXT,
        video_path TEXT,
        poster_path TEXT,
        setup_frame_path TEXT,
        video_meta TEXT,
        setup_frame TEXT,
        setup TEXT,
        setup_t REAL,
        names TEXT,
        report TEXT,
        summary TEXT,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        queued_at REAL
    );
    CREATE INDEX matches_user ON matches(user_id, created_at);
    CREATE INDEX matches_status ON matches(status, queued_at);
    """,
]

JSON_FIELDS = ("video_meta", "setup_frame", "setup", "names", "report", "summary")


def _row(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    for k in JSON_FIELDS:
        if k in d and d[k] is not None:
            d[k] = json.loads(d[k])
    if "example" in d:
        d["example"] = bool(d["example"])
    return d


def _encode(fields: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for k, v in fields.items():
        if k in JSON_FIELDS and v is not None and not isinstance(v, str):
            v = json.dumps(v, ensure_ascii=False)
        elif k == "example":
            v = int(bool(v))
        out[k] = v
    return out


class Database:
    def __init__(self, path: str | Path):
        self.path = Path(path)

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        con = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA foreign_keys = ON")
        con.execute("PRAGMA busy_timeout = 30000")
        try:
            yield con
        finally:
            con.close()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self.connect() as con:
            con.execute("BEGIN IMMEDIATE")
            try:
                yield con
            except BaseException:
                con.execute("ROLLBACK")
                raise
            con.execute("COMMIT")

    # --- схема ---

    def migrate(self) -> int:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as con:
            con.execute("PRAGMA journal_mode = WAL")
            version = con.execute("PRAGMA user_version").fetchone()[0]
            for i, script in enumerate(MIGRATIONS[version:], start=version + 1):
                con.executescript("BEGIN;" + script + f"PRAGMA user_version = {i};COMMIT;")
            return con.execute("PRAGMA user_version").fetchone()[0]

    def secret(self) -> str:
        """Секрет сервера для HMAC кодов входа: создается один раз и живет в базе."""
        with self.tx() as con:
            row = con.execute("SELECT value FROM meta WHERE key = 'secret'").fetchone()
            if row:
                return row[0]
            value = secrets.token_hex(32)
            con.execute("INSERT INTO meta(key, value) VALUES ('secret', ?)", (value,))
            return value

    # --- пользователи ---

    def get_user(self, user_id: str) -> dict | None:
        with self.connect() as con:
            return _row(con.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())

    def upsert_user(self, email: str) -> dict:
        with self.tx() as con:
            row = con.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
            if row:
                return _row(row)
            uid = "u_" + secrets.token_urlsafe(9)
            con.execute("INSERT INTO users(id, email, name, created_at) VALUES (?, ?, NULL, ?)", (uid, email, time.time()))
            return _row(con.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone())

    def set_user_name(self, user_id: str, name: str | None) -> None:
        with self.connect() as con:
            con.execute("UPDATE users SET name = ? WHERE id = ?", (name, user_id))

    # --- коды входа ---

    def put_code(self, email: str, code_hash: str, expires_at: float) -> None:
        with self.connect() as con:
            con.execute(
                "INSERT INTO login_codes(email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?) "
                "ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, "
                "attempts = 0, created_at = excluded.created_at",
                (email, code_hash, expires_at, time.time()),
            )

    def get_code(self, email: str) -> dict | None:
        with self.connect() as con:
            return _row(con.execute("SELECT * FROM login_codes WHERE email = ?", (email,)).fetchone())

    def add_code_attempt(self, email: str) -> int:
        with self.tx() as con:
            con.execute("UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?", (email,))
            row = con.execute("SELECT attempts FROM login_codes WHERE email = ?", (email,)).fetchone()
            return row[0] if row else 0

    def delete_code(self, email: str) -> None:
        with self.connect() as con:
            con.execute("DELETE FROM login_codes WHERE email = ?", (email,))

    def log_code_request(self, email: str, ip: str | None) -> None:
        now = time.time()
        with self.connect() as con:
            con.execute("DELETE FROM code_requests WHERE at < ?", (now - 86400,))
            con.execute("INSERT INTO code_requests(email, ip, at) VALUES (?, ?, ?)", (email, ip, now))

    def count_code_requests(self, *, since: float, email: str | None = None, ip: str | None = None) -> int:
        with self.connect() as con:
            if email is not None:
                return con.execute("SELECT COUNT(*) FROM code_requests WHERE email = ? AND at >= ?", (email, since)).fetchone()[0]
            return con.execute("SELECT COUNT(*) FROM code_requests WHERE ip = ? AND at >= ?", (ip, since)).fetchone()[0]

    # --- сессии ---

    def create_session(self, token_hash: str, user_id: str, expires_at: float) -> None:
        with self.connect() as con:
            con.execute(
                "INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, user_id, time.time(), expires_at),
            )

    def session_user(self, token_hash: str) -> dict | None:
        with self.connect() as con:
            return _row(con.execute(
                "SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id "
                "WHERE sessions.token_hash = ? AND sessions.expires_at > ?",
                (token_hash, time.time()),
            ).fetchone())

    def delete_session(self, token_hash: str) -> None:
        with self.connect() as con:
            con.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    def purge_expired(self) -> None:
        now = time.time()
        with self.connect() as con:
            con.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
            con.execute("DELETE FROM login_codes WHERE expires_at < ?", (now - 86400,))

    # --- матчи ---

    def insert_match(self, **fields: Any) -> dict:
        now = time.time()
        fields.setdefault("created_at", now)
        fields.setdefault("updated_at", now)
        f = _encode(fields)
        cols = ", ".join(f)
        marks = ", ".join("?" for _ in f)
        with self.connect() as con:
            con.execute(f"INSERT INTO matches({cols}) VALUES ({marks})", tuple(f.values()))
        return self.get_match(fields["id"])  # type: ignore[return-value]

    def replace_match(self, **fields: Any) -> dict:
        with self.connect() as con:
            con.execute("DELETE FROM matches WHERE id = ?", (fields["id"],))
        return self.insert_match(**fields)

    def get_match(self, match_id: str) -> dict | None:
        with self.connect() as con:
            return _row(con.execute("SELECT * FROM matches WHERE id = ?", (match_id,)).fetchone())

    def update_match(self, match_id: str, **fields: Any) -> bool:
        if not fields:
            return True
        fields["updated_at"] = time.time()
        f = _encode(fields)
        sets = ", ".join(f"{k} = ?" for k in f)
        with self.connect() as con:
            cur = con.execute(f"UPDATE matches SET {sets} WHERE id = ?", (*f.values(), match_id))
            return cur.rowcount > 0

    def delete_match(self, match_id: str) -> bool:
        with self.connect() as con:
            return con.execute("DELETE FROM matches WHERE id = ?", (match_id,)).rowcount > 0

    def list_matches(self, user_id: str | None) -> list[dict]:
        """Свои матчи (новые сверху), потом примеры."""
        with self.connect() as con:
            rows = con.execute(
                "SELECT * FROM matches WHERE (user_id = ? AND example = 0) OR example = 1 "
                "ORDER BY example ASC, CASE WHEN example = 1 THEN date END DESC, created_at DESC",
                (user_id,),
            ).fetchall()
        return [_row(r) for r in rows]  # type: ignore[misc]

    def list_by_status(self, *statuses: str) -> list[dict]:
        marks = ", ".join("?" for _ in statuses)
        with self.connect() as con:
            rows = con.execute(f"SELECT * FROM matches WHERE status IN ({marks}) ORDER BY created_at", statuses).fetchall()
        return [_row(r) for r in rows]  # type: ignore[misc]

    def claim_next_queued(self) -> dict | None:
        """Атомарно берет самую старую задачу из очереди и ставит ей processing."""
        with self.tx() as con:
            row = con.execute(
                "SELECT id FROM matches WHERE status = 'queued' ORDER BY queued_at, created_at LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            con.execute(
                "UPDATE matches SET status = 'processing', progress = 0, error = NULL, updated_at = ? WHERE id = ?",
                (time.time(), row[0]),
            )
            return _row(con.execute("SELECT * FROM matches WHERE id = ?", (row[0],)).fetchone())

    def requeue_processing(self) -> int:
        """После перезапуска: прерванные разборы снова в очередь."""
        with self.connect() as con:
            return con.execute(
                "UPDATE matches SET status = 'queued', progress = 0, stage = 'В очереди', updated_at = ? "
                "WHERE status = 'processing'",
                (time.time(),),
            ).rowcount
