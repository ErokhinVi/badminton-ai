"""Камера: опорный кадр, сдвиги камеры, повернутый кадр, пустые и закрытые участки."""
from __future__ import annotations

import numpy as np
import pytest

import court_scene as cs
from bai.pipeline import camera, court
from bai.pipeline.video import probe

FPS = 5.0
DUR = 24.0
A_SHIFT = np.array([[1.03 * np.cos(0.03), -np.sin(0.03), -0.05], [np.sin(0.03), 1.03 * np.cos(0.03), 0.03], [0, 0, 1.0]])


def _plan(t: float) -> str:
    if t < 4:
        return "rotated"
    if t < 11:
        return "base"
    if t < 13:
        return "blank"
    if t < 15:
        return "blocked"
    return "shifted"


@pytest.fixture(scope="module")
def scene(tmp_path_factory):
    H0 = cs.view_h()
    H1 = court._norm(A_SHIFT @ H0)
    base = cs.render(H0, texture_A=np.eye(3), seed=1)
    shifted = cs.render(H1, texture_A=A_SHIFT, seed=2)
    rot = cs.render(H0, texture_A=np.eye(3), seed=3, rotate=True)
    blank = np.full_like(base, (150, 40, 45))
    rng = np.random.default_rng(0)
    frames, boxes, times = [], [], []
    walkers = [(3.0, 2.0, 0.8, 0.3), (9.5, 4.0, -0.6, 0.2), (5.0, 1.0, 0.3, 0.5)]
    for i in range(int(DUR * FPS)):
        t = i / FPS
        kind = _plan(t)
        fb = []
        if kind == "rotated":
            img = rot.copy()
            fb = [(0.2, 0.5, 0.45, 0.6), (0.5, 0.3, 0.8, 0.42)]  # люди лежат поперек кадра
        elif kind == "blank":
            img = blank.copy()
        else:
            Hm = H0 if kind in ("base", "blocked") else H1
            img = (base if Hm is H0 else shifted).copy()
            for x0, y0, vx, vy in walkers:
                x = x0 + vx * np.sin(t)
                y = y0 + vy * np.cos(1.3 * t)
                b = cs.person_box(Hm, x, y)
                cs.draw_box(img, b, rng.integers(0, 80, 3))
                fb.append(b)
            if kind == "blocked":
                b = (0.08, 0.02, 0.92, 1.0)
                cs.draw_box(img, b, (30, 30, 35))
                fb.append(b)
        frames.append(img)
        boxes.append(fb)
        times.append(t)
    path = tmp_path_factory.mktemp("cam") / "scene.mp4"
    cs.write_video(path, frames, FPS, gop=int(FPS))
    players = cs.players_raw(times, boxes, horizontal_until=4.0)
    rough = court.homography_from_points(cs.jitter_corners(H0, 0.015, 5), cs.VIEW_CORNERS)
    info = probe(path)
    track = camera.camera_track(info, 6.0, rough, players)
    return dict(H0=H0, H1=H1, track=track, info=info, path=path)


def test_samples_about_once_per_second(scene):
    times = [t for t, _ in camera.sample_frames(scene["path"], every=1.0)]
    assert 20 <= len(times) <= 25
    assert np.all(np.diff(times) > 0.7)
    assert times[0] < 0.5


def test_static_view_matches_reference(scene):
    tr = scene["track"]
    for t in (4.5, 6.0, 8.2, 10.4):
        H = tr.H_at(t)
        assert H is not None, t
        assert cs.in_frame_error(scene["H0"], H) < 0.004, t


def test_moved_camera_is_followed(scene):
    tr = scene["track"]
    for t in (16.0, 19.3, 23.0):
        H = tr.H_at(t)
        assert H is not None, t
        assert cs.in_frame_error(scene["H1"], H) < 0.004, t


def _reasons(tr, a, b):
    return {s.reason for s in tr.skipped() if s.t0 < b and s.t1 > a}


