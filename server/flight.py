"""Recover observed legs of a flight for playback without creating hits.

The detector's strict first pass rejects short, slow and (in side views)
vertical flights. Keep a second pool of moving, coherent alternatives. A leg
can extend an existing observation, connect two legs at a contact, or end
in a fast drop within reach of a player. Never synthesize observations here.
"""

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from itertools import pairwise
from math import hypot
from statistics import median

from .letterbox import transform
from .scoring import MIN_SERVICE_BREAK


@dataclass
class Arc:
    support: float
    points: list
    moving: int
    speed: float


def candidate(path, output):
    a, b = path[0], path[-1]
    direct = hypot(a.x - b.x, a.y - b.y)
    length = max(hypot(p.x - a.x, p.y - a.y) for p in path)
    if length < 13:
        return
    n = len(path)
    moving = sum(p.moving for p in path)
    score = sum(p.score for p in path) / n
    speed = max(length * 0.8, direct) / (b.frame - a.frame)
    if score < 0.31 or speed < 1.2 or (moving < 2 and (score < 0.52 or n < 8)):
        return
    support = (length * n) ** 0.5 * score * (0.32 + min(0.7, moving / n))
    output.append((support, moving, speed, path))


def other_court(paths, stamps, players, times, shift, width):
    """Find a second, simultaneous flight behind the camera-side team.

    A clear can pass over the last player. Only compare moving tracks with
    several *common observed frames*. The other track has to pass between the
    two teams or reach the far pair. Player coordinates here are in screen
    space. A ground-plane mapping would assign high shots to the wrong end.
    """
    if not players or abs(shift) <= 0.55:
        return set()
    sign = 1 if shift > 0 else -1
    occupied = {}
    outer = []
    seen = set()
    for _, moving, speed, path in sorted(paths, reverse=True):
        if speed < 1.9 or moving < 0.3 * len(path):
            continue
        if sum(p in seen for p in path) > len(path) * 0.3:
            continue
        seen.update(path)
        a, b = path[0], path[-1]
        if hypot(a.x - b.x, a.y - b.y) < 18 or sum(p.score for p in path) < 0.35 * len(path):
            continue
        nearby = players[
            bisect_left(times, stamps[a.frame] - 0.25) : bisect_right(times, stamps[b.frame] + 0.25)
        ]
        ends = ([], [])
        for p in nearby:
            if len(p) >= 7 and p[5] is not None and p[6] >= 0.34:
                ends[int(p[5] > 0.5)].append(p[2] * width)
        if min(map(len, ends)) < 2:
            continue
        far, near = map(median, ends)
        if sign * (near - far) < 0.12 * width:
            continue
        across = [(p.x - far) / (near - far) for p in path]
        if min(across) >= 1 and median(across) >= 1.2:
            outer.append(path)
        elif min(across) < 0.9 and max(across) >= -0.25:
            for p in path:
                occupied.setdefault(p.frame, []).append((a, p))
    rejected = set()
    for path in outer:
        shared = {}
        for p in path:
            for key, q in occupied.get(p.frame, ()):
                if sign * (p.x - q.x) >= 0.2 * width:
                    shared[key] = shared.get(key, 0) + 1
        if max(shared.values(), default=0) >= 3:
            rejected.update(path)
    return rejected


def alternatives(paths, stamps, margins):
    """Collapse overlapping starts of a leg before converting to video space."""
    mx, my, sx, sy = transform(margins)
    used = set()
    for rank, moving, speed, leg in sorted(paths, reverse=True):
        if sum(p in used for p in leg) > len(leg) * 0.3:
            continue
        used.update(leg)
        points = [
            [
                round(stamps[p.frame], 5),
                round(mx + sx * (p.x + 0.5) / 512, 6),
                round(my + sy * (p.y + 0.5) / 288, 6),
                round(p.score, 4),
            ]
            for p in leg
        ]
        yield Arc(rank, points, moving, speed)


def _distance(a, b):
    return hypot((a[1] - b[1]) * 512, (a[2] - b[2]) * 288)


def _bounds(points, times, start, end):
    return points[bisect_left(times, start) : bisect_right(times, end)]


