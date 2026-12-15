"""An optional close view of sparse exchanges. Never feed these points into scoring."""

from bisect import bisect_left, bisect_right
from itertools import pairwise
from math import hypot
from statistics import median

import cv2
import numpy as np

from .rescan import compatible, observe
from .scene_changes import across_cut
from .score_review import _corridor
from .scoring import _part, valid
from .service_motion import WIDTH
from .storage import has_edits


def _bounds(frame):
    """The short service lines only bound the same court from an end view."""
    lane = _corridor(frame)
    if lane is None:
        return None
    h = np.array([*frame[1:], 1.0]).reshape(3, 3)
    p, q = (h @ [0.5, v, 1.0] for v in (0.2, 0.8))
    if min(p[2], q[2]) < 0.01:
        return None
    dx, dy = p[:2] / p[2] - q[:2] / q[2]
    return lane if abs(dx) <= 1.5 * abs(dy) else None


def _contrast(crop):
    """Keep local differences of either sign. A shuttle against a sunlit
    reflection appears darker than the background for part of its flight.
    """
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    background = cv2.GaussianBlur(gray, (25, 25), 5.0)
    local = cv2.absdiff(gray, background)
    enhanced = cv2.addWeighted(gray, 0.21, local, 2.75, 21)
    return cv2.cvtColor(enhanced, cv2.COLOR_GRAY2BGR)


def _view(frame, region, first):
    """Choose one stable scale and exposure per clip before TrackNet runs."""
    lane = _bounds(frame)
    if lane is None:
        return None
    left, width, height = region
    h, w = first.shape[:2]
    center = first[
        int(0.25 * height * h) : int(0.9 * height * h),
        int((left + width * 0.2) * w) : int((left + width * 0.8) * w),
    ]
    # A bright neutral area in all three channels distinguishes reflections
    # on the surface from a brightly painted floor.
    if center.size and (center[::4, ::4].min(2) > 150).mean() > 0.12:
        return (left + 0.2 * width, 0.6 * width, max(0.5, height * 0.85)), _contrast
    lo, hi = lane
    size = min(width, max(0.34, hi - lo))
    x = max(0.0, min(1.0 - size, (lo + hi - size) * 0.5))
    return (x, size, min(1.0, max(0.5, height * 0.91))), None


