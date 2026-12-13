"""Regression tests for automatic marker selection without downloading weights."""

import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from server.player_model import calibration
from server.player_model.camera import homography, project
from server.player_model.pose import Person


def _scene(corners, positions, *, tennis=False):
    """Render a regulation court including the two disconnected centre lines."""
    frame = np.full((540, 960, 3), (30, 115, 40), np.uint8)
    matrix = np.linalg.inv(homography(corners))

    def mark(a, b):
        def pixel(xy):
            return tuple(np.rint(project(matrix, xy) * [960, 540]).astype(int))

        cv2.line(frame, pixel(a), pixel(b), (230, 230, 230), 2, cv2.LINE_AA)

    for x in [0, 1]:
        mark((x, 0), (x, 1))
    for y in [0, 1]:
        mark((0, y), (1, y))
    if tennis:
        for x in [0.125, 0.875]:
            mark((x, 0), (x, 1))
        for y in [0.23, 0.77]:
            mark((0.125, y), (0.875, y))
        mark((0.5, 0.23), (0.5, 0.77))
    else:
        for x in [0.0754, 0.9246]:
            mark((x, 0), (x, 1))
        for y in [0.0567, 0.3522, 0.6478, 0.9433]:
            mark((0, y), (1, y))
        mark((0.5, 0), (0.5, 0.3522))
        mark((0.5, 1), (0.5, 0.6478))

    found = []
    for xy in positions:
        x, y = project(matrix, xy)
        found.append(
            Person(np.array([x, y]), np.array([x - 0.04, y - 0.2, x + 0.04, y]), np.zeros(3), [], 0.92)
        )
    return frame, found


@pytest.mark.parametrize("mirror", [False, True])
def test_cropped_side_view_selects_both_pairs_in_court_order(mirror):
    corners = [[-0.04, 0.59], [0.32, 0.51], [0.97, 0.66], [2.65, 3.8]]
    positions = [[0.7, 0.74], [0.6, 0.33], [1.3, 0.75], [0.2, 0.25], [0.4, 0.65]]
    if mirror:
        corners = [[1 - x, y] for x, y in np.array(corners)[[1, 0, 3, 2]]]
        positions = [[1 - x, y] for x, y in positions]
    frame, found = _scene(corners, positions)
    view = calibration._view(2.0, frame, found)
    assert view is not None
    assert calibration._choose([None, view]) is None
    matrix = homography(view.corners)
    projected = [project(matrix, p.foot) for p in view.markers]
    order = [1, 3, 0, 4] if mirror else [3, 1, 4, 0]
    np.testing.assert_allclose(projected, [positions[i] for i in order], atol=0.025)
    assert view.corners[2 if mirror else 3, 1] > 1


def test_singles_not_augmented_with_spectators_and_no_fictitious_grid():
    corners = [[0.378, 0.33], [0.622, 0.33], [0.818, 0.81], [0.182, 0.81]]
    frame, found = _scene(corners, [[0.4, 0.65], [0.6, 0.33], [1.3, 0.75]])
    view = calibration._view(2.0, frame, found)
    assert view is not None and len(view.markers) == 2
    np.testing.assert_allclose(view.corners, corners, atol=0.015)
    assert calibration._view(2.0, frame, []) is None
    assert calibration._view(2.0, np.zeros_like(frame), found) is None


def test_tennis_markings_are_not_a_badminton_court_even_with_two_pairs():
    corners = [[-0.04, 0.59], [0.32, 0.51], [0.97, 0.66], [2.65, 3.8]]
    positions = [[0.15, 0.22], [0.62, 0.35], [0.40, 0.63], [0.77, 0.75]]
    frame, found = _scene(corners, positions, tennis=True)
    assert calibration._view(2.0, frame, found) is None


def test_video_without_usable_lines_returns_none_and_reports_progress(tmp_path, monkeypatch):
    path = str(tmp_path / "empty.avi")
    writer = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"MJPG"), 30, (320, 180))
    try:
        for _ in range(20):
            writer.write(np.zeros((180, 320, 3), np.uint8))
    finally:
        writer.release()
    monkeypatch.setattr(calibration, "model", lambda _: object())
    monkeypatch.setattr(calibration, "people", lambda *args: [])
    progress = []
    assert calibration.calibrate(path, progress.append) is None
    assert progress == sorted(progress) and progress[0] == 0 and progress[-1] == 1