def test_rotated_start_is_skipped(scene):
    tr = scene["track"]
    rot = [s for s in tr.skipped() if s.reason == "rotated"]
    assert rot, tr.skipped()
    assert rot[0].t0 <= 0.5 and 3.0 <= rot[0].t1 <= 5.0
    assert tr.H_at(2.0) is None


def test_blank_and_blocked_are_skipped(scene):
    tr = scene["track"]
    assert tr.H_at(12.0) is None
    assert tr.H_at(14.0) is None
    assert "no_court" in _reasons(tr, 11.2, 12.8)
    assert "blocked" in _reasons(tr, 13.2, 14.8)


def test_skipped_time_is_not_inflated(scene):
    tr = scene["track"]
    total = sum(s.t1 - s.t0 for s in tr.skipped())
    assert total < 4 + 2 + 2 + 2.5  # повернутый кусок, пустой, закрытый и запас на границы


def test_roundtrip_dict(scene):
    tr = scene["track"]
    tr2 = camera.CameraTrack.from_dict(tr.to_dict())
    for t in (1.0, 8.0, 12.0, 20.0):
        a, b = tr.H_at(t), tr2.H_at(t)
        assert (a is None) == (b is None)
        if a is not None:
            assert np.allclose(a, b)


def _seg(t0, t1, H, ok=True, reason=None):
    return camera.CameraSegment(t0, t1, H, ok, reason)


def test_H_at_interpolates_between_close_samples():
    H0 = cs.view_h()
    H1 = court._norm(np.array([[1, 0, 0.01], [0, 1, 0], [0, 0, 1.0]]) @ H0)
    tr = camera.CameraTrack([_seg(0, 1, H0), _seg(1, 2, H1)])
    mid = tr.H_at(1.0)
    p0, p1, pm = (cs.project(h, [(6.7, 3.05)])[0] for h in (H0, H1, mid))
    assert np.allclose(pm, (p0 + p1) / 2, atol=1e-4)
    assert np.allclose(tr.H_at(0.5), H0)


def test_H_at_does_not_blend_across_a_jump():
    H0 = cs.view_h()
    H1 = court._norm(np.array([[1, 0, 0.2], [0, 1, 0], [0, 0, 1.0]]) @ H0)
    tr = camera.CameraTrack([_seg(0, 1, H0), _seg(1, 2, H1)])
    assert np.allclose(tr.H_at(0.9), H0)
    assert np.allclose(tr.H_at(1.1), H1)


def test_skipped_merges_runs_and_H_at_outside():
    H0 = cs.view_h()
    tr = camera.CameraTrack([_seg(0, 1, None, False, "rotated"), _seg(1, 2, None, False, "rotated"),
                             _seg(2, 3, H0), _seg(3, 4, None, False, "camera_moved")])
    sk = tr.skipped()
    assert [(s.t0, s.t1, s.reason) for s in sk] == [(0, 2, "rotated"), (3, 4, "camera_moved")]
    assert tr.H_at(1.5) is None
    assert tr.H_at(-5) is None
    assert np.allclose(tr.H_at(2.5), H0)


def test_short_gap_inside_rotated_part_counts_as_rotated():
    H0 = cs.view_h()
    r = lambda t: (t, None, False, "rotated", 0.0)  # noqa: E731
    m = lambda t: (t, None, False, "camera_moved", 0.0)  # noqa: E731
    ok = lambda t: (t, H0, True, None, 0.9)  # noqa: E731
    tr = camera._segments([r(0), r(1), m(2), r(3), ok(4), ok(5)], 6.0)
    assert [(s.t0, s.t1, s.reason) for s in tr.skipped()] == [(0.0, 3.5, "rotated")]
    # длинный кусок без корта между повернутыми не трогаем
    tr = camera._segments([r(0)] + [m(t) for t in range(1, 8)] + [r(8), ok(9)], 10.0)
    assert [s.reason for s in tr.skipped()] == ["rotated", "camera_moved", "rotated"]
