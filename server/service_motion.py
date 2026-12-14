"""Camera-independent evidence of service and rally activity in doubles.

The first coordinate is across court and the second is distance from the
net. Each frame has two slots per end, ordered from the net to the back
line. These slots are *not* identities. Badminton partners frequently
cross, and a player can be hidden behind the partner at service.
"""

from dataclasses import dataclass

import numpy as np
from scipy.ndimage import gaussian_filter1d, maximum_filter1d

from .player_model.camera import project

HZ = 8
WIDTH, LENGTH = 6.10, 13.40


class ServiceObservations:
    """Short-lived cues from the existing pose pass. No extra inference."""

    def __init__(self):
        from .score_cards import ScoreCards

        self.samples = []
        self.cards = ScoreCards()

    def add(self, t, frame, people, floor):
        aspect = frame.shape[1] / frame.shape[0]
        for person in people:
            if person.score < 0.26 or person.height < 0.055:
                continue
            uv = project(floor, person.foot)
            if uv is None:
                continue
            x, y = (uv[0] - 0.5) * WIDTH, (uv[1] - 0.5) * LENGTH
            if abs(x) >= 3.36 or not 0.25 < abs(y) < 7.25:
                continue
            fx, fy = person.foot
            height = max([0.0, *((fy - v) / person.height for u, v in person.wrists)])
            reach = max([0.0, *(abs(fx - u) * aspect / person.height for u, v in person.wrists)])
            self.samples.append((t, x, y, person.score, height, reach, fx))
        self.cards.add(t, frame, floor)


def shift(x, delta):
    """Sample at t+delta with zero padding, never wrap a recording."""
    k = round(delta * HZ)
    if k == 0:
        return x
    y = np.zeros_like(x)
    if k > 0:
        y[:-k] = x[k:]
    else:
        y[-k:] = x[:k]
    return y


def avg(x, start, end):
    n = max(1, round(HZ * (end - start)))
    y = np.cumsum(np.concatenate([np.zeros((1, *x.shape[1:])), x]), axis=0)
    i = np.arange(len(x)) + round(HZ * start)
    return (y[(i + n).clip(0, len(x))] - y[i.clip(0, len(x))]) / n


def peak(x, start, end):
    return shift(
        maximum_filter1d(x, max(1, round(HZ * (end - start))), axis=0, mode="constant"), (start + end) / 2
    )


def ramp(x, lo, hi):
    return np.clip((x - lo) / (hi - lo), 0, 1)


def halves(x):
    return x.reshape(len(x), 2, 2).max(2)


def _grid(samples):
    """Retain the two best detections per half. Never bridge a lost camera."""
    t, _, y, q = samples[:, :4].T
    target = np.arange(0, t.max() + 0.13, 1 / HZ)
    stamps, inv = np.unique(t, return_inverse=True)
    by = inv * 2 + (y > 0)
    order = np.lexsort((-q, by))
    first, cnt = np.unique(by[order], return_index=True, return_counts=True)[1:]
    a = order[first]
    b = order[first + (cnt > 1)]
    swap = abs(y[a]) > abs(y[b])
    arr = np.zeros((len(stamps) * 2, 2, samples.shape[1]))
    arr[by[a], 0] = samples[np.where(swap, b, a)]
    arr[by[b], 1] = samples[np.where(swap, a, b)] * (cnt > 1)[:, None]
    right = np.searchsorted(stamps, target).clip(0, len(stamps) - 1)
    left = (right - 1).clip(0)
    index = np.where(abs(stamps[right] - target) < abs(stamps[left] - target), right, left)
    z = arr.reshape(len(stamps), 4, -1)[index]
    z[abs(target - stamps[index]) > 0.105] = 0
    return z


