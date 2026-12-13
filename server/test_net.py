from server import analysis, shuttle

SIDE = [[0.08, 0.4], [0.38, 0.3], [0.96, 0.65], [0.8, 1.4]]


def _feet(moving=True):
    return [
        [1.9 + 0.4 * i, who, x, 0.66, 0.5, 0.3 + 0.06 * i if moving else 0.3, 0.9]
        for i in range(3)
        for who, x in enumerate([0.24, 0.80])
    ]


def _net(lift=False, visible=True, x=246, court=SIDE, missing=-1):
    frames, stamps, fragments = [], [], []
    for i in range(21):
        u, y = (
            (x - 3 * i, 132 - 6 * i + round(0.28 * i * i)) if lift else (x, 110 + 2 * i + round(0.07 * i * i))
        )
        moving = visible and (not lift or i < 8)
        frames.append([] if i == missing else [shuttle.Peak(i, u, y, 0.77, moving)])
        stamps.append(2 + i / 30)
    tracked = shuttle._flights(frames, stamps, court, _feet(), fragments=fragments)
    wrists = [[2.0, 0, (x + 0.5) / 512, 0.44], [2.1, 0, (x + 0.5) / 512, 0.44]]
    return tracked, wrists, fragments


def test_a_drop_can_show_a_short_rally_without_scoring_a_hit_or_inventing_a_missing_point():
    tracked, wrists, fragments = _net(missing=11)
    assert tracked == []
    flight, contacts, isolated = analysis._recover_net_flights(tracked, _feet(), wrists, fragments)
    assert len(flight) == 20
    assert round(2 + 11 / 30, 5) not in [p[0] for p in flight]
    assert contacts == []
    assert analysis.impact_events(contacts, _feet(), [2.0], wrists) == []
    assert analysis.split_play(flight, _feet(), 9, [], isolated) == [(1.8, 2.867)]


def test_lift_from_hand_still_requires_normal_contact_checks():
    tracked, wrists, fragments = _net(lift=True)
    assert tracked == []
    flight, contacts, _ = analysis._recover_net_flights(tracked, _feet(), wrists, fragments)
    assert len(flight) == 21
    assert contacts == flight
    assert analysis.impact_events(contacts, _feet(), [], wrists) == [[2.0, 0]]
    assert analysis.impact_events(contacts, _feet(), [], []) == []


def test_no_extra_flight_without_measured_footwork_and_nearby_wrist():
    track, wrists, fragments = _net()
    empty = ([], [], set())
    assert analysis._recover_net_flights(track, _feet(False), wrists, fragments) == empty
    assert analysis._recover_net_flights(track, _feet(), [], fragments) == empty
    assert analysis._recover_net_flights(track, _feet(), [[2.0, 1, 0.9, 0.7]], fragments) == empty
    assert not _net(visible=False)[2]
    assert not _net(court=None)[2]


def test_another_courts_drop_is_not_recovered():
    track, wrists, fragments = _net(x=440)
    assert fragments
    assert analysis._recover_net_flights(track, _feet(), wrists, fragments) == ([], [], set())


def test_no_new_points_over_a_measured_path():
    _, wrists, fragments = _net()
    observed = [[2.5, 0.61, 0.44, 0.72]]
    assert analysis._recover_net_flights(observed, _feet(), wrists, fragments) == (
        observed,
        observed,
        set(),
    )


def _clear(height=0.18):
    return [
        [1 + i / 30, 0.45 - 0.30 * i / 30, 0.28 - height * (1 - (i / 15 - 1) ** 2), 0.73] for i in range(31)
    ]


def _receiver(direction=-1):
    return [[1 + i / 8, 0, 0.28 - 0.014 * i, 0.53, 0.52, 0.25 + direction * 0.019 * i, 0.9] for i in range(9)]


def test_high_clear_to_retreating_receiver_needs_no_guessed_hit():
    pts, players = _clear(), _receiver()
    assert analysis.impact_events(pts, players, []) == []
    assert analysis.split_play(pts, players, 10) == [(0.8, 2.5)]


def test_no_rally_from_flat_toss_runner_towards_net_or_long_detection_gap():
    assert not analysis.split_play(_clear(0.04), _receiver(), 10)
    assert not analysis.split_play(_clear(), _receiver(1), 10)
    assert not analysis.split_play(_clear(), [], 10)
    pts = _clear()
    assert not analysis._high_arc(pts[:7] + pts[16:], _receiver(), 1, 2)
