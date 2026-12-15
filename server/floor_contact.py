"""Verify the first floor impact when the shuttle moves on after landing."""

from bisect import bisect_left
from itertools import pairwise
from statistics import median

import numpy as np

from .player_model.court import LENGTH, SINGLE, WIDTH
from .player_model.net_check import vertical
from .scoring import _floor, _part, valid


def _ray(point, frame, aspect):
    """Horizontal displacement in metres for a 3.3 m change of height.

    From one image point we cannot assume the shuttle was on the floor.
    Check the full line of sight up to a jumping player's overhead reach.
    """
    _, x, y, _ = point
    scene = np.asarray([*frame[1:], 1.0]).reshape(1, 3, 3)
    with np.errstate(divide="ignore", invalid="ignore"):
        rise, error = vertical(scene, aspect)
    if not np.isfinite(rise).all() or not error[0] < 0.13:
        return None
    h = rise[0] * 3.3
    camera = scene[0]
    a, b, _ = camera[0] - x * camera[2]
    d, e, _ = camera[1] - y * camera[2]
    det = a * e - b * d
    if abs(det) < 1e-6:
        return None
    dx = h[0] - x * h[2]
    dy = h[1] - y * h[2]
    return np.array([(b * dy - e * dx) * WIDTH / det, (d * dx - a * dy) * LENGTH / det])


def _unreachable(point, people, floor, frame, aspect, size):
    t = point[0]
    marks = [p for p in _part(people, t - 0.19, t + 0.19) if valid(p)]
    if len({p[1] for p in marks}) != 2 * size or len({p[5] > 0.5 for p in marks}) != 2:
        return False
    axis = _ray(point, frame, aspect)
    if axis is None:
        return False
    positions = np.array([[p[4], p[5]] for p in marks])
    delta = (positions - floor) * [WIDTH, LENGTH]
    fraction = np.clip(delta @ axis / max(axis @ axis, 1e-12), 0, 1)
    closest = delta - fraction[:, None] * axis
    return np.linalg.norm(closest, axis=1).min() >= 1.2


def _velocity(start, end, axis=2):
    return (end[axis] - start[axis]) / (end[0] - start[0])


def _impact(shot):
    """A descent, sudden vertical slowdown and downward acceleration.

    A bounce coming towards the camera can still move down the image.
    Requiring a local maximum of image Y alone misses those contacts.
    """
    candidates = []
    end = shot[-1][0]
    for point in _part(shot, max(end - 1.25, shot[0][0] + 1.0), end - 0.12):
        t, _, y, q = point
        if q < 0.4:
            continue
        before = _part(shot, t - 0.22, t)
        after = _part(shot, t, t + 0.31)
        if len(before) < 4 or len(after) < 4 or t - before[0][0] < 0.09 or after[-1][0] - t < 0.12:
            continue
        if any(not 0.0001 < b[0] - a[0] < 0.085 for leg in (before, after) for a, b in pairwise(leg)):
            continue
        if y - before[0][2] < 0.04 or any(b[2] < a[2] - 0.004 for a, b in pairwise(before)):
            continue
        down = _velocity(before[0], point)
        if down < 0.24 or _velocity(before[0], before[-2]) < 0.6 * down:
            continue
        middle = min(after[1:-1], key=lambda p: abs(p[0] - t - 0.11))
        early = _velocity(point, middle)
        late = _velocity(middle, after[-1])
        if not -0.58 * down < early < 0.35 * down or not early + 0.03 < late < 0.65 * down:
            continue
        incoming = _velocity(before[0], point, 1)
        outgoing = _velocity(point, after[-1], 1)
        if incoming * outgoing < -0.003 or abs(outgoing) > 0.86 * abs(incoming) + 0.04:
            continue
        if median(p[3] for p in before + after[1:]) < 0.53:
            continue
        candidates.append((down - early, point))
    return max(candidates, default=(0, None), key=lambda x: x[0])[1]


def contact(shot, projections, people, hits, aspect, size):
    """Return the half of an observed in-bounds bounce, independent of the team."""
    if len(shot) < 8 or not projections or not 0.25 < aspect < 4 or size not in (1, 2):
        return None
    point = _impact(shot)
    if not point:
        return None
    t, x, y, _ = point
    if hits and hits[-1][0] >= t - 0.15:
        return None
    views = _part(projections, t - 0.17, t + 0.17)
    if len(views) < 2 or not views[0][0] <= t <= views[-1][0]:
        return None
    floors = [_floor(f, x, y) for f in views]
    limit = 0.035 + (SINGLE if size == 1 else 0)
    # The first contact may fall between two exposures. Project half
    # a frame of the incoming motion either way. On a low side view
    # the same pixel uncertainty can span an entire singles alley.
    j = bisect_left(shot, t, key=lambda a: a[0])
    _, px, py, _ = shot[j - 1]
    dx, dy = (x - px) * 0.5, (y - py) * 0.5
    margin = [_floor(view, x + sign * dx, y + sign * dy) for view in views for sign in (-1, 1)]
    if any(
        not p or not limit < p[0] < 1 - limit or not 0.045 < abs(p[1] - 0.5) < 0.46 for p in floors + margin
    ):
        return None
    if len({v > 0.5 for _, v in floors + margin}) != 1:
        return None
    if np.max(np.ptp(floors, axis=0)) > 0.018:
        return None
    i = min(range(len(views)), key=lambda j: abs(views[j][0] - t))
    if _unreachable(point, people, floors[i], views[i], aspect, size):
        return bool(floors[i][1] > 0.5)
    return None
