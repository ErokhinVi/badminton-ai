"""Unit tests for post-association player attribution. No model or clip required."""

import pytest

from server.players import _anonymous_motion, _filter_identities


def sample(t, i=0, x=0.3, y=0.25, *, u=0.4, score=0.9):
    return [t, i, u, 0.6, x, y, score]


def test_jump_removes_both_observations_and_their_wrists_without_cascading():
    rows = [sample(0), sample(0.13), sample(0.26, y=0.46), sample(0.39), sample(0.52)]
    rows.insert(3, sample(0.26, 1, y=0.8))
    wrists = [p[:4] for p in rows for _ in range(2)]
    motion = _anonymous_motion(rows, [])
    _filter_identities(rows, wrists, [-1, 1], 0, [])
    assert [p[:2] for p in rows] == [[0, 0], [0.26, 1], [0.52, 0]]
    assert wrists == [p[:4] for p in rows for _ in range(2)]
    assert len(motion) == 6 and all(p[1] < 0 for p in motion)


def test_reject_weak_cropped_feet_but_keep_a_clear_edge_and_missing_projection():
    rows = [
        sample(0.1, u=0.991, score=0.33),
        sample(0.2, u=0.01, score=0.42),
        sample(0.3, u=0.99),
        sample(0.4, x=None, y=None),
        sample(1, x=0.8),
    ]
    assert [p[0] for p in _anonymous_motion(rows, [])] == [0.3, 0.4, 1]
    _filter_identities(rows, None, [-1, 1], 0, [])
    assert [p[0] for p in rows] == [0.3, 0.4, 1]


@pytest.mark.parametrize("direction", [-1, 1])
def test_switch_guard_preserves_anchor_and_only_extends_before_detection(direction):
    def time(t):
        return 10 + direction * t

    rows = sorted(sample(time(t)) for t in (0, 0.5, 0.64, 0.78, 4))
    support = _anonymous_motion(rows, [])
    _filter_identities(rows, None, [-1, 1], 10, [time(2.5)])
    assert {p[0] for p in rows} == {10, time(4)}
    assert len(support) == 5 and all(p[1] < 0 for p in support)


@pytest.mark.parametrize("direction", [-1, 1])
def test_long_gap_requires_three_joint_frames_with_arbitrary_roster_order(direction):
    from server.analysis import _runner_bins

    def time(t):
        return 60 + direction * t

    def pair(t):
        return [sample(time(t)), sample(time(t), 2, x=0.7)]

    solo = [sample(time(40 + k * 0.13), x=0.3 + k * 0.05) for k in range(5)]
    early = pair(41) + pair(41.13)
    confirmed = pair(42) + pair(42.13) + pair(42.26)
    rows = sorted(pair(0) + solo + early + confirmed)
    wrists = [p[:4] for p in rows]
    other = sample(time(5), -1)
    support = _anonymous_motion(rows, [other])
    _filter_identities(rows, wrists, [-1, 1, -1, 1], 60, [])
    assert rows == sorted(pair(0) + confirmed)
    assert wrists == [p[:4] for p in rows]
    assert len(support) == len(rows) + len(solo) + len(early)
    assert all(p[1] < -1 for p in support)
    assert _runner_bins(support)


def test_one_missing_partner_or_a_singles_match_does_not_trigger_joint_loss():
    rows = [sample(0), sample(0, 2), sample(20), sample(40), sample(41, 2)]
    before = rows.copy()
    _filter_identities(rows, None, [-1, 1, -1, 1], 0, [])
    assert rows == before
    rows = [sample(0), sample(0, 1, y=0.75), sample(41)]
    _filter_identities(rows, None, [-1, 1], 0, [])
    assert len(rows) == 3
