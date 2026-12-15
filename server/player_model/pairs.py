"""Reconcile two similar uniforms after occlusion, without using faces or named profiles.

The two admissible assignments at one timestamp are the saved order and its
reverse. The marked frame fixes the order. Learn footwear contrast within
this recording only, and require joint observations before changing names.
"""

from collections import Counter, defaultdict
from dataclasses import dataclass
from math import hypot, isfinite, log, nan
from statistics import median


@dataclass(slots=True)
class _View:
    row: list
    shirt: tuple
    shoe: float
    dark: float
    stature: float
    height: float
    wrists: tuple = ()


def _distance(a, b):
    return hypot(*(x - y for x, y in zip(a.shirt, b.shirt, strict=True)))


def _together(a, b):
    y, z = a.row[5], b.row[5]
    return y is not None and z is not None and (y - 0.5) * (z - 0.5) > 0


def _anchor(frames, at, ids):
    """Order of the two footwear tones at the marked frame."""
    ref = []
    for t, frame in frames.items():
        if abs(t - at) > 6 or len(frame) != 2:
            continue
        a, b = (frame[i] for i in ids)
        if not _together(a, b) or min(a.row[6], b.row[6]) < 0.52:
            continue
        diff = a.dark - b.dark
        light = a.shoe - b.shoe
        if isfinite(diff) and isfinite(light):
            ref.append((diff, light, _distance(a, b)))
    if len(ref) < 8:
        return
    dark, light, uniform = (median(items) for items in zip(*ref))
    if abs(dark) < 0.28 or not uniform <= 0.20 or light * dark > 0:
        return
    sign = 1 if dark > 0 else -1
    if sum(value * sign > 0.1 for value, _, _ in ref) >= 0.75 * len(ref):
        return sign


