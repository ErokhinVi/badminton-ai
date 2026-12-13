from server.analysis import refine_contacts

FEET = [[1.0, 0, 0.6, 0.8]]
WRIST = [[1.0, 0, 0.55, 0.55]]
SPANS = [(0.3, 1.8)]
INCOMING = [[0.88, 0.48, 0.4], [0.92, 0.52, 0.4], [0.96, 0.56, 0.4], [1.0, 0.60, 0.4]]
RETURN = [[1.13, 0.50, 0.4], [1.17, 0.46, 0.4], [1.21, 0.42, 0.4], [1.25, 0.38, 0.4]]
TURN = INCOMING + [[1.04, 0.56, 0.4], [1.08, 0.52, 0.4]]


def check(shuttle, feet=FEET, wrist=WRIST, events=None, spans=SPANS):
    return refine_contacts(shuttle, feet, wrist, events or [], spans, 1)


def test_return_flight_needs_both_measured_legs():
    assert check(INCOMING + RETURN) == [[1.0, 0]]
    assert check(INCOMING) == []
    assert check(INCOMING + RETURN[:3]) == []
    assert check(INCOMING + [[t + 0.5, x, y] for t, x, y in RETURN]) == []


def test_reversal_without_identity_is_not_attributed_to_the_nearest_player():
    both = WRIST + [[1.0, 1, 0.65, 0.55]]
    assert check(TURN, wrist=both) == [[1.0, None]]
    assert check(INCOMING + RETURN, wrist=both) == []


def test_no_change_to_boundaries_or_events_outside_the_window():
    spans = [(0.0, 1.0)]
    initial = [[0.45, 1]]
    assert check(TURN, events=initial, spans=spans) == initial
    assert spans == [(0.0, 1.0)]
    assert check(TURN, events=initial, spans=[]) == initial
    assert check(TURN, events=initial, spans=[(1.0, 1.2)]) == [[0.45, 1], [1.0, None]]
    assert initial == [[0.45, 1]]


def test_duplicate_evidence_never_replaces_a_contact():
    for existing in ([[0.74, 1]], [[1.25, None]], [[1.45, 0]], [[0.56, 0]]):
        assert check(INCOMING + RETURN, events=existing) == existing


def test_no_confirmation_without_a_player_or_above_feet_measurement():
    assert check(TURN, feet=[]) == []
    assert check(TURN, wrist=[]) == []
    assert check(TURN, wrist=[[1.0, 0, 0.1, 0.2]]) == []
    assert check(TURN, feet=[[1.0, 0, 0.6, 0.41]]) == []


def test_discontinuity_across_unrelated_paths():
    assert check(INCOMING + [[t, x + 0.27, y] for t, x, y in RETURN]) == []
    assert check(INCOMING + [[t, 1.2 - x, y] for t, x, y in RETURN]) == []
    assert (
        check(
            INCOMING
            + [
                [1.12, 0.52, 0.4],
                [1.15, 0.49, 0.4],
                [1.24, 0.46, 0.4],
                [1.25, 0.42, 0.4],
            ]
        )
        == []
    )


def test_throw_apex_is_not_a_contact():
    arc = [
        [0.92, 0.56, 0.52],
        [0.96, 0.58, 0.46],
        [1.0, 0.6, 0.4],
        [1.04, 0.62, 0.46],
        [1.08, 0.64, 0.52],
    ]
    assert check(arc) == []
