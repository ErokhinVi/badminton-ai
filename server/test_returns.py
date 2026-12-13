from copy import deepcopy

from server.analysis import confirm_returns

IN = [[1 + i * 0.04, 0.30 + 0.015 * i, 0.4, 0.77] for i in range(4)]
OUT = [[1.38 + i * 0.04, 0.25 - 0.04 * i, 0.4, 0.74] for i in range(4)]
FOOT = [[1.12, 0, 0.35, 0.65, 0.25, 0.18, 0.88]]
HAND = [[1.12, 0, 0.36, 0.45]]
SPANS = [(0.8, 2.5)]


def check(points, feet=FOOT, hands=HAND, audio=None, events=None, spans=SPANS):
    return confirm_returns(points, feet, hands, audio or [], events or [], spans, aspect=1)


def test_slow_arrival_and_fast_reversal_count_only_once_and_leave_the_path_untouched():
    measured = IN + OUT
    snapshot = deepcopy(measured)
    assert check(measured) == [[1.12, None]]
    assert measured == snapshot
    assert check(measured, events=[[1.12, None]]) == [[1.12, None]]


def test_overlapping_wrists_do_not_create_a_player_identity():
    assert check(
        IN + OUT,
        feet=FOOT + [[1.12, 1, 0.33, 0.68, 0.26, 0.23, 0.90]],
        hands=HAND + [[1.12, 1, 0.33, 0.45]],
    ) == [[1.12, None]]


def test_without_wrist_a_single_peak_can_corroborate_two_clear_legs():
    assert check(IN + OUT, hands=[], audio=[1.21]) == [[1.21, None]]
    assert check(IN + OUT, hands=[]) == []
    assert check(IN + OUT, hands=[], audio=[1.14, 1.37]) == []
    assert check(IN + OUT, hands=[], audio=[1.63]) == []


def test_no_turn_after_occlusion_even_with_a_pulse():
    straight = [[t, 1 - x, y, q] for t, x, y, q in OUT]
    assert check(IN + straight, audio=[1.12]) == []
    assert check(IN + straight, audio=[1.26]) == []


def test_no_guess_across_a_long_gap_an_impossible_jump_or_unsupported_detections():
    assert check(IN + [[t + 0.5, x, y, q] for t, x, y, q in OUT]) == []
    assert check(IN + [[t - 0.16, x + 0.62, y, q] for t, x, y, q in OUT]) == []
    assert check(IN + OUT[:3]) == []
    assert check(IN + [[t, x, y, 0.3] for t, x, y, q in OUT]) == []
    assert check(IN + [p[:3] for p in OUT]) == []
    assert check(IN + [[t + 0.13 * (i > 1), x, y, q] for i, (t, x, y, q) in enumerate(OUT)]) == []


def test_an_isolated_pulse_also_needs_an_elevated_wrist_and_a_visible_incoming_flight():
    separated = IN + [[3.0, 0.18, 0.5, 0.75]]
    assert check(separated, audio=[1.14]) == [[1.14, None]]
    assert check(separated, audio=[1.22]) == []
    assert check(separated, hands=[], audio=[1.14]) == []
    assert check(separated, feet=[], audio=[1.14]) == []
    assert check(separated, feet=[[1.12, 0, 0.35, 0.47]], audio=[1.14]) == []
    assert check(separated[:2], audio=[1.14]) == []


def test_suppress_already_counted_or_out_of_window_contacts():
    assert check(IN + OUT, spans=[]) == []
    assert check(IN + OUT, spans=[(0.5, 1.2), (1.3, 1.8)]) == []
    assert check(IN + OUT, spans=[(0.5, 1.12)]) == []
    for existing in ([[0.88, 0]], [[1.22, None]], [[1.61, 1]]):
        assert check(IN + OUT, events=existing) == existing
        assert check(IN + OUT, audio=[1.13], events=existing) == existing
