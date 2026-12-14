"""Integration tests with real SQLite, multipart, ffmpeg and background threads.

Replace only the GPU entry points for deterministic offline tests.
"""

import json
import subprocess
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import analysis, media
from server.app import app
from server.auth import COOKIE, digest

ACCOUNT = {"email": "User@Example.com", "password": "a9vB3Q4_hx"}
SETUP = {
    "title": "Субботняя тренировка",
    "date": "2026-03-21",
    "at": 0.5,
    "corners": [[0.35, 0.2], [0.65, 0.2], [1.1, 0.9], [-0.9, 0.9]],
    "players": [[0.4, 0.25], [0.7, 0.8]],
    "me": 1,
    "opponents": ["Ирина"],
}


@pytest.fixture
def db_path(tmp_path, monkeypatch):
    root = tmp_path / "Данные матчей"
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(root))
    return root


def fake_location(path, progress):
    progress(0.5)
    return {
        "at": 0.5,
        "players": [[0.38, 0.4], [0.61, 0.43], [0.25, 0.75], [0.67, 0.75]],
        "corners": SETUP["corners"],
    }


def fast_report(path, config, progress):
    progress(0.5, "Разбор")
    data = {
        "rallies": [
            {"start": 0.2, "end": 0.8, "game": 1, "win": None, "hits": None, "serve": None, "mine": None}
        ],
        "players": [[0.4, 2, 0.25, 0.75, 0.15, 0.93, 0.8], [0.4, 3, 0.67, 0.75, 0.69, 0.9, 0.72]]
        if config["players"]
        else [],
        "shuttle": [],
        "events": [],
        "me": config["me"],
        "mate": config.get("mate"),
    }
    data["summary"] = analysis.summarize(data)
    return data


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.setattr(analysis, "calibrate", fake_location, raising=False)
    monkeypatch.setattr(analysis, "analyze", fast_report)


@pytest.fixture
def client(db_path):
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def mov(tmp_path_factory):
    file = tmp_path_factory.mktemp("testvideo") / "source.mov"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x240:r=60:d=2",
            "-c:v",
            "mpeg4",
            "-an",
            file,
        ],
        check=True,
    )
    return file.read_bytes()


def register(client):
    response = client.post("/api/register", json=ACCOUNT)
    assert response.status_code == 200
    return response


def wait_for(client, url, status):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        match = client.get(url).json()
        if match["status"] == status:
            return match
        if match["status"] == "error":
            pytest.fail(str(match))
        time.sleep(0.03)
    pytest.fail(f"{url} did not reach {status}: {match}")


def upload(client, mov):
    response = client.post("/api/matches", files={"file": ("игра.MOV", mov)})
    assert response.json()["status"] == "preparing"
    url = "/api/matches/" + response.json()["id"]
    assert wait_for(client, url, "ready")["duration"] == 2
    return url


def test_hardware_fallback(monkeypatch, tmp_path):
    attempts = []

    def fail_gpu(folder, seconds, progress, dest, accelerated):
        attempts.append(accelerated)
        if accelerated:
            raise media.HTTPException(422, "NVENC unavailable")
        return seconds

    monkeypatch.delenv("BADMINTON_NVENC", raising=False)
    monkeypatch.setattr(media, "transcode", fail_gpu)
    assert media.prepare(tmp_path, 120, lambda *_: None) == 120
    assert attempts == [True, False]


