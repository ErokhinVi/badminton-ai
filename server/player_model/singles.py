"""Check both sides of a singles match after a break or an end change."""

from bisect import bisect_left
from collections import defaultdict
from math import dist, hypot
from statistics import median

from .pairs import PairReview


def _anchors(frames, at, sides):
    colors = [[], []]
    sizes = [[], []]
    for t, pair in frames.items():
        if abs(t - at) > 8 or len(pair) != 2:
            continue
        if not all(
            p is not None and p.row[1] >= 0 and (sides[p.row[1]] > 0) == side and p.row[6] >= 0.55
            for side, p in pair.items()
        ):
            continue
        for p in pair.values():
            i = p.row[1]
            colors[i].append(p.shirt)
            sizes[i].append(p.stature)
    if min(map(len, colors)) < 6:
        return
    shirts = [tuple(map(median, zip(*samples, strict=True))) for samples in colors]
    if dist(*shirts) < 0.35:
        return
    for i, group in enumerate(colors):
        margin = [dist(p, shirts[1 - i]) - dist(p, shirts[i]) for p in group]
        if sum(v > 0.15 for v in margin) < 0.75 * len(group):
            return
    return shirts, list(map(median, sizes))


def _identity(p, shirts, sizes):
    if p is None or p.row[6] < 0.5 or abs(p.row[5] - 0.5) < 0.065:
        return
    a, b = (dist(p.shirt, q) for q in shirts)
    i = int(b < a)
    if min(a, b) > 0.48 or abs(a - b) < 0.12 or abs(p.stature - sizes[i]) > 0.45:
        return
    return i


def _evidence(frames, anchor):
    """Both players have to agree over independent observations."""
    observations = []
    for t, pair in sorted(frames.items()):
        if len(pair) != 2:
            continue
        far, near = (_identity(pair[key], *anchor) for key in (False, True))
        if near is None or far is None or near == far:
            continue
        observations.append((t, near))
    runs = []
    for t, i in observations:
        if not runs or runs[-1][-1][1] != i or t - runs[-1][-1][0] > 0.7:
            runs.append([])
        runs[-1].append((t, i))
    return [(t, i) for run in runs if len(run) >= 6 and run[-1][0] - run[0][0] >= 0.65 for t, i in run]


def _near_at(confirmed, t):
    j = bisect_left(confirmed, t, key=lambda item: item[0])
    if j < len(confirmed) and confirmed[j][0] == t:
        return confirmed[j][1]
    # Do not project identities through a transition or a long gap.
    if 0 < j < len(confirmed):
        (a, i), (b, k) = confirmed[j - 1 : j + 1]
        if b - a <= 12 and i == k:
            return i


def _continuous(a, b):
    dt = b.row[0] - a.row[0]
    return 0 < dt < 0.32 and hypot((a.row[4] - b.row[4]) * 6.1, (a.row[5] - b.row[5]) * 13.4) <= max(
        0.6, 9 * dt
    )


class SinglesReview(PairReview):
    """A fixed end alone cannot identify a player after a joint disappearance."""

    def apply(self, rows, wrists, sides, at, aspect):
        if len(sides) != 2 or sides[0] * sides[1] >= 0:
            return
        frames = defaultdict(dict)
        for t, i, *_ in rows:
            p = self.assigned.get((t, i))
            if p is not None and p.row[5] is not None:
                side = p.row[5] > 0.5
                frames[t][side] = p if self.occupied[t, side] == 1 and (t, side) not in self.unused else None
        for (t, side), spare in self.unused.items():
            if not self.occupied[t, side]:
                frames[t][side] = spare
        anchor = _anchors(frames, at, sides)
        if not anchor:
            return
        confirmed = _evidence(frames, anchor)
        if not confirmed:
            return
        swaps = set()
        for t, pair in frames.items():
            if t == at:
                continue
            near = _near_at(confirmed, t)
            if near is None:
                continue
            assigned = [p for p in pair.values() if p is not None and p.row[1] >= 0]
            if assigned and all((p.row[1] == near) != (p.row[5] > 0.5) for p in assigned):
                swaps.add(t)
        for points in (rows, wrists):
            if points is not None:
                for p in points:
                    if p[0] in swaps:
                        p[1] = 1 - p[1]
        # Only recover observed, uniquely identified poses between neighbours.
        for j in range(1, len(confirmed) - 1):
            t, near = confirmed[j]
            prev, i = confirmed[j - 1]
            after, k = confirmed[j + 1]
            if near != i or near != k or t == at:
                continue
            for side, p in frames[t].items():
                if (
                    p.row[1] >= 0
                    or not _continuous(frames[prev][side], p)
                    or not _continuous(p, frames[after][side])
                ):
                    continue
                player = near if side else 1 - near
                rows.append([t, player, *p.row[2:]])
                if wrists is not None:
                    wrists.extend([t, player, *xy] for xy in p.wrists)
        for points in (rows, wrists):
            if points is not None:
                points.sort(key=lambda p: p[0])
