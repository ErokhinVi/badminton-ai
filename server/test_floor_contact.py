"""Generated camera projections; no captured positions or match labels."""

import cv2
import numpy as np
import pytest

from server import scoring
from server.floor_contact import contact


def camera():
    def view(x, y, z=0.0):
        depth = 14.0 - (y - 0.5) * 13.4
        height = 5.0 - z
        return (0.5 + (x - 0.5) * 6.1 / depth, 0.5 + (height / depth - 0.3) * 16 / 9)

    unit = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])
    floor = cv2.getPerspectiveTransform(unit, np.float32([view(float(x), float(y)) for x, y in unit]))
    return view, floor


def example(x=0.72, y=0.74, fps=30, height=0.0):
    view, floor = camera()
    marks = [[i / 10, *floor.flatten().tolist()[:8]] for i in range(26)]
    people = []
    for frame in marks:
        for i, (u, v) in enumerate([(0.33, 0.79), (0.62, 0.27)]):
            people.append([frame[0], i, *view(u, v), u, v, 0.88])
    shot = [[0.2, 0.53, 0.42, 0.71]]
    for frame in range(-int(0.39 * fps), int(0.36 * fps)):
        t = frame / fps
        tt = t if t < 0 else t * 0.48
        z = -t * 6.4 if t < 0 else max(0.0, 1.5 * t - 4.9 * t * t)
        px, py = view(x + tt * 0.4, y + tt * 0.43, z + height)
        shot.append([round(2.0 + t, 5), px, py, 0.82])
    return shot, marks, people


@pytest.mark.parametrize("fps", [24, 25, 30, 50, 60])
def test_slowdown_then_acceleration_on_the_floor(fps):
    shot, frames, people = example(fps=fps)
    assert contact(shot, frames, people, [], 16 / 9, 1) is True
    assert contact(shot, frames, people, [[2.04, 1]], 16 / 9, 1) is None
    assert contact(shot, frames, people[::2], [], 16 / 9, 1) is None


@pytest.mark.parametrize(("x", "y"), [(0.06, 0.77), (0.92, 0.77), (0.6, 0.513), (0.6, 1.05)])
def test_no_claim_in_the_doubles_alley_at_the_net_or_outside(x, y):
    shot, frames, people = example(x=x, y=y)
    assert contact(shot, frames, people, [], 16 / 9, 1) is None


def test_a_reachable_airborne_block_is_not_a_bounce():
    shot, frames, people = example(height=1.1)
    view, _ = camera()
    for mark in people[::2]:
        mark[2:6] = [*view(0.69, 0.7), 0.69, 0.7]
    assert contact(shot, frames, people, [], 16 / 9, 1) is None


def test_camera_jump_and_unconfirmed_impact_are_inconclusive():
    shot, frames, people = example()
    frames[20][3] += 0.035
    assert contact(shot, frames, people, [], 16 / 9, 1) is None
    assert contact(shot[:4], frames, people, [], 16 / 9, 1) is None
    assert contact(shot, [], people, [], 16 / 9, 1) is None
    _, frames, people = example()
    for p in shot:
        if p[0] > 2:
            p[3] = 0.1
    assert contact(shot, frames, people, [], 16 / 9, 1) is None


def test_doubles_alley_is_not_a_singles_landing():
    view, floor = camera()
    frames = [[i / 10, *floor.flatten().tolist()[:8]] for i in range(19, 22)]
    people = [[2.0, 0, *view(0.7, 0.74), 0.7, 0.74, 0.9]]
    shot = [[2.0 + i * 0.04, *view(0.05, 0.74, -i * 0.18), 0.8] for i in range(-4, 1)]
    assert scoring._landing(shot, frames, people, True, []) is False
    assert scoring._landing(shot, frames, people, True, [], singles=True) is None


def test_estimated_point_follows_the_receiver_through_an_end_change():
    shot, frames, people = example(x=0.86, y=0.76)
    row = {"start": 0.0, "end": 2.46, "game": 1, "serve": None, "win": None, "mine": None}
    report = {
        "shuttle": shot,
        "projections": frames,
        "players": people,
        "rallies": [row],
        "imageAspect": 16 / 9,
        "events": [],
        "me": 0,
    }
    scoring.apply_estimates(report)
    assert row["win"] is False
    assert row["estimate"]["source"] == "landing"
    scoring.select_player(report, 1, None)
    assert row["win"] is True
