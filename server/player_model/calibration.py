"""Choose a supported court and a sharp, unobstructed set of player markers."""

from dataclasses import dataclass

import cv2
import numpy as np

from .camera import homography
from .court import SHORT
from .linefit import fit_courts, refine_net
from .pose import Person, model, people

# Compare projections inside the playable region. An extrapolated corner
# several frame heights away is very sensitive to tiny changes of camera tilt.
LANDMARKS = np.array([[x, y, 1.0] for x in [0.15, 0.85] for y in [SHORT, 1 - SHORT]] + [[0.5, 0.5, 1.0]])


@dataclass
class _View:
    at: float
    corners: np.ndarray
    markers: list[Person]
    score: float
    shape: np.ndarray
    sharpness: float


def _markers(matrix, found):
    feet = np.array([[*p.foot, 1.0] for p in found])
    floor = feet @ matrix.T
    valid = abs(floor[:, 2]) > 1e-6
    xy = floor[:, :2] / np.where(valid[:, None], floor[:, 2:], 1)
    inside = valid & ((xy > 0.01) & (xy < 0.99)).all(1)
    indices = np.flatnonzero(inside)
    if len(indices) not in (2, 4):
        return None
    # A runner on top of the net line has no reliable side in this view.
    if np.min(np.abs(xy[indices, 1] - 0.5)) < 0.005:
        return None
    ids = sorted(indices, key=lambda i: (xy[i, 1] >= 0.5, xy[i, 0]))
    far = sum(xy[i, 1] < 0.5 for i in ids)
    if far * 2 != len(ids):
        return None
    selected = [found[i] for i in ids]
    confidence = min(p.score for p in selected)
    if confidence < 0.39:
        return None
    # Prefer standing players separated from the net and from each other.
    clearance = np.minimum(abs(xy[ids, 1] - 0.5) / 0.14, 1).min()
    separation, overlap = 1.0, 0.0
    for i, p in enumerate(selected):
        for q in selected[:i]:
            distance = np.linalg.norm(p.foot - q.foot) / max(p.height, q.height)
            separation = min(separation, distance)
            # A large foreground box can obscure a distant player even when
            # IoU is low. Measure the intersection relative to the smaller box.
            intersection = np.minimum(p.box[2:], q.box[2:]) - np.maximum(p.box[:2], q.box[:2])
            smaller = min(np.prod(p.box[2:] - p.box[:2]), np.prod(q.box[2:] - q.box[:2]))
            overlap = max(overlap, np.prod(np.maximum(intersection, 0)) / max(smaller, 1e-8))
    if separation < 0.16 or overlap > 0.75:
        return None
    score = confidence + 0.45 * clearance + 0.7 * separation - 1.7 * overlap
    return selected, score


