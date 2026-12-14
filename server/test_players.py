import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from server import players
from server.player_model.camera import UNIT, Camera, homography, project
from server.player_model.court import find_corners
from server.player_model.pose import Person, people


def person(x, y, color=(0.2, 0.3, 0.4)):
    return Person(
        np.array([x, y]), np.array([x - 0.04, y - 0.20, x + 0.04, y]), np.array(color), [[x, y - 0.10]], 0.9
    )


def test_offscreen_corners_and_invalid_order():
    corners = [[-0.25, 0.6], [0.15, 0.4], [0.96, 0.55], [1.32, 1.57]]
    matrix = homography(corners)
    np.testing.assert_allclose([project(matrix, xy) for xy in corners], UNIT, atol=1e-6)
    with pytest.raises(ValueError):
        homography(corners[::-1])
    with pytest.raises(ValueError):
        homography(corners[:3] + [corners[1]])


def test_projected_grid_behind_baseline():
    frame = np.full((540, 960, 3), (30, 115, 40), np.uint8)
    corners = np.float32([[0.378, 0.33], [0.622, 0.33], [0.818, 0.81], [0.182, 0.81]])
    camera = np.linalg.inv(homography(corners))

    def line(a, b):
        def pixel(xy):
            return tuple(np.int32(project(camera, xy) * [960, 540]))

        cv2.line(frame, pixel(a), pixel(b), (230, 230, 230), 2)

    for x in [0, 0.075, 0.925, 1]:
        line((x, 0), (x, 1))
    for y in [0, 0.057, 0.352, 0.648, 0.943, 1]:
        line((0, y), (1, y))
    line((0.5, 0), (0.5, 0.352))
    line((0.5, 1), (0.5, 0.648))
    np.testing.assert_allclose(find_corners(frame, []), corners, atol=0.03)


def test_compensate_pan_or_suppress_map_after_cut():
    rng = np.random.default_rng(42)
    image = rng.integers(0, 255, (360, 640, 3), dtype=np.uint8)
    camera = Camera(image, [])
    pan = cv2.warpAffine(image, np.float32([[1, 0, 32], [0, 1, -18]]), (640, 360))
    np.testing.assert_allclose(project(camera.align(pan, []), [0.55, 0.45]), [0.5, 0.5], atol=0.01)
    assert camera.align(np.zeros_like(image), []) is None
    no_floor = image.copy()
    no_floor[180:] = 0
    assert camera.align(no_floor, []) is None
    rotated = cv2.warpAffine(image, cv2.getRotationMatrix2D((320, 180), 90, 1), (640, 360))
    assert camera.align(rotated, []) is None


def test_perspective_correction_matches_ground_landmarks():
    rng = np.random.default_rng(42)
    image = cv2.GaussianBlur(rng.integers(0, 255, (360, 640, 3), dtype=np.uint8), (3, 3), 0)
    camera = Camera(image, [])
    pixels = np.array([640, 360])
    corners = np.float32([[20, 3], [620, 12], [650, 355], [8, 357]])
    shift = cv2.getPerspectiveTransform(np.float32(UNIT * pixels), corners)
    tilted = cv2.warpPerspective(image, shift, tuple(pixels))
    alignment = camera.align(tilted, [])
    assert alignment is not None
    for xy in ([0.15, 0.8], [0.7, 0.7]):
        current = project(shift, xy * pixels) / pixels
        np.testing.assert_allclose(project(alignment, current), xy, atol=0.01)


def test_ankles_and_confident_wrists_with_letterbox():
    class Pose:
        def run(self, names, feed):
            assert feed["input"].shape == (1, 3, 640, 640)
            boxes = np.float32([[[50, 180, 400, 440, 0.9], [0, 0, 0, 0, 0]]])
            joints = np.zeros((1, 2, 17, 3), np.float32)
            joints[0, 0, 15:] = [[100, 420, 0.9], [220, 420, 0.9]]
            joints[0, 0, 9:11] = [[320, 320, 0.98], [500, 300, 0.10]]
            return boxes, joints

    found = people(Pose(), np.zeros((480, 960, 3), np.uint8))
    assert len(found) == 1
    assert found[0].wrists == [[0.5, 0.5]]
    np.testing.assert_allclose(found[0].foot, [0.25, (420 - 160 + 0.065 * 260) / 320])


def test_only_select_two_or_four_including_one_per_side():
    matrix = np.eye(3)
    team = [person(0.4, 0.3), person(0.6, 0.2), person(0.3, 0.7), person(0.6, 0.8)]
    assert players._select([], matrix) == []
    assert len(players._select(team[1:], matrix)) == 2
    assert len(players._select([person(1.3, 0.2), *team], matrix)) == 4


