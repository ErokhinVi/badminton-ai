"""Distinguish a shuttle handed back between rallies from an actual serve.

The strict first pass needs running motion. Before estimating any outcomes,
look for a corroborating launch and reply in unassigned observations. Work
only when the camera lets us distinguish both sides and the player at the T.
No inferred labels or assumed final scores take part in segmentation.
"""

from bisect import bisect_left, bisect_right
from itertools import pairwise
from statistics import median

from .scoring import _part, stances, valid


def _handoff(players, track, poses, start, end):
    shot = _part(track, start, end)
    if len(shot) < 6 or shot[-1][0] - shot[0][0] > 1.68:
        return False
    launch, stop = shot[0], shot[-1]
    near = [
        p
        for p in _part(players, launch[0] - 0.22, launch[0] + 0.22)
        if valid(p) and abs(p[2] - launch[1]) < 0.09
    ]
    if not near:
        return False
    x, y = launch[1], stop[1]
    apex = min(p[2] for p in shot)
    # A pass along the floor, without a lift or an answering stroke.
    if (
        launch[2] > median(p[3] for p in near) - 0.04
        and apex > launch[2] - 0.04
        and abs(y - x) > 0.10
        and all(b[0] - a[0] < 0.10 for a, b in pairwise(shot))
    ):
        return True
    if abs(x - y) < 0.135 or apex > min(launch[2], stop[2]) - 0.032:
        return False
    # The person about to serve is waiting for the shuttle. Do not remove
    # a real exchange if it crosses this player or a preceding leg went out.
    direction = 1 if y > x else -1
    if any((b[1] - a[1]) * direction < -0.018 for a, b in pairwise(shot)):
        return False
    for s in poses:
        if s.start > launch[0] + 0.05 or s.end < stop[0] + 1.5 or s.quality < 0.53:
            continue
        if not any((p[5] > 0.5) != s.near for p in near):
            continue
        receiver = [p for p in _part(players, stop[0] - 0.2, stop[0] + 0.2) if valid(p) and p[1] == s.player]
        if len(receiver) < 2:
            continue
        tx = median(p[2] for p in receiver)
        ty = median(p[3] for p in receiver)
        if -0.06 < (tx - y) * direction < 0.096 and 0.008 < ty - stop[2] < 0.32 and abs(tx - x) > 0.14:
            return True
    return False


def _phase(arc, pose, players):
    """Classify a fragment relative to the potential server in a side view."""
    path = arc.points
    p, q = path[0], path[-1]
    if arc.support < 4.8 or arc.moving < 0.235 * len(path) or not 0.1 < p[2] < 0.63:
        return None
    people = [v for v in _part(players, p[0] - 0.21, p[0] + 0.15) if valid(v)]
    serving = [v for v in people if v[1] == pose.player]
    across = [v for v in people if (v[5] > 0.5) != pose.near]
    if not serving or not across:
        return None
    x = median(v[2] for v in serving)
    y = median(v[3] for v in serving)
    far = median(v[2] for v in across)
    if abs(far - x) < 0.13:
        return None
    side = 1 if far > x else -1
    dx = (p[1] - x) * side
    step = (q[1] - p[1]) * side
    finish = (q[1] - x) * side
    apex = min(v[2] for v in path)
    if min(dx, finish) < -0.11 or max(dx, finish) > abs(far - x) + 0.18:
        return None
    # A high serve can leave the frame completely. Accept a lone arc
    # only if it rises steeply away from a settled server as the pose ends.
    if (
        arc.support >= 7
        and arc.moving >= 0.32 * len(path)
        and len(path) >= 6
        and p[2] - q[2] > 0.15
        and q[2] < 0.105
        and step > 0.02
        and 0 < dx < 0.14
        and 0.12 < y - p[2] < 0.45
        and pose.quality > 0.72
        and pose.start + 2 < p[0] < pose.end + 0.3
        and pose.end - p[0] < 1
    ):
        return "high"
    if (
        0 <= dx <= 0.18
        and step > 0.024
        and p[0] <= pose.end + 0.23
        and y - 0.39 <= p[2] <= y - 0.06
        and (apex <= p[2] - 0.01 or step > 0.06)
    ):
        return "serve"
    if step < -0.034 and dx > 0.07 and finish > -0.065:
        return "reply"
    if q[2] - p[2] > 0.11 and -0.04 <= finish <= abs(far - x) + 0.10 and q[2] > 0.405:
        return "drop"
    if step > 0.03 and dx > 0:
        return "outward"
    return None


