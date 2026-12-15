"""TrackNetV3 inference with positive visual evidence required at every reported point."""

from bisect import bisect_left, bisect_right
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, wait
from itertools import batched, chain, groupby, islice, pairwise
from math import hypot, isfinite
from operator import itemgetter
from statistics import median
from threading import Event
from typing import NamedTuple

import cv2
import numpy as np
import torch

from . import vision
from .flight import alternatives, candidate, other_court
from .letterbox import padding, transform
from .shuttle_model import load_model
from .shuttle_model.weights import install
from .video import open_video, prefetch

WIDTH, HEIGHT = 512, 288
WINDOW, STRIDE = 8, 4
BLOCK = 128
MAX_SPEED = 1600  # model pixels per second


class Peak(NamedTuple):
    frame: int
    x: int
    y: int
    score: float
    moving: bool


@torch.inference_mode()
def _heatmap_peaks(model, images, cancelled):
    """Run overlapping windows. Retain several local peaks, not just the brightest lamp."""
    weight = model.predictor.weight
    frames = torch.from_numpy(np.stack(images)).to(weight.device)
    sample = frames[:: max(1, len(frames) // 25)]
    background = sample.median(0).values
    windows = frames.unfold(0, WINDOW, STRIDE).movedim(-1, -2)
    batch = 6 if weight.is_cuda else 1
    candidates = [[] for _ in images]
    for start in range(0, len(windows), batch):
        if cancelled.is_set():
            return candidates
        group = windows[start : start + batch]
        bg = background[None, :, :, None, :].expand(len(group), -1, -1, -1, -1)
        rgb = torch.cat((bg, group), dim=3).flatten(3).permute(0, 3, 1, 2)
        heatmaps = model(rgb.to(weight.dtype).div_(255))
        values, indices = torch.nn.functional.max_pool2d(heatmaps, 8, 8, return_indices=True)
        scores, tiles = values.flatten(2).topk(20, dim=-1)
        locations = indices.flatten(2).gather(2, tiles)
        scores, locations = scores.float().tolist(), locations.tolist()
        for j in range(len(group)):
            for f in range(WINDOW):
                bucket = candidates[(start + j) * STRIDE + f]
                for score, index in zip(scores[j][f], locations[j][f]):
                    if score < 0.21:
                        break
                    bucket.append((score, index % WIDTH, index // WIDTH))
    return candidates


def _camera_motion(a, b):
    """Estimate the motion of the hall, independently of any shuttle detections."""
    if cv2.mean(cv2.absdiff(a, b))[0] < 4:
        return None
    before = cv2.goodFeaturesToTrack(a, 100, 0.02, 10)
    if before is None or len(before) < 12:
        return None
    after, valid, _ = cv2.calcOpticalFlowPyrLK(a, b, before, None, winSize=(13, 13), maxLevel=2)
    src, dst = before[valid == 1], after[valid == 1]
    if len(src) < 12:
        return None
    matrix, mask = cv2.estimateAffinePartial2D(src * 2, dst * 2, ransacReprojThreshold=3)
    if matrix is None or mask.sum() < max(len(src) * 0.5, 10):
        return None
    return matrix


def _neighbor_brightness(gray, motion, x, y):
    if motion is not None:
        a, b = motion
        x, y = round(a[0] * x + a[1] * y + a[2]), round(b[0] * x + b[1] * y + b[2])
    if not (3 <= x < WIDTH - 3 and 3 <= y < HEIGHT - 3):
        return 255
    return int(gray[y - 3 : y + 4, x - 3 : x + 4].max())


def _streak(delta, x, y):
    """Estimate the middle of one continuous motion streak, never through an edge."""
    r = 19
    if x < r or y < r or x >= delta.shape[1] - r or y >= delta.shape[0] - r:
        return
    img = delta[y - r : y + r + 1, x - r : x + r + 1]
    near = img[r - 3 : r + 4, r - 3 : r + 4].max()
    if near < 18:
        return
    mask = cv2.inRange(img, max(12, int(0.30 * near)), 255)
    _, labels, stats, centers = cv2.connectedComponentsWithStats(mask, connectivity=8)
    near = labels[r - 2 : r + 3, r - 2 : r + 3]
    used = np.unique(near[near != 0])
    if len(used) != 1:
        return
    k = int(used[0])
    a, b, w, h, area = stats[k].tolist()
    if not 8 <= area <= 100 or min(a, b) < 1 or a + w > 2 * r or b + h > 2 * r:
        return
    moments = cv2.moments((labels == k).astype(np.uint8))
    u, v, z = map(moments.get, ["mu20", "mu02", "mu11"])
    diff = hypot(u - v, 2 * z)
    major = np.sqrt(6 * (u + v + diff) / area)
    minor = np.sqrt(6 * max(0.0, u + v - diff) / area)
    dx, dy = (centers[k] - r).tolist()
    shift = hypot(dx, dy)
    if not 6 < major < 24 or minor * 2 > major or not 2.5 < shift < 0.60 * major:
        return
    return round(x + dx), round(y + dy)


def _replay_peaks(gray, i, peaks, visible, centers=None):
    """Keep faint peaks that pass a longer temporal test, for playback only."""
    if not peaks:
        return []
    moving = {(x, y) for x, y, _, moved in visible if moved}
    flash = None
    if 4 <= i < len(gray) - 4:
        # A shuttle crossing a painted line can have low spatial contrast.
        # Compare with *both* neighboring views. Reject cuts and camera pans.
        before, after = gray[i - 4], gray[i + 4]
        brighter = cv2.subtract(gray[i], cv2.max(before, after))
        change = cv2.addWeighted(brighter, 1, cv2.absdiff(before, after), -0.4, 0)
        if cv2.countNonZero(cv2.inRange(change, 15, 255)) <= 0.04 * change.size:
            flash = change
    result = []
    for score, x, y in sorted(peaks, reverse=True):
        if not (1 <= x < WIDTH - 1 and 1 <= y < HEIGHT - 1):
            continue
        if any(hypot(a - x, b - y) < 4 for a, b, *_ in result):
            continue
        if (x, y) not in moving and (
            flash is None or flash[max(0, y - 3) : y + 4, max(0, x - 3) : x + 4].max() < 15
        ):
            continue
        if centers is not None and flash is not None:
            center = _streak(flash, x, y)
            if center is not None:
                centers[x, y] = center
        result.append((x, y, score, True))
    return result


def _replay_legs(frames, stamps, margins, cancelled):
    """A secondary observation must travel along the same leg for at least five frames."""
    paths = []
    for i, current in enumerate(frames[:-1]):
        if cancelled.is_set():
            return
        for a in current:
            for b in frames[i + 1]:
                if not 1.5 < hypot(b.x - a.x, b.y - a.y) < 52:
                    continue
                leg = _follow(a, b, frames)
                if len(leg) >= 5:
                    candidate(leg, paths)
    yield from alternatives(paths, stamps, margins)


def _coherent(chain, stamps):
    """Distinguish a flight from a moving racket or a sequence of unrelated peaks."""
    if len(chain) < 6 or sum(p.moving for p in chain) < 0.5 * len(chain):
        return False
    if median(p.score for p in chain) < 0.6:
        return False
    elapsed = stamps[chain[-1].frame] - stamps[chain[0].frame]
    length = sum(hypot(a.x - b.x, a.y - b.y) for a, b in pairwise(chain))
    if length < max(15, elapsed * 65):
        return False
    # Abrupt velocity changes are possible at contact but not throughout
    # the whole flight. Use timestamps, including a possible missing sample.
    consistent = 0
    for a, b, c in zip(chain, chain[1:], chain[2:]):
        ratio = (stamps[c.frame] - stamps[b.frame]) / (stamps[b.frame] - stamps[a.frame])
        u, v = (b.x - a.x) * ratio, (b.y - a.y) * ratio
        error = hypot(c.x - b.x - u, c.y - b.y - v)
        if error <= 3 + 0.24 * hypot(u, v):
            consistent += 1
    return consistent >= 0.6 * (len(chain) - 2)


def _dominant(peaks, stamps, cancelled):
    """Group consecutive top responses, allowing one missing frame."""
    path = []
    for p in peaks:
        if cancelled.is_set():
            return
        if p is None or p.score < 0.38:
            continue
        if path:
            a = path[-1]
            dt = stamps[p.frame] - stamps[a.frame]
            length = hypot(p.x - a.x, p.y - a.y)
            gap = p.frame - a.frame
            if (
                not 0 < dt <= 0.085
                or length > 4 + 1500 * dt
                or gap > 2
                or (gap > 1 and length > 45 and not (p.moving and a.moving))
            ):
                if _coherent(path, stamps):
                    yield path
                path = []
        path.append(p)
    if _coherent(path, stamps):
        yield path


class Replay:
    """Optional playback data. Keep blur corrections out of trajectory selection."""

    def __init__(self):
        self.arcs = []
        self.centers = {}
        self.legs = []

    def collect(self, candidates, stamps, margins, cancelled, cut):
        mx, my, sx, sy = transform(margins)

        def project(x, y):
            return round(mx + sx * (x + 0.5) / WIDTH, 6), round(my + sy * (y + 0.5) / HEIGHT, 6)

        frames = []
        strongest = []
        for i, (peaks, offsets, best) in enumerate(candidates):
            strongest.append(Peak(i, *best) if best else None)
            frames.append([Peak(i, *p) for p in peaks])
            for origin, target in offsets.items():
                self.centers[round(stamps[i], 5), *project(*origin)] = project(*target)
        for path in _dominant(strongest, stamps, cancelled):
            if not cut or stamps[path[0].frame] >= stamps[0] + 0.1:
                self.legs.append(
                    [[round(stamps[p.frame], 5), *project(p.x, p.y), round(p.score, 4)] for p in path]
                )
        for leg in _replay_legs(frames, stamps, margins, cancelled):
            if not cut or leg.points[0][0] >= stamps[0] + 0.1:
                self.arcs.append(leg)


def _visible(images, candidates, replay=None):
    gray = [cv2.cvtColor(image, cv2.COLOR_RGB2GRAY) for image in images]
    small = [cv2.resize(g, (WIDTH // 2, HEIGHT // 2)) for g in gray]
    motion = [_camera_motion(a, b) for a, b in zip(small, small[2:])]
    result = []
    for i, peaks in enumerate(candidates):
        prev = motion[i - 2] if i >= 2 else None
        if prev is not None:
            prev = cv2.invertAffineTransform(prev)
        following = motion[i] if i < len(motion) else None
        accepted = []
        for score, x, y in sorted(peaks, reverse=True):
            if not (5 <= x < WIDTH - 5 and 5 <= y < HEIGHT - 5):
                continue
            if any(hypot(px - x, py - y) < 6 for px, py, *_ in accepted):
                continue
            patch = gray[i][y - 5 : y + 6, x - 5 : x + 6]
            bright = int(patch[3:8, 3:8].max())
            if bright < 122 or bright - patch.mean() < 15:
                continue
            # A bright sign will remain visible after compensating for a camera pan.
            old = max(
                _neighbor_brightness(gray[max(0, i - 2)], prev, x, y),
                _neighbor_brightness(gray[min(i + 2, len(gray) - 1)], following, x, y),
            )
            moving = bright - old > 14
            # A passer-by can briefly uncover a bright strip of floor paint.
            # Look farther in time for low candidates that passed the short test.
            if moving and y > 0.7 * HEIGHT:
                for j in (i - 6, i + 6):
                    if 0 <= j < len(gray):
                        shift = _camera_motion(small[i], small[j])
                        if _neighbor_brightness(gray[j], shift, x, y) >= bright - 14:
                            moving = False
                            break
            accepted.append((x, y, score, moving))
            if len(accepted) == 8:
                break
        result.append(accepted)
        if replay is not None:
            centers = {}
            secondary = _replay_peaks(gray, i, peaks, accepted, centers)
            # Keep one network response even when floor paint or a dark
            # background masks local contrast. It cannot start a new flight.
            top = max((p for p in peaks if 1 <= p[1] < WIDTH - 1 and 1 <= p[2] < HEIGHT - 1), default=None)
            best = None
            if top:
                q, x, y = top
                moved = any(u == x and v == y for u, v, *_ in secondary)
                best = (x, y, q, moved)
            replay.append((secondary, centers, best))
    return result


def _follow(a, b, frames):
    """Use velocity only to choose the next observation. Never fill gaps."""
    path = [a, b]
    while len(path) < 75:
        a, b = path[-2:]
        dt = b.frame - a.frame
        u, v = (b.x - a.x) / dt, (b.y - a.y) / dt
        for gap in (1, 2):
            i = b.frame + gap
            if i >= len(frames) or not frames[i]:
                continue
            x, y = b.x + gap * u, b.y + gap * v
            error, c = min((hypot(p.x - x, p.y - y), p) for p in frames[i])
            if error < (2.7 + 0.16 * hypot(u, v)) * gap**0.6:
                path.append(c)
                break
        else:
            break
        if len(path) >= 5 and hypot(c.x - path[-5].x, c.y - path[-5].y) < 4:
            del path[-3:]
            break
    return path


def _same_court(points, players, times, near_right):
    """In oblique views, another court can appear behind the near pair."""
    arcs = []
    for point in points:
        if not arcs or not 0 < point[0] - arcs[-1][-1][0] <= 0.085:
            arcs.append([])
        arcs[-1].append(point)

    def lateral(point):
        return point[1] if near_right else 1 - point[1]

    def distance(a, b):
        return hypot(a[1] - b[1], (a[2] - b[2]) * HEIGHT / WIDTH)

    def connected(a, b):
        # A return can already be well across the court after a few missed frames.
        dt = b[0] - a[0]
        return 0 < dt <= 0.25 and distance(a, b) * WIDTH <= MAX_SPEED * dt

    widths = [max(map(lateral, arc)) - min(map(lateral, arc)) for arc in arcs]

    def background(index, arc):
        start, end = arc[0][0], arc[-1][0]
        # A short arc near a receiver may continue a longer flight across the net.
        if widths[index] >= min(0.18, 0.4 * (end - start)):
            return False
        if index and widths[index - 1] >= 0.18 and connected(arcs[index - 1][-1], arc[0]):
            return False
        if index + 1 < len(arcs) and widths[index + 1] >= 0.18 and connected(arc[-1], arcs[index + 1][0]):
            return False

        # Mirror the test with the camera. Require the whole arc to stay in
        # the outer third of the players' horizontal range, away from centre.
        nearby = players[bisect_left(times, start - 0.25) : bisect_right(times, end + 0.25)]
        xs = [p[2] if near_right else 1 - p[2] for p in nearby]
        edge = max(0.55, (min(xs) + 2 * max(xs)) / 3) if xs else 2 / 3
        inner = min(map(lateral, arc))
        if inner <= edge:
            return False
        # Slow apparent motion suggests a distant shuttle. Be more conservative
        # for overhead clears above the players. Speeds are frame widths/second.
        overhead = min(p[2] for p in arc) <= 0.25 and inner <= max(0.8, max(xs, default=0))
        speeds = [distance(a, b) / (b[0] - a[0]) for a, b in pairwise(arc)]
        return np.median(speeds) < (0.35 if overhead else 0.45)

    return [point for index, arc in enumerate(arcs) if not background(index, arc) for point in arc]


def _observation(p, stamps):
    return [
        round(stamps[p.frame], 5),
        round((p.x + 0.5) / WIDTH, 6),
        round((p.y + 0.5) / HEIGHT, 6),
        round(p.score, 4),
    ]


def _net_pattern(path, stamps, fragments):
    """Keep short drops and slow rising serves for a separate pose check."""
    start, end = path[0], path[-1]
    dx = abs(end.x - start.x)
    lift = dx >= 40 and start.y - path[4].y > 8 and start.y - min(p.y for p in path) > 18
    if not lift:
        if dx >= 26 or end.y - start.y <= 35:
            return
        # The downward speed should increase as the shuttle falls.
        vy = (end.y - path[-5].y) / (end.frame - path[-5].frame)
        initial = (path[4].y - start.y) / (path[4].frame - start.frame)
        if vy <= max(2, initial):
            return
    moving = sum(p.moving for p in path)
    score = sum(p.score for p in path) / len(path)
    if moving < max(5, 0.28 * len(path)) or score < (0.55 if lift else 0.60):
        return
    rank = score * (moving * len(path)) ** 0.5
    fragments.append((rank, lift, [_observation(p, stamps) for p in path]))


def _flights(
    frames, stamps, court, players, cancelled=None, margins=(0.0, 0.0), fragments=None, evidence=None
):
    """Select coherent flights within reach of the chosen court and its players."""
    times = [p[0] for p in players]
    mx, my, sx, sy = transform(margins)
    lateral_shift = 0.0
    left, right = 0, WIDTH
    if court:
        xs = [(p[0] - mx) / sx for p in court]
        left, right = (min(xs) - 0.08) * WIDTH, (max(xs) + 0.08) * WIDTH
        lateral_shift = xs[2] + xs[3] - xs[0] - xs[1]
    side_view = abs(lateral_shift) > 0.55

    competing = side_view and players and not (mx or my) and vision.experimental()
    net_paths = []
    flights = []
    paths = []
    for i, peaks in enumerate(frames[:-1]):
        if cancelled is not None and cancelled.is_set():
            return []
        for a in peaks:
            if not left <= a.x <= right:
                continue
            for b in frames[i + 1]:
                speed = hypot(a.x - b.x, a.y - b.y)
                if not 1.5 < speed < 52:
                    continue
                path = _follow(a, b, frames)
                if len(path) < 5:
                    continue
                if evidence is not None or competing:
                    candidate(path, paths)
                c = path[-1]
                span = hypot(c.x - a.x, c.y - a.y)
                if (
                    fragments is not None
                    and side_view
                    and not (mx or my)
                    and len(path) >= 10
                    and span >= 35
                    and stamps[c.frame] - stamps[i] <= 1.3
                ):
                    if competing:
                        net_paths.append(path)
                    else:
                        _net_pattern(path, stamps, fragments)
                if span < 25 or span / (c.frame - i) < 2.8:
                    continue
                # From the side, a flight across the net must travel laterally.
                # Near-vertical arcs in multi-court halls often belong to a court behind it.
                dx = abs(c.x - a.x)
                if side_view and (dx < 25 or (dx < 45 and dx / (c.frame - i) < 2.9)):
                    continue
                score = sum(p.score for p in path) / len(path)
                moving = sum(p.moving for p in path) / len(path)
                if score < 0.32 or moving < 0.47:
                    continue
                nearby = players[
                    bisect_left(times, stamps[i] - 0.25) : bisect_right(times, stamps[c.frame] + 0.25)
                ]
                if len({p[1] for p in nearby}) >= 2:
                    # The shuttle is airborne. Ground homography would be incorrect.
                    px = [(p[2] - mx) / sx * WIDTH for p in nearby]
                    if max(a.x, c.x) < min(px) - 60 or min(a.x, c.x) > max(px) + 60:
                        continue
                flights.append((len(path) * moving * score, path))

    if competing:
        rejected = other_court(paths, stamps, players, times, lateral_shift, WIDTH)
        if rejected:
            flights = [f for f in flights if rejected.isdisjoint(f[-1])]
            net_paths = [path for path in net_paths if rejected.isdisjoint(path)]
            paths = [f for f in paths if rejected.isdisjoint(f[-1])]
    for path in net_paths:
        _net_pattern(path, stamps, fragments)
    if evidence is not None:
        evidence.extend(alternatives(paths, stamps, margins))
    selected = {}
    for _, path in sorted(flights, reverse=True):
        if any(p.frame in selected and selected[p.frame] != p for p in path):
            continue
        selected.update((p.frame, p) for p in path)
    result = []
    for i, p in sorted(selected.items()):
        t = stamps[i]
        if result:
            old, x, y, _ = result[-1]
            if t - old <= 0.08 and hypot(p.x - x * WIDTH, p.y - y * HEIGHT) > MAX_SPEED * (t - old):
                continue
        result.append(_observation(p, stamps))
    if side_view and players and not (mx or my):
        result = _same_court(result, players, times, lateral_shift > 0)
    # Apply all pixel-speed and proximity tests in the model's coordinates.
    # Only the exported observations belong to the full, uncropped video.
    if mx or my:
        for row in result:
            row[1] = round(mx + sx * row[1], 6)
            row[2] = round(my + sy * row[2], 6)
    return result


def _samples(video, fps, cancelled):
    """Confirm a format change on three samples before switching coordinates."""
    step = max(1, round(fps / 30))
    index = 0
    active = proposed = (0, 0, 0, 0)
    previous = None
    pending = []
    while not cancelled.is_set() and video.grab():
        index += 1
        if (index - 1) % step:
            continue
        ok, image = video.retrieve()
        if not ok:
            break
        stamp = video.get(cv2.CAP_PROP_POS_MSEC) / 1000
        if not isfinite(stamp) or stamp < 0 or (previous is not None and stamp <= previous):
            stamp = previous + step / fps if previous is not None else 0
        previous = stamp
        margins = padding(image)
        # A compressed black border can move by a pixel or two. Keep
        # the same crop and velocity history until the view really changes.
        # Compare to a fixed border, so a slow real resize cannot drift.
        for anchor in (active, proposed):
            if all(abs(x - y) <= 2 for x, y in zip(margins, anchor, strict=True)):
                margins = anchor
                break
        if margins != proposed:
            for sample in pending:
                yield active, *sample
            pending.clear()
            proposed = margins
        pending.append((index, stamp, image))
        if proposed == active or len(pending) == 3:
            active = proposed
            for sample in pending:
                yield active, *sample
            pending.clear()
    for sample in pending:
        yield active, *sample


def _prepared(video, fps, cancelled):
    # Keep only model-sized RGB frames in the read-ahead buffer. Confirm
    # margins at source resolution before resizing, including at a rotation.
    for margins, index, stamp, image in _samples(video, fps, cancelled):
        left, top, right, bottom = margins
        h, w = image.shape[:2]
        crop = image[top : h - bottom, left : w - right]
        resized = cv2.resize(crop, (WIDTH, HEIGHT), interpolation=cv2.INTER_LINEAR)
        normalized = left / w, top / h, right / w, bottom / h
        yield margins, index, stamp, cv2.cvtColor(resized, cv2.COLOR_BGR2RGB), normalized


def _blocks(samples):
    # The first inference needs an extra window. Subsequent blocks reuse
    # that overlap, so the next decoder read can run entirely during inference.
    yield tuple(islice(samples, BLOCK + WINDOW))
    yield from batched(samples, BLOCK)


def _segment(model, samples, total, update, cancelled, replay=None):
    """Keep the background image, optical flow and windows in one camera view."""
    stamps, frames, images = [], [], []
    normalized = (0.0, 0.0, 0.0, 0.0)
    while not cancelled.is_set():
        for _, index, stamp, image, normalized in islice(samples, BLOCK + WINDOW - len(images)):
            stamps.append(stamp)
            images.append(image)
        size = len(images)
        if size < WINDOW or cancelled.is_set():
            break
        last = size < BLOCK + WINDOW
        images.extend([images[-1]] * (-size % STRIDE))
        candidates = _heatmap_peaks(model, images, cancelled)
        if cancelled.is_set():
            break
        secondary = [] if replay is not None else None
        visible = (
            _visible(images, candidates) if secondary is None else _visible(images, candidates, secondary)
        )
        # Adjacent blocks share one window. Each output frame belongs to exactly one.
        start = STRIDE if frames else 0
        stop = size if last else size - STRIDE
        for peaks in visible[start:stop]:
            frames.append([Peak(len(frames), *p) for p in peaks])
        if secondary is not None:
            replay.extend(secondary[start:stop])
        update(0.96 * min(1.0, index / total))
        if last:
            break
        images = images[-WINDOW:]
    return frames, stamps, normalized


def _analyze(
    path, court, players, update, cancelled, viewports=None, fragments=None, evidence=None, replay=None
):
    model = load_model(install(cancelled))
    video = open_video(path)
    result = []
    seen = False
    try:
        fps = video.get(cv2.CAP_PROP_FPS)
        if not video.isOpened() or not isfinite(fps) or fps <= 0:
            raise ValueError("Не удалось прочитать видео")
        total = max(1, video.get(cv2.CAP_PROP_FRAME_COUNT))
        sample_duration = max(1, round(fps / 30)) / fps
        with prefetch(_blocks(_prepared(video, fps, cancelled))) as groups:
            for margins, samples in groupby(chain.from_iterable(groups), key=itemgetter(0)):
                secondary = [] if replay is not None else None
                frames, stamps, normalized = _segment(model, samples, total, update, cancelled, secondary)
                if cancelled.is_set():
                    return []
                # The playback zoom is centred. Off-centre insets are for
                # inference only. Every point still uses the source video.
                if viewports is not None and margins[0] and margins[0] == margins[2]:
                    viewports.append(
                        [
                            round(stamps[0], 5),
                            round(stamps[-1] + sample_duration, 5),
                            round(1 - 2 * normalized[0], 6),
                        ]
                    )
                points = _flights(frames, stamps, court, players, cancelled, normalized, fragments, evidence)
                if secondary is not None:
                    replay.collect(secondary, stamps, normalized, cancelled, seen)
                if seen:
                    # Leave an explicit gap so the downstream velocity estimator
                    # cannot connect points from opposite sides of a rotation.
                    points = [p for p in points if p[0] >= stamps[0] + 0.1]
                result.extend(points)
                seen = True
    finally:
        video.release()
    if not seen:
        raise ValueError("В записи нет кадров")
    return result


def track(
    path: str,
    progress: Callable[[float], None],
    court=None,
    players=None,
    viewports=None,
    fragments=None,
    evidence=None,
    replay=None,
) -> list[list[float]]:
    """Return [seconds, normalized x, normalized y, heatmap score] in time order.

    An optional list receives [start, exclusive end, active width fraction]
    for each interval with centred vertical black bars. Points always use the full frame.
    """
    progress(0.0)
    cancelled = Event()
    fraction = 0.0

    def update(value):
        nonlocal fraction
        fraction = value

    # Keep cancellation responsive during downloads, CUDA startup and slow CPU inference.
    with ThreadPoolExecutor(1, thread_name_prefix="shuttle") as pool:
        options = {} if viewports is None else {"viewports": viewports}
        if fragments is not None:
            options["fragments"] = fragments
        if evidence is not None:
            options["evidence"] = evidence
        if replay is not None:
            options["replay"] = replay
        job = pool.submit(_analyze, path, court, players or [], update, cancelled, **options)
        try:
            while not wait([job], timeout=0.6).done:
                progress(fraction)
            result = job.result()
        finally:
            cancelled.set()
    progress(1.0)
    return result