def test_accounts_cookies_and_profile(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/session").json() is False
    request = client.post("/api/register", json=ACCOUNT, headers={"Origin": "https://example.net"})
    assert request.status_code == 403
    short = client.post("/api/register", json=dict(ACCOUNT, password="1234"))
    assert short.status_code == 422 and "1234" not in short.text
    response = register(client)
    assert client.get("/api/session").json() is True
    assert response.json()["email"] == "user@example.com"
    assert not response.json()["consent"]
    assert "HttpOnly" in response.headers["set-cookie"]
    assert "SameSite=strict" in response.headers["set-cookie"]
    token = response.cookies[COOKIE]
    with app.state.store.connect() as db:
        assert db.execute("SELECT digest FROM sessions").fetchone()[0] == digest(token)
        assert ACCOUNT["password"] not in db.execute("SELECT password FROM users").fetchone()[0]
    assert client.post("/api/register", json=ACCOUNT).status_code == 409
    assert client.patch("/api/me", json={"photo": "http://example.com"}).status_code == 422
    response = client.patch("/api/me", json={"name": "Аня", "consent": True, "level": 3})
    assert response.json()["name"] == "Аня" and response.json()["consent"] is True
    assert client.post("/api/logout").status_code == 200
    assert client.get("/api/me", headers={"cookie": f"{COOKIE}={token}"}).status_code == 401
    assert client.post("/api/login", json=dict(ACCOUNT, password="wrong-password")).status_code == 401
    assert client.post("/api/login", json=ACCOUNT).json() == response.json()
    assert client.delete("/api/me").status_code == 200
    assert client.post("/api/login", json=ACCOUNT).status_code == 401


def test_upload_rejects_bad_files_and_cleans_up(client, mov, db_path, monkeypatch):
    assert client.post("/api/matches", files={"file": ("x.mp4", mov)}).status_code == 401
    register(client)
    for fields in [
        {"file": ("x.mp4", b"not a video")},
        {"file": ("x.txt", mov)},
        {"other": ("x.mp4", mov)},
        {"file": ("x.mov", b"")},
        {"file": ("x.mov", mov), "extra": ("y.mov", mov)},
    ]:
        response = client.post("/api/matches", files=fields)
        assert response.status_code == 422 and isinstance(response.json()["detail"], str)
    response = client.post("/api/matches", content=b"a", headers={"Content-Length": str(media.MAX_BODY + 1)})
    assert response.status_code == 413
    monkeypatch.setattr(media, "MAX_BYTES", len(mov) - 1)
    assert client.post("/api/matches", files={"file": ("x.mov", mov)}).status_code == 413
    assert client.get("/api/matches").json() == []
    assert not list((db_path / "media").iterdir())


def test_media_range_permissions_and_public_clip(client, mov, db_path):
    register(client)
    url = upload(client, mov)
    folder = db_path / "media" / url.split("/")[-1]
    meta = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-of",
            "json",
            "-show_entries",
            "stream=codec_name,avg_frame_rate,pix_fmt",
            folder / "video.mp4",
        ]
    )
    assert json.loads(meta)["streams"] == [
        {"codec_name": "h264", "avg_frame_rate": "30/1", "pix_fmt": "yuv420p"}
    ]
    video = client.get(url + "/video")
    assert video.headers["accept-ranges"] == "bytes"
    assert client.head(url + "/video").content == b""
    chunk = client.get(url + "/video", headers={"Range": "bytes=17-71"})
    assert chunk.status_code == 206 and chunk.content == video.content[17:72]
    invalid = client.get(url + "/video", headers={"Range": "bytes=999999999-"})
    assert invalid.status_code == 416 and invalid.json()["detail"]
    assert invalid.headers["content-range"] == f"bytes */{len(video.content)}"
    poster = client.get(url + "/frame")
    assert poster.content.startswith(b"\xff\xd8")
    assert client.get(url + "/frame?at=0.7").content != poster.content
    assert client.get(url + "/frame?at=2").status_code == 200
    assert client.get(url + "/frame?at=nan").status_code == 422
    assert client.get(url + "/clip?start=1&end=0.2").status_code == 422
    assert client.get(url + "/clip?start=0.2&end=1").status_code == 200
    assert client.get(url + "/clip?start=0.2&end=1", headers={"Range": "bytes=999999999-"}).status_code == 416
    assert not list(folder.glob("clip-*"))
    bounds = {"start": 0.3, "end": 1.5}
    old = client.post(url + "/share", json=bounds).json()["url"]
    share = client.post(url + "/share", json=bounds).json()["url"]
    assert client.get(url).json()["shared"] == 1
    client.post("/api/logout")
    assert client.get(old).status_code == 404
    shared = client.get(share)
    assert shared.status_code == 200 and shared.headers["cache-control"].endswith("no-store")
    (db_path / "export.mp4").write_bytes(shared.content)
    assert media.duration(db_path / "export.mp4") == pytest.approx(1.2)
    assert client.get(url + "/video").status_code == 401
    client.post("/api/register", json=dict(ACCOUNT, email="other@example.org"))
    assert client.get("/api/matches").json() == []
    for suffix in ("", "/video", "/frame", "/detect", "/clip?start=0&end=1"):
        assert client.get(url + suffix).status_code == 404
    assert client.post(url + "/share", json=bounds).status_code == 404
    assert client.post(url + "/analyze", json=SETUP).status_code == 404
    assert client.patch(url + "/rallies", json={"rallies": []}).status_code == 404
    assert client.delete(url + "/share").status_code == 404
    assert client.delete(url).status_code == 404
    client.post("/api/login", json=ACCOUNT)
    assert client.delete(url + "/share").status_code == 200
    assert client.get(url).json()["shared"] == 0
    assert client.get(share).status_code == 404
    assert client.delete("/api/me").status_code == 200
    assert not folder.exists()


