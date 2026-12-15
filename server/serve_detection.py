"""Recover doubles rallies from a sequence of service preparations.

Score a possible launch locally, then compare whole sequences. A player can
hold the same stance for several seconds, be occluded at contact or play a
shot near the service line in a long rally. A local peak alone is insufficient.
"""

from dataclasses import dataclass
from itertools import pairwise
from math import hypot

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks

from .scoring import _depth, _part, _side, valid
from .service_motion import (
    HZ,
    LENGTH,
    WIDTH,
    Launch,
    Motion,
    avg,
    halves,
    launches,
    peak,
    ramp,
)


@dataclass(slots=True)
class Service:
    t: float
    near: bool | None  # v > .5 in court coordinates, independent of the camera
    box: bool | None
    actor: int | None
    home: bool | None  # which end the reference pair occupies at this instant
    k: int = 0
    strength: float = 0.0
    weight: float = 0.0
    end: float = 0.0
    game: int = 1
    win: bool | None = None
    source: str | None = None
    repeated: bool = False
    from_wrist: bool = False  # upward flight starts at a stationary player's hand
    play_end: float | None = None  # exclude the reaction shot from playing time
    disputed: bool = False  # keep the play window even when the serving end is uncertain
    withheld: str | None = None

    @property
    def serving(self):
        if not self.disputed and self.near is not None and self.home is not None:
            return self.near == self.home
        return None


def _delivery(k, poses: Launch, m: Motion, players, own):
    t = k / HZ
    near = bool(poses.side[k])
    h = 2 * int(near)
    home = _side(_part(players, t - 1.6, t + 1.4), own)
    interval = slice(max(0, k - round(1.25 * HZ)), k + 1)
    x = m.x[interval, h][m.front[interval, h] > 0.25]
    box = None
    if len(x) >= 4 and abs(np.median(x)) > 0.11 and np.std(x) < 0.24:
        box = bool(np.median(x) > 0) == near
    # The anonymous pose above can establish the end, never the player ID.
    ids = [
        p[1]
        for p in _part(players, t - 1.2, t + 0.15)
        if valid(p)
        and (p[5] > 0.5) == near
        and abs(p[4] - 0.5) * WIDTH < 1.12
        and 1.6 < abs(p[5] - 0.5) * LENGTH < 3.63
    ]
    actor = None
    if home is not None and len(ids) >= 4 and len(set(ids)) == 1 and (ids[0] in own) == (near == home):
        actor = ids[0]
    return Service(t, near, box, actor, home, k, float(poses.raw[k]))


def _high_service(s, track, players, wrists, aspect):
    """Match the onset of a high serve to a stationary front player's hand.

    In a wide service position the receiver can look more central than the
    server. An upward flight below the receivers' shoes rules them out when
    a single service hand fits the onset of a measured rise.
    """
    if s.home is None or s.near is None:
        return
    rise = _part(track, s.t - 0.55, s.t + 0.80)
    if len(rise) < 5 or rise[0][0] > s.t + 0.60:
        return
    t, x, y, _ = rise[0]
    dt = rise[3][0] - t
    if not 0.07 < dt < 0.20 or rise[4][2] > y - 0.024:
        return
    if not all(0.0 < b[0] - a[0] < 0.071 and b[2] < a[2] for a, b in pairwise(rise[:5])):
        return
    around = [p for p in _part(players, t - 1.0, t + 0.16) if valid(p)]
    options = {}
    for stamp, player, u, v in _part(wrists, t - 0.17, t + 0.10):
        if hypot((x - u) * aspect, y - v) > 0.070:
            continue
        observed = [p for p in around if p[1] == player]
        if len(observed) < 3:
            continue
        person = min(observed, key=lambda p: abs(p[0] - stamp))
        if abs(person[0] - stamp) > 0.02 or not 0.07 < person[3] - v < 0.35:
            continue
        depth = _depth(person)
        if not 1.8 < depth < 4.2 or abs(person[4] - 0.5) * WIDTH > 1.8:
            continue
        side = person[5] > 0.5
        if not any((p[5] > 0.5) == side and _depth(p) > depth + 0.8 and p[1] != player for p in around):
            continue
        if max(hypot((p[4] - person[4]) * WIDTH, (p[5] - person[5]) * LENGTH) for p in observed) > 0.70:
            continue
        other = [p for p in around if (p[5] > 0.5) != side]
        if len(other) < 3 or y < max(p[3] for p in other) + 0.01:
            continue
        options[player] = (side, player, ((person[4] > 0.5) == side) if abs(person[4] - 0.5) > 0.03 else None)
    if len(options) == 1:
        return next(iter(options.values()))


