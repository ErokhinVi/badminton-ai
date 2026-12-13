"""CLI: импорт примеров и сброс базы разработки; примеры видны без входа."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from api_helpers import login, make_settings, upload, wait_for


def _report_file(tmp_path) -> str:
    rep = {
        "id": "whatever", "title": "из отчета", "date": "2026-11-20", "format": "doubles", "status": "ready",
        "names": {"me": "Виталий", "partner": "Саша", "opp1": "Дима", "opp2": "Женя"},
        "games": [[21, 18], [19, 21]], "won": None, "minutes": 19.0,
        "rallies": [{"id": 1, "t0": 0.5, "t1": 2.5, "game": 1, "winner": "us", "confidence": 0.8}],
        "insights": [],
    }
    p = tmp_path / "m1.json"
    p.write_text(json.dumps(rep, ensure_ascii=False))
    return str(p)


def test_import_example_visible_without_login(tmp_path, tiny_video):
    from bai.api import create_app
    from bai.cli import main

    s = make_settings(tmp_path)
    env = {"BAI_DATA_DIR": str(s.data_dir), "BAI_MODELS_DIR": str(s.models_dir), "BAI_WEB_DIR": str(s.web_dir)}
    rc = main(["import-example", "--id", "m1", "--title", "Матч команды 1", "--video", str(tiny_video),
               "--report", _report_file(tmp_path)], env=env)
    assert rc == 0

    with TestClient(create_app(s, start_worker=False)) as anon:
        lst = anon.get("/api/matches").json()
        assert [(m["id"], m["example"], m["status"]) for m in lst] == [("m1", True, "ready")]
        assert lst[0]["title"] == "Матч команды 1"
        assert lst[0]["games"] == [[21, 18], [19, 21]]
        rep = anon.get("/api/matches/m1").json()
        assert rep["example"] is True
        assert rep["names"]["me"] == "Виталий"
        assert rep["rallies"][0]["winner"] == "us"
        assert rep["video"]["url"] == "/media/m1/video.mp4"
        assert anon.get("/media/m1/video.mp4", headers={"Range": "bytes=0-9"}).status_code == 206
        assert anon.get("/media/m1/poster.jpg").status_code == 200
        # пример нельзя менять и удалять, даже войдя
        login(anon)
        assert anon.delete("/api/matches/m1").status_code == 403
        assert anon.patch("/api/matches/m1", json={"title": "мое"}).status_code == 403
        assert anon.post("/api/matches/m1/setup", json={}).status_code in (403, 422)
        # пример виден и вошедшему, после своих матчей
        own = upload(anon, tiny_video).json()
        wait_for(anon, own["id"], {"needs_setup"})
        assert [m["id"] for m in anon.get("/api/matches").json()] == [own["id"], "m1"]


def test_import_example_rejects_broken_report(tmp_path, tiny_video):
    from bai.cli import main

    bad = tmp_path / "bad.json"
    bad.write_text('{"rallies": "nope"}')
    env = {"BAI_DATA_DIR": str(tmp_path / "data")}
    with pytest.raises(SystemExit):
        main(["import-example", "--id", "m1", "--title", "x", "--video", str(tiny_video), "--report", str(bad)], env=env)


def test_import_example_rejects_bad_id(tmp_path, tiny_video):
    from bai.cli import main

    env = {"BAI_DATA_DIR": str(tmp_path / "data")}
    with pytest.raises(SystemExit):
        main(["import-example", "--id", "../m1", "--title", "x", "--video", str(tiny_video), "--report", _report_file(tmp_path)], env=env)


def test_reset_dev_keeps_examples(tmp_path, tiny_video):
    from bai.api import create_app
    from bai.cli import main

    s = make_settings(tmp_path)
    env = {"BAI_DATA_DIR": str(s.data_dir), "BAI_DEV": "1"}
    main(["import-example", "--id", "m1", "--title", "x", "--video", str(tiny_video), "--report", _report_file(tmp_path)], env=env)
    with TestClient(create_app(s, start_worker=False)) as c:
        login(c)
        own = upload(c, tiny_video).json()
        wait_for(c, own["id"], {"needs_setup"})
    assert main(["reset-dev"], env=env) == 0
    with TestClient(create_app(s, start_worker=False)) as c:
        assert [m["id"] for m in c.get("/api/matches").json()] == ["m1"]
        assert c.get("/api/me").status_code == 401
    assert not s.match_dir(own["id"]).exists()
    assert s.match_dir("m1").exists()


def test_reset_dev_refuses_outside_dev(tmp_path):
    from bai.cli import main

    with pytest.raises(SystemExit):
        main(["reset-dev"], env={"BAI_DATA_DIR": str(tmp_path / "data"), "BAI_DEV": "0"})


def _long_video(tmp_path, seconds=12):
    import subprocess

    out = tmp_path / "long.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30", "-t", str(seconds),
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(out)], check=True)
    return out


def _rally(i, t0, winner="us"):
    return {"id": i, "t0": t0, "t1": t0 + 1.0, "game": 1, "winner": winner, "end_kind": "in", "confidence": 0.8,
            "shots": [{"t": t0 + 0.1, "side": "us", "hitter": "me", "at": [3.0, 2.0]}],
            "track": [[{"t": t0 + 0.1, "u": 0.5, "v": 0.5}, {"t": t0 + 0.2, "u": 0.52, "v": 0.48}]]}


def test_export_demo_cuts_window_and_shifts_times(tmp_path):
    from bai.cli import main

    video = _long_video(tmp_path)
    rallies = [_rally(1, 0.5), _rally(2, 4.0), _rally(3, 5.5), _rally(4, 7.0, "them"), _rally(5, 10.5)]
    rep = {"id": "x", "title": "t", "date": "2026-12-06", "format": "doubles", "status": "ready",
           "names": {"me": "Игрок A"}, "games": [[4, 1]], "won": True, "minutes": 0.2, "rallies": rallies,
           "insights": [{"key": "k", "value": "2 из 3", "text": "т", "detail": "д", "rally_ids": [1, 3, 4]}],
           "coverage": {"analyzed_s": 10.5, "total_s": 12, "skipped": [
               {"t0": 0, "t1": 1, "reason": "rotated"}, {"t0": 6.6, "t1": 6.9, "reason": "camera_moved"},
               {"t0": 10, "t1": 11, "reason": "blocked"}]}}
    rp = tmp_path / "m1.json"
    rp.write_text(json.dumps(rep, ensure_ascii=False))
    env = {"BAI_DATA_DIR": str(tmp_path / "data")}
    assert main(["import-example", "--id", "m1", "--title", "Матч 1", "--video", str(video), "--report", str(rp)], env=env) == 0
    out = tmp_path / "demo"
    assert main(["export-demo", "--out", str(out), "--window", "5", "--min-rallies", "2", "--max-rallies", "3"], env=env) == 0

    from bai.schemas import MatchReport, MatchSummary

    d = MatchReport.model_validate_json((out / "m1.json").read_text())
    w = d.demo_window
    assert w is not None and w.rallies_total == 5 and "отрывок" in w.note
    # окно в 5 с с тремя розыгрышами целиком: 4.0, 5.5, 7.0
    assert [r.id for r in d.rallies] == [2, 3, 4]
    assert d.rallies[0].t0 == pytest.approx(4.0 - w.start)
    assert d.rallies[0].shots[0].t == pytest.approx(4.1 - w.start)
    assert d.rallies[0].track[0][0].t == pytest.approx(4.1 - w.start)
    assert all(0 <= r.t0 and r.t1 <= w.duration for r in d.rallies)
    # статистика и счет по всему матчу, номера розыгрышей в выводах только из отрывка
    assert d.games == [(4, 1)]
    assert d.insights[0].value == "2 из 3" and d.insights[0].rally_ids == [3, 4]
    assert d.video.url == "m1.mp4" and d.video.poster == "m1.jpg" and d.video.duration == pytest.approx(w.duration, abs=0.2)
    # пропуски: только те, что попали в отрывок, со сдвигом; общие цифры покрытия по всему матчу
    assert [(x.t0, x.t1, x.reason) for x in d.coverage.skipped] == [
        (pytest.approx(6.6 - w.start), pytest.approx(6.9 - w.start), "camera_moved")]
    assert (d.coverage.analyzed_s, d.coverage.total_s) == (10.5, 12)
    assert (out / "m1.mp4").stat().st_size < 25e6 and (out / "m1.jpg").exists()
    idx = [MatchSummary.model_validate(x) for x in json.loads((out / "index.json").read_text())]
    assert [(m.id, m.title, m.example, m.poster) for m in idx] == [("m1", "Матч 1", True, "m1.jpg")]


def test_pick_window_leaves_tail_after_last_rally():
    from types import SimpleNamespace as NS

    from bai.cli import pick_window

    rs = [NS(t0=t, t1=t + 1.0, winner="us", track=[1]) for t in (10.0, 20.0, 35.0)]
    # окно 30 с от 7: третий розыгрыш кончается в 36, но с запасом 3 с уже не влезает
    start, dur, inside = pick_window(rs, 30.0, 1, 15, 100.0)
    assert start == 7.0 and [r.t0 for r in inside] == [10.0, 20.0]
    assert dur == pytest.approx(20.0 + 1.0 + 3.0 - 7.0)


def test_pick_window_prefers_rallies_from_insights():
    from types import SimpleNamespace as NS

    from bai.cli import pick_window

    rs = [NS(id=i + 1, t0=10.0 + 20 * i, t1=11.0 + 20 * i, winner="us", track=[1]) for i in range(10)]
    # окно 50 с вмещает три розыгрыша; при равном числе берем то, где розыгрыши из выводов
    start, _, inside = pick_window(rs, 50.0, 1, 15, 300.0, prefer={8, 9})
    assert [r.id for r in inside] == [7, 8, 9]
    start, _, inside = pick_window(rs, 50.0, 1, 15, 300.0)
    assert [r.id for r in inside] == [1, 2, 3]
