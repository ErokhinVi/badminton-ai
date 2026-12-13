"""Local uploads only. No account data, recordings or model jobs are needed."""

import asyncio
import errno
import hashlib
import struct
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from server import media, resumable
from server.app import app
from server.jobs import Jobs

ACCOUNT = {"email": "upload@example.invalid", "password": "temporary-password"}
API = "/api/uploads"


@pytest.fixture
def submissions(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(tmp_path / "Данные"))
    monkeypatch.setattr(Jobs, "submit", lambda self, mid, status: calls.append((mid, status)))
    return calls


@pytest.fixture
def client(submissions):
    with TestClient(app) as c:
        assert c.post("/api/register", json=ACCOUNT).status_code == 200
        yield c


def sha(data):
    return hashlib.sha256(data).hexdigest()


def start(c, data):
    r = c.post(API, json={"size": len(data), "name": "Игра.MOV", "fingerprint": sha(data)})
    assert r.status_code == 200, r.text
    return API + "/" + r.json()["id"]


def put(c, url, data, offset=0, digest=None):
    headers = {"Content-Type": "application/octet-stream", "X-Chunk-SHA256": digest or sha(data)}
    return c.put(url, params={"offset": offset}, content=data, headers=headers)


def partial(url):
    return app.state.store.path / "uploads" / (url.rsplit("/", 1)[1] + ".part")


def test_real_mov_chunks_and_idempotent_finish(client, submissions, tmp_path):
    movie = tmp_path / "video.mov"
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x240:r=24:d=1",
            "-c:v",
            "mpeg4",
            movie,
        ],
        check=True,
    )
    # A legitimate empty MOV atom keeps the test fast while exercising a full 8 MiB PUT.
    size = 8 << 20
    data = movie.read_bytes() + struct.pack(">I4s", size, b"free") + bytes(size - 8)
    url = start(client, data)
    first = data[:size]
    r = put(client, url, first)
    assert r.status_code == 200
    assert r.json() == {
        "id": url.split("/")[-1],
        "size": len(data),
        "chunkSize": size,
        "offset": size,
        "hashes": [sha(first)],
        "matchId": None,
    }
    assert start(client, data) == url
    assert put(client, url, first).json() == r.json()
    assert client.post(url + "/finish").status_code == 409
    r = put(client, url, data[size:], size)
    assert r.json()["offset"] == len(data)
    assert r.json()["hashes"] == [sha(first), sha(data[size:])]
    done = client.post(url + "/finish")
    assert done.status_code == 200, done.text
    match = done.json()
    mid = match["id"]
    assert match["duration"] == 1 and match["status"] == "preparing"
    assert client.get(url).json()["matchId"] == mid
    assert client.post(url + "/finish").json() == match
    assert client.get("/api/matches").json() == [match]
    assert submissions == [(mid, "preparing")]
    assert not partial(url).exists()
    assert (app.state.store.media / mid / "original").read_bytes() == data
    assert client.delete(url).status_code == 409
    assert client.delete("/api/matches/" + mid).status_code == 200
    assert client.get(url).status_code == 404


def test_restart_trims_tail_and_recovers_uncommitted_rename(submissions, monkeypatch):
    monkeypatch.setattr(resumable, "CHUNK_SIZE", 4)
    monkeypatch.setattr(media, "duration", lambda path: 3)
    data = b"abcdefghij"
    with TestClient(app) as c:
        assert c.post("/api/register", json=ACCOUNT).status_code == 200
        url = start(c, data)
        assert put(c, url, data[:4]).status_code == 200
        part = partial(url)
    with part.open("ab") as out:
        out.write(b"uncommitted")
    with TestClient(app) as c:
        assert c.post("/api/login", json=ACCOUNT).status_code == 200
        assert c.get(url).json()["offset"] == 4 and part.read_bytes() == data[:4]
        assert put(c, url, data[4:8], 4).status_code == 200
        assert put(c, url, data[8:], 8).status_code == 200
        folder = app.state.store.media / part.stem
    folder.mkdir()
    part.replace(folder / "original")
    with TestClient(app) as c:
        assert c.post("/api/login", json=ACCOUNT).status_code == 200
        assert part.read_bytes() == data
        assert c.post(url + "/finish").status_code == 200
        assert submissions == [(part.stem, "preparing")]