def confirm_servers(report, services, wrists, aspect, own):
    if not wrists or not any(s.actor is None for s in services):
        return
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    for s in services:
        if s.actor is not None or s.home is None:
            continue
        origin = _high_service(s, track, report["players"], wrists, aspect)
        if origin is None:
            continue
        side, player, box = origin
        if (player in own) != (side == s.home):
            continue
        # Diagonally opposite players occupy matching service boxes.
        # A receiver closer to centre can win the stance comparison. Only
        # reverse a known box if the actual release confirms that diagonal.
        if s.box is not None:
            if box is None and s.near != side:
                continue
            if box is not None and s.box != box:
                continue
        s.from_wrist = True
        s.actor = player
        s.near = side
        if s.box is None:
            s.box = box


def _observed_release(s, pts, wrists, players, aspect):
    """Match a track leaving an observed wrist, even after a stray detection.

    A racket edge stays close to the same player. Require a sustained
    departure while the player is still in the service position.
    """
    if s.actor is None or s.box is None:
        return False
    hands = [(t, x, y) for t, who, x, y in _part(wrists, s.t - 0.65, s.t + 0.45) if who == s.actor]
    if not hands:
        return False
    feet = [p for p in _part(players, s.t - 0.65, s.t + 0.45) if valid(p) and p[1] == s.actor]
    if len(feet) < 3:
        return False
    if max(hypot((p[4] - feet[0][4]) * WIDTH, (p[5] - feet[0][5]) * LENGTH) for p in feet) > 0.65:
        return False
    window = _part(pts, s.t - 0.85, s.t + 1)
    for i, (t, x, y, q) in enumerate(window):
        if q < 0.55 or abs(s.t - t) > 0.45:
            continue
        if i:
            a, u, v, _ = window[i - 1]
            if t - a < 0.16 and hypot((x - u) * aspect, y - v) < 0.14:
                continue
        if not any(abs(t - stamp) < 0.12 and hypot((x - u) * aspect, y - v) < 0.055 for stamp, u, v in hands):
            continue
        height = min(feet, key=lambda p: abs(p[0] - t))[3] - y
        if not 0.06 < height < 0.35:
            continue
        leg = _part(window, t, t + 0.45)
        if len(leg) < 8 or leg[-1][0] - t < 0.3 or np.median([p[3] for p in leg]) < 0.55:
            continue
        if any(
            b[0] - a[0] > 0.075 or hypot((b[1] - a[1]) * aspect, b[2] - a[2]) > 0.085
            for a, b in pairwise(leg)
        ):
            continue
        reach = [hypot((p[1] - x) * aspect, p[2] - y) for p in leg]
        if reach[-1] > max(0.08, height) and sum(b >= a for a, b in pairwise(reach)) >= 0.75 * (len(leg) - 1):
            return True
    return False


def _check_release(options, poses, report, wrists, aspect):
    if not wrists:
        return
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    for s in options:
        k = s.k
        if poses.recorded[k] or poses.quiet[k] < 0.6 or poses.shape[k] < 0.50 or poses.diagonal[k] < 0.62:
            continue
        if _observed_release(s, track, wrists, report["players"], aspect):
            # A release at this moment is better evidence than a delayed
            # reaction or another service stance in the same box.
            s.weight = max(s.weight, 0.8)


