"""SQLite is also the durable job queue. Each request and worker opens its own connection."""

import json
import logging
import os
import re
import shutil
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException

logger = logging.getLogger(__name__)


def data_dir() -> Path:
    local = os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local"
    return Path(os.getenv("BADMINTON_DATA_DIR") or Path(local) / "BadmintonAI").expanduser().resolve()


def encode(value) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


# Keep every upload editable but include each recording once in trends. Return the
# same flag for a list, a single report and the result of an edit. Choose within
# the account only. The raw digest and inference cache key never leave SQLite.
META = """
    id, title, date, duration, status, progress, stage, error, config, summary, revision,
    share_key IS NOT NULL AS shared,
    CASE WHEN status='ready' AND recording_key IS NOT NULL THEN id <> (
        SELECT candidate.id FROM matches AS candidate
        WHERE candidate.owner=matches.owner AND candidate.recording_key=matches.recording_key
          AND candidate.status='ready'
        ORDER BY coalesce(json_extract(candidate.summary,'$.labelled'),0) DESC,
                 candidate.auto_key IS NULL DESC,
                 json_extract(candidate.config,'$.me') IS NOT NULL DESC,
                 candidate.rowid DESC LIMIT 1
    ) ELSE 0 END AS repeated
"""


def has_edits(report):
    """Old reports had no explicit flag. A recorded loss or no-serve is still a label."""
    return bool(report.get("edited")) or any(
        row.get("review") is not None
        or (not row.get("estimate") and any(row.get(field) is not None for field in ("win", "serve", "mine")))
        or (not row.get("estimate") and row.get("game", 1) != 1)
        or row.get("autoHits") is False
        or (not row.get("autoHits") and row.get("hits") is not None)
        for row in report.get("rallies", [])
    )


def restore_previous(db, mid):
    fields = "title,date,config,summary,revision,auto_key,report"
    restored = db.execute(
        f"UPDATE matches SET ({fields})=(SELECT {fields} FROM reanalysis WHERE match_id=?), "
        "status='ready',progress=1,stage='Разбор готов',error=? "
        "WHERE id=? AND EXISTS(SELECT 1 FROM reanalysis WHERE match_id=?)",
        (mid, "Не удалось обновить разбор. Сохранены предыдущий отчет и ваши правки.", mid, mid),
    ).rowcount
    if restored:
        db.execute("DELETE FROM reanalysis WHERE match_id=?", (mid,))
    return bool(restored)


def match_data(row) -> dict:
    if not row:
        raise HTTPException(404, "Матч не найден.")
    data = dict(row)
    for key in ("config", "summary", "report"):
        if data.get(key):
            data[key] = json.loads(data[key])
    if data.get("report") is not None:
        # Backfilled revisions need not rewrite multi-megabyte legacy reports.
        revision = data.get("revision") or data["report"].get("revision")
        if revision:
            data["revision"] = data["report"]["revision"] = revision
    return data


def owned_match(db, owner: str, mid: str, *, detail=False) -> dict:
    columns = META + (", report" if detail else "")
    row = db.execute(f"SELECT {columns} FROM matches WHERE owner=? AND id=?", (owner, mid)).fetchone()
    return match_data(row)


