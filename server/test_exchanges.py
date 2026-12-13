"""Artificial clips with observable actions only, no match-specific timestamps."""

from types import SimpleNamespace

import numpy as np
import pytest

from server.exchanges import _handoff, _tail, refine_windows
from server.flight import Arc
from server.rotation import _runs, correct_camera, rotation_serves
from server.scoring import stances


def lineup():
    # A stable server on the left. The other player waits deeper on the right.
    return [
        [t / 10, i, x, y, u, v, 0.96]
        for t in range(50, 101)
        for i, x, y, u, v in [(0, 0.25, 0.68, 0.45, 0.31), (1, 0.72, 0.72, 0.65, 0.82)]
    ]


def arc(x, y, dx, dy, t=9.6, samples=10):
    points = [[t + i / 30, x + dx * i, y + dy * i, 0.83] for i in range(samples)]
    return Arc(19, points, 17, 5)


def test_toss_to_stationary_server_or_a_floor_push_is_not_a_rally():
    players = lineup()
    setup = stances(players)
    push = arc(0.72, 0.705, -0.023, 0, t=6.5)
    assert _handoff(players, push.points, setup, 6, 8)
    toss = [[6 + i / 30, 0.72 - 0.021 * i, 0.45 - 0.001 * i * (20 - i), 0.87] for i in range(21)]
    assert _handoff(players, toss, setup, 6, 8)
    # A change in flight direction puts us back in a real exchange.
    reply = toss + [[6.7, 0.34, 0.45, 0.9], [6.75, 0.41, 0.42, 0.9]]
    assert not _handoff(players, reply, setup, 6, 8)
    assert not _handoff(players, toss, [], 6, 8)
    assert not _handoff([], toss, setup, 6, 8)
    assert refine_windows([(1, 2), (6, 8), (13, 14)], players, [push], toss, 15) == ([(1, 2), (13, 14)], [])


def test_high_serve_leaves_the_frame_after_a_stationary_setup():
    players = lineup()
    high = arc(0.28, 0.35, 0.011, -0.03)
    base = [(1, 2), (16, 17)]
    new, marks = refine_windows(base, players, [high], high.points, 18)
    assert len(new) == 3 and new[1][0] < 9.6 < new[1][1] and marks == high.points
    same = arc(0.28, 0.35, 0.011, -0.03, t=5.1)
    assert refine_windows(base, players, [same], same.points, 18) == (base, [])
    assert refine_windows(base, players, [], high.points, 18) == (base, [])
    assert refine_windows(base, players, [high], [], 18) == (base, [])


def test_serve_and_measured_reply_go_together_not_two_points():
    players = lineup()
    lead = arc(0.30, 0.46, 0.015, -0.007, t=8.5)
    back = arc(0.67, 0.4, -0.014, 0.01, t=9.2)
    base = [(1, 2), (16, 17)]
    track = lead.points + back.points
    assert refine_windows(base, players, [lead], track, 18) == (base, [])
    assert refine_windows(base, players, [lead, back], track[:2], 18) == (base, [])
    new, marks = refine_windows(base, players, [back, lead], track, 18)
    assert len(new) == 3 and new[1][0] < 8.5 and new[1][1] > 9.5
    assert marks == lead.points
    new, marks = refine_windows([(1, 2), (11, 12)], players, [lead, back], track, 18)
    assert len(new) == 2 and new[-1][0] < 8.5 and new[-1][1] == 12


def test_tail_requires_multiple_fast_reversals_and_a_clear_gap():
    path = (
        arc(0.24, 0.3, 0.022, 0, t=4).points
        + arc(0.44, 0.3, -0.022, 0, t=4.5).points
        + arc(0.24, 0.3, 0.022, 0, t=5).points
    )
    assert _tail(3, 14, path, []) > 5
    assert _tail(3, 14, path[:15], []) == 3
    assert _tail(3, 6, path, []) == 3
    assert _tail(3, 14, path, [SimpleNamespace(start=4, end=6, quality=1)]) == 3


def test_camera_alignment_rejects_textureless_frames():
    blank = np.zeros((160, 160), np.uint8)
    assert correct_camera(blank, blank) is None
    textured = np.random.default_rng(42).integers(0, 255, (180, 180), np.uint8)
    matrix = correct_camera(textured, np.roll(textured, 3, axis=1))
    assert matrix is not None
    assert matrix[0, 2] == pytest.approx(-3, abs=0.2)
    assert matrix[1, 2] == pytest.approx(0, abs=0.2)


def test_rotation_requires_launch_and_a_real_descent_in_the_expected_direction():
    path = []
    for i in range(21):
        t = i / 30
        x = 0.4 + min(i, 7) * 0.011
        y = 0.41 + 0.00083 * (i - 7) ** 2
        path.append((t, [(t, x, y, 0.33, 0.31, 0.89)]))
    flight = _runs(path, 1)
    assert len(flight) > 15
    assert not _runs(path, -1) and not _runs(path[:10], 1)
    assert not _runs(path[:9] + path[16:], 1)
    assert rotation_serves("unused", [(1, 2)], lineup(), [[1, 4, 1.0]])[0] == [(1, 2)]
    assert rotation_serves("unused", [(7, 10)], lineup(), [[1, 10, 0.33]]) == ([(7, 10)], [])