def test_bad_chunk_and_boundary_validation(client, monkeypatch):
    info = {"size": 6, "name": "file.mp4", "fingerprint": sha(b"abcdef")}
    for fields, expected in [
        ({"size": 0}, 422),
        ({"size": True}, 422),
        ({"size": (4 << 30) + 1}, 413),
        ({"name": "game.mp4.pdf"}, 422),
        ({"fingerprint": "broken"}, 422),
    ]:
        assert client.post(API, json={**info, **fields}).status_code == expected
    monkeypatch.setattr(resumable, "CHUNK_SIZE", 4)
    url = start(client, b"abcdef")
    assert put(client, url, b"12345").status_code == 413
    assert put(client, url, b"abc").status_code == 422
    assert put(client, url, b"abcd", digest=sha(b"abcd!")).status_code == 422
    assert put(client, url, b"abcd", digest="bad").status_code == 422
    assert put(client, url, b"ef", 4).status_code == 409
    assert put(client, url, b"abcd", -1).status_code == 422
    assert client.get(url).json()["offset"] == 0 and not partial(url).exists()
    assert put(client, url, b"abcd").status_code == 200
    assert put(client, url, b"xyzw").status_code == 409
    assert put(client, url, b"cdef", 2).status_code == 409
    assert put(client, url, b"efg", 4).status_code == 413
    assert partial(url).read_bytes() == b"abcd"


def test_disconnect_mid_block_keeps_last_acknowledged_offset(client, monkeypatch):
    monkeypatch.setattr(resumable, "CHUNK_SIZE", 4)
    url = start(client, b"abcdefgh")
    assert put(client, url, b"abcd").status_code == 200
    cookie = client.build_request("GET", url).headers["cookie"].encode()
    scope = {
        "type": "http",
        "method": "PUT",
        "path": url,
        "query_string": b"offset=4",
        "scheme": "http",
        "http_version": "1.1",
        "headers": [
            (b"host", b"testserver"),
            (b"cookie", cookie),
            (b"content-length", b"4"),
            (b"x-chunk-sha256", sha(b"efgh").encode()),
        ],
    }
    incoming = iter(
        [
            {"type": "http.request", "body": b"ef", "more_body": True},
            {"type": "http.disconnect"},
        ]
    )
    replies = []

    async def receive():
        return next(incoming)

    async def send(event):
        replies.append(event)

    asyncio.run(app(scope, receive, send))
    assert replies[0]["status"] == 400
    assert client.get(url).json()["offset"] == 4 and partial(url).read_bytes() == b"abcd"
    assert put(client, url, b"efgh", 4).json()["offset"] == 8


def test_corrupt_or_lost_bytes_rewind_to_last_good_block(client, submissions, monkeypatch):
    monkeypatch.setattr(resumable, "CHUNK_SIZE", 4)
    monkeypatch.setattr(media, "duration", lambda path: 3)
    url = start(client, b"abcdefghij")
    for offset, chunk in enumerate([b"abcd", b"efgh", b"ij"]):
        assert put(client, url, chunk, offset * 4).status_code == 200
    part = partial(url)
    part.write_bytes(b"abcdEfghij")
    assert client.post(url + "/finish").status_code == 409
    assert not submissions and part.read_bytes() == b"abcd"
    assert client.get(url).json()["hashes"] == [sha(b"abcd")]
    assert put(client, url, b"efgh", 4).status_code == 200
    part.write_bytes(b"abcdef")
    assert client.get(url).json()["offset"] == 4
    assert put(client, url, b"efgh", 4).status_code == 200
    assert put(client, url, b"ij", 8).status_code == 200
    assert client.post(url + "/finish").status_code == 200
    assert len(submissions) == 1


def test_same_user_concurrent_start_put_finish(client, monkeypatch, submissions):
    monkeypatch.setattr(media, "duration", lambda path: 3)
    with ThreadPoolExecutor(2) as pool:
        url, second = pool.map(lambda _: start(client, b"one"), range(2))
        assert url == second
        writes = list(pool.map(lambda data: put(client, url, data), [b"one", b"two"]))
        assert sorted(r.status_code for r in writes) == [200, 409]
        accepted = partial(url).read_bytes()
        assert all(r.status_code == 200 for r in pool.map(lambda _: put(client, url, accepted), range(2)))
        first, retry = pool.map(lambda _: client.post(url + "/finish"), range(2))
        assert first.status_code == retry.status_code == 200
        assert first.json() == retry.json()
        assert submissions == [(first.json()["id"], "preparing")]


