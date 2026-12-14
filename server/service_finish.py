"""Terminal evidence for a point with no subsequent recorded service."""

from itertools import pairwise
from math import hypot

from . import scoring
from .exchange_recovery import _local_flights
from .rescan import compatible, observe
from .shuttle_bounce import inside_bounce, wide_bounce


def _short_serve(s, shot, frames, people, hits):
    """A continuous descent into the opposite service court at the receiver's feet."""
    if s.box is None or s.serving is None or len(shot) < 7:
        return
    t, x, y, _ = shot[-1]
    if not 0.35 < t - s.t < 1.6 or y - shot[-7][2] <= 0.033 or (hits and hits[-1][0] > t - 0.26):
        return
    if not all(0.0 < b[0] - a[0] < 0.071 and b[2] >= a[2] - 0.003 for a, b in zip(shot[-7:-1], shot[-6:])):
        return
    near = scoring._part(frames, t - 0.1, t + 0.1)
    if not near:
        return
    floor = scoring._floor(near[0], x, y)
    if not floor:
        return
    u, v = floor
    if not (0.04 < abs(u - 0.5) < 0.5 and 0.15 < abs(v - 0.5) < 0.415):
        return
    if (v > 0.5) == s.near or (u > 0.5) == (s.box == s.near):
        return
    if any(
        scoring.valid(p) and (p[5] > 0.5) != s.near and abs(p[2] - x) < 0.05 and -0.015 < y - p[3] < 0.043
        for p in scoring._part(people, t - 0.18, t + 0.15)
    ):
        return s.serving


def point_end(s, report, path=None):
    t = s.end
    shot = sorted(p for key in ("shuttle", "flight") for p in scoring._part(report.get(key, []), s.t - 1, t))
    if not shot or t - shot[-1][0] > 1.7:
        return
    people = scoring._part(report["players"], s.t - 1.6, t + 0.3)
    hits = scoring._part(report.get("events", []), s.t - 1, t)
    frames = report.get("projections", [])
    if s.home is None:
        return
    # A short serve can fall inside the court yet outside the service box.
    # Do not let the general landing test overrule an ambiguous short serve.
    if shot[-1][0] - s.t < 1.6 and s.serving is not None:
        win = _short_serve(s, shot, frames, people, hits)
        if win is not None and inside_bounce(path, shot, frames, not s.near, s):
            return win
        return
    if t - shot[-1][0] > 1.05:
        return
    win = scoring._landing(shot, frames, people, s.home, hits)
    if win is not None:
        if inside_bounce(path, shot, frames, win != s.home):
            return win
        return
    return scoring._wide_finish(shot, frames, people, s.home, hits)


def _waiting_at_hand(report, wrists, t, x, y, aspect):
    """Match the end of a flight to one named, stationary service player."""
    positions = scoring._part(report["players"], t - 0.45, t + 0.25)
    for when, player, u, v in scoring._part(wrists, t - 0.15, t + 0.14):
        seen = [pt for pt in positions if pt[1] == player and scoring.valid(pt)]
        if len(seen) < 3:
            continue
        point = min(seen, key=lambda p: abs(p[0] - when))
        reach = point[3] - v
        if abs(point[0] - when) > 0.02 or not 0.07 < reach < 0.55:
            continue
        if hypot((u - x) * aspect, v - y) > 0.115 * reach:
            continue
        if abs(point[4] - 0.5) * 6.1 > 1.17 or not 1.65 < scoring._depth(point) < 3.65:
            continue
        travel = hypot((seen[-1][4] - seen[0][4]) * 6.1, (seen[-1][5] - seen[0][5]) * 13.4)
        if travel > 0.75:
            continue
        near = point[5] > 0.5
        if any(
            scoring.valid(p) and (p[5] > 0.5) == near and p[1] != player and scoring._depth(p) > 3.6
            for p in positions
        ):
            yield point


def _handback(s, report, wrists, track, upper, aspect):
    """The shuttle descends into a waiting hand after a pause.

    Require a covering partner, a plausible new service court and a
    measured arrival. A pickup by itself cannot tell who won.
    """
    if not wrists or s.home is None:
        return
    tail = scoring._part(track, s.end + 1.5, min(s.end + 11.0, upper))
    first = 0
    wins = set()
    for j, (t, x, y, q) in enumerate(tail):
        if j + 1 < len(tail) and tail[j + 1][0] - t < 0.10:
            continue
        flight = tail[first : j + 1]
        first = j + 1
        if len(flight) < 7 or q < 0.24 or y - flight[-7][2] < 0.045:
            continue
        if t - flight[-7][0] > 0.43 or not all(b[2] >= a[2] - 0.004 for a, b in pairwise(flight[-7:])):
            continue
        if t - s.end < 2.1 or scoring._part(track, t + 0.105, min(upper, t + 0.75)):
            continue
        for p in _waiting_at_hand(report, wrists, t, x, y, aspect):
            near = p[5] > 0.5
            if (
                near == s.near
                and s.box is not None
                and abs(p[4] - 0.5) > 0.033
                and ((p[4] > 0.5) == near) == s.box
            ):
                continue
            wins.add(near == s.home)
    if len(wins) == 1:
        return wins.pop()


def local_flights(report, measured):
    if not measured:
        return []
    known = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    return compatible(_local_flights(report, measured), known)


def restore_flights(report, services, added):
    """Recover real flights that the first segmentation left outside a rally."""
    if not added:
        return
    inside = [p for s in services for p in scoring._part(added, s.t - 0.4, s.end)]
    if inside:
        report["flight"] = sorted([*report.get("flight", []), *inside])


def confirm_last(report, last, duration, wrists, aspect, path, progress, *, prepared=None):
    if last.win is not None or last.home is None or last.repeated:
        return
    wide = wide_bounce(path, report, last)
    if duration - last.end < 2.1:
        if wide is not None:
            last.win, last.source = bool(wide), "out"
        return
    frames = report.get("projections", [])
    # A wider crop at native frame rate can recover the last part of
    # a descent. Limit this extra inference to one short window per match.
    extra = []
    if path and frames and not report.get("viewports"):
        window = (max(0.0, last.t - 1.0, last.end - 4.0), min(duration, last.end + 4.8))
        measured = observe(path, [window], frames, True, progress, include_rear=True)
        extra = local_flights(report, measured)
    view = report
    if extra:
        view = dict(report, flight=sorted([*report.get("flight", []), *extra]))
    track = sorted([*view.get("shuttle", []), *view.get("flight", [])])
    landing = point_end(last, view, path)
    caught = _handback(last, report, wrists, track, duration, aspect)
    if len({result for result in (wide, landing, caught, prepared) if result is not None}) > 1:
        return
    if wide is not None:
        last.win, last.source = bool(wide), "out"
    elif landing is not None:
        last.win = bool(landing)
        last.source = "landing"
    elif caught is not None:
        last.win = bool(caught)
        last.source = "handoff"
    elif prepared is not None:
        last.win = bool(prepared)
        last.source = "formation"
    # Never extend a replay to include a handback itself.
    visible = scoring._part(extra, last.t - 0.4, last.end)
    if visible:
        report["flight"] = sorted([*report.get("flight", []), *visible])
