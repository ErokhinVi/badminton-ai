"""Confirm points near the ends of a recording with a visible manual scoreboard.

Compare the two groups of yellow digits across several frames. No OCR,
predefined screen coordinates, camera orientation or starting score. Only
keep normalized strokes in memory while analysing the current recording.
"""

import itertools
from dataclasses import dataclass

import cv2
import numpy as np

_Y, _X = np.mgrid[:40, :15]


def _normalize(im):
    """Align the strokes of a single score field, including skew."""
    total = im.sum()
    mx = (im * _X).sum() / total
    my = (im * _Y).sum() / total
    xx, yy = _X - mx, _Y - my
    vy = (yy**2 * im).sum() / total
    shear = (yy * xx * im).sum() / total / (vy + 0.5)
    vx = (((xx - shear * yy) ** 2) * im).sum() / total
    dy = (_Y[6:-6] - 20) * np.sqrt(vy) / 6
    dx = (_X[6:-6] - 7) * np.sqrt(vx + 2) / 3.3 + dy * shear
    field = cv2.remap(im, (dx + mx).astype(np.float32), (dy + my).astype(np.float32), cv2.INTER_LINEAR)
    return field.ravel() / max(0.01, np.linalg.norm(field))


def _digits(tile, ratio):
    gray = cv2.cvtColor(tile, cv2.COLOR_BGR2GRAY)
    if np.mean(gray[4:35, 4:52] < 74) < 0.36:
        return
    b, g, r = cv2.split(tile.astype(np.float32))
    y = np.minimum(g, r)
    d = y - b
    if np.mean(d[8:32, 6:50] > 38) <= 0.054:
        return
    color = np.clip((y - 70) / 135, 0, 1) * np.clip((d - 1) / 36, 0, 1)
    color *= np.clip(20 / ratio + 0.8 - abs(_Y[:, 0, None] - 20), 0, 1)
    fields = (color[:, 6:21], color[:, 35:50])
    if not all(18 < x.sum() < 300 for x in fields):
        return
    return np.stack([_normalize(field) for field in fields])


