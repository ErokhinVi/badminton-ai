"""An unseen exchange must not turn a later service into a point."""

from types import SimpleNamespace

import numpy as np
import pytest

from server import service_sequence as sequence
from server.serve_detection import Service
from server.service_breaks import interrupted, suspect
from server.service_motion import HZ


def start(t, side, box, actor=None):
    return Service(t, side, box, actor, True, end=t + 2, play_end=t + 1.6)


def evidence():
    size = 48 * HZ
    m = SimpleNamespace(
        play=np.zeros(size),
        pace=np.zeros(size),
        speed=np.zeros((size, 4)),
        raised=np.zeros((size, 4)),
        mask=np.ones((size, 4), dtype=bool),
    )
    poses = SimpleNamespace(raw=np.zeros(size), side=np.zeros(size, dtype=bool))
    return m, poses


@pytest.mark.parametrize("mirror", [False, True])
@pytest.mark.parametrize("near", [False, True])
def test_anonymous_server_contradicts_both_pairs(near, mirror):
    # The third stance was read at the receiver's end. Changing just the
    # serving end would reconcile both diagonals. The outcome stays open.
    turns = [
        start(2, not near, mirror, 2),
        start(8, near, mirror, 0),
        start(14, near, not mirror),
        start(20, not near, mirror, 2),
        start(26, near, not mirror, 1),
    ]
    assert suspect(turns) == {2}
    m, _ = evidence()
    sequence._decide({}, m, turns, 28.1, None)
    a, b = turns[1:3]
    assert a.win is a.source is None and a.withheld == "server"
    assert b.serving is None and b.win is (not near)
    assert b.near is near and b.play_end is not None
    assert len(turns) == 5


@pytest.mark.parametrize(
    "change", ["known", "diagonal", "wrist", "game", "switch", "missing", "let", "break", "anonymous"]
)
def test_a_single_anomaly_cannot_override_a_delivery(change):
    s = [
        start(2, False, True, 2),
        start(8, True, True, 0),
        start(14, True, False),
        start(20, False, True, 2),
        start(26, True, False, 1),
    ]
    if change == "known":
        s[2].actor = 0
    elif change == "diagonal":
        s[3].box = False
    elif change == "wrist":
        s[2].from_wrist = True
    elif change == "game":
        s[4].game = 2
    elif change == "switch":
        s[4].home = False
    elif change == "missing":
        s[4].box = None
    elif change == "let":
        s[0].repeated = True
    elif change == "break":
        s[4].t += 40
    else:
        s[3].actor = None
    assert not suspect(s)


@pytest.mark.parametrize("missing", ["short", "middle", "edge", "visible", "different_end"])
def test_lost_camera_requires_room_for_an_exchange(missing):
    m, poses = evidence()
    turns = [start(3, True, False, 1), start(21, False, True, 2)]
    if missing == "short":
        m.mask[10 * HZ : 12 * HZ] = False
    elif missing == "edge":
        m.mask[5 * HZ : 10 * HZ] = False
    elif missing != "visible":
        m.mask[10 * HZ : 14 * HZ] = False
    if missing == "different_end":
        turns[-1].home = False
    assert bool(interrupted(turns, 0, m, poses)) == (missing == "middle")


@pytest.mark.parametrize("clue", ["partner", "box", "none"])
def test_brief_loss_needs_a_second_sign_of_interruption(clue):
    m, poses = evidence()
    m.mask[11 * HZ : 13 * HZ] = False
    turns = [start(4, True, True, 0), start(18, False, True, 3), start(24, True, False, 1)]
    if clue == "box":
        turns[-1].box = True
    if clue == "partner":
        turns[1] = start(18, True, False, 1)
    assert bool(interrupted(turns, 0, m, poses)) == (clue != "none")


@pytest.mark.parametrize("play", ["release", "motion", "same_end", "unrelated", "exchange"])
def test_response_has_to_follow_an_opposing_release(monkeypatch, play):
    m, poses = evidence()
    if play != "motion":
        poses.raw[10 * HZ] = 0.72
        poses.side[10 * HZ] = play == "same_end"
    if play != "release":
        t = 17 if play == "unrelated" else 11
        m.play[t * HZ : (t + 2) * HZ] = 1
        m.pace[t * HZ : (t + 2) * HZ] = 1
    turns = [start(3, False, False, 2), start(24, True, False, 1)]
    monkeypatch.setattr(sequence, "launches", lambda _: poses)
    sequence._decide({}, m, turns, 26.1, None)
    a = turns[0]
    if play == "exchange":
        assert a.win is a.source is None and a.withheld == "gap"
    else:
        assert a.win is True and a.source == "service" and a.withheld is None


@pytest.mark.parametrize("held", [True, False])
@pytest.mark.parametrize("near", [True, False])
@pytest.mark.parametrize("mirror", [True, False])
def test_neighbors_track_both_the_diagonal_and_the_server(near, mirror, held):
    turns = [
        start(3, near, mirror, 0),
        start(11, near != held, None),
        start(20, near, mirror if held else not mirror, 0 if held else 1),
    ]
    assert suspect(turns) == {1}
    turns[1].near = not turns[1].near
    assert not suspect(turns)


@pytest.mark.parametrize("change", ["end", "box", "actor", "game", "break", "anonymous", "let", "wrist"])
def test_neighbors_cannot_resolve_a_single_unreliable_cue(change):
    s = [start(2, False, True, 0), start(10, True, False), start(18, False, True, 0)]
    if change == "end":
        s[2].home = False
    elif change == "box":
        s[0].box = False
    elif change == "actor":
        s[0].actor = 1
    elif change == "game":
        s[2].game = 2
    elif change == "break":
        s[2].t += 24
    elif change == "anonymous":
        s[0].actor = None
    elif change == "let":
        s[2].repeated = True
    else:
        s[1].from_wrist = True
    assert not suspect(s)


def rotations(sides, box):
    actors = {True: 0, False: 2}
    court = {True: box, False: not box}
    seen = set()
    for i, side in enumerate(sides):
        if i:
            if side != sides[i - 1] and side in seen:
                actors[side] ^= 1
            court[side] = not court[side]
        seen.add(side)
        yield start(i * 9 + 1, side, court[side], actors[side])


def test_legal_doubles_turns_survive_any_one_missing_server():
    from dataclasses import replace
    from itertools import product

    for sides in product([True, False], repeat=7):
        for mirror in (True, False):
            turns = list(rotations(sides, mirror))
            for i in range(1, len(turns) - 1):
                for box in (turns[i].box, None):
                    trial = list(turns)
                    trial[i] = replace(turns[i], actor=None, box=box)
                    assert not suspect(trial)
