"""Recovery never infers consent to erase a video from a missing row."""

import sqlite3

import pytest
from fastapi.testclient import TestClient

from server import resumable
from server.app import app

MATCH = "b" * 32
PART = "f" * 32


@pytest.fixture
def root(tmp_path, monkeypatch):
    folder = tmp_path / "Данные #1"
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(folder))
    return folder


def unregistered(root):
    video = root / "media" / MATCH / "video.mp4"
    upload = root / "uploads" / (PART + ".part")
    for f in (video, upload):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"keep")
    return video, upload


@pytest.mark.parametrize("broken", ["missing", "zero", "wrong"])
def test_no_fresh_database_over_media(root, broken):
    paths = unregistered(root)
    db_file = root / "badminton.sqlite3"
    if broken == "zero":
        db_file.touch()
    elif broken == "wrong":
        conn = sqlite3.connect(db_file)
        conn.execute("CREATE TABLE unrelated(n)")
        conn.close()
    with pytest.raises(RuntimeError, match="database"), TestClient(app):
        pytest.fail("The service must not initialize a new index over existing video files")
    assert all(f.read_bytes() == b"keep" for f in paths)
    if broken == "missing":
        assert not db_file.exists()
    elif broken == "zero":
        assert not db_file.stat().st_size


def test_partial_restore_preserves_unregistered_files(root):
    with TestClient(app):
        pass
    paths = unregistered(root)
    with TestClient(app) as c:
        resumable._expire(app.state.store, sweep=True)
        assert c.get("/api/health").json() == {"ok": True}
        assert all(f.read_bytes() == b"keep" for f in paths)


def test_second_process_does_not_requeue_an_active_match(root):
    with TestClient(app) as c:
        storage = app.state.store
        with storage.connect(write=True) as db:
            db.execute("INSERT INTO users VALUES ('u','u@example.invalid','x','{}')")
            db.execute(
                "INSERT INTO matches(id,owner,title,date,status,stage) VALUES (?,'u','A','2026-03-04','processing','running')",
                (MATCH,),
            )
        with pytest.raises(RuntimeError, match="already in use"), TestClient(app):
            pytest.fail("Second owner acquired the same data directory")
        assert c.get("/api/health").status_code == 200
        with storage.connect() as db:
            assert db.execute("SELECT status FROM matches").fetchone()[0] == "processing"
        with storage.connect(write=True) as db:
            db.execute("DELETE FROM users")
    with TestClient(app) as c:
        assert c.get("/api/health").status_code == 200


def test_restart_finishes_explicit_deletions_only(root):
    with TestClient(app):
        video, upload = unregistered(root)
        # A committed deletion followed by a crash before unlink or Windows file lock.
        with app.state.store.connect(write=True) as db:
            db.execute("INSERT INTO users VALUES ('u','u@example.invalid','x','{}')")
            db.execute(
                "INSERT INTO matches(id,owner,title,date,status,stage) VALUES (?,'u','A','2026-03-04','ready','done')",
                (MATCH,),
            )
            db.execute(
                "INSERT INTO uploads (id,owner,size,fingerprint,updated) VALUES (?,'u',4,'digest',0)", (PART,)
            )
            db.execute("DELETE FROM users")
    with TestClient(app):
        assert not video.exists()
        assert not upload.exists()
        with app.state.store.connect() as db:
            assert db.execute("SELECT count(*) FROM pending_deletion").fetchone()[0] == 0


def test_health_fails_closed_after_storage_loss(root):
    with TestClient(app) as c:
        assert c.get("/api/health").status_code == 200
        db_file = root / "badminton.sqlite3"
        db_file.rename(root / "backup.sqlite3")
        response = c.get("/api/health")
        assert response.status_code == 503 and response.json() == {"ok": False}
        assert not db_file.exists()