def _candidates(m, players, own, poses):
    peaks = find_peaks(gaussian_filter1d(poses.value, 0.6), height=0.10, distance=2 * HZ)[0]
    options = []
    for index in peaks:
        k = int(index)
        if k + HZ > len(m.play) and poses.raw[k] < 0.2:
            continue
        s = _delivery(k, poses, m, players, own)
        value = poses.value[k]
        s.weight = min(3.0, (value - 0.216) / 0.074)
        if value < 0.165 and poses.diagonal[k] < 0.38:
            s.weight -= 0.90
        if s.box is not None and poses.diagonal[k] > 0.60:
            s.weight += 0.29
        # A shuttle passed back between points can look like a high serve.
        # Discount a weak formation only when the receivers barely react
        # and the supposed server never gets a hand into a ready position.
        raised = m.raised[max(0, k - 3) : k + 5, 2 * int(s.near)].max()
        weak = ramp(poses.shape[k], 0.84, 0.61) * ramp(poses.support[k], 0.62, 0.40)
        s.weight -= 3.0 * weak * ramp(poses.raw[k], 0.42, 0.25) * ramp(raised, 0.82, 0.39)
        if poses.recorded[k] and poses.quiet[k] > 0.60:
            s.weight += 0.28
        # A player holding the racket down as an opponent hands back the
        # shuttle lacks both a visible service box and a receiving diagonal.
        if s.box is None and poses.diagonal[k] < 0.35 and poses.quiet[k] < 0.75:
            slot = 2 * int(s.near)
            window = slice(max(0, k - 5), k + 5)
            if (
                m.mask[window, slot].mean() > 0.75
                and max(m.raised[window, slot].max(), m.wing[window, slot].max()) < 0.4
            ):
                continue
        if not poses.recorded[k] and not poses.arc[k]:
            # Walking to the post to replace a shuttle can look like a
            # launch. Require an actual flight, a receiver's rush or a
            # return to court if this player stops at the sideline.
            slot = 2 * int(s.near)
            window = slice(k, k + 5 * HZ)
            other = slot ^ 2
            stopped = (abs(m.x[window, slot]) > WIDTH / 2 - 0.65) & (m.speed[window, slot] < 0.75)
            if (
                stopped.sum() >= HZ
                and not m.play[window].any()
                and m.speed[window, other : other + 2].max() < 2.0
            ):
                continue
        if not poses.recorded[k]:
            if s.strength < 0.22 and m.play[max(0, k - 21) : k].mean() > 0.37:
                s.weight -= 1.4
            if s.strength < 0.115 and s.box is None:
                s.weight -= 0.8
        options.append(s)

    return options


def _waiting_for_serve(options: list[Service], index: int, report, m: Motion) -> bool:
    """Reject an unrelated flight during a single extended service stance."""
    s = options[index]
    if s.from_wrist or s.actor is None or s.box is None or s.serving is None:
        return False

    # Peaks are time ordered. Only test another positive launch in the same
    # service box. A new server or a switch of ends is not a continuation.
    for j in range(index + 1, len(options)):
        later = options[j]
        if later.t - s.t >= 9:
            return False
        if later.weight <= 0:
            continue
        if (later.actor, later.near, later.box, later.home) != (s.actor, s.near, s.box, s.home):
            return False
        if later.t - s.t > 3:
            break
    else:
        return False

    # The entire visible flight must be separated from the server in the
    # original image. Missing detections alone cannot invalidate a serve.
    track = [
        p
        for key in ("shuttle", "flight")
        for p in _part(report.get(key, []), s.t - 0.45, s.t + 2.25)
        if p[3] >= 0.4
    ]
    if len(track) < 8:
        return False
    first = min(p[0] for p in track)
    last = max(p[0] for p in track)
    if last - first < 0.6 or first > s.t + 0.8 or last > later.t - 1:
        return False
    xs = [p[2] for p in _part(report["players"], s.t - 0.45, last) if p[1] == s.actor and valid(p)]
    if len(xs) < 4:
        return False
    if max(p[1] for p in track) >= min(xs) - 0.15 and min(p[1] for p in track) <= max(xs) + 0.15:
        return False

    # Both receivers stay in place with their rackets down, then leave
    # their stance at the later delivery. Protect short points and lets.
    begin = max(0, round(first * HZ))
    if begin >= later.k - 2 or later.k >= len(m.mask):
        return False
    window = slice(begin, later.k - 2)
    launch = slice(later.k, later.k + round(1.5 * HZ))
    server = 2 * int(s.near)
    opposite = server ^ 2
    receivers = slice(opposite, opposite + 2)
    return bool(
        m.mask[window, receivers].all()
        and m.mask[window, server].all()
        and m.speed[window, receivers].max() < 1.0
        and m.raised[window, receivers].max() < 0.45
        and m.front[window, server].min() > 0.4
        and m.speed[window, server].max() < 1.25
        and ((m.speed[launch, receivers] > 1.3) & m.mask[launch, receivers]).any(axis=0).all()
    )


