"""Матчи: загрузка, подготовка, настройка, доступ, Range, удаление."""
from __future__ import annotations

import json
import subprocess

from fastapi.testclient import TestClient

from api_helpers import SETUP_BODY, login, make_settings, upload, wait_for


def _ffprobe(path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
        check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(out)


def test_upload_requires_login(api, tiny_video):
    assert upload(api, tiny_video).status_code == 401


def test_upload_prepares_video_and_setup_frame(api, tiny_video, app_settings):
    login(api)
    r = upload(api, tiny_video, title="Пятница в Олимпе", date="2026-12-11", format="singles")
    assert r.status_code == 201, r.text
    m = r.json()
    assert m["status"] == "uploading"
    assert m["title"] == "Пятница в Олимпе"
    assert m["date"] == "2026-12-11"
    assert m["format"] == "singles"

    m = wait_for(api, m["id"], {"needs_setup", "failed"})
    assert m["status"] == "needs_setup", m
    assert m["video"]["url"] == f"/media/{m['id']}/video.mp4"
    assert (m["video"]["width"], m["video"]["height"]) == (640, 360)
    assert abs(m["video"]["duration"] - 3.0) < 0.2
    assert m["poster"] == f"/media/{m['id']}/poster.jpg"

    sf = api.get(f"/api/matches/{m['id']}/setup")
    assert sf.status_code == 200
    sf = sf.json()
    assert sf["frame_url"] == f"/media/{m['id']}/setup.jpg"
    assert (sf["width"], sf["height"]) == (640, 360)
    assert 0 <= sf["t"] <= 3
    assert sf["people"] == []  # моделей в тестовой папке нет: людей не ищем и не выдумываем

    jpg = api.get(sf["frame_url"])
    assert jpg.status_code == 200 and jpg.headers["content-type"] == "image/jpeg"
    assert jpg.content[:2] == b"\xff\xd8"
    assert api.get(m["poster"]).content[:2] == b"\xff\xd8"

    video = app_settings.match_dir(m["id"]) / "video.mp4"
    info = _ffprobe(video)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert v["codec_name"] == "h264" and v["pix_fmt"] == "yuv420p"
    data = video.read_bytes()
    assert data.find(b"moov") < data.find(b"mdat"), "faststart: moov должен идти до mdat"


def test_upload_defaults(api, tiny_video):
    login(api)
    m = upload(api, tiny_video).json()
    assert m["format"] == "doubles"
    assert m["title"].startswith("Матч")
    assert len(m["date"]) == 10


def test_upload_rejects_non_video(api, tmp_path, app_settings):
    login(api)
    bad = tmp_path / "notes.mp4"
    bad.write_text("это не видео")
    r = upload(api, bad)
    assert r.status_code == 400
    assert r.json()["detail"]
    assert api.get("/api/matches").json() == []
    assert list(app_settings.matches_dir.iterdir()) == []
    assert list(app_settings.tmp_dir.iterdir()) == []


def test_upload_rejects_still_image(api, tmp_path):
    login(api)
    img = tmp_path / "photo.jpg"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240", "-frames:v", "1", str(img)], check=True)
    assert upload(api, img).status_code == 400


def test_upload_over_limit_rejected(tmp_path, tiny_video):
    from bai.api import create_app

    s = make_settings(tmp_path, BAI_MAX_UPLOAD_GB=str(1000 / 1024**3))
    with TestClient(create_app(s, start_worker=False)) as c:
        login(c)
        r = upload(c, tiny_video)
        assert r.status_code == 413
        assert c.get("/api/matches").json() == []
    assert list(s.tmp_dir.iterdir()) == []


def test_upload_without_file_field(api):
    login(api)
    r = api.post("/api/matches", data={"title": "x"}, files={"other": ("a.txt", b"abc", "text/plain")})
    assert r.status_code == 400


def test_upload_bad_format_field(api, tiny_video):
    login(api)
    assert upload(api, tiny_video, format="tennis").status_code == 422


def _ready_upload(client, video) -> dict:
    m = upload(client, video).json()
    return wait_for(client, m["id"], {"needs_setup"})


def test_video_supports_range_requests(api, tiny_video, app_settings):
    login(api)
    m = _ready_upload(api, tiny_video)
    url = m["video"]["url"]
    full = (app_settings.match_dir(m["id"]) / "video.mp4").read_bytes()

    r = api.get(url, headers={"Range": "bytes=0-99"})
    assert r.status_code == 206
    assert r.headers["content-range"] == f"bytes 0-99/{len(full)}"
    assert r.content == full[:100]
    assert r.headers["accept-ranges"] == "bytes"
    assert r.headers["content-type"] == "video/mp4"

    r = api.get(url, headers={"Range": "bytes=-10"})
    assert r.status_code == 206 and r.content == full[-10:]

    r = api.get(url, headers={"Range": f"bytes={len(full) + 10}-"})
    assert r.status_code == 416

    r = api.get(url)
    assert r.status_code == 200 and r.content == full


def test_media_unknown_file_is_404(api, tiny_video):
    login(api)
    m = _ready_upload(api, tiny_video)
    assert api.get(f"/media/{m['id']}/source.mp4").status_code == 404
    assert api.get(f"/media/{m['id']}/../../bai.sqlite3").status_code == 404


def test_setup_puts_match_in_queue(api, tiny_video):
    login(api)
    m = _ready_upload(api, tiny_video)
    r = api.post(f"/api/matches/{m['id']}/setup", json=SETUP_BODY)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "queued"
    got = api.get(f"/api/matches/{m['id']}").json()
    assert got["status"] == "queued"
    assert got["stage"]
    assert got["names"]["me"] == "Аня" and got["names"]["partner"] == "Игорь"
    # второй раз нельзя, пока разбор в очереди
    assert api.post(f"/api/matches/{m['id']}/setup", json=SETUP_BODY).status_code == 409


def test_setup_validates_body(api, tiny_video):
    login(api)
    m = _ready_upload(api, tiny_video)
    bad = dict(SETUP_BODY, court=[[0, 0], [1, 1]])
    assert api.post(f"/api/matches/{m['id']}/setup", json=bad).status_code == 422
    off = dict(SETUP_BODY, me=[1.5, 0.5])
    assert api.post(f"/api/matches/{m['id']}/setup", json=off).status_code == 422


# камера сбоку у сетки: дальние углы, ближняя стойка и конец линии подачи у ближней боковой
SIDE_POINTS = [
    {"court": [0.0, 0.0], "img": [0.32, 0.51]},
    {"court": [13.4, 0.0], "img": [1.08, 0.79]},
    {"court": [6.7, 6.1], "img": [0.12, 0.71]},
    {"court": [8.68, 6.1], "img": [0.24, 0.88]},
    {"court": [6.7, 0.0], "img": [0.54, 0.58]},
]


def test_setup_accepts_court_points_without_corners(api, tiny_video, app_settings):
    login(api)
    m = _ready_upload(api, tiny_video)
    body = {k: v for k, v in SETUP_BODY.items() if k != "court"} | {"court_points": SIDE_POINTS}
    r = api.post(f"/api/matches/{m['id']}/setup", json=body)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "queued"
    from bai.db import Database

    row = Database(app_settings.db_path).get_match(m["id"])
    assert row["setup"]["court_points"][1] == {"court": [13.4, 0.0], "img": [1.08, 0.79]}


def test_setup_court_points_errors_are_clear(api, tiny_video):
    login(api)
    m = _ready_upload(api, tiny_video)
    url = f"/api/matches/{m['id']}/setup"
    base = {k: v for k, v in SETUP_BODY.items() if k != "court"}

    def detail(body):
        r = api.post(url, json=body)
        assert r.status_code == 422, r.text
        d = r.json()["detail"]
        assert isinstance(d, str) and any("а" <= ch <= "я" for ch in d.lower()), d
        return d

    assert "4" in detail(base | {"court_points": SIDE_POINTS[:3]})
    line = [{"court": [x, 0.0], "img": [0.1 + 0.2 * i, 0.5 + 0.01 * i]} for i, x in enumerate((0.0, 4.72, 6.7, 13.4))]
    assert "прям" in detail(base | {"court_points": line})
    far = [dict(p) for p in SIDE_POINTS]
    far[1] = {"court": [13.4, 0.0], "img": [2.5, 0.79]}
    assert "кадр" in detail(base | {"court_points": far})
    assert "корт" in detail(base)  # ни углов, ни точек
    # старые 4 угла по-прежнему работают
    assert api.post(url, json=SETUP_BODY).status_code == 200


def test_setup_before_video_ready_is_conflict(api, app_settings):
    user = login(api)
    app_settings.matches_dir.mkdir(parents=True, exist_ok=True)
    api.app.state.db.insert_match(id="mx", user_id=user["id"], title="t", date="2026-12-01", format="doubles", status="uploading")
    assert api.get("/api/matches/mx/setup").status_code == 409
    assert api.post("/api/matches/mx/setup", json=SETUP_BODY).status_code == 409


def test_users_do_not_see_each_other(api_app, tiny_video):
    with TestClient(api_app) as anna:
        login(anna, "anna@example.com")
        m = _ready_upload(anna, tiny_video)
        mid = m["id"]
        boris = TestClient(api_app)
        login(boris, "boris@example.com")
        assert boris.get("/api/matches").json() == []
        assert boris.get(f"/api/matches/{mid}").status_code == 404
        assert boris.get(f"/api/matches/{mid}/setup").status_code == 404
        assert boris.post(f"/api/matches/{mid}/setup", json=SETUP_BODY).status_code == 404
        assert boris.patch(f"/api/matches/{mid}", json={"title": "мое"}).status_code == 404
        assert boris.delete(f"/api/matches/{mid}").status_code == 404
        assert boris.get(f"/media/{mid}/video.mp4").status_code == 404
        assert boris.get(f"/media/{mid}/setup.jpg").status_code == 404
        anon = TestClient(api_app)
        assert anon.get(f"/api/matches/{mid}").status_code == 404
        assert anon.get(f"/media/{mid}/video.mp4").status_code == 404
        # у владельца все на месте
        assert [x["id"] for x in anna.get("/api/matches").json()] == [mid]
        assert anna.get(f"/media/{mid}/video.mp4").status_code == 200


def test_list_without_login_has_only_examples(api):
    assert api.get("/api/matches").json() == []


def test_patch_match_title_and_names(api, tiny_video):
    login(api)
    m = _ready_upload(api, tiny_video)
    r = api.patch(f"/api/matches/{m['id']}", json={"title": "Финал", "names": {"opp1": "Петя"}})
    assert r.status_code == 200
    got = api.get(f"/api/matches/{m['id']}").json()
    assert got["title"] == "Финал"
    assert got["names"]["opp1"] == "Петя"
    assert got["names"]["me"]  # остальные имена не пропали
    assert api.patch(f"/api/matches/{m['id']}", json={"names": {"coach": "x"}}).status_code == 422


def test_delete_match_removes_files(api, tiny_video, app_settings):
    login(api)
    m = _ready_upload(api, tiny_video)
    mdir = app_settings.match_dir(m["id"])
    assert mdir.exists()
    assert api.delete(f"/api/matches/{m['id']}").status_code == 204
    assert api.get(f"/api/matches/{m['id']}").status_code == 404
    assert not mdir.exists()
    assert api.get("/api/matches").json() == []


def test_progress_lists_ready_matches_by_date(api):
    """Формат точки совпадает с ProgressPoint из web/src/lib/types.ts (+ доп. поля)."""
    user = login(api)
    db = api.app.state.db
    rallies = [
        {"id": 1, "t0": 0, "t1": 5, "game": 1, "winner": "us", "confidence": 1, "shots": [{"t": 1, "side": "us"}] * 4},
        {"id": 2, "t0": 9, "t1": 12, "game": 1, "winner": "them", "end_kind": "in", "landing": [1.0, 3.0],
         "confidence": 1, "shots": [{"t": 10, "side": "us"}] * 2},
        {"id": 3, "t0": 20, "t1": 24, "game": 1, "winner": "them", "end_kind": "net", "confidence": 1, "shots": []},
        {"id": 4, "t0": 30, "t1": 31, "game": 1, "winner": None, "confidence": 0.2, "shots": []},
    ]
    for mid, date, won, lost in (("p2", "2026-12-05", 10, 21), ("p1", "2026-11-28", 21, 15)):
        db.insert_match(
            id=mid, user_id=user["id"], title=mid, date=date, format="doubles", status="ready",
            report={"stats": {"points_won": won, "points_lost": lost, "by_end": {"our_error_net": 4, "our_error_out": 2}},
                    "rallies": rallies},
            summary={"games": [[won, lost]], "won": won > lost, "minutes": 20},
        )
    db.insert_match(id="p3", user_id=user["id"], title="p3", date="2026-12-07", format="doubles", status="queued")
    r = api.get("/api/progress")
    assert r.status_code == 200
    pts = r.json()
    assert [p["id"] for p in pts] == ["p1", "p2"]
    p = pts[0]
    assert (p["rallies"], p["won"]) == (3, 1)  # розыгрыши с известным победителем, из них выиграли
    assert p["avg_len_s"] == 3.2  # (5 + 3 + 4 + 1) / 4
    assert (p["net_errors"], p["out_errors"]) == (4, 2)
    assert p["points_won"] == 21 and p["points_lost"] == 15
    assert p["won_pct"] == 58
    assert p["avg_shots"] == 1.5
    assert p["lost_back_pct"] == 50
    assert p["match_won"] is True


def test_progress_counts_errors_from_rallies_without_stats(api):
    user = login(api)
    api.app.state.db.insert_match(
        id="q1", user_id=user["id"], title="q1", date="2026-12-01", format="doubles", status="ready",
        report={"rallies": [
            {"id": 1, "t0": 0, "t1": 2, "game": 1, "winner": "them", "end_kind": "net", "confidence": 1},
            {"id": 2, "t0": 3, "t1": 5, "game": 1, "winner": "them", "end_kind": "out", "confidence": 1},
            {"id": 3, "t0": 6, "t1": 8, "game": 1, "winner": "us", "end_kind": "net", "confidence": 1},
        ]},
    )
    p = api.get("/api/progress").json()[0]
    assert (p["net_errors"], p["out_errors"], p["won"], p["rallies"]) == (1, 1, 1, 3)
    assert p["match_won"] is None


def test_progress_requires_login(api):
    assert api.get("/api/progress").status_code == 401