def test_outlier_unsupported_by_other_frames_cannot_win():
    shape = calibration.LANDMARKS[:, :2]
    corners = np.array([[0.4, 0.31], [0.6, 0.31], [0.8, 0.85], [0.2, 0.85]])
    _, pair = _scene(corners, [[0.3, 0.25], [0.5, 0.75]])
    first = calibration._View(1.0, corners, pair, 7, shape, 300.0)
    second = calibration._View(2.0, corners, pair, 8, shape + 0.01, 300.0)
    unrelated = calibration._View(3.0, corners, pair, 12, shape[:, ::-1], 300.0)
    assert calibration._choose([first, unrelated]) is None
    assert calibration._choose([first, unrelated, second])["at"] == 2.0


def test_progress_can_cancel_before_model_download():
    def cancel(fraction):
        assert fraction == 0.0
        raise InterruptedError()

    with pytest.raises(InterruptedError):
        calibration.calibrate("", cancel)


@pytest.mark.skipif(os.getenv("BADMINTON_TEST_PLAYER_MODEL") != "1", reason="Uses local RTMO and match clip")
def test_real_doubles_clip_without_spectators():
    path = Path(__file__).parents[1] / "web/public/doubles.mp4"
    progress = []
    result = calibration.calibrate(str(path), progress.append)
    assert result is not None
    assert progress == sorted(progress) and progress[0] == 0 and progress[-1] == 1
    assert round(result["at"] * 30) == pytest.approx(result["at"] * 30)
    assert len(result["boxes"]) == len(result["players"]) == 4
    matrix = homography(result["corners"])
    for i, ((x, y), box) in enumerate(zip(result["players"], result["boxes"])):
        assert box[0] <= x <= box[2] and box[1] <= y <= box[3]
        assert (project(matrix, (x, y))[1] < 0.5) == (i < 2)
        assert (x < 0.4) == (i < 2)
        if i >= 2:
            assert y > 0.5
    json.dumps(result, allow_nan=False)


def test_player_on_net_is_ambiguous():
    _, found = _scene([[0, 0], [1, 0], [1, 1], [0, 1]], [[0.72, 0.2], [0.24, 0.5]])
    assert calibration._markers(np.eye(3), found) is None


@pytest.mark.skipif(os.getenv("BADMINTON_TEST_PLAYER_MODEL") != "1", reason="Uses local RTMO and match clip")
def test_real_singles_low_side_camera_excludes_people_behind_court():
    path = Path(__file__).parents[1] / "web/public/singles.mp4"
    result = calibration.calibrate(str(path), lambda _: None)
    assert result is not None
    assert len(result["boxes"]) == len(result["players"]) == 2
    matrix = homography(result["corners"])
    far, near = result["players"]
    for foot, box in zip(result["players"], result["boxes"]):
        assert box[0] <= foot[0] <= box[2] and box[1] <= foot[1] <= box[3]
        assert all(0 <= p <= 1 for p in project(matrix, foot))
    # In this public clip the far player is to the right of the net post.
    assert far[0] > 0.5 > near[0]
    assert project(matrix, far)[1] < 0.5 < project(matrix, near)[1]


@pytest.mark.parametrize("start, expected", [(0, True), (310, True), (1300, False)])
def test_retry_after_a_long_setup_does_not_change_early_success(monkeypatch, start, expected):
    corners = [[0.38, 0.33], [0.62, 0.33], [0.82, 0.81], [0.18, 0.81]]
    image, markers = _scene(corners, [[0.4, 0.65], [0.6, 0.33]])
    ticks, updates = [], []

    class Recording:
        closed = False

        def get(self, prop):
            return 30 if prop == cv2.CAP_PROP_FPS else 30 * 1200

        def set(self, prop, n):
            assert prop == cv2.CAP_PROP_POS_FRAMES
            ticks.append(n)
            return True

        def read(self):
            return True, image

        def release(self):
            self.closed = True

    video = Recording()
    monkeypatch.setattr(calibration.cv2, "VideoCapture", lambda _: video)
    monkeypatch.setattr(calibration, "model", lambda _: object())
    monkeypatch.setattr(calibration, "people", lambda *_: markers if ticks[-1] >= start * 30 else [])
    result = calibration.calibrate("mock.mp4", updates.append)
    assert (result is not None) == expected
    if expected:
        assert start <= result["at"] < 1200
        assert len(result["players"]) == 2
    assert len(set(ticks)) == len(ticks) <= 28
    if start == 0:
        assert max(ticks) < 225 * 30
    assert video.closed
    assert updates[0] == 0 and updates[-1] == 1 and updates == sorted(updates)
