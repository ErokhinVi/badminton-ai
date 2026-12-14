"""Recover small players from pixels, without creating a second pair in singles."""

from copy import deepcopy
from types import SimpleNamespace

import numpy as np
import pytest

from server import players
from server.player_model import calibration
from server.player_model.distant import far_end
from server.test_calibration import _scene


def scene():
    corners = np.array([[0.38, 0.26], [0.59, 0.27], [0.83, 0.91], [0.14, 0.87]])
    image, group = _scene(corners, [[0.35, 0.7], [0.81, 0.81], [0.22, 0.2], [0.73, 0.28], [1.13, 0.45]])
    for p in group[2:4]:
        x, y = p.foot
        p.box = np.array([x - 0.018, y - 0.104, x + 0.016, y + 0.005])
        p.wrists = [[x + 0.005, y - 0.06]]
    return corners, image, group


def closeups(region, image, people):
    frames = deepcopy(people)
    shape = np.array(image.shape[:2][::-1])
    shift = np.array([region.left, region.top])
    for p in frames:
        p.foot = (p.foot * shape - shift) / region.size
        p.box = ((p.box.reshape(2, 2) * shape - shift) / region.size).ravel()
        p.wrists = [((w * shape - shift) / region.size).tolist() for w in p.wrists]
    return frames


@pytest.mark.parametrize("mirror", [True, False])
@pytest.mark.parametrize("reverse", [True, False])
def test_select_far_half_and_restore_detection_coordinates(mirror, reverse):
    corners, image, group = scene()
    if reverse:
        corners = np.roll(corners, 2, axis=0)
    if mirror:
        corners = corners[[1, 0, 3, 2]]
        corners[:, 0] = 1 - corners[:, 0]
        for p in group:
            p.box[[0, 2]] = 1 - p.box[[2, 0]]
            p.foot[0] = 1 - p.foot[0]
            p.wrists = [[1 - x, y] for x, y in p.wrists]
    found = [*group[:2], group[-1]]
    region = far_end(image.shape, corners, found)
    assert region is not None
    assert region.crop(image).shape[:2] == (region.size, region.size)
    zoomed = closeups(region, image, group[2:4])
    result = region.merge(image.shape, found, zoomed)
    assert len(result) == 5
    for p, q in zip(result[-2:], group[2:4], strict=True):
        np.testing.assert_allclose(p.foot, q.foot)
        np.testing.assert_allclose(p.box, q.box)
        np.testing.assert_allclose(p.wrists, q.wrists, atol=0.00001)


def test_zoom_needs_a_full_pair_and_an_unresolved_perspective():
    corners, image, group = scene()
    assert not far_end(image.shape, corners, group)
    assert not far_end(image.shape, corners, [group[1], group[2], group[-1]])
    assert not far_end(image.shape, [[0.1, 0.2], [0.8, 0.2], [0.8, 0.85], [0.1, 0.85]], group[:2])


def test_merge_keeps_one_detection_per_player_and_ignores_clipped_boxes():
    corners, image, group = scene()
    region = far_end(image.shape, corners, group[:3])
    zoomed = closeups(region, image, group[2:4])
    group[2].score = 0.38
    zoomed[1].box[3] = 0.999
    result = region.merge(image.shape, group[:3], zoomed)
    assert len(result) == 3 and result[2].score > group[2].score


def test_repeated_mark_does_not_count_one_detection_twice():
    _, image, group = scene()
    foot = group[0].foot
    assert players._matched(group[:1], [foot, foot + 0.01], image.shape[1] / image.shape[0]) == 1


@pytest.mark.parametrize("pair", [False, True])
def test_only_track_the_zoom_if_the_missing_markers_are_recovered(monkeypatch, pair):
    corners, image, group = scene()
    origins = group[:2]
    region = far_end(image.shape, corners, origins)
    marks = [p.foot for p in group[:4]]

    def detect(_session, patch):
        assert patch.shape == region.crop(image).shape
        return closeups(region, image, group[2 : (4 if pair else 3)])

    monkeypatch.setattr(players, "people", detect)
    detail = players._pose_detail(image, origins, corners, marks, None)
    assert (detail == region) is pair
    assert len(origins) == (4 if pair else 2)


def test_retry_requires_two_independent_measurements(monkeypatch):
    corners, image, group = scene()
    found = [*group[:2], group[-1]]
    retries = []
    for t in (2, 7):
        calibration._view(t, image, found, retries)
    assert len(retries) == 2
    calls = []
    video = SimpleNamespace(set=lambda _, k: calls.append(k), read=lambda: (True, image))
    monkeypatch.setattr(calibration, "people", lambda _, im: closeups(retries[0][1], image, group[2:4]))
    assert calibration._recheck_end(video, 30, None, retries[:1], lambda: None) is None
    assert not calls
    result = calibration._recheck_end(video, 30, None, retries, lambda: None)
    assert calls == [60, 210]
    assert len(result["players"]) == 4
    np.testing.assert_allclose(result["corners"], corners, atol=0.02)