def analysis_result(path, config, progress):
    assert Path(path).exists() and config["me"] == 1
    progress(0.75, "Проверка")
    data = {"rallies": [], "players": [[0.5, 1, 0.3, 0.3, 0.2, 0.1, 1]], "me": 1}
    data["summary"] = analysis.summarize(data)
    return data


def test_analysis_retry_detection_and_edits(client, mov, monkeypatch):
    register(client)
    url = upload(client, mov)
    original = client.get(url).json()
    monkeypatch.setattr(analysis, "detect", lambda path, at: {"at": at})
    assert client.get(url + "/detect?at=0.505").json()["at"] == 0.5
    for changes in (
        {"me": 2},
        {"at": 5},
        {"players": [[0, 0], [1.1, 1]]},
        {"corners": []},
        {"corners": SETUP["corners"][::-1]},
        {"corners": [[0, 0], [1, 1], [1, 0], [0, 1]]},
    ):
        assert client.post(url + "/analyze", json=dict(SETUP, **changes)).status_code == 422

    def broken(*args):
        raise RuntimeError("sensitive path")

    monkeypatch.setattr(analysis, "analyze", broken)
    assert client.post(url + "/analyze", json=SETUP).json()["status"] == "queued"
    restored = wait_for(client, url, "ready")
    assert restored["error"] and "sensitive path" not in restored["error"]
    assert restored == dict(original, error=restored["error"])
    monkeypatch.setattr(analysis, "analyze", analysis_result)
    assert client.post(url + "/analyze", json=SETUP).json()["status"] == "queued"
    ready = wait_for(client, url, "ready")
    assert ready["progress"] == 1 and ready["summary"]["count"] == 0 and not ready["error"]
    row = {"start": 0.1, "end": 1, "win": True, "hits": 8, "game": 1}
    rev = ready["report"]["revision"]
    assert client.patch(url + "/rallies", json={"rallies": [row, row], "revision": rev}).status_code == 422
    payload = {"rallies": [row], "revision": rev}
    result = client.patch(url + "/rallies", json=payload).json()
    assert client.patch(url + "/rallies", json=payload).status_code == 409
    assert result["report"]["summary"]["visits"][0] == 1
    summary = client.get("/api/matches").json()[0]["summary"]
    assert summary["won"] == 1 and summary["avg"] == 8
    assert client.get(url).json()["report"] == result["report"]
    payload["revision"] = result["report"]["revision"]
    row["autoHits"] = True
    assert client.patch(url + "/rallies", json=payload).json()["summary"]["avg"] is None