def test_associate_preserves_ids_through_crossing_and_does_not_invent_missing_rows():
    matrix = np.eye(3)
    tracks = [players._Track(mark, 0, matrix) for mark in [[0.4, 0.3], [0.6, 0.3]]]
    rows, wrists = [], []
    red, blue = (0, 0, 0.9), (0.9, 0, 0)
    frames = [
        [person(0.6, 0.3, blue), person(0.4, 0.3, red)],
        [person(0.47, 0.3, red), person(0.53, 0.3, blue)],
        [person(0.48, 0.3, blue)],
        [person(0.42, 0.3, blue), person(0.58, 0.3, red)],
    ]
    for i, found in enumerate(frames):
        players._associate(tracks, 0.15 * i, found, matrix, matrix, 1.78, rows, wrists)
    assert [r[2] for r in rows if r[1] == 0] == [0.4, 0.47, 0.58]
    assert [r[2] for r in rows if r[1] == 1] == [0.6, 0.53, 0.48, 0.42]
    assert len(wrists) == len(rows)


def test_camera_loss_suppresses_markers_wrists_and_zones():
    matrix = np.eye(3)
    tracks = [players._Track(mark, 0, matrix) for mark in [[0.4, 0.3], [0.6, 0.7]]]
    rows, wrists = [], []
    found = [person(0.4, 0.3), person(0.6, 0.7)]
    players._associate(tracks, 0, found, matrix, matrix, 1.78, rows, wrists)
    for t in (0.13, 0.26, 15, 60):
        players._associate(tracks, t, found, None, matrix, 1.78, rows, wrists)
    assert len(rows) == len(wrists) == 2
    assert all(p.last == 0 for p in tracks)
    players._associate(tracks, 61, [person(1.15, 0.7)], matrix, matrix, 1.78, rows, wrists)
    assert len(rows) == 2


def test_end_change_requires_multiple_observations_and_preserves_numbers():
    matrix = np.eye(3)
    tracks = [players._Track(mark, 0, matrix) for mark in [[0.4, 0.3], [0.6, 0.7]]]
    rows, ends = [], players._Ends()
    red, blue = (0, 0, 0.9), (0.9, 0, 0)
    found = [person(0.4, 0.3, red), person(0.6, 0.7, blue)]
    players._associate(tracks, 0, found, matrix, matrix, 1.78, rows, None, ends)
    switched = [person(0.35, 0.25, blue), person(0.65, 0.75, red)]
    players._associate(tracks, 1, switched, matrix, matrix, 1.78, rows, None, ends)
    assert len(rows) == 2
    for i in range(10):
        players._associate(tracks, 8 + 0.13 * i, switched, matrix, matrix, 1.78, rows, None, ends)
    assert len(rows) > 2
    assert all((row[1] == 0) == (row[5] > 0.5) for row in rows[2:])
    players._associate(tracks, 12, switched, matrix, matrix, 1.78, rows, None, ends)
    ends.discard_transitions(rows, 0)
    assert [row[0] for row in rows] == [0, 0, 12, 12]


@pytest.mark.parametrize("scenario", ["change", "pause", "partial", "brief", "one_side", "glimpse", "gap"])
def test_returning_partners_disambiguate_similar_opponents(scenario):
    matrix = np.eye(3)
    marks = [(0.3, 0.3), (0.7, 0.3), (0.3, 0.7), (0.7, 0.7)]
    tracks = [players._Track(mark, 0, matrix) for mark in marks]
    rows, ends = [], players._Ends()
    colors = [(0, 0, 0), (1, 0, 0), (0.28, 0, 0), (0, 1, 0)]
    initial = [person(*xy, shirt) for xy, shirt in zip(marks, colors)]
    players._associate(tracks, 0, initial, matrix, matrix, 1.5, rows, None, ends)
    # Opponents on the left look identical at the same end. Both other
    # players get a blue cast after crossing. Either alone is insufficient.
    returning = [initial[0], person(*marks[1], (0, 1, 0.3)), initial[2], person(*marks[3], (1, 0, 0.3))]
    if scenario == "pause":
        returning = initial
    if scenario == "partial":
        returning = returning[:-1]
    if scenario == "one_side":
        tracks[3].last = 9.5
    start = 1 if scenario == "brief" else 10
    for i in range(10 if scenario == "glimpse" else 26):
        t = start + 0.13 * i
        if scenario == "gap" and i >= 13:
            t += 10
        players._associate(tracks, t, returning, matrix, matrix, 1.5, rows, None, ends)
        if i < 20:
            assert not ends.changes
    assert len(ends.changes) == int(scenario == "change")
    for p, (_, y) in zip(tracks, marks):
        assert (p.side > 0) == ((y > 0.5) != (scenario == "change"))


