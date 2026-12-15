"""Cross-check competing floor grids with the elevated net on a fixed camera.

Low views often show just one complete service box. Its far service line
can be mistaken for the near one, even across many frames. A good fit
must put the tape above the *middle* of the court at the correct height.
"""

from dataclasses import dataclass, field

import cv2
import numpy as np

from .. import vision
from .camera import homography
from .court import CORNER_POINTS, LENGTH, SHORT, WIDTH
from .linefit import GRID, IMPORTANCE, fit_courts


@dataclass
class Sample:
    at: float
    gray: np.ndarray
    segments: np.ndarray | None
    people: list
    offset: np.ndarray
    scale: np.ndarray
    options: list = field(default_factory=list)
    complete: bool = False

    def all_corners(self):
        if not self.complete:
            # The normal pass stops as soon as it sees a complete grid.
            # Try incomplete grids too, but only on the disputed shots.
            image = cv2.cvtColor(self.gray, cv2.COLOR_GRAY2BGR)
            try:
                proposals = fit_courts(image, self.gray, self.segments, self.people)
            except (ValueError, np.linalg.LinAlgError):
                proposals = []
            self.options.extend(c for c, _ in proposals)
            self.complete = True
        return self.options


def _stationary(samples):
    samples = list({s.at: s for s in samples}.values())
    if len(samples) < 3:
        return []
    groups = {}
    for s in samples:
        key = (s.gray.shape, tuple(s.scale), tuple(s.offset))
        groups.setdefault(key, []).append(s)
    same = max(groups.values(), key=len)
    if len(same) < 3:
        return []
    reduced = np.stack(
        [cv2.resize(s.gray, (96, 54), interpolation=cv2.INTER_AREA).astype(np.int16) for s in same]
    )
    close = np.mean(np.abs(reduced[:, None] - reduced) < 14, axis=(2, 3)) > 0.70
    selected = close[close.sum(1).argmax()]
    if selected.sum() < max(3, len(samples) * 0.4):
        return []
    return [s for s, ok in zip(same, selected, strict=True) if ok]


def vertical(scene, aspect):
    """Image projection of one vertical metre, and metric consistency error."""
    # Recover the two metric axes from the floor homography. Vary focal
    # length, keeping the solution nearest to orthogonal, equal unit axes.
    camera = np.array([[1.0, 0.0, -0.5], [0.0, 1 / aspect, -0.5 / aspect], [0.0, 0.0, 1.0]])
    frame = camera @ scene
    f = np.geomspace(0.37, 2.1, 33)
    axes = frame[:, :, :2] / [WIDTH, LENGTH]
    vectors = np.broadcast_to(axes[:, None], (len(scene), len(f), 3, 2)).copy()
    vectors[:, :, 2, :] *= f[:, None]
    x, y = vectors.transpose(3, 0, 1, 2)
    w, h = np.linalg.norm(x, axis=2), np.linalg.norm(y, axis=2)
    metric = np.hypot((x * y).sum(2) / w / h, np.log(w / h))
    best = metric.argmin(1)
    key = np.arange(len(scene)), best
    # The signed normal to the two floor axes points up.
    up = -np.cross(x[key], y[key]) / np.sqrt(w[key] * h[key])[:, None]
    up[:, 2] /= f[best]
    rise = up @ np.linalg.inv(camera).T
    return rise, metric[key]


def _net(scene, aspect):
    # The regulation top of the net is 1.55 m above each post's foot.
    rise, error = vertical(scene, aspect)
    posts = np.array([[0, 0.5, 1.0], [1, 0.5, 1.0]]) @ scene.transpose(0, 2, 1)
    top = posts + 1.55 * rise[:, None, :]
    valid = (top[:, :, 2] > 0.001).all(1) & (posts[:, :, 2] > 0.001).all(1)
    base = posts[:, :, :2] / np.maximum(0.001, posts[:, :, 2:])
    high = top[:, :, :2] / np.maximum(0.001, top[:, :, 2:])
    return base, high, np.where(valid, error, np.inf)


def _samples(lines, size):
    """Clip finite line segments to the image, then sample in pixel space."""
    a, b = np.moveaxis(lines, -2, 0)
    d = b - a
    eps = np.where(abs(d) < 1e-8, 1e-8, d)
    u, v = -a / eps, (1 - a) / eps
    lo = np.maximum(0, np.minimum(u, v).max(-1))
    hi = np.minimum(1, np.maximum(u, v).min(-1))
    length = np.linalg.norm(d * size, axis=-1) * (hi - lo)
    steps = lo[..., None] + (hi - lo)[..., None] * np.linspace(0.045, 0.955, 42)
    pts = (a[..., None, :] + d[..., None, :] * steps[..., None]) * size
    x, y = np.rint(pts).astype(int).transpose(3, 0, 1, 2)
    return y.clip(0, size[1] - 1), x.clip(0, size[0] - 1), length


