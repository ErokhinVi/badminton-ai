"""An independent TrackNet pass for gaps in registered, occupied courts."""

from itertools import chain
from math import hypot
from threading import Event

import cv2
import numpy as np

from .scoring import _part
from .video import open_video, prefetch


def scan_windows(report, duration):
    """Use a full second scale only on sparse recordings. Else bound the
    work to the first service opportunities in an unresolved break.
    """
    projections = report.get("projections", [])
    if not projections or duration < 3 or report.get("viewports"):
        return [], False
    rows = report["rallies"]
    # A long game with pauses can have low average density despite clear
    # exchanges. Preserve the native scale when most points already resolve.
    sparse = not rows or (
        len(report.get("shuttle", [])) < duration * 4
        and (len(rows) < 8 or sum(r.get("win") is not None for r in rows) < 0.75 * len(rows))
    )
    if sparse:
        intervals = [(0.0, duration)]
    else:
        intervals = []
        for i, row in enumerate(rows):
            if row.get("win") is not None:
                continue
            end = row["end"]
            next_start = rows[i + 1]["start"] if i + 1 < len(rows) else duration
            if next_start - end >= 3:
                # A weak, isolated fragment can precede the actual serve.
                upper = next_start + 0.9
                if i + 1 < len(rows) and rows[i + 1]["end"] - next_start < 3:
                    upper = min(rows[i + 2]["start"] if i + 2 < len(rows) else duration, next_start + 16)
                intervals.append((max(0.0, end - 1.6), min(duration, upper, end + 36)))
                if next_start - end > 36 and i + 1 < len(rows):
                    intervals.append((next_start - 18, min(duration, next_start + 0.9)))
    windows = []
    for a, b in intervals:
        frames = _part(projections, a, b)
        if len(frames) < 8:
            continue
        a, b = max(a, frames[0][0] - 1), min(b, frames[-1][0] + 1)
        if windows and windows[-1][1] >= a:
            windows[-1] = (windows[-1][0], max(windows[-1][1], b))
        else:
            windows.append((a, b))
    return windows, sparse


def _region(frame):
    # The playable area around the service courts plus room for high clears.
    # Work in normalized frame coordinates, including in portrait video.
    matrix = np.array([*frame[1:], 1.0]).reshape(3, 3)
    pts = np.array([matrix @ [u, v, 1] for u in (0, 1) for v in (0.23, 0.77)])
    if not np.all(np.isfinite(pts)) or np.any(pts[:, 2] < 0.01):
        return None
    x, y = (pts[:, :2] / pts[:, 2:]).T
    width = min(1.0, max(0.45, (max(x) - min(x)) * 1.28))
    left = max(0.0, min(1 - width, (min(x) + max(x) - width) * 0.5))
    height = min(1.0, max(width, 0.58, max(y)))
    return float(left), float(width), float(height)


def _images(reader, fps, a, b, region, detail, *, view=None, frame=None):
    from .shuttle import HEIGHT, WIDTH

    left, width, height = region
    correct = None
    first = round(a * fps)
    if not reader.set(cv2.CAP_PROP_POS_FRAMES, first):
        return
    for k in range(first, round(fps * b)):
        ok, image = reader.read()
        if not ok:
            break
        if view is not None and k == first:
            selected = view(frame, region, image)
            if selected is None:
                return
            region, correct = selected
            left, width, height = region
        h, w = image.shape[:2]
        crop = image[: int(height * h), int(left * w) : int((left + width) * w)]
        scaled = cv2.resize(crop, (WIDTH, HEIGHT))
        if correct is not None:
            scaled = correct(scaled)
        elif detail:
            blur = cv2.GaussianBlur(scaled, (7, 7), 1.6)
            scaled = cv2.addWeighted(scaled, 2.1, blur, -0.85, 3)
        yield None, k, k / fps, cv2.cvtColor(scaled, cv2.COLOR_BGR2RGB), region


def observe(path, windows, projections, detail, progress, *, include_rear=False, view=None):
    """Decode each interval once. A view may choose a crop and a contrast
    filter from its first frame. Keep the same transform for every batch.
    """
    from .shuttle import _blocks, _flights, _segment, install, load_model

    if not windows:
        return []
    cancelled = Event()
    model = load_model(install(cancelled))
    video = open_video(path)
    measured = []
    try:
        fps = video.get(cv2.CAP_PROP_FPS)
        if not 0 < fps <= 60:
            return []
        work = sum(b - a for a, b in windows)
        done = 0.0
        for a, b in windows:
            views = _part(projections, a, b)
            frame = views[len(views) // 2] if views else None
            region = _region(frame) if frame is not None else None
            if region is not None:
                if include_rear:
                    # Include receivers behind the service boxes. Keep the
                    # centre of the registered court in the same position.
                    left, width, height = region
                    wider = min(1.0, width * 1.15)
                    left = max(0.0, min(1.0 - wider, left + (width - wider) * 0.5))
                    region = (left, wider, min(1.0, height * 1.15))

                def update(value, a=a, b=b, done=done):
                    progress((done + max(0.0, min(b - a, value * b / 0.96 - a))) / work)

                samples = _images(video, fps, a, b, region, detail, view=view, frame=frame)
                with prefetch(_blocks(samples)) as blocks:
                    frames, ts, used = _segment(
                        model, chain.from_iterable(blocks), max(1, round(fps * b)), update, cancelled
                    )
                left, width, height = used if frames and view is not None else region
                for t, x, y, q in _flights(frames, ts, None, [], cancelled):
                    measured.append([t, round(left + x * width, 6), round(y * height, 6), q])
            done += b - a
            progress(done / work)
    finally:
        video.release()
    return measured


def compatible(points, known, *, aspect=16 / 9):
    """One real observation per instant. Never splice a different flight
    through an existing one or use interpolation as contact evidence.
    """
    accepted = []
    for point in points:
        t, x, y, _ = point
        neighbors = _part(known, t - 0.08, t + 0.08)
        if any(
            abs(u - t) < 0.017 or hypot(px - x, (py - y) / aspect) > 3.1 * abs(u - t)
            for u, px, py, *_ in neighbors
        ):
            continue
        if accepted and t - accepted[-1][0] < 0.017:
            continue
        accepted.append(point)
    return accepted
