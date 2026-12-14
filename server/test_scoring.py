"""Synthetic, anonymous service and correction scenarios."""

from copy import deepcopy

import pytest

from server.analysis import summarize
from server.flight import Arc
from server.jobs import lineup_map, map_selection, restore_edits
from server.scoring import (
    apply_estimates,
    carry_annotations,
    match_opening,
    select_player,
    service_windows,
)
from server.storage import has_edits


def rally(t, win=None, game=1, **fields):
    rec = {
        "start": t,
        "end": t + 2,
        "game": game,
        "win": win,
        "serve": None,
        "mine": None,
        "hits": None,
        "autoHits": True,
    }
    return {**rec, **fields}


def setup(t, who, reverse=False):
    people = []
    for tick in range(-18, 10):
        for i in range(4):
            far = (i >= 2) != reverse
            depth = 0.19 if i == who else 0.35
            x = 0.45 if far else 0.55
            u = x if i == who else (0.2 if i % 2 else 0.8)
            people.append(
                [
                    t + tick / 10,
                    i,
                    0.27 if far else 0.71,
                    0.57 if far else 0.8,
                    u,
                    0.5 - depth if far else 0.5 + depth,
                    0.94,
                ]
            )
    return people


def test_unscored_warmup_and_hand_back_do_not_form_a_game():
    rallies = [rally(t, estimate={"server": None}) for t in (0, 9)]
    for t, server in [(60, 0), (70, 2), (80, 2), (195, 1)]:
        rallies.append(rally(t, game=2, estimate={"server": server}))
    players = setup(60, 0) + setup(70, 2) + setup(80, 2) + setup(195, 1)
    sample = {
        "me": 0,
        "mate": 1,
        "players": players,
        "rallies": rallies,
        "events": [[60.65, 1]],
        "shuttle": [[59 + k / 30, 0.3, 0.45 + k * 0.04, 0.9] for k in range(10)],
        "projections": [[59.3, 1, 0, 0, 0, 1, 0, 0, 0]],
    }
    for change in (
        {"edited": True},
        {"rallies": [dict(rallies[0], win=True), *rallies[1:]]},
        {"rallies": [dict(row, game=1) for row in rallies]},
    ):
        guarded = deepcopy({**sample, **change})
        before = deepcopy(guarded)
        match_opening(guarded)
        assert guarded == before
    match_opening(sample)
    assert len(sample["rallies"]) == 4
    first = sample["rallies"][0]
    assert first["game"] == 1
    assert first["start"] <= 59 < first["end"] < 60
    assert first["hits"] is None


def test_follow_the_next_server_through_a_change_of_ends():
    rows = [rally(t) for t in (3, 12, 25, 34)]
    players = setup(3, 0) + setup(12, 2) + setup(25, 2, True) + setup(34, 1, True)
    report = {"rallies": rows, "players": players, "me": 1, "mate": 0}
    apply_estimates(report)
    assert [r["win"] for r in rows] == [False, None, True, None]
    assert [r["game"] for r in rows] == [1, 1, 2, 2]
    assert [r["serve"] for r in rows] == [True, False, False, True]
    assert [r["mine"] for r in rows] == [False, False, False, True]
    assert not has_edits(report)
    assert report["scoreTeam"] == [1, 0]
    select_player(report, 2, 3)
    assert [r["win"] for r in rows] == [True, None, False, None]
    assert report["scoreTeam"] == [2, 3]
    assert summarize(report)["serve"] == [0, 1]


def test_empty_scene_long_pause_or_conflicting_partner_never_scores():
    rows = [rally(3), rally(45)]
    report = {"rallies": rows, "players": setup(3, 0) + setup(45, 1), "me": 0, "mate": 1}
    apply_estimates(report)
    assert all(r["win"] is None for r in rows)
    select_player(report, 0, 2)
    assert "scoreTeam" not in report and all("estimate" not in r for r in rows)
    report.update(players=[], mate=1)
    apply_estimates(report)
    assert all(r["serve"] is None for r in rows)


