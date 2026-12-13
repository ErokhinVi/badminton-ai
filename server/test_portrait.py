"""Reacquisition, coordinate systems and visibility in mixed-orientation video."""

from types import SimpleNamespace

import numpy as np

from server.player_model.portrait import (
    align,
    full_frame,
    missing_intervals,
    nearest_anchor,
    recover,
)


def test_transforms_must_be_supported_across_the_floor():
    random = np.random.default_rng(10)
    points = random.uniform(0.02, 0.98, (70, 2)).astype(np.float32)
    descriptions = random.uniform(0, 1, (70, 128)).astype(np.float32)
    active = (points, descriptions)
    dest = points * [0.5, 0.9] + [0.25, 0.04]
    transform = align((dest, descriptions), active)
    assert transform is not None
    assert np.allclose(transform, [[0.5, 0, 0.25], [0, 0.9, 0.04], [0, 0, 1]], atol=0.0001)
    assert align((points * [1, -1] + [0, 1], descriptions), active) is None
    assert align((points, None), active) is None
    assert align((dest, descriptions), (points * [1, 0.35], descriptions)) is None
    assert align((dest, descriptions), (points * [0.21, 1], descriptions)) is None


def test_positions_and_wrists_use_the_uncropped_video_coordinates():
    p = SimpleNamespace(
        foot=np.array([0.3, 0.7]), box=np.array([0.1, 0.2, 0.6, 0.7]), wrists=[[0.2, 0.3], [0.7, 0.5]]
    )
    [result] = full_frame([p], np.array([0.4, 1]), np.array([0.3, 0]))
    assert np.allclose(result.foot, [0.42, 0.7])
    assert np.allclose(result.box, [0.34, 0.2, 0.54, 0.7])
    assert np.allclose(result.wrists, [[0.38, 0.3], [0.58, 0.5]])


def positions(times, flip=False):
    return [[t, i, 0.5, 0.5, 0.5, 0.2 if bool(i) == flip else 0.8, 0.96] for t in times for i in range(2)]


def test_recover_only_gaps_with_play_and_consistent_sides():
    track = [[2 + i / 30, 0.42, 0.32, 0.72] for i in range(8)]
    left = positions([0.8, 0.9, 1.0])
    right = positions([4, 4.1, 4.2])
    gap = list(missing_intervals(left + right, track, []))
    assert gap == [(1.002, 3.998, 1.0)]
    assert not list(missing_intervals(left + right, [], []))
    assert not list(missing_intervals(left + right, track, [[0.5, 3, 0.34]]))
    assert not list(missing_intervals(left + positions([4, 4.1, 4.2], True), track, []))
    assert not list(missing_intervals(left + positions([80, 81, 82]), track, []))
    assert not list(missing_intervals([p for p in left + right if not p[1]], track, []))


def test_anchor_has_a_full_identifiable_team_and_known_floor():
    rows = positions([3.5, 5, 11, 15])
    frames = [[t, 1, 0, 0, 0, 1, 0, 0, 0] for t in [3.5, 5, 11, 15]]
    _, frame, people = nearest_anchor(10, 12, rows, frames, 2)
    assert frame[0] == 5 and [p[1] for p in people] == [0, 1]
    assert nearest_anchor(10, 12, rows, frames, 4) is None
    assert nearest_anchor(10, 12, rows, [], 2) is None
    before = rows.copy()
    recover("unused", [[10, 12, 0.32]], rows, frames, [], 2, lambda p: None)
    assert rows == before
