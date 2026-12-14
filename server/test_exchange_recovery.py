"""Camera-independent regression cases. All positions are synthetic."""

import functools
import operator
from copy import deepcopy

import numpy as np
import pytest

from server import exchange_recovery as xr
from server import rescan, scoring
from server.test_scoring import rally, setup


def frame(t):
    return [t, 0.5, 0, 0.25, 0, 0.8, 0.1, 0, 0]


def test_bounded_scan_covers_both_ends_of_a_break_and_skips_rotated_frames():
    data = {
        "rallies": [rally(1), rally(100, True)],
        "shuttle": [[0] * 4] * 510,
        "projections": [frame(t / 10) for t in range(1100)],
    }
    windows, detail = rescan.scan_windows(data, 110)
    assert not detail and len(windows) == 2
    assert windows[0][1] < 50 and windows[1][0] > 70 and windows[1][1] > 100
    assert rescan.scan_windows(dict(data, viewports=[[0, 110]]), 110) == ([], False)
    assert rescan.scan_windows(dict(data, projections=[]), 110) == ([], False)
    assert rescan.scan_windows(dict(data, shuttle=[]), 110) == ([(0.0, 110)], True)


def test_second_scale_cannot_replace_or_splice_observations():
    known = [[1, 0.5, 0.5, 0.8], [1.067, 0.52, 0.52, 0.6]]
    missing = [1.033, 0.51, 0.51, 0.7]
    assert rescan.compatible([[1, 0.5, 0.5, 0.99], [1.033, 0.9, 0.4, 0.99], missing, missing], known) == [
        missing
    ]
    assert rescan._region(frame(0)) is not None
    assert rescan._region([0, 1, 0, 0, 0, 1, 0, -2, 0]) is None


def test_walk_off_requires_a_meeting_and_no_return_to_play():
    def group(t, depth):
        return [[t, j, 0.5, 0.5, 0.5, 0.5 + depth * s, 0.8] for j, s in enumerate((-1, 1))]

    handshakes = functools.reduce(operator.iadd, (group(5 + i * 0.12, 0.04) for i in range(5)), [])
    flash = group(6, 0.3)
    report = {"rallies": [rally(1), rally(8)]}
    keep = deepcopy(report)
    xr._tail(report, handshakes + flash)
    assert len(report["rallies"]) == 1
    xr._tail(
        keep,
        handshakes
        + flash
        + functools.reduce(operator.iadd, (group(6.1 + i * 0.12, 0.25) for i in range(10)), []),
    )
    assert len(keep["rallies"]) == 2


def test_manual_and_reviewed_results_are_immutable():
    for row in [rally(1, False), rally(1, review={"player": 0}), rally(1, autoHits=False)]:
        data = {"rallies": [row], "players": setup(1, 0), "projections": [frame(0)]}
        old = deepcopy(data)
        xr.refine(data, [[2, 0.4, 0.5, 0.75]], [[2, 0.4, 0.2, 0.9]], 8)
        assert data == old


def test_anonymous_measurements_never_replace_a_named_end():
    report = {
        "players": [[1, 2, 0.4, 0.5, 0.3, 0.2, 0.8]],
        "serviceFeet": [[1, 0.4, 0.28, 0.8], [1, 0.6, 0.77, 0.9], [1, 0.7, 0.8, 0.1], [2, 0.45, 0.6, 0.98]],
    }
    scene = xr._scene(report)
    assert [p[1] for p in scene] == [2, -1]
    assert len(report["players"]) == 1
    assert not scoring.valid(scene[-1])