def _windows(report, track, duration):
    """Prioritize missing exchanges, then long gaps between two visible strokes."""
    candidates = []
    frames = report.get("projections", [])
    for r in report["rallies"]:
        a, b = r["start"], r["end"]
        if b - a < 1:
            continue
        stamps = [p[0] for p in _part(track, a + 0.4, b - 0.4)]
        if len(stamps) < 2 * (b - a):
            candidates.append((2, max(0.0, a - 0.36), min(b + 0.36, duration, a + 9.25)))
            continue
        # The trailing gap can contain a pickup. Require a later flight
        # within the same replay rather than following it into the break.
        for left, right in pairwise([a + 0.4, *stamps]):
            if 0.9 <= right - left <= 7.5:
                candidates.append((int(left > a + 0.4), max(0.0, left - 0.4), min(right + 0.4, duration)))
    # Bound additional GPU work even on recordings with many occlusions.
    remaining = max(8.0, duration * 0.12)
    chosen = []
    for _, a, b in sorted(candidates, key=lambda v: (-v[0], v[1] - v[2], v[1])):
        if b - a > remaining:
            continue
        group = _part(frames, a, b)
        if len(group) < 4 or _bounds(group[len(group) // 2]) is None:
            continue
        if not any(valid(p) for p in _part(report["players"], a, b)):
            continue
        chosen.append((a, b))
        remaining -= b - a
    merged = []
    for a, b in sorted(chosen):
        if merged and merged[-1][1] >= a:
            merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
        else:
            merged.append((a, b))
    return merged


def _tethered(report, leg, frames, wrists, aspect):
    """Reject short tracks that stay on a player's hand or racket rim.

    Wrist motion itself can be fast. Measure how the gap to the nearer
    hand of the same player changes, using the local court scale at their
    feet. One or two close frames can just be a real contact.
    """
    if not wrists:
        return False
    a, b = leg[0][0], leg[-1][0]
    # A wrist observation already passed its own confidence check. We
    # only need the registered foot position to scale the distance.
    feet = {
        (p[0], p[1]): p
        for p in _part(report["players"], a - 0.1, b + 0.1)
        if p[1] >= 0 and p[4] is not None and p[5] is not None
    }
    gaps = {}
    for t, who, x, y in _part(wrists, a - 0.08, b + 0.08):
        foot = feet.get((t, who))
        if foot is None:
            continue
        point = min(leg, key=lambda p: abs(t - p[0]))
        if abs(t - point[0]) > 0.08:
            continue
        _, h, _, _, j, _, _, w, k = min(frames, key=lambda f: abs(t - f[0]))
        # Derivative of the homography in the across-court direction.
        den = 1 + w * foot[4] + k * foot[5]
        scale = hypot((h - w * foot[2]) * aspect, j - w * foot[3])
        if den <= 0.01 or scale < 1e-5:
            continue
        factor = WIDTH * den / scale
        dx, dy = (point[1] - x) * aspect * factor, (point[2] - y) * factor
        relative = hypot(dx, dy), dx, dy
        times = gaps.setdefault(who, {})
        if t not in times or relative[0] < times[t][0]:
            times[t] = relative
    for times in gaps.values():
        span = max(times) - min(times)
        if len(times) < 3 or span < (b - a) * 0.6:
            continue
        radii, xs, ys = zip(*times.values())
        if max(radii) > 0.7:
            continue
        # A swinging rim stays at nearly constant radius. Over longer
        # tracks, also reject slow drift relative to the moving hand.
        drift = hypot(max(xs) - min(xs), max(ys) - min(ys))
        if max(radii) - min(radii) < 0.18 or (span >= 0.4 and drift < span):
            return True
    return False


def _supported(report, leg, aspect, wrists=()):
    """A clear moving object still needs to belong to the registered court."""
    a, b = leg[0][0], leg[-1][0]
    if len(leg) < 5 or b - a < 0.12 or median(p[3] for p in leg) < 0.60:
        return False
    frames = _part(report["projections"], a - 0.4, b + 0.4)
    if not frames:
        return False
    lane = _bounds(frames[len(frames) // 2])
    if not lane:
        return False
    left, right = lane
    width = right - left
    xs = [p[1] for p in leg]
    if sum(left <= x <= right for x in xs) < 0.9 * len(xs):
        return False
    feet = [p[2] for p in _part(report["players"], a - 0.38, b + 0.38) if valid(p)]
    if not feet:
        return False
    # A perfectly real flight from the court next door must not appear
    # just because it passed close to the sideline for one frame.
    lo, hi = min(feet) - 0.17 * width, max(feet) + 0.17 * width
    if sum(lo <= x <= hi for x in xs) < 0.55 * len(xs):
        return False
    # Discount slight movements of a racket or a spectator in the background.
    distance = sum(hypot(p[1] - q[1], (p[2] - q[2]) / aspect) for p, q in pairwise(leg))
    return (
        distance > width * 0.04
        and distance > width * 0.15 * (b - a)
        and not _tethered(report, leg, frames, wrists, aspect)
    )


def supported_legs(report, points, aspect, wrists=()):
    """Validate each continuous track separately, before combining observations."""
    start = 0
    for i, p in enumerate(points):
        if i + 1 < len(points) and points[i + 1][0] - p[0] <= 0.1:
            continue
        leg = points[start : i + 1]
        if _supported(report, leg, aspect, wrists):
            yield leg
        start = i + 1


def _additions(report, measured, aspect, wrists=()):
    for row in report["rallies"]:
        points = _part(measured, row["start"], row["end"])
        for leg in supported_legs(report, points, aspect, wrists):
            yield from leg


def recover(report, path, duration, aspect, progress, *, wrists=()):
    if (
        not report.get("serviceSequence")
        or not report.get("projections")
        or report.get("viewports")
        or has_edits(report)
        or aspect <= 0
    ):
        return
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    intervals = _windows(report, track, duration)
    if not intervals:
        return
    measured = observe(path, intervals, report["projections"], False, progress, view=_view)
    extra = compatible(_additions(report, measured, aspect, wrists), track, aspect=aspect)
    if extra:
        report["flight"] = sorted([*report.get("flight", []), *extra])


def _nearby(points, leg):
    for t, x, y, _ in (leg[0], leg[-1]):
        for u, a, b, q in _part(points, t - 0.14, t + 0.14):
            if q >= 0.31 and hypot((a - x) * 512, (b - y) * 288) <= 4 + 1600 * abs(u - t):
                return True
    return False


def _centered(leg, anchors, centers):
    """Refine the position along a blur streak, after the flight is confirmed."""
    for i, point in enumerate(leg):
        t, x, y, q = point
        target = centers.get((t, x, y)) if centers else None
        if target is None:
            yield point
            continue
        neighbors = leg[max(0, i - 1) : i] + leg[i + 1 : i + 2]
        if not neighbors:
            neighbors = _part(anchors, t - 0.055, t + 0.055)
        dx, dy = (target[0] - x) * 512, (target[1] - y) * 288
        shift = hypot(dx, dy)
        # Limit the adjustment to the same peak's neighborhood and at
        # most half a frame's travel. Don't follow a crossing player.
        limit = 0.0
        for u, a, b, _ in neighbors:
            if abs(u - t) > 0.055:
                continue
            vx, vy = (a - x) * 512, (b - y) * 288
            length = hypot(vx, vy)
            if abs(dx * vx + dy * vy) > 0.8 * length * shift:
                limit = max(limit, min(4.0, 0.5 * length))
        if not limit:
            yield point
            continue
        ratio = min(1.0, limit / shift)
        yield [t, round(x + ratio * (target[0] - x), 6), round(y + ratio * (target[1] - y), 6), q]


def _unclear_hand(p, wrists):
    """A weak endpoint coinciding with the wrist can be the racket grip."""
    t, x, y, q = p
    return q < 0.6 and any(
        hypot((u - x) * 512, (v - y) * 288) < 10 for _, _, u, v in _part(wrists, t - 0.055, t + 0.055)
    )


def _anchored(leg, track, wrists, blocked, centers):
    """Extend a known path only. Never replace an accepted observation."""
    from .flight import _compatible, _distance

    agreeing = []
    overlap = set()
    for i, p in enumerate(leg):
        if p[0] in blocked:
            return
        known = _part(track, p[0] - 0.009, p[0] + 0.009)
        if not known:
            continue
        overlap.add(i)
        distance = min(_distance(q, p) for q in known)
        if distance > 8:
            return
        if distance < 4:
            agreeing.append(p[0])
    if len(agreeing) < 3:
        return
    corrected = list(_centered(leg, track, centers))
    for i, p in enumerate(leg):
        if i in overlap:
            continue
        t, x, y, q = p
        if q < 0.45 or _unclear_hand(p, wrists):
            continue
        if min(x, 1 - x, y, 1 - y) < 0.01 and q < 0.55:
            continue
        # A peak at the edge of the path needs a closer anchor than a
        # gap bounded by observations on both sides.
        j = bisect_left(agreeing, t)
        limit = 0.45 if j in (0, len(agreeing)) else 0.55
        if min(abs(t - k) for k in agreeing[max(0, j - 1) : j + 1]) > limit:
            continue
        local = leg[max(0, i - 3) : i + 4]
        quality = median(r[3] for r in local)
        reach = max(_distance(p, other) for other in local)
        if quality < 0.55 or reach < 4:
            continue
        if (
            reach < 8
            and quality < 0.70
            and any(
                hypot((u - x) * 512, (v - y) * 288) < 18 for _, _, u, v in _part(wrists, t - 0.08, t + 0.08)
            )
        ):
            continue
        # At a stroke, require support from at least one of the two
        # flight directions. This also rejects jumps onto a shoe.
        if (i >= 3 and _compatible(p, leg[i - 3 : i], True)) or (
            i + 3 < len(leg) and _compatible(p, leg[i + 1 : i + 4], False)
        ):
            yield corrected[i]


def supplement(report, arcs, court, hidden, aspect, wrists=(), centers=None, legs=()):
    """Recheck faint, moving peaks against the final replay windows only.

    The stricter detector remains the sole input to scoring, coaching and
    event timing. Reuse its footage and keep these points separate.
    """
    from .flight import restore

    if not (arcs or legs) or not court or not report.get("players"):
        return
    track = sorted([*report["shuttle"], *report.get("flight", [])])
    spans = []
    for r in report["rallies"]:
        play = r.get("play") or (r.get("estimate") or {}).get("play")
        spans.append(play or (r["start"], r["end"]))
    fresh = restore(arcs, track, report["players"], spans, court, hidden, report.get("viewports", ()), aspect)
    extra = []
    for a, b in spans:
        active = _part(track, a, b)
        points = [
            p
            for p in _part(fresh, a, b)
            if p[0] < b and p[3] >= 0.31 and not _part(track, p[0] - 0.009, p[0] + 0.009)
        ]
        start = 0
        for i, p in enumerate(points):
            if i + 1 < len(points) and points[i + 1][0] - p[0] <= 0.09:
                continue
            leg = points[start : i + 1]
            start = i + 1
            if _unclear_hand(leg[0], wrists):
                leg = leg[1:]
            if leg and _unclear_hand(leg[-1], wrists):
                leg = leg[:-1]
            if not leg or len(leg) == 1 and leg[0][3] < 0.45:
                continue
            if _nearby(active, leg) or _supported(report, leg, aspect, wrists):
                extra.extend(_centered(leg, active, centers))
    if legs and spans:
        confirmed = sorted(track + extra)
        # Compare every path with the same observations. Never cascade
        # weak extensions or connect two different camera views.
        starts = [a for a, _ in spans]
        for leg in legs:
            if not leg or across_cut(report, leg[0][0], leg[-1][0]):
                continue
            for point in _anchored(leg, confirmed, wrists, hidden, centers):
                k = bisect_right(starts, point[0]) - 1
                if k >= 0 and point[0] < spans[k][1]:
                    extra.append(point)
    if extra:
        report["replayTrack"] = sorted(extra)
