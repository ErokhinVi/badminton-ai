"""Local-only HTTP tests. Neither real accounts nor recorded matches are used."""

import asyncio
import errno
import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from server import app as site
from server import auth, media

ACCOUNT = {"email": "test@example.invalid", "password": "temporary-password"}


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(tmp_path / "Данные"))
    with TestClient(site.app, base_url="https://testserver") as c:
        yield c


def register(c):
    r = c.post("/api/register", json=ACCOUNT, headers={"Origin": "https://testserver"})
    assert r.status_code == 200 and "Secure" in r.headers["set-cookie"]
    return r


def test_stale_session_origin_and_password_limits(client, monkeypatch):
    assert not client.get("/api/session", headers={"cookie": f"{auth.COOKIE}=expired"}).json()
    forged = {"Origin": "https://other.invalid", "X-Forwarded-Host": "other.invalid"}
    denied = client.post("/api/register", headers=forged, json=ACCOUNT)
    assert denied.status_code == 403 and "no-store" in denied.headers["cache-control"]
    huge = client.post("/api/login", json=dict(ACCOUNT, password="x" * 20000))
    assert huge.status_code == 413
    register(client)
    client.post("/api/logout")
    monkeypatch.setattr(auth, "password_hash", lambda *args: "wrong")
    for _ in range(11):
        assert client.post("/api/login", json=ACCOUNT).status_code == 401
    blocked = client.post("/api/login", json=ACCOUNT, headers={"X-Forwarded-For": "192.0.2.1"})
    assert blocked.status_code == 429 and "retry-after" in blocked.headers
    assert ACCOUNT["password"] not in blocked.text
    with site.app.state.store.connect(write=True) as db:
        db.execute("UPDATE password_attempts SET stamp=0")
    assert client.post("/api/login", json=ACCOUNT).status_code == 401


def test_cookie_and_default_proxy_port(client):
    headers = {"Host": "testserver:443", "Origin": "https://testserver"}
    assert client.post("/api/register", json=ACCOUNT, headers=headers).status_code == 200
    assert client.post("/api/logout").status_code == 200
    assert client.post("/api/login", json=ACCOUNT).json()["email"] == ACCOUNT["email"]
    assert client.patch("/api/me", json={"photo": "data:image/jpeg;base64,/9j/"}).status_code == 422
    spoofed = {"Origin": "http://testserver", "X-Forwarded-Proto": "http"}
    assert client.post("/api/logout", headers=spoofed).status_code == 403
    assert client.get("/api/session").json() is True


@pytest.mark.parametrize(
    "exc,status",
    [
        (OSError(errno.ENOSPC, "private-data"), 507),
        (sqlite3.OperationalError("private-data"), 503),
        (RuntimeError("private-data"), 500),
    ],
)
def test_storage_errors_are_private(client, monkeypatch, caplog, exc, status):
    def broken():
        raise exc

    monkeypatch.setattr(site.app.state.store, "connect", broken)
    response = client.get("/api/me")
    assert response.status_code == status and response.json()["detail"]
    assert "private-data" not in response.text + caplog.text
    assert "no-store" in response.headers["cache-control"]


def test_static_headers_host_policy_and_ranges(tmp_path, monkeypatch):
    monkeypatch.setattr(site, "WEB", tmp_path)
    monkeypatch.setenv("BADMINTON_ALLOWED_HOSTS", "testserver,localhost")
    (tmp_path / "index.html").write_text("<script>window.boot=true</script>" + " " * 2048)
    (tmp_path / "video.mp4").write_bytes(b"0123456789")
    app = FastAPI()
    app.add_middleware(site.SiteHeaders)
    app.mount("/", site.Frontend(directory=tmp_path, html=True))
    with TestClient(app) as c:
        page = c.get("/", headers={"Accept-Encoding": "gzip"})
        assert page.status_code == 200 and page.headers["content-encoding"] == "gzip"
        assert page.headers["x-frame-options"] == "DENY"
        assert "script-src 'self' 'unsafe-inline'" in page.headers["content-security-policy"]
        assert c.get("/", headers={"Host": "elsewhere.invalid"}).status_code == 400
        assert c.get("/%2e%2e/index.html").status_code == 404
        part = c.get("/video.mp4", headers={"Range": "bytes=1-4"})
        assert part.status_code == 206 and part.content == b"1234"
        assert "content-encoding" not in part.headers


def test_json_compression_only_for_large_reports(client):
    register(client)
    large = {"rallies": [], "revision": "r1", "players": [], "padding": "x" * 65536}
    with site.app.state.store.connect(write=True) as db:
        db.execute(
            "INSERT INTO matches(id,owner,title,date,duration,status,stage,report) "
            "SELECT 'sample', id, 'Sample', '2026-01-01', 120, 'ready', 'done', ? FROM users",
            (json.dumps(large),),
        )
    url = "/api/matches/sample"
    assert "content-encoding" not in client.get("/api/matches").headers
    assert "content-encoding" not in client.get(url, headers={"Accept-Encoding": "identity"}).headers
    response = client.get(url, headers={"Accept-Encoding": "gzip"})
    assert response.headers["content-encoding"] == "gzip"
    assert int(response.headers["content-length"]) < 2048 and response.json()["report"] == large
    edit = client.patch(url + "/rallies", json={"revision": "r1", "rallies": []})
    assert edit.status_code == 200 and edit.headers["content-encoding"] == "gzip"
    assert edit.json()["report"]["revision"] != "r1"


