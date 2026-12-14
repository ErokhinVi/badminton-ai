"""Fit the regulation court grid to line markings on the calibration frame."""

from itertools import combinations

import cv2
import numpy as np

WIDTH, LENGTH = 6.1, 13.4
SINGLE = 0.46 / WIDTH
SHORT = 0.5 - 1.98 / LENGTH
LONG = 0.76 / LENGTH
CORNER_POINTS = np.float64([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]).T


def _lines(frame, *, full_frame=False):
    h, w = frame.shape[:2]
    ratio = 960 / max(h, w)
    img = cv2.resize(frame, (round(w * ratio), round(h * ratio)))
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    # Thin, light stripes on a locally darker floor. Absolute white thresholds
    # would miss dim or worn lines on a gym floor.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    mask = (cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel) >= 10).astype(np.uint8)
    if not full_frame:
        mask[: int(len(img) * 0.28)] = 0
    lines = cv2.HoughLinesP(mask, 1, np.pi / 720, 44, minLineLength=65, maxLineGap=23)
    if lines is None:
        return [], mask
    lines = lines.reshape(-1, 2, 2)
    kept = []
    for p, q in sorted(lines, key=lambda pair: -np.linalg.norm(pair[0] - pair[1])):
        a, b = [*p, 1], [*q, 1]
        if any(abs(old @ a) < 7 and abs(old @ b) < 7 for old in kept):
            continue
        line = np.cross(a, b)
        kept.append(line / np.linalg.norm(line[:2]))
        if len(kept) == 20:
            break
    return np.array(kept), mask


def _dot(a, b):
    return np.sum(a * b, axis=1, keepdims=True)


def _bases(lines, w, h):
    """Two lines along each direction define a quadrilateral, possibly cropped."""
    pairs = np.array(list(combinations(range(len(lines)), 2)))
    a, b = lines[pairs].transpose(1, 0, 2)
    center = [w * 0.5, h * 0.6, 1]
    sign = np.sign(_dot(a[:, :2], b[:, :2])[:, 0])
    pairs = pairs[np.abs(a @ center - sign * (b @ center)) > 0.045 * w]
    left, right = lines[np.repeat(pairs, len(pairs), axis=0)].transpose(1, 0, 2)
    far, near = lines[np.tile(pairs, (len(pairs), 1))].transpose(1, 0, 2)
    # Homogeneous coordinates avoid a special case for parallel sidelines.
    origin = np.cross(left, far)
    origin /= origin[:, 2:]
    dx, dy = np.cross(far, near), np.cross(left, right)
    dx *= -_dot(origin, right) / _dot(dx, right)
    dy *= -_dot(origin, near) / _dot(dy, near)
    valid = np.isfinite(dx + dy + origin).all(1) & (
        1 + np.minimum(dx[:, 2], 0) + np.minimum(dy[:, 2], 0) > 0.03
    )
    dx, dy, origin = dx[valid], dy[valid], origin[valid]
    # Orient the first edge along the far baseline, clockwise in image pixels.
    flip = dy[:, 1] < origin[:, 1] * dy[:, 2]
    origin[flip] += dy[flip]
    dy[flip] *= -1
    flip = np.linalg.det(np.stack([dx, dy, origin], 1)) < 0
    origin[flip] += dx[flip]
    dx[flip] *= -1
    z = origin[:, 2:].copy()
    dx, dy, origin = dx / z, dy / z, origin / z
    valid = (dy[:, 2] < 0.15) & (origin[:, 1] < h * 1.5)
    return dx[valid], dy[valid], origin[valid]


def _corners(matrices, size):
    p = (matrices @ CORNER_POINTS).transpose(0, 2, 1)
    return p[:, :, :2] / p[:, :, 2:] / size, p[:, :, 2].min(1)