def _prefer_launch(options, m, poses):
    # A return can be the first visible part of an exchange. Share evidence
    # only with a preceding, independently observed diagonal setup. Otherwise
    # prefer the launch with a real flight over a moment of waiting.
    for i, s in enumerate(options):
        if poses.recorded[s.k]:
            continue
        for j in range(i + 1, len(options)):
            later = options[j]
            dt = later.t - s.t
            if dt > 5.25:
                break
            if later.near != s.near:
                continue
            # Keep the actual release even if the player first raised a
            # hand for a few seconds and resumed after a false start.
            if (
                later.from_wrist
                and 2.5 < dt
                and poses.recorded[later.k]
                and m.play[s.k : later.k - 4].sum() < 3
            ):
                later.weight = max(later.weight, 1.0)
                s.weight = min(s.weight, later.weight - 1.6)
            elif (
                2 < dt < 4
                and poses.diagonal[s.k] > 0.65
                and poses.shape[s.k] > 0.62
                and poses.quiet[s.k] > 0.60
                and poses.support[s.k] > 0.50
                and poses.arc[later.k] > 0.55
                and later.strength > 0.28
            ):
                s.weight = max(s.weight, later.weight - 0.40)
            elif (
                dt >= 3.0
                and later.box is not None
                and (
                    (poses.recorded[later.k] and poses.quiet[later.k] > 0.65)
                    or (
                        later.box == s.box
                        and poses.arc[later.k] > 0.35
                        and poses.quiet[later.k] > 0.70
                        and poses.support[s.k] < 0.45
                        and later.strength > s.strength
                    )
                )
                and poses.value[later.k] > 0.2
                and s.t >= 4.0
                and m.play[s.k : later.k - 4].sum() < 3
                and s.strength < 0.32
            ):
                s.weight = min(s.weight, later.weight - 1.05)


def _transition(s, prev, last, m):
    """Check the break and the service order (BWF Laws 11.1–11.4).

    The same pair's successive service opportunities normally alternate
    boxes. If they keep serving, it is the same server. If they regain the
    serve, the other player serves. Identity swaps are weaker evidence than
    court positions. A change of ends breaks the continuity assumption.
    """
    if prev is None:
        return -0.38 if s.t > 4 else 0.35
    a, b = prev.k, s.k
    dt = s.t - prev.t
    if dt < 4.8:
        return -np.inf
    weight = -max(0, 7.75 - dt) * 0.15
    if s.strength < 0.48 and dt < 22:
        energy = np.cumsum(m.energy[a + 6 : b - 5])
        pause = np.max(np.maximum.accumulate(energy) - energy)
        # Rapid walking between points is common. A sustained lull in
        # racket motion and flight outweighs pace on its own. Blend the
        # penalty across the boundary so a single frame cannot erase a serve.
        weak = ramp(s.strength, 0.48, 0.32)
        active = ramp(pause, 4.0, 1.6)
        weight -= 2.2 * weak * active
        if dt < 11:
            busy = ramp(m.pace[a + 12 : b].mean(), 0.55, 0.75)
            flight = ramp(m.play[a + 9 : b - 4].mean(), 0.2, 0.5)
            weight -= 1.4 * weak * max(busy * active, flight) * ramp(dt, 11.0, 9.0)
    if last is None or s.home is None or s.home != prev.home or s.home != last.home or dt > 120:
        return weight
    same = prev is last
    known = s.actor is not None and last.actor is not None
    if s.box is not None and last.box is not None:
        if s.box == last.box:
            weight -= 2.65 if same and dt < 18 else 0.52
        elif not same or s.actor == last.actor or not known:
            weight += 0.54
    if known:
        if (s.actor == last.actor) != same:
            weight -= 0.9 if same and dt < 10.0 else 0.34 if same else 0.26
        else:
            weight += 0.38
    if same and s.box is None:
        if s.strength < 0.15:
            weight -= 0.6
        if known and s.actor == last.actor and dt < 12:
            weight -= 1.65 * ramp(s.strength, 0.45, 0.24)
    return weight


