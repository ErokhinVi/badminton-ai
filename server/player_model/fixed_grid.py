"""Recover a stationary court when no single reference frame has a clean grid."""

import cv2
import numpy as np

from .camera import homography
from .court import CORNER_POINTS
from .linefit import EQUATIONS, GRID, IMPORTANCE, _solve, fit_courts
from .net_check import _Background, _samples, reference, vertical


def _exposures(gray, people):
    # The upper part of a low recording often contains only signs and rafters.
    # Preserve the full background for overhead and side views.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    light = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel)
    bright = cv2.convertScaleAbs(light, alpha=4)
    yield bright
    sharp = cv2.GaussianBlur(gray, (3, 3), 0).astype(np.int16) - cv2.GaussianBlur(gray, (21, 21), 0)
    yield (sharp * 6 + 50).clip(0, 255).astype(np.uint8)
    upper = np.percentile([p.foot[1] - 0.65 * p.height for p in people], 10)
    if upper > 0:
        bright[: int(len(gray) * upper)] //= 5
        yield cv2.dilate(bright, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))


def _projections(gray, people):
    seg = cv2.createLineSegmentDetector(1).detect(gray)[0]
    if seg is None:
        return
    img = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    for full in (True, False):
        try:
            options = fit_courts(img, gray, seg, people, full_frame=full)
        except (ValueError, np.linalg.LinAlgError):
            continue
        for corners, _ in options:
            try:
                view = np.linalg.inv(homography(corners))
            except (ValueError, np.linalg.LinAlgError):
                continue
            if abs(view[2, 2]) < 1e-8:
                continue
            view /= view[2, 2]
            if (view[2] @ CORNER_POINTS > 0.005).all():
                yield view


def _rays(gray, scene, radius):
    # Sample brightness on both sides of each finite projected stripe.
    # The edge of a banner or a shadow has just one dark flank.
    size = np.array(gray.shape[::-1])
    grid = GRID[None] @ scene[:, None].transpose(0, 1, 3, 2)
    lines = grid[..., :2] / grid[..., 2:]
    y, x, length = _samples(lines, size)
    vec = (lines[:, :, 1] - lines[:, :, 0]) * size
    normal = vec[..., ::-1] * [1, -1] / np.linalg.norm(vec, axis=2, keepdims=True)
    offsets = np.arange(-radius, radius + 1)
    u, v = (
        np.rint(normal[:, :, None, None, :] * offsets[None, None, None, :, None])
        .astype("i")
        .transpose(4, 0, 1, 2, 3)
    )
    vals = gray[(y[..., None] + v).clip(0, size[1] - 1), (x[..., None] + u).clip(0, size[0] - 1)].astype(
        np.float32
    )
    return vals, np.stack([x, y], -1), normal, length


def _align(gray, scene):
    # Centre the projected stripes on real ridges, including fragments too
    # short for the line detector. Keep only the peak nearest each sample.
    size = np.array(gray.shape[::-1])
    offsets = np.arange(-8, 9)
    for spread in (6, 4, 3, 2):
        vals, samples, normal, length = _rays(gray, scene, 14)
        mid = (vals[..., 6:-6] * 2 + vals[..., 5:-7] + vals[..., 7:-5]) * 0.25
        dark = np.maximum(
            (vals[..., :-12] + vals[..., 1:-11]) * 0.5, (vals[..., 12:] + vals[..., 11:-1]) * 0.5
        )
        strength = (mid - dark - 3).clip(0, 36)
        response = strength * np.exp(-0.5 * (offsets / spread) ** 2)
        peak = response.argmax(-1)
        choice = response * (abs(np.arange(len(offsets)) - peak[..., None]) <= 2)
        shift = (choice @ offsets) / choice.sum(-1).clip(0.01)
        center = samples + shift[..., None] * normal[:, :, None, :]
        coords = np.concatenate([center / size, np.ones((*shift.shape, 1))], axis=3)
        support = np.minimum(1, response.max(-1) / 16)
        quality = np.clip(length / 170, 0, 1) * support.mean(2)
        weight = support * np.sqrt(quality[..., None])
        mag = np.linalg.norm((EQUATIONS @ np.linalg.inv(scene))[:, :, :2] / size, axis=2)
        equation = EQUATIONS[None] / np.maximum(1e-7, mag[..., None])
        design = (
            equation[:, :, None, :, None] * coords[:, :, :, None, :] * weight[:, :, :, None, None]
        ).reshape(len(scene), -1, 9)
        out = _solve(design.transpose(0, 2, 1) @ design, np.ones(2))
        valid = (out[:, 2, :] @ CORNER_POINTS > 0.01).all(1) & (np.linalg.det(out) > 1e-5)
        scene = np.where(valid[:, None, None], out, scene)
    return scene