def test_landing_requires_calibrated_floor_and_terminal_descent():
    players = setup(3, 0) + setup(4.5, 0)[40:]
    players.sort()
    report = {
        "players": players,
        "rallies": [rally(3)],
        "me": 1,
        "mate": 0,
        "projections": [[4.7, 1, 0, 0, 0, 1, 0, 0, 0]],
        "shuttle": [[4.54 + i * 0.04, 0.3, 0.62 + i * 0.05, 0.95] for i in range(5)],
    }
    apply_estimates(report)
    r = report["rallies"][0]
    assert r["win"] is False and r["estimate"]["source"] == "landing"
    for change in (
        {"events": [[4.64, 1]]},
        {"projections": []},
        {"projections": [[4.7, 0, 0, 0, 0, 0, 0, 0, 0]]},
    ):
        temp = deepcopy(report)
        temp.update(change)
        apply_estimates(temp)
        assert temp["rallies"][0]["win"] is None


def test_unanswered_serve_without_a_run_needs_a_full_stance_and_real_flight():
    people = setup(10, 2)
    path = [[10 + i * 0.04, 0.31 + 0.009 * i, 0.43 - 0.0016 * i * (16 - i), 0.74] for i in range(19)]
    arcs = [Arc(20, path, 13, 4)]
    spans = [(1, 3), (18, 20)]
    updated, marks = service_windows(spans, people, arcs, 25)
    assert len(updated) == 3 and updated[1][0] < 10 < updated[1][1]
    assert marks == path
    assert service_windows(spans, [], arcs, 25) == (spans, [])
    assert service_windows(spans, people, [Arc(20, path, 1, 4)], 25) == (spans, [])
    assert service_windows(updated, people, arcs, 25) == (updated, [])
    assert service_windows(spans, people, [], 25) == (spans, [])


def test_consecutive_occluded_legs_merge_without_merging_short_serves():
    parts = [(0, 6), (6.6, 11), (13, 14), (14.7, 19)]
    result, _ = service_windows(parts, setup(27, 0), [Arc(3, [[25, 0.5, 0.5, 0.4]], 1, 1)], 30)
    assert result == [(0, 11), (13, 14), (14.7, 19)]


@pytest.mark.parametrize("gap", [0.933, 1.1, 1.2, 1.6])
def test_one_flight_over_the_camera_is_not_another_point(gap):
    start = 6 + gap
    parts = [(1, 6), (start, 11)]
    clips = [Arc(3, [[25, 0.5, 0.5, 0.4]], 1, 1)]
    joined, _ = service_windows(parts, setup(27, 0), clips, 30)
    assert joined == ([(1, 11)] if gap < 1.2 else parts)
    # A real service setup can occur after a video cut.
    separate, _ = service_windows(parts, setup(start, 0), clips, 30)
    assert separate == parts


def test_edited_result_survives_switch_deselect_and_reselect():
    review = {
        "side": [0, 1],
        "player": 1,
        "outcome": False,
        "reason": "net",
        "shot": "drive",
        "cue": {"player": 1},
    }
    e = {"win": True, "serve": True, "server": 1, "source": "service", "game": 1}
    r = rally(1, False, serve=True, mine=True, review=review, estimate=e)
    report = {"rallies": [r], "scoreTeam": [1, 0], "me": 1, "mate": 0, "edited": True}
    original = deepcopy(report)
    assert summarize(report)["errors"] == {"net": 1}
    select_player(report, 0, 1)
    assert r["mine"] is False and r["win"] is False
    assert "errors" not in summarize(report)
    select_player(report, 3, 2)
    assert r["win"] is True and r["serve"] is False and r["estimate"]["win"] is False
    assert r["review"] == original["rallies"][0]["review"]
    select_player(report, None, None)
    assert r["mine"] is None
    select_player(report, 1, 0)
    assert report == original
    apply_estimates(report)
    assert report == original


def test_user_serve_override_persists_when_revisiting_a_team():
    r = rally(
        3,
        False,
        mine=True,
        serve=True,
        estimate={"server": 0, "serve": True, "win": True, "game": 1, "source": "service"},
    )
    d = {"me": 1, "mate": 0, "edited": True, "rallies": [r]}
    select_player(d, 2, 3)
    assert r["servedBy"] == 1 and r["mine"] is False
    select_player(d, 1, 0)
    assert r["mine"] and r["serve"] and not r["win"]
    after = [rally(3, True, serve=True, mine=True)]
    carry_annotations([r], after)
    assert after[0]["servedBy"] == 1
    after = [rally(3, True, serve=False, mine=False)]
    carry_annotations([r], after)
    assert "servedBy" not in after[0]


