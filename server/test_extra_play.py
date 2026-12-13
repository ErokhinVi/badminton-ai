"""Regression tests for observed rally windows. No clips, model or downloads required."""

from copy import deepcopy

from server.analysis import split_play


def trajectory(at, y0, y1, count=15, score=0.93):
    return [[at + i / 30, 0.25 + 0.01 * i, y0 + (y1 - y0) * i / (count - 1), score] for i in range(count)]


def step(at, who=0):
    return [
        [at, who, 0.3, 0.6, 0.3, 0.2, 0.92],
        [at + 0.4, who, 0.3, 0.6, 0.3, 0.27, 0.92],
    ]


def test_isolated_clean_flight_needs_footwork_and_does_not_invent_contacts():
    path = trajectory(12, 0.4, 0.28)
    feet = step(12, -9)
    events = []
    original = deepcopy([path, feet, events])
    assert split_play(path, feet, 25, events) == [(11.5, 12.917)]
    assert [path, feet, events] == original
    assert split_play(path, [], 25) == []
    assert split_play(trajectory(12, 0.4, 0.28, score=0.4), feet, 25) == []
    assert split_play(trajectory(12, 0.4, 0.4), feet, 25) == []
    # A short toss close to an earlier exchange is not isolated.
    earlier = trajectory(5, 0.4, 0.2, 75)
    assert split_play(earlier + path, feet, 25) == split_play(earlier, feet, 25)


def test_short_launch_and_descent_can_bracket_a_hidden_middle():
    launch = trajectory(10, 0.46, 0.27, 8)
    landing = trajectory(13, 0.26, 0.48)
    contacts = [[10, 0], [13.4, 1]]
    assert split_play(launch + landing, step(12), 20, contacts) == [(9.8, 13.967)]
    assert split_play(launch + landing, [], 20, contacts) == [(12.8, 13.967)]
    assert not split_play(launch + landing, step(12), 20, [])
    assert all(s > 10.25 for s, _ in split_play(launch + trajectory(13, 0.46, 0.27), step(12), 20, contacts))


def test_unseen_continuation_can_only_pad_observed_play():
    path = trajectory(10, 0.46, 0.36, 7)
    running = sorted(step(11.5) + step(12.0, 1) + step(12.5, 2))
    assert split_play(path, running, 20, [[10, 0]]) == [(9.7, 12.7)]
    assert split_play(path, running, 20) == []
    assert split_play([], running, 20, [[10, 0]]) == []


def test_steep_landing_needs_repeated_steps_not_a_single_moving_player():
    landing = trajectory(12, 0.33, 0.62, 24)
    feet = sorted(step(10.5) + step(10.5, 1) + step(11, 2) + step(11, 3))
    assert split_play(landing, feet, 17) == [(9.5, 13.217)]
    assert split_play(landing, step(10.5), 17) == []


def test_sustained_run_pads_the_end_without_swallowing_the_next_flight():
    path = trajectory(5, 0.44, 0.23, 61)
    feet = sorted(step(7.5) + step(7.5, 1) + step(8, 2) + step(8.5, 3) + step(8.5) + step(9, 1))
    assert split_play(path, feet, 20) == [(4.8, 9.5)]
    first, second = split_play(path + trajectory(10, 0.5, 0.3, 61), feet, 20)
    assert 7 <= first[1] < second[0] <= 10


def test_long_run_and_steep_landing_never_overlap_their_padding():
    path = trajectory(5, 0.44, 0.23, 61)
    landing = trajectory(11, 0.33, 0.62, 24)
    feet = sorted(
        step(7.5)
        + step(7.5, 1)
        + step(8, 2)
        + step(8.5, 3)
        + step(8.5)
        + step(9, 1)
        + step(9.5, 2)
        + step(9.5, 3)
        + step(10, 0)
        + step(10, 1)
    )
    first, second = split_play(path + landing, feet, 20)
    assert first[1] == 9.5
    assert 7 <= first[1] <= second[0] <= 11
    assert second[1] >= landing[-1][0]
