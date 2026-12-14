"""Refine a perspective grid against locally bright painted stripe segments."""

import cv2
import numpy as np

from .camera import homography
from .court import (
    LONG,
    SHORT,
    SINGLE,
    _candidates,
    _corners,
    _lines,
    _player_fit,
    _support,
)

# Endpoints in court coordinates. The centre service line stops on each side
# of the net. The net itself is not a painted line on the floor.
GRID = np.float64(
    [[[x, 0, 1], [x, 1, 1]] for x in [0, SINGLE, 1 - SINGLE, 1]]
    + [[[0, y, 1], [1, y, 1]] for y in [0, LONG, SHORT, 1 - SHORT, 1 - LONG, 1]]
    + [[[0.5, 0, 1], [0.5, SHORT, 1]], [[0.5, 1 - SHORT, 1], [0.5, 1, 1]]]
)
EQUATIONS = np.cross(GRID[:, 0], GRID[:, 1])
EQUATIONS /= np.linalg.norm(EQUATIONS[:, :2], axis=1)[:, None]

# Short service lines constrain the middle of the playable area particularly
# well, even when the baseline on the camera side extends beyond the frame.
IMPORTANCE = np.array([1.27, 1.08, 1.08, 1.27, 0.68, 0.68, 1.85, 1.85, 0.68, 0.68, 1.25, 1.25])
LOW, HIGH = -7.0, 8.0


def _stripes(gray, segments, full_frame=False):
    """Locate stripe centres along subpixel line segments with a top-hat filter."""
    response = cv2.morphologyEx(
        gray, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17))
    )
    ends = segments.reshape(-1, 2, 2).astype(float)
    vec = ends[:, 1] - ends[:, 0]
    length = np.linalg.norm(vec, axis=1)
    mask = (
        length > 22
        if full_frame
        else (
            (length > 30)
            & (ends[:, :, 1].min(1) > 0.285 * len(gray))
            & (ends[:, :, 1].mean(1) > 0.37 * len(gray))
        )
    )
    if mask.sum() < 6:
        return None
    ends, length, vec = ends[mask], length[mask], vec[mask]
    normal = vec[:, ::-1] * [1, -1] / length[:, None]
    samples = ends[:, 0, None, :] + np.linspace(0.1, 0.9, 11)[None, :, None] * vec[:, None, :]
    widths = np.arange(-7, 8)
    ray = samples[:, :, None, :] + normal[:, None, None, :] * widths[None, None, :, None]
    x, y = np.rint(ray).astype(int).transpose(3, 0, 1, 2)
    score = np.median(response[y.clip(0, gray.shape[0] - 1), x.clip(0, gray.shape[1] - 1)], axis=1)
    weight = score.max(1)
    mask = (abs(score.argmax(1) - 7) <= 5) & (weight > 7)
    mid = np.maximum(score - 4, 0)
    offset = (mid @ widths) / np.maximum(1, mid.sum(1))
    ends += offset[:, None, None] * normal[:, None, :]
    # Two edges of the same stripe often produce duplicate segments.
    hom = np.concatenate([ends, np.ones((*ends.shape[:2], 1))], axis=2)
    lines = np.cross(hom[:, 0], hom[:, 1])
    lines /= np.linalg.norm(lines[:, :2], axis=1)[:, None]
    keep = []
    for i in np.argsort(-length):
        if not mask[i] or (keep and np.any(np.max(abs(lines[keep] @ hom[i].T), axis=1) < 4)):
            continue
        keep.append(i)
        if len(keep) == 56:
            break
    if len(keep) < 6:
        return None
    return hom[keep], length[keep], weight[keep], lines[keep]


def _match(mats, hom, length, bright, spread):
    """Assign fragments by endpoint error and overlap with *finite* stripes."""
    p = GRID[None] @ mats[:, None].transpose(0, 1, 3, 2)
    p = p[..., :2] / p[..., 2:]
    start, end = p[:, :, 0], p[:, :, 1]
    vector = end - start
    normal = vector[..., ::-1] * [1, -1] / np.linalg.norm(vector, axis=2, keepdims=True)
    eq = np.concatenate([normal, -(normal * start).sum(2, keepdims=True)], 2)
    a, b = hom[:, 0], hom[:, 1]
    da, db = eq @ a.T, eq @ b.T
    error2 = (da**2 + db**2) * 0.5
    frac = vector / (vector**2).sum(2, keepdims=True)
    dot = np.concatenate([frac, -(frac * start).sum(2, keepdims=True)], 2)
    lo, hi = dot @ a.T, dot @ b.T
    overlap = np.maximum(0, np.minimum(1, np.maximum(hi, lo)) - np.maximum(0, np.minimum(hi, lo)))
    fraction = overlap / (abs(hi - lo) + 1e-8)
    strength = fraction / (1 + error2 / spread**2)
    best = strength.argmax(1)
    weight = strength.max(1) * np.minimum(1, length / 160) * np.minimum(1, bright / 20)
    totals = (strength * length * np.minimum(1, bright / 18)).sum(2)
    return (1 - np.exp(-totals / 125)) @ IMPORTANCE, best, weight


