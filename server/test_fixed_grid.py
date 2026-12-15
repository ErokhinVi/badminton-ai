"""Cross-frame evidence under occlusion, different sports and zoomed pose crops."""

from dataclasses import replace
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from server import players
from server.player_model import calibration as ca
from server.player_model.distant import smaller_end
from server.player_model.fixed_grid import choose_reference, locate
from server.player_model.net_check import Sample, review
from server.test_distant import closeups, scene
from server.test_net_check import _low_angle


@pytest.fixture(autouse=True)
def experimental_vision(monkeypatch):
    monkeypatch.setenv("BADMINTON_EXPERIMENTAL_VISION", "1")


def test_a_clear_empty_frame_supports_paint_but_cannot_supply_a_marker():
    corners, image, _ = scene()
    group = []
    assert ca._view(3, image, [], samples=group) is None
    assert len(group) == 1 and not group[0].people and group[0].gray.max() > 100
    assert choose_reference(group, corners, ca._markers) is None
    assert locate(group) is None
    assert review(None, group, ca._markers) is None


@pytest.mark.parametrize("view,mirror", [(0, False), (15, True), (-20, False)])
def test_stationary_median_recovers_occluded_finite_stripes(view, mirror):
    truth, group = _low_angle(view, 0.0, mirror)
    for i, s in enumerate(group):
        s.options = []
        s.gray = s.gray.copy()
        x = 150 + 240 * i
        cv2.rectangle(s.gray, (x, 230), (x + 190, 535), 80, -1)
    result = locate(group)
    assert result is not None
    measured = ca.homography(result) @ np.linalg.inv(ca.homography(truth))
    grid = np.array([[x, y, 1.0] for x in (0.12, 0.5, 0.88) for y in (0.22, 0.5, 0.78)])
    p = grid @ measured.T
    error = np.linalg.norm((p[:, :2] / p[:, 2:] - grid[:, :2]) * [6.1, 13.4], axis=1)
    assert np.mean(error) < 0.35


def test_one_unobstructed_pose_is_insufficient_even_if_repeated():
    corners, group = _low_angle(0, 0.0)
    assert choose_reference([group[0]] * 3, corners, ca._markers) is None
    assert choose_reference(group, corners, ca._markers)
    group[1].gray = np.full_like(group[1].gray, 75)
    group[2].gray = np.full_like(group[2].gray, 80)
    assert choose_reference(group, corners, ca._markers) is None


def test_singles_need_a_clear_court_across_the_recording():
    corners, group = _low_angle(0, 0.0)
    singles = [replace(s, people=s.people[::2]) for s in group]
    assert choose_reference(singles, corners, ca._markers)
    crowded = [replace(s, people=s.people[:3]) for s in group]
    assert choose_reference(singles + crowded, corners, ca._markers) is None
    crowded = [replace(s, at=s.at + 1) for s in crowded]
    assert choose_reference(singles + crowded, corners, ca._markers) is None


def test_real_markers_are_mapped_back_from_the_active_area(monkeypatch):
    corners, image, people = scene()
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    samples = [
        Sample(t, gray, None, [people[0]], np.array([0.1, 0.1]), np.array([0.8, 0.8])) for t in (1, 3, 5)
    ]
    padded = cv2.copyMakeBorder(
        image,
        round(0.125 * len(image)),
        round(0.125 * len(image)),
        round(0.125 * image.shape[1]),
        round(0.125 * image.shape[1]),
        cv2.BORDER_CONSTANT,
    )
    video = SimpleNamespace(set=lambda *args: None, read=lambda: (True, padded))
    region = smaller_end(image.shape, corners)
    monkeypatch.setattr(ca, "locate", lambda group: corners)
    monkeypatch.setattr(ca, "people", lambda session, patch: closeups(region, image, [people[2]]))
    result = ca._fixed_camera(video, 30, None, samples, lambda: None)
    assert result is not None and len(result["players"]) == 2
    np.testing.assert_allclose(result["corners"], np.asarray(corners) * 0.8 + 0.1, atol=2e-6)
    np.testing.assert_allclose(
        result["players"], np.stack([people[2].foot, people[0].foot]) * 0.8 + 0.1, atol=0.005
    )


@pytest.mark.parametrize("seen", [True, False])
def test_singles_zoom_must_recover_the_missing_marker(monkeypatch, seen):
    corners, image, people = scene()
    marks = [p.foot for p in (people[0], people[2])]
    region = smaller_end(image.shape, corners)
    origins = [people[0]]
    monkeypatch.setattr(
        players, "people", lambda session, patch: closeups(region, image, [people[2] if seen else people[3]])
    )
    detail = players._pose_detail(image, origins, corners, marks, None)
    assert (detail == region) is seen
    assert len(origins) == (2 if seen else 1)
