"""Cross-check a detected serve against a measured release and a real break."""

from types import SimpleNamespace

import numpy as np
import pytest

from server import serve_detection as detection
from server import service_gaps as gaps
from server import service_sequence as sequence
from server.scoring import select_player
from server.service_motion import HZ, measure
from server.test_service_sequence import doubles, service


def scene():
    report, observations = doubles()
    report["projections"] = [[i / HZ, 0.6, 0, 0.2, 0, 0.68, 0.16, 0, 0] for i in range(36 * HZ)]
    report["shuttle"] = [p for p in report["shuttle"] if not 14 < p[0] < 18]
    report["rallies"].pop(1)
    samples = np.asarray(observations.samples)
    leg = [[16 + i / 30, 0.47 + 0.005 * i, 0.32 + 0.011 * i, 0.84] for i in range(22)]
    motion = measure(report, samples)
    full = detection.detect(motion, report, (0, 1), 36)
    return report, samples, leg, [full[0], full[-1]]


def test_recheck_restores_a_launch_without_inventing_a_winner_or_other_court_flights():
    report, samples, leg, first = scene()
    outside = [[t + 1.25, 0.98, y, q] for t, _, y, q in leg]
    motion, recovered, measured = gaps.recover(report, first, leg + outside, samples, (0, 1), 36, (), 16 / 9)
    assert measured == leg
    assert len(recovered) == 3
    assert abs(recovered[1].t - 16) < 0.5
    assert recovered[1].actor == 0
    assert all(s.win is None for s in recovered)
    assert motion.play[16 * HZ] and len(report["rallies"]) == 2


@pytest.mark.parametrize(
    "reason", ["weak", "overlap", "short", "late", "one", "portrait", "no_projection", "misaligned"]
)
def test_unconfirmed_flight_cannot_add_a_serve(reason):
    report, samples, leg, first = scene()
    if reason == "weak":
        for p in leg:
            p[3] = 0.28
    elif reason == "overlap":
        report["shuttle"] = sorted(report["shuttle"] + [[15.9, 0.55, 0.3, 0.85]])
    elif reason == "short":
        leg = leg[:2]
    elif reason == "late":
        for p in leg:
            p[0] += 2
    elif reason == "one":
        first = first[:1]
    elif reason == "portrait":
        report["viewports"] = [[0, 1, 1]]
    elif reason == "no_projection":
        report.pop("projections")
    elif reason == "misaligned":
        first[0].near = not first[0].near
    assert gaps.recover(report, first, leg, samples, (0, 1), 36, (), 16 / 9) is None


def test_recheck_needs_a_quiet_box_and_a_release_close_to_the_pose():
    s = service(2, actor=0)
    quiet = np.ones(32)
    assert gaps._supported(s, quiet, [2.3])
    assert not gaps._supported(s, quiet, [3.2])
    quiet[s.k] = 0
    assert not gaps._supported(s, quiet, [2.3])
    quiet[s.k] = 1
    s.actor = None
    assert not gaps._supported(s, quiet, [2.3])


def test_partial_opening_needs_a_return_instead_of_one_arc():
    report, obs = doubles()
    motion = measure(report, np.asarray(obs.samples))
    motion.speed[: 3 * HZ] = 2
    motion.energy[: 3 * HZ] = 1
    leg = [[0.2 + i / 30, 0.5, 0.5 - 0.28 * np.sin(np.pi * i / 60), 0.85] for i in range(61)]
    assert not gaps._exchange(report, leg, motion)
    for i, p in enumerate(leg):
        p[2] = 0.44 - 0.22 * abs(np.sin(np.pi * i / 30))
    assert gaps._exchange(report, leg, motion)
    motion.speed[: 3 * HZ] = 0
    assert not gaps._exchange(report, leg, motion)


def test_an_entire_parallel_drill_cannot_be_scored_by_the_flight_fallback():
    report, obs = doubles()
    obs.samples = [
        (j / HZ, sign * 1.41, end * (3.3 + np.sin(j * 0.1) * 0.5), 0.95, 0.75, 0.2, 0.5 + sign * 0.2)
        for j in range(40 * HZ)
        for sign in (-1, 1)
        for end in (-1, 1)
    ]
    report["rallies"][0].update(win=True, estimate={"source": "service", "win": True})
    report["scoreTeam"] = [0, 1]
    assert sequence.refine(report, obs, 40)
    assert report["warmupOnly"] and not report["rallies"]
    assert "scoreTeam" not in report
    select_player(report, 2, 3)
    assert not report["rallies"] and report["shuttle"]


