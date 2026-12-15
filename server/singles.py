"""Identify the preparation of a singles serve, including high, deep serves."""

from itertools import groupby
from statistics import median

from .scene_changes import across_cut
from .scoring import Stance, _depth, _distance, _part, valid


def _central(p):
    return abs(p[4] - 0.5) * 6.1


def stances(players):
    """The receiver often stands wider than the server.

    Require both players to settle in diagonal boxes. A single frame at the T
    is insufficient, and no depth ordering is assumed between opponents.
    """
    result = []
    group = []

    def finish():
        if len(group) < 4:
            return
        a, b = group[0][0], group[-1][0]
        if b[0] - a[0] < 0.35:
            return
        y = median(p[5] for p, _, _ in group)
        x = median(p[4] for p, _, _ in group)
        score = median(q for _, _, q in group)
        result.append(Stance(a[0], b[0], a[1], score, y > 0.5, (x - 0.5) * (y - 0.5) > 0))

    for t, frame in groupby(players, key=lambda p: p[0]):
        pair = [p for p in frame if valid(p)]
        if len(pair) != 2:
            continue
        server, receiver = sorted(pair, key=_central)
        if (server[5] - 0.5) * (receiver[5] - 0.5) >= 0:
            continue
        if not (1.80 <= _depth(server) <= 4.8 and 1.65 <= _depth(receiver) <= 5.3):
            continue
        margin = _central(receiver) - _central(server)
        if _central(server) > 0.53 or not 0.55 <= _central(receiver) <= 2 or margin < 0.34:
            continue
        diagonal = (server[4] - 0.5) * (receiver[4] - 0.5) < 0
        if not diagonal and _central(server) > 0.12:
            continue
        quality = min(0.9, margin) + (0.2 if diagonal else 0)
        if group and (
            group[-1][0][1] != server[1]
            or t - group[-1][0][0] > 0.31
            or _distance(group[0][0], server) > 0.42
            or _distance(group[0][1], receiver) > 0.74
        ):
            finish()
            group = []
        group.append((server, receiver, quality))
    finish()
    return result


def setup(row, poses, earliest, report):
    a, b = row["start"], row["end"]
    scores = []
    for p in poses:
        if p.start >= min(b, a + 0.30) or p.end < max(earliest, a - 1.6) or p.start < earliest - 0.55:
            continue
        if across_cut(report, min(p.start, a), max(p.end, a)):
            continue
        score = p.quality + min(0.9, p.end - p.start) - max(0, a - p.end) * 0.55
        scores.append((score, p))
    if not scores:
        return None
    quality, pose = max(scores, key=lambda item: item[0])
    if quality < 0.65 or any(v > quality - 0.3 and p.player != pose.player for v, p in scores):
        return None
    return pose


def retrieving(row, people):
    """Do not count handing the shuttle back from a corner as the next serve."""
    a, b = row["start"], row["end"]
    if b - a > 5 or (row.get("hits") or 0) > 2:
        return False
    rejected = 0
    for _, frame in groupby(_part(people, a - 0.9, a + 0.2), key=lambda p: p[0]):
        pair = [p for p in frame if valid(p)]
        if not pair:
            continue
        if len(pair) == 2:
            l, r = pair
            if (l[5] - 0.5) * (r[5] - 0.5) >= 0:
                continue
            diagonal = (l[4] - 0.5) * (r[4] - 0.5) < 0 or min(_central(l), _central(r)) < 0.2
            if diagonal and min(_depth(l), _depth(r)) > 1.65 and max(_central(l), _central(r)) < 2.35:
                return False
            if not diagonal or min(_depth(l), _depth(r)) < 1.38:
                rejected += 1
                continue
        if max(map(_central, pair)) > 2.55:
            rejected += 1
    return rejected >= 3