@dataclass(slots=True)
class _Path:
    score: float = 0.0
    last: Service | None = None
    other: Service | None = None
    parent: "_Path | None" = None


def _sequence(options, m):
    """Bounded beam search. Deduplicate by the last service at each end."""
    beam = {(-1, -1): _Path()}
    for s in options:
        candidates = beam.copy()  # every hypothesis can skip this peak
        for path in beam.values():
            prev = path.last
            last, other = prev, path.other
            if prev and prev.near != s.near:
                last, other = other, last
            score = path.score + s.weight + _transition(s, prev, last, m)
            key = (s.k, other.k if other else -1)
            if np.isfinite(score) and (key not in candidates or candidates[key].score < score):
                candidates[key] = _Path(score, s, other, path)
        beam = dict(sorted(candidates.items(), key=lambda item: -item[1].score)[:16])
    path = max(beam.values(), key=lambda node: node.score)
    chosen = []
    while path.last is not None:
        chosen.append(path.last)
        path = path.parent
    return chosen[::-1]


def _early_release(m, ss, f):
    # When the only visible shuttle is the subsequent hand-back, look
    # for a common release of rackets while still in serving formation.
    hands = halves(m.raised)
    ready = avg(hands, -0.85, 0.0).min(1)
    relaxed = avg(hands, 0.25, 1.25)
    joint = ramp(ready, 0.46, 0.88) * ramp(f.quiet, 0.40, 0.77) * ramp(f.shape, 0.55, 0.88)
    candidates = joint * ramp(ready - relaxed.mean(1), 0.06, 0.32)
    for i, s in enumerate(ss):
        k = s.k
        if s.near is None or k < 3 * HZ or m.play[k - 6 : k + 8].sum() > 0:
            continue
        side = 1 - int(s.near)
        if hands[k - 4 : k + 4, side].mean() > 0.4:
            continue
        first = k - 22
        if i:
            first = max(first, ss[i - 1].k + 5 * HZ)
        if first >= k - 5:
            continue
        if m.play[first:k].sum() > 2:
            continue
        j = int(np.argmax(candidates[first : k - 5])) + first
        if candidates[j] > 0.4 and f.side[j] == s.near and f.shape[j:k].mean() > 0.62:
            s.t = j / HZ


def _camera_gap(s, stop, m):
    """If the camera moves during setup, wait for play to reappear."""
    k = s.k
    n = min(round(stop * HZ), k + round(4.5 * HZ))
    if n <= k + HZ or m.play[k : k + HZ].any():
        return
    missing = ~m.mask[k:n, int(s.near) * 2]
    lost = np.flatnonzero(missing[: 2 * HZ])
    if not len(lost) or missing.sum() <= HZ:
        return
    visible = np.flatnonzero((~missing) & (np.arange(n - k) > lost[0]) & (m.pace[k:n] > 0.35))
    if len(visible) and visible[0] > HZ:
        s.t = round(float(k + visible[0]) / HZ - 0.55, 3)


