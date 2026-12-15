"""Identify breaks where the next visible service cannot settle a point."""

import numpy as np

from .service_motion import HZ, avg, peak


def _around(services, start, step, origin):
    """Nearest reliable service by each side within the same game and end."""
    pivot = services[origin]
    turns = {}
    for j in range(start, start + step * 5, step):
        if not 0 <= j < len(services):
            break
        s = services[j]
        if s.serving is None or s.repeated or s.home != pivot.home or s.game != pivot.game:
            break
        if j != origin:
            a, b = (s, services[j + 1]) if step < 0 else (services[j - 1], s)
            if b.t - a.end > 35:
                break
        turns.setdefault(s.serving, j)
        if len(turns) == 2:
            break
    return turns


def _flanked(services, i):
    """Two servers on the same end independently constrain the turn between them."""
    a, s, b = services[i - 1 : i + 2]
    if (
        a.serving is None
        or a.serving != b.serving
        or a.actor is None
        or b.actor is None
        or a.box is None
        or b.box is None
        or a.home != s.home
        or s.home != b.home
        or a.repeated
        or b.repeated
        or a.game != s.game
        or s.game != b.game
        or not 1.2 <= s.t - a.end < 22
        or not 1.2 <= b.t - s.end < 22
    ):
        return False
    # Hold the service twice: same actor in the same box. Lose and
    # regain it once: the partner now serves from the other box.
    # An ID swap alone or a single missing box is not enough.
    held = a.actor == b.actor
    return (a.box == b.box) == held and (s.serving == a.serving) != held


def _conflict(services, i):
    """Only one serving end fits both teams' changes of service court."""
    s = services[i]
    if s.serving is None or s.repeated or s.actor is not None or s.from_wrist:
        return
    if _flanked(services, i):
        return i - 1, i + 1
    if s.box is None:
        return
    before, after = (_around(services, i + step, step, i) for step in (-1, 1))
    if min(len(before), len(after)) != 2:
        return
    # Repeated anonymous guesses are not independent support.
    for j in (*before.values(), *after.values()):
        if services[j].actor is None and not services[j].from_wrist:
            return
    team = s.serving
    a, b = services[before[team]].box, services[after[team]].box
    c, d = services[before[not team]].box, services[after[not team]].box
    # Without this observation the claimed team's turns already alternate;
    # the other side instead needs this exact diagonal between its turns.
    if a is not None and b is not None and a != b and c is not None and c == d and c != s.box:
        return min(before.values()), max(after.values())


def suspect(services):
    """Two weak assignments may explain the very same conflict. Don't choose between them."""
    conflicts = {k: window for k in range(1, len(services) - 1) if (window := _conflict(services, k))}
    return {
        i
        for i, (start, end) in conflicts.items()
        if not any(j != i and j in conflicts for j in range(start, end + 1))
    }


def _rotation(services, i):
    """A repeated box can locate a missed turn, but cannot resolve its winner."""
    left, right = services[i : i + 2]
    other = not right.serving
    before = _around(services, i, -1, i).get(other)
    after = _around(services, i + 1, 1, i + 1).get(other)
    if before is None or after is None:
        return None, False
    a, b = services[before], services[after]
    if a.box is None or b.box is None:
        return None, False
    if a.box != b.box:
        return False, False
    others = [services[j + 1].t - services[j].end for j in range(before, after) if j != i]
    return True, bool(others and right.t - left.end >= 1.4 * max(others))


def _lost_view(a, b, mask, clash, different):
    """Require a substantial blind interval away from the adjacent rallies."""
    start = round((a.end + 1) * HZ)
    end = round((b.t - 1) * HZ)
    visible = mask[start:end].sum(axis=1) >= 2
    edges = np.r_[-1, np.flatnonzero(visible), len(visible)]
    index = np.diff(edges).argmax()
    lo = start + edges[index] + 1
    hi = start + edges[index + 1]
    if (clash or different) and hi - lo >= 1.25 * HZ:
        return True
    # Without a contradictory rotation, leave a transition open only if a
    # full exchange could fit inside an unobserved part of the interval.
    return (
        clash is None
        and b.t - a.end >= 12
        and hi - lo >= 3 * HZ
        and lo >= (a.end + 3) * HZ
        and hi <= (b.t - 3) * HZ
    )


def interrupted(services, i, m, poses):
    """Abstain on a suspected missed service. Never add an inferred rally."""
    a, b = services[i : i + 2]
    pause = b.t - a.end
    if pause < 6 or a.home is None or b.serving is None or a.home != b.home or a.game != b.game:
        return False
    clash, prolonged = _rotation(services, i)
    different = a.serving == b.serving and a.actor is not None and b.actor is not None and a.actor != b.actor
    if _lost_view(a, b, m.mask, clash, different):
        return True
    if pause < 7.5:
        return False

    # Ignore the follow-through and the setup for the next observed serve.
    lo, hi = round((a.end + 1.6) * HZ), round((b.t - 2) * HZ)
    window = slice(lo, hi)
    moving = m.pace[window]
    flying = m.play[window]
    hands = ((m.raised[window] > 0.6) | (m.speed[window] > 1.8)).any(axis=1)
    if not len(moving):
        return False
    run = avg(moving * hands, 0, 1.5)
    flight = avg(moving * flying, 0, 1.5)
    stroke = avg(flying * hands, 0, 1.5)

    # A returned shuttle without a serving formation or an active opponent
    # is common. A release by the other end with a response is different.
    span = slice(int(np.ceil((a.end + 2.5) * HZ)), int((b.t - 3.5) * HZ) + 1)
    opposite = poses.side[span] != b.near
    release = poses.raw[span][opposite].max(initial=0.0)
    response = peak(np.maximum.reduce([flight, stroke, run * 0.55]), -0.5, 2)
    mid = slice(span.start - lo, span.stop - lo)
    if ((poses.raw[span] >= 0.38) & opposite & (response[mid] >= 0.30)).any():
        return True
    if clash and prolonged and max(flight.max(), stroke.max()) >= 0.25:
        return True
    if clash and release > 0.22 and run.max() >= 0.25:
        return True
    return different and (release > 0.22 or np.minimum(flight, stroke).max() >= 0.3)
