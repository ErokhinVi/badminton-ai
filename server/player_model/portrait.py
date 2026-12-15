"""Reacquire a measured court when a phone recording switches orientation.

Mixed clips have a portrait section in the middle of a wide coded frame.
Register the active image to a nearby measured wide frame, never to the bars
or by integrating optical flow through the rotation. All stored coordinates
remain relative to the original video.
"""

from collections import defaultdict
from functools import partial

import cv2
import numpy as np

from .camera import UNIT
from .net_check import registered_floor
from .pose import model, people


def features(frame):
    h, w = frame.shape[:2]
    scale = min(1.0, 1440 / max(w, h))
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    if scale < 1:
        gray = cv2.resize(gray, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
    h, w = gray.shape
    points, desc = cv2.SIFT_create(nfeatures=1700, contrastThreshold=0.023).detectAndCompute(gray, None)
    return np.float32([p.pt for p in points]) / [w, h] if points else np.empty((0, 2)), desc


def _nearest(query, reference, device):
    """Two nearest SIFT descriptors. Ordinary SIFT stores integer bins in float32."""
    import torch

    first = torch.as_tensor(query, device=device)
    second = torch.as_tensor(reference, device=device)
    # Row-wise squared Euclidean distances. Reuse the matrix in place.
    distances = first @ second.T
    distances.mul_(-2).add_((first * first).sum(1, keepdim=True)).add_((second * second).sum(1))
    costs, order = distances.topk(2, largest=False)
    # Keep the ratio test in the same precision as OpenCV's DMatch.distance.
    values = costs.clamp_min_(0).sqrt_().cpu().numpy().astype(np.float64)
    keep = np.flatnonzero(values[:, 0] < 0.79 * values[:, 1])
    return keep, order[:, 0].cpu().numpy()[keep]


def _matches(query, reference):
    """Use the tracker's existing CUDA session for large registrations only."""
    # The upper bound keeps scratch space below 16 MiB per matrix. Skip
    # device initialization when invoked by a standalone calibration tool.
    if 256**2 <= len(query) * len(reference) <= 2048**2:
        import torch

        if torch.cuda.is_initialized():
            try:
                return _nearest(query, reference, "cuda")
            except torch.cuda.OutOfMemoryError:
                pass
    matches = cv2.BFMatcher().knnMatch(query, reference, k=2)
    kept = [(a.queryIdx, a.trainIdx) for a, b in matches if a.distance < 0.79 * b.distance]
    return np.asarray(kept, dtype=np.intp).reshape(-1, 2).T


def align(anchor, active):
    """Match fixed scene detail and require evidence below the horizon."""
    p, f = anchor
    q, g = active
    if f is None or g is None or min(len(f), len(g)) < 20:
        return None
    moving, fixed = _matches(g, f)
    if len(moving) < 20:
        return None
    source = q[moving]
    dest = p[fixed]
    transform, mask = cv2.findHomography(source, dest, cv2.RANSAC, 0.0045)
    if transform is None or mask is None or mask.sum() < max(20, len(moving) * 0.28):
        return None
    marks = source[mask.reshape(-1) > 0]
    floor = marks[marks[:, 1] > 0.47]
    if len(floor) < 3 or np.ptp(floor[:, 0]) < 0.16 or np.any(np.ptp(marks, axis=0) < [0.42, 0.28]):
        return None
    # Reject reflections, degenerate fits to a single wall and extrapolated
    # poles. A person in the foreground may temporarily hide the entire court.
    patch = cv2.perspectiveTransform(UNIT[None], transform)[0]
    if not np.isfinite(patch).all() or not cv2.isContourConvex(patch):
        return None
    area = cv2.contourArea(patch, oriented=True)
    if not 0.15 < area < 3.2 or np.max(np.abs(patch - UNIT)) > 1.55:
        return None
    return transform


def full_frame(found, scale, offset):
    for p in found:
        p.foot = p.foot * scale + offset
        p.box = (p.box.reshape(2, 2) * scale + offset).ravel()
        p.wrists = [(xy * scale + offset).round(5).tolist() for xy in p.wrists]
    return found


def nearest_anchor(start, end, rows, projections, size):
    by_time = defaultdict(list)
    for p in rows:
        t = p[0]
        if p[4] is not None and p[6] >= 0.35 and (0.25 <= start - t < 10 or 0.25 <= t - end < 10):
            by_time[t].append(p)
    candidates = []
    for frame in projections:
        t = frame[0]
        group = by_time.get(t, [])
        if len(group) == size and len({p[1] for p in group}) == size:
            # Avoid the first blurred frames of a rotation. Prefer an
            # unobstructed view once the phone has had time to settle.
            gap = min(abs(t - end), abs(t - start))
            penalty = abs(5 - gap) * 0.1 + (1 - min(p[6] for p in group))
            candidates.append((penalty, frame, sorted(group, key=lambda p: p[1])))
    return min(candidates, default=None)


def missing_intervals(rows, shuttle, viewports):
    """Retry a pan only between consistent ends and with visible play evidence."""
    from bisect import bisect_left, bisect_right
    from itertools import pairwise
    from statistics import median

    def times(data, t):
        return bisect_left(data, t, key=lambda p: p[0])

    def side(start, end):
        teams = defaultdict(list)
        for t, i, _, _, x, y, q in rows[times(rows, start) : times(rows, end)]:
            if x is not None and y is not None and q >= 0.35 and i >= 0:
                teams[i].append(y)
        return {i: median(values) > 0.5 for i, values in teams.items() if len(values) >= 3}

    for prev, nxt in pairwise(rows):
        a, b = prev[0], nxt[0]
        if not 1.6 <= b - a <= 60 or any(a < end and b > start for start, end, _ in viewports):
            continue
        if times(shuttle, b) - bisect_right(shuttle, a, key=lambda p: p[0]) < 5:
            continue
        before = side(a - 5, a + 0.01)
        after = side(b, b + 5)
        stable = set(before) & set(after)
        if len({before[i] for i in stable}) < 2 or any(before[i] != after[i] for i in stable):
            continue
        yield a + 0.002, b - 0.002, 1.0


def _registered(samples, cuts, register):
    """Probe an unregistered cutaway at lower frequency after a failed match.

    A pair of independently detected cuts must bound the insert. Check every
    frame on a pan, a phone rotation, at the edges, and while registered.
    Revisit the short deferred batch if the next probe matches or the view
    changes again. Limit retained pixels on 4K footage.
    """
    from bisect import bisect_right

    previous = None
    pending = []
    size = 0

    def scan():
        for t, frame, dx in pending:
            transform = register(frame, dx)
            if transform is not None:
                yield t, frame, dx, transform
        pending.clear()

    for t, frame, dx in samples:
        j = bisect_right(cuts, t)
        interior = 0 < j < len(cuts) and t - cuts[j - 1] > 0.22 and cuts[j] - t > 0.22
        if (
            interior
            and previous is not None
            and j == previous[0]
            and t - previous[1] < 0.62
            and size + frame.nbytes <= 24 * 1024**2
        ):
            pending.append((t, frame, dx))
            size += frame.nbytes
            continue
        transform = register(frame, dx)
        if transform is not None or previous is None or j != previous[0]:
            yield from scan()
        else:
            pending.clear()
        size = 0
        if transform is None:
            previous = (j, t)
        else:
            previous = None
            yield t, frame, dx, transform
    yield from scan()


def _pictures(reader, first, stop, step, fps, ratio, existing, progress):
    from ..letterbox import margins as _margins

    reader.set(cv2.CAP_PROP_POS_FRAMES, first)
    for i in range(first, stop):
        if not reader.grab():
            break
        if i % step:
            continue
        t = round(i / fps, 4)
        if t in existing:
            continue
        if i % (step * 8) == 0:
            progress(t)
        ok, image = reader.retrieve()
        if not ok:
            continue
        w = image.shape[1]
        dx, dy = _margins(image)
        if dy or abs(1 - 2 * dx / w - ratio) > 0.005 or w - 2 * dx < 96:
            continue
        yield t, image, dx


def _match_frame(image, dx, ref, fallback):
    image_features = features(image[:, dx : image.shape[1] - dx])
    transform = align(ref, image_features)
    if transform is None and fallback is not None:
        alt = align(fallback[0], image_features)
        if alt is not None:
            return fallback[1] @ alt
    return transform


def recover(
    path,
    viewports,
    rows,
    projections,
    wrists,
    size,
    progress,
    shuttle=(),
    service_observations=None,
    scene_cuts=(),
):
    """Fill an unregistered segment, preserving every existing sample."""
    from ..players import (
        _associate,
        _court_frames,
        _filter_identities,
        _frame,
        _Track,
        _video,
    )

    if not rows or not projections or size not in (2, 4):
        return
    existing = {p[0] for p in projections}
    segments = []
    windows = [v for v in viewports if v[2] <= 0.72]
    if shuttle:
        windows.extend(missing_intervals(rows, shuttle, viewports))
    for start, end, ratio in windows:
        if end - start < 0.8 or any(start <= p[0] < end for p in rows):
            continue
        anchor = nearest_anchor(start, end, rows, projections, size)
        if ratio == 1 and anchor and anchor[1][0] > end:
            anchor = (
                nearest_anchor(start, end, rows, [p for p in projections if p[0] < start], size) or anchor
            )
        if anchor:
            segments.append((start, end, ratio, anchor))
    if not segments:
        return
    session = model()
    with _video(path) as reader:
        fps = reader.get(cv2.CAP_PROP_FPS)
        if not np.isfinite(fps) or fps <= 0:
            return
        step = max(1, round(fps / 8))
        for seg, (start, end, ratio, (_, frame, markers)) in enumerate(segments):
            at = frame[0]
            reference = _frame(reader, at)
            projection = np.array([*frame[1:], 1.0]).reshape(3, 3)
            if not np.isfinite(projection).all() or np.linalg.cond(projection) > 1e6:
                continue
            matrix = np.linalg.inv(projection)
            ref = features(reference)
            aspect = reference.shape[1] / reference.shape[0]
            tracks = [_Track(p[2:4], at, matrix) for p in markers]
            _associate(tracks, at, people(session, reference), np.eye(3), matrix, aspect, [], None)
            if any(t.initial is None for t in tracks):
                continue
            # Keep identity assignment in chronological order across a pan.
            # When the court rotates out of the first frame, a subsequent
            # measured frame may still share enough static detail with it.
            fallback = None
            if ratio == 1 and at < start:
                other = nearest_anchor(start, end, rows, [p for p in projections if p[0] > end], size)
                if other:
                    next_frame = other[1]
                    other_floor = np.array([*next_frame[1:], 1.0]).reshape(3, 3)
                    if np.isfinite(other_floor).all() and np.linalg.cond(other_floor) < 1e6:
                        next_ref = features(_frame(reader, next_frame[0]))
                        fallback = (next_ref, projection @ np.linalg.inv(other_floor))
            frames = {}
            samples = []
            first = int(np.ceil(start * fps / step)) * step
            stop = int(np.ceil(end * fps))

            def tick(t, seg=seg, start=start, end=end):
                progress((seg + (t - start) / (end - start)) / len(segments))

            cuts = [q for q in scene_cuts if start - 0.25 <= q <= end + 0.25] if ratio == 1 else []
            images = _pictures(reader, first, stop, step, fps, ratio, existing, tick)
            register = partial(_match_frame, ref=ref, fallback=fallback)
            for t, image, dx, transform in _registered(images, cuts, register):
                w = image.shape[1]
                crop = image[:, dx : w - dx]
                weight = (w - 2 * dx) / w
                unpad = np.array([[1 / weight, 0, -dx / (w * weight)], [0, 1, 0], [0, 0, 1]])
                alignment = transform @ unpad
                if cuts and not registered_floor(image, matrix @ alignment):
                    continue
                found = full_frame(people(session, crop), np.array([weight, 1.0]), np.array([dx / w, 0.0]))
                if service_observations is not None:
                    service_observations.add(t, image, found, matrix @ alignment)
                samples.append((t, found, alignment))
                frames[t] = alignment
            fresh, joints = [], []
            for t, found, alignment in sorted(samples, key=lambda item: abs(item[0] - at)):
                _associate(tracks, t, found, alignment, matrix, aspect, fresh, joints)
            fresh.sort(key=lambda p: p[0])
            _filter_identities(fresh, joints, [track.side for track in tracks], at, [])
            new_frames = _court_frames(matrix, frames, fresh)
            projections.extend(new_frames)
            existing.update(p[0] for p in new_frames)
            rows.extend(fresh)
            wrists.extend(joints)
    for points in (rows, projections, wrists):
        points.sort(key=lambda p: p[0])
    progress(1.0)