def _return_strokes(m):
    """Late overheads while both pairs are still covering their half."""
    attacking = (m.raised > 0.81) & (m.depth > 2.0) & ((m.wing > 0.36) | (m.speed > 1.3))
    covering = halves(m.depth).min(1) > 3.15
    ready = np.where(m.mask, m.depth, 9.0).min(1) > 2.0
    # An approach to the net after play, or simply waiting with a
    # raised racket, is not a return.
    gap = np.hypot(m.x[:, 1::2] - m.x[:, ::2], m.depth[:, 1::2] - m.depth[:, ::2])
    together = ((gap < 1.1) & m.mask[:, 1::2]).any(1)
    stroke = attacking.any(1) & covering & ready & (avg(together, -0.5, 0.5) < 0.33)
    return (avg(stroke, -0.25, 0.25) >= 0.5) & (avg(m.pace, -0.5, 0.5) > 0.39)


def _continuation(m, a, b, returns, active, reset, visible):
    """Two overheads with a visible shuttle and no new service formation.

    The first track may be very short, followed by a high clear outside
    the shot. Do not treat the whole exchange as a break in play.
    """
    if b - a < 3 * HZ:
        return
    span = slice(a, min(b, a + 10 * HZ))
    contact = np.flatnonzero(returns[span] & (m.play[span] > 0))
    if len(contact) < 3 or contact[-1] - contact[0] < HZ:
        return
    k = a + int(contact[-1])
    link = slice(a, k + 1)
    if active[link].min() < 0.3 or reset[link].max() > 0.60 or visible[link].min() < 2.5:
        return
    # Both sides must have broken into a run. One player bending down
    # to pick up the shuttle and knocking it back is a common false return.
    if (halves(m.speed[link]) > 1.65).sum(0).min() < 2:
        return
    return k / HZ


def _ends(m, services, rows, duration):
    arms = m.raised.max(1)
    returns = _return_strokes(m)
    active = avg(m.pace, -0.5, 0.5)
    reset = avg(m.setup.max(1), -0.5, 0.5)
    visible = avg(m.mask.sum(1), -0.5, 0.5)
    motion = ramp(m.speed, 1.0, 1.75)
    burst = (motion.max(1) > 0.72) & (motion.sum(1) > 1.3)
    stroke = (arms > 0.86) & (burst | (peak(m.play, -0.25, 0.25) > 0))
    follow = (arms > 0.72) & (avg(arms, -0.5, 0.5) > 0.49) & (avg(m.pace, -0.6, 0.6) > 0.32)
    cursor = 0
    for i, s in enumerate(services):
        stop = services[i + 1].t - 2.0 if i + 1 < len(services) else duration
        a = round(s.t * HZ)
        b = min(len(m.energy), round(stop * HZ))
        scores = np.cumsum(m.energy[a:b])
        k = 0
        if len(scores):
            drop = np.maximum.accumulate(scores) - scores
            pause = np.flatnonzero((drop > 1.85) & (np.arange(len(scores)) >= HZ * 2.7))
            k = int(np.argmax(scores[: pause[0] + 1] if len(pause) else scores))
        tail = 0.52
        until = s.t + max(2.15, k / HZ + tail)

        # Sparse tracking often only reacquires the return after several seconds.
        while cursor < len(rows) and rows[cursor]["start"] <= s.t - 1.6:
            cursor += 1
        if cursor < len(rows):
            r = rows[cursor]
            if (
                s.t + 1.6 < r["start"] <= s.t + 4.4
                and until < r["end"] < stop + 0.7
                and m.pace[a : round((r["start"] + 0.75) * HZ)].mean() > 0.49
            ):
                tail = 0.25
                until = r["end"] + tail
        # Continue past a missed return only on a fast move or an observed
        # flight AND another stroke. Do not follow a shuttle handed back later.
        k = round(until * HZ)
        rest = slice(max(0, k - 2), min(b, k + 6))
        if (
            k < b
            and not m.play[max(0, k - 4) : k].any()
            and stroke[k : min(k + 13, b)].any()
            and (arms[rest].max() > 0.35 or m.play[rest].any() or m.pace[rest].mean() > 0.55)
            and m.pace[max(0, k - 15) : k].mean() > 0.47
            and arms[max(0, k - 12) : k].mean() > 0.33
        ):
            limit = min(b, k + 6 * HZ + 1)
            for index in np.flatnonzero((stroke | follow)[k:limit]) + k:
                t = int(index) / HZ
                if t - until > 1.5:
                    break
                if t + 0.72 > until:
                    tail = 0.72
                    until = t + tail
        # A long exchange cut short by occlusion would otherwise look
        # like an unexplained gap before the next serve.
        if i + 1 < len(services):
            end = _continuation(m, round(until * HZ), b, returns, active, reset, visible)
            if end is not None:
                tail = 0.52
                until = end + tail
        s.end = round(min(stop, until), 3)
        s.play_end = min(stop, until - tail)