def _solve(gram, size):
    # The least eigenvector encodes the normalized image-to-court matrix.
    _, eig = np.linalg.eigh(gram)
    out = np.diag([*size, 1]) @ np.linalg.pinv(eig[:, :, 0].reshape(len(gram), 3, 3))
    return out / out[:, 2, 2, None, None]


def _constrain(gram, matrices, size, weight):
    """Regularize an unseen near corner that would project behind the camera."""
    q, depth = _corners(matrices, size)
    bad = (depth < 0.01) | (q.min((1, 2)) < LOW) | (q.max((1, 2)) > HIGH)
    if not bad.any():
        return matrices
    # Follow the closest sideline toward the camera until it meets the
    # editor's boundary. Constrain that point and refit the *whole* grid.
    # The sign of the depth gradient tells left and right side views apart.
    m = matrices[bad]
    right = (m[:, 2, 0] < 0).astype(int)
    start = q[bad][np.arange(len(m)), right]
    direction = m[:, :2, 1] / size - m[:, 2, 1, None] * start
    limits = np.where(direction > 0, HIGH - 0.05, LOW + 0.05)
    steps = np.where(abs(direction) > 1e-8, (limits - start) / direction, np.inf)
    target = start + steps.min(1, keepdims=True) * direction
    c = np.column_stack([target, np.ones(len(m))])
    c[~np.isfinite(c).all(1) | (abs(c).max(1) > HIGH)] = 0
    lines = np.tile([[1, 0, 0], [0, 1, -1]], (len(m), 1, 1))
    lines[:, 0, 2] = -right
    anchor = (lines[:, :, :, None] * c[:, None, None, :]).reshape(len(m), 2, 9)
    anchor *= weight[bad, None, None] * 0.65
    matrices[bad] = _solve(gram[bad] + anchor.transpose(0, 2, 1) @ anchor, size)
    return matrices


def _refine(mats, hom, length, bright, size):
    """Iterate segment assignment and robust weighted direct linear transform.

    For a detected image endpoint p on court stripe l we have l.T @ H @ p = 0.
    Normalise by the projected line length so residuals measure pixel distance.
    """
    templates = hom.copy()
    templates[:, :, :2] /= size
    for spread in [12, 7, 5, 4, 3.5, 2.7]:
        _, best, weight = _match(mats, hom, length, bright, spread)
        lines = EQUATIONS[best]
        distance = np.linalg.norm((lines @ np.linalg.inv(mats))[:, :, :2], axis=2)
        scale = weight**0.72 / np.maximum(distance, 1e-8)
        design = (
            lines[:, :, None, :, None] * templates[None, :, :, None, :] * scale[:, :, None, None, None]
        ).reshape(len(mats), -1, 9)
        gram = design.transpose(0, 2, 1) @ design
        out = _constrain(gram, _solve(gram, size), size, scale.max(1))
        q, depth = _corners(out, size)
        safe = (depth > 0.01) & (abs(q).max((1, 2)) <= HIGH + 0.2) & (np.linalg.det(out) > 1e3)
        mats = np.where(safe[:, None, None], out, mats)
    return mats


def _distinctive_grid(ids, weight):
    """Require the doubles alley, both short lines and a centre service line.

    Merely counting matching long segments would also accept other sports'
    courts or a regularly tiled floor. Each unit of evidence corresponds to
    about 160 pixels of high contrast stripe at working resolution.
    """
    evidence = np.bincount(ids, weights=weight, minlength=len(GRID))
    alley = max(min(evidence[0:2]), min(evidence[2:4]))
    short = evidence[6:8]
    return (
        np.count_nonzero(evidence > 0.13) >= 6
        and alley > 0.40
        and min(short) > 0.30
        and sum(short) > 0.90
        and max(evidence[10:]) > 0.28
    )


def _stripe_distance(gray):
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    mask = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel) >= 10
    return cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, 3)


def _paint(distance, mats):
    """Measure each finite stripe, including fragments broken up by feet.

    Long edges alone can match a grid spanning two neighbouring courts.
    Sample uniformly in image space so near and distant stripes have the
    same vote. Offscreen samples provide no evidence for a complete court.
    """
    ends = GRID[None] @ mats[:, None].transpose(0, 1, 3, 2)
    a, b = (ends[..., :2] / ends[..., 2:]).transpose(2, 0, 1, 3)
    steps = np.linspace(0.04, 0.96, 48)[:, None, None, None]
    points = a + steps * (b - a)
    x, y = np.rint(points).astype(int).transpose(3, 0, 1, 2)
    h, w = distance.shape
    inside = (x >= 0) & (x < w) & (y >= 0) & (y < h)
    dist = distance[y.clip(0, h - 1), x.clip(0, w - 1)]
    return (np.maximum(0, 1 - dist / 5) * inside).mean(0)