def _fill_gaps(z):
    """Bridge a brief loss only between two complete, compatible formations.

    These positions describe motion for service detection only. They are
    never added to player tracks or used as observed hits or wrist contacts.
    """
    sides = z.reshape(len(z), 2, 2, -1)
    count = (sides[:, :, :, 3] > 0).sum(axis=2)
    full = count == 2
    frames = np.arange(len(z))[:, None]
    left = np.maximum.accumulate(np.where(full, frames, -HZ), axis=0)
    right = np.minimum.accumulate(np.where(full, frames, len(z) + HZ)[::-1], axis=0)[::-1]
    short = (~full) & (right - left <= round(0.4 * HZ))
    if short.mean() < 0.02:
        return
    t, side = np.nonzero(short)
    a, b = left[t, side], right[t, side]
    u, v = sides[a, side], sides[b, side]
    stable = np.linalg.norm(u[:, :, 1:3] - v[:, :, 1:3], axis=-1).max(1) < 0.20 + 0.25 * (b - a)
    expected = u + (v - u) * ((t - a) / (b - a))[:, None, None]
    # Keep a visible player in their own slot. Reject ambiguous matches.
    single = count[t, side] == 1
    actual = sides[t, side, 0]
    dist = np.linalg.norm(actual[:, None, 1:3] - expected[:, :, 1:3], axis=-1)
    keep = single & (dist.min(1) < 0.52) & (dist.max(1) > 0.72)
    expected[keep, dist[keep].argmin(1)] = actual[keep]
    good = stable & (~single | keep)
    sides[t[good], side[good]] = expected[good]


def _smooth_jitter(z):
    """Dampen unstable feet without smoothing across gaps and crossings."""
    pos = z[:, :, 1:3]
    mask = z[:, :, 3] > 0
    close = (np.linalg.norm(np.diff(pos, axis=0), axis=-1) < 0.90) & mask[1:] & mask[:-1]
    valid = close[1:] & close[:-1]
    if not valid.any():
        return
    residual = (pos[2:] + pos[:-2]) / 2 - pos[1:-1]
    jitter = np.median(np.linalg.norm(residual[valid], axis=-1))
    # A displacement of 0.075 m per sample alone adds 0.6 m/s at 8 Hz.
    amount = ramp(jitter, 0.075, 0.15)
    if amount > 0:
        for _ in range(2):
            neighbors = (pos[2:] + pos[:-2]) / 2
            pos[1:-1] += (neighbors - pos[1:-1]) * (valid * amount * 0.55)[:, :, None]


def _speed(x, depth, mask):
    """Match nearby positions across time without assuming identity by slot."""
    pos = np.stack([x, depth], axis=-1).reshape(len(x), 2, 2, 2)
    seen = mask.reshape(len(x), 2, 2)

    def displacement(seconds):
        other = shift(pos, seconds)
        dist = np.linalg.norm(pos[:, :, :, None] - other[:, :, None], axis=-1)
        shared = shift(seen, seconds)[:, :, None] & seen[:, :, :, None]
        both = np.where(shared, dist, 10)
        best = np.where(both <= both.min(axis=2, keepdims=True) + 0.08, both, 10).min(axis=3)
        return np.where(best < 1.6, best, 0).reshape(len(x), 4) * mask / abs(seconds)

    return (displacement(0.375) + displacement(-0.375)) * 0.5


