"""Short serves during a phone rotation.

For a brief, otherwise untracked rotation at the end of a portrait shot, use
background motion to test whether a small bright object flies away from a
settled server and drops at the net. The fit is only used for association.
Playback gets source-frame pixels, never the extrapolated positions.
"""

from math import atan2, hypot

import cv2
import numpy as np

from .contrast import highlights
from .scoring import _part, stances, valid


def correct_camera(prev, gray):
    features = cv2.goodFeaturesToTrack(prev, 140, 0.012, 9)
    if features is None or len(features) < 12:
        return None
    optical, status, _ = cv2.calcOpticalFlowPyrLK(prev, gray, features, None, winSize=(23, 23), maxLevel=3)
    if optical is None or status is None:
        return None
    ok = status[:, 0] == 1
    if ok.sum() < 10:
        return None
    transform, mask = cv2.estimateAffinePartial2D(optical[ok], features[ok], ransacReprojThreshold=3.0)
    if transform is None or mask is None or mask.sum() < max(8, 0.32 * ok.sum()):
        return None
    if not 0.90 < np.linalg.det(transform[:, :2]) < 1.10:
        return None
    return np.vstack([transform, [0, 0, 1]])


def _runs(frames, side):
    """Trace in active-image widths, allowing for an impact near the apex."""
    best = []
    for i, (t, marks) in enumerate(frames[:-9]):
        for a in marks:
            if not 0.18 < a[3] < 0.82 or a[5] < 0.58:
                continue
            for b in frames[i + 1][1]:
                dx, dy = b[1] - a[1], b[2] - a[2]
                if not (0.007 < side * dx < 0.043 and -0.035 < dy < 0.001 and b[5] > 0.52):
                    continue
                flight = [a, b]
                for stamp, candidates in frames[i + 2 :]:
                    prev, last = flight[-2:]
                    dt = stamp - last[0]
                    if dt > 0.112 or stamp - t > 1.3:
                        break
                    factor = dt / (last[0] - prev[0])
                    x = last[1] + (last[1] - prev[1]) * factor
                    y = last[2] + (last[2] - prev[2]) * factor
                    error, hit = min(((hypot(p[1] - x, p[2] - y), p) for p in candidates), default=(1, None))
                    if hit and error < 0.012 + 0.036 * dt:
                        flight.append(hit)
                if len(flight) < max(11, len(best) + 1):
                    continue
                j = min(range(len(flight)), key=lambda k: flight[k][2])
                apex, last = flight[j], flight[-1]
                if (
                    3 <= j < len(flight) - 4
                    and last[0] - t >= 0.38
                    and 0.035 < side * (apex[1] - a[1]) < 0.31
                    and 0.022 < a[2] - apex[2] < 0.19
                    and abs(last[1] - apex[1]) < 0.06
                    and last[2] - apex[2] > 0.065
                    and all(q[2] >= p[2] - 0.004 for p, q in zip(flight[j:], flight[j + 1 :]))
                    and sum(p[5] for p in flight) > 0.58 * len(flight)
                ):
                    best = flight
    return best


def _find(reader, start, end, ratio, side):
    from .letterbox import margins as _margins

    fps = reader.get(cv2.CAP_PROP_FPS)
    if not np.isfinite(fps) or not 19 <= fps <= 121:
        return []
    first = int(np.ceil(start * fps))
    reader.set(cv2.CAP_PROP_POS_FRAMES, first)
    step = max(1, round(fps / 30))
    frames = []
    last = None
    motion = np.eye(3)
    for i in range(first, int(np.ceil(end * fps))):
        if not reader.grab():
            break
        if (i - first) % step:
            continue
        ok, image = reader.retrieve()
        if not ok:
            break
        dx, dy = _margins(image)
        full = image.shape[1]
        if dy or abs(1 - 2 * dx / full - ratio) > 0.005 or full - 2 * dx < 144:
            break
        gray = cv2.cvtColor(image[:, dx : full - dx], cv2.COLOR_BGR2GRAY)
        h, w = gray.shape
        if last is not None:
            transform = correct_camera(last, gray) if last.shape == gray.shape else None
            if transform is None:
                frames = []
                motion = np.eye(3)
            else:
                motion = motion @ transform
        last = gray
        y0 = round(h * 0.25)
        marks = []
        for x, y, q in highlights(gray[y0 : round(0.62 * h)], 0, y0):
            if q < 0.46 or not 0.1 * w < x < 0.9 * w:
                continue
            u, v, _ = motion @ [x, y, 1]
            marks.append((round(i / fps, 5), u / w, v / w, x / w, y / h, q))
        frames.append((i / fps, marks))
    if len(frames) < 12 or abs(atan2(motion[1, 0], motion[0, 0])) < 0.38:
        return []
    leg = _runs(frames, side)
    return [
        [t, round(float((x - 0.5) * ratio + 0.5), 6), round(float(y), 6), round(float(q), 4)]
        for t, _, _, x, y, q in leg
    ]


def rotation_serves(path, spans, players, viewports):
    if not viewports or not players or not spans:
        return spans, []
    from .players import _video

    poses = stances(players)
    extra = []
    points = []
    for start, end, ratio in viewports:
        if ratio > 0.72 or end - start < 3 or any(a < end + 0.8 and b > end - 3 for a, b in spans):
            continue
        ready = [
            s for s in poses if 0.25 < end - s.end < 3.15 and s.quality >= 0.68 and s.end - s.start >= 0.92
        ]
        if len(ready) != 1:
            continue
        s = ready[0]
        people = [p for p in _part(players, s.start, s.end) if valid(p)]
        x = [p[2] for p in people if p[1] == s.player]
        far = [p[2] for p in people if (p[5] > 0.5) != s.near]
        if not x or not far:
            continue
        separation = np.median(far) - np.median(x)
        if abs(separation) < 0.22 * ratio:
            continue
        side = 1 if separation > 0 else -1
        with _video(path) as reader:
            leg = _find(reader, max(end - 3, s.end - 0.15), end, ratio, side)
        if not leg:
            continue
        t = leg[0][0]
        if not -0.05 < side * (leg[0][1] - np.median(x)) / ratio < 0.28:
            continue
        a, b = round(t - 0.25, 3), round(min(leg[-1][0] + 0.18, end - 0.001), 3)
        if any(c < b and d > a for c, d in spans + extra):
            continue
        extra.append((a, b))
        points.extend(leg)
    return sorted(spans + extra), points
