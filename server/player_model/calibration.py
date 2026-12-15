"""Choose a supported court and a sharp, unobstructed set of player markers."""

from dataclasses import dataclass, replace
from functools import partial

import cv2
import numpy as np

from .. import vision
from ..letterbox import active_bounds
from ..video import open_video
from .camera import homography
from .court import SHORT
from .distant import far_end, smaller_end
from .fixed_grid import choose_reference, locate
from .linefit import fit_courts, refine_net
from .net_check import Sample, _stationary, review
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


def _view(at, frame, found, retries=None, padded=None, samples=None):
    found = [p for p in found if p.score > 0.26 and 0.01 < p.foot[0] < 0.99 and p.foot[1] < 0.99]
    if len(found) < 2 and (samples is None or not vision.experimental()):
        return None
    dx, dy, right, bottom = active_bounds(frame)
    if not dx and not dy:
        return _fit(at, frame, found, retries, samples)
    if padded is not None and len(found) >= 2:
        # Keep detections, never decoded video, for an independent second fit.
        padded.append((at, found))
    # Black borders skew the centre/size tests and add spurious baselines.
    # Fit the playable image, then return every result in source coordinates.
    height, width = frame.shape[:2]
    offset = np.array([dx / width, dy / height])
    active = frame[dy:bottom, dx:right]
    scale = np.array([(right - dx) / width, (bottom - dy) / height])
    local = [
        replace(p, foot=(p.foot - offset) / scale, box=((p.box.reshape(2, 2) - offset) / scale).ravel())
        for p in found
    ]
    retry = [] if retries is not None else None
    view = _fit(at, active, local, retry, samples, (offset, scale))
    if retry:
        for _, _, corners, _ in retry:
            corners = corners * scale + offset
            region = far_end(frame.shape, corners, found)
            if region:
                retries.append((at, region, corners, found))
    if view is not None:
        original = {id(q): p for q, p in zip(local, found, strict=True)}
        view.markers = [original[id(p)] for p in view.markers]
        view.corners = view.corners * scale + offset
        view.shape = view.shape * scale + offset
    return view


