"""Synthetic courts. No media or tournament-specific labels are needed."""

from copy import deepcopy
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from server import scoring
from server import service_sequence as sequence
from server.score_cards import ScoreCards
from server.serve_detection import Service, _sequence, detect
from server.service_motion import HZ, ServiceObservations, _grid, avg, measure, shift
from server.storage import encode, has_edits


def rally(t):
    return {
        "start": t,
        "end": t + 2.0,
        "game": 1,
        "win": None,
        "mine": None,
        "serve": None,
        "hits": None,
        "autoHits": True,
    }


def service(t, near=True, box=True, home=True, actor=None):
    return Service(t, near, box, actor, home, round(t * HZ), 0.55, 2.0, t + 2.0)


def doubles(*, turn=False, sparse=False):
    """Three service holds with the same four players. Direction is arbitrary."""
    players = []
    obs = ServiceObservations()
    shuttle = []
    events = []
    rows = []
    for point, (near, even) in enumerate([(True, True), (True, False), (False, False)]):
        center = 4 + point * 12
        events.append([center + 1, 0 if near else 2])
        rows.append(rally(center))
        shuttle.extend([[center + j / 25, 0.48 + 0.012 * j, 0.42, 0.89] for j in range(32)])
        sign = 1 if even == near else -1
        for tick in range(-4 * HZ, 8 * HZ):
            t = center + tick / HZ
            live = 0 <= tick < 2 * HZ
            for i in range(4):
                own = i < 2
                front = i % 2 == 0
                on_serve = own == near
                if on_serve:
                    x, z = (0.38 * sign, 2.4) if front else (0.0, 4.6)
                else:
                    x, z = (-1.12 * sign, 3.0) if front else (sign * 1.6, 4.7)
                if live:
                    x += np.sin(5.5 * t + i) * 0.68
                    z += np.sin(4 * t + i) * 0.6
                elif tick >= 2 * HZ or tick < -2.5 * HZ:
                    x = 0.2 if front else -1.0
                    z = 4.8 if front else 5.7
                y = z if own else -z
                if turn:
                    x, y = -x, -y
                u, v = 0.5 + x / 6.1, 0.5 + y / 13.4
                players.append([t, i, u, v, u, v, 0.92])
                if sparse and t > 6:
                    continue
                obs.samples.append((t, x, y, 0.92, 0.99 if live else 0.50, 0.36 if live else 0.1, u))
    return {
        "players": players,
        "me": 0,
        "mate": 1,
        "events": events,
        "shuttle": shuttle,
        "rallies": rows,
    }, obs


@pytest.mark.parametrize("turn", [True, False])
def test_recovers_real_launches_and_skips_spare_flight(turn):
    d, obs = doubles(turn=turn)
    d["rallies"].insert(1, rally(10))
    d["shuttle"].extend([[10 + i / 25, 0.3, 0.2, 0.9] for i in range(12)])
    d["shuttle"].sort()
    assert sequence.refine(d, obs, 36)
    assert [r["win"] for r in d["rallies"]] == [True, False, None]
    assert [r["serve"] for r in d["rallies"]] == [True, True, False]
    assert [r["mine"] for r in d["rallies"]] == [True, True, False]
    assert [r["hits"] for r in d["rallies"]] == [1, 1, 1]
    assert not has_edits(d)
    frozen = encode(d)
    scoring.apply_estimates(d)
    assert encode(d) == frozen
    scoring.select_player(d, 2, 3)
    assert [r["win"] for r in d["rallies"]] == [False, True, None]
    assert [r["mine"] for r in d["rallies"]] == [False, False, True]
    scoring.select_player(d, 1, 0)
    assert [r["win"] for r in d["rallies"]] == [True, False, None]
    assert all(r["mine"] is False for r in d["rallies"])


@pytest.mark.parametrize("guard", ["edited", "known", "reviewed", "single", "sparse", "mate", "empty"])
def test_unusable_or_edited_observations_leave_flight_report_intact(guard):
    d, obs = doubles(sparse=guard == "sparse")
    if guard == "edited":
        d["edited"] = True
    if guard == "known":
        d["rallies"][0]["win"] = False
    if guard == "reviewed":
        d["rallies"][1]["review"] = {"outcome": True}
    if guard == "single":
        d["players"] = [p for p in d["players"] if p[1] in (0, 2)]
    if guard == "mate":
        d["mate"] = 2
    if guard == "empty":
        obs.samples = []
    before = deepcopy(d)
    assert not sequence.refine(d, obs, 36)
    assert d == before


def test_resegmented_rallies_do_not_borrow_earlier_predictions():
    d, obs = doubles()
    assert sequence.refine(d, obs, 36)
    d["rallies"][1]["end"] += 0.5
    assert scoring._sequence_estimates(d, (0, 1)) is None
    d["rallies"][1]["end"] -= 0.5
    d["rallies"][0]["win"] = False
    d["edited"] = True
    scoring.apply_estimates(d)
    assert d["rallies"][0]["win"] is False
    assert scoring._sequence_estimates(d, (0, 1)) is None


def test_anonymous_observations_do_not_assign_player_ids():
    frame = np.zeros((200, 400, 3), dtype=np.uint8)
    obs = ServiceObservations()
    good = SimpleNamespace(foot=(0.45, 0.7), score=0.88, height=0.3, wrists=[(0.39, 0.5)])
    off = SimpleNamespace(foot=(-0.2, 0.7), score=0.91, height=0.26, wrists=[])
    obs.add(1.25, frame, [good, off], np.eye(3))
    assert len(obs.samples) == 1
    assert obs.samples[0] == pytest.approx([1.25, -0.305, 2.68, 0.88, 2 / 3, 0.4, 0.45])
    assert not any(obs.cards.posts)
    assert not any(isinstance(v, np.ndarray) for v in obs.samples[0])


def test_time_grid_preserves_missing_observations_and_has_no_wraparound():
    data = np.array(
        [
            [0, 1.0, 2.0, 0.8, 0, 0, 0],
            [0, 2.0, 3.0, 0.9, 0, 0, 0],
            [0, 2.0, 5.0, 0.3, 0, 0, 0],
            [2.0, 0.0, -3.0, 0.8, 0, 0, 0],
        ]
    )
    z = _grid(data)
    assert z[0, :, 2].tolist() == [0, 0, 2, 3]
    assert not z[HZ].any()
    assert z[2 * HZ, :, 2].tolist() == [-3, 0, 0, 0]
    x = np.arange(4)
    assert shift(x, -1 / HZ).tolist() == [0, 0, 1, 2]
    assert shift(x, 1 / HZ).tolist() == [1, 2, 3, 0]
    assert avg(x, 0, 2 / HZ).tolist() == [0.5, 1.5, 2.5, 1.5]


