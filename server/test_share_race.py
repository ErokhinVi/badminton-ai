"""Use real sessions and SQLite transactions, pausing only the local clip encoder."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from server import media
from server.app import app

ACCOUNT = {"email": "clips@example.invalid", "password": "temporary-password"}
MATCH = "/api/matches/first"
SHARE = MATCH + "/share"


def encode(source, destination, start, end):
    destination.write_bytes(f"clip-{int(start)}".encode())


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(tmp_path / "Данные"))
    monkeypatch.setattr(media, "clip", encode)
    with TestClient(app) as c:
        assert c.post("/api/register", json=ACCOUNT).status_code == 200
        storage = app.state.store
        with storage.connect(write=True) as db:
            db.execute(
                "INSERT INTO matches(id,owner,title,date,duration,status,stage) "
                "SELECT 'first',id,'Match','2026-03-04',10,'ready','done' FROM users"
            )
        folder = storage.media / "first"
        folder.mkdir()
        (folder / "video.mp4").write_bytes(b"private")
        yield c


def clips():
    return [p.read_bytes() for p in (app.state.store.media / "first").glob("clip-*.mp4")]


def publish(client, start=0):
    response = client.post(SHARE, json={"start": start, "end": start + 1})
    assert response.status_code == 200
    return response.json()["url"]


@contextmanager
def encoding(client, monkeypatch):
    entered, release = Event(), Event()

    def blocked(source, destination, start, end):
        encode(source, destination, start, end)
        if start == 1:
            entered.set()
            assert release.wait(10)

    monkeypatch.setattr(media, "clip", blocked)
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(client.post, SHARE, json={"start": 1, "end": 2})
        try:
            assert entered.wait(5)
            yield pending
        finally:
            release.set()


@pytest.mark.parametrize("already_shared", [False, True])
def test_revoke_wins_even_during_first_publication(client, monkeypatch, already_shared):
    old = publish(client) if already_shared else None
    with encoding(client, monkeypatch) as pending:
        if old:
            assert client.get(old).content == b"clip-0"
        assert client.delete(SHARE).status_code == 200
    assert pending.result().status_code == 409
    if old:
        assert client.get(old).status_code == 404
    match = client.get(MATCH).json()
    assert match["shared"] == 0 and not clips()
    assert "share_revision" not in match and "share_revision" not in client.get("/api/matches").json()[0]


def test_newer_publication_survives_slow_older_request(client, monkeypatch):
    with encoding(client, monkeypatch) as pending:
        new = publish(client, 2)
    assert pending.result().status_code == 409
    assert client.get(new).content == b"clip-2"
    assert clips() == [b"clip-2"]


@pytest.mark.parametrize("action", ["logout", "expired", "new_session"])
def test_publication_requires_the_original_active_session(client, monkeypatch, action):
    old = publish(client)
    with encoding(client, monkeypatch) as pending:
        if action == "expired":
            with app.state.store.connect(write=True) as db:
                db.execute("UPDATE sessions SET expires=0")
        else:
            assert client.post("/api/logout").status_code == 200
            if action == "new_session":
                assert client.post("/api/login", json=ACCOUNT).status_code == 200
    assert pending.result().status_code == 401
    # Logging out does not invalidate a previously published clip.
    assert client.get(old).content == b"clip-0"
    assert clips() == [b"clip-0"]


@pytest.mark.parametrize("target,status", [(MATCH, 404), ("/api/me", 401)])
def test_deletion_while_encoding_leaves_no_publication(client, monkeypatch, target, status):
    old = publish(client)
    with encoding(client, monkeypatch) as pending:
        assert client.delete(target).status_code == 200
    assert pending.result().status_code == status
    assert client.get(old).status_code == 404
    assert not (app.state.store.media / "first").exists()


def test_another_owner_cannot_cancel_or_replace_pending_clip(client, monkeypatch):
    with encoding(client, monkeypatch) as pending:
        client.cookies.clear()
        other = dict(ACCOUNT, email="other@example.invalid")
        assert client.post("/api/register", json=other).status_code == 200
        assert client.post(SHARE, json={"start": 2, "end": 3}).status_code == 404
        assert client.delete(SHARE).status_code == 404
    assert pending.result().status_code == 200
    assert client.get(pending.result().json()["url"]).content == b"clip-1"
    assert clips() == [b"clip-1"]


def test_failed_encoder_removes_only_the_new_file(client, monkeypatch):
    old = publish(client)

    def failed(*args):
        encode(*args)
        raise HTTPException(503, "Ошибка подготовки клипа.")

    monkeypatch.setattr(media, "clip", failed)
    assert client.post(SHARE, json={"start": 2, "end": 3}).status_code == 503
    assert client.get(old).content == b"clip-0" and clips() == [b"clip-0"]


def test_deferred_old_file_cleanup_cannot_undo_committed_new_link(client, monkeypatch):
    old = publish(client)
    (previous,) = (app.state.store.media / "first").glob("clip-*.mp4")
    unlink = type(previous).unlink

    def busy(path, *args, **kwargs):
        if path == previous:
            raise OSError("Temporary file lock")
        return unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(type(previous), "unlink", busy)
        new = publish(client, 2)
    assert client.get(old).status_code == 404
    assert client.get(new).content == b"clip-2"
