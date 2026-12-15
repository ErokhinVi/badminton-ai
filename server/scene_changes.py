"""Identify hard scene changes which break next-service evidence.

Use adjacent samples from the existing pose pass. A missing player or
a pan does not count as an edit. Only keep the times of confirmed cuts.
"""

from bisect import bisect_left, bisect_right
from itertools import pairwise
from statistics import median

import cv2
import numpy as np


def _thumbnail(image):
    small = cv2.resize(image, (160, 96), interpolation=cv2.INTER_LINEAR)
    return cv2.resize(small, (40, 24), interpolation=cv2.INTER_AREA)


def _content(image):
    active = cv2.findNonZero(cv2.inRange(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), 12, 255))
    if active is None:
        return None
    x, y, w, h = cv2.boundingRect(active)
    if min(w, h) < 6:
        return None
    return image[y : y + h, x : x + w]


def _turned(a, b):
    """Match the image on either side of a phone's automatic quarter turn."""
    before, after = _content(a), _content(b)
    if before is None or after is None:
        return False
    h, w = before.shape[:2]
    i, j = after.shape[:2]
    ratio = (w * i) / (h * j)
    if 0.6 < ratio < 1 / 0.6:
        return False
    # Infer the active aspect ratio from the two reciprocal views.
    aspect = float(np.clip(np.sqrt(ratio), 0.5, 2))
    target = cv2.resize(after, (24, 24), interpolation=cv2.INTER_AREA)
    for code in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE):
        source = cv2.resize(cv2.rotate(before, code), (24, 24), interpolation=cv2.INTER_AREA)
        for angle in (0, -7, 7):
            # Compensate for non-square thumbnail pixels before testing tilt.
            matrix = cv2.getRotationMatrix2D((11.5, 11.5), angle, 1)
            matrix[0, 1] *= aspect
            matrix[1, 0] /= aspect
            matrix[:, 2] = 11.5 - matrix[:, :2] @ [11.5, 11.5]
            aligned = cv2.warpAffine(source, matrix, (24, 24), borderMode=cv2.BORDER_REPLICATE)
            template = aligned[3:-3, 3:-3]
            if np.max(cv2.meanStdDev(template)[1]) < 12:
                continue
            _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(target, template, cv2.TM_CCOEFF_NORMED))
            if score < 0.80:
                continue
            match = target[y : y + 18, x : x + 18]
            if max(cv2.mean(cv2.absdiff(match, template))[:3]) < 25:
                return True
    return False


def _jump(a, b, delta):
    # The change must affect the background, not just a player.
    if cv2.countNonZero(cv2.inRange(delta, 35, 255)) < 0.4 * delta.size:
        return False
    # Auto exposure can lift most of the picture at once. Check residuals
    # around a global brightness shift as well as a shift in colour content.
    earlier = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY)
    later = cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
    if cv2.matchTemplate(earlier, later, cv2.TM_CCOEFF_NORMED)[0, 0] > 0.8:
        return False
    gray = earlier.astype(np.int16) - later
    if np.count_nonzero(np.abs(gray - np.median(gray)) >= 18) < 0.3 * gray.size:
        return False
    hist = [cv2.calcHist([im], [0, 1, 2], None, [6, 6, 6], [0, 256, 0, 256, 0, 256]) for im in (a, b)]
    return cv2.compareHist(*hist, cv2.HISTCMP_BHATTACHARYYA) > 0.25 and not _turned(a, b)


class SceneChanges:
    def __init__(self):
        self.last = None
        self.delta = None
        self.pending = None
        self.candidates = []

    def add(self, t, frame):
        self.observe(t, _thumbnail(frame))

    def observe(self, t, small):
        before, self.last = self.last, small
        if before is None:
            return
        delta = cv2.cvtColor(cv2.absdiff(before, small), cv2.COLOR_BGR2GRAY)
        current = cv2.mean(delta)[0]
        if self.pending is not None and current * 2 < self.delta:
            self.candidates.append(self.pending)
        self.pending = None
        # A hard cut is a single abrupt change, unlike sustained motion.
        if self.delta is not None and current > max(28, 2 * self.delta) and _jump(before, small, delta):
            self.pending = t
        self.delta = current

    def confirmed(self, projections):
        times = [p[0] for p in projections]
        result = []
        # The registered playing surface must also disappear. Do not rely
        # on missing positions outside a known stretch of footage.
        for t in self.candidates:
            i = bisect_left(times, t)
            if 0 < i < len(times) and times[i] - times[i - 1] > 0.55:
                result.append(t)
        return result


def across_cut(report, start, end):
    """Can the next recorded service belong to a different passage of play?"""
    changes = report.get("sceneCuts", ())
    i = bisect_right(changes, start)
    return i < len(changes) and changes[i] <= end


def registered_spans(spans, changes, projections, players, candidates=()):
    """Separate court footage from inserts on frequently edited recordings."""
    if len(changes) < 4 or len(spans) < 3 or not players or not projections:
        return spans
    times = [p[0] for p in projections]
    footfalls = sorted(p[0] for p in players if p[1] >= 0 and p[4] is not None and p[6] >= 0.35)

    def support(stamps, a, b):
        return bisect_left(stamps, b) - bisect_left(stamps, a)

    def covering(a, b):
        return support(times, a, b) >= 4 and support(footfalls, a, b) >= 4

    durations = [b - a for a, b in spans if covering(a, b)]
    covered = len(durations)
    if covered < 3 or 2 * covered < len(spans):
        return spans
    typical = median(durations)

    # At either end there is no court on the other side of a cut to
    # confirm it. Require an extra intervening edit there.
    def separated(a, b):
        lower = bisect_left(times, a)
        upper = bisect_left(times, b)
        mid = (a + b) / 2
        if not lower:
            return (
                upper < len(times)
                and bisect_right(candidates, times[upper] + 0.15) - bisect_left(candidates, mid) >= 2
            )
        if upper == len(times):
            return bisect_right(candidates, mid) - bisect_left(candidates, times[lower - 1] - 0.15) >= 2
        return bisect_right(changes, times[upper] + 0.15) > bisect_left(changes, times[lower - 1] - 0.15)

    result = []
    edited = 0
    for start, end in spans:
        left = bisect_right(changes, start)
        right = bisect_left(changes, end)
        boundaries = [start, *changes[left:right], end]
        pieces = []
        for a, b in pairwise(boundaries):
            if b - a < 0.8 or not covering(a, b):
                continue
            # Allow for the interval between pose samples at the start.
            # End just before the cut so a replay cannot supply a landing.
            u = a if a == start else round(max(start, a - 0.12), 4)
            v = b if b == end else round(b - 0.04, 4)
            pieces.append((u, v))
        if len(pieces) == 1:
            a, b = pieces[0]
            if a - start < 0.45:
                a = start
            if end - b < 0.45:
                b = end
            if (a == start or support(times, start, a) <= 2) and (b == end or support(times, b, end) <= 2):
                result.append((a, b))
                if (start, end) != (a, b):
                    edited += 1
                continue
        # Keep low-confidence footage unless there is also a separate edit.
        if (
            not pieces
            and end - start < typical
            and support(times, start, end) <= 2
            and not support(footfalls, start, end)
            and separated(start, end)
        ):
            continue
        result.append((start, end))
    return result if edited >= 2 and len(result) >= 3 else spans