def edit_game(client, url, rows):
    revision = client.get(url).json()["report"]["revision"]
    response = client.patch(url + "/rallies", json={"revision": revision, "rallies": rows})
    assert response.status_code == 200
    result = response.json()
    assert result["report"]["edited"] is True
    assert result["revision"] == result["report"]["revision"] != revision
    assert client.get("/api/matches").json()[0]["revision"] == result["revision"]
    return result


def test_reanalysis_keeps_manual_results_and_updates_only_auto_hits(client, mov, monkeypatch):
    register(client)
    url = upload(client, mov)
    initial = client.get(url).json()
    rows = [
        {
            "start": 0.1,
            "end": 0.8,
            "game": 1,
            "win": False,
            "mine": True,
            "serve": False,
            "hits": 7,
            "autoHits": False,
        },
        {
            "start": 0.8,
            "end": 1.5,
            "game": 2,
            "win": True,
            "mine": False,
            "serve": True,
            "hits": None,
            "autoHits": True,
        },
    ]
    edited = edit_game(client, url, rows)
    for fields in ({}, {"revision": None}, {"revision": ""}, {"revision": initial["revision"]}):
        assert client.post(url + "/analyze", json=dict(SETUP, **fields)).status_code == 409
    assert client.get(url).json() == edited

    def recalibrate(path, config, progress):
        assert "revision" not in config
        fresh = analysis_result(path, config, progress)
        fresh["events"] = [[0.1, 0], [0.8, 0], [1.1, 1], [1.5, 0]]
        return fresh

    monkeypatch.setattr(analysis, "analyze", recalibrate)
    payload = dict(SETUP, revision=edited["revision"])
    assert client.post(url + "/analyze", json=payload).status_code == 200
    current = wait_for(client, url, "ready")
    report = current["report"]
    assert "revision" not in current["config"]
    assert report["edited"] and report["rallies"] == [rows[0], dict(rows[1], hits=2)]
    assert report["events"][-1] == [1.5, 0] and report["me"] == SETUP["me"]
    assert current["summary"] == analysis.summarize(report)
    assert current["summary"]["scores"] == [{"game": 1, "score": [0, 1]}, {"game": 2, "score": [1, 0]}]
    assert client.get("/api/matches").json()[0]["revision"] == report["revision"] != edited["revision"]
    assert client.post(url + "/analyze", json=payload).status_code == 409
    assert client.patch(url + "/settings", json={"revision": edited["revision"], "me": 0}).status_code == 409
    with app.state.store.connect() as db:
        assert db.execute("SELECT auto_key FROM matches").fetchone()[0] is None
        assert not db.execute("SELECT 1 FROM reanalysis").fetchone()


def test_reanalysis_failure_restores_edited_match_without_exposing_old_data(client, mov, monkeypatch):
    register(client)
    url = upload(client, mov)
    before = edit_game(client, url, [{"start": 0.3, "end": 1.2, "game": 1, "win": True}])
    started, release = threading.Event(), threading.Event()

    def blocked(*args):
        started.set()
        release.wait(5)
        raise RuntimeError("private path")

    monkeypatch.setattr(analysis, "analyze", blocked)
    try:
        payload = dict(SETUP, revision=before["revision"])
        queued = client.post(url + "/analyze", json=payload).json()
        assert queued["status"] == "queued" and queued["summary"] is queued["revision"] is None
        assert started.wait(5)
        active = client.get(url).json()
        assert active["status"] == "processing" and active["title"] == SETUP["title"]
        assert active["summary"] is active["report"] is active["revision"] is None
        listing = client.get("/api/matches").json()[0]
        assert listing["summary"] is listing["revision"] is None
        assert client.get(url + "/advice").status_code == 409
        assert (
            client.patch(url + "/settings", json={"revision": before["revision"], "me": 0}).status_code == 409
        )
        assert client.patch(url + "/rallies", json={"rallies": []}).status_code == 409
    finally:
        release.set()
    restored = wait_for(client, url, "ready")
    assert restored["error"] and "private path" not in restored["error"]
    assert restored == dict(before, error=restored["error"])
    with app.state.store.connect() as db:
        assert not db.execute("SELECT 1 FROM reanalysis").fetchone()


