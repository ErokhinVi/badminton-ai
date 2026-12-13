"""Motion-assisted replay must never manufacture measurements or change the score."""

from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from server.contrast import _runs, recover_contrast
from server.motion import MotionGap, _pick, _shallow


def position(i):
    # A fast, decelerating return on a light wall.
    return round(200 + 38 * i - 0.75 * i**2), round(172 - 6 * i + 0.55 * i**2)


def anchors():
    rows = []
    for i in (-2, -1, 0, 9, 10, 11):
        x, y = position(i)
        rows.append([round((i + 2) / 30, 5), x / 960, y / 540, 0.76])
    return rows


def background():
    image = np.full((540, 960, 3), 166, np.uint8)
    for x in range(50, 960, 75):
        for y in range(35, 540, 80):
            cv2.rectangle(image, (x, y), (x + 7, y + 7), (93,) * 3, -1)
    # A stationary light is stronger than the shuttle.
    cv2.circle(image, (430, 140), 6, (244,) * 3, -1)
    return image


def frames(static=False):
    wall = background()
    for i in range(10):
        image = np.roll(wall, i * 2, axis=1)
        if not static and i != 4:
            cv2.ellipse(image, position(i), (7, 3), -5, 0, 360, (201,) * 3, -1)
        yield image


def test_camera_pan_and_lamp_are_not_a_flight():
    gap = MotionGap(960, 540)
    for i, image in enumerate(frames(static=True)):
        gap.add((i + 2) / 30, image)
    assert gap.points(anchors()) == []
    assert not gap.cut


def test_blurred_return_uses_only_visible_components():
    gap = MotionGap(960, 540)
    for i, image in enumerate(frames()):
        gap.add((i + 2) / 30, image)
    points = gap.points(anchors())
    assert len(points) >= 6
    assert len({p[0] for p in points}) == len(points)
    for t, x, y, q in points:
        i = round(t * 30) - 2
        assert 0 < i < 9 and i != 4
        assert (x * 960, y * 540) == pytest.approx(position(i), abs=2)
        assert 0 < q <= 1
    assert len(gap.images) <= 2


def test_discontinuity_discards_entire_segment():
    gap = MotionGap(960, 540)
    for i, image in enumerate(frames()):
        gap.add((i + 2) / 30, image if i < 6 else np.zeros_like(image))
    assert gap.cut
    assert gap.points(anchors()) == []


def test_no_search_across_camera_change_or_different_rallies():
    p = anchors()
    assert not list(_runs(p, [(0, 0.15), (0.20, 1)], [], True))
    assert not list(_runs(p, [(0, 1)], [(0.15, 0.22, 0.316)], True))
    assert list(_runs(p, [(0, 1)], [], True)) == [p]


def test_short_gap_is_side_view_only():
    p = anchors()
    for row in p[3:]:
        row[0] -= 0.13333
    assert list(_runs(p, [(0, 1)], [])) == []
    assert list(_runs(p, [(0, 1)], [], True)) == [p]


def test_independent_arc_requires_curvature_and_consistent_detections():
    arc = [(i, 295 + 8 * i, 121 + 0.37 * (i - 10) ** 2, 0.75) for i in range(2, 20)]
    assert _shallow(arc, 0, 27)
    assert not _shallow([(i, x, 151, q) for i, x, _, q in arc], 0, 27)
    assert not _shallow([(i, x, 260 - y, q) for i, x, y, q in arc], 0, 27)
    broken = list(arc)
    broken[5] = (7, 520, 93, 0.7)
    assert not _shallow(broken, 0, 27)
    # Both original anchors are close to the left edge, high and well
    # outside the path. Do not follow a shuttle on a neighbouring court.
    tracks = {i: [(i, x, y, q)] for i, x, y, q in arc}
    tracks.update({0: [(0, 43, 21, 1)], 27: [(27, 30, 31, 1)]})
    assert not _pick(tracks, 0, 27)


def test_two_missing_frames_in_a_smash_require_both_visible_marks():
    anchors = [
        [round((i + 2) / 30, 5), x / 960, y / 540, 0.6]
        for i, x, y in [
            (-2, 200, 75),
            (-1, 195, 85),
            (0, 190, 95),
            (3, 402, 148),
            (4, 442, 159),
            (5, 480, 169),
        ]
    ]
    assert list(_runs(anchors, [(0, 1)], [], True)) == [anchors]
    assert not list(_runs(anchors, [(0, 1)], []))
    weak = [p[:] for p in anchors]
    weak[2][3] = 0.17
    assert not list(_runs(weak, [(0, 1)], [], True))
    for absent in (None, 1, 2):
        study = MotionGap(960, 540)
        for i, (x, y) in enumerate([(190, 95), (278, 117), (345, 134), (402, 148)]):
            image = background()
            if i != absent:
                cv2.ellipse(image, (x, y), (13, 2), 14, 0, 360, (201,) * 3, -1)
            study.add((i + 2) / 30, image)
        points = study.points(anchors)
        if absent:
            assert not points
        else:
            assert [round(t * 30) for t, *_ in points] == [3, 4]
            for (_, x, y, _), expected in zip(points, [(278, 117), (345, 134)]):
                assert (x * 960, y * 540) == pytest.approx(expected, abs=2)


def test_return_through_measurements_without_connecting_an_unrelated_object():
    marks = {
        -1: [(-1, 466, 205, 1)],
        0: [(0, 487, 209, 1)],
        1: [(1, 523, 221, 0.83)],
        2: [(2, 551, 232, 0.86)],
        3: [(3, 577, 243, 0.86)],
        4: [(4, 526, 189, 0.86)],
        5: [(5, 479, 162, 0.70)],
        10: [(10, 372, 80, 1)],
        11: [(11, 361, 74, 1)],
    }
    assert [p[0] for p in _pick(marks, 0, 10)] == [1, 2, 3, 4, 5]
    assert not _pick({**marks, 3: []}, 0, 10)
    assert not _pick({**marks, 4: [(4, 526, 189, 0.31)]}, 0, 10)
    assert not _pick({**marks, 11: [(11, 383, 74, 1)]}, 0, 10)
    assert not _pick({**marks, 10: [(10, 372, 224, 1)], 11: [(11, 361, 220, 1)]}, 0, 10)


def test_integrated_search_decodes_same_window_once(monkeypatch):
    stamps = []
    sequence = list(frames())

    def read():
        return True, sequence[len(stamps) - 1]

    def get(key):
        return {
            cv2.CAP_PROP_FRAME_WIDTH: 960,
            cv2.CAP_PROP_FRAME_HEIGHT: 540,
            cv2.CAP_PROP_FPS: 30,
            cv2.CAP_PROP_POS_MSEC: 1000 * (len(stamps) + 1) / 30,
        }[key]

    reader = SimpleNamespace(
        isOpened=lambda: True,
        set=lambda *_: True,
        get=get,
        grab=lambda: stamps.append(len(stamps)) is None,
        retrieve=read,
        release=lambda: stamps.append("done"),
    )
    monkeypatch.setattr(cv2, "VideoCapture", lambda _: reader)
    points = recover_contrast("local", anchors(), [(0, 1)], [], lambda _: None, side_view=True)
    assert len(points) >= 6 and len(stamps) == 11 and stamps[-1] == "done"
    assert all(anchors()[2][0] < p[0] < anchors()[3][0] for p in points)
