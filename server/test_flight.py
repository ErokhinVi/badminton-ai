from types import SimpleNamespace

import cv2
import numpy as np

from server.contrast import _runs, _walk, highlights, recover_contrast
from server.flight import Arc, alternatives, complete_flights, restore


def point(n, x, y=0.28, score=0.8):
    return [round(n / 30, 5), x, y, score]


def test_extension_preserves_primary_detections_suppression_and_rally_limits():
    leg = [point(t, 0.2 + 0.013 * t) for t in range(18)]
    arc = Arc(20, leg, 14, 6.0)
    original = [leg[3], leg[4]]
    result = restore([arc, arc], original, [], [(0.1, 0.5)], suppressed=[leg[8][0]])
    assert result == leg[5:8] + leg[9:15]
    assert not restore([arc], [], [], [(0, 1)])
    assert not restore([arc], [point(4, 0.92)], [], [(0, 1)])


def test_second_court_and_stationary_shapes_do_not_create_independent_trails():
    poses = [[i / 10, 0, 0.2, 0.6, 0.35, 0.3, 0.92] for i in range(6)]
    path = [point(i, 0.84, 0.12 + 0.018 * i) for i in range(20)]
    leg = Arc(22, path, 14, 4.0)
    assert not restore([leg], [], poses, [(0, 1)])
    path = [point(i, 0.14 + 0.023 * i) for i in range(15)]
    assert not restore([Arc(14, path, 0, 4.0)], [], poses, [(0, 1)])
    assert restore([Arc(14, path, 12, 4.0)], [], poses, [(0, 1)]) == path


def test_portrait_recovers_drop_only_with_receiver_and_confirmed_return():
    samples = [[i / 10, 0, 0.53, 0.6, 0.61, 0.7, 0.84] for i in range(8)]
    path = [point(t, 0.46 + t * 0.002, 0.30 + t * 0.011) for t in range(17)]
    arc = Arc(18, path, 6, 2.4)
    following = [point(22, 0.43, 0.30)]

    def extend(poses, observed, views):
        return restore([arc], observed, poses, [(0, 1)], viewports=views)

    portrait = [[0, 1, 0.32]]
    assert extend(samples, following, portrait) == path
    assert not extend(samples, [], portrait)
    assert not extend([], following, portrait)
    assert not extend(samples, following, [])
    assert not extend(samples, following, [[0.38, 1, 0.32]])


def test_source_coordinates_and_deduplication_of_overlapping_legs():
    from server.shuttle import Peak

    points = [Peak(t, 128 + t, 145, 0.76, True) for t in range(12)]
    branches = [(19, 12, 5, points), (10, 9, 5, points[2:])]
    values = list(alternatives(branches, [i / 30 for i in range(12)], (0.30, 0)))
    assert len(values) == 1 and len(values[0].points) == 12
    first = values[0].points[0]
    assert abs(first[1] - (0.3 + 0.4 * 128.5 / 512)) < 1e-6 and abs(first[2] - 145.5 / 288) < 1e-6


def test_low_contrast_search_tracks_a_moving_source_not_a_wall_or_a_gap():
    image = np.full((64, 120), 163, np.uint8)
    cv2.circle(image, (57, 31), 3, 196, -1)
    dots = highlights(image, 100, 200)
    assert len(dots) == 1 and abs(dots[0][0] - 157) < 0.5 and abs(dots[0][1] - 231) < 0.5
    assert highlights(np.full_like(image, 161), 0, 0) == []
    moving = [(i / 30, [(155 + i * 5, 220, 0.71)]) for i in range(2, 12)]
    trace = _walk(moving, [(0, 155, 220, 0.74), (1 / 30, 160, 220, 0.74)], 1 / 30)
    assert len(trace) == 10
    assert all((x, y, q) in seen for (t, x, y, q), (_, seen) in zip(trace, moving))
    assert _walk(moving[3:], [(0, 155, 220, 0.71), (1 / 30, 160, 220, 0.71)], 1 / 30) == []
    assert (
        _walk([(i / 30, dots) for i in range(2, 10)], [(0, 157, 231, 0.75), (1 / 30, 157, 231, 0.75)], 1 / 30)
        == []
    )


