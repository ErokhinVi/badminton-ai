"""Elevated net as a cross-check on incomplete court registrations."""

import cv2
import numpy as np
import pytest

from server.player_model.calibration import _markers
from server.player_model.camera import UNIT, homography
from server.player_model.court import SHORT
from server.player_model.linefit import GRID
from server.player_model.net_check import Sample, _net, review
from server.player_model.pose import Person


def _camera(view, height, distance, aspect=16 / 9):
    theta = np.radians(view)
    tilt = np.arctan2(height - 1.3, distance)
    c, s = np.cos(tilt), np.sin(tilt)
    a, b = np.cos(theta), np.sin(theta)

    def project(xy, z=0):
        u, v = ((np.array(xy) - 0.5) * [6.1, 13.4] @ np.array([[a, b], [-b, a]])).T
        y = (v - distance) * s - (z - height) * c
        w = (distance - v) * c - (z - height) * s
        return np.stack([u / w, y * aspect / w], axis=-1) * 0.86 + 0.5

    return project


@pytest.mark.parametrize(
    "view,height,aspect", [(0, 1.3, 16 / 9), (34, 4, 16 / 9), (-51, 2, 9 / 16), (85, 6, 16 / 9)]
)
def test_net_top_uses_the_physical_height_not_a_vertical_pixel_offset(view, height, aspect):
    project = _camera(view, height, 12, aspect)
    matrix = np.linalg.inv(homography(project(UNIT)))
    ground, high, error = _net((matrix / matrix[2, 2])[None], aspect)
    posts = np.array([[0, 0.5], [1, 0.5]])
    np.testing.assert_allclose(ground[0], project(posts), atol=0.001)
    np.testing.assert_allclose(high[0], project(posts, 1.55), atol=0.02)
    assert error[0] < 0.05


def _low_angle(view, shift, mirror=False):
    project = _camera(view, 1.4, 13)
    gray = np.full((540, 960), 70, np.uint8)

    def pixels(xy, height=0):
        return tuple(np.rint(project(xy, height) * [960, 540]).astype(int))

    for a, b in GRID:
        cv2.line(gray, pixels(a[:2]), pixels(b[:2]), 235, 2, 16)
    for x in (0, 1):
        cv2.line(gray, pixels([x, 0.5]), pixels([x, 0.5], 1.55), 10, 4, 16)
    cv2.line(gray, pixels([0, 0.5], 1.55), pixels([1, 0.5], 1.55), 247, 2, 16)

    def corners(dy):
        return project(UNIT + [0, dy])

    people = []
    for p in ([0.27, 0.28], [0.72, 0.24], [0.31, 0.69], [0.65, 0.74]):
        xy = project(p)
        box = np.r_[xy - [0.032, 0.18], xy + [0.032, 0]]
        people.append(Person(xy, box, np.zeros(3), [], 0.95))
    wrong = corners(shift)
    truth = corners(0)
    if mirror:
        wrong, truth = (c[[1, 0, 3, 2]] * [-1, 1] + [1, 0] for c in (wrong, truth))
        gray = cv2.flip(gray, 1)
        for p in people:
            p.foot[0] = 1 - p.foot[0]
            p.box[::2] = 1 - p.box[[2, 0]]
    group = [
        Sample(t, gray, None, people, np.array([0.04, 0.16]), np.array([0.83, 0.72]), [wrong], True)
        for t in (1, 3, 5)
    ]
    return truth, group


@pytest.mark.parametrize("view,mirror", [(0, False), (15, True), (-20, False)])
@pytest.mark.parametrize("shift", [2 * SHORT - 1, 1 - 2 * SHORT])
def test_distinguishes_the_opposite_service_line_and_keeps_source_coordinates(view, mirror, shift):
    truth, samples = _low_angle(view, shift, mirror)
    result = review(None, samples, _markers)
    assert result is not None and len(result["players"]) == 4
    first = samples[0]
    np.testing.assert_allclose(result["corners"], truth * first.scale + first.offset, atol=2e-6)
    selected, _ = _markers(homography(truth), first.people)
    np.testing.assert_allclose(
        result["players"], [p.foot * first.scale + first.offset for p in selected], atol=1e-6
    )


def test_one_plausible_instant_cannot_reset_calibration():
    truth, group = _low_angle(0, 0.0)
    assert review(None, group, _markers)
    group[1].options = []
    group[2].options = []
    assert not review(None, group, _markers)
    group[1].options = [truth]
    group[1].people = group[1].people[:1]
    group[2].people = group[2].people[:1]
    assert not review(None, group, _markers)


def test_do_not_mix_unregistered_angles():
    _, group = _low_angle(0, 0.0)
    group[1].gray = np.full_like(group[1].gray, 25)
    group[2].gray = np.full_like(group[2].gray, 220)
    assert not review(None, group, _markers)


def test_one_pose_duplicated_under_the_same_timestamp_is_not_evidence():
    _, group = _low_angle(0, 0.0)
    assert review(None, group, _markers)
    assert review(None, [group[0]] * 3, _markers) is None
