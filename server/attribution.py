"""Identify the responsible player only when the final flight supports it.

These are report observations, not corrections. Keep the point attribution
independent from the scoreboard: a bad return alone cannot settle a rally.
"""

from itertools import pairwise
from math import hypot

from .scoring import _depth, _distance, _floor, _part, valid


def _at(people, player, time):
    marks = [
        p for p in _part(people, time - 0.095, time + 0.095) if p[1] == player and valid(p) and p[6] >= 0.5
    ]
    return min(marks, key=lambda p: abs(p[0] - time), default=None)


def _end(path, frames):
    if len(path) < 12:
        return
    last = path[-1]
    if last[2] - path[-5][2] < 0.042:
        return
    if any(b[0] - a[0] > 0.09 or b[2] < a[2] - 0.008 for a, b in pairwise(path[-5:])):
        return
    nearby = _part(frames, last[0] - 0.085, last[0] + 0.085)
    if not nearby:
        return
    floor = _floor(min(nearby, key=lambda p: abs(p[0] - last[0])), *last[1:3])
    if floor and 0.04 < floor[0] < 0.96 and 0.01 < floor[1] < 0.99:
        return floor


def _serve(path, people, hits, server, landing):
    first, last = path[0], path[-1]
    if not 0.45 <= last[0] - first[0] <= 1.35:
        return
    if any(t > first[0] + 0.17 or actor not in (None, server) for t, actor in hits):
        return
    p = _at(people, server, first[0])
    if not p or _depth(p) < 1.88 or abs(p[2] - first[1]) > 0.16 or not 0.055 < p[3] - first[2] < 0.37:
        return
    setup = [q for q in _part(people, first[0] - 0.33, first[0] + 0.09) if q[1] == server and valid(q)]
    if len(setup) < 3 or setup[-1][0] - setup[0][0] < 0.19 or max(_distance(p, q) for q in setup) > 0.45:
        return
    depth = (landing[1] - 0.5) * 13.4 * (-1 if p[5] > 0.5 else 1)
    if not -0.52 <= depth <= 1.86 or not 0.006 < first[2] - min(q[2] for q in path) < 0.2:
        return
    # A return into the tape can land at the same spot. It must not be
    # attributed to the server if the shuttle turned or disappeared.
    direction = 1 if last[1] > first[1] else -1
    if (
        abs(last[1] - first[1]) < 0.018
        or any(b[0] - a[0] > 0.11 or (b[1] - a[1]) * direction < -0.012 for a, b in pairwise(path))
        or any((b[1] - a[1]) * direction < -0.019 for a, b in zip(path, path[4:]))
    ):
        return
    return server, first[0], "serve", "serve"


def _net(path, people, hits, losing, server):
    if not hits or hits[-1][1] not in losing:
        return
    time, hitter = hits[-1]
    if not 0.41 < path[-1][0] - time < 1.48:
        return
    p = _at(people, hitter, time)
    if not p:
        return
    # The audio peak and the contact can be one frame apart. Use an actual
    # change of direction within that tolerance for the contact timestamp.
    for i in range(3, len(path) - 3):
        q = path[i]
        if abs(q[0] - time) > 0.052 or abs(p[2] - q[1]) > 0.21:
            continue
        a, b = path[i - 3], path[i + 3]
        if q[0] - a[0] > 0.2 or q[2] - a[2] < 0.025 or not 0.05 < p[3] - q[2] < 0.57:
            continue
        if (
            server is not None
            and server not in losing
            and 0.46 < time - path[0][0] < 1.2
            and all(actor in (None, server) and t < path[0][0] + 0.15 for t, actor in hits[:-1])
            and (q[1] - a[1]) * (b[1] - q[1]) < 0
            and q[2] - b[2] > 0.024
            and all(y[0] - x[0] <= 0.14 for x, y in pairwise(path))
        ):
            return hitter, q[0], "net", "return"
        if (
            _depth(p) >= 3.6
            and p[3] - q[2] > 0.39
            and min(v[2] for v in path[max(0, i - 12) : i]) < 0.16
            and b[0] - q[0] < 0.37
            and abs(b[1] - q[1]) > 0.07
            and b[2] > q[2] + 0.02
            and (q[1] - a[1]) * (b[1] - q[1]) < 0
            and not any(
                y[0] - x[0] > 0.13 or (y[1] - x[1]) * (1 if b[1] > q[1] else -1) < -0.016
                for x, y in pairwise(path[i + 1 :])
            )
        ):
            return hitter, q[0], "net", "overhead"