def _view(at, frame, found):
    found = [p for p in found if p.score > 0.26 and 0.01 < p.foot[0] < 0.99 and p.foot[1] < 0.99]
    if len(found) < 2:
        return None
    size = np.array(frame.shape[:2][::-1])
    scaled = np.rint(size * 960 / max(size)).astype(int)
    if min(scaled) < 96:
        return None
    image = cv2.resize(frame, tuple(scaled))
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    segments = cv2.createLineSegmentDetector(1).detect(gray)[0]
    if segments is None:
        return None
    try:
        proposals = fit_courts(image, gray, segments, found)
    except np.linalg.LinAlgError:
        # A degenerate arrangement of lines in one frame should not prevent
        # the remaining frames from being checked.
        return None
    if not proposals:
        return None
    best = None
    strongest = max(score for _, score in proposals)
    for corners, quality in proposals:
        if quality < strongest - 0.7:
            continue
        try:
            matrix = homography(corners)
        except ValueError:
            continue
        markers = _markers(matrix, found)
        if markers is None:
            continue
        selected, score = markers
        score += quality + 0.25 * len(selected)
        if best is not None and best[0] >= score:
            continue
        best = score, corners, selected
    if best is None:
        return None
    score, corners, selected = best
    correction = refine_net(gray, segments, corners)
    if correction is not None:
        verified = _markers(homography(correction), found)
        if (
            verified
            and len(verified[0]) == len(selected)
            and all(a is b for a, b in zip(selected, verified[0]))
        ):
            corners = correction
    landmarks = LANDMARKS @ np.linalg.inv(homography(corners)).T
    shape = landmarks[:, :2] / landmarks[:, 2:]
    sharpness = cv2.Laplacian(gray[len(gray) // 3 :], cv2.CV_32F).var()
    return _View(at, corners, selected, score, shape, sharpness)


def _choose(views):
    # One plausible-looking grid in one frame is insufficient. Verify the
    # service boxes from multiple independent times, allowing camera movement.
    views = [view for view in views if view is not None]
    doubles = [view for view in views if len(view.markers) == 4]
    if doubles:
        views = doubles
    if len(views) < 2:
        return None
    shapes = np.stack([view.shape for view in views])
    centers = shapes[:, -1:]
    centered = shapes - centers
    distance = np.linalg.norm(centered[:, None] - centered, axis=-1).mean(2)
    distance += 0.2 * np.linalg.norm(centers[:, None] - centers, axis=-1)[:, :, 0]
    support = (distance < 0.09).sum(1) - 1
    if support.max() < 1:
        return None
    sharp = np.array([v.sharpness for v in views])
    sharpness = np.minimum(1, sharp / max(1, np.percentile(sharp, 80)))
    scores = np.array([v.score for v in views]) + 0.75 * sharpness + np.exp(-distance / 0.055).mean(1) * 2.5
    valid = (support >= max(1, support.max() // 2)) & (sharpness > 0.28)
    if not valid.any():
        return None
    view = views[np.where(valid, scores, -np.inf).argmax()]
    return {
        "at": view.at,
        "corners": view.corners.round(6).tolist(),
        "players": [p.foot.round(6).tolist() for p in view.markers],
        "boxes": [p.box.clip(0, 1).round(6).tolist() for p in view.markers],
    }


def calibrate(path: str, progress) -> dict | None:
    """Return markers on a measured reference frame, or None without consensus."""
    progress(0.0)
    video = cv2.VideoCapture(path)
    try:
        fps, count = video.get(cv2.CAP_PROP_FPS), video.get(cv2.CAP_PROP_FRAME_COUNT)
        if not (np.isfinite(fps) and np.isfinite(count) and fps > 0 and count >= 2):
            return None
        seconds = (count - 1) / fps
        early = min(225.0, seconds)
        # Prefer an early rally, before teams change ends. Search the rest only
        # on failure: a long warm-up or a blocked lens can hide the court.
        windows = [(0.0, early)]
        if seconds > early + 1:
            windows.append((early, seconds))
        session = model(progress)
        views = []
        sampled = set()
        for index, (start, end) in enumerate(windows):
            ticks = np.unique(np.rint((start + np.linspace(0.03, 0.94, 14) * (end - start)) * 30).astype(int))
            base, weight = (0.75, 0.25) if index else (0.0, 0.75 if len(windows) > 1 else 1.0)
            for i, tick in enumerate(ticks):
                at = int(tick) / 30
                frame_index = round(at * fps)
                if frame_index in sampled or frame_index >= count:
                    continue
                sampled.add(frame_index)
                video.set(cv2.CAP_PROP_POS_FRAMES, frame_index)
                ok, frame = video.read()
                if ok:
                    found = people(session, frame)
                    progress(base + weight * (i + 0.5) / len(ticks))
                    try:
                        view = _view(at, frame, found)
                    except (ValueError, np.linalg.LinAlgError):
                        # A single degenerate projection cannot invalidate other times.
                        view = None
                    if view is not None:
                        views.append(view)
                progress(base + weight * (i + 1) / len(ticks))
            result = _choose(views)
            if result is not None:
                progress(1.0)
                return result
        progress(1.0)
        return None
    finally:
        video.release()
