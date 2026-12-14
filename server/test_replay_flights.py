"""Short, generated tracks for the optional replay pass. No model or recording."""

from copy import deepcopy
from itertools import pairwise

import numpy as np
import pytest

from server import replay_flights as replay
from server import rescan


def example():
    return {
        "rallies": [{"start": 1.0, "end": 4.0, "win": True, "estimate": {"source": "service", "win": True}}],
        "players": [
            [t / 10, i, x, 0.55, x, 0.25, 0.9] for t in range(60) for i, x in enumerate((0.47, 0.54))
        ],
        "projections": [[t / 10, 0.4, 0.0, 0.3, 0.0, 0.6, 0.18, 0.0, 0.0] for t in range(60)],
        "serviceSequence": {"team": [0, 1]},
        "events": [[1.9, 1]],
        "shuttle": [[2.0, 0.48, 0.3, 0.95]],
    }


def samples(t=2.0, x=0.48, v=0.012, q=0.8):
    return [[t + k / 30, x, 0.3 + k * v, q] for k in range(9)]


def test_replay_never_changes_a_score_or_inserts_a_handback(monkeypatch):
    report = example()
    old = deepcopy(report)
    arc = samples()

    def observe(path, windows, frames, detail, progress, *, view):
        assert len(windows) == 1
        assert windows[0][0] < 1 and 4 < windows[0][1] <= 6
        assert view is replay._view and not detail
        return [*samples(0.2), *arc, *samples(2.6, 0.94), *samples(4.05)]

    monkeypatch.setattr(replay, "observe", observe)
    replay.recover(report, "video", 6.0, 16 / 9, None)
    assert report.pop("flight") == arc[1:]
    assert report == old


@pytest.mark.parametrize(
    "reason", ["weak", "still", "outside", "distant", "short", "sideline", "occluded", "disconnected"]
)
def test_secondary_view_rejects_spurious_paths(reason):
    report = example()
    leg = samples()
    if reason == "weak":
        leg = samples(q=0.45)
    elif reason == "still":
        leg = samples(v=0.0001)
    elif reason == "outside":
        leg = samples(x=0.94)
    elif reason == "distant":
        leg = samples(x=0.71)
    elif reason == "short":
        leg = leg[:4]
    elif reason == "sideline":
        leg = samples(x=0.18)
        leg[-1][1] = 0.42
    elif reason == "occluded":
        report["players"] = []
    elif reason == "disconnected":
        leg = leg[:3] + samples(3.0)[:4]
    assert not list(replay._additions(report, leg, 16 / 9))


@pytest.mark.parametrize(
    "reason", ["edited", "old", "no_pose", "portrait_turn", "unregistered", "side", "manual"]
)
def test_no_extra_inference_on_unsupported_report(monkeypatch, reason):
    report = example()
    if reason == "edited":
        report["edited"] = True
    if reason == "old":
        report.pop("serviceSequence")
    if reason == "no_pose":
        report["players"] = []
    if reason == "portrait_turn":
        report["viewports"] = [[0.0, 5.0, 0.35]]
    if reason == "unregistered":
        report["projections"] = []
    if reason == "side":
        for frame in report["projections"]:
            frame[2] = 0.48
            frame[5] = 0.08
    if reason == "manual":
        report["rallies"][0]["review"] = {"player": 1}
    monkeypatch.setattr(replay, "observe", lambda *a, **kw: pytest.fail("Unexpected pass"))
    replay.recover(report, "video", 6.0, 16 / 9, None)
    assert "flight" not in report


