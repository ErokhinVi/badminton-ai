"""Subpixel observations for low-contrast passages between two detector tracks.

A pale shuttle crossing a light wall can be smaller than one model pixel.
Only consider moving, isolated highlights in the source image. Both evidence
at the edge of an existing track and a run of consistent positions are
required. Do not treat these points as new hits or add synthetic samples.
"""

from bisect import bisect_left
from itertools import pairwise
from math import hypot, isfinite

import cv2

from .motion import MotionGap
from .video import open_video


def highlights(gray, x, y):
    """Small light patches with little local texture, in source pixels."""
    if min(gray.shape) < 22:
        return []
    diff = cv2.subtract(cv2.GaussianBlur(gray, (3, 3), 0), cv2.GaussianBlur(gray, (17, 17), 0))
    _, _, boxes, centers = cv2.connectedComponentsWithStats(cv2.inRange(diff, 6, 255))
    result = []
    for i, (l, k, w, h, count) in enumerate(boxes[1:].tolist(), 1):
        if 125 < count <= 220 and max(w, h) <= 23:
            # At impact a bright shuttle can touch the outline of the racket.
            _, peak, _, at = cv2.minMaxLoc(gray[k : k + h, l : l + w])
            if 180 < peak < 247 and diff[k + at[1], l + at[0]] > 17:
                result.append((x + l + at[0], y + k + at[1], 0.54))
            continue
        if not (6 <= count <= 125 and 2 <= min(w, h) and max(w, h) <= 21 and max(w, h) < 6 * min(w, h)):
            continue
        if l < 5 or k < 5 or l + w + 5 >= gray.shape[1] or k + h + 5 >= gray.shape[0]:
            continue
        patch = gray[k : k + h, l : l + w]
        hi = int(patch.max())
        if hi < 157 or hi >= 252:
            continue
        around = gray[k - 5 : k + h + 5, l - 5 : l + w + 5]
        contrast = hi - float(around.mean())
        if not 8 < contrast < 92 or hi - int(around.min()) > 120:
            continue
        px, py = centers[i]
        result.append((x + px, y + py, min(0.82, 0.31 + contrast / 75)))
    return result


def _step(a, b):
    dt = b[0] - a[0]
    return (b[1] - a[1]) / dt, (b[2] - a[2]) / dt


def _walk(frames, seed, step):
    """Extrapolation only selects candidates, never positions for display."""
    left, edge = seed
    dt = abs(edge[0] - left[0])
    if not 0 < dt < 0.145:
        return []
    path = [left, edge]
    initial = _step(left, edge)
    for t, marks in frames:
        last = path[-1]
        delta = t - last[0]
        if abs(delta) > step * 2.15:
            break
        if abs(delta) < step * 0.65 or not marks:
            continue
        vx, vy = _step(path[-2], last)
        if len(path) > 2:
            ox, oy = _step(path[-3], last)
            vx, vy = 0.54 * vx + 0.46 * ox, 0.54 * vy + 0.46 * oy
        x, y = last[1] + delta * vx, last[2] + delta * vy
        error, px, py, q = min((hypot(px - x, py - y), px, py, q) for px, py, q in marks)
        limit = (9.4 if len(path) == 2 else 6.8 if len(path) == 3 else 4.65) + 0.17 * hypot(vx, vy) * step
        if error <= limit * (abs(delta) / step) ** 0.55:
            path.append((t, px, py, q))
    seq = path[2:]
    if len(seq) < 5:
        return []
    dx, dy = seq[-1][1] - edge[1], seq[-1][2] - edge[2]
    dist = hypot(dx, dy)
    sign = 1 if edge[0] > left[0] else -1
    if dist < 23 or dist / (len(seq) + 1) < 2.5 or (initial[0] * dx + initial[1] * dy) * sign <= 0:
        return []
    if sum(p[3] for p in seq) < len(seq) * 0.44:
        return []
    return seq


def _extended(frames, seed, step):
    path = _walk(frames, seed, step)
    if not path:
        return []
    # The trajectory can reverse at a racket. Follow a return only if the
    # first two measurements stay close to the observed turning point and
    # the subsequent flight is smooth for at least a fifth of a second.
    if len(path) > 5 and path[-1][3] < 0.50 and path[-2][3] >= 0.52:
        path.pop()
    edge = path[-1]
    direction = 1 if edge[0] > seed[-1][0] else -1
    rest = [(t, marks) for t, marks in frames if direction * (t - edge[0]) > 0.6 * step]
    if len(rest) < 7:
        return path
    candidates = []
    for j, (t, marks) in enumerate(rest[:2]):
        for x, y, q in marks:
            d = hypot(edge[1] - x, edge[2] - y)
            if not 1 <= d <= 18 * (j + 1) or q < 0.48:
                continue
            start = (t, x, y, q)
            for x1, y1, q1 in rest[j + 1][1]:
                if not 2.6 <= hypot(x - x1, y - y1) <= 23 or q1 < 0.45:
                    continue
                second = (rest[j + 1][0], x1, y1, q1)
                leg = _walk(rest[j + 2 :], (start, second), step)
                if len(leg) >= 5 and sum(p[3] for p in leg) > 0.55 * len(leg):
                    candidates.append([start, second, *leg])
    if candidates:
        path.extend(max(candidates, key=lambda leg: (len(leg), sum(p[3] for p in leg))))
    return path