class _Background:
    def __init__(self, group):
        # Players move in and out of the way. Only keep persistent marks.
        mid = len(group) // 2
        gray = np.partition(np.stack([s.gray for s in group]), mid, axis=0)[mid]
        self.gray = gray
        self.size = np.array(gray.shape[::-1])
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
        light = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel)
        dark = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, kernel)

        def distance(mask):
            return cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 3)

        self.paint = distance(light < 9)
        self.edge = distance((light < 14) & (dark < 10))
        self.tape = distance((light < 18) | (gray < 120))

    def evidence(self, scene):
        w, h = self.size
        base, tops, error = _net(scene, w / h)
        net = np.concatenate((tops[:, None], np.stack([base, tops], axis=-2)), axis=1)
        y, x, length = _samples(net, self.size)
        unit = np.linalg.norm((base[:, 0] - base[:, 1]) * self.size, axis=1)
        scale = np.clip(unit * 0.035, 7, 30)
        tape = (1 - self.tape[y[:, 0], x[:, 0]] / scale[:, None]).clip(0, 1).mean(1)
        posts = (1 - self.edge[y[:, 1:], x[:, 1:]] / (0.65 * scale[:, None, None])).clip(0, 1).mean(2)
        # Tape can be dark against a bright floor on an elevated camera.
        rim = (1 - self.edge[y[:, 0], x[:, 0]] / scale[:, None]).clip(0, 1).mean(1)
        rim *= np.clip(length[:, 0] / 60, 0, 1)
        exposed = length[:, 0] >= 60
        tape *= np.clip(length[:, 0] / 60, 0, 1)
        posts *= np.clip(length[:, 1:] / 40, 0, 1)
        lines = GRID[None] @ scene[:, None].transpose(0, 1, 3, 2)
        y, x, length = _samples(lines[..., :2] / lines[..., 2:], self.size)
        marked = (1 - self.paint[y, x] / 4).clip(0, 1).mean(2)
        visible = length >= 24
        weights = visible * IMPORTANCE
        paint = (weights * marked).sum(1) / weights.sum(1).clip(1)
        return paint, marked, visible, tape, posts, error, rim, exposed

    def support(self, scene):
        paint, marked, visible, tape, posts, error, rim, exposed = self.evidence(scene)
        service = marked[:, 6:8]
        rating = 3 * paint + 0.25 * service.min(1) + tape + posts.mean(1) - np.minimum(0.8, 2 * error)
        # No extrapolation across two invisible service lines. One post
        # can be outside the recording in a side view.
        strong = (
            (paint > 0.72)
            & (tape > 0.55)
            & (posts.max(1) > 0.55)
            & (error < 0.25)
            & visible[:, 6:8].all(1)
            & (service.min(1) > 0.45)
            & (visible[:, :4].sum(1) >= 2)
        )
        # Two long, vivid sidelines with no short service lines, a
        # missing singles sideline and an implausible net contradict
        # this grid. Low contrast alone is never a veto.
        conflict = (
            visible[:, [0, 1, 2, 3, 6, 7]].all(1)
            & (marked[:, [0, 3]].min(1) > 0.8)
            & (marked[:, 1:3].min(1) < 0.35)
            & (service.max(1) < 0.45)
            & (tape < 0.4)
        )
        if not vision.experimental():
            return rating, strong, conflict
        # A painted rectangle can match a different sport. Reject it only
        # when independent features contradict the registration. Do not
        # penalise an offscreen net or a floor without clear markings.
        missing_net = (tape < 0.5) & ((rim < 0.5) | (posts.mean(1) < 0.5))
        missing_alleys = (
            visible[:, :4].all(1) & (marked[:, [0, 3]].min(1) > 0.8) & (marked[:, 1:3].max(1) < 0.4)
        )
        contradiction = ((paint < 0.75) & (missing_net | missing_alleys)) | (
            (error > 0.20) & (rim < 0.4) & (tape < 0.4)
        )
        conflict |= exposed & (marked.max(1) > 0.8) & contradiction
        return rating, strong, conflict


def _planes(group):
    origins, matrices = [], []
    for i, item in enumerate(group):
        for c in item.all_corners():
            try:
                matrix = np.linalg.inv(homography(c))
            except (ValueError, np.linalg.LinAlgError):
                continue
            if abs(matrix[2, 2]) < 1e-8:
                continue
            matrix /= matrix[2, 2]
            if np.min(matrix[2] @ CORNER_POINTS) <= 0.001:
                continue
            matrices.append(matrix)
            origins.append(i)
    return np.asarray(matrices), np.asarray(origins)


def _candidates(matrices, origins, bg, shift):
    # A missing baseline makes the two short lines easy to exchange.
    # Test the regulation distance in both directions. Every alternative
    # needs new evidence from the image and the occupied service boxes.
    step = matrices.copy()
    step[:, :, 2] += shift * step[:, :, 1]
    good = (step[:, 2] @ CORNER_POINTS > 0.001).all(1)
    step, origins = step[good], origins[good]
    out = []
    for i in range(0, len(step), 256):
        block = step[i : i + 256]
        block /= block[:, 2:, 2:]
        ratings, strong, _ = bg.support(block)
        for j in np.flatnonzero(strong):
            m = block[j]
            raw = m @ CORNER_POINTS
            corners = (raw[:2] / raw[2]).T
            if corners.min() >= -7 and corners.max() <= 8:
                out.append((ratings[j], origins[i + j], corners, m))
    return out