def _reacquired_end(m, launch, end, stop):
    """The first measured flight can come from the last return of a rally.

    Only extend a replay if both pairs have just played overhead and a
    stroke coincides with the recovered track. Do not follow a second
    flight across a gap, e.g. the players returning the shuttle.
    """
    if end >= stop or end <= launch or m.play[launch:end].any():
        return end
    recent = halves(m.raised[max(launch, end - 2 * HZ) : end])
    if not len(recent) or recent.max(0).min() < 0.72:
        return end
    hits = np.flatnonzero(m.play[end : min(stop, end + 3 * HZ)])
    if len(hits) < 3 or hits[0] > HZ:
        return end
    gaps = np.flatnonzero(np.diff(hits) > 2)
    if len(gaps):
        hits = hits[: gaps[0] + 1]
    near = end + int(hits[0])
    swing = slice(max(launch, near - HZ // 2), near + 2)
    if len(hits) < 3 or m.raised[swing].max() <= 0.72 or (m.mask[swing] & (m.depth[swing] <= 1.8)).any():
        return end
    return min(stop, end + int(hits[-1]) + round(0.4 * HZ))


def replay_ends(m, services, duration):
    """Keep the reaction after a quick point and bridge short tracking gaps.

    A second flight while both pairs are active can be the continuation
    of a rally. A lone stationary return after a pause is not sufficient.
    """
    if not services:
        return
    visible = np.mean([m.play[s.k : s.k + 3 * HZ].sum() / (3 * HZ) for s in services])
    sparse = float(ramp(np.asarray(visible), 0.48, 0.24))
    returns = _return_strokes(m)
    arms = peak(halves(m.raised + 0.23 * m.wing), -0.5, 0.5)
    active = avg(m.pace, -0.5, 0.5)
    burst = peak(halves(m.speed), -0.55, 0.55)
    seen = avg(m.play, -0.375, 0.375) >= 0.28
    duel = (arms.min(1) > 0.66) & (burst.min(1) > 1.0)
    stroke = (arms.max(1) > 0.72) & (burst.max(1) > 1.65)
    response = (duel | stroke | seen) & (active > 0.38)
    quiet = ramp(avg(m.play, -0.6, 0.6), 0.42, 0.12)
    work = (
        m.energy
        + 0.055 * ramp(active, 0.35, 0.68) * (0.45 + 0.55 * ramp(arms.max(1), 0.18, 0.74)) * sparse * quiet
    )
    for i, s in enumerate(services):
        stop = services[i + 1].t - 2.0 if i + 1 < len(services) else duration
        a = round(s.t * HZ)
        b = min(round(stop * HZ), len(m.play))
        k = round(s.end * HZ)
        if b <= k:
            continue
        short = float(ramp(np.asarray(s.end - s.t), 4.0, 2.0))
        if short > 0.55 or sparse > 0.5:
            score = np.cumsum(work[a:b])
            drop = np.maximum.accumulate(score) - score
            gap = np.flatnonzero((drop > 2.0 + 2.0 * sparse * short) & (np.arange(len(score)) >= HZ * 2.7))
            best = a + int(np.argmax(score[: gap[0]] if len(gap) else score))
            if best >= k and np.count_nonzero(response[k : best + 2]) > 2:
                # A player gathering the shuttle close to the net can
                # otherwise prolong the clip until the next serve.
                at_net = (m.mask[k : best + 1] & (m.depth[k : best + 1] < 1.8)).any(1)
                if at_net.sum() >= HZ and not m.play[k : best + 1].any():
                    s.end = round(min(stop, s.end + 0.7), 3)
                    continue
                s.play_end = max(s.play_end or s.t, best / HZ)
                s.end = max(s.end, best / HZ + 0.5)
            z = slice(max(0, k - 4), min(k + round(1.4 * HZ), b))
            hot = response[z] & (seen[z] | (arms[z].min(1) > 0.65))
            pts = np.flatnonzero(hot)
            if len(pts) >= 4 and (active[z].mean() > 0.48 or (seen[z].sum() >= 3 and (arms[z] > 0.55).any())):
                end = (z.start + int(pts[-1])) / HZ + 0.65
                s.play_end = max(s.play_end or s.t, end - 0.65)
                s.end = max(s.end, end)
        # When the flight vanished, leave enough time to see the response.
        cushion = (0.34 + 0.66 * short) * 0.93 * sparse
        s.end = round(min(stop, s.end + cushion), 3)
        if sparse > 0.50:
            lo = round(s.end * HZ)
            late = np.flatnonzero(returns[lo : min(b, lo + 2 * HZ)])
            if len(late):
                j = lo + int(late[-1])
                # The last stroke in an overhead exchange may be standing.
                s.play_end = j / HZ
                s.end = min(stop, round(s.play_end + 0.80, 3))
                z = slice(j + HZ, min(b, j + round(2.4 * HZ)))
                if z.start < z.stop and np.where(m.mask[j : z.stop], m.depth[j : z.stop], 9.0).min() > 2.0:
                    follow = halves(m.raised[z])
                    last = np.flatnonzero((follow.max(1) > 0.85) & (follow.min(1) > 0.25))
                    if len(last) >= 2:
                        s.play_end = (z.start + int(last[-1])) / HZ
                        s.end = min(stop, round(s.play_end + 0.8, 3))
        current = round(s.end * HZ)
        recovered = _reacquired_end(m, a, current, b)
        if recovered > current:
            s.end = min(stop, recovered / HZ)
            s.play_end = max(s.play_end or s.t, (recovered - round(0.4 * HZ)) / HZ)


def _active_opening(report, m, end):
    """Distinguish a mid-rally cut from a lone shuttle being handed back."""
    if len(_part(report.get("events", []), 0.0, end)) >= 2:
        return True
    k = max(1, round(end * HZ))
    return m.speed[:k].max() > 1.45 and m.energy[:k].sum() > 0.75


def detect(m, report, own, duration, *, wrists=(), aspect=16 / 9):
    players = report["players"]
    rows = report["rallies"]
    poses = launches(m)
    options = _candidates(m, players, own, poses)
    # Resolve a wide serve from an observed launch before comparing it
    # with a stronger but motionless service stance from the same end.
    confirm_servers(report, options, wrists, aspect, own)
    _check_release(options, poses, report, wrists, aspect)
    options = [s for i, s in enumerate(options) if not _waiting_for_serve(options, i, report, m)]
    _prefer_launch(options, m, poses)
    services = _sequence(options, m)
    _early_release(m, services, poses)
    for i, s in enumerate(services):
        stop = services[i + 1].t - 4 if i + 1 < len(services) else (len(m.play) - 1) / HZ
        _camera_gap(s, stop, m)
    if services and rows:
        first = rows[0]
        if (
            first["start"] < 1.6
            and first["end"] < services[0].t - 1.5
            and first["end"] - first["start"] > 0.7
            and services[0].t - first["end"] < 22
            and _active_opening(report, m, first["end"])
        ):
            # Recording starts mid-rally. Keep the point, never invent the server.
            home = _side(_part(players, 0, first["end"]), own)
            services.insert(0, Service(first["start"], None, None, None, home))
    _ends(m, services, rows, duration)
    return services