def test_a_serve_or_a_rally_after_the_drill_keeps_the_flight_analysis():
    report, obs = doubles()
    motion = measure(report, np.asarray(obs.samples))
    motion.setup[:] = 0
    assert sequence._practice_only(motion, [], 36, report["rallies"])
    assert not sequence._practice_only(motion, [service(4)], 36, report["rallies"])
    assert not sequence._practice_only(motion, [], 32, [{"end": 35}])
    motion.setup[28 * HZ : 30 * HZ, 0] = 1
    assert not sequence._practice_only(motion, [], 36, report["rallies"])


@pytest.mark.parametrize(
    "reason", ["release", "wrong_player", "arriving", "break", "racket", "run", "unknown_box"]
)
def test_release_requires_a_track_moving_away_from_a_stationary_servers_hand(reason):
    launch = service(4, actor=0)
    pts = [[4 + i / 30, 0.5 - 0.007 * i, 0.25 + 0.005 * i, 0.8] for i in range(14)]
    wrists = [[3.95, 0, 0.49, 0.25]]
    feet = [[3.5 + i / 8, 0, 0.51, 0.37, 0.45, 0.67, 0.85] for i in range(7)]
    if reason == "wrong_player":
        wrists[0][1] = 1
    elif reason == "arriving":
        pts[:0] = [[4 - i / 30, 0.5 + 0.015 * i, 0.25 - 0.005 * i, 0.8] for i in range(10, 0, -1)]
    elif reason == "break":
        del pts[5:8]
    elif reason == "racket":
        for p in pts:
            p[1] = 0.5
    elif reason == "run":
        feet[-1][4] += 0.2
    elif reason == "unknown_box":
        launch.box = None
    assert detection._observed_release(launch, pts, wrists, feet, 16 / 9) is (reason == "release")


@pytest.mark.parametrize("reason", ["exchange", "pause", "lost", "reset", "walk", "one", "no_flight"])
def test_an_apparent_pause_needs_both_pairs_moving_and_more_than_one_return(reason):
    n = 6 * HZ
    m = SimpleNamespace(speed=np.full((n, 4), 2.1), play=np.zeros(n))
    active = np.ones(n)
    reset = np.zeros(n)
    visible = np.full(n, 4)
    returns = np.zeros(n, dtype=bool)
    returns[2 * HZ : 2 * HZ + 2] = returns[4 * HZ : 4 * HZ + 2] = True
    m.play[returns] = 1
    if reason == "lost":
        visible[3 * HZ] = 1
    elif reason == "walk":
        m.speed[:, 2:] = 1.15
    elif reason == "reset":
        reset[3 * HZ] = 0.92
    elif reason == "pause":
        active[3 * HZ] = 0.05
    elif reason == "one":
        returns[: 3 * HZ] = False
    elif reason == "no_flight":
        m.play[: 3 * HZ] = 0
    expected = 4 + 1 / HZ if reason == "exchange" else None
    assert detection._continuation(m, HZ, n, returns, active, reset, visible) == expected


@pytest.mark.parametrize(
    "reason",
    [
        "clear",
        "mirrored",
        "high_lob",
        "spike",
        "gap",
        "handback",
        "visible",
        "one_pair",
        "ends_changed",
        "earlier",
    ],
)
def test_opening_after_camera_setup_requires_an_observed_exchange_and_players(reason):
    report, obs = doubles()
    m = measure(report, np.asarray(obs.samples))
    m.mask[: 3 * HZ] = reason == "visible"
    ss = [service(16, actor=0), service(28, near=False, actor=3)]

    def mark(i):
        x = 0.4 + abs(i - 15) * 0.009
        y = 0.37
        if reason in ("handback", "spike", "high_lob"):
            x = 0.4 + i * 0.003
            y = 0.4 - 0.18 * np.sin(i * np.pi / 30)
        if reason == "spike" and i == 15:
            y = 0.9
        if reason == "mirrored":
            x = 1 - x
        t = 4 + i / 30
        if reason == "gap" and i >= 15:
            t += 0.7
        return [t, x, y, 0.87]

    report["shuttle"] = [mark(i) for i in range(31)] + [[5.9, 0.5, 0.44, 0.8]]
    if reason == "gap":
        report["shuttle"] = report["shuttle"][8:23]
    if reason == "ends_changed":
        ss[0].home = False
    elif reason == "one_pair":
        report["players"] = [p for p in report["players"] if p[1] < 2]
    elif reason == "earlier":
        report["rallies"].insert(1, {"start": 9, "end": 11})
    if reason == "handback":
        for p in report["shuttle"]:
            p[2] = 0.5
    first = gaps.leading_exchange(report, ss, m, (0, 1), 16 / 9)
    if reason in ("clear", "mirrored"):
        assert first.home is True and first.serving is None and first.win is None
        assert first.t == report["rallies"][0]["start"]
    else:
        assert first is None