def test_reanalysis_refused_by_stopping_worker_restores_ready_match(client, mov, monkeypatch):
    register(client)
    url = upload(client, mov)
    previous = edit_game(client, url, [])

    def reject(*args):
        raise RuntimeError("executor shutdown")

    monkeypatch.setattr(app.state.jobs, "submit", reject)
    response = client.post(url + "/analyze", json=dict(SETUP, revision=previous["revision"]))
    assert response.status_code == 503
    result = client.get(url).json()
    assert result["error"] and result == dict(previous, error=result["error"])


def test_reanalysis_preserves_all_deletions_across_restart_and_bypasses_cache(db_path, mov, monkeypatch):
    with TestClient(app) as client:
        register(client)
        token = client.cookies[COOKIE]
        url = upload(client, mov)
        before = edit_game(client, url, [])
        # A fresh upload must run inference and yield automatic windows.
        other = upload(client, mov)
        assert client.get(other).json()["summary"]["count"] == 1
        monkeypatch.setattr(app.state.jobs, "submit", lambda *args: None)
        assert client.post(url + "/analyze", json=dict(SETUP, revision=before["revision"])).status_code == 200
    with TestClient(app) as client:
        client.cookies.set(COOKIE, token)
        result = wait_for(client, url, "ready")
        assert result["report"]["edited"] and result["report"]["rallies"] == []
        assert result["summary"]["count"] == 0 and result["revision"] != before["revision"]


def test_legacy_revision_upgrade_and_manual_loss(db_path, mov, monkeypatch):
    with TestClient(app) as client:
        register(client)
        token = client.cookies[COOKIE]
        url = upload(client, mov)
        report = client.get(url).json()["report"]
        report.pop("revision")
        report["rallies"][0].update(win=False, mine=False, serve=False, hits=5)
        with app.state.store.connect(write=True) as db:
            db.execute("UPDATE matches SET report=?", (json.dumps(report),))
            db.execute(
                "INSERT INTO matches(id,owner,title,date,status,stage,report) "
                "SELECT 'old',id,'Old','2026-01-01','ready','done',? FROM users",
                (json.dumps({"rallies": [], "revision": "old-revision"}),),
            )
            db.execute("ALTER TABLE matches DROP COLUMN revision")
    with TestClient(app) as client:
        client.cookies.set(COOKIE, token)
        current = client.get(url).json()
        rev = current["report"]["revision"]
        revisions = {m["id"]: m["revision"] for m in client.get("/api/matches").json()}
        assert rev == current["revision"] == revisions[current["id"]]
        assert revisions["old"] == "old-revision"
        with app.state.store.connect() as db:
            assert db.execute("SELECT auto_key FROM matches").fetchone()[0] is None
        assert client.post(url + "/analyze", json=SETUP).status_code == 409
        monkeypatch.setattr(analysis, "analyze", analysis_result)
        assert client.post(url + "/analyze", json=dict(SETUP, revision=rev)).status_code == 200
        result = wait_for(client, url, "ready")
        assert result["report"]["edited"] and result["report"]["rallies"] == report["rallies"]
        assert result["summary"]["scores"] == [{"game": 1, "score": [0, 1]}]


@pytest.mark.parametrize("file_gone", [False, True])
def test_removing_active_job(client, mov, monkeypatch, db_path, caplog, file_gone):
    register(client)
    url = upload(client, mov)
    started, release = threading.Event(), threading.Event()

    def blocked(path, config, progress):
        progress(0.5, "В работе")
        started.set()
        release.wait(5)
        if file_gone:
            raise FileNotFoundError(path)
        progress(1, "Завершение")

    monkeypatch.setattr(analysis, "analyze", blocked)
    try:
        client.post(url + "/analyze", json=SETUP)
        assert started.wait(5)
        assert client.get(url).json()["progress"] == 0.5
        assert client.post(url + "/analyze", json=SETUP).status_code == 409
        assert client.delete(url).status_code == 200
    finally:
        release.set()
    app.state.jobs.analyses.submit(lambda: None).result(timeout=5)
    assert "Job failed for match" not in caplog.text
    assert client.get(url).status_code == 404
    assert not list((db_path / "media").iterdir())
    with app.state.store.connect() as db:
        assert not db.execute("SELECT 1 FROM reanalysis").fetchone()