def _formation(x, depth, mask, speed, image_x):
    # A quiet front player close to the short service line, a covering
    # partner and at least one opponent in a possible receiving position.
    front = mask * np.exp(
        -(((abs(x) - 0.39) / 0.64) ** 2) - (np.maximum(abs(depth - 2.63) - 0.56, 0) / 0.87) ** 2
    )
    backing = np.where(mask, ramp(depth, 3.15, 4.25) * ramp(abs(x), 1.85, 0.45), 0.5)[:, [1, 0, 3, 2]]
    depth_ok = ramp(depth, 1.4, 2.45)
    rival = halves(
        mask * ramp(abs(x), 0.22, 0.92) * ramp(abs(x), 2.65, 1.8) * depth_ok * ramp(depth, 6.35, 5.25)
    )[:, ::-1]
    near = np.min(np.where(mask, depth_ok, 1).reshape(len(x), 2, 2), axis=2)[:, ::-1]
    occupied = mask.reshape(len(x), 2, 2).sum(2)[:, ::-1]
    ready_receivers = rival * (0.4 + 0.6 * near) * (0.75 + 0.25 * (occupied == 2))
    setup = halves(front * (0.58 + 0.42 * backing) * ramp(speed, 1.6, 0.38))
    setup *= ramp(setup[:, ::-1] - setup, 0.35, -0.28) * (0.19 + 0.81 * ready_receivers) * (occupied > 0)

    # A rear player can mask the server in an end-on view. Require the
    # front player to reappear on the same sight line when play resumes.
    rear = halves(
        mask
        * ramp(depth, 3.8, 4.35)
        * ramp(depth, 6, 5.25)
        * ramp(abs(x), 0.72, 0.23)
        * ramp(speed, 1.25, 0.25)
    )
    rear_x = image_x.reshape(len(x), 2, 2)
    rear_fx = np.take_along_axis(rear_x, np.maximum(0, (occupied[:, ::-1] - 1))[:, :, None], axis=-1)[:, :, 0]
    emerges = np.zeros_like(setup)
    for k in range(2, 12):
        later = shift(rear_x[:, :, 0], k / HZ)
        up = shift(front[:, ::2], k / HZ)
        emerges = np.maximum(emerges, up * ramp(abs(later - rear_fx), 0.12, 0.025))
    screen = (
        rear * ramp(ready_receivers, 0.36, 0.83) * ramp(emerges, 0.1, 0.75) * ramp(setup[:, ::-1], 0.45, 0.1)
    )
    screen *= (mask[:, 1::2] == 0) | (depth[:, ::2] < 1.86)
    return front, np.maximum(setup, 0.83 * screen)


@dataclass
class Motion:
    x: np.ndarray
    depth: np.ndarray
    mask: np.ndarray
    speed: np.ndarray
    pace: np.ndarray
    raised: np.ndarray
    wing: np.ndarray
    front: np.ndarray
    setup: np.ndarray
    play: np.ndarray
    launch: np.ndarray
    recorded: np.ndarray
    energy: np.ndarray


def _timeline(report, size):
    play = np.zeros(size)
    launch = np.zeros(size)
    stamps = np.sort([p[0] for key in ("shuttle", "flight") for p in report.get(key, [])])
    if len(stamps):
        idx = (stamps * HZ).round().astype(int)
        inside = (idx >= 0) & (idx < size)
        play[idx[inside]] = 1
        launch[idx[inside & (np.diff(stamps, prepend=-2) > 0.4)]] = 1
    # The existing flight segmentation is a hint, never a point label.
    recorded = np.zeros(size)
    in_window = np.zeros(size)
    for row in report["rallies"]:
        a = round(row["start"] * HZ)
        b = round(row["end"] * HZ)
        if 0 <= a < size:
            recorded[a] = 1
        in_window[a:b] = 1
    return play, launch, recorded, in_window


def measure(report, samples):
    z = _grid(samples)
    _fill_gaps(z)
    _smooth_jitter(z)
    x = z[:, :, 1]
    depth = abs(z[:, :, 2])
    mask = z[:, :, 3] > 0
    speed = _speed(x, depth, mask)
    pace = gaussian_filter1d(ramp(speed, 0.30, 1.7).max(axis=1), 0.7)
    raised = ramp(z[:, :, 4], 0.54, 0.79) * mask
    wing = ramp(z[:, :, 5], 0.15, 0.42)
    front, setup = _formation(x, depth, mask, speed, z[:, :, 6])
    play, launch, recorded, in_window = _timeline(report, len(x))
    # Positive energy extends an exchange. An isolated flight with rackets
    # down after a pause is usually a handback.
    hands = (raised + 0.32 * wing).max(1)
    dash = ramp(speed, 1.35, 2.4).max(1)
    inactive = ramp(avg(raised.max(1), -0.25, 0.875), 0.33, 0.06)
    drift = avg(pace, -0.25, 0.875)
    value = (
        0.27 * ramp(avg(play, -0.5, 0.5), 0, 0.51)
        + 0.26 * pace
        + 0.15 * dash
        + 0.22 * hands
        + 0.14 * in_window
    )
    stopped = ramp(peak(raised.max(1), -0.6, 0.6), 0.54, 0.25)
    energy = value - 0.39 - 0.04 * inactive * ramp(drift, 0.84, 0.42) - 0.11 * stopped
    return Motion(x, depth, mask, speed, pace, raised, wing, front, setup, play, launch, recorded, energy)