_INTERIOR = np.array([[x, y, 1.0] for x in [0.15, 0.85] for y in [SHORT, 1 - SHORT]])


def _close(floor, scenes):
    q = (floor @ scenes @ _INTERIOR.T).transpose(0, 2, 1)
    xy = q[:, :, :2] / np.where(abs(q[:, :, 2:]) > 1e-8, q[:, :, 2:], 1e-8)

    def distance(points):
        return np.linalg.norm((points - _INTERIOR[:, :2]) * [WIDTH, LENGTH], axis=2).mean(1)

    return np.minimum(distance(xy), distance(1 - xy)) < 0.5


def _occupied(matrix, group, size):
    # A partially overlapping pair confirms occupancy, but can never
    # supply the markers used to start identity tracking.
    support = 0
    for s in group:
        feet = np.array([[*p.foot, 1.0] for p in s.people if p.score >= 0.39])
        if len(feet) < size:
            continue
        pos = feet @ matrix.T
        xy = pos[:, :2] / np.where(abs(pos[:, 2:]) > 1e-6, pos[:, 2:], 1)
        inside = xy[((xy > 0.01) & (xy < 0.99)).all(1)]
        if len(inside) == size and sum(inside[:, 1] < 0.5) == size // 2:
            support += 1
    return support >= 2


def _pick(options, group, markers):
    if not options:
        return
    top = max(p[0] for p in options)
    shortlist = [p for p in options if p[0] > top - 0.55]
    scenes = np.stack([p[3] for p in shortlist])
    owners = np.array([p[1] for p in shortlist])
    if len(set(owners)) < 2:
        return
    best = None
    for rating, i, corners, m in shortlist:
        try:
            floor = homography(corners)
        except ValueError:
            continue
        selection = markers(floor, group[i].people)
        if selection is None:
            continue
        chosen, quality = selection
        key = rating + 0.07 * quality + 0.05 * len(chosen)
        if best and best[0] >= key:
            continue
        if not _close(floor, scenes[owners != i]).any():
            continue
        if not _occupied(floor, group, len(chosen)):
            continue
        best = (key, rating, i, corners, chosen)
    return best


def review(initial, samples, markers):
    group = _stationary(samples)
    if not group:
        return initial
    background = _Background(group)
    fallback = initial
    if initial:
        s = next((x for x in group if x.at == initial["at"]), None)
        if s is None:
            return initial
        old = homography((np.asarray(initial["corners"]) - s.offset) / s.scale)
        view = np.linalg.inv(old)
        if abs(view[2, 2]) < 1e-8:
            return initial
        score, sound, conflict = background.support((view / view[2, 2])[None])
        if sound[0] and score[0] >= 4.25:
            return initial
        if conflict[0]:
            fallback = None
    matrices, origins = _planes(group)
    if not len(matrices):
        return fallback
    for steps in ((0,), (1 - 2 * SHORT, 2 * SHORT - 1)):
        options = []
        for shift in steps:
            options.extend(_candidates(matrices, origins, background, shift))
        choice = _pick(options, group, markers)
        if choice:
            break
    if not choice:
        return fallback
    _, rating, i, corners, players = choice
    if initial:
        if rating < score[0] + 0.35:
            return fallback
        if (
            len(players) == len(initial["players"])
            and _close(old, np.linalg.inv(homography(corners))[None])[0]
        ):
            return initial
    return reference(group[i], corners, players)


def reference(s, corners, players):
    return {
        "at": s.at,
        "corners": (corners * s.scale + s.offset).round(6).tolist(),
        "players": [(p.foot * s.scale + s.offset).round(6).tolist() for p in players],
        "boxes": [
            (p.box.reshape(2, 2) * s.scale + s.offset).ravel().clip(0, 1).round(6).tolist() for p in players
        ],
    }


def registered_floor(frame, matrix):
    """Check a re-acquired floor after a cut, even if the wall still matches.

    Static advertising can fill an entire shot from a different camera. Its
    texture is a good feature match but has no bearing on the playing surface.
    """
    if not np.isfinite(matrix).all() or np.linalg.cond(matrix) > 1e6:
        return False
    scene = np.linalg.inv(matrix)
    if abs(scene[2, 2]) < 1e-8:
        return False
    scene /= scene[2, 2]
    depth = GRID @ scene[2]
    if not np.isfinite(depth).all() or np.min(depth) <= 0.001:
        return False
    h, w = frame.shape[:2]
    scale = min(1.0, 960 / max(h, w))
    view = cv2.resize(
        frame, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA
    )
    gray = cv2.cvtColor(view, cv2.COLOR_BGR2GRAY)
    background = _Background([Sample(0, gray, None, [], np.zeros(2), np.ones(2))])
    with np.errstate(divide="ignore", invalid="ignore"):
        paint, marked, visible, _, _, error, _, _ = background.evidence(scene[None])
    strong = visible[0] & (marked[0] >= 0.45)
    return bool(paint[0] >= 0.5 and error[0] < 0.35 and strong[:4].sum() >= 2 and strong[6:8].any())
