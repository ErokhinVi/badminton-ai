"""Confirm floor contact near the end of a clip from an observed rebound."""

from itertools import pairwise
from math import hypot
from statistics import median

import cv2
import numpy as np

from . import scoring
from .video import open_video


def _patches(path, t, x, y):
    """Read only the small region around the last detection at native frame rate."""
    cap = open_video(path)
    try:
        fps = cap.get(cv2.CAP_PROP_FPS)
        if not 20 <= fps <= 120:
            return
        start = round((t - 0.1) * fps)
        if start < 0 or not cap.set(cv2.CAP_PROP_POS_FRAMES, start):
            return
        for k in range(start, round((t + 0.37) * fps)):
            ok, frame = cap.read()
            if not ok:
                return
            h, w = frame.shape[:2]
            margin = round(h * 0.06)
            if margin < 16:
                return
            a, b = round(x * w) - margin, round(y * h) - margin
            if min(a, b) < 0 or a + margin * 2 > w or b + margin * 2 > h:
                return
            patch = frame[b : b + margin * 2, a : a + margin * 2]
            yield k / fps, cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY), a, b, w, h
    finally:
        cap.release()


def _bounce(patches, leg, *, dim=False):
    """Follow a moving bright object through the impact and a smaller, decelerating rebound."""
    if len(patches) < 7:
        return
    t, x, y, _ = leg[-1]
    floor, contrast = (96, 20) if dim else (120, 38)
    # A slow rebound can occupy the same pixels for half of this short
    # window. Use a lower percentile for a low-contrast shuttle.
    background = np.percentile([p[1] for p in patches], 33 if dim else 50, axis=0).astype(np.uint8)
    track = []
    for when, patch, a, b, w, h in patches:
        if when < t - 0.02:
            _, x, y, _ = min(leg, key=lambda p: abs(p[0] - when))
        elif not track or track[-1][0] < t - 0.02:
            _, x, y, _ = leg[-1]
        else:
            _, x, y = track[-1]
        moving = (patch >= floor) & (cv2.subtract(patch, background) >= contrast)
        _, _, stats, centers = cv2.connectedComponentsWithStats(moving.astype(np.uint8))
        candidates = []
        for (_, _, dx, dy, area), (cx, cy) in zip(stats[1:], centers[1:]):
            if min(dx, dy) < 0.002 * h or max(dx, dy) > 0.025 * h or not 8e-6 <= area / h**2 <= 2.8e-4:
                continue
            distance = hypot(a + cx - x * w, b + cy - y * h) / h
            if distance < 0.018:
                candidates.append((distance, float((a + cx) / w), float((b + cy) / h)))
        if not candidates:
            if track:
                break
            continue
        _, x, y = min(candidates)
        track.append((when, x, y))
    if not track:
        return
    impact = max(range(len(track)), key=lambda i: track[i][2])
    peak, x, y = track[impact]
    first = track[0]
    if abs(peak - t) > 0.12 or impact < 2 or peak - first[0] < 0.06 or y - first[2] < 0.02:
        return
    if any(v[2] <= u[2] for u, v in pairwise(track[: impact + 1])):
        return
    rebound = [p for p in track[impact:] if p[0] - peak <= 0.24]
    # A low bounce can reach the apex and start to descend again within the window.
    apex = min(range(len(rebound)), key=lambda i: rebound[i][2])
    rebound = rebound[: apex + 1]
    if len(rebound) < 4 or rebound[-1][0] - peak < 0.15:
        return
    if any(v[2] > u[2] + 0.002 for u, v in pairwise(rebound)):
        return
    down = (y - first[2]) / (peak - first[0])
    mid = rebound[len(rebound) // 2]
    up = (y - mid[2]) / (mid[0] - peak)
    late = (mid[2] - rebound[-1][2]) / (rebound[-1][0] - mid[0])
    if not 0.1 * down < up < 0.7 * down or not 0.0 <= late < 0.84 * up:
        return
    if max(hypot((u - x) * w / h, v - y) for _, u, v in rebound) > 0.05:
        return
    return peak, x, y


def inside_bounce(path, shot, frames, near, service=None):
    """Confirm a descent in the correct half, with margin for a first serve.

    A disappearing peak can project onto the opposite court while the
    shuttle is still in the air. Use the actual reversal at floor level.
    For a serve, require the diagonal box even allowing one frame of
    uncertainty in the contact time, especially around the short line.
    """
    if not path or len(shot) < 5:
        return False
    t, x, y, _ = shot[-1]
    patches = list(_patches(path, t, x, y))
    contact = _bounce(patches, shot) or _bounce(patches, shot, dim=True)
    if not contact:
        return False
    when, x, y = contact
    views = scoring._part(frames, when - 0.16, when + 0.16)
    if not views:
        return False
    positions = [(x, y)]
    if service is not None:
        dt = shot[-1][0] - shot[-5][0]
        if dt <= 0 or service.box is None:
            return False
        frame = patches[1][0] - patches[0][0]
        dx = (shot[-1][1] - shot[-5][1]) * frame / dt
        dy = (shot[-1][2] - shot[-5][2]) * frame / dt
        positions.extend([(x - dx, y - dy), (x + dx, y + dy)])
    for view in views:
        for px, py in positions:
            floor = scoring._floor(view, px, py)
            if not floor:
                return False
            u, v = floor
            if (v > 0.5) != near or not 0.035 < u < 0.965 or not 0.045 < abs(v - 0.5) < 0.465:
                return False
            if service is not None and (
                abs(u - 0.5) < 0.04
                or not 0.15 < abs(v - 0.5) < 0.44
                or (u > 0.5) == (service.box == service.near)
            ):
                return False
    return True


def wide_bounce(path, report, last):
    """An airborne shuttle can project well outside the court. Only measure at impact."""
    if not path or last.home is None or report.get("viewports"):
        return
    hits = scoring._part(report.get("events", []), last.t - 1, last.end)
    if not hits or hits[-1][1] is None:
        return
    hit, actor = hits[-1]
    shot = sorted(
        p for key in ("shuttle", "flight") for p in scoring._part(report.get(key, []), hit - 0.06, last.end)
    )
    if len(shot) < 8:
        return
    leg = shot[-7:]
    t, x, y, _ = leg[-1]
    if last.end - t > 1.15 or not 0.35 < t - hit < 2.5 or y - leg[0][2] < 0.04:
        return
    if any(b[0] - a[0] > 0.075 or b[2] <= a[2] for a, b in pairwise(leg)) or median(p[3] for p in leg) < 0.6:
        return
    frames = scoring._part(report.get("projections", []), t - 0.16, t + 0.16)
    if not frames:
        return
    location = scoring._floor(min(frames, key=lambda p: abs(p[0] - t)), x, y)
    if not location or 0.09 < location[0] < 0.91 or not -0.3 < location[0] < 1.3:
        return
    contact = min(shot, key=lambda p: abs(p[0] - hit))
    if abs(contact[0] - hit) > 0.05:
        return
    players = report.get("players", [])
    hitter = [
        p[5] > 0.5
        for p in scoring._part(players, hit - 0.16, hit + 0.16)
        if p[1] == actor
        and scoring.valid(p)
        and abs(p[2] - contact[1]) < 0.13
        and 0.025 < p[3] - contact[2] < 0.42
    ]
    if len(set(hitter)) != 1:
        return
    landing = _bounce(list(_patches(path, t, x, y)), leg)
    if not landing:
        return
    when, x, y = landing
    for frame in frames:
        pos = scoring._floor(frame, x, y)
        if not pos:
            return
        u, v = pos
        if not 0.025 < max(-u, u - 1) < 0.28 or not 0.085 < abs(v - 0.5) < 0.54 or (v > 0.5) == hitter[0]:
            return
    # Corroborate floor height on the receiving side. A soft interception
    # well above the shoes is not evidence that the shuttle went out.
    if any(
        scoring.valid(p) and (p[5] > 0.5) != hitter[0] and abs(p[3] - y) < 0.055
        for p in scoring._part(players, when - 0.23, when + 0.23)
    ):
        return hitter[0] != last.home