def test_copy_server_metadata_only_for_the_original_interval():
    e = {"server": 1, "serve": True, "win": True, "game": 1, "source": "service"}
    before = [rally(1, False, review={"player": 1}, estimate=e), rally(6, True, estimate=e)]
    after = [rally(1, True), rally(6.1, False)]
    carry_annotations(before, after)
    assert after[0]["review"] == {"player": 1} and after[0]["win"]
    assert after[0]["estimate"] == e and "estimate" not in after[1]


def test_only_measured_and_consistent_personal_errors_are_counted():
    rows = [
        rally(
            3 * i,
            False,
            serve=False,
            mine=False,
            review={"side": [1, 0], "player": 1, "outcome": False, "reason": reason},
        )
        for i, reason in enumerate(("net", "miss", "winner", "reply", "unclear", "serve", "long"))
    ]
    rows[1]["win"] = True
    rows[-1]["review"]["player"] = 0
    rows.append(rally(30, serve=True, mine=True))
    summary = summarize({"rallies": rows, "me": 1, "mate": 0})
    assert summary["errors"] == {"net": 1}
    assert summary["return"] == [1, 7] and "mine" not in summary
    assert summary["seconds"] == 16 and "result" not in summary


@pytest.mark.parametrize(
    "scores,result",
    [
        ([(21, 17)], "won"),
        ([(22, 20), (29, 30), (19, 21)], "lost"),
        ([(21, 18), (21, 12)], "won"),
        ([(20, 21)], None),
        ([(18, 21), (17, 22)], None),
        ([(29, 31)], None),
        ([(22, 20), (22, 20), (17, 21)], None),
        ([(20, 20), (21, 19)], None),
    ],
)
def test_results_require_consistent_game_totals(scores, result):
    rows = []
    for i, (a, b) in enumerate(scores, 1):
        for win in [True] * a + [False] * b:
            rows.append(rally(len(rows) * 3, win, i, estimate={"win": win}))
    summary = summarize({"rallies": rows})
    assert summary.get("result") == result


def test_correction_can_invalidate_an_apparent_game_winner():
    rows = [rally(i * 3, i < 21, estimate={"win": i < 21}) for i in range(40)]
    assert summarize({"rallies": rows})["result"] == "won"
    rows.append(rally(120))
    assert summarize({"rallies": rows})["result"] == "won"
    rows.append(rally(125))
    assert "result" not in summarize({"rallies": rows})
    rows[0]["win"] = False
    assert "result" not in summarize({"rallies": rows})


def test_net_fault_needs_a_steep_approach_and_consistent_floor_on_the_hitters_side():
    players = setup(3, 0) + setup(4.5, 0)[40:]
    players.sort()
    report = {
        "players": players,
        "rallies": [rally(3)],
        "me": 1,
        "mate": 0,
        "projections": [[t, 1, 0, 0, 0, 1, 0.20, 0, 0] for t in (4.54, 4.7, 4.84)],
        "shuttle": [[4.46 + i * 0.04, 0.57 - 0.028 * i, 0.47 + 0.04 * i, 0.94] for i in range(7)],
    }
    apply_estimates(report)
    r = report["rallies"][0]
    assert r["win"] is False and r["estimate"]["source"] == "landing"
    for case in ("drift", "gap", "no_drop", "last_hit", "far_side", "blur", "reverse", "off_screen"):
        test = deepcopy(report)
        if case == "drift":
            test["projections"][0][6] = 0.23
        elif case == "gap":
            del test["shuttle"][2]
        elif case == "no_drop":
            test["shuttle"][2][2] = 0.68
        elif case == "last_hit":
            test["events"] = [[4.64, 1]]
        elif case == "far_side":
            for frame in test["projections"]:
                frame[6] = 0.22
        elif case == "blur":
            test["projections"] = test["projections"][1:]
        elif case == "reverse":
            for p in test["shuttle"]:
                p[1] = 1 - p[1]
        elif case == "off_screen":
            test["players"] = [p for p in players if p[0] < 4 or p[1] < 2]
        apply_estimates(test)
        assert test["rallies"][0]["win"] is None, case


def test_same_person_serving_from_the_same_box_twice_may_be_a_let():
    d = {"me": 0, "mate": 1, "rallies": [rally(3), rally(10)], "players": setup(3, 0) + setup(10, 0)}
    apply_estimates(d)
    assert [r["win"] for r in d["rallies"]] == [None, None]
    for p in d["players"]:
        if p[0] > 7 and p[1] == 0:
            p[4] = 0.45
    apply_estimates(d)
    assert d["rallies"][0]["win"] is True