def test_missing_manual_marker_does_not_prevent_other_players_changing_ends():
    matrix = np.eye(3)
    # A legacy manual setup can interleave the two teams. The fourth marker
    # is consistently occluded and has no usable appearance at initialization.
    marks = [(0.3, 0.3), (0.3, 0.7), (0.7, 0.3), (0.7, 0.7)]
    tracks = [players._Track(mark, 0, matrix) for mark in marks]
    rows, ends = [], players._Ends()
    colors = [(0.9, 0, 0), (0, 0.9, 0), (0, 0, 0.9)]
    initial = [person(x, y, color) for (x, y), color in zip(marks, colors)]
    switched = [person(x, 1 - y, color) for (x, y), color in zip(marks, colors)]
    players._associate(tracks, 0, initial, matrix, matrix, 1.78, rows, None, ends)
    for i in range(10):
        players._associate(tracks, 8 + i * 0.13, switched, matrix, matrix, 1.78, rows, None, ends)
    players._associate(tracks, 12, switched, matrix, matrix, 1.78, rows, None, ends)
    ends.discard_transitions(rows, 0)
    assert len(ends.changes) == 1
    assert [(p[1], p[5]) for p in rows if p[0] == 12] == [(0, 0.7), (1, 0.3), (2, 0.7)]


def test_opponents_with_similar_kits_after_break_need_evidence_of_ends():
    matrix = np.eye(3)
    marks = [(0.3, 0.3), (0.7, 0.3), (0.3, 0.7), (0.7, 0.7)]
    tracks = [players._Track(mark, 0, matrix) for mark in marks]
    rows, wrists, ends = [], [], players._Ends()
    initial = [person(x, y, (c, 0.2, 0.2)) for (x, y), c in zip(marks, [0.15, 0.85, 0.16, 0.86])]
    for p, shoe in zip(initial, [0.1, 0.1, 0.8, 0.8]):
        p.shoes = shoe
    switched = [person(p.foot[0], 1 - p.foot[1], p.shirt) for p in initial]
    for t in (0, 0.13, 0.26):
        players._associate(tracks, t, initial, matrix, matrix, 1.78, rows, wrists, ends)
    assert len(rows) == len(wrists) == 12
    # Shoes are hidden after a break. Shirt colors alone would give all four
    # opponents the old occupants' IDs even with only one person in view.
    for t, found in [(8, switched[:1]), (8.13, switched), (12, switched)]:
        players._associate(tracks, t, found, matrix, matrix, 1.78, rows, wrists, ends)
    assert len(rows) == len(wrists) == 12
    for p, old in zip(switched, initial):
        p.shoes = old.shoes
    for i in range(10):
        players._associate(tracks, 13 + i * 0.13, switched, matrix, matrix, 1.78, rows, wrists, ends)
    assert len(ends.changes) == 1
    assert [(p[1], p[5]) for p in rows[-4:]] == [(0, 0.7), (1, 0.7), (2, 0.3), (3, 0.3)]


def test_unrecognized_players_can_support_motion_but_never_personal_events():
    from server.analysis import _runner_bins

    matrix = np.eye(3)
    colors = [(0.8, 0, 0), (0, 0.8, 0), (0, 0, 0.8), (0.75, 0.75, 0.75)]
    marks = [(0.3, 0.3), (0.7, 0.3), (0.3, 0.7), (0.7, 0.7)]
    tracks = [players._Track(mark, 0, matrix) for mark in marks]
    rows, wrists, ends, support = [], [], players._Ends(), players._Support(2)
    initial = [person(x, y, color) for (x, y), color in zip(marks, colors)]
    players._associate(tracks, 0, initial, matrix, matrix, 1.78, rows, wrists, ends, support)
    for i in range(5):
        unknown = [person(x, 0.7 + 0.02 * i, (0.2, 0.4, 0.3)) for x in (0.3, 0.7)]
        players._associate(
            tracks, 8 + 0.13 * i, initial[:2] + unknown, matrix, matrix, 1.78, rows, wrists, ends, support
        )
    assert len(rows) == len(wrists) == 14
    assert all(r[1] in (0, 1) for r in rows[4:] + wrists[4:])
    extra = support.confirmed()
    assert len(extra) == 10 and all(r[1] < 0 for r in extra)
    assert len({(p[0], *p[2:4]) for p in rows + extra}) == 24
    assert len(_runner_bins(extra)[16]) == 2