def test_restart_recovers_incomplete_jobs(db_path, mov, monkeypatch):
    with TestClient(app) as client:
        register(client)
        token = client.cookies[COOKIE]
        monkeypatch.setattr(app.state.jobs, "submit", lambda *args: None)
        result = client.post("/api/matches", files={"file": ("x.mov", mov)}).json()
        url = "/api/matches/" + result["id"]
        assert result["status"] == "preparing"
    with TestClient(app) as client:
        client.cookies.set(COOKIE, token)
        wait_for(client, url, "ready")
        monkeypatch.setattr(analysis, "analyze", analysis_result)
        monkeypatch.setattr(app.state.jobs, "submit", lambda *args: None)
        client.post(url + "/analyze", json=SETUP)
        with app.state.store.connect(write=True) as db:
            db.execute("UPDATE matches SET status='processing'")
    with TestClient(app) as client:
        client.cookies.set(COOKIE, token)
        assert wait_for(client, url, "ready")["config"]["title"] == SETUP["title"]


def test_automatic_upload_and_identity(client, mov, monkeypatch):
    register(client)
    calls = []

    def run(*args):
        calls.append(True)
        return fast_report(*args)

    monkeypatch.setattr(analysis, "analyze", run)
    url = upload(client, mov)
    match = client.get(url).json()
    assert match["config"]["automatic"] and match["config"]["me"] is None
    assert match["report"]["me"] is None and not sum(match["summary"]["visits"])
    assert client.get(url + "/cover").content.startswith(b"\xff\xd8")
    rev = match["report"]["revision"]
    assert client.patch(url + "/settings", json={"me": 4, "revision": rev}).status_code == 422
    result = client.patch(url + "/settings", json={"me": 2, "title": "Матч", "revision": rev}).json()
    assert result["config"]["mate"] == 3 and result["report"]["mate"] == 3
    assert result["summary"]["side"] == 1 and result["summary"]["visits"][10] == 1
    assert result["report"]["revision"] != rev
    assert client.patch(url + "/settings", json={"me": 3, "revision": rev}).status_code == 409
    # Reuse inference for an exact copy, never the owner's selection or metadata.
    other = upload(client, mov)
    assert len(calls) == 1 and url != other
    meta = client.get(other).json()
    assert meta["report"]["me"] is None and meta["title"] != result["title"]
    assert meta["summary"]["side"] == 0 and meta["report"]["revision"] != rev
    copies = client.get("/api/matches").json()
    assert len(copies) == 2 and sum(c["repeated"] for c in copies) == 1
    assert meta["repeated"] == 1 and client.get(url).json()["repeated"] == 0
    assert not any("recording_key" in c or "auto_key" in c for c in copies)
    assert next(c for c in copies if not c["repeated"])["config"]["me"] == 2
    body = {
        "rallies": [dict(result["report"]["rallies"][0], win=True)],
        "revision": result["report"]["revision"],
    }
    short = client.patch(url + "/rallies?compact=true", json=body).json()
    assert "players" not in short["report"] and short["summary"]["won"] == 1
    assert client.get(url).json()["report"]["players"] == result["report"]["players"]
    assert client.get(other).json()["summary"]["won"] == 0
    copies = client.get("/api/matches").json()
    assert [c["summary"]["won"] for c in copies if not c["repeated"]] == [1]
    assert short["repeated"] == 0 and client.get(other).json()["repeated"] == 1
    client.post("/api/logout")
    client.post("/api/register", json=dict(ACCOUNT, email="other@example.org"))
    assert client.get(url + "/cover").status_code == 404
    assert client.patch(url + "/settings", json={"me": 0}).status_code == 404
    upload(client, mov)
    assert len(calls) == 2


