import sys
from copy import deepcopy
from types import SimpleNamespace

from server import analysis, shuttle


def flight():
    # The final two weak points continue the approach as the shuttle returns.
    xs = [0.41, 0.42, 0.43, 0.30, 0.28, 0.26]
    scores = [0.8, 0.4, 0.3, 0.65, 0.7, 0.75]
    return [[i / 30, x, 0.45, q] for i, (x, q) in enumerate(zip(xs, scores))]


def test_two_weak_points_are_hidden_without_inventing_a_position():
    points = flight()
    original = deepcopy(points)
    visible = analysis._display_shuttle(points)
    assert visible == [points[0], *points[3:]]
    assert original == points
    assert all(any(p is raw for raw in points) for p in visible)


def test_return_keeps_strong_points_and_an_ordinary_fast_turn():
    points = flight()
    points[1][3] = 0.8
    assert analysis._display_shuttle(points) == points[:2] + points[3:]
    points[2][3] = 0.75
    assert analysis._display_shuttle(points) == points
    points = flight()
    for p, x in zip(points[3:], [0.35, 0.28, 0.21]):
        p[1] = x
    assert analysis._display_shuttle(points) == points


def test_no_trimming_across_gaps_or_without_a_return():
    points = flight()
    for p in points[3:]:
        p[0] += 0.3
    assert analysis._display_shuttle(points) == points
    points = flight()
    for p in points[3:]:
        p[1] = 1 - p[1]
    assert analysis._display_shuttle(points) == points
    assert analysis._display_shuttle([]) == []
    partial = [p[:3] for p in flight()]
    assert analysis._display_shuttle(partial) == partial


def test_trimming_only_affects_display_after_rallies_and_contacts(monkeypatch):
    points = flight()
    original = deepcopy(points)
    monkeypatch.setitem(sys.modules, "server.players", SimpleNamespace(track=None))

    def track(*args, **kwargs):
        assert kwargs["replay"] is None
        return points

    monkeypatch.setattr(shuttle, "track", track)
    video = SimpleNamespace(get=lambda prop: 30, release=lambda: None)
    monkeypatch.setattr(analysis.cv2, "VideoCapture", lambda _: video)
    monkeypatch.setattr(analysis, "peaks", lambda _: [])
    seen = []

    def step(result):
        def run(path, *args):
            seen.append(deepcopy(path))
            return result

        return run

    hits = [[0.067, None]]
    monkeypatch.setattr(analysis, "impact_events", step(hits))
    monkeypatch.setattr(analysis, "split_play", step([(0.0, 0.2)]))
    monkeypatch.setattr(analysis, "refine_contacts", step(hits))
    monkeypatch.setattr(analysis, "confirm_returns", step(hits))
    report = analysis.analyze("", {"players": [], "corners": [], "me": 0}, lambda *a: None)
    assert seen == [original] * 4
    assert report["shuttle"] == [original[0], *original[3:]]
    assert report["events"] == hits
    assert report["rallies"][0]["hits"] == 1