class Store:
    def __init__(self, path: Path):
        self.path = path
        self.media = path / "media"
        self.database = path / "badminton.sqlite3"

    @contextmanager
    def exclusive(self):
        """One queue owner per data directory, even before the HTTP port is bound."""
        self.path.mkdir(parents=True, exist_ok=True)
        with (self.path / ".server.lock").open("a+b") as lock:
            lock.seek(0)
            try:
                if os.name == "nt":
                    import msvcrt

                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as exc:
                raise RuntimeError("Badminton data directory already in use or not lockable") from exc
            # The OS also releases the lock on process exit. Never unlink the lock file.
            yield

    @contextmanager
    def connect(self, *, write=False, create=False):
        mode = "rwc" if create else "rw"
        db = sqlite3.connect(f"{self.database.resolve().as_uri()}?mode={mode}", uri=True, timeout=15)
        try:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                if write:
                    db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            db.close()

    def initialize(self):
        self.media.mkdir(parents=True, exist_ok=True)
        uploads = self.path / "uploads"
        has_uploads = uploads.is_dir() and any(uploads.iterdir())
        existing = any(self.media.iterdir()) or has_uploads or any(self.path.glob("badminton.sqlite3-*"))
        if existing and (not self.database.is_file() or self.database.stat().st_size == 0):
            raise RuntimeError("Missing or empty database beside existing data. Restore a matching backup.")
        with self.connect(create=not existing) as db:
            if existing:
                tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                if not {"users", "matches"} <= tables or (has_uploads and "uploads" not in tables):
                    raise RuntimeError("Unrecognized database beside existing data. Verify the backup.")
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    email TEXT UNIQUE NOT NULL,
                    password TEXT NOT NULL,
                    profile TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    digest TEXT PRIMARY KEY,
                    owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner);
                CREATE TABLE IF NOT EXISTS matches (
                    id TEXT PRIMARY KEY,
                    owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    date TEXT NOT NULL,
                    duration REAL NOT NULL DEFAULT 0,
                    status TEXT NOT NULL,
                    progress REAL NOT NULL DEFAULT 0,
                    stage TEXT NOT NULL,
                    error TEXT,
                    config TEXT,
                    summary TEXT,
                    revision TEXT,
                    auto_key TEXT,
                    recording_key TEXT,
                    share_key TEXT UNIQUE,
                    share_revision INTEGER NOT NULL DEFAULT 0,
                    report TEXT
                );
                CREATE INDEX IF NOT EXISTS matches_owner ON matches(owner, date);
                CREATE TABLE IF NOT EXISTS pending_deletion (
                    kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(kind,id)
                );
                CREATE TRIGGER IF NOT EXISTS remember_match_delete AFTER DELETE ON matches
                BEGIN
                    INSERT OR IGNORE INTO pending_deletion VALUES ('match',OLD.id);
                END;
                CREATE TABLE IF NOT EXISTS reanalysis (
                    match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    date TEXT NOT NULL,
                    config TEXT,
                    summary TEXT,
                    revision TEXT,
                    auto_key TEXT,
                    rallies TEXT,
                    report TEXT NOT NULL
                );
            """)
            db.execute("BEGIN IMMEDIATE")
            columns = {row["name"] for row in db.execute("PRAGMA table_info(matches)")}
            if "share_revision" not in columns:
                db.execute("ALTER TABLE matches ADD COLUMN share_revision INTEGER NOT NULL DEFAULT 0")
            if "auto_key" not in columns:
                db.execute("ALTER TABLE matches ADD COLUMN auto_key TEXT")
            if "recording_key" not in columns:
                db.execute("ALTER TABLE matches ADD COLUMN recording_key TEXT")
            if "revision" not in columns:
                db.execute("ALTER TABLE matches ADD COLUMN revision TEXT")
                # Retain only small metadata while scanning the original rows.
                revisions = []
                for row in db.execute("SELECT id,report FROM matches WHERE report IS NOT NULL"):
                    try:
                        report = json.loads(row["report"])
                        edited = has_edits(report)
                        revision = report.get("revision") or (uuid4().hex if edited else None)
                    except (ValueError, TypeError, AttributeError):
                        # Isolate a malformed legacy row and remove it from the inference cache.
                        logger.warning("Skipped an unreadable legacy report during revision upgrade")
                        revision, edited = None, True
                    revisions.append((revision, edited, row["id"]))
                db.executemany(
                    "UPDATE matches SET revision=?,auto_key=CASE WHEN ? THEN NULL ELSE auto_key END WHERE id=?",
                    revisions,
                )
            db.execute("CREATE INDEX IF NOT EXISTS match_cache ON matches(owner, auto_key)")
            db.execute("CREATE INDEX IF NOT EXISTS recording_copies ON matches(owner, recording_key, status)")

    def discard(self, mid: str):
        # Never follow a replaced path outside media, including a Windows junction.
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", mid):
            return
        folder = self.media / mid
        if not folder.is_symlink() and not folder.is_junction():
            shutil.rmtree(folder, ignore_errors=True)

    def retry_deletions(self):
        # A missing row could be a partial restore. Only retry an explicit
        # deletion committed in the same transaction as the original row.
        with self.connect() as db:
            pending = db.execute(
                "SELECT kind,id FROM pending_deletion AS d "
                "WHERE NOT EXISTS (SELECT 1 FROM matches WHERE id=d.id) "
                "AND NOT EXISTS (SELECT 1 FROM uploads WHERE id=d.id)"
            ).fetchall()
        done = []
        for kind, uid in pending:
            if not re.fullmatch(r"[a-zA-Z0-9_-]+", uid):
                continue
            folder = self.media / uid
            try:
                if kind == "part":
                    (self.path / "uploads" / (uid + ".part")).unlink(missing_ok=True)
                    # A finish interrupted between rename and commit may have
                    # moved this partial upload into the future match folder.
                    if folder.is_symlink() or folder.is_junction():
                        continue
                    (folder / "original").unlink(missing_ok=True)
                    if folder.is_dir() and not any(folder.iterdir()):
                        folder.rmdir()
                else:
                    self.discard(uid)
                    if folder.exists():
                        continue
            except OSError:
                # A reader may still hold the file on Windows.
                continue
            done.append((kind, uid))
        if done:
            with self.connect(write=True) as db:
                db.executemany("DELETE FROM pending_deletion WHERE kind=? AND id=?", done)

    def discard_if_deleted(self, mid: str, clip=None):
        with self.connect() as db:
            row = db.execute("SELECT share_key FROM matches WHERE id=?", (mid,)).fetchone()
        if not row:
            self.discard(mid)
        elif clip and clip.name != f"clip-{row['share_key']}.mp4":
            # A revoked public clip or a one-off private download.
            try:
                clip.unlink(missing_ok=True)
            except PermissionError:
                # Another reader still has it open and will retry on close.
                pass