def test_body_timeout_stops_slow_upload(monkeypatch):
    monkeypatch.setattr(site, "BODY_IDLE_SECONDS", 0.02)

    async def blocked():
        await asyncio.sleep(10)

    async def read(scope, receive, send):
        await Request(scope, receive).body()

    scope = {"type": "http", "method": "POST", "scheme": "http", "path": "/api/matches", "headers": []}
    with pytest.raises(HTTPException) as exc:
        asyncio.run(site.APIHeaders(read)(scope, blocked, None))
    assert exc.value.status_code == 408


def test_low_space_and_busy_upload_leave_no_residue(client, monkeypatch):
    register(client)
    video = {"file": ("file.mov", b"unread")}
    monkeypatch.setattr(media, "upload_slots", threading.BoundedSemaphore(1))
    with media.capacity(media.upload_slots):
        response = client.post("/api/matches", files=video)
        assert response.status_code == 429 and response.headers["retry-after"]
    monkeypatch.setattr(media.shutil, "disk_usage", lambda _: SimpleNamespace(free=media.DISK_RESERVE + 1))
    low = client.post("/api/matches", files=video)
    assert low.status_code == 507 and not list(site.app.state.store.media.iterdir())
    assert client.get("/api/matches").json() == []


def test_encoder_handles_stall_and_frees_slot(tmp_path, monkeypatch):
    # A quiet process must not block forever in a read on its stdout pipe.
    monkeypatch.setattr(media, "FFMPEG", [sys.executable, "-c", "import time;time.sleep(30)"])
    monkeypatch.setattr(media, "STALL_SECONDS", 0.01)
    start = time.monotonic()
    with pytest.raises(HTTPException) as exc:
        media.clip(tmp_path / "in.mp4", tmp_path / "clip.mp4", 0, 1)
    assert exc.value.status_code == 504 and time.monotonic() - start < 8
    with media.capacity(media.clip_slots), media.capacity(media.clip_slots):
        assert not (tmp_path / "clip.mp4").exists()


def test_resource_errors_do_not_restart_encoding(tmp_path, monkeypatch):
    calls = []

    def no_space(*args, accelerated):
        calls.append(accelerated)
        raise HTTPException(507, media.NO_SPACE)

    monkeypatch.setenv("BADMINTON_NVENC", "auto")
    monkeypatch.setattr(media, "transcode", no_space)
    with pytest.raises(HTTPException) as exc:
        media.prepare(tmp_path, 1800, lambda *_: None)
    assert exc.value.status_code == 507 and calls == [True]


def test_duration_bounds(tmp_path, monkeypatch):
    stream = {"width": 3840, "height": 2160, "duration": "1800"}
    monkeypatch.setattr(
        media.subprocess, "check_output", lambda *a, **k: json.dumps({"streams": [stream]}).encode()
    )
    assert media.duration(tmp_path) == 1800
    for width, seconds in [(1, 120), (16, 120), (32768, 1), (1024, 15000), (1920, "nan")]:
        stream.update(width=width, duration=seconds)
        with pytest.raises(HTTPException) as exc:
            media.duration(tmp_path)
        assert exc.value.status_code == 422


def test_synthetic_mov_audio_poster_and_clip(tmp_path, monkeypatch):
    monkeypatch.setenv("BADMINTON_NVENC", "0")
    source = tmp_path / "original"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x240:r=24:d=2",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1100:duration=2",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-f",
            "mov",
            source,
        ],
        check=True,
    )
    length = media.duration(source)
    assert media.prepare(tmp_path, length, lambda *_: None) == pytest.approx(2)
    path = tmp_path / "video.mp4"
    assert media.frame(path, 1.5) != (tmp_path / "poster.jpg").read_bytes()
    clip = tmp_path / "clip.mp4"
    media.clip(path, clip, 1.2, 2)
    assert media.duration(clip) == pytest.approx(0.8)


@pytest.mark.skipif(os.getenv("BADMINTON_TEST_NVENC") != "1", reason="optional local NVIDIA test")
def test_synthetic_nvenc_and_range(client, tmp_path, monkeypatch):
    source = tmp_path / "test.mov"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=1280x720:r=60:d=16",
            "-c:v",
            "libx264",
            "-threads",
            "4",
            "-preset",
            "ultrafast",
            "-an",
            source,
        ],
        check=True,
    )
    register(client)
    # Run the real conversion without enqueueing ML work. Do not silently fall back.
    monkeypatch.setattr(site.app.state.jobs, "submit", lambda *args: None)
    with source.open("rb") as stream:
        uploaded = client.post("/api/matches", files={"file": ("sample.mov", stream)})
    mid = uploaded.json()["id"]
    folder = site.app.state.store.media / mid
    path = folder / "video.mp4"
    actual = media.transcode(folder, 16, lambda *args: None, path, accelerated=True)
    assert actual == pytest.approx(16)
    with site.app.state.store.connect(write=True) as db:
        db.execute("UPDATE matches SET status='draft' WHERE id=?", (mid,))
    url = f"/api/matches/{mid}"
    for suffix in ("/video", "/clip?start=14&end=16"):
        part = client.get(url + suffix, headers={"Range": "bytes=0-63", "Accept-Encoding": "gzip"})
        assert part.status_code == 206 and len(part.content) == 64
        assert part.headers["content-range"].startswith("bytes 0-63/")
        assert "content-encoding" not in part.headers
    assert client.delete(url).status_code == 200 and not folder.exists()


@pytest.mark.parametrize("public_dir", ["out", "public"])
def test_storage_cannot_be_served_as_frontend_assets(tmp_path, monkeypatch, public_dir):
    web = tmp_path / "web"
    exposed = web / public_dir / "video-assets"
    monkeypatch.setattr(site, "WEB", web / "out")
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(exposed))
    with pytest.raises(RuntimeError, match="outside published files"), TestClient(site.app):
        pytest.fail("The server should not start with user data in a public directory")
    assert not exposed.exists()
