"""Очередь разбора: прогресс, ошибки, заглушка, восстановление после перезапуска."""
from __future__ import annotations

import threading

import pytest
from fastapi.testclient import TestClient

from api_helpers import SETUP_BODY, login, upload, wait_for


def _queued_match(client, video) -> str:
    login(client)
    m = upload(client, video).json()
    wait_for(client, m["id"], {"needs_setup"})
    assert client.post(f"/api/matches/{m['id']}/setup", json=SETUP_BODY).status_code == 200
    return m["id"]


def _report(match_id: str) -> dict:
    return {
        "id": match_id, "title": "x", "date": "2026-12-01", "format": "doubles", "status": "ready",
        "names": {"me": "Я", "partner": "П", "opp1": "А", "opp2": "Б"},
        "games": [[21, 17], [15, 21], [21, 19]], "won": True, "minutes": 41.5,
        "rallies": [{"id": 1, "t0": 1.0, "t1": 2.0, "game": 1, "confidence": 0.9}],
        "insights": [{"key": "net-errors", "value": "5 из 9", "text": "Много в сетку", "detail": "считали концовки"}],
    }


def test_stub_marks_failed_honestly(api, tiny_video):
    from bai.worker import analysis_stub

    mid = _queued_match(api, tiny_video)
    api.app.state.worker.analyze = analysis_stub
    assert api.app.state.worker.run_once() is True
    m = api.get(f"/api/matches/{mid}").json()
    assert m["status"] == "failed"
    assert "анализ еще не подключен" in m["error"].lower()
    assert m["rallies"] == [] and m["insights"] == []


def test_missing_pipeline_module_falls_back_to_stub(monkeypatch):
    import builtins

    from bai import worker as w

    real_import = builtins.__import__

    def fake_import(name, globals=None, locals=None, fromlist=(), level=0):
        if name == "bai.pipeline.run" or (level and name == "pipeline.run"):
            raise ModuleNotFoundError("No module named 'bai.pipeline.run'", name="bai.pipeline.run")
        return real_import(name, globals, locals, fromlist, level)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    assert w.load_analyze() is w.analysis_stub


def test_success_stores_report_progress_and_stage(api, tiny_video, app_settings):
    seen = {}

    def analyze(video_path, setup, setup_t, workdir, progress, models_dir):
        seen.update(video=video_path, setup=setup, setup_t=setup_t, workdir=workdir, models=models_dir)
        progress(0.3, "shuttle")
        m = api.get(f"/api/matches/{mid}").json()
        seen["mid_status"] = (m["status"], m["progress"], m["stage"])
        from bai.schemas import MatchReport

        return MatchReport.model_validate(_report(mid))

    mid = _queued_match(api, tiny_video)
    api.app.state.worker.analyze = analyze
    assert api.app.state.worker.run_once() is True
    assert seen["mid_status"] == ("processing", 0.3, "Ищем волан")
    assert seen["video"].exists()
    assert seen["setup"].me == (0.7, 0.8)
    assert seen["workdir"] == app_settings.match_dir(mid) / "work"
    assert seen["models"] == app_settings.models_dir

    m = api.get(f"/api/matches/{mid}").json()
    assert m["status"] == "ready"
    assert m["progress"] is None
    assert m["games"] == [[21, 17], [15, 21], [21, 19]]
    assert m["won"] is True
    assert m["rallies"][0]["id"] == 1
    assert m["video"]["url"] == f"/media/{mid}/video.mp4"
    assert m["names"]["me"] == "Аня"  # имена из настройки важнее, чем в отчете пайплайна
    summary = next(x for x in api.get("/api/matches").json() if x["id"] == mid)
    assert summary["games"] == [[21, 17], [15, 21], [21, 19]] and summary["minutes"] == 41.5


def test_human_error_text_is_kept(api, tiny_video):
    from bai.worker import AnalysisError

    def analyze(*a, **k):
        raise AnalysisError("Не нашли корт: камера все время двигалась")

    mid = _queued_match(api, tiny_video)
    api.app.state.worker.analyze = analyze
    api.app.state.worker.run_once()
    m = api.get(f"/api/matches/{mid}").json()
    assert m["status"] == "failed"
    assert m["error"] == "Не нашли корт: камера все время двигалась"


def test_crash_gives_generic_text(api, tiny_video):
    def analyze(*a, **k):
        raise ZeroDivisionError("division by zero")

    mid = _queued_match(api, tiny_video)
    api.app.state.worker.analyze = analyze
    api.app.state.worker.run_once()
    m = api.get(f"/api/matches/{mid}").json()
    assert m["status"] == "failed"
    assert "division" not in m["error"]
    assert m["error"]


def test_failed_match_can_be_set_up_again(api, tiny_video):
    from bai.worker import analysis_stub

    mid = _queued_match(api, tiny_video)
    api.app.state.worker.analyze = analysis_stub
    api.app.state.worker.run_once()
    r = api.post(f"/api/matches/{mid}/setup", json=SETUP_BODY)
    assert r.status_code == 200 and r.json()["status"] == "queued"
    assert r.json()["error"] is None


def test_run_once_with_empty_queue(api):
    assert api.app.state.worker.run_once() is False


def test_deleting_during_analysis_stops_it(api, tiny_video):
    calls = []

    def analyze(video_path, setup, setup_t, workdir, progress, models_dir):
        api.delete(f"/api/matches/{mid}")
        try:
            progress(0.5, "players")
        except BaseException as e:  # noqa: BLE001
            calls.append(type(e).__name__)
            raise
        calls.append("continued")

    mid = _queued_match(api, tiny_video)
    api.app.state.worker.analyze = analyze
    api.app.state.worker.run_once()
    assert calls and calls[0] != "continued"
    assert api.get(f"/api/matches/{mid}").status_code == 404


def test_queue_survives_restart(app_settings, tiny_video):
    from bai.api import create_app

    app1 = create_app(app_settings, start_worker=False)
    with TestClient(app1) as c:
        mid = _queued_match(c, tiny_video)
        assert app1.state.db.claim_next_queued()["id"] == mid  # будто разбор начался
        assert c.get(f"/api/matches/{mid}").json()["status"] == "processing"
        cookies = dict(c.cookies)
    # сервер упал посреди разбора; новый процесс
    app2 = create_app(app_settings, start_worker=False)
    with TestClient(app2, cookies=cookies) as c:
        m = c.get(f"/api/matches/{mid}").json()
        assert m["status"] == "queued"
        assert app2.state.worker.run_once() is True


def test_background_thread_processes_queue(app_settings, tiny_video):
    from bai.api import create_app

    done = threading.Event()

    def analyze(*a, **k):
        from bai.worker import AnalysisError

        done.set()
        raise AnalysisError("готово")

    app = create_app(app_settings, start_worker=True, analyze=analyze)
    with TestClient(app) as c:
        mid = _queued_match(c, tiny_video)
        assert done.wait(20)
        m = wait_for(c, mid, {"failed"}, timeout=20)
        assert m["error"] == "готово"


@pytest.mark.parametrize("stage,label", [("players", "Ищем игроков"), ("rallies", "Считаем розыгрыши"), ("Свой текст", "Свой текст")])
def test_stage_labels(stage, label):
    from bai.worker import stage_label

    assert stage_label(stage) == label


def test_real_pipeline_is_connected_by_default():
    from bai import worker as w
    from bai.pipeline import run

    assert w.load_analyze() is run.analyze
