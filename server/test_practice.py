"""Close-up practice detection must not assign court statistics to a solo clip."""

import numpy as np
import pytest

from server.analysis import summarize
from server.player_model import practice


def swings(hand="r", free=True):
    rows = []
    for i in range(120):
        # Peak at frame 15, rapid downward swing, then a short recovery.
        j = i % 60
        y = (
            0.32
            if j < 10
            else (
                0.32 - (j - 10) * 0.042
                if j <= 15
                else (min(0.75, 0.11 + 0.105 * (j - 15)) if j < 28 else 0.44)
            )
        )
        marks = {
            "ls": [0.45, 0.38],
            "rs": [0.55, 0.38],
            "lh": [0.45, 0.66],
            "rh": [0.55, 0.66],
            hand + "w": [0.63, y],
            hand + "e": [0.61, 0.3 if j < 18 else 0.54],
        }
        if free:
            marks[("l" if hand == "r" else "r") + "w"] = [0.38, 0.22]
        rows.append([round(i / 30, 5), marks])
    return rows


@pytest.mark.parametrize("hand", ["l", "r"])
def test_wrist_peaks_and_return_to_chest_are_measured_separately(hand):
    result = practice.segment(swings(hand), 4.0)
    assert result["arm"] == hand and len(result["frames"]) == 120
    first, last = result["repeats"]
    assert last["peak"] == 2.5 and first["peak"] == 0.5
    assert first["freeHigh"] and first["prep"] < 0.5 < first["bottom"] < first["reset"]
    assert first["reset"] == pytest.approx(28 / 30, abs=1e-5)
    assert first["start"] == 0 and first["end"] == last["start"] and last["end"] == 4
    stats = summarize({"practice": result, "players": [], "rallies": [], "me": None, "mate": None})
    assert stats["repetitions"] == 2 and not stats["labelled"] and "result" not in stats


def test_missing_free_wrist_and_a_cut_are_not_faults():
    rows = swings(free=False)[:88]
    result = practice.segment(rows, len(rows) / 30)
    assert not any(row["freeHigh"] for row in result["repeats"])
    assert result["repeats"][-1]["reset"] is None
    gap = swings()
    gap[23][1].pop("rw")
    assert practice.segment(gap, 4)["repeats"][0]["reset"] is None


def test_mixed_subjects_and_unreliable_swings_are_ignored():
    assert practice.segment([], 0) is None
    assert practice.segment(swings()[:65], 2.2) is None
    assert practice.segment(swings()[:14] + swings()[19:], 4) is None
    for test in ("both", "elbow", "jump", "size"):
        rows = swings()
        for i, (_, m) in enumerate(rows):
            if test == "both":
                m.update(lw=m["rw"], le=m["re"])
            elif test == "elbow":
                m.pop("re")
            elif test == "size":
                m["ls"][1] = m["rs"][1] = 0.63
            elif test == "jump" and i == 15:
                m["ls"][0] = m["rs"][0] = 0.76
        assert practice.segment(rows, 4) is None


def test_another_nearby_player_disables_solo_mode(monkeypatch):
    boxes = np.array([[[0, 0, 45, 87, 0.96], [52, 5, 85, 87, 0.92]]])
    poses = np.full((1, 2, 17, 3), 0.95)
    poses[:, :, :, :2] = 45

    def pose(*args):
        return boxes, poses, None, 0, 0, np.array([100, 100])

    monkeypatch.setattr(practice, "infer_pose", pose)
    assert practice.foreground(None, None) is None
    boxes[0, 1, 3] = 41
    assert practice.foreground(None, None)["rw"] == [0.45, 0.45]
    poses[0, 0, 10, 2] = 0.44
    assert "rw" not in practice.foreground(None, None)
    poses[0, 0, 11, 2] = 0.44
    assert practice.foreground(None, None) is None