@pytest.mark.parametrize(
    "reason",
    [
        "recovered",
        "other_side",
        "walk",
        "occluded",
        "arm",
        "same_diagonal",
        "low",
        "explicit",
        "other_box",
        "late",
    ],
)
def test_shift_handback_to_a_measured_launch_only_with_the_same_waiting_server(reason):
    n = 21 * HZ
    m = SimpleNamespace(mask=np.ones((n, 4), dtype=bool), speed=np.zeros((n, 4)), raised=np.zeros((n, 4)))
    poses = SimpleNamespace(diagonal=np.ones(n))
    a = service(5, actor=1)
    b = service(10 if reason != "late" else 19, actor=1)
    b.weight += 1
    poses.diagonal[a.k] = 0
    if reason == "other_side":
        b.near = False
    elif reason == "other_box":
        b.box = False
    elif reason == "walk":
        m.speed[a.k, 3] = 2
    elif reason == "occluded":
        m.mask[a.k, 1] = False
    elif reason == "arm":
        m.raised[a.k, 2] = 0.65
    elif reason == "same_diagonal":
        poses.diagonal[a.k] = 1
    elif reason == "low":
        b.weight = 0.2
    elif reason == "explicit":
        a.from_wrist = True
    assert bool(gaps._later_release(a, b, m, poses)) == (reason == "recovered")


def test_new_same_box_repeat_needs_a_release_or_observed_reaction():
    a, b = service(3, actor=0), service(11, actor=0)
    m = SimpleNamespace(mask=np.ones((16 * HZ, 4), dtype=bool), speed=np.zeros((16 * HZ, 4)))
    assert gaps._unsupported_repeat(a, b, m)
    b.from_wrist = True
    assert not gaps._unsupported_repeat(a, b, m)
    b.from_wrist = False
    m.speed[b.k, 1] = 2
    assert not gaps._unsupported_repeat(a, b, m)
    m.mask[b.k :, 1] = False
    assert gaps._unsupported_repeat(a, b, m)
    m.speed[b.k, 2] = 2
    assert not gaps._unsupported_repeat(a, b, m)
    m.speed[b.k, 1:3] = 0
    assert gaps._unsupported_repeat(a, b, m)
    b.actor = 1
    assert not gaps._unsupported_repeat(a, b, m)


def test_pregame_setup_does_not_count_as_missing_players_during_play():
    report, obs = doubles()
    m = measure(report, np.asarray(obs.samples))
    services = [service(16, actor=0), service(28, actor=2, near=False)]
    m.mask[: 15 * HZ] = False
    assert sequence._reliable(m, services, report["rallies"][1:], 36, 0)
    assert not sequence._reliable(m, services, report["rallies"], 36, 0)
    m.mask[18 * HZ : 28 * HZ] = False
    assert not sequence._reliable(m, services, report["rallies"][1:], 36, 0)


@pytest.mark.parametrize(
    "reason",
    [
        "observed",
        "opposite_end",
        "other_server",
        "missing_box",
        "launch_already_seen",
        "two_flights",
        "not_ready",
        "no_reply",
        "unseen",
        "partner",
        "different_diagonal",
        "no_setup",
        "long_pause",
        "one_frame",
    ],
)
def test_moving_a_serve_earlier_needs_same_server_and_diagonal_receiver(reason):
    n = 20 * HZ
    motion = SimpleNamespace(
        mask=np.ones((n, 4), dtype=bool), raised=np.zeros((n, 4)), speed=np.zeros((n, 4)), play=np.zeros(n)
    )
    poses = SimpleNamespace(diagonal=np.ones(n), shape=np.ones(n), support=np.ones(n))
    server = service(3, actor=2)
    later = service(7 if reason != "long_pause" else 15, actor=2)
    receiver = 1 if reason == "partner" else 0
    motion.raised[server.k - 1 : server.k + 2, receiver] = 0.7
    motion.speed[server.k + 4 : server.k + 8, receiver] = 1.7
    if reason == "opposite_end":
        later.near = False
    elif reason == "other_server":
        later.actor = 3
    elif reason == "missing_box":
        server.box = None
    elif reason == "launch_already_seen":
        later.from_wrist = True
    elif reason == "two_flights":
        motion.play[later.k] = 1
    elif reason == "not_ready":
        motion.raised[:] = 0
    elif reason == "no_reply":
        motion.speed[:] = 0
    elif reason == "one_frame":
        motion.speed[server.k + 5 :] = 0
    elif reason == "unseen":
        motion.mask[:, receiver] = False
    elif reason == "different_diagonal":
        poses.diagonal[server.k] = 0
    elif reason == "no_setup":
        poses.shape[server.k] = 0
    assert bool(gaps._earlier_release(later, server, motion, poses)) == (reason == "observed")