def _stature(people, scene, aspect):
    # A grid fitted to the wall may look sharper than the floor. Require
    # players whose feet and apparent standing height agree with the plane.
    rise, _ = vertical(scene, aspect)
    feet = np.array([[*p.foot, 1.0] for p in people])
    pos = feet @ np.linalg.inv(scene).transpose(0, 2, 1)
    xy = pos[:, :, :2] / np.where(abs(pos[:, :, 2:]) > 1e-8, pos[:, :, 2:], 1)
    inside = ((xy > 0.01) & (xy < 0.99)).all(2) & (pos[:, :, 2] > 0)
    head = feet + rise[:, None, :] * pos[:, :, 2:] * 1.7
    amount = feet[:, 1] - head[:, :, 1] / np.maximum(0.001, head[:, :, 2])
    ratio = np.array([p.foot[1] - p.box[1] for p in people]) / np.maximum(0.001, amount)
    usable = inside & (ratio > 0.55) & (ratio < 1.38)
    both = np.minimum((usable & (xy[:, :, 1] < 0.5)).sum(1), (usable & (xy[:, :, 1] > 0.5)).sum(1))
    fraction = usable.sum(1) / inside.sum(1).clip(1)
    err = np.where(inside, np.clip(abs(np.log(ratio.clip(1e-4))), 0, 1), 0).sum(1) / inside.sum(1).clip(1)
    return (usable.sum(1) >= 2) & (fraction > 0.5), np.clip(both / 4, 0, 0.4) - 1.5 * err


def _rank(bg, scene, people):
    raw, marked, visible, tape, posts, metric, rim, _ = bg.evidence(scene)
    present, body = _stature(people, scene, bg.size[0] / bg.size[1])
    profile, _, _, _ = _rays(bg.gray, scene, 6)
    flank = np.maximum(profile[..., :2].mean(3), profile[..., -2:].mean(3))
    ridge = ((profile[..., 4:9].max(3) - flank - 3) / 12).clip(0, 1).mean(2)
    weight = IMPORTANCE * visible
    paint = (ridge * weight).sum(1) / weight.sum(1).clip(1)
    rating = 3 * raw + 2 * paint + 0.45 * rim + 0.4 * posts.mean(1) + 0.2 * tape - 3 * metric + body
    alley = np.maximum(ridge[:, :2].min(1), ridge[:, 2:4].min(1))
    service = marked[:, 6:8]
    available = (
        present & (metric < 0.18) & (raw > 0.66) & (paint > 0.45) & (rim > 0.5) & (posts.max(1) > 0.45)
    )
    strong = (
        available
        & (paint > 0.53)
        & (raw > 0.72)
        & (alley > 0.48)
        & visible[:, 6:8].all(1)
        & (service.min(1) > 0.45)
        & ((ridge[:, 6:8].min(1) > 0.16) | (tape > 0.66))
        & (ridge[:, 10:].max(1) > 0.45)
    )
    return np.where(available, rating, -np.inf), strong


def locate(group):
    """Propose a floor only. Player markers still need separate observations."""
    people = [p for s in group for p in s.people]
    if sum(any(p.score >= 0.39 for p in s.people) for s in group) < 2:
        return
    bg = _Background(group)
    found = max((s.people for s in group), key=len)
    best = None
    for gray in _exposures(bg.gray, people):
        candidates = list(_projections(gray, found))
        if not candidates:
            continue
        scenes = np.array(candidates)
        for start in range(0, len(scenes), 64):
            block = scenes[start : start + 64]
            scores, confirmed = _rank(bg, block, people)
            keep = np.flatnonzero(np.isfinite(scores))
            if not len(keep):
                continue
            order = keep[np.argsort(-scores[keep])[:6]]
            refined = _align(bg.gray, block[order])
            more, valid = _rank(bg, refined, people)
            for batch, values, ok in ((block, scores, confirmed), (refined, more, valid)):
                for i in np.flatnonzero(ok):
                    if best and best[0] >= values[i]:
                        continue
                    p = batch[i] @ CORNER_POINTS
                    corners = (p[:2] / p[2]).T
                    if corners.min() >= -7 and corners.max() <= 8:
                        best = (values[i], corners)
    return best[1] if best else None


def choose_reference(group, corners, markers):
    """Two separate raw frames must support the court and the same game format."""
    floor = homography(corners)
    scene = np.linalg.inv(floor)
    scene = (scene / scene[2, 2])[None]
    votes = {2: [], 4: []}
    crowded = 0
    for s in {s.at: s for s in group}.values():
        if len(s.people) < 2:
            continue
        choice = markers(floor, s.people)
        if len(s.people) > 2:
            feet = np.array([[*p.foot, 1.0] for p in s.people])
            pos = feet @ floor.T
            uv = pos[:, :2] / np.where(abs(pos[:, 2:]) > 1e-8, pos[:, 2:], 1)
            crowded += int(((uv > 0.01) & (uv < 0.99)).all(1).sum() > 2)
        if not choice:
            continue
        players, quality = choice
        paint, marked, *_ = _Background([s]).evidence(scene)
        if paint[0] > 0.52 and marked[0, 6:8].min() > 0.27:
            votes[len(players)].append((quality + paint[0], s, players))
    for size in (4, 2):
        if len(votes[size]) < 2 or (size == 2 and crowded >= 2):
            continue
        _, s, players = max(votes[size], key=lambda v: v[0])
        return reference(s, corners, players)