def _exchange(legs, track):
    """The motion must include a strict detection and independent legs."""
    for start, end, kind, arc in legs:
        if kind == "high":
            return start - 0.27, end + 0.9, arc.points
        if kind != "serve":
            continue
        group = [(a, b, k, m) for a, b, k, m in legs if start <= a < start + 2.45]
        if len(group) < 2:
            continue
        reply = any(k == "reply" and a >= end - 0.06 for a, _, k, _ in group)
        # A smash may reappear only on its final descent on the far side.
        deep = any(k == "drop" and a >= end - 0.06 and m.support >= 12 for a, _, k, m in group) and any(
            k == "outward" and a > end + 0.42 and m.support >= 12 for a, _, k, m in group
        )
        if not reply and not deep:
            continue
        last = max(b for _, b, _, _ in group)
        if len(_part(track, start - 0.10, last + 0.04)) < 4:
            continue
        if max(m.support for _, _, _, m in group) < 9:
            continue
        return start - 0.34, last + 0.41, arc.points
    return None


def _tail(end, limit, track, poses):
    """Continue through occlusions only with multiple alternating fast legs."""
    fragments = _part(track, end + 0.01, min(limit - 2, end + 6.6))
    if len(fragments) < 25:
        return end
    last = end
    directions = []
    for j, p in enumerate(fragments):
        if p[0] - last > 2.6:
            break
        last = p[0]
        if j < 4:
            continue
        for i in range(max(j - 11, 0), j - 3):
            q = fragments[i]
            if p[0] - q[0] > 0.4 or min(p[2], q[2]) > 0.37 or abs(p[1] - q[1]) < 0.14:
                continue
            sign = p[1] > q[1]
            if not directions or sign != directions[-1]:
                directions.append(sign)
            break
    if len(directions) < 3 or any(
        end - 0.2 < s.start < last and s.end - s.start > 1.3 and s.quality > 0.62 for s in poses
    ):
        return end
    return round(min(limit - 0.3, last + 0.44), 3)


