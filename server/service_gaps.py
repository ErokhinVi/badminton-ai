"""Reconsider skipped serves using observations from the existing gap scan.

Nothing is inferred from replay padding or a predicted winner. The close-up
pass for the player UI runs later and is never part of these measurements.
"""

from bisect import bisect_left
from itertools import chain

import numpy as np

from . import scoring
from .replay_flights import supported_legs
from .serve_detection import Service, _active_opening, detect
from .service_motion import HZ, launches, measure


def _isolated(report, services, extra, aspect, wrists, nearby):
    known = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    starts = [s.t for s in services]
    for leg in supported_legs(report, extra, aspect, wrists):
        a, b = leg[0][0], leg[-1][0]
        if scoring._part(known, a - 1.6, b + 1.6):
            continue
        i = bisect_left(starts, a)
        if i and a - services[i - 1].end < 2:
            continue
        if i < len(services):
            following = services[i]
            if following.t - b < 2:
                continue
            if following.t - a < 4.8:
                # The two times are too close for separate points. We can
                # only move a known server's launch, never insert a new one.
                if following.actor is not None and following.box is not None and not following.from_wrist:
                    nearby.append(leg)
                continue
        yield leg


def _exchange(report, leg, motion):
    """A descent, a return and coordinated movement before the first full setup."""
    start, end = leg[0][0], leg[-1][0]
    if start > 2.6 or end - start < 1.6 or not _active_opening(report, motion, end):
        return
    y = np.array([p[2] for p in leg])
    span = np.ptp(y)
    if span < 0.1:
        return
    # A single arcing pass back to the server has no downward turning point.
    fall = y - np.minimum.accumulate(y)
    rise = y - np.minimum.accumulate(y[::-1])[::-1]
    return np.minimum(fall, rise).max() > span * 0.12


def _return_after_setup(report, start, end, aspect):
    """Confirm a return, rather than a single arc during camera setup."""
    pts = sorted(
        p
        for name in ("shuttle", "flight")
        for p in scoring._part(report.get(name, []), start, end)
        if p[3] >= 0.25
    )
    if len(pts) < 14:
        return
    # A long break can be the pickup after the exchange. A direction
    # change across a tracking gap cannot prove that a return occurred.
    first = 0
    confirmed = False
    last = None
    for i, p in enumerate(pts):
        if i and p[0] - pts[i - 1][0] > 1.2:
            break
        last = p[0]
        if i and p[0] - pts[i - 1][0] > 0.32:
            first = i
        if i - first < 13 or confirmed:
            continue
        while p[0] - pts[first][0] > 1.4:
            first += 1
        if i - first < 13 or p[0] - pts[first][0] < 0.36:
            continue
        # A reversal across the image or a descent followed by a rise.
        # The apex of an ordinary lob is not evidence of another stroke.
        a = pts[first]
        # A lone outlier is not a turn. Require two adjacent observations.
        previous = 0
        for _, x, y, _ in pts[first + 5 : i - 4]:
            left, right = (a[1] - x) * aspect, (p[1] - x) * aspect
            turn = 0
            if min(left, right) > 0.05:
                turn = 1
            elif max(left, right) < -0.05:
                turn = -1
            elif y - max(a[2], p[2]) > 0.065:
                turn = 2
            if turn and turn == previous:
                confirmed = True
                break
            previous = turn
    return last if confirmed else None


def leading_exchange(report, services, motion, own, aspect):
    """Keep the first observed exchange after the camera settles.

    During setup the server may be off screen. Require a real flight
    in both directions and both teams before accepting a partial rally.
    """
    rows = report["rallies"]
    if not rows or len(services) < 2 or services[0].serving is None:
        return
    a, b = rows[0]["start"], rows[0]["end"]
    if a < 1.6 or not 1.5 < services[0].t - b < 22 or b - a < 1.0:
        return
    if len(rows) > 1 and rows[1]["end"] < services[0].t - 1.5:
        return
    if (motion.mask[: round(a * HZ)].sum(1) >= 3).mean() >= 0.60:
        return
    last = _return_after_setup(report, a, b, aspect)
    if last is None:
        return
    players = [p for p in scoring._part(report["players"], a, last) if scoring.valid(p)]
    side = scoring._side(players, own)
    if side is None or side != services[0].home or len({p[1] for p in players}) < 3:
        return
    return Service(a, None, None, None, bool(side), k=round(a * HZ), end=min(b, last + 0.6), play_end=last)


def _same_box(a, b):
    return (
        a.near is not None
        and a.near == b.near
        and a.home is not None
        and a.home == b.home
        and a.box is not None
        and a.box == b.box
        and a.actor is not None
        and a.actor == b.actor
    )