def test_anonymous_steps_require_both_halves_and_restart_at_gaps_and_overlap():
    support = players._Support(2)
    matrix = np.eye(3)

    def frame(t, *marks, used=()):
        observations = players._observations([person(*p) for p in marks], matrix, matrix)
        support.add(t, observations, set(used))

    left, right, back = (0.3, 0.3), (0.7, 0.3), (0.3, 0.7)
    for i in range(4):
        frame(0.13 * i, left, right)
        frame(0.13 * i + 0.05, left, right, (0.4, 0.2), back, used=[3])
    assert not support.rows
    for i in range(3):
        frame(3 + 0.13 * i, left, right, back, (1.04, 0.7), used=[2])
    first = support.confirmed()
    assert len(first) == 6 and all(0 <= p[4] <= 1 for p in first)
    for i in range(3):
        frame(5 + 0.13 * i, left, right, back, used=[2])
    second = support.confirmed()[6:]
    assert len(second) == 6 and {r[1] for r in first}.isdisjoint(r[1] for r in second)
    frame(5.39, (0.26, 0.3), (0.34, 0.3), back, used=[2])
    assert {r[1] for r in support.rows[-2:]}.isdisjoint(r[1] for r in second)


def test_similar_shirts_after_long_gap_require_distinguishing_evidence():
    matrix = np.eye(3)
    tracks = [players._Track(mark, 0, matrix) for mark in [[0.4, 0.3], [0.6, 0.3]]]
    rows = []
    left, right = person(0.4, 0.3), person(0.6, 0.3)
    left.shoes, right.shoes = 0.8, 0.2
    players._associate(tracks, 0, [left, right], matrix, matrix, 1.78, rows, None)
    players._associate(tracks, 20, [person(0.5, 0.3)], matrix, matrix, 1.78, rows, None)
    assert len(rows) == 2
    left, right = person(0.4, 0.3), person(0.6, 0.3)
    left.shoes, right.shoes = 0.2, 0.8
    players._associate(tracks, 21, [left, right], matrix, matrix, 1.78, rows, None)
    assert [(r[1], r[2]) for r in rows[2:]] == [(0, 0.6), (1, 0.4)]


def test_progress_can_cancel_before_model_download():
    def stop(n):
        assert n == 0
        raise InterruptedError()

    with pytest.raises(InterruptedError):
        players.track("", 0, UNIT, [[0.5, 0.2], [0.4, 0.7]], stop)


@pytest.mark.skipif(os.getenv("BADMINTON_TEST_PLAYER_MODEL") != "1", reason="Uses real model and clip")
def test_local_match():
    path = Path(__file__).parents[1] / "web/public/doubles.mp4"
    marks = players.detect(str(path), 0)
    assert len(marks["players"]) == 4
    progress, wrists, projections = [], [], []
    rows = players.track(
        str(path), 0, **marks, progress=progress.append, wrists=wrists, projections=projections
    )
    planes = {t: np.asarray(c + [1]).reshape(3, 3) for t, *c in projections}
    mapped = [p for p in rows if p[4] is not None]
    assert len(planes) >= 100
    for t, _, x, y, u, v, _ in mapped:
        np.testing.assert_allclose(project(planes[t], (u, v)), (x, y), atol=0.00015)
    assert progress == sorted(progress) and progress[0] == 0 and progress[-1] == 1
    assert {r[1] for r in rows} == set(range(4)) and len(wrists) > 500
    assert all(0 <= v <= 1 for row in rows for v in row[2:] if v is not None)
    assert all(row[2] < 0.32 for row in rows if row[1] == 1 and 37 < row[0] < 41)
    assert len({(row[0], row[1]) for row in rows}) == len(rows)
    json.dumps([rows, wrists], allow_nan=False)


def test_ground_projection_inverts_camera_motion_and_never_fills_registration_gaps():
    corners = [[-0.18, 0.52], [0.26, 0.43], [0.92, 0.57], [1.32, 1.57]]
    court = homography(corners)
    moved = np.array([[1.03, 0.01, 0.03], [-0.01, 0.98, 0.04], [0.03, 0.02, 1.0]])
    invalid = np.zeros((3, 3))
    frames = {2.0: moved, 1.0: np.eye(3), 3.0: None, 4.0: invalid, 5.0: moved}
    feet = [[t, 0, 0.38, 0.61, 0.4, 0.3, 0.9] for t in (1.0, 2.0, 3.0, 4.0)]
    feet.append([5.0, 0, 0.5, 0.61, None, None, 0.9])
    projected = players._court_frames(court, frames, feet)
    assert [row[0] for row in projected] == [1, 2]
    for t, *values in projected:
        floor_to_frame = np.array(values + [1]).reshape(3, 3)
        xy = project(floor_to_frame, [0.4, 0.3])
        np.testing.assert_allclose(project(court, project(frames[t], xy)), [0.4, 0.3], atol=1e-5)
    assert players._court_frames(court, frames, []) == []
    json.dumps(projected, allow_nan=False)