def test_sparse_pose_bridging_requires_two_complete_unambiguous_neighbors():
    from server.service_motion import _fill_gaps

    z = np.zeros((12, 4, 7))
    z[:, :2, 1:4] = [[0.4, 2.0, 0.7], [-0.8, 4.0, 0.7]]
    z[1, :2] = 0
    z[3:5, 0] = z[3:5, 1]
    z[3:5, 1] = 0
    z[6:9, :2] = 0
    z[10, :2] = 0
    z[11, 0, 1] = 2.6
    _fill_gaps(z)
    assert np.allclose(z[1, :2], z[0, :2])
    assert np.allclose(z[3:5, :2], z[0, :2])
    assert not z[6:9].any()
    assert not z[10].any()
    assert not z[:, 2:].any()


def test_shaky_stationary_feet_are_smoothed_but_a_cut_is_preserved():
    from server.service_motion import _smooth_jitter

    z = np.zeros((32, 4, 7))
    z[:, 0, 3] = 0.8
    z[::2, 0, 1] = 0.16
    z[1::2, 0, 1] = -0.16
    z[16:, 0, 1] += 3.0
    before = z.copy()
    _smooth_jitter(z)
    assert z[1:14, 0, 1].std() < 0.08
    assert np.array_equal(before[15:17], z[15:17])
    assert not z[:, 1:].any()


def test_wide_high_serve_is_confirmed_by_an_observed_wrist_only():
    from server.serve_detection import confirm_servers

    track = [[2.0 + i / 30, 0.57 - i * 0.01, 0.44 - i * 0.02, 0.88] for i in range(6)]
    people = []
    for i in range(8):
        t = 2.0 + (i - 7) / HZ
        people.extend(
            [
                [t, 0, 0.60, 0.63, 0.70, 0.74, 0.91],
                [t, 1, 0.49, 0.79, 0.51, 0.88, 0.90],
                [t, 2, 0.52, 0.33, 0.32, 0.28, 0.84],
                [t, 3, 0.44, 0.32, 0.61, 0.22, 0.85],
            ]
        )
    report = {"players": people, "shuttle": track}
    wrists = [[2.0, 0, 0.57, 0.45]]
    candidate = service(2.0, near=False, box=None)
    confirm_servers(report, [candidate], wrists, 16 / 9, (0, 1))
    assert candidate.actor == 0 and candidate.serving is True and candidate.box is True
    # The release can follow the peak of the stance by half a second.
    # A receiver in the same diagonal is weak evidence against the observed wrist.
    diagonal = service(1.47, near=False, box=True)
    confirm_servers(report, [diagonal], wrists, 16 / 9, (0, 1))
    assert diagonal.actor == 0 and diagonal.serving is True and diagonal.from_wrist
    conflict = service(1.47, near=False, box=False)
    confirm_servers(report, [conflict], wrists, 16 / 9, (0, 1))
    assert not conflict.from_wrist and conflict.actor is None
    for wrist, shot in (
        ([], track),
        (wrists, track[:3]),
        ([[2.0, 1, 0.57, 0.45]], track),
        (wrists, [[t, x, 0.45, q] for t, x, y, q in track]),
    ):
        weak = service(2.0, near=False, box=None)
        confirm_servers(dict(report, shuttle=shot), [weak], wrist, 16 / 9, (0, 1))
        assert weak.actor is None and weak.serving is False
    known = service(2.0, near=False, box=True, actor=2)
    confirm_servers(report, [known], wrists, 16 / 9, (0, 1))
    assert known.actor == 2 and known.serving is False


def test_flight_from_wrist_resolves_a_waiting_stance_before_the_sequence(monkeypatch):
    from server import serve_detection as detection

    d, obs = doubles()
    m = measure(d, np.asarray(obs.samples))
    wait = service(10.0, box=False, actor=0)
    wait.weight, wait.strength = 3.0, 0.24
    launch = service(14.5, box=None)
    launch.weight = 1.4
    m.play[wait.k : launch.k] = 0
    f = detection.launches(m)
    f.recorded[wait.k] = 0.0
    f.recorded[launch.k] = 1.0
    f.value[launch.k] = 0.30
    monkeypatch.setattr(detection, "launches", lambda _: f)
    monkeypatch.setattr(detection, "_candidates", lambda *args: [deepcopy(wait), deepcopy(launch)])
    monkeypatch.setattr(detection, "_high_service", lambda *args: (True, 0, False))
    d["rallies"] = []
    without = detect(m, d, (0, 1), 36)
    assert len(without) == 1 and without[0].k == wait.k
    with_wrist = detect(m, d, (0, 1), 36, wrists=[[14.5, 0, 0.5, 0.5]])
    assert len(with_wrist) == 1 and with_wrist[0].k == launch.k and with_wrist[0].actor == 0


