"""Known cuts, camera movement, flashes and next-serve scoring."""

from copy import deepcopy

import cv2
import numpy as np
import pytest

from server import scoring
from server.scene_changes import SceneChanges, across_cut, registered_spans


def angles():
    floor = np.full((240, 400, 3), (60, 180, 50), np.uint8)
    floor[:95] = (28, 12, 72)
    cv2.line(floor, (60, 180), (340, 180), (255,) * 3, 5)
    close = np.full_like(floor, (215, 164, 232))
    close[80:] = (60, 29, 12)
    return floor, close


def probe(frames):
    detector = SceneChanges()
    for i, frame in enumerate(frames):
        detector.add(i * 0.125, frame)
    return detector


@pytest.mark.parametrize("turn", [cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE])
@pytest.mark.parametrize("horizontal", [True, False])
def test_quarter_turn_inside_black_bars_preserves_the_rally(turn, horizontal):
    view, other = angles()
    # The phone first shows a portrait image between black bars. The
    # encoded stream then rotates the image and removes the bars.
    if not horizontal:
        view, other = [cv2.rotate(im, turn) for im in (view, other)]
    h, w = view.shape[:2]
    frame = cv2.rotate(view, turn)
    ratio = min(w / frame.shape[1], h / frame.shape[0])
    frame = cv2.resize(frame, None, fx=ratio, fy=ratio)
    padded = np.zeros_like(view)
    x, y = (w - frame.shape[1]) // 2, (h - frame.shape[0]) // 2
    padded[y : y + frame.shape[0], x : x + frame.shape[1]] = frame
    stamps = [[0.0], [0.375], [1.625], [2.0]]
    assert probe([padded] * 4 + [view] * 9 + [padded] * 4).confirmed(stamps) == []
    # A border change alone doesn't excuse a real cut to a different shot.
    assert probe([padded] * 4 + [other] * 9 + [padded] * 4).confirmed(stamps) == [0.5, 1.625]


def test_cut_also_requires_lost_registration():
    floor, close = angles()
    detector = probe([floor] * 4 + [close] * 9 + [floor] * 4)
    assert detector.confirmed([[0.0], [0.375], [1.625], [2.0]]) == [0.5, 1.625]
    assert detector.confirmed([[i * 0.125] for i in range(17)]) == []
    assert detector.confirmed([]) == []
    assert detector.confirmed([[1.7], [1.9]]) == []
    report = {"sceneCuts": [0.5, 1.625]}
    assert across_cut(report, 0.2, 0.5)
    assert across_cut(report, 1.5, 2)
    assert not across_cut(report, 0.5, 1.5)
    assert not across_cut({}, 0, 2)


@pytest.mark.parametrize("event", ["pan", "flash", "fade", "player", "move", "rotation", "exposure"])
def test_occlusion_and_camera_movement_are_not_edits(event):
    a, b = angles()
    frames = [a] * 3
    for i in range(12):
        if event == "pan":
            frame = np.roll(a, i * 12, axis=0)
        elif event == "player":
            frame = a.copy()
            frame[22:201, 80:135] = 240
        elif event == "flash":
            frame = b if i == 4 else a
        elif event == "move":
            frame = np.roll(a, i * 20, axis=1)
        elif event == "exposure":
            frame = cv2.convertScaleAbs(a, alpha=0.72, beta=70)
        elif event == "rotation":
            affine = cv2.getRotationMatrix2D((200, 120), i * 7.5, 1)
            frame = cv2.warpAffine(a, affine, (400, 240))
        else:
            frame = cv2.addWeighted(a, 1 - i / 11, b, i / 11, 0)
        frames.append(frame)
    assert probe(frames + [frames[-1]] * 3).confirmed([[0.0], [2.25]]) == []


def test_singles_across_an_edit_keeps_a_real_landing_and_manual_choice(monkeypatch):
    people = [[i / 10, j, 0.48, y, 0.48, y, 0.9] for i in range(240) for j, y in enumerate((0.75, 0.25))]
    rallies = [
        {"start": t, "end": t + 3, "game": 1, "win": None, "serve": None, "mine": None} for t in (1, 9, 17)
    ]
    game = {"players": people, "rallies": rallies, "me": 0, "sceneCuts": [7.5]}
    monkeypatch.setattr(scoring, "_serve", lambda *a: (False, 1, True))
    monkeypatch.setattr(scoring, "_court_at_start", lambda *a: None)
    scoring.apply_estimates(game)
    assert [r["win"] for r in rallies] == [None, False, None]
    assert rallies[0]["estimate"]["withheld"] == "gap"
    game["shuttle"] = [[3.8, 0.4, 0.7, 0.8]]
    monkeypatch.setattr(scoring, "_landing", lambda *a, **kwargs: True)
    scoring.apply_estimates(game)
    assert rallies[0]["win"] is True
    assert rallies[0]["estimate"]["source"] == "landing"
    game["edited"] = True
    rallies[0]["win"] = False
    saved = deepcopy(game)
    scoring.apply_estimates(game)
    assert game == saved


def main_view(*ranges):
    frames = [[t / 10] for a, b in ranges for t in range(a * 10, b * 10)]
    people = [[t, 0, 0.4, 0.33, 0.5, 0.3, 0.9] for (t,) in frames]
    return frames, people


def test_cutaways_do_not_count_as_extra_rallies():
    spans = [(0.0, 2.0), (5.0, 12.0), (13.0, 15.0), (17.0, 25.0), (30.0, 36.0)]
    frames, people = main_view((6, 12), (17, 24), (30, 36))
    cuts = [12.4, 16.0, 24.0, 30.0]
    # Only one boundary is recorded for the short intro. Keep it.
    assert registered_spans(spans, cuts, frames, people, [6.0, *cuts]) == spans
    cuts = [6.0, *cuts]
    kept = registered_spans(spans, cuts, frames, people, [6.0, *cuts[1:]])
    assert kept == [(0.0, 2.0), (5.88, 12.0), (17.0, 23.96), (30.0, 36.0)]
    assert registered_spans(spans, cuts, frames, people, [2.4, *cuts]) == kept[1:]
    # A registered player in a different angle is counter-evidence.
    people.append([14.0, 1, 0.6, 0.75, 0.4, 0.7, 0.8])
    assert (13.0, 15.0) in registered_spans(spans, cuts, frames, people)


def test_reframing_and_gaps_are_not_replays_by_default():
    spans = [(0.0, 8.0), (9.0, 13.0), (16.0, 22.0), (24.0, 32.0)]
    frames, people = main_view((1, 8), (16, 21), (24, 32))
    assert registered_spans(spans, [1.0, 21.0], frames, people) == spans
    assert registered_spans(spans, [1.0, 12.0, 16.0, 21.0], [], people) == spans
    assert registered_spans(spans, [1.0, 12.0, 16.0, 21.0], frames, []) == spans
    # A whole exchange at a second untracked angle can be genuine play.
    long_spans = [(0.0, 8.0), (8.0, 16.0), *spans[2:]]
    assert (8.0, 16.0) in registered_spans(long_spans, [1.0, 12.0, 16.0, 21.0], frames, people)
    # Both sides of a single cut have positions, so no trimming is safe.
    assert (24.0, 32.0) in registered_spans(spans, [1.0, 12.0, 16.0, 21.0, 27.0], frames, people)
