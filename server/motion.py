"""Confirm fast shots in side views using motion in the source video.

A return can reverse between frames, and motion blur can erase most of
the contrast against the wall. Align the adjacent frames before looking
for highlights in the middle one. A trajectory predicts *where to look*
only. Every output point is the centre of a measured component.

Coordinates below are pixels scaled to 540 lines at roughly 30 samples/s.
Each search is local to one gap within a rally, never across a camera cut.
"""

from itertools import pairwise
from math import hypot, log

import cv2

HEIGHT = 540
SHORT = 20  # beyond this number of frames the gap can contain another shot


def _motion(a, b):
    # Match the wall and court rather than the players
    corners = cv2.goodFeaturesToTrack(a, 100, 0.015, 14, blockSize=5)
    if corners is None or len(corners) < 12:
        return
    right, ok, err = cv2.calcOpticalFlowPyrLK(a, b, corners, None, winSize=(19, 19), maxLevel=2)
    if right is None or ok is None or err is None:
        return
    good = (ok.ravel() == 1) & (err.ravel() < 20)
    if good.sum() < 10:
        return
    m, mask = cv2.estimateAffinePartial2D(
        corners[good], right[good], method=cv2.RANSAC, ransacReprojThreshold=1.6, maxIters=90
    )
    if m is None or mask is None or mask.sum() < max(8, good.sum() * 0.45):
        return
    if not 0.965 < m[0, 0] < 1.035 or abs(m[0, 1]) > 0.05:
        return
    return m


def _aligned(g, m):
    h, w = g.shape
    return cv2.warpAffine(
        g, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=255
    )