def _find(frame, scale, post):
    b, g, r = cv2.split(frame)
    y = cv2.min(r, g)
    d = cv2.subtract(y, b)
    mask = cv2.bitwise_and(cv2.inRange(y, 105, 255), cv2.inRange(d, 20, 255))
    if cv2.countNonZero(mask) < 12:
        return
    k = max(3, round(scale * 0.011)) | 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    blob = cv2.dilate(mask, kernel)
    contours, _ = cv2.findContours(blob, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for cnt in contours:
        x, y, w, h = cv2.boundingRect(cnt)
        if min(w, h) < 0.015 * scale or max(w, h) > 0.145 * scale:
            continue
        pts = cv2.findNonZero(mask[y : y + h, x : x + w])
        if pts is None or len(pts) < max(12, scale**2 * 0.000045):
            continue
        pts = pts.reshape(-1, 2) + [x, y]
        (cx, cy), (width, height), angle = cv2.minAreaRect(pts.astype(np.float32))
        if post is not None and (
            abs(cx - post[0]) > 0.17 * scale or not 0.055 * scale < post[1] - cy < 0.38 * scale
        ):
            continue
        if height > width:
            angle -= 90
            height, width = width, height
        angle = (angle + 90) % 180 - 90
        width += 1
        height += 1
        if not (
            1.24 < width / height < 3.6
            and 0.010 * scale < height
            and 0.020 * scale < width < 0.069 * scale
            and abs(angle) < 58
        ):
            continue
        rotate = cv2.getRotationMatrix2D((cx, cy), angle, 40 / width)
        rotate[:, 2] += np.array([28, 20]) - [cx, cy]
        tile = cv2.warpAffine(frame, rotate, (56, 40))
        digits = _digits(tile, width / height)
        if digits is not None:
            yield digits


@dataclass
class _View:
    fields: np.ndarray
    quality: float
    count: int
    same: bool = False


def _observe(times, cards, lo, hi):
    subset = cards[(times >= lo) & (times <= hi)]
    if len(subset) < 2:
        return
    median = np.median(subset, axis=0)
    median /= np.maximum(np.linalg.norm(median, axis=-1, keepdims=True), 0.01)
    consistent = (subset * median).sum(2).min(axis=1) > 0.75
    if consistent.sum() < 2:
        return
    avg = subset[consistent].mean(0)
    q = np.linalg.norm(avg, axis=1)
    # A tilted card can momentarily distort one numeral. Require
    # multiple individual frames to agree with the consensus shape.
    good = subset[consistent]
    equal = (good[:, 0] * good[:, 1]).sum(1) > 0.965
    when = times[(times >= lo) & (times <= hi)][consistent]
    same = equal.sum() >= 4 and equal.mean() >= 0.25 and np.ptp(when[equal]) >= 0.35
    return _View(avg / q[:, None], float(q.min()), int(consistent.sum()), bool(same))


def _changed(a, b):
    if a is None or b is None or min(a.quality, b.quality) <= 0.93:
        return None
    diff = 1.0 - (a.fields * b.fields).sum(1)
    if min(diff) < 0.03 and abs(diff[1] - diff[0]) > 0.026:
        return bool(diff[1] > diff[0])
    return None


def _late_change(before, later):
    # A hand over the board can change one field briefly. Require
    # several observations of the same new glyph at a stable scale.
    if before is None or before.quality < 0.93 or len(later) < 4:
        return None
    diff = 1.0 - (later * before.fields).sum(2)
    lo, hi = diff.min(1), diff.max(1)
    clear = (lo < 0.032) & (hi > 0.05) & ((hi - lo) > 0.025)
    if clear.sum() < 4:
        return None
    flips = np.argmax(diff[clear], axis=1)
    if len(np.unique(flips)) > 1:
        return None
    side = int(flips[0])
    glyph = later[clear, side]
    consistent = (glyph @ glyph.T > 0.90).sum(axis=1)
    if consistent.max() < max(4, 0.6 * len(glyph)):
        return None
    # A shift caused by the angle of the board can affect many frames.
    # Require the consensus glyph to move farther from its old shape
    # than the scatter already observed within either stable reading.
    center = glyph.mean(axis=0)
    quality = np.linalg.norm(center)
    if quality <= 0 or (center @ before.fields[side]) / quality >= min(quality, before.quality):
        return None
    return bool(side)


def _settled_change(times, cards, last, expected):
    """Check that the old pair of glyphs did not reappear after a supposed flip.

    A swinging board can distort a single digit for several frames. Compare
    pairs of views with a nearly identical second field as a control.
    """
    if expected is None:
        return None
    before = cards[(times >= last.t - 2.6) & (times <= max(last.t + 0.75, last.end - 0.7))]
    later = (times >= last.end + 1) & (times <= last.end + 12)
    after = cards[later]
    if min(len(before), len(after)) < 4:
        return None
    prior = before[:: max(1, len(before) // 48)]
    diffs = [1 - prior[:, i] @ after[:, i].T for i in (0, 1)]
    unchanged = ((diffs[0] < 0.035) & (diffs[1] < 0.035)).any(axis=0)
    # Only observations beyond the last clear view of the old score count.
    returned = np.flatnonzero(unchanged)
    start = returned[-1] + 1 if len(returned) else 0
    stable = []
    for side in (0, 1):
        changed, fixed = diffs[side], diffs[1 - side]
        clear = (fixed < 0.035) & (changed > 0.05) & ((changed - fixed) > 0.025)
        support = clear.sum(axis=0) >= 3
        support[:start] = False
        if support.sum() < 4 or np.ptp(times[later][support]) < 0.45:
            continue
        stable.append(bool(side))
    return expected if stable == [expected] else None


def _opening_change(early, target, side):
    """Match one clear flip across a pan with the unchanged card as a control."""
    if len(early) < 8:
        return
    times = np.asarray([t for t, _ in early])
    fields = np.stack([z for _, z in early])
    delta = 1 - (fields * target).sum(2)
    after = delta[:, side] < 0.075
    if after.sum() < 4 or ((delta.max(1) < 0.12) & after).sum() < 3 or np.ptp(times[after]) < 0.7:
        return
    i = int(np.flatnonzero(after)[0])
    if i < 4 or np.count_nonzero(delta[i:, side] > 0.14) > 1:
        return
    before = np.flatnonzero(delta[:i, side] > 0.14)
    if len(before) < 4:
        return
    # Compare like angles across several images, not just averages.
    # A shift in perspective can change the shape of the smaller digit.
    fixed = 1 - side
    unchanged = fields[before, fixed] @ fields[after, fixed].T
    changed = fields[before, side] @ fields[after, side].T
    anchors = ((unchanged > 0.96) & (changed < 0.87)).sum(1) >= 2
    if anchors.sum() < 2:
        return
    prior = fields[before, side].mean(0)
    prior /= max(0.01, np.linalg.norm(prior))
    matches = before[fields[before, side] @ prior > 0.90]
    # Ignore an isolated tilted card while the umpire turns a page.
    if len(matches) < 4:
        return
    same = times[matches]
    last = np.flatnonzero(np.diff(same) < 0.5)
    if not len(last):
        return
    end = same[last[-1] + 1]
    if end - same[0] < 0.6 or not 0.3 < times[i] - end < 5.0:
        return
    return float(same[0]), float(end)


def _unregistered(path, until):
    """Short opening pan before the court can be projected into the frame."""
    from .video import open_video

    reader = open_video(path)
    try:
        fps = reader.get(cv2.CAP_PROP_FPS)
        if not 0 < fps <= 120:
            return []
        step = max(1, round(fps / 7.5))
        seen = []
        for k in range(round(fps * until)):
            if not reader.grab():
                return []
            if k % step:
                continue
            ok, frame = reader.retrieve()
            if not ok:
                return []
            panels = list(_find(frame, 0.65 * frame.shape[1], None))
            if len(panels) > 1:
                return []
            if panels:
                seen.append((k / fps, panels[0]))
        return seen
    finally:
        reader.release()


class ScoreCards:
    def __init__(self):
        self.posts = [[], []]
        self.last = -1.0

    def add(self, t, frame, floor):
        # Scan sparsely until there is a card. When the umpire rotates
        # the board, a readable change may last only a few frames.
        active = any(bank and 0 <= t - bank[-1][0] < 3.0 for bank in self.posts)
        if 0 <= t - self.last < (0.10 if active else 0.36):
            return
        self.last = t
        h, w = frame.shape[:2]
        inverse = cv2.invert(floor)[1]
        ends = cv2.perspectiveTransform(np.array([[[-0.07, 0.5], [1.07, 0.5]]]), inverse)[0] * [w, h]
        scale = np.linalg.norm(ends[1] - ends[0]) / 1.14
        if not 0.075 * w < scale < 1.6 * w:
            return
        scale = min(scale, 0.65 * w)
        for bank, (x, y) in zip(self.posts, ends, strict=True):
            a, b = max(0, round(x - 0.24 * scale)), max(0, round(y - 0.45 * scale))
            c, d = min(w, round(x + 0.24 * scale)), min(h, round(y + 0.02 * scale))
            if c - a < 20 or d - b < 25:
                continue
            fields = list(_find(frame[b:d, a:c], scale, (x - a, y - b)))
            if len(fields) == 1:
                bank.append((t, fields[0]))

    def _history(self, game):
        banks = [bank for bank in self.posts if len(bank) >= 6]
        if len(game) < 2 or len(banks) != 1:
            return
        times = np.asarray([t for t, _ in banks[0]])
        cards = np.stack([z for _, z in banks[0]])
        views = [_observe(times, cards, s.t - 2.6, max(s.t + 0.75, s.end - 0.7)) for s in game]
        end = game[-1].end
        views.append(_observe(times, cards, end + 1.0, end + 9.0))
        changes = [_changed(a, b) for a, b in itertools.pairwise(views)]
        # Infer which card represents which end from *past* uncontested
        # transitions. Ignore a second board or conflicting orientations.
        votes = [
            change == b.near
            for a, b, change in zip(game, game[1:], changes)
            if change is not None
            and b.near is not None
            and not b.disputed
            and a.home == b.home
            and a.source == "service"
        ]
        if not votes or max(votes.count(True), votes.count(False)) < 0.85 * len(votes):
            return
        return times, cards, views, changes, votes

    def opening(self, game, path, visible):
        """One partial rally before the first registered service.

        Require both the observed server and the later orientation of the
        same board to support the change. Never guess a missing server.
        """
        first = game[0]
        if not (path and first.serving is not None and 4 < visible < 20 and 0 <= first.t - visible < 3):
            return
        evidence = self._history(game)
        if not evidence:
            return
        times, cards, _, _, votes = evidence
        if len(votes) < 3 or len(set(votes)) != 1 or not 0 <= times[0] - visible < 1.0 or times[0] > first.t:
            return
        side = int(first.near == votes[0])
        return _opening_change(_unregistered(path, visible), cards[0], side)

    def read(self, game):
        """Return the tied-score anchor and the end winning the final point."""
        evidence = self._history(game)
        if not evidence:
            return None, None
        times, cards, views, changes, votes = evidence
        end = game[-1].end
        orientation = votes.count(True) > votes.count(False)
        tie = None
        if len(votes) >= 3:
            for i, view in enumerate(views[:-1]):
                if (
                    view
                    and view.count >= 4
                    and view.fields[0] @ view.fields[1] > 0.97
                    and (view.quality > 0.94 or (view.same and view.quality > 0.90))
                ):
                    tie = i
                    break
        change = changes[-1]
        if change is None:
            change = _late_change(views[-2], cards[(times >= end + 1.0) & (times < end + 12.0)])
        change = _settled_change(times, cards, game[-1], change)
        # On a very short clip we need the same card to turn twice.
        if change is not None and (
            len(votes) >= 3 or (changes[-2] == change and game[-2].source == "service")
        ):
            return tie, change == orientation
        return tie, None