@pytest.mark.parametrize("mirror", [False, True])
def test_wide_finish_requires_contact_and_a_visible_outgoing_descent(mirror):
    def x(v):
        return 1 - v if mirror else v

    shot = [[1 + i / 30, x(0.58 + i * 0.015), 0.58 + i * 0.04, 0.84] for i in range(-3, 1)]
    shot.extend(
        [1 + i / 30, x(0.58 - 0.0215 * i), 0.58 - 0.035 * i + 0.00155 * i * i, 0.84] for i in range(1, 24)
    )
    people = [[1, 0, x(0.6), 0.74, 0.5, 0.82, 0.9]]
    projections = [frame(p[0]) for p in shot]
    hit = [[1, 0]]
    assert scoring._wide_finish(shot, projections, people, True, hit) is False
    assert scoring._wide_finish(shot, projections, people, False, hit) is True
    assert scoring._wide_finish(shot, projections, people, True, []) is None
    assert scoring._wide_finish(shot[:15], projections, people, True, hit) is None
    assert scoring._wide_finish(shot, [], people, True, hit) is None
    assert (
        scoring._wide_finish(shot, projections, people + [[1.7, 3, x(0.15), 0.7, 0.1, 0.36, 0.95]], True, hit)
        is None
    )


def test_screened_high_launch_needs_both_receivers_and_the_front_player():
    shot = [[2 + i / 30, 0.54 - 0.01 * i, 0.4 - 0.035 * i, 0.8] for i in range(7)]
    people = [[1 + i / 10, 0, 0.51, 0.72, 0.51, 0.84, 0.9] for i in range(11)]
    both = [[1 + i / 10, x, 0.23, 0.7] for i in range(11) for x in (0.25, 0.74)]
    assert scoring._screened_server(rally(2), shot, people, both, True) is None
    people.append([2.4, 1, 0.6, 0.53, 0.6, 0.69, 0.8])
    assert scoring._screened_server(rally(2), shot, people, both, True) is True
    assert scoring._screened_server(rally(2), shot, people, both, False) is False
    assert scoring._screened_server(rally(2), shot, people, both[::2], True) is None


def test_restore_crop_includes_wrist_coordinates():
    from types import SimpleNamespace

    from server.players import _restore_width

    p = SimpleNamespace(foot=np.array([0.25, 0.4]), box=np.array([0.1, 0.2, 0.4, 0.6]), wrists=[[0.2, 0.3]])
    _restore_width([p], 100, 500)
    np.testing.assert_allclose(p.foot, [0.35, 0.4])
    np.testing.assert_allclose(p.box, [0.26, 0.2, 0.44, 0.6])
    np.testing.assert_allclose(p.wrists, [[0.32, 0.3]])


def test_server_changes_are_checked_within_a_game_and_only_for_reliable_ids():
    def service(player, game=1, strong=True):
        return {
            "source": "service",
            "server": player,
            "serve": True,
            "win": True,
            "game": game,
            "strong": strong,
        }

    sequence = [service(0), service(1), service(0), service(0, 2), service(1, 2), service(0, 2, False)]
    scoring._check_repeated_switches(sequence)
    assert [s["win"] for s in sequence] == [None, None, True, True, True, True]


def test_flights_on_adjacent_courts_are_checked_separately():
    report = {"projections": [frame(t / 10) for t in range(30)], "players": []}
    on = [[1 + i / 30, 0.42 + i * 0.005, 0.2, 0.9] for i in range(15)]
    off = [[2 + i / 30, 0.9 + i * 0.002, 0.2, 0.9] for i in range(15)]
    assert list(xr._local_flights(report, on + off)) == on


def test_recovery_is_wired_to_video_without_polluting_player_ids(monkeypatch):
    from server.player_model import service

    data = {
        "rallies": [rally(3), rally(12)],
        "players": setup(3, 0) + setup(12, 2),
        "projections": [frame(t / 10) for t in range(160)],
        "shuttle": [],
        "events": [],
    }
    scoring.apply_estimates(data)
    original = deepcopy(data["players"])
    seen = []

    def measure(path, windows, projections, detail, progress):
        seen.append((path, windows, detail))
        progress(1)
        return [[3.5 + i / 30, 0.4 + 0.01 * i, 0.4, 0.9] for i in range(10)]

    monkeypatch.setattr(rescan, "observe", measure)
    monkeypatch.setattr(service, "missing_feet", lambda *args: [])
    xr.recover_video(data, [], "sample", 16, lambda f: None)
    assert seen == [("sample", [(0.0, 16)], True)]
    assert len(data["flight"]) == 10 and data["players"] == original
    assert data["rallies"][0]["win"] is False