@dataclass
class Launch:
    side: np.ndarray
    shape: np.ndarray
    quiet: np.ndarray
    diagonal: np.ndarray
    support: np.ndarray
    arc: np.ndarray
    recorded: np.ndarray
    raw: np.ndarray
    value: np.ndarray


def _response(m, side, delay):
    """Movement by the receivers corroborates a launch even in glare."""
    k = np.arange(len(side))
    gear = ramp(m.speed, 0.45, 1.25)
    opposing = halves(gear)[:, ::-1]
    pounce = peak(avg(opposing, 0, 0.5), 0, 1.5)[k, side]
    dash = peak(halves(ramp(m.speed, 1.2, 2.3)), 0.15, 1.75)[k, 1 - side]
    two = ramp(ramp(m.speed, 0.35, 1.3).sum(1), 0.84, 2.1)
    burst = peak(two, 0.2, 2)
    group = avg(two, 0.175, 2.5)
    arms = halves(m.raised)
    duel = peak(arms, 0, 2.5).min(1)
    swing = peak(abs(arms - shift(arms, -0.38)), 0, 1.5)[k, 1 - side]
    support = 0.30 * pounce + 0.21 * duel + 0.23 * delay + 0.26 * burst
    return pounce, dash, group, swing, support


def _diagonal(m, side):
    # A receiver stands across the net in the opposite service court.
    # A pair standing level is ambiguous, keep their contribution small.
    k = np.arange(len(side))
    front = m.x[:, ::2]
    product = front * front[:, ::-1]
    gap = (m.depth[:, 1::2] - m.depth[:, ::2])[:, ::-1]
    aligned = ramp(-product, 0.025, 0.27) * m.mask[:, ::2][:, ::-1] * ramp(gap, -0.2, 0.25)
    conflict = ramp(product, 0.06, 0.28) * ramp(gap, 0.1, 0.55)
    return avg(aligned, -0.75, -0.10)[k, side], avg(conflict, -0.75, -0.10)[k, side]


