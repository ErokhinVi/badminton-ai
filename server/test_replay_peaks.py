"""A replay may show extra observations without creating a hit or an award."""

from copy import deepcopy
from threading import Event

import numpy as np
import pytest

from server import shuttle
from server.flight import Arc
from server.replay_flights import supplement


@pytest.mark.parametrize("cause", ["light", "still", "shadow", "cut", "before", "after"])
def test_temporal_peak_needs_two_quiet_neighbors(cause):
    gray = [np.full((288, 512), 75, dtype=np.uint8) for _ in range(9)]
    gray[4][70, 120] = 109
    if cause == "still":
        for image in gray:
            image[70, 120] = 110
    elif cause == "shadow":
        gray[4][70, 120] = 12
    elif cause == "cut":
        gray[4][:] = 150
    elif cause == "before":
        gray[0][70, 120] = 115
    elif cause == "after":
        gray[8][70, 120] = 115
    peaks = [(0.48, 122, 70), (0.75, 120, 70), (0.9, 300, 110)]
    observed = shuttle._replay_peaks(gray, 4, peaks, [])
    assert observed == ([(120, 70, 0.75, True)] if cause == "light" else [])


def test_second_pass_keeps_primary_results_and_frame_order():
    images = [np.zeros((288, 512, 3), dtype=np.uint8) for _ in range(11)]
    peaks = [[] for _ in images]
    images[5][70:73, 120:123, :] = 108
    peaks[5] = [(0.75, 121, 71)]
    strict = shuttle._visible(images, peaks)
    extra = []
    assert not strict[5]
    assert shuttle._visible(images, peaks, extra) == strict
    assert len(extra) == len(images)
    assert extra[5] == ([(121, 71, 0.75, True)], {}, (121, 71, 0.75, True))


def test_replay_legs_require_motion_and_maintain_source_coordinates():
    frames = [[shuttle.Peak(i, 64 + i * 6, 110, 0.75, True)] for i in range(9)]
    times = [i / 25 for i in range(9)]
    stopped = Event()
    margins = (0.25, 0.1, 0.25, 0.1)
    assert not list(shuttle._replay_legs(frames[:4], times, margins, stopped))
    legs = list(shuttle._replay_legs(frames, times, margins, stopped))
    assert len(legs) == 1
    assert len(legs[0].points) == len(frames)
    for i, (t, x, y, q) in enumerate(legs[0].points):
        assert t == times[i] and q == 0.75
        assert x == pytest.approx(0.25 + 0.5 * (64.5 + i * 6) / 512, abs=1e-6)
        assert y == pytest.approx(0.1 + 0.8 * 110.5 / 288, abs=1e-6)
    stopped.set()
    assert not list(shuttle._replay_legs(frames, times, margins, stopped))


def example():
    markers = [[round(3 + i / 25, 3), 0.4 + i * 0.012, 0.35, 0.76] for i in range(10)]
    court = [[0.1, 0.2], [0.8, 0.2], [0.95, 0.94], [0.03, 0.94]]
    players = [[3, 0, 0.4, 0.7, 0.5, 0.75, 0.9], [3, 1, 0.6, 0.35, 0.5, 0.25, 0.7]]
    report = {
        "players": players,
        "shuttle": [markers[0]],
        "flight": [markers[5]],
        "events": [[3.0, 0]],
        "rallies": [{"start": 2.5, "end": 4.3, "win": None, "estimate": {"play": [3, 3.32]}}],
    }
    return report, court, Arc(18, markers, 10, 6.1)


def test_secondary_measurements_are_separate_and_only_in_play():
    report, court, arc = example()
    original = deepcopy(report)
    hidden = {arc.points[2][0]}
    supplement(report, [arc], court, hidden, 16 / 9)
    extra = report.pop("replayTrack")
    assert extra == [arc.points[i] for i in [1, 3, 4, 6, 7]]
    assert original == report


@pytest.mark.parametrize("problem", ["absent", "far", "paused", "no_court", "empty", "duplicate"])
def test_do_not_extend_an_unrelated_flight(problem):
    report, court, arc = example()
    if problem == "far":
        report["flight"] = []
        report["shuttle"] = [[2.98, 0.96, 0.2, 0.9]]
        report["rallies"][0]["estimate"]["play"][0] = 2.8
    elif problem == "paused":
        report["rallies"][0]["estimate"]["play"] = [3.5, 4.0]
    elif problem == "absent":
        report["shuttle"] = report["flight"] = []
    elif problem == "no_court":
        court = []
    elif problem == "empty":
        report["players"] = []
    else:
        report["shuttle"] = arc.points.copy()
    supplement(report, [arc], court, set(), 16 / 9)
    assert "replayTrack" not in report


@pytest.mark.parametrize("kind", ["horizontal", "vertical", "edge", "tiny", "blob", "several", "large"])
def test_blur_center_requires_a_single_local_streak(kind):
    delta = np.zeros((288, 512), dtype=np.uint8)
    delta[80:82, 100:113] = 45
    if kind == "vertical":
        delta = delta.T.copy()
        assert shuttle._streak(delta, 81, 101) == (80, 106)
    elif kind == "horizontal":
        assert shuttle._streak(delta, 101, 81) == (106, 80)
    elif kind == "edge":
        assert shuttle._streak(delta, 9, 81) is None
    else:
        if kind == "tiny":
            delta[80:82, 103:113] = 0
        if kind == "blob":
            delta[77:85, 100:113] = 45
        if kind == "several":
            delta[83, 101] = 45
        if kind == "large":
            delta[80:82, 80:135] = 45
        assert shuttle._streak(delta, 101, 81) is None