def test_owner_isolation_quotas_and_account_deletion(client, monkeypatch):
    url = start(client, b"abc")
    assert put(client, url, b"abc").status_code == 200
    assert client.post("/api/logout").status_code == 200
    assert client.get(API).status_code == 401
    assert client.get(url).status_code == 401
    assert client.post("/api/register", json=dict(ACCOUNT, email="other@example.invalid")).status_code == 200
    assert client.get(API).json() == []
    assert client.get(url).status_code == 404
    assert put(client, url, b"abc").status_code == 404
    assert client.post(url + "/finish").status_code == 404
    assert client.delete(url).status_code == 404
    other = start(client, b"abc")
    assert url != other
    assert put(client, other, b"abc").status_code == 200
    more = [start(client, blob) for blob in (b"d", b"e")]
    blocked = {"size": 1, "name": "game.mov", "fingerprint": sha(b"f")}
    assert client.post(API, json=blocked).status_code == 429
    assert start(client, b"abc") == other
    assert client.delete(more[0]).status_code == 200
    monkeypatch.setattr(resumable, "MAX_PENDING", 3)
    assert client.post(API, json=blocked).status_code == 429
    assert client.delete("/api/me").status_code == 200
    assert not partial(other).exists() and partial(url).read_bytes() == b"abc"
    assert client.post("/api/login", json=ACCOUNT).status_code == 200
    assert client.delete(url).status_code == 200 and not partial(url).exists()
    assert client.get(url).status_code == 404


def test_list_only_active_summaries_newest_first(client, monkeypatch):
    monkeypatch.setattr(media, "duration", lambda path: 3)
    monkeypatch.setattr(resumable, "CHUNK_SIZE", 4)
    done = start(client, b"done")
    assert put(client, done, b"done").status_code == 200
    assert client.post(done + "/finish").status_code == 200
    first = start(client, b"abcdEF")
    second = start(client, b"second")
    old = start(client, b"old")
    now = int(time.time())
    with app.state.store.connect(write=True) as db:
        db.execute("UPDATE uploads SET updated=?", (now - 100,))
        db.execute("UPDATE uploads SET updated=0 WHERE id=?", (partial(old).stem,))
    assert put(client, first, b"abcd").status_code == 200
    response = client.get(API)
    assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
    latest, earlier = response.json()
    assert now <= latest["updated"] <= int(time.time())
    assert latest == {"id": partial(first).stem, "size": 6, "offset": 4, "updated": latest["updated"]}
    assert earlier == {"id": partial(second).stem, "size": 6, "offset": 0, "updated": now - 100}
    assert client.delete(first).status_code == 200 and client.get(API).json() == [earlier]


def test_expiry_removes_pending_data_and_preserves_completed_match(client, monkeypatch):
    monkeypatch.setattr(media, "duration", lambda path: 3)
    pending = start(client, b"abc")
    done = start(client, b"def")
    assert put(client, pending, b"abc").status_code == 200
    assert put(client, done, b"def").status_code == 200
    match = client.post(done + "/finish").json()
    with app.state.store.connect(write=True) as db:
        db.execute("UPDATE uploads SET updated=0")
    assert client.get(pending).status_code == 404
    assert start(client, b"abc") != pending
    assert not partial(pending).exists()
    assert client.get(done).status_code == 404
    assert client.get("/api/matches").json() == [match]


def test_sweep_retries_locked_windows_file_without_touching_pending_upload(client, monkeypatch):
    keep = start(client, b"keep")
    drop = start(client, b"drop")
    assert put(client, keep, b"keep").status_code == 200
    assert put(client, drop, b"drop").status_code == 200

    def locked(*args, **kwargs):
        raise PermissionError

    with monkeypatch.context() as m:
        m.setattr(type(partial(drop)), "unlink", locked)
        assert client.delete(drop).status_code == 200
        assert partial(drop).is_file()
    resumable._expire(app.state.store, sweep=True)
    assert partial(keep).read_bytes() == b"keep" and not partial(drop).exists()