def _compatible(point, path, reverse):
    """Test the continuation of an observed leg, allowing for drag and gravity."""
    a, b = (path[-3], path[-1]) if reverse else (path[2], path[0])
    dt = point[0] - b[0]
    if not 0 < abs(dt) <= 0.205 or b[0] == a[0]:
        return False
    ratio = dt / (b[0] - a[0])
    pred = (point[0], b[1] + ratio * (b[1] - a[1]), b[2] + ratio * (b[2] - a[2]))
    error = _distance(point, pred)
    return error < 4 + 39 * abs(dt) + 0.18 * _distance(b, pred)


def restore(arcs, tracks, players, spans, court=(), suppressed=(), viewports=(), aspect=16 / 9):
    """Return additional detections only, sorted and unique by timestamp."""
    if not spans or not arcs:
        return []
    shift = (court[2][0] + court[3][0] - court[0][0] - court[1][0]) if court else 0
    arcs = sorted(arcs, key=lambda a: a.points[0][0])
    starts = [a.points[0][0] for a in arcs]
    player_times = [p[0] for p in players]
    times = [p[0] for p in tracks]
    forbidden = set(suppressed)
    extras = {}
    for start, end in spans:
        observed = _bounds(tracks, times, start, end)
        active = {p[0]: p for p in observed}
        scans = _bounds(arcs, starts, start - 2.6, end)
        pending = []
        for arc in sorted(scans, key=lambda a: -a.support):
            leg = [p for p in arc.points if start <= p[0] < end and p[0] not in forbidden]
            if len(leg) < 4 or all(p[0] in active for p in leg):
                continue
            first, last = leg[0], leg[-1]
            # Two detectors can choose slightly different pixels for the
            # contact frame. Keep the primary observation in that case.
            if first[0] in active and 5 < _distance(first, active[first[0]]) < 15:
                leg = leg[1:]
            if last[0] in active and 5 < _distance(last, active[last[0]]) < 15:
                leg = leg[:-1]
            if len(leg) < 4 or any(p[0] in active and _distance(p, active[p[0]]) > 5 for p in leg):
                continue
            first, last = leg[0], leg[-1]
            n = len(arc.points)
            confidence = sum(p[3] for p in leg) / len(leg)
            nearby = _bounds(players, player_times, first[0] - 0.25, last[0] + 0.25)
            xs = [p[2] for p in nearby if p[6] >= 0.34]
            # In a side view, a slow, nearly vertical arc in the outer third
            # behind the foreground pair very often belongs to an adjacent court.
            width = max(p[1] for p in leg) - min(p[1] for p in leg)
            inside = bool(xs) and min(xs) - 0.14 <= (first[1] + last[1]) / 2 <= max(xs) + 0.14
            outer = False
            if xs and abs(shift) > 0.55 and width < 0.105:
                x = min(p[1] if shift > 0 else 1 - p[1] for p in leg)
                side = [x if shift > 0 else 1 - x for x in xs]
                outer = x > max(0.52, (min(side) + 2 * max(side)) / 3)
            # A fast, steep descent near reachable height is still playable in
            # a side view. Require motion and a real player at that same time.
            reach = any(
                abs(p[0] - last[0]) < 0.23
                and p[6] >= 0.4
                and abs(p[2] - last[1]) < 0.20
                and 0.01 < p[3] - last[2] < 0.34
                for p in nearby
            )
            if last[0] <= leg[-4][0]:
                continue
            descent = (last[2] - leg[-4][2]) * 288 / (last[0] - leg[-4][0])
            # The active image is much narrower than the coded frame. In
            # portrait a short drop can cover few horizontal model pixels.
            portrait = aspect < 0.9 or any(
                s <= first[0] and last[0] < e and ratio * aspect < 0.9 for s, e, ratio in viewports
            )
            drop = (
                portrait
                and reach
                and inside
                and not outer
                and descent > 84
                and last[2] - first[2] > 0.105
                and confidence > 0.60
                and arc.moving >= max(5, 0.3 * n)
                and any(
                    0 < p[0] - last[0] < 0.23 and p[2] < last[2] - 0.06 and abs(last[1] - p[1]) < 0.17
                    for p in observed
                )
            )
            falling = (
                inside
                and not outer
                and reach
                and descent > 142
                and last[2] - min(p[2] for p in leg) > 0.09
                and arc.moving >= max(5, 0.38 * n)
                and confidence >= 0.53
            )
            crossing = (
                inside
                and width > 0.105
                and arc.moving >= max(4, 0.3 * n)
                and arc.speed >= 3.2
                and confidence >= 0.45
            )
            pending.append((leg, drop or falling or crossing, arc.moving >= 0.3 * n and not outer and inside))
        # Prefer observed anchors over independent legs even when the latter
        # have a higher peak. Iterate to also recover the apex before a drop.
        for stage in range(6):
            updated = False
            order = sorted(active)
            remaining = []
            for leg, supported, moving in pending:
                a, b = leg[0], leg[-1]
                if any(p[0] in active and _distance(p, active[p[0]]) > 5 for p in leg):
                    continue
                left, right = bisect_left(order, a[0]), bisect_right(order, b[0])
                prev = active[order[left - 1]] if left else None
                following = active[order[right]] if right < len(order) else None
                linked = any(p[0] in active and _distance(p, active[p[0]]) < 3 for p in leg)
                for point, edge, reverse in ((prev, a, False), (following, b, True)):
                    if point is None:
                        continue
                    dt = abs(point[0] - edge[0])
                    sep = _distance(point, edge)
                    if dt <= 0.115 and sep > 1620 * dt + 4:
                        break
                    if _compatible(point, leg, reverse) or (moving and dt <= 0.14 and sep < 4 + 245 * dt):
                        linked = True
                else:
                    if linked or (stage and supported):
                        for p in leg:
                            if p[0] not in active:
                                active[p[0]] = extras[p[0]] = p
                                updated = True
                    else:
                        remaining.append((leg, supported, moving))
            pending = remaining
            if not pending or (not updated and stage):
                break
    return sorted(extras.values())