def test_only_gaps_within_play_are_scanned_and_work_is_bounded():
    report = example()
    # Ignore the long trailing pause if play is already well observed.
    assert not replay._windows(report, samples(1.7), 6.0)
    windows = replay._windows(report, samples(1.6) + samples(3.2), 6.0)
    assert len(windows) == 1 and windows[0][0] <= 1.9 and 3.2 <= windows[0][1] < 4.0
    for name in ("projections", "players"):
        report[name] = [[t + 6 * i, *p] for i in range(20) for t, *p in report[name]]
    report["rallies"] = [{"start": 1.0 + 6 * i, "end": 4.0 + 6 * i} for i in range(20)]
    windows = replay._windows(report, [], 120.0)
    assert all(0 <= a < b <= 120.0 for a, b in windows)
    assert all(prev[1] < nxt[0] for prev, nxt in pairwise(windows))
    assert 0 < sum(b - a for a, b in windows) <= 0.12 * 120.0


def test_reveal_both_shuttle_polarities_and_keep_the_same_crop():
    frame = example()["projections"][0]
    region = rescan._region(frame)
    green = np.full((120, 190, 3), [74, 222, 72], dtype=np.uint8)
    bright = np.full_like(green, 215)
    assert replay._view(frame, region, green)[1] is None
    crop, adjust = replay._view(frame, region, bright)
    assert 0 <= crop[0] < crop[0] + crop[1] <= 1 and 0 < crop[2] <= 1
    assert adjust is not None
    for background, spot in [(20, 180), (225, 70)]:
        image = np.full_like(bright, background)
        image[50:54, 90:94] = spot
        out = adjust(image)
        assert out.shape == image.shape and np.all(out[51, 91] > out[35, 58])

    class Reader:
        def set(self, prop, index):
            self.i = index
            return True

        def read(self):
            self.i += 1
            return True, bright if self.i == 1 else green

    sequence = list(rescan._images(Reader(), 30.0, 0.0, 0.12, region, False, frame=frame, view=replay._view))
    assert len(sequence) == 4
    assert all(spec == crop for *_, spec in sequence)
    assert all((img[:, :, 0] == img[:, :, 1]).all() for _, _, _, img, _ in sequence)


def test_absent_short_line_skips_clip():
    frame = [0.0, 0.06, 0.0, 0.3, 0.0, 0.6, 0.18, 0.0, 0.0]
    assert replay._view(frame, rescan._region(frame), np.zeros((20, 30, 3), np.uint8)) is None


def test_hand_and_racket_are_not_flights(monkeypatch):
    report = example()
    arc = samples()
    # The candidate is moving quickly but never detaches from the racket.
    wrists = [[t, 0, x - 0.03, y] for t, x, y, _ in arc[::3]]
    monkeypatch.setattr(replay, "observe", lambda *args, **kwargs: arc)
    replay.recover(report, "video", 6.0, 16 / 9, None, wrists=wrists)
    assert "flight" not in report
    # Close at contact, then flies clear.
    for p in wrists:
        p[2], p[3] = 0.48, 0.3
    replay.recover(report, "video", 6.0, 16 / 9, None, wrists=wrists)
    assert report["flight"] == arc[1:]


@pytest.mark.parametrize("reason", ["two_frames", "different_players", "early_only", "beyond_reach"])
def test_wrist_evidence_must_persist_by_player(reason):
    report = example()
    leg = samples()
    wrists = [[t, 0, x, y] for t, x, y, _ in leg[::3]]
    if reason == "two_frames":
        wrists = wrists[:2]
    elif reason == "different_players":
        wrists[1][1] = 1
    elif reason == "early_only":
        leg.extend(samples(2.3))
    elif reason == "beyond_reach":
        for wrist in wrists:
            wrist[2] += 0.1
    assert replay._supported(report, leg, 16 / 9, wrists)


def test_lingering_near_a_moving_hand_across_both_wrists():
    report = example()
    arc = samples(v=0.005) + samples(2.3, v=0.005)
    wrists = []
    for k, (t, x, y, _) in enumerate(arc[::3]):
        wrists.extend([[t, 0, x - (0.008 + k * 0.004), y], [t, 0, x + 0.09, y]])
    assert replay._supported(report, arc, 16 / 9)
    assert not replay._supported(report, arc, 16 / 9, wrists)