def _candidates(lines, size, *, partial=False, full_frame=False):
    """Score orthogonality and metric aspect over plausible camera focal lengths."""
    w, h = size
    dx, dy, origin = _bases(lines, w, h)

    def product(a, b):
        x = (a[:, :2] - a[:, 2:] * size / 2) / w
        y = (b[:, :2] - b[:, 2:] * size / 2) / w
        return _dot(x, y) + a[:, 2:] * b[:, 2:] * np.square([0.40, 0.58, 0.86, 1.3, 1.9])

    xx, yy = product(dx, dx), product(dy, dy)
    angle = np.abs(product(dx, dy) / np.sqrt(xx * yy))
    options = []
    widths = [(0, 1), (SINGLE, 1 - SINGLE), (0, 0.5), (0.5, 1)]
    lengths = [(0, 1), (LONG, 1 - LONG), (SHORT, 1 - SHORT), (0, 1 - SHORT), (SHORT, 1)]
    # A cropped side view may show only one singles alley and parts of the
    # service boxes. Permit extrapolation until all visible lines are fitted.
    if partial:
        widths.extend([(SINGLE, 0.5), (0.5, 1 - SINGLE), (0, 1 - SINGLE), (SINGLE, 1)])
        lengths.extend([(SHORT, 1 - LONG), (1 - SHORT, 1 - LONG), (1 - SHORT, 1), (LONG, 1 - SHORT)])
    for x0, x1 in widths:
        for y0, y1 in lengths:
            aspect = np.sqrt(xx / yy) * LENGTH * (y1 - y0) / (WIDTH * (x1 - x0))
            fit = angle + np.abs(np.log(aspect))
            error = fit.min(1)
            valid = error < 0.46
            scale = np.sqrt(xx[np.arange(len(xx)), fit.argmin(1)]) * w / WIDTH / (x1 - x0)
            vx, vy = dx[valid] / (x1 - x0), dy[valid] / (y1 - y0)
            mat = np.stack([vx, vy, origin[valid] - x0 * vx - y0 * vy], 2)
            q, depth = _corners(mat, size)
            center = mat @ [0.5, 0.5, 1]
            midpoint = center[:, :2] / center[:, 2:] / size
            if full_frame:
                # With a high tripod the entire far half can lie above
                # mid-frame. Require a substantial visible grid instead of
                # prescribing the location of its baselines in the image.
                extent = np.minimum(q.max(1), 1) - np.maximum(q.min(1), 0)
                ok = (
                    (depth > 0.05)
                    & (extent.min(1) > 0.14)
                    & (np.prod(extent, axis=1) > 0.075)
                    & ((midpoint > 0.07) & (midpoint < 0.93)).all(1)
                    & (q.min((1, 2)) > -0.75)
                    & (q.max((1, 2)) < 1.75)
                    & (np.linalg.det(mat) > 0.001 * w * h)
                )
            else:
                ok = (
                    (depth > (0.005 if partial else 0.05))
                    & (q[:, :, 1].min(1) > 0.1)
                    & (q[:, :, 1].max(1) < (30 if partial else 4))
                    & (q[:, :, 0].min(1) > (-29 if partial else -2))
                    & (q[:, :, 0].max(1) < (30 if partial else 3))
                    & (q[:, :, 1].min(1) < 0.70)
                    & (q[:, :, 1].max(1) > 0.63)
                    & (q[:, :, 0].min(1) < 0.42)
                    & (q[:, :, 0].max(1) > 0.60)
                    & (np.abs(midpoint - [0.5, 0.57]) < [0.33, 0.23]).all(1)
                    & (np.linalg.det(mat) > 0.001 * w * h)
                )
            options.append((mat[ok], error[valid][ok], scale[valid][ok]))
    return [np.concatenate(a) for a in zip(*options)]


def _support(matrices, mask):
    """Compare the complete projected line grid to the visible stripes."""
    h, w = mask.shape
    distance = cv2.distanceTransform(1 - mask, cv2.DIST_L2, 3)
    support = np.maximum(0, 1 - distance / 6)
    x = [0, SINGLE, 0.5, 1 - SINGLE, 1]
    y = [0, LONG, SHORT, 1 - SHORT, 1 - LONG, 1]
    ts = np.linspace(0, 1, 48)
    grid = np.float64(
        [[a, t, 1] for a in x for t in ts if a != 0.5 or t <= SHORT or t >= 1 - SHORT]
        + [[t, b, 1] for b in y for t in ts]
    ).T
    scores = []
    for start in range(0, len(matrices), 512):
        p = matrices[start : start + 512] @ grid
        u, v = np.rint(p[:, :2] / p[:, 2:]).astype(int).transpose(1, 0, 2)
        visible = (0 <= u) & (u < w) & (0 <= v) & (v < h)
        hit = np.where(visible, support[v.clip(0, h - 1), u.clip(0, w - 1)], 0)
        scores.extend(hit.sum(1) / (visible.sum(1) + 40))
    return np.array(scores)


def _player_fit(matrices, scale, size, found):
    # Use stature only as a weak tie breaker between neighboring courts.
    players = sorted(found, key=lambda p: -(p.height + p.foot[1] + p.score * 0.25))[:4]
    feet = np.array([[*(p.foot * size), 1] for p in players]).T
    heights = np.array([p.height * size[1] for p in players])
    projected = np.linalg.inv(matrices) @ feet
    x, y = (projected[:, :2] / projected[:, 2:]).transpose(1, 0, 2)
    inside = (x > -0.02) & (x < 1.02) & (y > 0.04) & (y < 0.96)
    teams = np.minimum(2, (inside & (y < 0.5)).sum(1)) + np.minimum(2, (inside & (y > 0.5)).sum(1))
    typical = scale[:, None] * 1.68 * projected[:, 2]
    stature = np.maximum(0, 1 - np.abs(np.log(np.maximum(0.001, typical / heights))) * 2)
    width = np.maximum(0, 1 - 2 * np.abs(x - 0.5))
    depth = np.maximum(0, 1 - 3 * np.abs(np.abs(y - 0.5) - 0.21))
    return 0.055 * teams + (inside * (0.07 * width + 0.065 * stature + 0.07 * depth)).sum(1)


def find_corners(frame, found):
    lines, mask = _lines(frame)
    size = np.array(mask.shape[::-1])
    if len(lines) >= 4:
        # Parallel, coincident or crossing lines produce degenerate candidates,
        # rejected by the depth, size and determinant checks above.
        with np.errstate(divide="ignore", invalid="ignore"):
            mats, error, scale = _candidates(lines, size)
            if len(mats):
                support = _support(mats, mask)
                score = support - 0.12 * error
                if found:
                    score += _player_fit(mats, scale, size, found)
                # Nearly tied line pairs often differ by a singles alley. Use
                # consensus on the corners, validating winding after rounding.
                best = np.argsort(-score)[:19]
                close = best[(score[best] >= score[best[0]] - 0.075) & (support[best] > 0.29)]
                if len(close):
                    proposals = _corners(mats[close], size)[0]
                    for points in [np.median(proposals, axis=0), proposals[0]]:
                        q = np.float32(points.round(5))
                        if cv2.isContourConvex(q) and cv2.contourArea(q, oriented=True) > 0.02:
                            return points.round(5).tolist()
    # Editable handles when no reliable grid is visible.
    return [[0.27, 0.35], [0.73, 0.35], [0.93, 0.95], [0.07, 0.95]]
