"""Полный разбор run.analyze на маленьком видео с подмененными детекторами: шаги, кэш, понятные ошибки."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from synth_court import FPS, P_DEFAULT, Scene, arc, floor_h, make_tracks

from bai import schemas
from bai.pipeline import camera, court, players, run, shuttle, tracking
from bai.worker import AnalysisError, stage_label

H = floor_h(P_DEFAULT)
PLAYERS = {"me": (4.5, 2.0), "partner": (2.5, 4.0), "opp1": (9.0, 3.0), "opp2": (11.5, 1.5)}
HIT_ME, HIT_OPP1, HIT_PARTNER = (4.6, 2.0, 1.0), (8.9, 3.0, 2.2), (2.6, 4.0, 2.4)
F_SERVE, F_OPP1, F_PARTNER = 60, 83, 118  # подача на 2 с
DUR = 12.0
SETUP_T = 1.0


@pytest.fixture(scope="module")
def video(tmp_path_factory):
    out = tmp_path_factory.mktemp("run") / "match.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"testsrc=size=320x180:rate=30", "-t", str(DUR),
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(out)], check=True)
    return out


@pytest.fixture
def models(tmp_path):
    d = tmp_path / "models"
    d.mkdir()
    (d / "rtmo-m.onnx").write_bytes(b"rtmo")
    (d / "tracknetv3.onnx").write_bytes(b"tracknet")
    return d


def fake_players() -> players.PlayersRaw:
    wr = {"me": [(F_SERVE / FPS, HIT_ME)], "opp1": [(F_OPP1 / FPS, HIT_OPP1)], "partner": [(F_PARTNER / FPS, HIT_PARTNER)]}
    ft = make_tracks(P_DEFAULT, DUR, PLAYERS, wr)
    T = len(ft.times)
    boxes, kpts, off = [], [], [0]
    for k in range(T):
        for pid in PLAYERS:
            kp = ft.img[pid][k].astype(np.float32)
            boxes.append([kp[:, 0].min() - 0.01, kp[:, 1].min() - 0.02, kp[:, 0].max() + 0.01, kp[:, 1].max() + 0.005])
            kpts.append(kp)
        off.append(off[-1] + len(PLAYERS))
    return players.PlayersRaw(ft.times.astype(np.float32), np.asarray(off, np.int32), np.asarray(boxes, np.float32),
                              np.full(len(boxes), 0.9, np.float32), np.asarray(kpts, np.float32))


def fake_shuttle() -> shuttle.ShuttleRaw:
    sc = Scene(int(DUR * FPS))
    sc.put3d(F_SERVE, arc(HIT_ME, HIT_OPP1, 1.2, F_OPP1 - F_SERVE + 1))
    sc.put3d(F_OPP1 + 1, arc(HIT_OPP1, HIT_PARTNER, 1.5, F_PARTNER - F_OPP1 + 1)[1:])
    end, n_end = (10.5, 1.5, 0.0), 15
    f_land = F_PARTNER + n_end - 1
    sc.put3d(F_PARTNER + 1, arc(HIT_PARTNER, end, 0.2, n_end)[1:])
    sc.put3d(f_land + 1, [end] * 45)
    return sc.raw()


def box_center(raw: players.PlayersRaw, pid_index: int, t: float):
    k = int(np.argmin(np.abs(raw.times - t)))
    b = raw.box[raw.off[k] + pid_index]
    return float((b[0] + b[2]) / 2), float((b[1] + b[3]) / 2)


@pytest.fixture
def fakes(monkeypatch):
    calls = {"players": 0, "shuttle": 0, "camera": 0, "features": 0}
    raw_p = fake_players()

    def det_players(info, path, **kw):
        calls["players"] += 1
        kw["progress"](0.5)
        return raw_p

    def det_shuttle(info, path, **kw):
        calls["shuttle"] += 1
        kw["progress"](0.5)
        return fake_shuttle()

    def cam_track(info, ref_t, H_ref, raw, **kw):
        calls["camera"] += 1
        return camera.CameraTrack([camera.CameraSegment(0.0, DUR, H, True, None, 0.9, DUR / 2)])

    def feats(info, raw, **kw):
        calls["features"] += 1
        return {}

    monkeypatch.setattr(players, "detect_video", det_players)
    monkeypatch.setattr(shuttle, "detect_video", det_shuttle)
    monkeypatch.setattr(camera, "camera_track", cam_track)
    monkeypatch.setattr(tracking, "appearance_features", feats)
    return calls, raw_p


def make_setup(raw_p, me_click=None):
    corners = [tuple(map(float, p)) for p in court.to_image(H, court.SETUP_CORNERS)]
    return schemas.SetupIn(format="doubles", me=me_click or box_center(raw_p, 0, SETUP_T),
                           partner=box_center(raw_p, 1, SETUP_T), court=corners,
                           names={"me": "Игрок A", "partner": "Игрок B"})


def test_analyze_end_to_end(video, models, tmp_path, fakes):
    calls, raw_p = fakes
    seen = []
    work = tmp_path / "work"
    rep = run.analyze(video, make_setup(raw_p), SETUP_T, work, lambda p, s: seen.append((p, s)), models)
    rep = schemas.MatchReport.model_validate(rep.model_dump())
    assert len(rep.rallies) == 1
    r = rep.rallies[0]
    assert r.server == "us" and r.winner == "us" and r.end_kind == "in"
    assert r.landing is not None and r.landing[0] > 6.7  # упал у них
    assert r.track and all(len(seg) >= 2 for seg in r.track)
    # соперников настройка не различает: opp1/opp2 трекинг называет сам
    hitters = [s.hitter for s in r.shots]
    assert hitters[0] == "me" and hitters[1] in ("opp1", "opp2") and hitters[2] == "partner"
    assert rep.names["me"] == "Игрок A"
    assert rep.coverage.total_s == pytest.approx(DUR, abs=0.2)
    assert rep.model_info["players"].startswith("RTMO-m") and rep.model_info["shuttle"].startswith("TrackNetV3")
    # прогресс не убывает и доходит до конца, шаги с человеческими названиями
    ps = [p for p, _ in seen]
    assert ps == sorted(ps) and ps[-1] == 1.0
    stages = [s for _, s in seen]
    for key in ("players", "camera", "shuttle", "rallies", "report"):
        assert key in stages
        assert stage_label(key) != key
    for name in ("players.npz", "shuttle.npz", "camera.json", "tracks.npz"):
        assert (work / name).exists(), name


def test_second_run_uses_cache_and_new_setup_redoes_only_camera(video, models, tmp_path, fakes):
    calls, raw_p = fakes
    work = tmp_path / "work"
    a = run.analyze(video, make_setup(raw_p), SETUP_T, work, lambda p, s: None, models)
    b = run.analyze(video, make_setup(raw_p), SETUP_T, work, lambda p, s: None, models)
    assert calls == {"players": 1, "shuttle": 1, "camera": 1, "features": 1}
    assert a.model_dump() == b.model_dump()
    moved = make_setup(raw_p)
    moved.court = [(u + 0.01, v) for u, v in moved.court]
    run.analyze(video, moved, SETUP_T, work, lambda p, s: None, models)
    assert calls == {"players": 1, "shuttle": 1, "camera": 2, "features": 1}


def test_court_points_setup_gives_camera_the_right_homography(video, models, tmp_path, fakes, monkeypatch):
    calls, raw_p = fakes
    seen = {}
    orig = camera.camera_track

    def cam_track(info, ref_t, H_ref, raw, **kw):
        seen["H"] = H_ref
        return orig(info, ref_t, H_ref, raw, **kw)

    monkeypatch.setattr(camera, "camera_track", cam_track)
    # видимые точки корта вместо 4 углов: стойки сетки, концы линий подачи, задние углы
    pts = [(0.0, 0.0), (6.7, 0.0), (6.7, 6.1), (8.68, 6.1), (4.72, 3.05)]
    img = [tuple(map(float, p)) for p in court.to_image(H, pts)]
    setup = make_setup(raw_p).model_copy(update={
        "court": None, "court_points": [schemas.CourtPoint(court=c, img=i) for c, i in zip(pts, img)]})
    run.analyze(video, setup, SETUP_T, tmp_path / "w", lambda p, s: None, models)
    # та же камера, что и по 4 углам (с той же «нашей» половиной и без зеркала)
    by_corners = court.setup_homography(make_setup(raw_p).court, setup.me)
    probe = [(2.0, 1.0), (10.0, 5.0), (6.7, 3.05)]
    assert np.allclose(court.to_image(seen["H"], probe), court.to_image(by_corners, probe), atol=1e-5)


def test_bad_court_points_give_clear_error(video, models, tmp_path, fakes):
    calls, raw_p = fakes
    pts = [(0.0, 0.0), (4.72, 0.0), (6.7, 0.0), (6.7, 6.1)]
    img = [(0.1, 0.5), (0.3, 0.52), (0.5, 0.55), (0.4, 0.9)]
    setup = make_setup(raw_p).model_copy(update={
        "court": None, "court_points": [schemas.CourtPoint(court=c, img=i) for c, i in zip(pts, img)]})
    with pytest.raises(AnalysisError) as e:
        run.analyze(video, setup, SETUP_T, tmp_path / "w", lambda p, s: None, models)
    assert "прям" in str(e.value)


def test_missing_weights_give_clear_error(video, tmp_path, fakes):
    calls, raw_p = fakes
    empty = tmp_path / "no-models"
    empty.mkdir()
    with pytest.raises(AnalysisError) as e:
        run.analyze(video, make_setup(raw_p), SETUP_T, tmp_path / "w", lambda p, s: None, empty)
    assert "rtmo-m.onnx" in str(e.value)
    assert calls["players"] == 0


def test_tracknet_is_converted_from_pt_when_onnx_missing(video, tmp_path, fakes, monkeypatch):
    calls, raw_p = fakes
    d = tmp_path / "models"
    d.mkdir()
    (d / "rtmo-m.onnx").write_bytes(b"rtmo")
    (d / "TrackNet_best.pt").write_bytes(b"pt")
    done = []

    def export(pt, onnx):
        done.append((pt, onnx))
        open(onnx, "wb").write(b"onnx")

    monkeypatch.setattr(shuttle, "export_onnx", export)
    run.analyze(video, make_setup(raw_p), SETUP_T, tmp_path / "w", lambda p, s: None, d)
    assert done and (d / "tracknetv3.onnx").exists()


def test_click_on_nobody_is_a_clear_error(video, models, tmp_path, fakes):
    calls, raw_p = fakes
    with pytest.raises(AnalysisError) as e:
        run.analyze(video, make_setup(raw_p, me_click=(0.02, 0.02)), SETUP_T, tmp_path / "w", lambda p, s: None, models)
    assert "нажали" in str(e.value)


def test_failure_inside_a_step_names_the_step(video, models, tmp_path, fakes, monkeypatch):
    calls, raw_p = fakes

    def boom(*a, **kw):
        raise RuntimeError("onnx упал")

    monkeypatch.setattr(shuttle, "detect_video", boom)
    with pytest.raises(AnalysisError) as e:
        run.analyze(video, make_setup(raw_p), SETUP_T, tmp_path / "w", lambda p, s: None, models)
    assert stage_label("shuttle").lower() in str(e.value).lower()


def test_unreadable_video_is_a_clear_error(models, tmp_path, fakes):
    calls, raw_p = fakes
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    with pytest.raises(AnalysisError) as e:
        run.analyze(bad, make_setup(raw_p), SETUP_T, tmp_path / "w", lambda p, s: None, models)
    assert "видео" in str(e.value).lower()
