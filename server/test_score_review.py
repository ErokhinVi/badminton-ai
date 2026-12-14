"""Synthetic service-court checks. No recordings or rally labels required."""

from copy import deepcopy

import numpy as np
import pytest

from server.player_model import service
from server.score_review import _earlier_serve, _other_court, refine_score
from server.scoring import apply_estimates, select_player, stances
from server.test_scoring import rally, setup


def frame(t):
    return [t, 0.4, 0, 0.3, 0, 0.5, 0.3, 0, 0]


def incomplete(server, reverse=False):
    first = setup(3, 2 if server == 0 else 1, reverse)
    second = setup(11, server, reverse)
    report = {
        "me": 0,
        "mate": 1,
        "players": first + [p for p in second if p[1] < 2],
        "projections": [frame(t) for t in sorted({p[0] for p in first + second})],
        "rallies": [rally(3), rally(11)],
    }
    apply_estimates(report)
    assert report["rallies"][0]["win"] is None
    return report, [[p[0], -1 - p[1], *p[2:]] for p in second if p[1] >= 2]


@pytest.mark.parametrize("reverse", [True, False])
@pytest.mark.parametrize("server", [0, 2])
def test_service_by_end_preserves_the_roster_and_survives_reselection(server, reverse, monkeypatch):
    report, anonymous = incomplete(server, reverse)
    people = deepcopy(report["players"])
    monkeypatch.setattr(service, "observe", lambda *_: pytest.fail("Feet already measured"))
    refine_score(report, anonymous, None, None)
    a, b = report["rallies"]
    assert a["win"] == b["serve"] == (server == 0)
    assert a["estimate"]["source"] == "service"
    assert b["estimate"]["server"] == (0 if server == 0 else None)
    assert b["mine"] is (True if server == 0 else None)
    assert report["players"] == people
    select_player(report, 2, 3)
    assert a["win"] == b["serve"] == (server == 2)
    assert b["mine"] is (False if server == 0 else None)


def test_zoom_only_the_unseen_end_and_require_a_stationary_sequence(monkeypatch):
    report, anonymous = incomplete(2)

    def zoom(path, requests, progress):
        assert len(requests) >= 4
        assert all(9 <= f[0] <= 11.65 and not end for f, end in requests)
        return [[p[0], *p[4:]] for p in anonymous[:6]]

    monkeypatch.setattr(service, "observe", zoom)
    refine_score(report, [], None, None)
    assert report["rallies"][0]["win"] is None
    for p in anonymous:
        p[4] = 0.1 if round(p[0] * 10) % 2 else 0.9
    refine_score(report, anonymous, None, None)
    assert report["rallies"][0]["win"] is None


def test_no_extra_vote_for_duplicate_measurements_or_unknown_teams():
    report, anonymous = incomplete(2)
    for p in anonymous:
        p[5] = 1 - p[5]
    report["serviceFeet"] = [[p[0], *p[4:]] for p in anonymous]
    apply_estimates(report)
    assert report["rallies"][0]["win"] is None
    report["players"] = []
    apply_estimates(report)
    assert "scoreTeam" not in report and report["rallies"][0]["win"] is None


def test_manual_results_and_boundaries_are_untouched():
    report, anonymous = incomplete(2)
    report["rallies"][0]["win"] = True
    for key in ["edited", "review", "autoHits"]:
        copy = deepcopy(report)
        if key == "edited":
            copy[key] = True
        else:
            copy["rallies"][0][key] = {"reason": "miss"} if key == "review" else False
        saved = deepcopy(copy)
        refine_score(copy, anonymous, None, None)
        assert copy == saved