def test_contrast_search_does_not_cross_a_rotation_or_a_rally():
    pts = [point(i, 0.32 + 0.005 * i) for i in (0, 1, 2, 13, 14, 15)]
    assert len(list(_runs(pts, [(0, 1)], []))) == 1
    assert list(_runs(pts, [(0, 0.2), (0.3, 1)], [])) == []
    assert list(_runs(pts, [(0, 1)], [(0.15, 1, 0.32)])) == []
    assert recover_contrast("unused", pts, [(0, 0.2), (0.3, 1)], [], lambda _: None) == []


def test_decode_only_the_missing_interval(monkeypatch):
    stamps = []

    def grab():
        stamps.append(None)
        return True

    def retrieve():
        img = np.full((540, 960, 3), 168, np.uint8)
        cv2.circle(img, (302 + len(stamps) * 8, 195), 3, (199, 199, 199), -1)
        return True, img

    def get(key):
        return {
            cv2.CAP_PROP_FRAME_WIDTH: 960,
            cv2.CAP_PROP_FRAME_HEIGHT: 540,
            cv2.CAP_PROP_FPS: 30,
            cv2.CAP_PROP_POS_MSEC: 1000 * (2 + len(stamps)) / 30,
        }[key]

    reader = SimpleNamespace(
        get=get,
        set=lambda *args: None,
        isOpened=lambda: True,
        grab=grab,
        retrieve=retrieve,
        release=lambda: stamps.append("done"),
    )
    monkeypatch.setattr(cv2, "VideoCapture", lambda _: reader)
    pts = [point(i, (286 + i * 8) / 960, 195 / 540) for i in (0, 1, 2, 13, 14, 15)]
    result = recover_contrast("local", pts, [(0, 1)], [], lambda _: None)
    assert len(result) == 10 and stamps[-1] == "done"
    assert result[0][0] == 0.1 and result[-1][0] == 0.4


def test_late_block_reveals_measured_descent_before_cut_only():
    pts = [point(i, 0.46 + i * 0.003, 0.305 + i * i * 0.0007) for i in range(22)]
    arc = Arc(21, pts, 19, 3.9)
    spans = [(0.01, 0.4)]
    visible = pts[:12]
    after, added = complete_flights(spans, visible, [arc], [], 22)
    assert added == pts[12:]
    assert after == [(0.01, 0.82)] and spans == [(0.01, 0.4)]
    assert complete_flights(spans, visible, [arc], [], 0.75)[0] == [(0.01, 0.75)]
    assert complete_flights(spans, visible, [arc], [], 22, viewports=[[0.5, 1, 0.315]]) == (spans, [])
    assert complete_flights(spans, visible, [arc], [], 22, suppressed={p[0] for p in pts[12:19]}) == (
        spans,
        [],
    )
    assert complete_flights(spans, visible, [], [], 22) == (spans, [])
    rows = [*spans, (1.9, 4)]
    updated, extra = complete_flights(rows, visible, [arc], [], 22)
    assert updated[0][1] <= 0.7 and all(p[0] < 0.7 for p in extra)


def test_another_courts_flight_and_rising_shuttle_do_not_extend_play():
    spans = [(0.01, 0.40)]
    flat = [point(i, 0.25 + 0.007 * i, 0.49 - 0.005 * i) for i in range(22)]
    assert complete_flights(spans, flat[:12], [Arc(17, flat, 16, 5.6)], [], 20) == (spans, [])
    foreign = [point(i, 0.81, 0.39 + i * i * 0.00065) for i in range(22)]
    assert complete_flights(spans, flat[:12] + foreign[12:], [Arc(24, foreign, 16, 5.6)], [], 20) == (
        spans,
        [],
    )
    assert complete_flights(spans, flat[:12], [Arc(24, foreign, 16, 5.6)], [], 20) == (spans, [])