def _features(left, curr, right, back, fw):
    """Find moving blobs and streaks that are brighter than both neighbours."""
    if back is None or fw is None:
        return []
    prev = _aligned(left, back)
    after = _aligned(right, fw)
    patch = cv2.max(prev, after)
    peak = cv2.dilate(patch, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    delta = cv2.subtract(curr, peak)
    local = cv2.subtract(curr, cv2.blur(curr, (13, 13)))
    mask = cv2.bitwise_and(cv2.inRange(delta, 4, 255), cv2.inRange(local, 3, 255))
    mask = cv2.bitwise_and(mask, cv2.inRange(curr, 129, 254))
    _, _, stats, centers = cv2.connectedComponentsWithStats(mask)
    spots = []
    for i, (left_px, top, w, h, count) in enumerate(stats[1:].tolist(), 1):
        if count < 5 or count > 230 or min(w, h) < 2 or max(w, h) > 52 or max(w, h) > 14 * min(w, h):
            continue
        if count < 0.15 * w * h:
            continue
        high = int(curr[top : top + h, left_px : left_px + w].max())
        if not 142 <= high < 254:
            continue
        dx = int(delta[top : top + h, left_px : left_px + w].max())
        contrast = int(local[top : top + h, left_px : left_px + w].max())
        if dx < 6 or contrast < 5:
            continue
        x, y = centers[i]
        score = (
            0.18
            + min(0.29, (dx - 8) * 0.009)
            + min(0.17, (high - 130) * 0.003)
            + min(0.22, (count - 2) * 0.020)
        )
        if dx < 14 and high < 158:
            continue
        if y > 300:
            continue
        spots.append((float(x), float(y), round(score, 3)))
    return sorted(spots, key=lambda p: -p[2])[:120]


def _follow_marks(frames, u, v, sgn):
    """Follow motion in either direction, with looser tolerance along a blur streak."""
    # Drag reduces speed going forward. A backwards search should expect
    # the opposite. Use the measured change once two velocities are available.
    tail = [u, v]
    while len(tail) < 70:
        i, x, y, _ = tail[-1]
        k, x0, y0, _ = tail[-2]
        step = abs(i - k)
        dx = (x - x0) / step
        dy = (y - y0) / step
        speed = hypot(dx, dy)
        if speed < 2.25:
            break
        sx = dx / speed
        sy = dy / speed
        drag = max(0.72, 1.0 - speed * 0.0035) if sgn > 0 else min(1.34, 1.03 + speed * 0.003)
        if len(tail) > 2:
            previous, w, z, _ = tail[-3]
            before = hypot(x0 - w, y0 - z) / abs(k - previous)
            if before >= 3:
                change = max(0.68, min(1.4, speed / before))
                drag = 0.65 * drag + 0.35 * change
        found = None
        for diff in (1, 2, 3, 4, 5) if len(tail) >= 4 and speed < 24 else (1, 2, 3):
            goals = frames.get(i + sgn * diff, [])
            if not goals:
                continue
            length = speed * sum(drag**j for j in range(1, diff + 1))
            # Allow downward curvature in image space in both directions.
            dv = 0.49 * diff * (diff + step)
            factor = diff**0.6
            tolerance = (3.9 + 0.068 * speed) * factor
            span = (4 + 0.24 * speed) * factor
            if len(tail) == 2:
                span *= 1.24
                tolerance *= 1.16
            cost = 1.1
            for point in goals:
                _, a, b, q = point
                cx = a - x
                cy = b - y - dv
                advance = sx * cx + sy * cy
                if advance < 0.4 * speed * diff:
                    continue
                perp = abs(sx * cy - sy * cx)
                if perp > tolerance:
                    continue
                score = (perp / tolerance) ** 2 + ((advance - length) / span) ** 2 + 0.34 * (0.75 - q)
                if score < cost:
                    found = point
                    cost = score
            if found is not None:
                break
        if found is None:
            break
        tail.append(found)
    return tail if sgn > 0 else tail[::-1]


def _shallow(leg, lo, hi):
    """Check every observation against a parabola through three samples.

    In a longer gap the shuttle can change hands twice. The short flight
    between the two hits may have neither end on the primary track.
    """
    if len(leg) < 11 or min(leg[0][0] - lo, hi - leg[-1][0]) > 9:
        return False
    first, last = leg[0], leg[-1]
    if max(v[2] for v in leg) > 218 or min(v[2] for v in leg) > 184:
        return False
    if min(v[3] for v in leg) < 0.32 or sum(q[3] for q in leg) < len(leg) * 0.54:
        return False
    if abs(first[1] - last[1]) < 68 or len(leg) / (last[0] - first[0] + 1) < (
        0.60 if len(leg) >= 16 else 0.78
    ):
        return False
    n = len(leg)
    mid = leg[n // 2]
    u, v = mid[0] - first[0], last[0] - mid[0]
    ax, ay = [2 * ((last[k] - mid[k]) / v - (mid[k] - first[k]) / u) / (u + v) for k in (1, 2)]
    if not 0.25 < ay < 2.8 or abs(ax) > 0.96:
        return False
    vx = (last[1] - first[1]) / (u + v)
    if vx * ax > 1.3:
        return False
    vy = (last[2] - first[2]) / (u + v)
    error = 0
    for t, x, y, _ in leg:
        dt = t - first[0]
        ratio = dt * (dt - u - v) / 2
        err = hypot(first[1] + vx * dt + ax * ratio - x, first[2] + vy * dt + ay * ratio - y)
        if err > 6.5:
            return False
        error += err
    return error / n < 2.5


def _support(tail, lo, hi, frames):
    """Rank a leg by its extent, number of detections and known anchors."""
    a, b = tail[0], tail[-1]
    raw = [r for r in tail if lo < r[0] < hi]
    if len(raw) < 2:
        return
    left, right = frames[lo][0], frames[hi][0]
    elapsed = b[0] - a[0]
    width = abs(b[1] - a[1])
    density = (len(tail) - 1) / elapsed
    quality = sum(r[3] for r in raw) / len(raw)
    if width < 43 or width / elapsed < 3.8 or quality < 0.45 or density < 0.49:
        return
    links = int(a[0] <= lo) + int(b[0] >= hi)
    if hi - lo <= 4 and links < 2:
        return
    if links and not any(r[0] in (lo, hi) for r in tail):
        return
    if not links and hi - lo > SHORT and _shallow(raw, lo, hi):
        xcenter = (a[1] + b[1]) / 2
        if not min(left[1], right[1]) - 105 <= xcenter <= max(left[1], right[1]) + 105:
            return
        if max(left[2], right[2]) < 84:
            return
    elif links == 1 and hi - lo > SHORT:
        # For partial flights require two primary observations and no abrupt
        # acceleration into a player, a static lamp, or another court.
        fixed = [r for r in tail if r[0] <= lo or r[0] >= hi]
        if len(raw) < 5 or len(fixed) < 2 or quality < 0.54 or density < 0.68 or width < 75:
            return
        if min(a[2], b[2]) > 230 or min(r[2] for r in raw) > 198:
            return
        if max(abs(x[1] - y[1]) / (y[0] - x[0]) for x, y in pairwise(tail)) > 100:
            return
        for x, y, z in zip(tail, tail[1:], tail[2:]):
            v = hypot(y[1] - x[1], y[2] - x[2]) / (y[0] - x[0])
            u = hypot(z[1] - y[1], z[2] - y[2]) / (z[0] - y[0])
            if u > v * 1.22 + 6 or v > u * 1.6 + 6:
                return
    elif not links:
        # Recover an unbroken high clear near the edge of the frame. Reject a translating net or light.
        top = min(r[2] for r in raw)
        if (
            len(raw) < 9
            or width < 102
            or quality < 0.58
            or density < 0.69
            or min(a[2], b[2]) - top < 33
            or top > 96
        ):
            return
        if width / elapsed < 5.4 or max(a[2], b[2]) > 253:
            return
        if a[0] - lo > 8 or hi - b[0] > 8 or hi - lo > 56:
            return
        if max(abs(a[1] - left[1]) / (a[0] - lo), abs(b[1] - right[1]) / (hi - b[0])) > 86:
            return
        if b[1] < a[1] and left[1] + 28 < a[1] or b[1] > a[1] and left[1] - 28 > a[1]:
            return
    else:
        if hi - lo > SHORT or quality < 0.48:
            return

        # A fast return may change direction immediately at one anchor.
        dx, dy = right[1] - left[1], right[2] - left[2]
        distance = hypot(dx, dy)
        if dx * (b[1] - a[1]) < 0 or width < distance * 0.2:
            return
        if links == 1:
            if len(raw) < 3 or width / distance < 0.255 or density < 0.67:
                return
            if a[0] > lo + max(4, 0.7 * (hi - lo)) or b[0] < hi - max(4, 0.7 * (hi - lo)):
                return
            if len(raw) < 5 and (b[0] == hi or a[0] == lo):
                return
        if len(raw) == 2 and width < 89:
            return
    return (width * len(tail)) ** 0.5 * (0.5 + quality) * (0.9 + 0.42 * links), links, raw


def _traces(frames, lo, hi):
    result = []
    # At the two edges, extend the observed flight in either direction.
    for sgn in (1, -1):
        order = range(lo - 2, hi) if sgn == 1 else range(hi + 2, lo, -1)
        for t in order:
            known = t <= lo or t >= hi
            for u in frames.get(t, []):
                _, x, y, q = u
                for wait in (1, 2) if known else (1,):
                    nexts = frames.get(t + wait * sgn, [])
                    for v in nexts:
                        dx = abs(v[1] - x) / wait
                        if dx < (2.4 if known else 4.5) or dx > 126 or abs(y - v[2]) > 98 * wait:
                            continue
                        if min(q, v[3]) < 0.31 or max(q, v[3]) < 0.51:
                            continue
                        p = _follow_marks(frames, u, v, sgn)
                        if len(p) < 4:
                            continue
                        supported = _support(p, lo, hi, frames)
                        if supported is not None:
                            result.append(supported)
    return sorted(result, reverse=True)


def _candidates(frames, lo, hi):
    """Restrict short flights to a widening corridor between anchors."""
    if hi - lo > 56 or hi <= lo:
        return {}
    _, x, y, _ = frames[lo][0]
    _, u, v, _ = frames[hi][0]
    dx = u - x
    dy = v - y
    distance = hypot(dx, dy)
    if hi - lo <= SHORT and (abs(dx) < 36 or distance < 55):
        return {}

    def plausible(p):
        t, a, b, q = p
        if t <= lo or t >= hi:
            return True
        if q < 0.31:
            return False
        if hi - lo > SHORT:
            return b < 255 and min(x, u) - 266 < a < max(x, u) + 266 and b < max(y, v) + 72
        along = (dx * (a - x) + dy * (b - y)) / distance
        det = abs(dx * (b - y) - dy * (a - x)) / distance
        return (
            -15 <= along <= distance + 15
            and det <= 16 + 0.65 * (t - lo) * (hi - t) + min(9, distance * 0.03)
            and along <= min(132 * (t - lo), 123 * (t - lo) + 10)
            and distance - along <= min(132 * (hi - t), 117 * (hi - t) + 16)
        )

    return {i: [p for p in v if plausible(p)] for i, v in frames.items()}


def _reversal(frames, lo, hi):
    """Connect a measured arrival and return when the racket is inside the gap."""
    if not (5 <= hi - lo <= 13 and frames.get(lo - 1) and frames.get(hi + 1)):
        return []
    p, a, b, q = (frames[k][0] for k in (lo - 1, lo, hi, hi + 1))
    incoming, leaving = a[1] - p[1], q[1] - b[1]
    if incoming * leaving >= 0 or min(abs(incoming), abs(leaving)) < 5:
        return []
    if min(a[2], b[2]) < 36 or abs(a[1] - b[1]) < 90:
        return []
    direction = 1 if leaving > 0 else -1
    end_speed = abs(leaving)
    leg = [a]
    matches = []
    for i in range(lo, min(lo + 5, hi - 4)):
        prev = leg[-2] if len(leg) > 1 else p
        at = leg[-1]
        ahead = []
        du, dv = at[1] - prev[1], at[2] - prev[2]
        for u in frames.get(i + 1, []):
            _, x, y, score = u
            dx, dy = (x - at[1]) * direction, y - at[2]
            if score < 0.52:
                continue
            if dx < 0:
                factor = -dx / abs(du)
                if 0.50 <= factor <= (1.85 if i == lo else 1.32) and abs(
                    dy - dv * factor - 1
                ) < 6.5 + 0.11 * abs(dx):
                    ahead.append((score - 0.6 * abs(1 - factor), u))
                continue
            if not (20 <= dx <= 120 and abs(dy) < 94):
                continue
            for v in frames.get(i + 2, []):
                _, x2, y2, quality = v
                if quality < 0.52:
                    continue
                sx, sy = (x2 - x) * direction, y2 - y
                if not max(12, dx * 0.38) <= sx <= dx * 1.25 or abs(sy - dy * sx / dx - 1) > 10 + 0.32 * abs(
                    dy
                ):
                    continue
                dt = hi - i - 2
                if not 3 <= dt <= 8:
                    continue
                # With quadratic air drag the horizontal displacement is
                # the integral of a reciprocal speed curve.
                ratio = sx / end_speed
                if not 1.28 < ratio < 6.4:
                    continue
                factor = dt * log(ratio) / (ratio - 1)
                length = (b[1] - x2) * direction
                err_x = abs(length - sx * factor)
                slope = (y2 - at[2]) / (dx + sx)
                err_y = abs(b[2] - y2 - slope * length - 0.52 * dt * dt)
                if (
                    length < 55
                    or err_x > 9 + 0.2 * length
                    or err_y > 8 + 0.09 * length
                    or abs((q[2] - b[2]) - end_speed * slope - dt) > 9
                ):
                    continue
                matches.append((err_x + err_y - 9 * (score + quality), leg[1:] + [u, v]))
        if not ahead:
            break
        leg.append(max(ahead, key=lambda p: p[0])[1])
    return min(matches, key=lambda m: m[0])[1] if matches else []


def _pick(frames, lo, hi):
    original = frames
    frames = _candidates(frames, lo, hi)
    if not frames:
        return []
    traces = _traces(frames, lo, hi)
    if not traces:
        # A contact can reverse the flight outside the straight corridor.
        return _reversal(original, lo, hi)
    chosen = {}
    for _, _, raw in traces:
        if any(k in chosen and hypot(chosen[k][1] - x, chosen[k][2] - y) > 6 for k, x, y, _ in raw):
            continue
        for p in raw:
            chosen.setdefault(p[0], p)
    ordered = sorted(chosen.values())
    # Avoid joining two incompatible paths, even when they never share a frame.
    run = [frames[lo][0], *ordered, frames[hi][0]]
    if any(hypot(v[1] - u[1], v[2] - u[2]) > 139 * (v[0] - u[0]) for u, v in pairwise(run)):
        return []
    return ordered


class MotionGap:
    """Bound memory to three frames while decoding an existing contrast search."""

    def __init__(self, width, height):
        self.width = round(HEIGHT * width / height)
        self.images = []
        self.back = None
        self.frames = {}
        self.times = []
        self.cut = False

    def add(self, t, image):
        self.times.append(t)
        if self.cut:
            return
        scaled = cv2.resize(image, (self.width, HEIGHT), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(scaled, cv2.COLOR_BGR2GRAY)
        if self.images:
            forward = _motion(self.images[-1], gray)
            # A failed registration can be a hard cut. Check the background.
            if forward is None and cv2.mean(cv2.absdiff(gray, self.images[-1]))[0] > 28:
                self.cut = True
                return
            if len(self.images) == 2:
                inv = None if forward is None else cv2.invertAffineTransform(forward)
                peaks = _features(*self.images, gray, self.back, inv)
                i = len(self.times) - 2
                self.frames[i] = [(i, *p) for p in peaks]
                self.images.pop(0)
            self.back = forward
        self.images.append(gray)

    def points(self, chunk):
        if self.cut or len(self.times) < 4:
            return []
        end = len(self.times) - 1
        left, right = chunk[2][0], chunk[3][0]
        step = (right - left) / end
        if (
            not 0 < step
            or abs(left - self.times[0]) > 0.45 * step
            or abs(right - self.times[-1]) > 0.45 * step
        ):
            return []
        for t, x, y, _ in chunk:
            i = round((t - left) / step)
            if -2 <= i <= end + 2 and (i <= 0 or i >= end):
                self.frames[i] = [(i, x * self.width, y * HEIGHT, 1.0)]
        return [
            [round(self.times[i], 5), round(x / self.width, 6), round(y / HEIGHT, 6), q]
            for i, x, y, q in _pick(self.frames, 0, end)
        ]