def test_replay_corrections_share_the_active_view_and_leave_trajectory_alone():
    times = [i / 25 for i in range(9)]
    raw = [([(64 + i * 6, 110, 0.75, True)], {(64 + i * 6, 110): (68 + i * 6, 110)}) for i in range(9)]
    raw = [(p, offsets, p[0]) for p, offsets in raw]
    replay = shuttle.Replay()
    replay.collect(raw, times, (0.25, 0.1, 0.25, 0.1), Event(), False)
    assert len(replay.arcs) == 1 and len(replay.centers) == 9
    for i, point in enumerate(replay.arcs[0].points):
        x, y = replay.centers[tuple(point[:3])]
        assert x == pytest.approx(0.25 + 0.5 * (68.5 + i * 6) / 512, abs=1e-6)
        assert y == point[2]
        assert point[1] < x
    cut = shuttle.Replay()
    cut.collect(raw, times, (0, 0, 0, 0), Event(), True)
    assert not cut.arcs and not cut.legs


def test_correction_is_bounded_and_needs_motion_in_the_right_direction():
    from server.replay_flights import _centered

    p = [1, 0.5, 0.5, 0.7]
    adjustments = {tuple(p[:3]): (0.52, 0.5)}
    for t, x, y in [(1.04, 0.5, 0.54), (1.2, 0.6, 0.5), (1.04, 0.5, 0.5)]:
        assert list(_centered([p], [[t, x, y, 0.81]], adjustments)) == [p]
    for distance in (4, 48):
        anchor = [1.04, 0.5 + distance / 512, 0.5, 0.8]
        (new,) = _centered([p], [anchor], adjustments)
        assert new[0] == p[0] and new[2:] == p[2:]
        assert new[1] == pytest.approx(0.5 + min(4, distance / 2) / 512, abs=1e-6)
    assert p == [1, 0.5, 0.5, 0.7]


def test_faint_end_coincident_with_hand_is_omitted():
    report, court, arc = example()
    p = arc.points[1]
    p[3] = 0.4
    supplement(report, [arc], court, set(), 16 / 9, [[p[0], 0, p[1], p[2]]])
    assert p not in report["replayTrack"]
    assert arc.points[2] in report["replayTrack"]


def test_fill_an_anchored_gap_without_creating_evidence_for_coaching():
    data, court, arc = example()
    data["shuttle"] = [arc.points[k] for k in (0, 1, 7)]
    old = deepcopy(data)
    supplement(data, [], court, set(), 16 / 9, legs=[arc.points])
    assert data.pop("replayTrack") == [arc.points[k] for k in (2, 3, 4, 6)]
    assert data == old


@pytest.mark.parametrize("problem", ["conflict", "occluded", "few", "camera", "outside"])
def test_peak_tracks_never_reopen_a_suppressed_or_unrelated_flight(problem):
    data, court, arc = example()
    data["shuttle"] = deepcopy([arc.points[k] for k in (0, 1, 7)])
    blocked = set()
    if problem == "few":
        data["shuttle"] = []
    elif problem == "camera":
        data["sceneCuts"] = [3.15]
    elif problem == "conflict":
        data["shuttle"][1][1] += 0.12
    elif problem == "occluded":
        blocked.add(arc.points[4][0])
    else:
        data["rallies"][0]["estimate"]["play"] = [3.5, 4.0]
    old = deepcopy(data)
    supplement(data, [], court, blocked, 16 / 9, legs=[arc.points])
    assert data == old


@pytest.mark.parametrize("bad", ["sign", "jitter", "few", "tiny", "weak", "gap", "cancel", "clock"])
def test_static_and_incompatible_top_responses_are_not_flights(bad):
    pts = [shuttle.Peak(i, 100 + 6 * i, 110, 0.78, True) for i in range(10)]
    clock = [i / 30 for i in range(10)]
    cancelled = Event()
    assert len(list(shuttle._dominant(pts, clock, cancelled))) == 1
    if bad == "sign":
        pts = [p._replace(moving=False) for p in pts]
    elif bad == "jitter":
        pts = [p._replace(y=p.y + 13 * (i % 2)) for i, p in enumerate(pts)]
    elif bad == "few":
        pts = pts[:5]
    elif bad == "tiny":
        pts = [p._replace(x=101 + i) for i, p in enumerate(pts)]
    elif bad == "weak":
        pts = [p._replace(score=0.41) for p in pts]
    elif bad == "gap":
        pts[4:6] = [None, None]
    elif bad == "clock":
        clock[5] = clock[4]
    else:
        cancelled.set()
    assert not list(shuttle._dominant(pts, clock, cancelled))


def test_a_strong_but_sideways_response_does_not_replace_a_missing_contact():
    report, court, arc = example()
    report["shuttle"] = [arc.points[0], arc.points[1], arc.points[7]]
    leg = deepcopy(arc.points)
    leg[4][2] += 0.088
    supplement(report, [], court, set(), 16 / 9, legs=[leg])
    assert all(p[0] != leg[4][0] for p in report.get("replayTrack", []))