def _fit(at, frame, found, retries, samples=None, region=None):
    size = np.array(frame.shape[:2][::-1])
    scaled = np.rint(size * 960 / max(size)).astype(int)
    if min(scaled) < 96:
        return None
    image = cv2.resize(frame, tuple(scaled))
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    if len(found) < 2:
        if samples is not None:
            # Empty frames can show paint otherwise obscured by the players.
            offset, scale = region or (np.zeros(2), np.ones(2))
            samples.append(Sample(at, gray, None, found, offset, scale, complete=True))
        return
    segments = cv2.createLineSegmentDetector(1).detect(gray)[0]
    if segments is None:
        return None
    sample = None
    if samples is not None:
        offset, scale = region or (np.zeros(2), np.ones(2))
        sample = Sample(at, gray, segments, found, offset, scale)
        samples.append(sample)
    for full_frame in (True, False):
        try:
            proposals = fit_courts(image, gray, segments, found, full_frame=full_frame)
            if sample:
                sample.options.extend(c for c, _ in proposals)
                sample.complete = not full_frame
            best = _rank(proposals, found)
            if full_frame and retries is not None and proposals and best is None:
                # The strongest complete grid may be correct even though
                # only one end has players large enough for the pose model.
                corners = max(proposals, key=lambda p: p[1])[0]
                region = far_end(frame.shape, corners, found)
                if region:
                    retries.append((at, region, corners, found))
        except (ValueError, np.linalg.LinAlgError):
            continue
        if best is not None:
            break
    else:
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
    sharpness = cv2.Laplacian(gray if full_frame else gray[len(gray) // 3 :], cv2.CV_32F).var()
    return _View(at, corners, selected, score, shape, sharpness)


def _rank(proposals, found):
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
    return best


def _choose(views):
    # One plausible-looking grid in one frame is insufficient. Verify the
    # service boxes from multiple independent times, allowing camera movement.
    views = [view for view in views if view is not None]
    if len(views) < 2:
        return None
    shapes = np.stack([view.shape for view in views])
    centers = shapes[:, -1:]
    centered = shapes - centers
    distance = np.linalg.norm(centered[:, None] - centered, axis=-1).mean(2)
    # Nearly side-on baselines can exchange order after a tiny camera roll.
    # A half turn swaps opposite service boxes and keeps the centre fixed.
    reverse = centered[:, [3, 2, 1, 0, 4]]
    distance = np.minimum(distance, np.linalg.norm(centered[:, None] - reverse, axis=-1).mean(2))
    distance += 0.2 * np.linalg.norm(centers[:, None] - centers, axis=-1)[:, :, 0]
    counts = np.array([len(view.markers) for view in views])
    support = ((distance < 0.09) & (counts[:, None] == counts)).sum(1) - 1
    if support.max() < 1:
        return None
    sharp = np.array([v.sharpness for v in views])
    sharpness = np.minimum(1, sharp / max(1, np.percentile(sharp, 80)))
    scores = np.array([v.score for v in views]) + 0.75 * sharpness + np.exp(-distance / 0.055).mean(1) * 2.5
    valid = (support >= max(1, support.max() // 2)) & (sharpness > 0.28)
    if not valid.any():
        return None
    if (valid & (counts == 4)).any():
        valid &= counts == 4
    view = views[np.where(valid, scores, -np.inf).argmax()]
    return {
        "at": view.at,
        "corners": view.corners.round(6).tolist(),
        "players": [p.foot.round(6).tolist() for p in view.markers],
        "boxes": [p.box.clip(0, 1).round(6).tolist() for p in view.markers],
    }


def _recheck_end(video, fps, session, retries, update, *, cropped=True):
    """Retry only measured full grids. Never promote a lone crop to doubles."""
    if len(retries) < 2:
        return
    views = []
    for at, region, corners, found in retries:
        update()
        video.set(cv2.CAP_PROP_POS_FRAMES, round(at * fps))
        ok, image = video.read()
        if not ok:
            continue
        close = people(session, region.crop(image))
        merged = region.merge(image.shape, found, close)
        try:
            expected = _markers(homography(corners), merged)
            if expected is None or len(expected[0]) != 4:
                continue
            view = _view(at, image, merged) if cropped else _fit(at, image, merged, None)
        except (ValueError, np.linalg.LinAlgError):
            continue
        # A nearby court or a rotated grid may include the umpire.
        if (
            view
            and len(view.markers) == 4
            and all(a is b for a, b in zip(view.markers, expected[0], strict=True))
        ):
            views.append(view)
    return _choose(views)


def _recheck_padded(video, fps, session, padded, update):
    """Retry the original scale when cropping hid low-contrast or clipped lines.

    Reuse measured poses and require agreement between distinct frames at
    this scale. Two fits of the same instant are never two votes.
    """
    if len(padded) < 2:
        return
    views, retries = [], []
    for at, found in padded:
        update()
        video.set(cv2.CAP_PROP_POS_FRAMES, round(at * fps))
        ok, image = video.read()
        if not ok:
            continue
        try:
            views.append(_fit(at, image, found, retries))
        except (ValueError, np.linalg.LinAlgError):
            continue
    result = _choose(views)
    if result and len(result["players"]) == 4:
        return result
    return _recheck_end(video, fps, session, retries, update, cropped=False) or result


def _central_view(at, frame, session, scale=2 / 3):
    """Retry a wide hall with less of the neighbouring courts. Reproject
    all measurements to the original image, including marker boxes.
    """
    h, w = frame.shape[:2]
    dx = round((1 - scale) * w / 2)
    if w < h or dx < 1:
        return None
    crop = frame[:, dx : w - dx]
    found = people(session, crop)
    view = _view(at, crop, found)
    if view is None:
        return None
    ratio = (w - 2 * dx) / w
    offset = dx / w
    for p in view.markers:
        p.foot[0] = p.foot[0] * ratio + offset
        p.box[::2] = p.box[::2] * ratio + offset
    view.corners[:, 0] = view.corners[:, 0] * ratio + offset
    view.shape[:, 0] = view.shape[:, 0] * ratio + offset
    return view


def _fixed_camera(video, fps, session, samples, update):
    group = _stationary(samples)
    if not group:
        return
    update()
    corners = locate(group)
    if corners is None:
        return
    choice = choose_reference(group, corners, _markers)
    if choice:
        return choice
    # The floor alone cannot identify the players. Re-read the smaller end
    # at source resolution and require the same two independent observations.
    checked = []
    for s in group:
        if not any(p.score >= 0.39 for p in s.people):
            continue
        update()
        video.set(cv2.CAP_PROP_POS_FRAMES, round(s.at * fps))
        ok, frame = video.read()
        if not ok:
            continue
        size = np.array(frame.shape[:2][::-1])
        x, y = np.rint(s.offset * size).astype(int)
        right, bottom = np.rint((s.offset + s.scale) * size).astype(int)
        active = frame[y:bottom, x:right]
        crop = smaller_end(active.shape, corners)
        if not crop:
            return
        found = crop.merge(active.shape, s.people, people(session, crop.crop(active)))
        checked.append(replace(s, people=found))
    return choose_reference(checked, corners, _markers)


def calibrate(path: str, progress) -> dict | None:
    """Return markers on a measured reference frame, or None without consensus."""
    progress(0.0)
    video = open_video(path)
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
        elif seconds >= 15:
            # Tournament cameras often keep recording an empty court after
            # match point. Retry the opening at a higher cadence, still
            # requiring the same multi-frame consensus.
            windows.append((0.0, min(24.0, seconds / 3)))
        session = model(progress)
        views = []
        sampled = set()
        occupied = []
        retries = []
        padded = []
        windows_to_retry = []
        for index, (start, end) in enumerate(windows):
            samples = []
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
                    if len(found) >= 4 and frame.shape[1] > frame.shape[0]:
                        occupied.append((len(found), at, frame_index))
                    progress(0.85 * (base + weight * (i + 0.5) / len(ticks)))
                    try:
                        view = _view(at, frame, found, retries, padded, samples)
                    except (ValueError, np.linalg.LinAlgError):
                        # A single degenerate projection cannot invalidate other times.
                        view = None
                    if view is not None:
                        views.append(view)
                progress(0.85 * (base + weight * (i + 1) / len(ticks)))
            result = _choose(views)
            try:
                result = review(result, [s for s in samples if len(s.people) >= 2], _markers)
            except (ValueError, np.linalg.LinAlgError):
                # An optional check must not discard an otherwise valid fit.
                pass
            if not result or len(result["players"]) == 2:
                at_progress = 0.85 * (base + weight)
                result = _recheck_end(video, fps, session, retries, partial(progress, at_progress)) or result
                retries.clear()
            if result is not None:
                progress(1.0)
                return result
            if vision.experimental():
                windows_to_retry.append(samples)
        result = _recheck_padded(video, fps, session, padded, partial(progress, 0.85))
        if result is not None:
            progress(1.0)
            return result
        for samples in windows_to_retry:
            try:
                result = _fixed_camera(video, fps, session, samples, partial(progress, 0.85))
            except (ValueError, np.linalg.LinAlgError):
                continue
            if result is not None:
                progress(1.0)
                return result
        # At a wide angle, nearby courts dominate the line shortlist.
        # Retry only previously occupied frames. Keep independent votes.
        focused = []
        picked = sorted(occupied, key=lambda x: -x[0])[:12]
        for j, (_, at, k) in enumerate(picked):
            progress(0.85 + 0.15 * j / len(picked))
            video.set(cv2.CAP_PROP_POS_FRAMES, k)
            ok, frame = video.read()
            if ok:
                try:
                    candidate = _central_view(at, frame, session)
                except (ValueError, np.linalg.LinAlgError):
                    continue
                if candidate is not None and len(candidate.markers) == 4:
                    focused.append(candidate)
        progress(1.0)
        return _choose(focused)
    finally:
        video.release()