def test_service_order_after_the_change_infers_a_mirrored_court():
    start = service(2.0, home=False)
    seq = [start]
    for i in range(24):
        # Both pairs serve in turn. The receiving team won the rally
        # whenever the serve changes. Here u is reversed.
        near = i % 2 == 0
        even = (i // 2 + (not near)) % 2 == 0
        seq.append(service(24.0 + 10 * i, near=near, box=not even))
    assert sequence._reflected(seq)
    assert not sequence._reflected(seq[1:])
    assert not sequence._reflected(seq[:8])
    for s in seq:
        s.box = not s.box
    assert not sequence._reflected(seq)
    for s in seq[1::2]:
        s.box = not s.box
    assert not sequence._reflected(seq)


@pytest.mark.parametrize("mirror", [False, True])
@pytest.mark.parametrize("problem", [None, "rally", "crossed", "same", "receiver", "no_partner"])
def test_opening_diagonal_survives_a_screen_but_not_an_exchange(mirror, problem):
    prev = service(3, home=False)
    first = service(28, box=None)
    first.game = 2
    following = service(40, near=False, box=mirror)
    size = 43 * HZ
    x = np.zeros((size, 4))
    x[:, 2] = -0.4 if mirror else 0.4
    x[:, 0] = -2 * x[:, 2]
    depth = np.full_like(x, 2.5)
    mask = np.ones_like(x, dtype=bool)
    play = np.zeros(size)
    front = np.ones_like(x)
    hold = slice(first.k - 2 * HZ, first.k)
    front[hold, 2] = 0
    mask[hold, 3] = False
    depth[hold, 2] = 4.5
    if problem == "rally":
        play[first.k - HZ] = 1
    elif problem == "crossed":
        x[first.k :, 2] *= -1
    elif problem == "same":
        following.box = not mirror
    elif problem == "receiver":
        x[hold, 0] *= -1
    elif problem == "no_partner":
        mask[:, 3] = False
    m = SimpleNamespace(
        x=x, depth=depth, mask=mask, play=play, pace=np.zeros(size), front=front, setup=np.ones((size, 2))
    )
    # The camera orientation is uncertain in a short recording. The box
    # after the opening must be opposite to the one held during the gap.
    assert sequence._continuous(prev, first, m, None, following, mirror) == (problem is None)
    assert first.box is None and first.actor is None


def test_waiting_in_formation_is_not_a_serve():
    d, obs = doubles()
    data = np.array(obs.samples)
    idle = data[data[:, 0] == 3.0]
    still = np.vstack([idle.copy() for _ in range(10 * HZ)])
    still[:, 0] = np.repeat(np.arange(10 * HZ) / HZ, 4)
    d.update(rallies=[], events=[], shuttle=[])
    m = measure(d, still)
    assert not detect(m, d, (0, 1), 10)


@pytest.mark.parametrize(
    "reason", ["stroke", "earlier", "other_side", "pickup", "delay", "fragment", "no_swing", "cut"]
)
def test_late_flight_needs_overheads_and_a_visible_return(reason):
    from server.serve_detection import _reacquired_end

    end, stop = 3 * HZ, 6 * HZ
    m = SimpleNamespace(
        play=np.zeros(stop),
        mask=np.ones((stop, 4), bool),
        depth=np.full((stop, 4), 3.0),
        raised=np.zeros((stop, 4)),
    )
    m.raised[end - HZ, 0] = 1
    if reason != "other_side":
        m.raised[end - HZ // 2, 2] = 1
    first = end + HZ // 2
    if reason == "delay":
        first += HZ
    if reason != "no_swing":
        m.raised[first, 1] = 1
    m.play[first : first + 5] = 1
    m.play[first + 9 : first + 13] = 1
    if reason == "earlier":
        m.play[HZ] = 1
    elif reason == "pickup":
        m.depth[first, 3] = 1
    elif reason == "fragment":
        m.play[first + 2 : first + 5] = 0
    elif reason == "cut":
        stop = first + 2
    recovered = _reacquired_end(m, 0, end, stop)
    assert recovered == (first + 4 + round(0.4 * HZ) if reason == "stroke" else end)


def test_same_service_box_and_long_break_do_not_award_points():
    d, obs = doubles()
    m = measure(d, np.array(obs.samples))
    seq = [service(3.0), service(14.0), service(190.0, near=False)]
    sequence._decide(d, m, seq, 192, obs.cards)
    assert seq[0].repeated
    assert all(s.win is None for s in seq)


@pytest.mark.parametrize("old", [True, False])
@pytest.mark.parametrize("mode", ["visible", "crowded", "cut", "second_pause", "no_change", "no_anchor"])
def test_side_after_occlusion_requires_a_unique_break_and_visible_neighbors(old, mode):
    new = old if mode == "no_change" else not old
    last = None if mode == "no_anchor" else new
    prior = 65 if mode == "second_pause" else 10
    seq = [
        service(3, home=old),
        service(13, home=old),
        service(23, home=None),
        service(85, home=None),
        service(85 + prior, home=None),
        service(96 + prior, home=new),
        service(106 + prior, home=last),
    ]
    m = SimpleNamespace(mask=np.ones((180 * HZ, 4), dtype=bool))
    if mode != "crowded":
        m.mask[35 * HZ : 48 * HZ] = False
    if mode == "cut":
        m.mask[90 * HZ : 92 * HZ] = False
    sequence._bridge_change(seq, m)
    assert [s.home for s in seq[2:5]] == ([old, new, new] if mode == "visible" else [None] * 3)
    assert all(s.actor is None for s in seq)
    assert seq[3].serving == (new if mode == "visible" else None)


def test_side_bridge_does_not_extrapolate_through_minutes_without_a_named_player():
    seq = [
        service(t, home=side)
        for t, side in zip((1, 10, 50, 184, 199), (True, True, None, False, False), strict=True)
    ]
    seq[2].end = 178
    m = SimpleNamespace(mask=np.ones((205 * HZ, 4), dtype=bool))
    m.mask[18 * HZ : 32 * HZ] = False
    sequence._bridge_change(seq, m)
    assert seq[2].home is None


def test_missing_launch_and_crossed_ends():
    d, obs = doubles()
    m = measure(d, np.array(obs.samples))
    ss = [service(2.0, near=None, box=None), service(13.0, near=False), service(28.0, near=True, home=False)]
    sequence._decide(d, m, ss, 30, obs.cards)
    assert ss[0].serving is None and ss[0].win is False
    assert ss[1].win is False
    assert [s.game for s in ss] == [1, 1, 2]
    assert ss[2].win is None
    ss[2].box = False
    sequence._games(ss)
    assert [s.game for s in ss] == [1, 1, 1]


@pytest.mark.parametrize("leading", [False, True])
def test_interval_replay_keeps_the_eleventh_point_only(leading):
    prior = [service(5.0 + 10 * i) for i in range(18)]
    for i, p in enumerate(prior):
        p.game = 3
        p.win = leading if i < 10 else not leading
    before = service(190.0, near=leading, home=True)
    aborted = service(245.0, near=not leading, home=False)
    resumed = service(257.0, near=not leading, home=False, box=False)
    for p in (before, aborted, resumed):
        p.game = 3
    seq = [*prior, before, aborted, resumed]
    assert sequence._interval_repeat(seq, len(prior))
    assert not sequence._interval_repeat(seq, len(prior) + 1)
    resumed.box = True
    assert not sequence._interval_repeat(seq, len(prior))
    resumed.box = False
    prior[0].win = None
    assert not sequence._interval_repeat(seq, len(prior))
    prior[0].win = not leading
    assert not sequence._interval_repeat(seq, len(prior))


@pytest.mark.parametrize("pace", [0.62, 0.68, 0.85])
def test_fast_walking_after_a_repeat_does_not_merge_two_serves(pace):
    # The same player repeats the serve from the same box. The next
    # exchange finishes quickly, followed by a walk with no more strokes.
    s = service(3.0, actor=0)
    repeat = service(16.0, actor=0)
    following = service(25.0, box=False, actor=0)
    following.strength = 0.39
    s.weight = repeat.weight = 3.2
    m = SimpleNamespace(energy=np.full(32 * HZ, -0.22), pace=np.full(32 * HZ, pace), play=np.zeros(32 * HZ))
    m.play[repeat.k : repeat.k + 2 * HZ] = 1
    assert _sequence([s, repeat, following], m) == [s, repeat, following]


def test_peak_inside_an_exchange_does_not_replace_first_serve():
    d, obs = doubles()
    m = measure(d, np.array(obs.samples))
    a = service(4.0)
    echo = service(6.5)
    echo.weight = 0.81
    b = service(16.0, box=False)
    assert _sequence([a, echo, b], m) == [a, b]


@pytest.mark.parametrize(
    "score,expected",
    [
        ((19, 18), None),
        ((20, 19), True),
        ((20, 20), None),
        ((20, 21), False),
        ((29, 29), None),
        ((19, 21), None),
    ],
)
def test_net_greeting_needs_a_possible_game_point(score, expected):
    seq = [service(1.0) for _ in range(sum(score) + 1)]
    for i, r in enumerate(seq[:-1]):
        r.win = i < score[0]
    assert sequence._finish(seq, None) is expected
    seq[3].win = None
    assert sequence._finish(seq, None) is None


def test_flipping_board_requires_a_consistent_history_and_one_visible_board():
    cards = ScoreCards()
    services = [service(5.0 + i * 12) for i in range(4)]
    for s in services[:-1]:
        s.source = "service"
    digits = np.eye(6, dtype=np.float32)
    for k, t in enumerate([5.0, 17.0, 29.0, 41.0, 46.0]):
        for j in range(5):
            cards.posts[0].append((t + j * 0.125, digits[[0, k]]))
    assert cards.read(services) == (0, True)
    services[1].near = False
    assert cards.read(services) == (None, None)
    services[1].near = True
    cards.posts[1] = cards.posts[0].copy()
    assert cards.read(services) == (None, None)


def test_partial_opening_uses_a_stable_board_change_before_camera_lock(monkeypatch):
    from server import score_cards as board

    cards = ScoreCards()
    game = [service(12.0 + 12 * i, near=True, home=False) for i in range(4)]
    digits = np.eye(8, dtype=np.float32)
    for i, current in enumerate(game, 1):
        current.source = "service"
        cards.posts[1].extend((current.t - 0.5 + j * 0.15, digits[[1, i]]) for j in range(6))
    before = [(2 + j * 0.15, digits[[1, 0]]) for j in range(9)]
    after = [(6 + j * 0.15, digits[[1, 1]]) for j in range(30)]
    monkeypatch.setattr(board, "_unregistered", lambda path, visible: before + after)
    report = {"projections": [[11.0]]}
    actual = deepcopy(game)
    sequence._opening(report, actual, cards, "test")
    assert len(actual) == 5
    assert actual[0].win is False and actual[0].source == "board"
    assert actual[0].serving is None and actual[0].actor is None
    assert actual[0].end < 6.0 and actual[1].t < 11.0
    assert cards.opening(game, None, 11.0) is None
    assert cards.opening(game, "test", 3.0) is None
    game[0].near = False
    assert cards.opening(game, "test", 11.0) is None
    game[0].near = True
    game[1].near = False
    assert cards.opening(game, "test", 11.0) is None
    for early in (
        before,
        after,
        before[:1] + after,
        before + after[:2],
        [(t, digits[[2, 0]]) for t, _ in before] + after,
        before + after[:8] + [(t, digits[[1, 3]]) for t, _ in after[8:12]] + after[12:],
    ):
        assert board._opening_change(early, digits[[1, 1]], 1) is None


def test_two_flips_follow_the_orientation_of_the_match():
    cards = ScoreCards()
    services = [service(2.0), service(15.0, near=False)]
    services[0].source = "service"
    digits = np.eye(5, dtype=np.float32)
    for i, t in enumerate([2.0, 15.0, 20.0]):
        for j in range(4):
            cards.posts[0].append((t + j * 0.16, digits[[i, 3]]))
    assert cards.read(services) == (None, False)
    services[0].source = None
    assert cards.read(services) == (None, None)


def test_late_board_needs_repeated_views_of_one_consistent_new_digit():
    from server.score_cards import _late_change, _View

    numbers = np.eye(7, dtype=np.float32)
    previous = _View(numbers[[0, 1]], 0.97, 8)

    def changes(*values):
        return np.stack([numbers[[k, 1]] for k in values])

    # The scorer's hand crosses the field. The shape does not stabilize.
    assert _late_change(previous, changes(0, 3, 4, 5, 6, 0)) is None
    assert _late_change(previous, changes(0, 0, 4, 4, 4)) is None
    assert _late_change(previous, changes(0, 0, 4, 4, 4, 4)) is False
    conflict = np.concatenate([changes(4, 4, 4, 4), numbers[[0, 6]][None]])
    assert _late_change(previous, conflict) is None


def test_no_board_from_plain_yellow_lines():
    frame = np.zeros((360, 640, 3), dtype=np.uint8)
    cv2.line(frame, (8, 9), (10, 240), (0, 255, 255), 3)
    cards = ScoreCards()
    cards.add(0, frame, np.eye(3))
    assert cards.read([service(1), service(15)]) == (None, None)


def test_first_partial_exchange_does_not_require_a_service():
    d, obs = doubles()
    m = measure(d, np.array(obs.samples))
    services = [service(0.2, near=None, box=None), service(9.0, near=False)]
    assert sequence._reliable(m, services, d["rallies"][:2], 36.0, 0.0)
    services[1].home = None
    assert not sequence._reliable(m, services, d["rallies"][:2], 36.0, 0.0)


def test_handback_needs_a_full_descent_stationary_pair_and_an_actual_wrist():
    from server.service_finish import _handback

    people = []
    for i in range(-4, 3):
        t = 8.0 + i * 0.1
        people.append([t, 0, 0.50, 0.70, 0.41, 0.69, 0.97])
        people.append([t, 1, 0.42, 0.89, 0.52, 0.86, 0.93])
    report = {"players": people}
    shot = [[8.0 - k * 0.034, 0.45 - 0.006 * k, 0.51 - k * 0.014, 0.8] for k in range(10, -1, -1)]
    hands = [[8.0, 0, 0.45, 0.51]]
    s = service(2.0, near=True, box=True)
    assert _handback(s, report, hands, shot, 8.5, 16 / 9) is True
    assert _handback(s, report, [], shot, 8.5, 16 / 9) is None
    assert _handback(s, report, [[8.0, 0, 0.32, 0.51]], shot, 8.5, 16 / 9) is None
    assert _handback(s, report, hands, shot[-3:], 8.5, 16 / 9) is None
    assert _handback(s, report, hands, shot + [[8.2, 0.53, 0.42, 0.9]], 8.5, 16 / 9) is None
    assert _handback(s, {"players": people[::2]}, hands, shot, 8.5, 16 / 9) is None
    s.box = False
    assert _handback(s, report, hands, shot, 8.5, 16 / 9) is None


def prepared_scene(near=True, mirrored=False):
    """Four people are waiting for service. The camera stops before the hit."""
    d = {"players": [], "rallies": [], "shuttle": []}
    samples = []
    x_sign = -1 if mirrored else 1
    z_sign = 1 if near else -1
    players = [(0.35, 2.45), (-0.2, 4.7), (-1.2, -3.2), (0.75, -4.5)]
    for k in range(10 * HZ):
        t = k / HZ
        for who, (dx, dz) in enumerate(players):
            x, z = x_sign * dx, z_sign * dz
            u, v = 0.5 + x / 6.1, 0.5 + z / 13.4
            samples.append([t, x, z, 0.9, 0.75, 0.32, u])
            d["players"].append([t, who, u, v, u, v, 0.9])
    m = measure(d, np.array(samples))
    return d, m


@pytest.mark.parametrize("near", [True, False])
@pytest.mark.parametrize("mirrored", [True, False])
def test_prepared_service_requires_the_players_to_settle_in_a_new_formation(near, mirrored):
    d, m = prepared_scene(near, mirrored)
    s = service(2, near=not near, home=near, actor=2)
    assert sequence._prepared_service(s, m, d, (0, 1), 10) is True
    s.home = not near
    assert sequence._prepared_service(s, m, d, (2, 3), 10) is False
    s.home = near
    s.near = near
    s.actor = 0
    s.box = (not mirrored) == near
    assert sequence._prepared_service(s, m, d, (0, 1), 10) is None
    s.box = not s.box
    assert sequence._prepared_service(s, m, d, (0, 1), 10) is True
    s.actor = 1
    assert sequence._prepared_service(s, m, d, (0, 1), 10) is None


@pytest.mark.parametrize(
    "change",
    [
        "moving",
        "immediate",
        "intervening",
        "flight",
        "missing",
        "rackets_down",
        "crossing",
        "wrong_end",
        "lost_view",
        "flat",
        "same_box",
        "repeat",
        "known",
    ],
)
def test_incomplete_or_conflicting_service_preparation_does_not_award_a_point(change):
    d, m = prepared_scene()
    s = service(2, near=False, actor=2)
    assert sequence._prepared_service(s, m, d, (0, 1), 10) is True
    if change == "moving":
        m.pace[-6:] = 0.22
    elif change == "immediate":
        s.end = 8
    elif change == "intervening":
        m.play[6 * HZ : 8 * HZ] = m.pace[6 * HZ : 8 * HZ] = 1
    elif change == "flight":
        m.play[-3] = 1
    elif change == "missing":
        m.mask[-4:, 1] = False
    elif change == "rackets_down":
        m.raised[-10:] = m.wing[-10:] = 0
    elif change == "crossing":
        m.x[-8:, 2] = np.linspace(-0.2, 0.4, 8)
    elif change == "wrong_end":
        s.home = False
    elif change == "lost_view":
        m.x = m.x[:-10]
    elif change == "flat":
        m.depth[-12:, 1] = m.depth[-12:, 0]
    elif change == "same_box":
        m.x[-12:, 0] *= -1
    elif change == "repeat":
        s.repeated = True
    elif change == "known":
        s.win = False
    assert sequence._prepared_service(s, m, d, (0, 1), 10) is None


def test_prepared_service_is_only_a_fallback_and_must_agree_with_the_landing(monkeypatch):
    from server import service_finish as finish

    d, _ = prepared_scene()
    s = service(2, near=False, actor=2)
    monkeypatch.setattr(finish, "point_end", lambda *a: True)
    finish.confirm_last(d, s, 10, [], 16 / 9, None, None, prepared=False)
    assert s.win is None and s.source is None
    monkeypatch.setattr(finish, "point_end", lambda *a: None)
    finish.confirm_last(d, s, 10, [], 16 / 9, None, None, prepared=False)
    assert s.win is False and s.source == "formation"


def test_last_point_recheck_uses_one_short_window_and_skips_cuts(monkeypatch):
    from server import service_finish as finish

    d, _ = doubles()
    d["projections"] = [[1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]]
    called = []

    def measure_window(path, windows, frames, detail, progress, include_rear=False):
        assert detail and include_rear
        called.extend(windows)
        return []

    monkeypatch.setattr(finish, "observe", measure_window)
    s = service(12.0)
    s.end = 27.0
    finish.confirm_last(d, s, 28.0, [], 16 / 9, "unused", lambda _: None)
    assert not called and s.win is None
    finish.confirm_last(d, s, 42.0, [], 16 / 9, "unused", lambda _: None)
    assert len(called) == 1 and 0 < called[0][1] - called[0][0] < 10
    s.win = False
    finish.confirm_last(d, s, 42.0, [], 16 / 9, "unused", lambda _: None)
    assert len(called) == 1 and s.win is False


def test_short_serve_must_descend_in_the_opposite_box_without_a_return():
    from server.service_finish import _short_serve

    s = service(2.0, near=True, box=True)
    shot = [[2.4 + i * 0.04, 0.35, 0.20 + i * 0.01, 0.89] for i in range(8)]
    frame = [[2.68, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]]
    players = [[2.68, 2, 0.36, 0.28, 0.36, 0.28, 0.90]]
    assert _short_serve(s, shot, frame, players, []) is True
    assert _short_serve(s, shot, frame, players, [[2.6, 2]]) is None
    assert _short_serve(s, shot, frame, [], []) is None
    s.box = False
    assert _short_serve(s, shot, frame, players, []) is None


@pytest.mark.parametrize("mirror,home", [(False, False), (False, True), (True, False), (True, True)])
@pytest.mark.parametrize("fps", [24, 30, 60])
def test_end_of_file_needs_an_observed_bounce_well_beyond_the_sideline(monkeypatch, mirror, home, fps):
    from server import service_finish as finish
    from server import shuttle_bounce as bounce

    # Synthetic moving spot and a static court line, sampled at the file rate.
    x = 0.87 if mirror else 0.13
    report = {
        "events": [[6.0, 0]],
        "players": [[6.0, 0, 0.46, 0.72, 0.42, 0.75, 0.98], [7.0, 2, 0.35, 0.26, 0.3, 0.24, 0.87]],
        "shuttle": [[6.0, 0.43, 0.48, 0.85]]
        + [[7.0 - k / 30, x, 0.26 - k * 0.012, 0.88] for k in range(7, -1, -1)],
        "projections": [[7.0, 0.64, 0.0, 0.18, 0.0, 1.0, 0.0, 0.0, 0.0]],
    }

    class Camera:
        mode = "floor"
        closed = False

        def get(self, prop):
            assert prop == cv2.CAP_PROP_FPS
            return fps

        def set(self, prop, k):
            assert prop == cv2.CAP_PROP_POS_FRAMES
            self.index = k
            self.closed = False
            return True

        def read(self):
            dt = (self.index - 7 * fps - 1) / fps
            self.index += 1
            if dt > 0 and self.mode == "cut":
                return False, None
            frame = np.full((720, 1280, 3), 60, dtype=np.uint8)
            frame[:, round(x * 1280) + 24 : round(x * 1280) + 28] = 220
            y = 0.26 + 0.36 / fps + 0.36 * dt
            if dt > 0:
                if self.mode == "disappear":
                    return True, frame
                y = 0.26 + 0.36 / fps - (0.36 * dt if self.mode == "return" else 0.17 * dt - 0.32 * dt**2)
            cv2.circle(frame, (round(x * 1280), round(y * 720)), 3, (220, 220, 220), -1)
            return True, frame

        def release(self):
            self.closed = True

    camera = Camera()
    monkeypatch.setattr(bounce, "open_video", lambda _: camera)
    s = service(5.4, home=home)
    finish.confirm_last(report, s, 7.7, [], 16 / 9, "test", None)
    assert s.source == "out" and s.win is (not home)
    assert camera.closed
    for camera.mode in ("return", "disappear", "cut"):
        assert bounce.wide_bounce("test", report, s) is None
        assert camera.closed
    camera.mode = "floor"
    # Within roughly one shuttle width of the line, with no identified
    # hitter, or on the hitter's own side, the result must stay open.
    for margin in (0.14, 0.10):
        close = deepcopy(report)
        close["projections"][0][1] = 1 - 2 * margin
        close["projections"][0][3] = margin
        assert bounce.wide_bounce("test", close, s) is None
    assert bounce.wide_bounce("test", dict(report, events=[]), s) is None
    report["players"][0][5] = 0.2
    assert bounce.wide_bounce("test", report, s) is None


def test_first_flight_needs_exchange_or_active_movement():
    from server.serve_detection import _active_opening

    d, obs = doubles()
    m = measure(d, np.asarray(obs.samples))
    m.speed[:] = 0.6
    m.energy[:] = 0.2
    d["events"] = [[0.35, 0], [1.50, 2]]
    assert not _active_opening(d, m, 1.0)
    assert _active_opening(d, m, 1.8)
    m.speed[3, 0] = 2.0
    assert _active_opening(d, m, 1.0)
    m.energy[:] = -0.5
    assert not _active_opening(d, m, 1.0)


@pytest.mark.parametrize("brightness", [112, 220])
def test_floor_contact_is_required_on_a_short_serve(monkeypatch, brightness):
    from server import service_finish as finish
    from server import shuttle_bounce as bounce

    s = service(2.0, near=True, box=True)
    s.end = 3.8
    t, x = 2.8, 0.34
    report = {
        "events": [],
        "shuttle": [[t - k / 30, x, 0.29 - 0.012 * k, 0.91] for k in range(10, -1, -1)],
        "projections": [[t, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]],
        "players": [[t, 2, 0.35, 0.29, 0.35, 0.29, 0.96]],
    }

    def patches(path, time, u, v):
        for i in range(-3, 11):
            a = np.full((130, 130), 78, np.uint8)
            dt = i / 30
            y = 0.36 * dt if dt <= 0 or path == "descending" else -0.13 * dt + 0.34 * dt**2
            cv2.circle(a, (65, round(65 + y * 1000)), 4, (brightness,), -1)
            yield time + dt, a, round(u * 1600) - 65, round(v * 1000) - 65, 1600, 1000

    monkeypatch.setattr(bounce, "_patches", patches)
    assert finish.point_end(s, report) is None
    assert finish.point_end(s, report, "descending") is None
    assert finish.point_end(s, report, "bounce") is True
    # A serve can fall inside the court yet miss the diagonal box.
    # A normal rally would allow that landing, so don't fall through.
    s.box = False
    assert finish.point_end(s, report, "bounce") is None
    s.box = True
    report["projections"][0][6] = -0.054
    assert finish.point_end(s, report, "bounce") is None


def test_disappearing_flight_is_not_a_landing(monkeypatch):
    from server import service_finish as finish

    d, _ = doubles()
    s = service(2.0)
    s.end = 5.3
    d["shuttle"] = [[5.0 - k / 30, 0.67, 0.74 - 0.014 * k, 0.78] for k in range(9, -1, -1)]
    d["events"] = []
    d["players"] = [[5.0, 1, 0.61, 0.75, 0.61, 0.75, 0.9]]
    d["projections"] = [[5.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]]
    args = (d["shuttle"], d["projections"], d["players"], s.home, [])
    assert scoring._landing(*args) is False
    monkeypatch.setattr(finish, "inside_bounce", lambda *a: False)
    assert finish.point_end(s, d, "test") is None
    monkeypatch.setattr(finish, "inside_bounce", lambda *a: True)
    assert finish.point_end(s, d, "test") is False


@pytest.mark.parametrize("duration, expected", [(20.0, "cut"), (36.0, "last")])
def test_unawarded_points_keep_their_reason_across_player_selection(duration, expected):
    d, _ = doubles()
    services = [service(4), service(11), service(18)]
    services[0].repeated = True
    services[1].win, services[1].source = True, "service"
    sequence._write(d, services, (0, 1), duration)
    for team in [(0, 1), (2, 3)]:
        scoring.select_player(d, *team)
        first, second, last = (r["estimate"] for r in d["rallies"])
        assert first["withheld"] == "repeat" and last["withheld"] == expected
        assert first["source"] is first["win"] is last["source"] is last["win"] is None
        assert "withheld" not in second and second["win"] is (team[0] == 0)


def test_replay_context_not_counted_as_active_play_and_no_score_leaks():
    from server.analysis import summarize

    d, obs = doubles()
    assert sequence.refine(d, obs, 36)
    active = [r["estimate"]["play"] for r in d["rallies"]]
    for r, (a, b) in zip(d["rallies"], active, strict=True):
        assert r["start"] < a < b <= r["end"]
    summary = summarize(d)
    assert summary["seconds"] == round(sum(b - a for a, b in active), 2)
    assert summary["seconds"] < sum(r["end"] - r["start"] for r in d["rallies"])
    scoring.select_player(d, 2, 3)
    assert [r["estimate"]["play"] for r in d["rallies"]] == active


def test_score_correction_never_adds_handbacks_as_hits():
    from server.jobs import update_auto_hits

    d, _ = doubles()
    s = service(3)
    s.play_end = 4.5
    d["shuttle"] = []
    d["events"] = [[t, 0] for t in (1.55, 2.3, 2.97, 3.8, 4.53, 4.9, 5.3)]
    sequence._write(d, [s], (0, 1), 8)
    sequence.frame_replays(d, 8)
    r = d["rallies"][0]
    assert r["hits"] == 3
    r.update(win=False, hits=None)
    d.pop("serviceSequence")
    update_auto_hits(d)
    assert r["hits"] == 3
    r.update(autoHits=False, hits=1)
    update_auto_hits(d)
    assert r["hits"] == 1
    r.update(autoHits=True, start=1.5, end=4.0)
    update_auto_hits(d)
    assert r["hits"] == 4


@pytest.mark.parametrize("direction", [-1, 1])
def test_second_scan_restores_an_early_serve_without_changing_score_or_replay(direction):
    d, _ = doubles()
    s = service(3)
    s.play_end = 4.5
    s.win = True
    s.source = "service"
    d["shuttle"] = []
    d["events"] = [[t, 0] for t in (1.55, 2.45, 3.8, 4.9)]
    sequence._write(d, [s], (0, 1), 8)
    base = deepcopy(d)
    sequence.frame_replays(base, 8)
    d["flight"] = [[2.4 + j / 30, 0.5 + direction * j / 100, 0.3, 0.8] for j in range(10)]
    sequence.frame_replays(d, 8)
    row = d["rallies"][0]
    old = base["rallies"][0]
    assert [row[k] for k in ("start", "end", "serve", "win")] == [
        old[k] for k in ("start", "end", "serve", "win")
    ]
    assert row["estimate"]["play"] == [2.4, 4.5]
    assert old["hits"] == 1 and row["hits"] == 2
    # Reapplying persisted evidence or switching ends retains the interval.
    scoring.apply_estimates(d)
    assert row["estimate"]["play"] == [2.4, 4.5]
    scoring.select_player(d, 2, 3)
    assert row["estimate"]["play"] == [2.4, 4.5]
    assert row["win"] is not old["win"]


@pytest.mark.parametrize(
    ("times", "dx", "strength"),
    [
        ((2.5, 2.5, 2.5, 2.53), 0.01, 0.9),
        ((2.5, 2.54, 2.58), 0.0, 0.9),
        ((2.5, 2.54, 2.58), 0.01, 0.2),
        ((2.3, 2.6, 2.7), 0.01, 0.9),
        ((1.5, 1.54, 1.58), 0.01, 0.9),
        ((4.7, 4.75, 4.8), 0.01, 0.9),
    ],
)
def test_second_scan_ignores_noise_padding_and_handbacks(times, dx, strength):
    d, _ = doubles()
    s = service(3)
    s.play_end = 4.5
    d["shuttle"] = []
    sequence._write(d, [s], (0, 1), 8)
    d["flight"] = [[t, 0.5 + j * dx, 0.3, strength] for j, t in enumerate(times)]
    sequence.frame_replays(d, 8)
    assert d["rallies"][0]["estimate"]["play"] == [3, 4.5]


def test_independent_observations_can_extend_the_measured_play_window():
    s = service(3)
    s.play_end = 4.1
    flight = [[t, 0.35, 0.4, 0.8] for t in (2.6, 2.64, 2.68, 4.2, 4.24, 4.28)]
    assert sequence._play_window(s, 2, flight) == [2.6, 4.28]
    # One isolated detection on each end cannot turn the lead-in or
    # reaction into playable time.
    assert sequence._play_window(s, 2, [flight[0], flight[-1]]) == [3, 4.1]
    assert sequence._play_window(s, 2, [p[:3] + [0.2] for p in flight]) == [3, 4.1]


def test_sparse_replay_padding_keeps_points_and_time_and_is_idempotent():
    from server.analysis import summarize

    d, obs = doubles()
    assert sequence.refine(d, obs, 36)
    before = deepcopy(d)
    d["shuttle"] = []
    summary = summarize(d)
    sequence.frame_replays(d, 36)
    rows = d["rallies"]
    for row, old in zip(rows, before["rallies"], strict=True):
        assert row["start"] <= old["start"] and old["end"] < row["end"]
        assert row["estimate"] == old["estimate"]
        assert row["end"] <= 36
    scoring.apply_estimates(d)
    assert summarize(d) == summary
    assert [r["estimate"] for r in rows] == [r["estimate"] for r in before["rallies"]]
    once = deepcopy(d)
    sequence.frame_replays(d, 36)
    assert d == once
    scoring.select_player(d, 2, 3)
    assert rows[0]["win"] is not before["rallies"][0]["win"]
    assert rows[0]["estimate"]["play"] == before["rallies"][0]["estimate"]["play"]


@pytest.mark.parametrize(
    ("heights", "expected"),
    [
        ([0.21, 0.15, 0.09], 3.5),
        ([0.09, 0.15, 0.21], 1.5),
        ([0.77, 0.69, 0.64], 1.5),
        ([0.21, 0.2, 0.205], 1.5),
    ],
)
def test_high_lift_gets_landing_time_only_above_the_court(heights, expected):
    players = [[4, i, 0.2, y, 0.2, 0.5, 0.9] for i, y in enumerate([0.3, 0.4, 0.7, 0.75])]
    track = [[3.9 + 0.05 * i, 0.4, y, 0.9] for i, y in enumerate(heights)]
    assert sequence._replay_tail(track, players, 0, (1, 4)) == expected


def test_only_a_brief_glimpse_of_serve_leaves_time_for_a_hidden_return():
    track = [[1 + i * 0.05, 0.4, 0.32, 0.8] for i in range(7)]
    assert sequence._replay_tail(track, [], 0, (1, 3)) == 3.25
    assert sequence._replay_tail(track, [], 0, (1, 7)) == 1.75
    assert sequence._replay_tail(track + [[2, 0.5, 0.49, 0.7]], [], 0, (1, 3)) == 1.75


def test_short_track_includes_the_serve_and_time_to_see_the_landing():
    d, _ = doubles()
    s = service(6)
    s.play_end = 7.5
    # Clear detections at both ends of a short sequence may belong only
    # to the return. The serve itself and landing can be outside the track.
    d["shuttle"] = [[t, 0.4, 0.5, 0.8] for t in (6, 6.05, 6.1, 7.4, 7.45, 7.5)]
    d["events"] = [[t, 1] for t in (4.25, 6.1, 7.2, 9.3)]
    sequence._write(d, [s], (0, 1), 20)
    row = d["rallies"][0]
    old = deepcopy(row)
    sequence.frame_replays(d, 20)
    assert row["start"] <= 4 and row["end"] >= 10
    assert row["estimate"] == old["estimate"]
    assert row["hits"] == old["hits"] == 2
    assert row["estimate"]["play"] == [6, 7.5]


def test_replay_context_does_not_overlap_or_extend_past_video():
    d, _ = doubles()
    services = [service(0.4), service(4), service(7.25)]
    for s in services:
        s.play_end = s.end - 0.25
    d["shuttle"] = []
    sequence._write(d, services, (0, 1), 10)
    windows = [(r["start"], r["end"]) for r in d["rallies"]]
    sequence.frame_replays(d, 10)
    first, second, third = d["rallies"]
    assert first["start"] == 0 and third["end"] == 10
    assert first["end"] < second["start"] and second["end"] < third["start"]
    for p, r, (a, b) in zip(d["serviceSequence"]["points"], d["rallies"], windows, strict=True):
        assert p["start"] == r["start"] <= a < b <= r["end"] == p["end"]
        assert p["window"] == [a, b]


@pytest.mark.parametrize("reason", ["manual", "review", "stale", "missing"])
def test_padding_does_not_change_manual_or_legacy_replays(reason):
    d, obs = doubles()
    assert sequence.refine(d, obs, 36)
    if reason == "manual":
        d["edited"] = True
    elif reason == "review":
        d["rallies"][0]["review"] = {"team": True}
    elif reason == "stale":
        d["rallies"][-1]["end"] += 0.1
    else:
        d.pop("serviceSequence")
    before = deepcopy(d)
    sequence.frame_replays(d, 36)
    assert d == before


def test_replay_context_keeps_a_handback_out_of_responsibility(monkeypatch):
    from server import attribution

    d, obs = doubles()
    assert sequence.refine(d, obs, 36)
    old = deepcopy(d["rallies"][0])
    d["projections"] = [[0]]
    sequence.frame_replays(d, 36)
    assert old["end"] < d["rallies"][0]["end"]
    d["shuttle"].append([(old["end"] + d["rallies"][0]["end"]) / 2, 0.4, 0.6, 0.85])
    d["shuttle"].sort()
    paths = []
    monkeypatch.setattr(attribution, "_end", lambda path, _: paths.append(path))
    scoring.apply_estimates(d)
    assert paths and paths[0]
    assert all(p[0] <= old["end"] for p in paths[0])


@pytest.mark.parametrize(
    "scene", ["rally", "rally_in_motion", "handback", "movement_only", "after_cut", "quiet"]
)
def test_score_card_cannot_end_an_active_rally(monkeypatch, scene):
    # The board alone appears to have turned. The estimated end could
    # precede an actual stroke if the shuttle disappeared and came back.
    report, obs = doubles()
    m = measure(report, np.array(obs.samples))
    m.play[:] = m.raised[:] = m.speed[:] = 0.0
    m.energy[:] = -0.5
    current = service(4)
    start = current.end + (3 if scene == "after_cut" else 0.5)
    tail = slice(round(start * HZ), round((start + 3) * HZ))
    if scene != "quiet":
        m.energy[tail] = 0.3
        if scene != "movement_only":
            m.play[tail] = 1.0
        if scene == "rally_in_motion":
            m.speed[tail, 1] = 2.5
        elif scene != "handback":
            m.raised[tail, 0] = 0.9
    monkeypatch.setattr(sequence, "point_end", lambda *args: None)
    monkeypatch.setattr(obs.cards, "read", lambda game: (None, True))
    duration = start - 0.25 if scene == "after_cut" else 20
    sequence._decide(report, m, [current], duration, obs.cards)
    if scene in {"rally", "rally_in_motion"}:
        assert current.win is None and current.source is None
    else:
        assert current.win is True and current.source == "board"


def test_late_board_rejects_card_tilt_when_the_average_digit_does_not_change():
    from server.score_cards import _late_change, _View

    fields = np.eye(4, dtype=np.float32)
    center = (fields[0] + fields[3]) / np.sqrt(2)
    tilt = (fields[0] - fields[3]) / np.sqrt(2)
    original = np.stack((center, fields[1]))
    before = _View(original, 0.96, 10)

    # Tilt either way alters a field in isolation. The two orientations
    # scatter around the original digit, even with one more frequent.
    def tilted(direction):
        x = 0.93
        glyph = x * center + direction * np.sqrt(1 - x**2) * tilt
        return np.stack((glyph, fields[1]))

    a, b = tilted(-1), tilted(1)
    assert _late_change(before, np.stack([a] * 6)) is False
    assert _late_change(before, np.stack([a] * 4 + [b] * 2)) is None
    less_stable = _View(original, 0.94, 10)
    slight = np.stack((0.945 * center + np.sqrt(1 - 0.945**2) * tilt, fields[1]))
    assert _late_change(less_stable, np.stack([slight] * 6)) is None


@pytest.mark.parametrize("win", [True, False])
def test_conflicting_board_and_landing_cannot_be_overridden_by_a_second_look(monkeypatch, win):
    report, obs = doubles()
    monkeypatch.setattr(sequence, "point_end", lambda *args: win)
    monkeypatch.setattr(obs.cards, "read", lambda game: (None, not win))
    monkeypatch.setattr(sequence, "confirm_last", lambda *a, **k: pytest.fail("conflicting board"))
    assert sequence.refine(report, obs, 36)
    assert [r["win"] for r in report["rallies"]] == [True, False, None]


@pytest.mark.parametrize("near", [True, False])
def test_a_second_setup_in_the_same_box_without_play_has_only_one_replay(near):
    d, m = prepared_scene(near)
    m.raised[:] = 0
    s, nxt = (service(t, near=near, actor=0) for t in (2, 8))
    s.repeated = True
    assert sequence._waiting(s, nxt, m, d)

    for name, value in (("actor", 1), ("box", False), ("game", 2), ("near", not near), ("home", False)):
        later = deepcopy(nxt)
        setattr(later, name, value)
        assert not sequence._waiting(s, later, m, d)
    for name, value in (
        ("actor", None),
        ("box", None),
        ("win", False),
        ("repeated", False),
        ("from_wrist", True),
    ):
        previous = deepcopy(s)
        setattr(previous, name, value)
        assert not sequence._waiting(previous, nxt, m, d)


@pytest.mark.parametrize(
    "evidence", ["events", "shuttle", "flight", "play", "speed", "mask", "raised", "missing_end"]
)
def test_a_possible_let_never_disappears_even_without_a_point(evidence):
    d, m = prepared_scene()
    m.raised[:] = 0
    s, nxt = (service(t, actor=0) for t in (2, 8))
    s.repeated = True
    assert sequence._waiting(s, nxt, m, d)
    if evidence in {"events", "shuttle", "flight"}:
        d[evidence] = [[3, 0, 0, 0.8]]
    elif evidence == "missing_end":
        m.mask = m.mask[: 3 * HZ]
    elif evidence == "mask":
        m.mask[3 * HZ, 0] = False
    elif evidence == "play":
        m.play[3 * HZ] = 1
    else:
        getattr(m, evidence)[3 * HZ, 2] = 1
    assert not sequence._waiting(s, nxt, m, d)


@pytest.mark.parametrize("reason", ["gap", "server"])
def test_service_uncertainty_survives_a_player_change(reason):
    report, _ = doubles()
    turns = [service(4), service(11), service(18)]
    turns[0].withheld = reason
    turns[1].disputed = reason == "server"
    turns[1].play_end = turns[1].end - 0.25
    turns[1].win, turns[1].source = True, "service"
    sequence._write(report, turns, (0, 1), 21)
    for team in [(0, 1), (2, 3)]:
        scoring.select_player(report, *team)
        first, second, _ = [r["estimate"] for r in report["rallies"]]
        assert first["withheld"] == reason
        assert first["win"] is first["source"] is None
        assert second["win"] is (team[0] == 0) and "play" in second
        if reason == "server":
            assert second["serve"] is None


def test_a_hard_cut_between_doubles_serves_blocks_only_that_service_link():
    data, obs = doubles()
    data["sceneCuts"] = [11.5]
    assert sequence.refine(data, obs, 36)
    assert [row["win"] for row in data["rallies"]] == [None, False, None]
    assert data["rallies"][0]["estimate"]["withheld"] == "gap"
    scoring.select_player(data, 2, 3)
    assert [row["win"] for row in data["rallies"]] == [None, True, None]
    assert data["rallies"][0]["estimate"]["withheld"] == "gap"
