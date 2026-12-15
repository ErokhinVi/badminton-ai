"""Final checks for fragmented points and play from adjacent courts."""

from bisect import bisect_left
from itertools import pairwise
from statistics import median

from .scene_changes import across_cut
from .scoring import (
    MIN_SERVICE_BREAK,
    _depth,
    _part,
    _position,
    apply_estimates,
    stances,
    valid,
)


def _corridor(frame):
    # Project the two short service lines. Only use this exclusion test
    # looking along the court; a side-on view has no such lateral separation.
    _, a, b, c, _, _, _, g, h = frame
    xs = []
    for v in (0.35, 0.65):
        for u in (0, 1):
            z = g * u + h * v + 1
            if z < 0.01:
                return None
            xs.append((a * u + b * v + c) / z)
    lo, hi = min(xs), max(xs)
    width = hi - lo
    if width < 0.12 or min(abs(xs[1] - xs[0]), abs(xs[3] - xs[2])) < 0.55 * width:
        return None
    return lo - 0.08 * width, hi + 0.08 * width


def _other_court(report, track, row):
    """Require a stable view and a whole flight outside the playing corridor."""
    if row.get("serve") is not None:
        return False
    a, b = row["start"], row["end"]
    shot = _part(track, a, b)
    if len(shot) < 8 or shot[-1][0] - shot[0][0] < 0.35:
        return False
    frames = report["projections"]
    nearby = _part(frames, a - 0.5, b + 0.5)
    if len(nearby) < 4:
        # During a break the floor may have no tracked feet. Use both
        # bookends only to veto a neighbouring flight, never to score one.
        before = _part(frames, a - 45, a)
        after = _part(frames, b, b + 45)
        if not before or not after:
            return False
        nearby = [before[-1], *nearby, after[0]]
    bounds = [_corridor(p) for p in nearby]
    if None in bounds:
        return False
    left, right = zip(*bounds)
    if max(left) - min(left) > 0.025 or max(right) - min(right) > 0.025:
        return False
    lo, hi = min(left), max(right)
    if any(lo <= p[1] <= hi for p in shot):
        return False
    people = [p for p in _part(report["players"], a, b) if valid(p)]
    active = [p for p in people if 0.08 < p[4] < 0.92 and _depth(p) > 1]
    if len(active) < 3:
        return True
    if any(j is not None for t, j in _part(report.get("events", []), a, b)):
        return False
    # Preserve wide returns and drops near the boundary.
    return not any(
        abs(p[2] - x) < (hi - lo) * 0.32 for t, x, *_ in shot for p in _part(people, t - 0.2, t + 0.2)
    )


def _earlier_serve(report, track, poses, row, lower):
    """A window can start at a reply. Look for an actual return of serve
    before it: a settled server, an incoming flight and the receiver
    stepping into contact from the diagonally opposite service court.
    """
    start = row["start"]
    server = row["estimate"].get("server")
    if server is None:
        return start
    own = report["scoreTeam"]
    players = report["players"]
    for t, receiver in reversed(_part(report.get("events", []), max(lower, start - 2.5), start)):
        if receiver is None or (receiver in own) == (server in own):
            continue
        if not any(
            p.player == server and p.quality >= 0.65 and lower <= p.start < t - 1.5 and p.end >= start - 0.8
            for p in poses
        ):
            continue
        leg = _part(track, max(t - 1, lower), t + 0.02)
        if (
            len(leg) < 10
            or t - leg[-1][0] > 0.07
            or t - leg[0][0] < 0.4
            or any(b[0] - a[0] > 0.09 for a, b in pairwise(leg))
        ):
            continue
        a, x, y = leg[0][:3]
        ready = {p[1]: p for p in _part(players, a - 0.22, a) if valid(p)}
        front, back = ready.get(server), ready.get(receiver)
        if not front or not back or _position(front) > 0.7:
            continue
        if (
            (front[4] - 0.5) * (back[4] - 0.5) >= 0
            or (front[5] - 0.5) * (back[5] - 0.5) >= 0
            or abs(x - front[2]) > 0.13
            or not 0.03 < front[3] - y < 0.35
        ):
            continue
        arrival = [p for p in _part(players, t - 0.18, t + 0.1) if p[1] == receiver and valid(p)]
        if (
            len(arrival) >= 2
            and _depth(back) - median(map(_depth, arrival)) > 0.65
            and abs(leg[-1][1] - median(p[2] for p in arrival)) < 0.14
        ):
            return round(max(lower, a - 0.2), 3)
    return start


def refine_score(report, physical, path, progress):
    """Run after initial scoring and warm-up detection, before publication."""
    from .player_model.service import recover_feet

    rows = report["rallies"]
    if (
        not rows
        or report.get("edited")
        or not report.get("scoreTeam")
        or not report.get("projections")
        or any(r.get("review") or not r.get("estimate") or r.get("autoHits") is False for r in rows)
    ):
        return
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    updated = []
    poses = stances(report["players"])
    times = [p[0] for p in report.get("events", [])]
    for row in rows:
        if _other_court(report, track, row):
            continue
        if updated:
            prev = updated[-1]
            lower = prev["end"] + MIN_SERVICE_BREAK
            start = _earlier_serve(report, track, poses, row, lower)
            if start < row["start"] and not across_cut(report, start, row["start"]):
                count = bisect_left(times, row["end"]) - bisect_left(times, start)
                row = dict(row, start=start, hits=count or None)
            gap = round(row["start"] - prev["end"], 6)
            if (
                0 <= gap < MIN_SERVICE_BREAK
                and not across_cut(report, prev["start"], row["end"])
                and prev["game"] == row["game"]
                and prev.get("win") is None
                and (prev.get("serve") is not None or prev["hits"])
                and (row["serve"] is None or row["serve"] == prev["serve"])
            ):
                count = bisect_left(times, row["end"]) - bisect_left(times, prev["start"])
                updated[-1] = dict(prev, end=row["end"], hits=count or None)
                continue
        updated.append(row)
    if not updated:
        return
    report["rallies"] = updated
    feet = recover_feet(report, physical, path, progress)
    if feet:
        report["serviceFeet"] = feet
    if feet or updated != rows:
        apply_estimates(report)