def complete_flights(
    spans, tracks, arcs, players, duration, court=(), suppressed=(), viewports=(), aspect=16 / 9
):
    """Keep the observed descent when a late detection runs past the cut.

    The strict track can disappear at the top of a block. Secondary legs are
    normally clipped to the original rally. Recheck only its final frames and
    keep a continuation attached to the existing track, never a new launch.
    """
    if not arcs or not tracks or not spans:
        return spans, []
    times = [p[0] for p in tracks]
    cuts = sorted(t for a, b, _ in viewports for t in (a, b))
    windows = {}
    for i, (start, end) in enumerate(spans):
        j = bisect_left(times, end)
        if j < 3 or times[j - 3] < start or end - times[j - 1] > 0.26 or times[j - 1] - times[j - 3] > 0.14:
            continue
        limit = spans[i + 1][0] - MIN_SERVICE_BREAK if i + 1 < len(spans) else duration
        cut = bisect_right(cuts, times[j - 1])
        if cut < len(cuts):
            limit = min(limit, cuts[cut])
        if limit - end < 0.2:
            continue
        windows[i] = (max(start, end - 0.8), min(limit, end + 1.4))
    if not windows:
        return spans, []
    extra = restore(arcs, tracks, players, windows.values(), court, suppressed, viewports, aspect)
    path = sorted(tracks + extra, key=lambda p: p[0])
    clock = [p[0] for p in path]
    known = set(times)
    result, additions = list(spans), []
    for i, (_, limit) in windows.items():
        start, end = spans[i]
        j = bisect_left(times, end)
        anchor = tracks[j - 1]
        prior = tracks[j - 3 : j - 1]
        run = [anchor]
        for p in path[bisect_right(clock, anchor[0]) : bisect_left(clock, limit)]:
            last = run[-1]
            dt = p[0] - last[0]
            # Reject discontinuities and jumps between neighbouring courts.
            if not 0 < dt <= 0.15 or _distance(last, p) > 6 + dt * 550:
                break
            if dt > 0.085 and not _compatible(p, prior + run, True):
                break
            run.append(p)
        last = run[-1]
        if len(run) < 5 or last[0] < end + 0.075:
            continue
        if last[2] - min(p[2] for p in run) < 0.05 or last[2] < 0.37:
            continue
        if any(b[2] < a[2] - 0.008 for a, b in pairwise(run[-5:])):
            continue
        # Leave time to see the landing without touching the next setup.
        result[i] = (start, min(limit, round(last[0] + 0.12, 3)))
        additions.extend(p for p in run if p[0] not in known)
    return result, additions