def test_disk_failure_keeps_acknowledged_offset(client, monkeypatch):
    def full(*args):
        raise OSError(errno.ENOSPC, "private data")

    url = start(client, b"abc")
    with monkeypatch.context() as m:
        m.setattr(resumable.os, "fsync", full)
        r = put(client, url, b"abc")
        assert r.status_code == 507 and "private data" not in r.text
    assert client.get(url).json()["offset"] == 0
    assert put(client, url, b"abc").json()["offset"] == 3


def test_unwritten_bytes_admission_and_space_recheck(client, monkeypatch):
    free = SimpleNamespace(free=media.DISK_RESERVE + 5)
    monkeypatch.setattr(media.shutil, "disk_usage", lambda folder: free)
    url = start(client, b"abc")
    blocked = {"size": 3, "name": "game.mov", "fingerprint": sha(b"def")}
    assert client.post(API, json=blocked).status_code == 507
    free.free -= 3
    assert put(client, url, b"abc").status_code == 507
    assert client.get(url).json()["offset"] == 0
    free.free += 3
    assert put(client, url, b"abc").status_code == 200
    assert client.delete(url).status_code == 200
    assert client.post(API, json=blocked).status_code == 200


def test_unavailable_probe_retry_and_invalid_video_release(client, monkeypatch, submissions):
    url = start(client, b"abc")
    assert put(client, url, b"abc").status_code == 200

    def unavailable(path):
        raise HTTPException(503, "ffprobe")

    with monkeypatch.context() as m:
        m.setattr(media, "duration", unavailable)
        assert client.post(url + "/finish").status_code == 503
    assert client.get(url).json()["offset"] == 3
    assert client.post(url + "/finish").status_code == 422
    assert client.get(url).status_code == 404 and not partial(url).exists()
    assert not submissions


def test_cancel_during_verification(client, monkeypatch, submissions):
    entered, release = Event(), Event()

    def wait_for_cancel(path):
        with path.open("rb"):
            entered.set()
            assert release.wait(5)
        return 3

    monkeypatch.setattr(media, "duration", wait_for_cancel)
    url = start(client, b"abc")
    assert put(client, url, b"abc").status_code == 200
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(client.post, url + "/finish")
        try:
            assert entered.wait(5)
            assert client.delete(url).status_code == 200
        finally:
            release.set()
        assert future.result().status_code == 404
    assert client.get("/api/matches").json() == []
    assert not submissions and not partial(url).exists()


def test_reuse_needs_opt_in_and_verified_owner_and_never_redirects_errors(client, submissions, monkeypatch):
    monkeypatch.setattr(media, "duration", lambda path: 3)
    data = b"training"
    url = start(client, data)
    assert put(client, url, data).status_code == 200
    match = client.post(url + "/finish").json()
    body = {"size": len(data), "name": "same.mov", "fingerprint": sha(data), "reuse": True}
    check = client.post(API, json=body).json()
    assert check["matchId"] == match["id"]
    assert check["hashes"] == [sha(data)]
    assert client.post(url + "/finish").json() == match
    assert submissions == [(match["id"], "preparing")]
    assert client.get(API).json() == []
    assert client.post("/api/logout").status_code == 200
    assert (
        client.post("/api/register", json=dict(ACCOUNT, email="separate@example.invalid")).status_code == 200
    )
    other = client.post(API, json=body).json()
    assert other["matchId"] is None and not other["hashes"]
    assert client.post("/api/logout").status_code == 200
    assert client.post("/api/login", json=ACCOUNT).status_code == 200
    fresh = client.post(API, json={**body, "reuse": False}).json()
    assert fresh["matchId"] is None and fresh["id"] != match["id"]
    assert client.delete(API + "/" + fresh["id"]).status_code == 200
    with app.state.store.connect(write=True) as db:
        db.execute("UPDATE matches SET status='error' WHERE id=?", (match["id"],))
    assert client.post(API, json=body).json()["matchId"] is None


def test_reuse_expires_without_deleting_the_match(client, monkeypatch):
    monkeypatch.setattr(media, "duration", lambda path: 3)
    url = start(client, b"data")
    assert put(client, url, b"data").status_code == 200
    match = client.post(url + "/finish").json()
    with app.state.store.connect(write=True) as db:
        db.execute("UPDATE uploads SET updated=0")
    result = client.post(
        API, json={"size": 4, "name": "duo.mov", "fingerprint": sha(b"data"), "reuse": True}
    ).json()
    assert result["matchId"] is None
    assert client.get("/api/matches").json() == [match]