def _opening(start, end, lower, track, poses, players, arcs, times):
    """Keep the original serve when segmentation starts at its reply."""
    lead = _part(track, max(lower + 2.6, start - 6.2), start - 0.85)
    if len(lead) >= 12 and end - start >= 3.0:
        # A long exchange with an occluded opening can have a clear serve
        # and a stationary player, then a short loss of the shuttle.
        for pose in poses:
            if pose.quality < 0.76 or not start - 5.8 < pose.end < start - 0.35:
                continue
            sample = [p for p in lead if pose.start + 1.1 <= p[0] <= pose.end + 0.45]
            if len(sample) < 12:
                continue
            p, q = sample[0], sample[-1]
            if not 0.38 < q[0] - p[0] < 1.7 or any(y[0] - x[0] > 0.32 for x, y in pairwise(sample)):
                continue
            beat = [v for v in _part(players, p[0] - 0.22, p[0] + 0.23) if valid(v)]
            x = [v[2] for v in beat if v[1] == pose.player]
            others = [v[2] for v in beat if (v[5] > 0.5) != pose.near]
            if not x or not others:
                continue
            side = median(others) - median(x)
            advance = (q[1] - p[1]) * (1 if side > 0 else -1)
            offset = (p[1] - median(x)) * (1 if side > 0 else -1)
            apex = min(v[2] for v in sample)
            lift = apex < 0.065 and 0.12 < p[2] < 0.29 and advance > 0.18
            low = p[2] - apex > 0.035 and 0.27 < p[2] < 0.54 and advance > 0.07 and offset > 0.045
            if (
                abs(side) > 0.13
                and 0.005 < offset < 0.225
                and (low or lift)
                and not any(
                    pose.end < other.start < start and other.end > start - 0.55 and other.quality > 0.57
                    for other in poses
                )
            ):
                return round(p[0] - 0.24, 3), []
    stroke = _part(track, start, min(start + 0.52, end))
    if len(stroke) < 5:
        return start, []
    first = stroke[0]
    dx = stroke[4][1] - first[1]
    for arc in arcs[bisect_left(times, max(lower + 1.6, start - 1.6)) : bisect_right(times, start - 0.06)]:
        path = arc.points
        p, q = path[0], path[-1]
        if arc.support < 10 or arc.moving < 0.32 * len(path) or len(path) < 12:
            continue
        if not 0.03 < first[0] - q[0] < 0.26 or (q[1] - p[1]) * dx > -0.001 or abs(p[1] - q[1]) < 0.055:
            continue
        if not (
            0.26 < p[2] < 0.57
            and 0.22 < q[2] < 0.58
            and abs(q[1] - first[1]) < 0.093
            and abs(q[2] - first[2]) < 0.14
        ):
            continue
        if not any(
            valid(v) and abs(v[2] - q[1]) < 0.08 and 0.035 < v[3] - q[2] < 0.33
            for v in _part(players, q[0] - 0.18, q[0] + 0.18)
        ):
            continue
        return round(p[0] - 0.18, 3), path
    return start, []


def refine_windows(windows, players, arcs, track, duration):
    if not windows or not players or not arcs or not track:
        return windows, []
    poses = stances(players)
    if not poses:
        return windows, []
    kept = [(a, b) for a, b in windows if not _handoff(players, track, poses, a, b)]
    if not kept:
        return windows, []
    ordered = sorted(arcs, key=lambda a: a.points[0][0])
    times = [a.points[0][0] for a in ordered]
    extra = []
    marks = []
    for i, (start, end) in enumerate(kept):
        lower = kept[i - 1][1] if i else 0
        new, points = _opening(start, end, lower, track, poses, players, ordered, times)
        limit = kept[i + 1][0] if i + 1 < len(kept) else duration
        late = _tail(end, limit, track, poses)
        kept[i] = (new, late)
        marks.extend(points)
    for i, (_, a) in enumerate([(0, 0), *kept]):
        b = kept[i][0] if i < len(kept) else duration
        if b - a < 4:
            continue
        for pose in poses:
            if pose.quality < 0.67 or pose.end - pose.start < 1.6 or pose.end < a + 2.2 or pose.start > b - 3:
                continue
            start = max(a + 1.4, pose.start + 1)
            stop = min(b - 1.05, pose.end + 2.4)
            if stop < start:
                continue
            legs = []
            for arc in ordered[bisect_left(times, start) : bisect_right(times, stop)]:
                t0, t1 = arc.points[0][0], arc.points[-1][0]
                if t1 > b - 0.34:
                    continue
                kind = _phase(arc, pose, players)
                if kind:
                    legs.append((t0, t1, kind, arc))
            setup = _exchange(legs, track)
            if not setup:
                continue
            first, last, launch = setup
            if extra and extra[-1][1] > first - 0.65:
                continue
            # A return a second before a rally is its opening, not a point.
            if i < len(kept) and b - last <= 2.1:
                kept[i] = (round(first, 3), kept[i][1])
            else:
                extra.append((round(first, 3), round(min(b - 0.1, last), 3)))
            marks.extend(launch)
            break
    return sorted(kept + extra), marks