def launches(m):
    """Rank service starts on a common time grid, without using previous wins."""
    # Estimate the stance over observed frames. Missing
    # images during a pan are not negative votes against a service.
    visible = m.mask.any(1)
    flight = ramp(avg(m.play, -0.8, 1.0), 0.04, 0.38)

    def hold(span):
        coverage = 1.0 - flight * (1.0 - avg(visible, -span, 0))
        return avg(m.setup, -span, 0) / np.maximum(0.60, coverage)[:, None]

    still = 0.7 * hold(0.75) + 0.3 * hold(1.5)
    side = still.argmax(axis=1)
    shape = still.max(axis=1)
    quiet = 1 - avg(m.pace, -0.875, 0)
    clear = 1 - avg(m.play, -1.25, -0.125)
    serve = peak(m.launch, -0.125, 0.625)
    arc = ramp(avg(m.play, 0, 2.5), 0, 0.38)
    active = avg(m.pace, 0.375, 2.5)
    delay = avg(m.pace, 0.125, 1.375)
    change = ramp(shape - avg(m.setup, 0.625, 2.125).max(1), 0, 0.58)
    ready = avg(halves(m.raised * 0.8 + m.wing * 0.2), -0.375, 0.25).mean(1)
    returners = avg(halves(m.raised), 0.25, 1.75).mean(1)
    recorded = peak(m.recorded, -1.25, 2.25)
    gap = ramp(avg(m.play, -2.5, -0.4), 0.31, 0.06)
    calm = ramp(avg(m.pace, -1.7, -0.375), 0.5, 0.13)

    # Combine the hold before the serve with the first flight and response.
    # The weights rank competing observations, they are not probabilities.
    reaction = (
        0.14
        + 0.15 * delay
        + 0.20 * active
        + 0.14 * change
        + 0.18 * serve
        + 0.14 * arc
        + 0.20 * ready
        + 0.12 * returners
    )
    raw = shape**0.76 * (0.34 + 0.66 * quiet) * (0.65 + 0.35 * clear) * reaction
    raw *= 0.50 + 0.50 * gap
    raw *= 0.66 + 0.34 * recorded
    raw *= 0.75 + 0.25 * ramp(active, 0.21, 0.65)
    raw *= 0.74 + 0.26 * ramp(ready, 0.08, 0.46)
    raw += 0.105 * recorded * gap * ramp(shape, 0.16, 0.60) * (0.5 + 0.5 * active)
    raw *= 0.49 + 0.51 * calm
    raw += 0.065 * ramp(shape, 0.70, 0.9) * ramp(quiet, 0.42, 0.90) * ramp(arc + 0.5 * active, 0.22, 0.85)

    # A service formation and a coordinated response can survive occlusion
    # of the whole first flight. Discount idle holds and repeated setups.
    k = np.arange(len(shape))
    diagonal, conflict = _diagonal(m, side)
    pounce, dash, group, swing, support = _response(m, side, delay)
    release = ramp(change + 0.45 * dash + 0.34 * group, 0.15, 1.25)
    posture = ramp(shape, 0.32, 0.78) * (0.52 + 0.48 * quiet) * (0.5 + 0.5 * calm) * (0.46 + 0.54 * gap)
    reaction = (
        0.32 * support + 0.18 * release + 0.20 * active + 0.10 * swing + 0.20 * ramp(diagonal, 0.1, 0.76)
    )
    value = (raw + 0.23 * posture * reaction * (1 - 0.68 * recorded)) * (
        0.73 + 0.27 * ramp(conflict, 0.88, 0.25)
    )
    next_hold = peak(avg(m.setup, 0, 0.8), 2.1, 5.75)[k, side]
    unchanged = avg(m.setup, 1.45, 3.8)[k, side]
    sprint = peak(ramp(m.speed, 1.45, 3.0).max(1), 0, 2.75)
    value *= 1 - 0.32 * ramp(next_hold, 0.66, 0.90) * ramp(group, 0.25, 0.04) * (1 - arc)
    value *= 1 - 0.36 * ramp(unchanged, 0.59, 0.85) * (1 - arc)
    value *= 1 - 0.32 * ramp(next_hold, 0.73, 0.95) * ramp(sprint, 0.42, 0.09) * (1 - arc) * ramp(
        group, 0.40, 0.15
    )
    value += 0.03 * posture * ramp(diagonal, 0.2, 0.65) * ramp(pounce, 0.3, 0.8) * ramp(unchanged, 0.93, 0.42)
    value += 0.045 * posture * (1 - recorded) * ramp(support, 0.35, 0.77) * ramp(unchanged, 0.60, 0.18)
    value = np.maximum(value, raw * (0.85 + 0.15 * diagonal) * (0.85 + 0.15 * recorded))

    # When receivers swap positions the opposite team can stand still for
    # seconds. Require a stroke, movement by the server or an actual flight.
    speed = peak(m.speed[:, ::2], 0, 3)[k, side]
    hand = peak(m.wing[:, ::2], 0, 3)[k, side]
    visible = avg(m.mask[:, ::2], 0, 3)[k, side]
    engagement = np.maximum(ramp(speed, 0.6, 1.0), ramp(hand, 0.22, 0.52))
    passive = visible * (1 - peak(m.play, 0, 3)) * (1 - engagement)
    value *= 1 - 0.56 * passive
    return Launch(side, shape, quiet, diagonal, support, arc, recorded, raw, value)