def test_missing_court_yields_video_without_fake_geometry(client, mov, monkeypatch):
    register(client)
    monkeypatch.setattr(analysis, "calibrate", lambda *_: None)
    url = upload(client, mov)
    m = client.get(url).json()
    assert m["config"]["players"] == [] and m["config"]["corners"] == []
    assert not sum(m["summary"]["visits"]) and client.get(url + "/video").status_code == 200
    assert (
        client.patch(url + "/settings", json={"me": 0, "revision": m["report"]["revision"]}).status_code
        == 422
    )


def test_pick_player_while_tracking(client, mov, monkeypatch):
    register(client)
    started, release = threading.Event(), threading.Event()

    def block(*args):
        started.set()
        release.wait(5)
        return fast_report(*args)

    monkeypatch.setattr(analysis, "analyze", block)
    url = "/api/matches/" + client.post("/api/matches", files={"file": ("a.mov", mov)}).json()["id"]
    try:
        assert started.wait(5)
        m = client.get(url).json()
        assert len(m["config"]["players"]) == 4
        assert client.patch(url + "/settings", json={"me": 3}).status_code == 200
    finally:
        release.set()
    m = wait_for(client, url, "ready")
    assert m["report"]["me"] == 3 and m["report"]["mate"] == 2
    assert m["summary"]["visits"][11] == 1


def test_draft_upgrade_and_retry_after_failed_calibration(db_path, mov, monkeypatch):
    def fail(*args):
        raise RuntimeError("sensitive path")

    with TestClient(app) as client:
        register(client)
        token = client.cookies[COOKIE]
        url = upload(client, mov)
        with app.state.store.connect(write=True) as db:
            db.execute("UPDATE matches SET status='draft',config=NULL,report=NULL,summary=NULL")
    monkeypatch.setattr(analysis, "calibrate", fail)
    with TestClient(app) as client:
        client.cookies.set(COOKIE, token)
        assert "sensitive" not in wait_for(client, url, "error")["error"]
        monkeypatch.setattr(analysis, "calibrate", fake_location)
        assert client.post(url + "/retry").status_code == 200
        assert wait_for(client, url, "ready")["config"]["automatic"]
        assert client.post(url + "/retry").status_code == 409


def test_automatic_rescan_preserves_edits_and_reverts_unrecognized_court(client, mov, monkeypatch):
    register(client)
    url = upload(client, mov)
    assert client.post(url + "/analyze", json=SETUP).status_code == 200
    before = wait_for(client, url, "ready")
    assert len(before["config"]["players"]) == 2
    edited = edit_game(client, url, [{"start": 0.1, "end": 1.8, "win": True, "hits": 9, "game": 1}])
    stale = {"automatic": True, "revision": before["revision"]}
    assert client.post(url + "/analyze", json=stale).status_code == 409
    params = {"automatic": True, "revision": edited["revision"]}
    monkeypatch.setattr(analysis, "calibrate", lambda *_: None)
    assert client.post(url + "/analyze", json=params).status_code == 200
    restored = wait_for(client, url, "ready")
    assert restored["error"] and restored["report"] == edited["report"]
    assert restored["config"] == edited["config"]
    monkeypatch.setattr(analysis, "calibrate", fake_location)
    assert client.post(url + "/analyze", json=params).status_code == 200
    result = wait_for(client, url, "ready")
    assert result["revision"] != edited["revision"] and not result["error"]
    assert result["config"]["me"] is None and len(result["config"]["players"]) == 4
    assert result["config"]["opponents"] == edited["config"]["opponents"]
    assert result["report"]["rallies"] == edited["report"]["rallies"]
    assert result["title"] == edited["title"] and result["date"] == edited["date"]


