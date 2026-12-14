"""Recheck the service court when one end has lost its identity tracks."""

from itertools import batched

import cv2
import numpy as np

from ..video import open_video
from .camera import project
from .pose import model, people_batch


def _crop(image, projection, near):
    # Crop in court coordinates. A side-on camera can put either team on
    # the left, while an end-on camera makes the rear pair very small.
    matrix = np.array([*projection[1:], 1.0]).reshape(3, 3)
    if abs(np.linalg.det(matrix)) < 1e-8:
        return
    corners = [project(matrix, [x, y if near else 1 - y]) for y in (0.56, 0.94) for x in (0.03, 0.97)]
    if any(p is None for p in corners):
        return
    h, w = image.shape[:2]
    pts = np.array(corners) * [w, h]
    width = max(np.linalg.norm(pts[0] - pts[1]), np.linalg.norm(pts[2] - pts[3]))
    margin = max(0.10 * width, 0.045 * w)
    headroom = max(0.36 * width, 0.26 * h)
    x, y = np.clip(pts.min(axis=0) - [margin, headroom], 0, [w, h]).astype(int)
    end, bottom = np.clip(pts.max(axis=0) + [margin, margin], 0, [w, h]).astype(int)
    if end - x < 64 or bottom - y < 64:
        return
    return (
        image[y:bottom, x:end].copy(),
        np.array([x / w, y / h]),
        np.array([(end - x) / w, (bottom - y) / h]),
        np.linalg.inv(matrix),
    )


def _frames(reader, requests, fps):
    cursor = 0
    for projection, near in requests:
        k = round(projection[0] * fps)
        if k < cursor or k - cursor > fps * 2:
            if not reader.set(cv2.CAP_PROP_POS_FRAMES, k):
                continue
            cursor = round(reader.get(cv2.CAP_PROP_POS_FRAMES))
        while cursor <= k and reader.grab():
            cursor += 1
        if cursor != k + 1:
            break
        ok, image = reader.retrieve()
        if ok:
            crop = _crop(image, projection, near)
            if crop is not None:
                yield (projection[0], near, *crop)


def observe(path, requests, progress):
    """Return anonymous foot positions, never replacement player tracks."""
    if not requests:
        return []
    reader = open_video(path)
    samples = []
    try:
        fps = reader.get(cv2.CAP_PROP_FPS)
        if not fps > 0:
            return []
        session = model(progress)
        batch = 4 if "CUDAExecutionProvider" in session.get_providers() else 1
        for group in batched(_frames(reader, requests, fps), batch):
            found = people_batch(session, [frame[2] for frame in group])
            for (t, near, _, offset, scale, inverse), people in zip(group, found, strict=True):
                for person in people:
                    if person.score < 0.40:
                        continue
                    xy = person.foot * scale + offset
                    uv = project(inverse, xy)
                    if uv is None:
                        continue
                    u, v = map(float, uv)
                    if 0.02 < u < 0.98 and 0.10 < abs(v - 0.5) < 0.48 and (v > 0.5) == near:
                        samples.append([t, round(u, 5), round(v, 5), round(float(person.score), 4)])
            progress((group[-1][0] - requests[0][0][0]) / max(0.01, requests[-1][0][0] - requests[0][0][0]))
    finally:
        reader.release()
    return samples


def recover_feet(report, physical, path, progress):
    """Reuse anonymous detections, zoom into just the missing service courts."""
    from ..scoring import _part, _side, valid

    players = report.get("players", [])
    own = report.get("scoreTeam")
    projections = report.get("projections", [])
    if not own or not projections:
        return []
    windows = []
    rows = report["rallies"]
    for i, row in enumerate(rows):
        if row.get("serve") is not None:
            continue
        a, b = row["start"], row["end"]
        lower = max(a - 3.8, rows[i - 1]["end"] + 0.1 if i else 0)
        upper = min(a + 0.65, b)
        named = [p for p in _part(players, lower, upper) if valid(p)]
        side = _side(named, own)
        if side is None or side != _side(_part(players, a - 1.6, b + 0.25), own):
            continue
        windows.append((lower, upper))
    return missing_feet(report, physical, path, windows, progress)


def missing_feet(report, physical, path, windows, progress):
    """Fill one missing end only. Do not mix samples from different instants."""
    from ..scoring import _part, valid

    requests, samples = [], []
    covered_before = {p[0] for p in report.get("serviceFeet", [])}
    projections = report["projections"]
    for lower, upper in windows:
        named = [p for p in _part(report["players"], lower, upper) if valid(p) and p[0] not in covered_before]
        ends = {}
        for p in named:
            ends.setdefault(p[0], set()).add(p[5] > 0.5)
        missing = {t: not next(iter(seen)) for t, seen in ends.items() if len(seen) == 1}
        if len(missing) < 4:
            continue
        covered = set()
        for p in _part(physical, lower, upper):
            t, _, _, _, u, v, score = p
            if (
                t in missing
                and u is not None
                and v is not None
                and score >= 0.40
                and (v > 0.5) == missing[t]
                and 0.02 < u < 0.98
                and 0.10 < abs(v - 0.5) < 0.48
            ):
                samples.append([t, u, v, score])
                covered.add(t)
        if len(covered) >= 0.75 * len(missing):
            continue
        for frame in _part(projections, lower, upper):
            t = frame[0]
            if t in missing and t not in covered:
                requests.append((frame, missing[t]))
    if requests:
        samples.extend(observe(path, requests, progress))
    return sorted(samples)