def test_occluded_opponents_need_a_single_server_and_an_observed_outgoing_serve():
    players = setup(3, 2) + [p for p in setup(12, 1) if p[1] < 2]
    shot = [[12 + i * 0.04, 0.68 - 0.012 * i, 0.62 - 0.0018 * i * (12 - i), 0.74] for i in range(12)]
    d = {"players": players, "me": 0, "mate": 1, "rallies": [rally(3), rally(12)], "shuttle": shot}
    apply_estimates(d)
    assert d["rallies"][0]["win"] is True and d["rallies"][1]["estimate"]["server"] == 1
    d["shuttle"] = shot[:6]
    apply_estimates(d)
    assert d["rallies"][0]["win"] is None
    d["shuttle"] = shot
    for p in players:
        if p[0] > 8 and p[1] == 0:
            p[4:6] = [0.45, 0.69]
    apply_estimates(d)
    assert d["rallies"][1]["serve"] is None


def test_only_a_plausible_game_can_be_completed_from_the_next_opening_serve():
    times = [3 + i * 8 for i in range(21)]
    people = []
    for i, t in enumerate(times):
        marks = setup(t, 0)
        if i % 2:
            for p in marks:
                if p[1] == 0:
                    p[4] = 0.45
        people.extend(marks)
    a = times[-1] + 24
    players = people + setup(a, 0, True) + setup(a + 8, 2, True)
    rows = [rally(t) for t in [*times, a, a + 8]]
    report = {"me": 0, "mate": 1, "players": players, "rallies": rows}
    apply_estimates(report)
    assert all(r["win"] for r in rows[:21])
    assert [r["game"] for r in rows[-3:]] == [1, 2, 2]
    for p in players:
        if p[0] > a - 2 and p[1] == 0:
            p[4] = 0.55
    apply_estimates(report)
    assert rows[20]["win"] is None


def test_rescan_tracks_personal_notes_across_player_renumbering():
    markers = [[0.15, 0.17], [0.24, 0.80], [0.59, 0.66], [0.67, 0.47]]
    before = {"me": 1, "mate": 0, "at": 3, "players": markers}
    after = {"at": 3, "players": [markers[2], markers[3], markers[1], markers[0]]}
    mapping = lineup_map(before, after)
    assert mapping == {0: 3, 1: 2, 2: 0, 3: 1}
    after.update(map_selection(before, mapping))
    assert after["me"] == 2 and after["mate"] == 3
    report = {
        "edited": True,
        "rallies": [
            rally(
                4,
                False,
                serve=True,
                mine=True,
                estimate={"server": 1, "serve": True, "win": False, "game": 1, "source": "service"},
                review={
                    "side": [0, 1],
                    "player": 1,
                    "outcome": False,
                    "reason": "serve",
                    "cue": {"player": 1},
                },
            )
        ],
    }
    assert has_edits({"rallies": report["rallies"]})
    restore_edits(report, before, after, [1, 0])
    r = report["rallies"][0]
    assert report["scoreTeam"] == [2, 3] and report["me"] == 2
    assert r["review"]["side"] == [3, 2] and r["review"]["player"] == 2
    assert r["review"]["cue"]["player"] == 2 and r["estimate"]["server"] == 2
    assert summarize(report)["errors"] == {"serve": 1}
    select_player(report, 0, 1)
    assert r["win"] and not r["serve"] and not r["mine"]
    assert "errors" not in summarize(report)


def test_wrong_or_ambiguous_marker_assignments_cannot_move_a_personal_tip():
    a = {"me": 1, "mate": None, "at": 1.5, "players": [[0.4, 0.4], [0.7, 0.7]]}
    b = {**a, "at": 3.0}
    assert lineup_map(a, b) is None
    seen = [[1.53, 0, 0.7, 0.7, 0.82, 0.9, 0.81], [1.53, 1, 0.41, 0.4, 0.32, 0.25, 0.81]]
    assert lineup_map(a, b, seen) == {0: 1, 1: 0}
    assert lineup_map(a, b, seen[:-1]) is None
    assert lineup_map(a, {**a, "players": [[0.39, 0.4], [0.41, 0.4]]}) is None
    with pytest.raises(ValueError):
        restore_edits({"rallies": [rally(3, False, review={"player": 1})]}, a, b, [1])