def _slow(a, b):
    return (
        0.2 < b[0] - a[0] <= 1.45
        and max(a[3], b[3]) >= 0.45
        and min(a[2], b[2]) <= 0.55
        and max(a[2], b[2]) >= 0.09
    )


def _fast(a, b):
    span = b[0] - a[0]
    travel = abs(a[1] - b[1])
    if span < 0.159:
        # Even two missed frames can interrupt a fast smash. Only search
        # large displacements between reliable observations above the floor.
        return span >= 0.096 and travel >= 0.135 and min(a[3], b[3]) >= 0.35 and max(a[2], b[2]) < 0.62
    return span <= 1.87 and (span >= 0.7 or travel >= 0.038)


def _runs(points, spans, views, side_view=False):
    times = [p[0] for p in points]
    for start, end in spans:
        left = bisect_left(times, start)
        right = bisect_left(times, end)
        for i in range(left + 2, right - 3):
            a, b = points[i], points[i + 1]
            if not (_slow(a, b) or side_view and _fast(a, b)):
                continue
            if any(a[0] < cut <= b[0] for t1, t2, _ in views for cut in (t1, t2)):
                continue
            yield points[i - 2 : i + 4]


def _gap(reader, chunk, w, h, fps, step, side_view):
    def pixels(p):
        return (p[0], p[1] * w, p[2] * h, p[3])

    prev, _, a, b, _, following = map(pixels, chunk)
    start, stop = round(a[0] * fps), round(b[0] * fps)
    left, right = chunk[2:4]
    slow = _slow(left, right) and stop - start >= 6 * step
    # In a side view a fast shot can move hundreds of pixels between
    # exposures. Compare the same frames, including both known ends.
    motion = None
    if side_view and _fast(left, right) and (stop - start) % step == 0:
        motion = MotionGap(w, h)
    if not slow and not motion:
        return []
    margin = min(360, round((b[0] - a[0]) * h * 0.4))
    x1, x2 = max(0, round(min(a[1], b[1])) - margin), min(w, round(max(a[1], b[1])) + margin)
    y1, y2 = max(0, round(min(a[2], b[2])) - margin), min(h, round(max(a[2], b[2])) + margin)
    first, last = (start, stop + 1) if motion else (start + step, stop)
    reader.set(cv2.CAP_PROP_POS_FRAMES, first)
    frames = []
    for j in range(first, last):
        if not reader.grab():
            return []
        if (j - first) % step:
            continue
        ok, img = reader.retrieve()
        stamp = reader.get(cv2.CAP_PROP_POS_MSEC) / 1000
        if not ok or not isfinite(stamp) or abs(stamp - j / fps) > 0.45 / fps:
            return []
        if motion:
            motion.add(stamp, img)
            if motion.cut:
                return []
        if slow and start < j < stop:
            g = cv2.cvtColor(img[y1:y2, x1:x2], cv2.COLOR_BGR2GRAY)
            frames.append((stamp, highlights(g, x1, y1)))
    samples = {}
    if frames:
        for trace in (
            _extended(frames, [prev, a], step / fps),
            _extended(frames[::-1], [following, b], step / fps),
        ):
            for t, x, y, q in trace:
                p = [round(t, 5), round(float(x) / w, 6), round(float(y) / h, 6), round(q, 4)]
                if a[0] < p[0] < b[0]:
                    samples[p[0]] = p
    if motion:
        recovered = motion.points(chunk)
        # MotionGap already checks each step in height-normalized pixels.
        # The slow search's speed cap would discard a measured fast return.
        if not samples:
            return recovered
        # A conflicting return can be a shuttle on the neighbouring court.
        if all(
            p[0] not in samples
            or hypot((p[1] - samples[p[0]][1]) * w, (p[2] - samples[p[0]][2]) * h) < h * 0.014
            for p in recovered
        ):
            for p in recovered:
                samples.setdefault(p[0], p)
    path_pts = sorted(samples.values())
    if any(
        hypot((u[1] - v[1]) * w, (u[2] - v[2]) * h) > 2.8 * w * (v[0] - u[0])
        for u, v in pairwise([left, *path_pts, right])
    ):
        return []
    return path_pts


def recover_contrast(path, points, spans, views, progress, *, side_view=False):
    chunks = list(_runs(points, spans, views, side_view))
    if not chunks:
        return []
    reader = open_video(path)
    out = []
    try:
        w = round(reader.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = round(reader.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = reader.get(cv2.CAP_PROP_FPS)
        if not reader.isOpened() or min(w, h) < 480 or not isfinite(fps) or not 23 <= fps <= 61:
            return []
        step = max(1, round(fps / 30))
        side_view = side_view and 0.5 <= w / h <= 2.2
        for number, chunk in enumerate(chunks):
            if number % 2 == 0:
                progress(number / len(chunks))
            out.extend(_gap(reader, chunk, w, h, fps, step, side_view))
    finally:
        reader.release()
    return out