def _profiles(frames):
    """Calibrate each end independently. Light reflects differently at the far baseline."""
    samples = {False: [], True: []}
    for frame in frames.values():
        if len(frame) != 2:
            continue
        a, b = frame.values()
        if not _together(a, b) or min(a.row[6], b.row[6]) < 0.5 or _distance(a, b) > 0.28:
            continue
        if isfinite(a.dark) and isfinite(b.dark):
            samples[a.row[5] > 0.5].append((min(a.dark, b.dark), max(a.dark, b.dark)))
    profiles = {}
    for near, values in samples.items():
        if len(values) < 24:
            continue
        low, high = map(sorted, zip(*values))
        a, b = median(low), median(high)
        # A single shoe means little when the two distributions overlap.
        if b - a > 0.25 and high[len(high) // 4] - low[len(low) * 3 // 4] > 0.075:
            profiles[near] = a, b
    return profiles


def _appearance(frame, ids, sign, profiles):
    """Positive evidence favours keeping the original names."""
    if len(frame) == 2:
        a, b = (frame[i] for i in ids)
        if (
            not _together(a, b)
            or (a.row[5] > 0.5) not in profiles
            or min(a.row[6], b.row[6]) < 0.5
            or not isfinite(a.dark - b.dark)
            or abs(a.dark - b.dark) < 0.12
            or min(a.dark, b.dark) >= 0.5
            or _distance(a, b) > 0.28
        ):
            return 0.0
        return min(1.0, max(-1.0, (a.dark - b.dark) * sign / 0.30))
    ((i, person),) = frame.items()
    y = person.row[5]
    if y is None or not isfinite(person.dark) or person.row[6] < 0.5:
        return 0.0
    profile = profiles.get(y > 0.5)
    if not profile:
        return 0.0
    low, high = profile
    vote = sign * (2 * (person.dark - low) / (high - low) - 1)
    return (0.4 if i == ids[0] else -0.4) * max(-1.0, min(1.0, vote))


def _link(frame, previous, dt, aspect):
    """Cost of changing labels. Follow continuous feet even if a number flickers."""
    if dt > 0.65:
        return 0.0
    if dt > 0.24:
        return 1.0
    same = crossed = 0.6
    for i, p in frame.items():
        for j, q in previous.items():
            distance = hypot((p.row[2] - q.row[2]) * aspect, p.row[3] - q.row[3])
            step = distance / max(p.height, q.height, 0.001)
            if i == j:
                same = min(same, step)
            else:
                crossed = min(crossed, step)
    if len(frame) == len(previous) == 1:
        # A player may be briefly hidden behind their partner. Distant feet in two
        # successive frames belong to different people, even in a merged detection.
        ((i, p),), ((j, q),) = frame.items(), previous.items()
        if min(p.row[6], q.row[6]) < 0.45 and same < crossed:
            return 1.5
        if _together(p, q) and hypot((p.row[4] - q.row[4]) * 6.1, (p.row[5] - q.row[5]) * 13.4) > max(
            1.0, 10 * dt
        ):
            return 12.0 if i != j else -12.0
    if min(same, crossed) > 0.30:
        return 1.0
    if min(same, crossed) < 0.17 and abs(same - crossed) > 0.12:
        return 12.0 if same < crossed else -12.0
    return 2.5 if same < crossed else 0.4


def _switches(frames, ids, at, aspect, sign):
    profiles = _profiles(frames)
    previous = None
    keep = swap = 0.0
    path = []
    for t, frame in frames.items():
        vote = _appearance(frame, ids, sign, profiles)
        cost = _link(frame, frames[previous], t - previous, aspect) if previous is not None else 0.0
        path.append((t, swap + cost < keep, swap <= keep + cost, vote, cost))
        # Prefer the tracker on ties. The reference assignment is immutable.
        keep, swap = min(keep, swap + cost), min(swap, keep + cost) + vote + 0.03
        if abs(t - at) < 0.8:
            swap = float("inf")
        previous = t

    changed = set()
    reverse = swap < keep
    run = []
    joint = total = 0.0
    for t, to_keep, to_swap, vote, cost in reversed(path):
        before = to_swap if reverse else to_keep
        if reverse:
            run.append(t)
            total += vote
            if len(frames[t]) == 2:
                joint += vote
        # A continuous motion can carry a correction through an occlusion.
        # Neither an isolated dark patch nor a lone player can initiate one.
        follows_motion = (before != reverse) == (cost < 0)
        if not cost or not follows_motion:
            if joint <= -2.0 and total <= -6.0:
                changed.update(run)
            run = []
            joint = total = 0.0
        reverse = before
    return changed


def _compatible(a, b, aspect):
    """Two distinctly visible teammates. Both positions must be real measurements."""
    p, q = a.row, b.row
    if min(p[6], q[6]) < 0.5 or p[5] is None or q[5] is None:
        return False
    if min(abs(p[5] - 0.5), abs(q[5] - 0.5)) < 0.055 or min(q[4], q[5], 1 - q[4], 1 - q[5]) < 0.015:
        return False
    if not isfinite(a.dark - b.dark) or abs(a.dark - b.dark) < 0.15 or min(a.dark, b.dark) >= 0.5:
        return False
    if abs(a.stature - b.stature) > 0.25 or _distance(a, b) > 0.22:
        return False
    if hypot((p[4] - q[4]) * 6.1, (p[5] - q[5]) * 13.4) < 0.65:
        return False
    return hypot((p[2] - q[2]) * aspect, p[3] - q[3]) >= 0.26 * max(a.height, b.height)


def _partners(frames, unused, occupied, ids, at, aspect):
    """Try a unique unassigned pose only over a sustained run on the same end."""
    runs = []
    previous = None
    for t, frame in frames.items():
        if len(frame) != 1 or t == at:
            continue
        ((i, person),) = frame.items()
        y = person.row[5]
        if y is None:
            continue
        if occupied[t, y > 0.5] != 1 or not occupied[t, y <= 0.5]:
            continue
        spare = unused.get((t, y > 0.5))
        if spare is None or not _compatible(person, spare, aspect):
            continue
        q = spare.row
        if (
            previous is None
            or t - previous[0] > 0.3
            or i != previous[1]
            or hypot((previous[4] - q[4]) * 6.1, (previous[5] - q[5]) * 13.4) > 8 * (t - previous[0])
        ):
            runs.append([])
        runs[-1].append((t, sum(ids) - i, spare))
        previous = [t, i, *q[2:]]
    return [(t, i, p) for run in runs if len(run) >= 3 for t, i, p in run]


class PairReview:
    """Short-lived descriptors for the current video. No crops or profiles are stored."""

    def __init__(self):
        self.assigned = {}
        self.unused = {}
        self.occupied = Counter()

    def add(self, row, observation):
        t, i, _, _, _, y, score = row
        if i < 0 and (score < 0.45 or y is None):
            return
        person = observation.person
        view = _View(
            row,
            tuple(person.shirt),
            person.shoes if person.shoes is not None else nan,
            person.sole if person.sole is not None else nan,
            log(max(observation.stature, 0.001)),
            person.height,
            tuple(person.wrists) if i < 0 else (),
        )
        if i < 0:
            key = t, y > 0.5
            self.unused[key] = None if key in self.unused else view
        else:
            self.assigned[t, i] = view
            self.occupied[t, observation.court[1] > 0.5] += 1

    def apply(self, rows, wrists, sides, at, aspect):
        replacements = {}
        extra, hands = [], []
        for side in (-1, 1):
            ids = tuple(i for i, value in enumerate(sides) if value == side)
            if len(ids) != 2:
                continue
            frames = defaultdict(dict)
            for t, i, *_ in rows:
                if i in ids and (t, i) in self.assigned:
                    frames[t][i] = self.assigned[t, i]
            sign = _anchor(frames, at, ids)
            if not sign:
                continue
            additions = _partners(frames, self.unused, self.occupied, ids, at, aspect)
            for t, i, view in additions:
                frames[t][i] = view
            changes = _switches(frames, ids, at, aspect, sign)
            for t in changes:
                for i in ids:
                    replacements[t, i] = sum(ids) - i
            for t, i, view in additions:
                a, b = (frames[t][j] for j in ids)
                order = -sign if t in changes else sign
                if (a.dark - b.dark) * order < 0.15:
                    continue
                player = replacements.get((t, i), i)
                extra.append([t, player, *view.row[2:]])
                hands.extend([t, player, *point] for point in view.wrists)
        for target, added in ((rows, extra), (wrists, hands)):
            if target is None:
                continue
            if replacements:
                for p in target:
                    p[1] = replacements.get((p[0], p[1]), p[1])
            if added:
                target.extend(added)
                target.sort(key=lambda p: p[0])