def _complete_grid(paint):
    # Confirm both service lines and a centre line independently of the
    # segment fitter. Repeated stripes on other sports' floors don't suffice.
    return (
        (paint[:, :4].min(1) > 0.42)
        & (paint[:, 6:8].min(1) > 0.42)
        & (paint[:, 10:].max(1) > 0.52)
        & (paint[:, [4, 5, 8, 9]].mean(1) > 0.42)
        & (paint.mean(1) > 0.62)
    )


def refine_net(gray, segments, corners):
    """Resolve competing line grids in multi-sport halls using a visible post.

    Two edges of the near post should terminate together at net depth.
    Search for an alternative court scale around a service-line intersection,
    accepting it only if the independent pixel evidence also improves.
    """
    size = np.array(gray.shape[::-1])
    a, b = segments.reshape(-1, 2, 2).transpose(1, 0, 2)
    dx, dy = abs(a - b).T
    vertical = (dy > 0.11 * len(gray)) & (dx < 0.24 * dy)
    bottoms = np.where(a[:, 1:] > b[:, 1:], a, b)[vertical]
    if len(bottoms) < 2:
        return None
    matrix = homography(corners) @ np.diag([*(1 / size), 1])
    inverse = np.linalg.inv(matrix)
    side = int(inverse[2, 0] / inverse[2, 2] < 0)
    xy = cv2.perspectiveTransform(bottoms[None], matrix)[0]
    near = (abs(xy[:, 0] - side) < 0.14) & (abs(xy[:, 1] - 0.5) < 0.065)
    if near.sum() < 2 or np.max(np.ptp(bottoms[near], axis=0)) > 18:
        return None
    depth = np.median(xy[near, 1])
    if abs(depth - 0.5) < 0.018:
        return None
    service = 1 - SHORT if depth > 0.5 else SHORT
    scales = np.linspace(0.7, 1.0, 61)
    # Keep one service intersection fixed. Restrict changes to those which
    # place the net on the measured post, retaining 1.0 as a control.
    aligned = abs(service + scales * (0.5 - service) - depth) < 0.009
    if not aligned.any():
        return None
    scales = np.append(scales[aligned], 1.0)
    transforms = np.tile(np.eye(3), (len(scales), 1, 1))
    transforms[:, 0, 0] = transforms[:, 1, 1] = scales
    transforms[:, :2, 2] = (1 - scales[:, None]) * [side, service]
    mats = inverse @ transforms
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    mask = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel) >= 7
    scores = _support(mats, mask.astype(np.uint8))
    best = scores.argmax()
    if scores[best] <= scores[-1] + 0.025:
        return None
    corrected = _corners(mats[best : best + 1], size)[0][0]
    if cv2.contourArea(np.float32(corrected), oriented=True) >= 0.01:
        return corrected
    return None


@np.errstate(divide="ignore", invalid="ignore")
def fit_courts(img, gray, segments, found, *, full_frame=False):
    """Return supported court hypotheses and evidence from one video frame."""
    size = np.array(gray.shape[::-1])
    features = _stripes(gray, segments, full_frame)
    if features is None:
        return []
    hom, length, bright, lines = features
    if len(lines) < 14:
        hough, _ = _lines(img, full_frame=full_frame)
        if len(hough):
            lines = np.concatenate([lines, hough])
    mats, error, scale = _candidates(lines[:14], size, partial=not full_frame, full_frame=full_frame)
    if not len(mats):
        return []
    rough = np.concatenate(
        [_match(mats[k : k + 512], hom, length, bright, 7)[0] for k in range(0, len(mats), 512)]
    )
    occupancy = _player_fit(mats, scale, size, found)
    rank = rough + occupancy * 0.8 - error
    shortlist = np.argsort(-rank)[:512]
    best = shortlist[:85]
    if full_frame:
        # An empty neighbouring court has longer uninterrupted segments.
        # Reserve candidates supported by the actual paint before refinement.
        distance = _stripe_distance(gray)
        coverage = _paint(distance, mats[shortlist]).mean(1)
        best = np.union1d(best, shortlist[np.argsort(-coverage)[:24]])
    mats = _refine(mats[best], hom, length, bright, size)
    values, ids, weight = _match(mats, hom, length, bright, 2.7)
    corners, depth = _corners(mats, size)
    valid = (depth > 0.005) & (corners.min((1, 2)) >= LOW) & (corners.max((1, 2)) <= HIGH) & (values >= 4.2)
    if full_frame:
        paint = _paint(distance, mats)
        valid &= _complete_grid(paint)
        # Prefer the court in the middle when several complete grids compete.
        offset = np.linalg.norm(corners.mean(1) - 0.5, axis=1)
        values = values * 0.2 + 10 * paint.mean(1) - 3 * offset
    options = []
    for i in np.flatnonzero(valid):
        if not full_frame and not _distinctive_grid(ids[i], weight[i]):
            continue
        score = values[i] + occupancy[best[i]] * 0.8 - error[best[i]]
        options.append((corners[i], score))
    return options
