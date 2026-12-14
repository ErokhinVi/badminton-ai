"""Synthetic, anonymous action attribution on a side-view court."""

from copy import deepcopy

from server.attribution import attribute
from server.scoring import carry_annotations, overview, select_player
from server.storage import has_edits


def point(n, x, y):
    return [round(n / 30, 5), x, y, 0.9]


def report(pts, hits, server, near=0.72, deep=0.72):
    players = []
    frames = []
    for tick in range(44):
        t = tick / 10
        frames.append([t, 0, 1, 0, 1, 0, 0, 0, 0])
        players.extend(
            [
                [t, 0, near, 0.65, 0.65, deep, 0.95],
                [t, 1, 0.91, 0.46, 0.46, 0.91, 0.95],
                [t, 2, 0.22, 0.59, 0.59, 0.22, 0.95],
                [t, 3, 0.14, 0.42, 0.42, 0.14, 0.95],
            ]
        )
    estimate = {"serve": server in (0, 1), "server": server, "win": False, "game": 1, "source": "service"}
    row = {
        "estimate": estimate,
        "start": 0.75,
        "end": pts[-1][0] + 0.25,
        "win": False,
        "mine": server == 0,
        "serve": estimate["serve"],
        "game": 1,
    }
    return {
        "rallies": [row],
        "players": players,
        "projections": frames,
        "events": hits,
        "shuttle": pts,
        "scoreTeam": [0, 1],
        "me": 0,
        "mate": 1,
    }


def mark(data):
    state = data["rallies"][0]["estimate"]
    attribute(data, [state], [0, 1])
    return state.get("fault")


def test_fault_mapping_follows_the_server_and_manual_override():
    pts = [point(30 + i, 0.68 - 0.009 * i, 0.43 - 0.001 * i * (20 - i) + 0.105 * i / 20) for i in range(21)]
    original = report(pts, [[1, 0]], 0)
    note = mark(original)
    assert note == {
        "outcome": False,
        "side": [0, 1],
        "player": 0,
        "time": 1,
        "reason": "serve",
        "shot": "serve",
    }
    assert not has_edits(original)
    rows = original["rallies"]
    assert overview(rows, {1: [0, 1]}, 0)["errors"] == {"serve": 1}
    assert "errors" not in overview(rows, {1: [0, 1]}, 1)
    corrected = deepcopy(rows)
    corrected[0].pop("estimate")
    corrected[0]["win"] = True
    carry_annotations(rows, corrected)
    assert corrected[0]["estimate"]["fault"] == note
    assert "errors" not in overview(corrected, {1: [1, 0]}, 0)
    original["edited"] = True
    select_player(original, 1, 0)
    assert "errors" not in overview(rows, {1: [0, 1]}, 1)
    select_player(original, 2, 3)
    assert "errors" not in overview(rows, {1: [1, 0]}, 2)
    assert not mark(report(pts, [[1.21, 2]], 0))
    assert not mark(report(pts[:7] + pts[15:], [[1, 0]], 0))
    assert not mark(report(pts, [[1, 0]], 1))
    unknown = report(pts, [[1, 0]], 0)
    unknown["rallies"][0]["estimate"]["win"] = None
    assert not mark(unknown)


def test_return_into_net_needs_a_contact_and_direction_change():
    first = [point(30 + i, 0.27 + 0.02 * i, 0.43 - 0.0013 * i * (18 - i) + 0.09 * i / 18) for i in range(19)]
    reply = [
        point(48 + i, 0.63 - 0.13 * i / 23, 0.52 - 0.001 * i * (23 - i) + 0.04 * i / 23) for i in range(1, 24)
    ]
    pts = first + reply
    hits = [[1, 2], [1.633, 0]]
    fault = mark(report(pts, hits, 2))
    assert fault["shot"] == "return" and fault["reason"] == "net" and fault["player"] == 0
    assert fault["time"] == 1.6
    assert not mark(report(pts, [[1, 2]], 2))
    assert not mark(report(pts, hits + [[2, 2]], 2))
    assert not mark(report(pts, hits, 0))
    assert not mark(report(first + reply[6:], hits, 2))


def test_short_pop_up_block_requires_both_players_and_a_clear_landing():
    opening = [point(30 + i, 0.62 - i * 0.013, 0.4 - 0.008 * i) for i in range(10)]
    incoming = opening + [point(59 + i, 0.41 + 0.016 * i, 0.306 + 0.012 * i) for i in range(17)]
    rise = [
        point(75 + i, 0.666 - 0.0002 * i, 0.498 - 0.001 * i * (30 - i) + 0.158 * i / 30) for i in range(1, 31)
    ]
    pts = incoming + rise
    hits = [[2.04, 3], [2.5, 0]]
    data = report(pts, hits, 0)
    fault = mark(data)
    assert fault["shot"] == "block" and fault["reason"] == "miss" and fault["time"] == 2.5
    assert not mark(report(pts, [[2.5, 1]], 0))
    assert not mark(report(incoming + rise[8:], hits, 0))
    hidden = report(pts, hits, 0)
    hidden["players"] = [p for p in hidden["players"] if p[1] != 1 or p[0] < 2.1]
    assert not mark(hidden)
    missing = report(pts, hits, 0)
    missing["projections"] = []
    assert not mark(missing)
    overlap = report(pts, hits, 0)
    for p in overlap["players"]:
        if p[1] == 1:
            p[2] = 0.70
    assert not mark(overlap)


def test_rear_overhead_is_distinct_from_a_low_return():
    incoming = [point(46 + i, 0.52 + 0.012 * i, 0.08 + 0.012 * i) for i in range(15)]
    reply = [
        point(60 + i, 0.688 - 0.03 * i if i <= 4 else 0.568 - 0.004 * i, 0.248 + 0.018 * i)
        for i in range(1, 20)
    ]
    pts = incoming + reply
    hits = [[2, 0]]
    fault = mark(report(pts, hits, 0, 0.76, 0.83))
    assert fault["shot"] == "overhead" and fault["reason"] == "net"
    assert not mark(report(pts, [], 0, 0.76, 0.83))
    assert not mark(report(pts, hits, 0))
    assert not mark(report(pts, hits + [[2.24, 2]], 0, 0.76, 0.83))


def test_replay_lead_in_is_not_a_late_serve_or_a_second_contact():
    pts = [point(30 + i, 0.68 - 0.009 * i, 0.43 - 0.001 * i * (20 - i) + 0.105 * i / 20) for i in range(21)]
    data = report(pts, [[1, 0]], 0)
    row = data["rallies"][0]
    row["start"] = 0.0
    assert mark(data) is None
    row["estimate"]["play"] = [1.0, 1.7]
    data["events"].append([1.45, 2])
    assert mark(data) is None
    data["events"].pop()
    assert mark(data)["reason"] == "serve"