@pytest.mark.parametrize("reason", ["earlier", "actual_serve", "other_player", "other_box", "too_close"])
def test_short_gap_replaces_a_handback_but_never_adds_a_point(reason):
    report, samples, leg, pair = scene()
    # The diagonally opposite receiver is waiting with the racket raised.
    ready = (samples[:, 0] > 15) & (samples[:, 0] < 16) & (samples[:, 2] < 0) & (samples[:, 2] > -4)
    samples[ready, 4] = 0.95
    original = service(18 if reason == "too_close" else 20, box=False, actor=0)
    if reason == "actual_serve":
        original.from_wrist = True
    if reason == "other_player":
        original.actor = 1
    if reason == "other_box":
        original.box = True
    before = [pair[0], original, pair[1]]
    res = gaps.recover(report, before, leg, samples, (0, 1), 36, (), 16 / 9)
    if reason != "earlier":
        assert res is None
        return
    assert res is not None
    motion, after, added = res
    assert motion.play[16 * HZ] and not motion.play[20 * HZ]
    assert len(after) == len(before)
    assert abs(after[1].t - 16) < 0.6
    assert all(s.win is None for s in after)
    assert before[1].t == 20 and added == leg


@pytest.mark.parametrize("near", [True, False])
@pytest.mark.parametrize("left", [True, False])
@pytest.mark.parametrize(
    "change",
    [
        "unrelated",
        "wrist",
        "receiver_moved",
        "receiver_raised",
        "missing_player",
        "no_later_response",
        "no_new_serve",
        "server_moved",
        "new_server",
        "other_box",
        "unknown_end",
        "close_flight",
        "only_a_glimpse",
        "gap_in_track",
        "unrelated_later",
        "another_serve",
    ],
)
def test_foreign_flight_during_service_setup_requires_two_waiting_receivers(near, left, change):
    # The server is still preparing to deliver. A shuttle moves across the
    # other side of the image. Only the next launch moves both receivers.
    size = 14 * HZ
    motion = SimpleNamespace(
        mask=np.ones((size, 4), dtype=bool),
        raised=np.zeros((size, 4)),
        speed=np.zeros((size, 4)),
        front=np.ones((size, 4)),
    )
    slot = 2 * int(near)
    opposite = slot ^ 2
    server = service(3, near=near, actor=slot)
    later = service(8, near=near, actor=slot)
    motion.speed[later.k : later.k + 5, opposite : opposite + 2] = 2
    x = 0.26 if left else 0.74
    report = {
        "players": [[i / HZ, slot, x, 0.65, 0.44, 0.7 if near else 0.3, 0.85] for i in range(size)],
        "flight": [[3.3 + i / 30, 1 - x + 0.002 * i, 0.41, 0.9] for i in range(28)],
    }
    options = [server, later]
    if change == "wrist":
        server.from_wrist = True
    elif change == "receiver_moved":
        motion.speed[4 * HZ, opposite] = 1.8
    elif change == "receiver_raised":
        motion.raised[4 * HZ, opposite + 1] = 0.95
    elif change == "missing_player":
        motion.mask[5 * HZ, opposite + 1] = False
    elif change == "no_later_response":
        motion.speed[:, opposite] = 0
    elif change == "no_new_serve":
        options.pop()
    elif change == "server_moved":
        motion.front[4 * HZ, slot] = 0.1
    elif change == "new_server":
        later.actor = slot + 1
    elif change == "other_box":
        later.box = not server.box
    elif change == "unknown_end":
        later.home = server.home = None
    elif change == "close_flight":
        report["shuttle"] = [[3.1, x, 0.42, 0.9]]
    elif change == "only_a_glimpse":
        report["flight"] = report["flight"][:4]
    elif change == "gap_in_track":
        report["flight"] = []
    elif change == "unrelated_later":
        later.t, later.k = 13, 13 * HZ
    elif change == "another_serve":
        options.insert(1, service(5, near=not near, actor=opposite))
    assert detection._waiting_for_serve(options, 0, report, motion) == (change == "unrelated")
