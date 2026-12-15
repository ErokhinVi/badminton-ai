"""Sample embedded two-row scores during the existing player pass.

Only digits and timestamps are retained. The position, column spacing, polarity
and lifetime of a display are measured anew for each video.
"""

from dataclasses import dataclass, field
from itertools import groupby, pairwise
from operator import itemgetter

import cv2

from .screen_digits import locations, parse


@dataclass
class _Panel:
    spot: tuple
    active: float
    samples: list = field(default_factory=list)

    def near(self, spot):
        i, x, y, z, b = spot
        j, a, c, d, f = self.spot
        return i == j and b == f and max(abs(x - a), abs(y - c), abs(z - d)) <= 0.24 * (z - y)


@dataclass(frozen=True)
class Reading:
    start: float
    end: float
    score: tuple


def _stable(samples):
    for score, pack in groupby(samples, key=itemgetter(1)):
        first = last = None
        for t, _ in pack:
            if last is None or t - last > 2.5:
                if last is not None and last - first >= 0.35:
                    yield Reading(first, last, score)
                first = t
            last = t
        if last is not None and last - first >= 0.35:
            yield Reading(first, last, score)


def _finished(score):
    a, b = score
    return max(a, b) >= 21 and (abs(a - b) >= 2 or max(a, b) >= 30)


def _winner(old, new):
    a, b = old.score
    c, d = new.score
    if (c - a, d - b) not in ((1, 0), (0, 1)):
        return None
    if _finished(old.score):
        return None
    return c > a


@dataclass(frozen=True)
class Change:
    before: Reading
    after: Reading
    upper: bool
    serving_upper: bool | None


def _games(samples):
    """Keep row orientation and service evidence local to one game."""
    readings = []
    for current in _stable(samples):
        if readings and _finished(readings[-1].score) and max(current.score) <= 2:
            if game := _changes(readings):
                yield game
            readings = []
        readings.append(current)
    if game := _changes(readings):
        yield game


def _changes(stable):
    """Treat rollbacks, multiple increments and long occlusions as breaks."""
    sequence = []
    previous = None
    for i, (before, after) in enumerate(pairwise(stable)):
        winner = _winner(before, after)
        if i + 2 < len(stable):
            following = stable[i + 2]
            if any(x < y for x, y in zip(following.score, after.score, strict=True)):
                winner = None
        if after.start - before.end > 2.5:
            winner = None
        if winner is not None:
            sequence.append(Change(before, after, winner, previous))
        previous = winner
    # Logos, clocks, static game totals and unrelated two-line text are common.
    if len(sequence) < 4 or len(sequence) < 0.65 * (len(stable) - 1) or len({p.upper for p in sequence}) < 2:
        return []
    return sequence


class ScreenScores:
    def __init__(self):
        self.items = []
        self.completed = []
        self.last = -1
        self.scan = -10

    def add(self, t, frame):
        if t - self.last < 0.45:
            return
        self.last = t
        h, w = frame.shape[:2]
        if w < 480 or h < 280:
            return
        scale = min(1280 / w, 800 / h, 1.0)
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if scale < 1.0:
            gray = cv2.resize(gray, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
        h, w = gray.shape
        a, b = round(h * 0.18), round(w * 0.32)
        self.sample(t, (gray[:a, :b], gray[:a, -b:], gray[-a:, :b], gray[-a:, -b:]))

    def sample(self, t, pieces):
        if t - self.scan >= 2:
            self.scan = t
            for j, g in enumerate(pieces):
                for spot in locations(g):
                    if len(self.items) >= 32:
                        break
                    key = (j, *spot)
                    if any(p.near(key) for p in self.items):
                        continue
                    if parse(g, *spot) is not None:
                        self.items.append(_Panel(key, t))
        active = []
        for item in self.items:
            if t - item.active > 15:
                self.completed.extend(_games(item.samples))
                continue
            active.append(item)
            j, *spot = item.spot
            read = parse(pieces[j], *spot)
            if read is None:
                continue
            item.active = t
            item.samples.append((t, read))
        self.items = active

    def games(self):
        found = self.completed + [seq for p in self.items for seq in _games(p.samples)]
        return sorted(found, key=lambda seq: seq[0].before.start)