def _later_release(a, b, m, poses):
    """The first arc was a handback while the same player waited to serve."""
    if not _same_box(a, b) or not 2.5 < b.t - a.t < 9 or a.from_wrist:
        return False
    if b.weight <= a.weight or poses.diagonal[a.k] >= 0.3 or poses.diagonal[b.k] <= 0.6:
        return False
    # Observed inaction is different from missing players. A genuine
    # serve followed by a let or a quick return must keep its own replay.
    pause = slice(a.k, a.k + 2 * HZ)
    arm = slice(max(0, a.k - HZ // 2), a.k + HZ // 2)
    return m.mask[pause].all() and m.speed[pause].max() < 1.4 and m.raised[arm, int(a.near) * 2].max() < 0.4


def _earlier_release(old, s, m, poses):
    """The visible return came after an untracked serve to a ready receiver."""
    if old.from_wrist or not _same_box(old, s) or not 2.5 < old.t - s.t < 6:
        return False
    if poses.diagonal[s.k] < 0.65 or poses.shape[s.k] < 0.6 or poses.support[s.k] < 0.5:
        return False
    # The receiver had their racket up, then moved as the flight arrived.
    # A handback alone or a walk to collect the shuttle is insufficient.
    receiver = 2 * int(not s.near)
    ready = slice(max(0, s.k - HZ // 2), s.k + HZ // 2)
    reply = slice(s.k, s.k + 3 * HZ // 2)
    return (
        ((m.raised[ready, receiver] > 0.45) & m.mask[ready, receiver]).sum() >= 2
        and ((m.speed[reply, receiver] > 1.0) & m.mask[reply, receiver]).sum() >= 2
        and not m.play[old.k - HZ // 2 : old.k + HZ // 2].any()
    )


def _matches(s, r):
    return abs(s.t - r.t) < 1.25 and s.serving == r.serving


def _unsupported_repeat(previous, s, m):
    if not _same_box(previous, s) or s.from_wrist:
        return False
    window = slice(s.k, s.k + 2 * HZ)
    # The same player serving from the same box twice would mean a let.
    # Require positive evidence of a restart. Missing an occluded partner
    # during a high clear must not make a second serve more likely.
    return not ((m.speed[window] >= 1.4) & m.mask[window]).any()


def _supported(s, quiet, starts):
    # A handback well after a player stopped moving in a service box
    # should never boost the score of that earlier stance.
    return (
        s.actor is not None
        and s.box is not None
        and s.home is not None
        and s.weight > 0
        and quiet[s.k] >= 0.6
        and any(abs(s.t - t) < 0.7 for t in starts)
    )


def recover(report, services, extra, samples, own, duration, wrists, aspect):
    if not extra or len(services) < 2 or report.get("viewports") or not report.get("projections"):
        return
    # A gap scan alone cannot confirm a launch in the final second.
    nearby = []
    legs = [
        leg
        for leg in _isolated(report, services, extra, aspect, wrists, nearby)
        if duration - leg[0][0] >= 1.0
    ]
    if nearby:
        result = _recheck(
            report, services, extra, samples, own, duration, wrists, aspect, legs + nearby, retime=True
        )
        if result is not None:
            return result
    if legs:
        return _recheck(report, services, extra, samples, own, duration, wrists, aspect, legs)


def _recheck(report, services, extra, samples, own, duration, wrists, aspect, legs, *, retime=False):
    legs = sorted(legs, key=lambda leg: leg[0][0])
    marks = list(chain.from_iterable(legs))
    view = dict(report, flight=sorted([*report.get("flight", []), *marks]))
    motion = measure(view, samples)
    # A measured flight can support a launch. It is not a rally by itself.
    starts = [leg[0][0] for leg in legs]
    for t in starts:
        k = round(t * HZ)
        if 0 <= k < len(motion.recorded):
            motion.recorded[k] = 1
    fresh = detect(motion, view, own, duration, wrists=wrists, aspect=aspect)
    if len(fresh) < len(services) or (retime and len(fresh) != len(services)):
        return
    poses = launches(motion)
    changed = len(fresh) > len(services)
    for old in services:
        if any(_matches(old, s) for s in fresh):
            continue
        if retime:
            if not any(_earlier_release(old, s, motion, poses) for s in fresh):
                return
        elif not any(_later_release(old, s, motion, poses) for s in fresh):
            return
        changed = True
    for i, s in enumerate(fresh):
        if any(_matches(s, old) for old in services):
            continue
        if not _supported(s, poses.quiet, starts):
            return
        if i and _unsupported_repeat(fresh[i - 1], s, motion):
            return

    leg = legs[0]
    a, b = leg[0][0], leg[-1][0]
    if not retime and b + 3 < fresh[0].t < 22 and _exchange(view, leg, motion):
        home = scoring._side(scoring._part(report["players"], a, b), own)
        if home is not None:
            fresh.insert(0, Service(a, None, None, None, home, k=round(a * HZ), end=b + 0.6, play_end=b))
            changed = True
    if not changed:
        return

    # In a newly recovered interval only keep the local, supported marks,
    # never the unrelated shuttle on an adjacent court.
    prior = [p for s in services for p in scoring._part(extra, s.t - 0.4, s.end)]
    return motion, fresh, sorted([*prior, *marks])