def test_rescan_reuses_selection_on_a_different_reference_frame(client, mov, monkeypatch):
    register(client)

    def tracked(path, config, progress):
        result = fast_report(path, config, progress)
        result["players"] = [
            [1.2, i, *xy, 0.5, 0.25 if i < 2 else 0.75, 0.9] for i, xy in enumerate(config["players"])
        ]
        return result

    monkeypatch.setattr(analysis, "analyze", tracked)
    url = upload(client, mov)
    before = client.patch(
        url + "/settings", json={"me": 0, "mate": 1, "revision": client.get(url).json()["revision"]}
    ).json()
    markers = before["config"]["players"]
    monkeypatch.setattr(
        analysis,
        "calibrate",
        lambda *_: {"at": 1.2, "corners": SETUP["corners"], "players": [markers[i] for i in [1, 0, 3, 2]]},
    )
    params = {"automatic": True, "revision": before["revision"]}
    assert client.post(url + "/analyze", json=params).status_code == 200
    result = wait_for(client, url, "ready")
    assert result["config"]["at"] == 1.2
    assert result["report"]["me"] == 1 and result["report"]["mate"] == 0


def test_original_capture_time_uses_device_day_without_exposing_other_metadata(client, mov, monkeypatch):
    import datetime

    register(client)
    when = datetime.datetime.fromisoformat("2025-11-05T00:15:15+0400")
    monkeypatch.setattr(media, "recorded_at", lambda _: when)
    result = client.get(upload(client, mov)).json()
    assert result["date"] == "2025-11-05" and result["title"] == "Матч в 00:15"
    assert result["config"]["title"] == result["title"] and result["config"]["date"] == result["date"]
    assert result["summary"]["avgSeconds"] == 0.6


def test_capture_time_ignores_broken_or_ambiguous_dates(monkeypatch, tmp_path):
    for date in (
        None,
        "no",
        "2049-01-01T04:05:06Z",
        "2024-01-01T04:05:06",
        "2000-99-99",
        "1904-01-01T12:00Z",
    ):
        data = {"format": {"tags": {"com.apple.quicktime.creationdate": date}}}
        monkeypatch.setattr(
            subprocess, "check_output", lambda *a, value=data, **k: json.dumps(value).encode()
        )
        assert media.recorded_at(tmp_path) is None
    data["format"]["tags"]["com.apple.quicktime.creationdate"] = "2024-02-13T21:40:00-0330"
    assert str(media.recorded_at(tmp_path)) == "2024-02-13 21:40:00-03:30"


def test_clear_identity_preserves_manual_teams():
    from server.matches import Settings

    config = {"players": [[0, 0]] * 4, "me": 3, "mate": 1}
    Settings(me=None).apply(config)
    assert config["me"] is None and config["mate"] is None
    assert config["side"] == [0, 2]
    Settings(me=0).apply(config)
    assert config["mate"] == 2
    Settings(me=0, mate=1).apply(config)
    Settings(me=2).apply(config)
    assert config["mate"] == 3


def test_repeated_calibration_keeps_player_and_score_edits(client, mov, monkeypatch):
    register(client)
    url = upload(client, mov)
    game = client.get(url).json()
    owner = client.patch(url + "/settings", json={"me": 1, "mate": 0, "revision": game["revision"]}).json()
    assert owner["config"]["me"] == 1
    edited = edit_game(
        client, url, [{"start": 0.15, "end": 1.2, "game": 1, "win": False, "serve": True, "mine": True}]
    )

    def rearrange(path, progress):
        location = fake_location(path, progress)
        location["players"].reverse()
        return location

    monkeypatch.setattr(analysis, "calibrate", rearrange)
    params = {"automatic": True, "revision": edited["revision"]}
    assert client.post(url + "/analyze", json=params).status_code == 200
    updated = wait_for(client, url, "ready")
    assert updated["revision"] != edited["revision"] and not updated["error"]
    assert updated["config"]["me"] == updated["report"]["me"] == 2
    assert updated["config"]["mate"] == updated["report"]["mate"] == 3
    assert updated["report"]["rallies"] == edited["report"]["rallies"]
    assert updated["summary"]["mine"] == [0, 1]
