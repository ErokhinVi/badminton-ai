"""Cross-checks for overlaid scores, independent of file names or sample matches."""

from copy import deepcopy
from itertools import pairwise

import cv2
import numpy as np
import pytest

from server import broadcast, scoring, vision
from server.screen_digits import locations, parse
from server.screen_scores import ScreenScores, _games


def changes(samples):
    return [change for game in _games(samples) for change in game]


def game_scores(count=10):
    return [((i + 1) // 2, i // 2) for i in range(count + 1)]


def plateaus(scores):
    return [(10 * i + j, score) for i, score in enumerate(scores) for j in range(10)]


def score_image(nums, corner, invert):
    shape = (720, 1280, 3)
    img = np.full(shape, 42, np.uint8)
    x = 990 if corner % 2 else 158
    y = 632 if corner > 1 else 46
    paper, ink = (212, 22) if invert else (33, 244)
    img[y : y + 72, x : x + 42] = paper
    for i, number in enumerate(nums):
        glyph = np.zeros((99, 100), np.uint8)
        cv2.putText(glyph, str(number), (7, 75), cv2.FONT_HERSHEY_SIMPLEX, 2.4, 255, 7, cv2.LINE_AA)
        a, b, w, h = cv2.boundingRect(glyph)
        glyph = cv2.resize(glyph[b : b + h, a : a + w], (10, 18), interpolation=cv2.INTER_AREA)
        start = y + 11 + i * 30
        patch = paper + ((ink - paper) * glyph.astype(float) / 255)
        img[start : start + 18, x + 16 : x + 26] = patch[:, :, None]
    return img


@pytest.mark.parametrize("corner,invert", [(0, False), (1, True), (2, True), (3, False)])
def test_locates_the_column_in_either_polarity_and_every_corner(corner, invert):
    panels = ScreenScores()
    scores = game_scores()
    for i, score in enumerate(scores):
        image = score_image(score, corner, invert)
        for j in (0, 0.5, 1.0, 1.5):
            panels.add(i * 2 + j, image)
    found = panels.games()
    assert len(found) == 1
    assert [(a.before.score, a.after.score) for a in found[0]] == list(pairwise(scores))


def test_a_rectangle_a_clock_or_repeated_single_row_is_not_a_match():
    assert not changes(plateaus([(0, i) for i in range(22)]))
    assert not changes(plateaus([(i // 5, i % 5) for i in range(30)]))
    assert not changes(plateaus([(1, 2)] * 10))
    assert not list(locations(np.full((80, 120), 90, np.uint8)))
    assert not parse(np.full((24, 80), 90, np.uint8), 1, 0, 20, False)


def test_overturned_or_multiple_points_and_blank_intervals_break_the_link():
    data = game_scores(20)
    double = data[:6] + data[7:]
    assert not any(c.before.score == data[5] for c in changes(plateaus(double)))
    original = data[7]
    retracted = (original[0] + 1, original[1])
    verified = changes(plateaus(data[:8] + [retracted, original] + data[8:]))
    assert verified
    assert not any(c.after.score == retracted for c in verified)
    assert any(c.after.score == data[8] and c.serving_upper is None for c in verified)
    missing = [(t, q) for t, q in plateaus(data) if not 76 < t < 84]
    assert all(c.after.score != data[8] for c in changes(missing))
    assert not changes([(i, score) for i, score in enumerate(data)])


def test_reset_in_the_same_column_keeps_the_final_point_and_restarts_service():
    first = game_scores(38) + [(20, 19), (21, 19)]
    second = game_scores(10)
    a, b = _games(plateaus(first + second))
    assert a[-1].after.score == (21, 19)
    assert b[0].before.score == (0, 0)
    assert b[0].serving_upper is None
    assert len(a) + len(b) == len(first) + len(second) - 2


def broadcast_match(count=10, upper_near=True):
    scores = game_scores(count)
    report = {
        "me": 0,
        "players": [],
        "rallies": [],
        "shuttle": [],
        "events": [],
        "visionProfile": vision.PROFILE,
    }
    for i in range(count):
        a, b = 10 * i + 2, 10 * i + 7
        serving = (i % 2 == 1) == upper_near
        near, far = (0.54, 0.34) if serving else (0.66, 0.46)
        for j in range(-10, 52):
            t = round(a + j / 10, 3)
            report["players"].extend(
                [[t, 0, 0.54, 0.75, near, 0.79, 0.92], [t, 1, 0.46, 0.39, far, 0.29, 0.85]]
            )
        report["shuttle"].extend([[a + j / 10, 0.33 + j * 0.01, 0.36, 0.91] for j in range(31)])
        report["rallies"].append(
            {"start": a, "end": b, "win": None, "serve": None, "mine": None, "hits": 3, "game": 1}
        )
    scoring.apply_estimates(report)
    return report, [changes(plateaus(scores))]


@pytest.mark.parametrize("upper_near", [True, False])
def test_score_order_is_measured_for_each_game_and_follows_selection(upper_near):
    doc, games = broadcast_match(upper_near=upper_near)
    assert broadcast.attach(doc, games)
    scoring.apply_estimates(doc)
    wins = [r["win"] for r in doc["rallies"]]
    assert wins == [(i % 2 == 0) == upper_near for i in range(10)]
    assert {r["estimate"]["source"] for r in doc["rallies"]} == {"board"}
    scoring.select_player(doc, 1, None)
    assert [r["win"] for r in doc["rallies"]] == [not w for w in wins]
    row = doc["rallies"][2]
    row["win"] = not row["win"]
    doc["edited"] = True
    original = deepcopy(doc)
    assert not broadcast.attach(doc, games)
    scoring.apply_estimates(doc)
    assert original == doc


def test_score_orientation_cannot_come_from_the_target_point_or_one_team():
    votes = [(i, True, bool(i % 2)) for i in range(4)]
    assert broadcast._orientation(votes, 2) is None
    assert broadcast._orientation(votes, 4) is True
    assert broadcast._orientation([(j, True, False) for j in range(20)], 21) is None
    assert broadcast._orientation(votes + [(i, False, True) for i in range(4, 8)], 8) is None


def test_splits_merged_plays_only_when_there_are_two_observed_flights():
    original, games = broadcast_match()
    rows = original["rallies"]
    rows[3]["end"] = rows[4]["end"]
    del rows[4]
    no_shuttle = deepcopy(original)
    no_shuttle["shuttle"] = []
    broadcast.attach(no_shuttle, games)
    assert len(no_shuttle["rallies"]) == 9
    assert broadcast.attach(original, games)
    assert len(original["rallies"]) == 10
    scoring.apply_estimates(original)
    assert original["rallies"][3]["win"] is False
    assert original["rallies"][4]["win"] is True
    assert original["rallies"][3]["end"] < original["rallies"][4]["start"]


def test_no_automatic_point_from_a_handback_during_a_stable_reading():
    doc, _ = broadcast_match()
    doc["displayScores"] = [[2, 7, None, None]]
    e = [{"win": True, "source": "service"} for _ in doc["rallies"]]
    broadcast.apply(doc, e, (0,))
    assert e[0]["win"] is None and e[0]["withheld"] == "gap"
    assert e[1]["win"] is True
    e[0] = {"win": False, "source": "board"}
    broadcast.apply(doc, e, (0,))
    assert e[0]["win"] is False