@pytest.mark.parametrize("mirrored", [False, True])
def test_service_crop_round_trip_under_perspective(mirrored):
    image = np.zeros((500, 900, 3), dtype=np.uint8)
    matrix = np.array([[0.5, -0.02, 0.21], [0.02, 0.39, 0.38], [0, -0.14, 1]])
    if mirrored:
        matrix[0] = matrix[2] - matrix[0]
    for near in (False, True):
        _, offset, scale, inverse = service._crop(image, [2, *matrix.flat[:-1]], near)
        feet = [0.55, 0.70 if near else 0.30]
        relative = (service.project(matrix, feet) - offset) / scale
        assert all(0 < v < 1 for v in relative)
        assert np.allclose(service.project(inverse, relative * scale + offset), feet)
    assert service._crop(image, [1, *([0] * 8)], True) is None


def test_other_court_requires_stable_floor_and_no_play_in_the_corridor():
    report = {"players": [], "projections": [frame(2 + k / 8) for k in range(24)]}
    row = rally(2)
    track = [[2 + k / 30, 0.9, 0.27, 0.8] for k in range(25)]
    assert _other_court(report, track, row)
    assert not _other_court(report, track, dict(row, serve=False))
    assert not _other_court(report, [[2, 0.5, 0.29, 0.9], *track], row)
    report["projections"][8][3] += 0.08
    assert not _other_court(report, track, row)
    report["projections"] = [frame(1)]
    assert not _other_court(report, track, row)


def test_clipped_opening_requires_diagonal_receiver_stepping_in():
    people = setup(5, 0)
    report = {"players": people, "events": [[5.5, 3]], "scoreTeam": [0, 1]}
    row = rally(6, estimate={"server": 0})
    track = [[4.8 + k / 30, 0.68 - k * 0.018, 0.53, 0.9] for k in range(22)]
    assert _earlier_serve(report, track, stances(people), row, 2) == 6
    for p in people:
        if p[1] == 3 and p[0] >= 5.2:
            p[5] = 0.28
    assert _earlier_serve(report, track, stances(people), row, 2) == 4.6
    assert _earlier_serve(report, track[:5] + track[14:], stances(people), row, 2) == 6


def test_long_stance_needs_diagonal_movement_on_a_hidden_serve():
    people = setup(3, 2) + setup(11, 0) + [p for p in setup(13, 0) if p[0] > 11.9]
    report = {"me": 0, "mate": 1, "players": people, "rallies": [rally(3), rally(11, end=12.3)]}
    apply_estimates(report)
    assert report["rallies"][0]["win"] is None
    for p in people:
        if p[1] == 3 and p[0] >= 11.7:
            p[5] = 0.25
    apply_estimates(report)
    assert report["rallies"][0]["win"] is True


def test_same_service_box_even_without_a_known_server():
    report, anonymous = incomplete(2)
    report["players"] = setup(3, 2) + [p for p in report["players"] if p[0] > 6]
    apply_estimates(report)
    refine_score(report, anonymous, None, None)
    a, b = report["rallies"]
    assert a["serve"] is b["serve"] is False
    assert b["estimate"]["server"] is None and a["win"] is None
    for p in report["serviceFeet"]:
        p[1] = 1 - p[1]
    apply_estimates(report)
    assert a["win"] is False


def test_join_split_play_recount_hits_and_leave_the_next_serve_separate():
    report = {
        "me": 0,
        "mate": 1,
        "players": setup(3, 0) + setup(12, 3),
        "projections": [frame(t) for t in (3, 12)],
        "events": [[3.5, 0], [5.4, 3], [6.9, 1], [12.1, 3]],
        "rallies": [rally(3), rally(5.5), rally(12)],
    }
    apply_estimates(report)
    refine_score(report, [], None, None)
    a, b = report["rallies"]
    assert a["start"] == 3 and a["end"] == 7.5 and a["hits"] == 3
    assert a["win"] is False and b["win"] is None


def test_scorer_skips_unknown_player_and_unreadable_video(monkeypatch):
    report, _ = incomplete(2)
    report["scoreTeam"] = []
    assert service.recover_feet(report, [], None, None) == []
    released = []

    class Broken:
        def get(self, field):
            return 0

        def release(self):
            released.append(True)

    monkeypatch.setattr(service, "open_video", lambda path: Broken())
    assert service.observe(None, [(frame(1), False)], None) == []
    assert released == [True]
