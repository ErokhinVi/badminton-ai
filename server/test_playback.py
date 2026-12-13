"""Reproduce the two clients involved in Windows WebKit media playback."""

import logging
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from server import auth, playback
from server.app import app

ACCOUNT = {"email": "playback@example.invalid", "password": "temporary-password"}
BASE = "/api/matches/first"
NATIVE = {"Cookie": "", "User-Agent": "NSPlayer/12 WMFSDK/12"}
DATA = bytes(range(256)) * 512


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(tmp_path / "Данные"))
    with TestClient(app) as c:
        assert c.post("/api/register", json=ACCOUNT).status_code == 200
        storage = app.state.store
        with storage.connect(write=True) as db:
            for mid in ("first", "second", "missing"):
                db.execute(
                    "INSERT INTO matches(id,owner,title,date,duration,status,stage) "
                    "SELECT ?,id,'Match','2026-03-04',10,'ready','done' FROM users",
                    (mid,),
                )
                if mid != "missing":
                    folder = storage.media / mid
                    folder.mkdir()
                    (folder / "video.mp4").write_bytes(DATA)
        yield c


def issue(client):
    response = client.post(BASE + "/playback")
    assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
    return response.json()


def test_native_player_can_seek_only_the_issued_video(client):
    assert client.get(BASE + "/video", headers=NATIVE).status_code == 401
    assert client.post(BASE + "/playback", headers=NATIVE).status_code == 401
    assert client.post(BASE + "/playback", headers={"Origin": "https://other.invalid"}).status_code == 403
    assert client.post("/api/matches/missing/playback").status_code == 409
    assert client.post("/api/matches/unknown/playback").status_code == 404
    now = int(time.time())
    ticket = issue(client)
    url = ticket["url"]
    assert now + 1800 <= ticket["expires"] <= int(time.time()) + 1800
    assert url.startswith(BASE + "/playback.mp4?t=")
    session = client.cookies[auth.COOKIE]
    assert session not in url and auth.digest(session) not in url
    token = parse_qs(urlsplit(url).query)["t"][0]
    with app.state.store.connect() as db:
        item = db.execute("SELECT * FROM playback").fetchone()
        assert item["digest"] == auth.digest(token) and token not in str(tuple(item))
    head = client.head(url, headers=NATIVE)
    assert head.status_code == 200 and head.content == b""
    assert head.headers["accept-ranges"] == "bytes"
    assert head.headers["cross-origin-resource-policy"] == "same-origin"
    assert head.headers["referrer-policy"] == "no-referrer"
    assert "no-store" in head.headers["cache-control"]
    for start in (0, 75000, 512):
        response = client.get(url, headers={**NATIVE, "Range": f"bytes={start}-{start + 127}"})
        assert response.status_code == 206 and response.content == DATA[start : start + 128]
    assert client.get(url, headers={**NATIVE, "Range": "bytes=900000-"}).status_code == 416
    for bad in (url.replace("first", "second"), url.split("?")[0], url + "&t=bad", url[:-1] + "!"):
        assert client.get(bad, headers=NATIVE).status_code == 404
    assert client.get(url.replace("playback.mp4", "video"), headers=NATIVE).status_code == 401
    assert (
        client.get(url.replace("playback.mp4", "clip") + "&start=0&end=1", headers=NATIVE).status_code == 401
    )
    assert client.get(url, headers={"Cookie": f"{auth.COOKIE}=different"}).status_code == 404


@pytest.mark.parametrize("endpoint", ("/api/logout", "/api/me", BASE))
def test_logout_account_or_match_removal_revoke_subsequent_ranges(client, endpoint):
    url = issue(client)["url"]
    method = "POST" if endpoint == "/api/logout" else "DELETE"
    assert client.request(method, endpoint).status_code == 200
    assert client.get(url, headers={**NATIVE, "Range": "bytes=0-63"}).status_code == 404
    with app.state.store.connect() as db:
        assert not db.execute("SELECT 1 FROM playback").fetchone()


def test_ticket_renewal_and_session_expiry(client):
    first = issue(client)["url"]
    with app.state.store.connect(write=True) as db:
        db.execute("UPDATE playback SET expires=0")
        limit = int(time.time()) + 50
        db.execute("UPDATE sessions SET expires=?", (limit,))
    assert client.get(first, headers=NATIVE).status_code == 404
    second = issue(client)
    assert second["expires"] == limit and second["url"] != first
    assert client.get(second["url"], headers=NATIVE).status_code == 200
    with app.state.store.connect(write=True) as db:
        db.execute("UPDATE sessions SET expires=0")
    assert client.get(second["url"], headers=NATIVE).status_code == 404
    assert client.post(BASE + "/playback").status_code == 401


def test_bounded_keys_and_no_other_account_access(client, monkeypatch):
    monkeypatch.setattr(playback, "PER_SESSION", 2)
    first, second, last = (issue(client)["url"] for _ in range(3))
    assert client.get(first, headers=NATIVE).status_code == 404
    assert client.get(second, headers=NATIVE).status_code == 200
    client.cookies.clear()
    assert client.post("/api/register", json=dict(ACCOUNT, email="second@example.invalid")).status_code == 200
    assert client.post(BASE + "/playback").status_code == 404
    assert client.get(last).status_code == 404
    assert client.get(last, headers=NATIVE).status_code == 200


def test_manual_uvicorn_access_log_suppresses_playback_urls(client):
    logger = logging.getLogger("uvicorn.access")

    def logged(path):
        record = logger.makeRecord(
            logger.name,
            logging.INFO,
            __file__,
            1,
            '%s - "%s %s HTTP/%s" %d',
            ("local", "GET", path, "1.1", 206),
            None,
        )
        return bool(logger.filter(record))

    assert logged(BASE + "/video")
    assert not logged(BASE + "/playback.mp4?t=placeholder")