def _block(path, people, hits, losing, landing):
    if len(path) < 21:
        return
    last = path[-1]
    for i in range(len(path) - 9, 5, -1):
        p = path[i]
        a, b = path[i - 3], path[i + 3]
        dx, dt = p[1] - a[1], p[0] - a[0]
        if not (
            0.6 <= last[0] - p[0] <= 1.46
            and p[0] - path[0][0] > 1.25
            and 0.055 < dt <= 0.21
            and b[0] - p[0] <= 0.21
            and abs(dx) > max(0.032, 0.33 * dt)
            and p[2] - a[2] > 0.021
            and p[2] - b[2] > 0.026
            and last[2] - p[2] > 0.065
            and abs(b[1] - p[1]) < 0.58 * abs(dx)
        ):
            continue
        apex = min(path[i:], key=lambda v: v[2])
        if p[2] - apex[2] < 0.073 or apex[0] - p[0] < 0.16:
            continue
        if any(y[0] - x[0] > 0.15 for x, y in pairwise(path[i - 5 :])) or any(
            (y[1] - x[1]) * dx <= 0 for x, y in pairwise(path[i - 5 : i + 1])
        ):
            continue
        if any((y[2] - x[2]) * (1 if y[0] <= apex[0] else -1) > 0.012 for x, y in pairwise(path[i:])):
            continue
        near = [_at(people, player, p[0]) for player in losing]
        if not all(near):
            continue
        actor = min(near, key=lambda v: abs(v[2] - p[1]))
        gap = (actor[2] - p[1]) * (1 if dx > 0 else -1)
        if not (
            0.012 <= gap <= 0.13
            and 0.08 < actor[3] - p[2] < 0.37
            and _depth(actor) > 2.35
            and (actor[5] - 0.5) * (landing[1] - 0.5) > 0
            and hypot((actor[4] - landing[0]) * 6.1, (actor[5] - landing[1]) * 13.4) <= 2.05
        ):
            continue
        if any(v != actor and abs(v[2] - p[1]) < gap + 0.053 for v in near):
            continue
        if any(
            t > p[0] + 0.18 or (abs(t - p[0]) < 0.1 and player not in (None, actor[1])) for t, player in hits
        ):
            continue
        return actor[1], p[0], "miss", "block"


def attribute(report, estimates, own):
    if not own or not estimates or not report.get("projections"):
        return
    people = report["players"]
    opponents = sorted({p[1] for p in people if valid(p)} - set(own))
    if len(opponents) != len(own):
        return
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    points = (report.get("serviceSequence") or {}).get("points", [])
    for i, (r, e) in enumerate(zip(report["rallies"], estimates)):
        if e["win"] is None:
            continue
        a, b = r["start"], r["end"]
        # A longer playback window may include a pickup or a handback.
        if "play" in e and i < len(points) and "window" in points[i]:
            a, b = points[i]["window"]
        path = _part(track, a, b)
        ending = _end(path, report["projections"])
        if not ending or b - path[-1][0] > 1.55:
            continue
        losing = opponents if e["win"] else list(own)
        hits = _part(report.get("events", []), a, b)
        server = e.get("server")
        mark = None
        # A replay starts before the serve. A later flight may be a return,
        # so keep the full trajectory and all contacts as vetoes.
        launch = e["play"][0] if "play" in e else a
        if server in losing and abs(path[0][0] - launch) < 0.65:
            mark = _serve(path, people, hits, server, ending)
        if not mark and b - path[-1][0] <= 0.82:
            offset = abs(ending[1] - 0.5) * 13.4
            if offset <= 0.58:
                mark = _net(path, people, hits, losing, server)
            elif offset > 1.5:
                mark = _block(path, people, hits, losing, ending)
        if mark:
            player, time, reason, shot = mark
            e["fault"] = {
                "outcome": False,
                "side": losing,
                "player": player,
                "time": time,
                "reason": reason,
                "shot": shot,
            }
