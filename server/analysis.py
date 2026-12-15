"""Measured video events. Never project an airborne shuttle onto the court floor."""

import itertools
import subprocess
from bisect import bisect_left, bisect_right
from collections import defaultdict
from math import hypot

import cv2
import numpy as np


def detect(path, at):
    from .players import detect as locate

    return locate(path, at)


def calibrate(path, progress):
    from .player_model.calibration import calibrate as locate

    return locate(path, progress)


def peaks(path) -> list[float] | None:
    """Return no result for a missing audio stream, an empty list for quiet audio."""
    # Short spectral transients support a change of direction, never a point outcome.
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-i",
        path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-f",
        "s16le",
        "-",
    ]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        power = []
        while chunk := proc.stdout.read(160 * 2 * 500):
            samples = np.frombuffer(chunk, dtype="<i2").astype(np.float32)
            x = samples[: len(samples) // 160 * 160].reshape(-1, 160)
            power.extend(np.mean(np.diff(x, axis=1) ** 2, axis=1))
    if not power:
        return None
    if len(power) < 20:
        return []
    from scipy.ndimage import median_filter
    from scipy.signal import find_peaks

    raw = np.array(power)
    ratio = raw / (median_filter(raw, size=19) + 100)
    idx, _ = find_peaks(ratio, height=8, distance=10)
    return (idx / 50).tolist()


def impact_events(shuttle, players, audio, wrists=(), aspect=16 / 9):
    """Contact candidates from direction changes and short flights near a visible wrist."""
    events = []
    wtimes = [p[0] for p in wrists]
    ftimes = [p[0] for p in players]

    def distance(x, y, a, b):
        return hypot((x - a) * aspect, y - b)

    for i, point in enumerate(shuttle):
        t, x, y = point[:3]
        # An isolated disappearance may mean occlusion. Require an athlete and
        # substantial motion at the start/end of a track, never a point outcome.
        left = i == 0 or t - shuttle[i - 1][0] > 0.085
        right = i + 1 == len(shuttle) or shuttle[i + 1][0] - t > 0.085
        sound = bisect_left(audio, t - 0.09) < bisect_left(audio, t + 0.13)
        if left or right:
            k = i + 3 if left else i - 3
            if left and right or k < 0 or k >= len(shuttle):
                continue
            other = shuttle[k]
            if abs(other[0] - t) > 0.14 or distance(x, y, *other[1:3]) < 0.055:
                continue
            quality = 0.6
        else:
            if i < 2 or i + 2 >= len(shuttle):
                continue
            a, c = shuttle[i - 2], shuttle[i + 2]
            if max(shuttle[k][0] - shuttle[k - 1][0] for k in range(i - 1, i + 3)) > 0.08:
                continue
            u, v = (x - a[1]) * aspect, y - a[2]
            w, z = (c[1] - x) * aspect, c[2] - y
            if min(hypot(u, v), hypot(w, z)) < 0.012:
                continue
            cosine = (u * w + v * z) / (hypot(u, v) * hypot(w, z))
            if cosine > (0.52 if sound else -0.12):
                continue
            quality = 1 - cosine

        distances = {}
        for p in wrists[bisect_left(wtimes, t - 0.13) : bisect_left(wtimes, t + 0.13)]:
            d = distance(p[2], p[3], x, y)
            distances[p[1]] = min(distances.get(p[1], 1), d)
        order = sorted(distances, key=distances.get)
        hitter = None
        if order:
            nearest = order[0]
            below_feet = any(
                p[1] == nearest and p[3] < y - 0.02
                for p in players[bisect_left(ftimes, t - 0.09) : bisect_left(ftimes, t + 0.09)]
            )
            reach = 0.115 if (left or right) and not sound else 0.19
            if (
                not below_feet
                and distances[nearest] < reach
                and (len(order) < 2 or distances[order[1]] > distances[nearest] + 0.055)
            ):
                hitter = nearest
        if hitter is None and (left or right or not sound):
            continue
        quality += int(sound)
        if events:
            last, who, score = events[-1]
            if t - last < 0.25 or (who is not None and hitter == who and t - last < 0.58):
                if score >= quality:
                    continue
                events.pop()
        events.append([t, hitter, quality])
    return [[round(t, 3), who] for t, who, _ in events]


def refine_contacts(shuttle, players, wrists, events, spans, aspect=16 / 9):
    """Add measured reversals near a player only within already selected rallies.

    Call after split_play. Preserve every original event and never interpolate
    a timestamp, a shuttle position, or a player identity across a gap.
    """
    if not spans or not wrists or not players:
        return events
    starts = [s for s, _ in spans]
    hits = [e[0] for e in events]
    hands = [p[0] for p in wrists]
    feet = [p[0] for p in players]
    extra = []

    def discontinuous(start, end):
        return any(shuttle[j + 1][0] - shuttle[j][0] > 0.08 for j in range(start, end))

    for i in range(2, len(shuttle) - 2):
        t, x, y = shuttle[i][:3]
        span = bisect_right(starts, t) - 1
        if span < 0 or t >= spans[span][1]:
            continue
        if extra and t - extra[-1][0] < 0.32:
            continue
        if bisect_left(hits, t - 0.32) < bisect_right(hits, t + 0.32):
            continue

        gap = shuttle[i + 1][0] - t
        interrupted = gap > 0.085
        if interrupted:
            # At the end of a flight require four observations on each side.
            # The next flight must already be moving back from the player.
            if i < 3 or i + 4 >= len(shuttle) or gap > 0.30:
                continue
            left, right, end = i - 3, i + 1, i + 4
        else:
            left, right, end = i - 2, i, i + 2
        if discontinuous(left, i) or discontinuous(right, end):
            continue
        before, after, last = shuttle[left], shuttle[right], shuttle[end]
        u, v = (x - before[1]) * aspect, y - before[2]
        w, z = (last[1] - after[1]) * aspect, last[2] - after[2]
        incoming, outgoing = hypot(u, v), hypot(w, z)
        # Reject the top of an arc. Require a horizontal reversal as well as
        # a change of heading greater than about 107 degrees.
        if u * w >= 0 or u * w + v * z >= -0.3 * incoming * outgoing:
            continue
        if interrupted:
            dx, dy = (after[1] - x) * aspect, after[2] - y
            if (
                t - before[0] > 0.14
                or last[0] - after[0] > 0.14
                or incoming < 0.055
                or outgoing <= 0.045
                or dx * w <= 0
                or hypot(dx, dy) >= 5 * gap
            ):
                continue
        elif min(incoming, outgoing) < 0.012:
            continue

        distances = {}
        for _, who, a, b in wrists[bisect_left(hands, t - 0.13) : bisect_left(hands, t + 0.13)]:
            distances[who] = min(distances.get(who, 1), hypot((a - x) * aspect, b - y))
        if not distances:
            continue
        order = sorted(distances, key=distances.get)
        nearest = order[0]
        if distances[nearest] >= (0.19 if interrupted else 0.23):
            continue
        height = min(
            (
                p[3] - y
                for p in players[bisect_left(feet, t - 0.09) : bisect_left(feet, t + 0.09)]
                if p[1] == nearest
            ),
            default=0,
        )
        if height <= 0.05:
            continue
        # A continuous turn can be counted when several hands overlap, but
        # cannot identify the hitter. Across a break require a unique wrist.
        if interrupted and len(order) > 1 and distances[order[1]] <= distances[nearest] + 0.055:
            continue
        nearby = events[bisect_left(hits, t - 0.58) : bisect_left(hits, t + 0.58)]
        if any(who == nearest and abs(s - t) < 0.58 for s, who in nearby + extra[-1:]):
            continue
        extra.append([round(t, 3), nearest if interrupted else None])
    return sorted(events + extra, key=lambda e: e[0])


def confirm_returns(shuttle, players, wrists, audio, events, spans, aspect=16 / 9):
    """Count corroborated returns inside existing rallies without inferring the hitter."""
    if not spans or not (audio or wrists):
        return events
    starts = [s for s, _ in spans]
    hits = [t for t, _ in events]
    feet = [p[0] for p in players]
    hands = [p[0] for p in wrists]
    extra = []

    def velocity(i, j):
        if j >= len(shuttle):
            return None
        for k in range(i, j):
            if not 0 < shuttle[k + 1][0] - shuttle[k][0] <= 0.08:
                return None
        # Reject a chain of weak or unscored detections.
        block = shuttle[i : j + 1]
        if any(len(p) < 4 for p in block) or sum(p[3] for p in block) < 0.4 * len(block):
            return None
        a, b = shuttle[i], shuttle[j]
        dt = b[0] - a[0]
        u, v = (b[1] - a[1]) * aspect / dt, (b[2] - a[2]) / dt
        return u, v, hypot(u, v)

    def reach(point):
        t, x, y = point[:3]
        close = wrists[bisect_left(hands, t - 0.13) : bisect_right(hands, t + 0.13)]
        if not close:
            return float("inf"), 0, t
        distance, who = min((hypot((p[2] - x) * aspect, p[3] - y), p[1]) for p in close)
        nearby = players[bisect_left(feet, t - 0.12) : bisect_right(feet, t + 0.12)]
        height = min((p[3] - y for p in nearby if p[1] == who), default=0)
        return distance, height, t

    def available(first, last):
        k = bisect_right(starts, first) - 1
        return (
            k >= 0
            and last < spans[k][1]
            and bisect_left(hits, first - 0.32) == bisect_right(hits, last + 0.32)
            and (not extra or extra[-1][0] < first - 0.32)
        )

    for i in range(3, len(shuttle) - 1):
        a, b = shuttle[i : i + 2]
        first, last = a[0], b[0]
        gap = last - first
        if gap <= 0.085 or not available(first, first):
            continue
        incoming = velocity(i - 3, i)
        if not incoming:
            continue
        u, v, speed = incoming
        distance, height, stamp = reach(a)
        # A microphone in a shared hall also hears the adjacent courts.
        # An isolated impulse requires a visible, elevated wrist at the flight end.
        pulse = bisect_left(audio, first - 0.04)
        if (
            pulse < len(audio)
            and audio[pulse] <= first + 0.04
            and bisect_right(audio, first + 0.04) == pulse + 1
            and speed >= 0.25
            and (gap > 0.45 or (available(first, last) and (b[1] - a[1]) * u < 0))
            and distance < 0.115
            and height > 0.15
            and available(min(first, audio[pulse]), max(first, audio[pulse]))
        ):
            extra.append([round(audio[pulse], 3), None])
            continue

        if gap > 0.45 or not available(first, last):
            continue
        outgoing = velocity(i + 1, i + 4)
        if not outgoing:
            continue
        w, z, back = outgoing
        if min(speed, back) < 0.2 or max(speed, back) < 0.6:
            continue
        if u * w >= 0 or u * w + v * z >= -0.35 * speed * back:
            continue
        dx, dy = (b[1] - a[1]) * aspect, b[2] - a[2]
        if hypot(dx, dy) > 5 * gap or (dx * w < 0 and abs(dx) > 0.12):
            continue

        # A distant second endpoint may already be near the receiving player.
        # Only take the second wrist into account for a short spatial gap.
        if hypot(dx, dy) < 0.18:
            other = reach(b)
            if other[0] < distance or (dx * w < 0 and other[0] < 0.115 and other[1] > 0.02):
                distance, height, stamp = other
        if distance > 0.23 or height <= 0.02:
            # Without wrist support require a single measured transient and
            # an especially sharp reversal over a brief gap.
            stop = bisect_right(audio, last + 0.04)
            if stop - pulse != 1 or gap > 0.30 or u * w + v * z > -0.65 * speed * back:
                continue
            stamp = audio[pulse]
            if not available(min(stamp, first), max(stamp, last)):
                continue
        if available(round(stamp, 3), round(stamp, 3)):
            extra.append([round(stamp, 3), None])
    return sorted(events + extra, key=lambda e: e[0])


def _runner_bins(players):
    """Count each moving athlete once per half second, at the midpoint of the step."""
    prev = {}
    runners = defaultdict(set)
    for t, idx, _, _, x, y, _ in players:
        if x is None or y is None:
            continue
        if idx in prev:
            old, u, v = prev[idx]
            if t - old < 0.35:
                continue
            if t - old < 0.65 and 1.65 < hypot((x - u) * 6.1, (y - v) * 13.4) / (t - old) < 8:
                runners[int(t + old)].add(idx)
        prev[idx] = t, x, y
    return runners


def _flight_windows(shuttle):
    """Track only short, observed steps. Keep gaps out of the measured trajectory."""
    flights = []
    for a, b in itertools.pairwise(shuttle):
        delta = b[0] - a[0]
        if not (0 < delta <= 0.08 and 0.001 < hypot(a[1] - b[1], a[2] - b[2]) < 0.28):
            continue
        if not flights or a[0] - flights[-1][1] > 0.15:
            flights.append([a[0], b[0], 1])
        else:
            flights[-1][1] = b[0]
            flights[-1][2] += 1
    return [(first, last) for first, last, count in flights if count >= 5]


def _near_longer_exchange(groups, index):
    """A brief flight near a longer exchange may be a return between points."""
    first, last = groups[index]
    # Favour the earlier flight if the durations differ by only a few frames.
    if index:
        start, end = groups[index - 1]
        if first - end < 5 and end - start > last - first - 0.2:
            return True
    if index + 1 < len(groups):
        start, end = groups[index + 1]
        if start - last < 5 and end - start > last - first + 0.2:
            return True
    return False


def _recover_net_flights(shuttle, players, wrists, fragments):
    """Recover only measured paths near a player. A fall is not itself a hit."""
    if not (fragments and players and wrists):
        return shuttle, shuttle, set()
    runners = _runner_bins(players)
    feet = [p[0] for p in players]
    hands = [p[0] for p in wrists]
    times = [p[0] for p in shuttle]
    isolated = set()
    extra = []
    launches = []
    occupied = []
    for _, lift, path in sorted(fragments, key=lambda row: row[0], reverse=True):
        first, x, y = path[0][:3]
        last, u, v = path[-1][:3]
        # Never replace an accepted observation or join two different paths.
        if bisect_left(times, first - 0.09) < bisect_right(times, last + 0.09):
            continue
        if any(first <= stop + 0.09 and start <= last + 0.09 for start, stop in occupied):
            continue
        if not any(runners.get(i) for i in range(int((first - 0.25) * 2), int((last + 0.9) * 2) + 1)):
            continue
        xs = [p[2] for p in players[bisect_left(feet, first - 0.25) : bisect_right(feet, last + 0.25)]]
        if not xs or max(xs) - min(xs) < 0.15:
            continue
        # In a side view a net exchange should be inside the players' horizontal range.
        mid = (x + u) / 2
        if abs(mid - (min(xs) + max(xs)) / 2) > 0.34 * (max(xs) - min(xs)):
            continue
        near = wrists[bisect_left(hands, first - 0.13) : bisect_right(hands, first + 0.13)]
        if not near:
            continue
        # The fragment geometry is measured on the 512 x 288 detector input.
        distance = min(hypot((p[2] - x) * 16 / 9, p[3] - y) for p in near)
        field = wrists[bisect_left(hands, first - 0.15) : bisect_right(hands, last + 0.15)]
        wrist_line = float(np.median([p[3] for p in field]))
        if lift:
            if distance > 0.06 or y < wrist_line - 0.04:
                continue
        elif distance > 0.15 or y > wrist_line + 0.02 or v < wrist_line + 0.05:
            continue
        if lift:
            launches.extend(path)
        extra.extend(path)
        occupied.append((first, last))
        if (
            distance < 0.10
            and last - first > 0.35
            and bisect_left(times, first - 2.2) == bisect_right(times, last + 2.2)
        ):
            isolated.add((first, last))
    # A player can swing at a falling shuttle and miss. Only include a new
    # path in the contact detector if it rises from a visible hand.
    flights = sorted(shuttle + extra, key=lambda p: p[0])
    contacts = sorted(shuttle + launches, key=lambda p: p[0])
    return flights, contacts, isolated


def _high_arc(shuttle, players, first, last):
    """A high clear and a receiver retreating by a metre support a rally, not a counted hit."""

    def stamp(row):
        return row[0]

    points = shuttle[bisect_left(shuttle, first, key=stamp) : bisect_right(shuttle, last, key=stamp)]
    if len(points) < 15 or sum(p[3] for p in points if len(p) > 3) < 0.55 * len(points):
        return False
    x0, y0 = points[0][1:3]
    x1, y1 = points[-1][1:3]
    if abs(x1 - x0) < 0.22 or min(y0, y1) - min(p[2] for p in points) < 0.10:
        return False
    if any(b[0] - a[0] > 0.20 for a, b in itertools.pairwise(points)):
        return False

    before, after = defaultdict(list), defaultdict(list)
    lo = bisect_left(players, first - 0.2, key=stamp)
    hi = bisect_right(players, last + 0.2, key=stamp)
    for t, who, x, y, _, depth, _ in players[lo:hi]:
        if depth is None:
            continue
        if t <= first + 0.2:
            before[who].append(depth)
        elif t >= last - 0.2 and abs(x - x1) < 0.15 and y > y1 + 0.1:
            after[who].append(depth)
    for who in before.keys() & after.keys():
        if min(len(before[who]), len(after[who])) >= 2:
            start = float(np.median(before[who])) - 0.5
            end = float(np.median(after[who])) - 0.5
            if start * end > 0 and (abs(end) - abs(start)) * 13.4 >= 1:
                return True
    return False


def split_play(shuttle, players, duration, events=(), isolated=()):
    """Anchor every window in a flight. Motion alone cannot create a rally or a hit."""
    runners = _runner_bins(players)
    hits = [e[0] for e in events]

    def movement(start, end):
        return sum(len(runners.get(i, ())) for i in range(int(start * 2), int(end * 2) + 1))

    def contacts(start, end):
        return bisect_left(hits, end + 0.08) - bisect_left(hits, start - 0.08)

    def image_y(t):
        # The endpoints in _flight_windows are exact observations.
        return shuttle[bisect_left(shuttle, t, key=lambda p: p[0])][2]

    def continues(start, end, first, last):
        gap = first - end
        # A few uncorroborated frames after a pause need not be part of the rally.
        if gap < 1.4 or (gap < 2.2 and (last - first > 0.4 or contacts(first, last))):
            return True
        # Two short pieces can bracket a missing stretch. Require a launch,
        # a descent and footwork. A second contact can support a longer gap.
        if (
            gap < 3.6
            and end - start < 1
            and last - first < 1
            and contacts(start, end)
            and image_y(start) - image_y(end) > 0.05
            and image_y(last) - image_y(first) > 0.05
            and movement(end - 0.25, last + 0.9)
            and (contacts(first, last) or (gap < 2.2 and movement(first - 0.25, last + 0.9) >= 3))
        ):
            return True
        # A longer occlusion needs a nearby contact candidate and sustained
        # footwork up to the moment the shuttle reappears.
        return (
            gap < 4.2
            and contacts(end - 1, last) > 0
            and movement(end + 0.1, first - 0.1) >= 1.35 * gap
            and movement(first - 0.9, first - 0.1) > 0
        )

    groups = []
    for first, last in _flight_windows(shuttle):
        if groups and continues(*groups[-1], first, last):
            groups[-1] = groups[-1][0], last
        else:
            groups.append((first, last))

    spans = []
    for index, (first, last) in enumerate(groups):
        # A short, isolated flight near the net already passed the pose and
        # motion checks. Keep the boundaries near its actual observations.
        if (first, last) in isolated:
            spans.append((round(max(0, first - 0.2), 3), round(min(duration, last + 0.2), 3)))
            continue
        length = last - first
        strikes = contacts(first, last)
        active = movement(first - 0.25, last + 0.9)
        if (
            active < 3
            and (length < 0.35 or (length < 1.2 and not strikes))
            and (active < 2 or length < 0.6 or not _high_arc(shuttle, players, first, last))
        ):
            # Distinguish an isolated exchange from a return between rallies.
            # Do not extend through the previous or next observed path.
            gap_before = first - (groups[index - 1][1] if index else 0)
            gap_after = (groups[index + 1][0] if index + 1 < len(groups) else duration) - last
            pause = min(gap_before, gap_after)
            lead = movement(first - 1.6, first - 0.1)
            tail = movement(last + 0.6, last + 2.5)
            rise = image_y(first) - image_y(last)
            if (
                pause >= 5
                and strikes
                and ((rise > 0.05 and not lead and (active or tail >= 3)) or (rise < -0.2 and active))
            ):
                # A contact candidate can confirm a brief launch or descent.
                before = 0.3 if rise > 0 else 1.0
                after = 2.5 if tail >= 3 else 1.0 if rise > 0 else 0.4
            elif gap_before >= 4 and gap_after >= 3 and length >= 0.65 and lead >= 4 and rise < -0.2:
                # A steep landing after a run can be all that remains visible.
                before, after = 2.5, 0.45
            elif pause >= 7 and (active or lead or tail):
                lo = bisect_left(shuttle, first, key=lambda p: p[0])
                hi = bisect_right(shuttle, last, key=lambda p: p[0])
                path = shuttle[lo:hi]
                if (
                    len(path) < 10
                    or sum(p[3] for p in path if len(p) > 3) < 0.5 * len(path)
                    or any(q[0] - p[0] > 0.35 for p, q in itertools.pairwise(path))
                    or max(p[2] for p in path) - min(p[2] for p in path) < 0.02
                ):
                    continue
                before, after = (1.2 if rise < -0.2 or length >= 1 else 0.5), 0.45
            else:
                continue
            start = max(0, first - before, spans[-1][1] if spans else 0)
            spans.append((round(start, 3), round(min(duration, last + after), 3)))
            continue
        # A launch and a catch can both be near wrists. Two endpoints by
        # themselves are weak evidence of a separate point during a break.
        weak = strikes < 3 and (not strikes or active < 5)
        if length < 1.6 and weak and _near_longer_exchange(groups, index):
            continue
        start = max(0, first - (1.2 if movement(first - 0.6, first - 0.1) else 0.2))
        end = min(duration, last + (1.5 if movement(last + 0.35, last + 1.4) >= 3 else 0.5))
        # Pad only a continuing run. Never cover the next visible exchange.
        if (
            (index + 1 == len(groups) or groups[index + 1][0] - last >= 4)
            and image_y(last) <= image_y(first) + 0.05
            and movement(last + 0.5, last + 2.5) >= 6
            and movement(last + 1.5, last + 2.5) >= 2
        ):
            end = min(duration, last + 2.5)
        if spans and start < spans[-1][1]:
            # Only padding can overlap. Split it without dropping either flight.
            previous, stop = spans[-1]
            start = round((stop + start) / 2, 3)
            spans[-1] = previous, start
        if end > start:
            spans.append((round(start, 3), round(end, 3)))
    return spans


def cell(x, y):
    if x is None or y is None or not (0 <= x <= 1 and 0 <= y <= 1):
        return None
    return min(5, int(6 * y)) * 2 + min(1, int(2 * x))


def regions(players, rallies, me, mate):
    """Use only the last *observed* position close to the estimated window end."""
    visits = [0] * 12
    ends = []
    timestamps = [p[0] for p in players]
    side = front = 0
    for r in rallies:
        paired = {}
        last = None
        for t, who, _, _, x, y, _ in players[
            bisect_left(timestamps, r["start"]) : bisect_left(timestamps, r["end"])
        ]:
            zone = cell(x, y)
            if zone is None:
                continue
            if who == me:
                visits[zone] += 1
                if r["end"] - t <= 0.55:
                    last = zone
            if who in (me, mate):
                paired.setdefault(round(t, 2), {})[who] = (x, y)
        ends.append(last)
        for group in paired.values():
            if me not in group or mate not in group:
                continue
            a, b = group[me], group[mate]
            if (a[1] - 0.5) * (b[1] - 0.5) < 0:
                continue
            if abs(a[1] - b[1]) * 13.4 > abs(a[0] - b[0]) * 6.1:
                front += 1
            else:
                side += 1
    return {"visits": visits, "ends": ends, "front": front, "side": side}


def _in_play(row):
    """Use the observed play window for analytics only. Keep full replay bounds."""
    play = (row.get("estimate") or {}).get("play")
    if play and row["start"] <= play[0] < play[1] <= row["end"]:
        return dict(row, start=play[0], end=play[1])
    return row


def summarize(report):
    from .scoring import overview

    rows = [_in_play(row) for row in report["rallies"]]
    known = [r for r in rows if r["win"] is not None]
    scores = {}
    for r in known:
        scores.setdefault(r["game"], [0, 0])[0 if r["win"] else 1] += 1
    counts = [r["hits"] for r in rows if r["hits"] is not None]
    zones = regions(report.get("players", []), rows, report.get("me", 0), report.get("mate"))
    losses = [z for r, z in zip(rows, zones["ends"]) if r["win"] is False and z is not None]
    return dict(
        count=len(rows),
        **(
            {"repetitions": len(report["practice"]["repeats"])} if report.get("practice") and not rows else {}
        ),
        labelled=len(known),
        won=sum(r["win"] for r in known),
        scores=[{"game": i, "score": s} for i, s in sorted(scores.items())],
        avg=round(sum(counts) / len(counts), 1) if counts else None,
        avgSeconds=round(sum(r["end"] - r["start"] for r in rows) / len(rows), 1) if rows else None,
        rearLost=sum(z < 2 or z >= 10 for z in losses),
        mappedLost=len(losses),
        **zones,
        **overview(rows, scores, report.get("me")),
    )


def _background_arcs(shuttle, aspect, court, spans, events, viewports):
    """Hide isolated slow, flat arcs behind the near pair in an oblique view."""
    hidden = set()
    if not court:
        return hidden
    shift = court[2][0] + court[3][0] - court[0][0] - court[1][0]
    if abs(shift) <= 0.55:
        return hidden
    times = [p[0] for p in shuttle]
    hits = [t for t, _ in events]
    for start, end in spans:
        if any(a < end and b > start for a, b, _ in viewports):
            continue
        lo, hi = bisect_left(times, start), bisect_left(times, end)
        flights = _flight_windows(shuttle[lo:hi])
        if len(flights) < 2:
            continue
        candidates = []
        for first, last in flights:
            if bisect_left(hits, first - 0.5) != bisect_right(hits, last + 0.5):
                continue
            i, j = bisect_left(times, first), bisect_right(times, last)
            if (i and first - times[i - 1] < 0.2) or (j < len(times) and times[j] - last < 0.2):
                continue
            xs = [p[1] if shift > 0 else 1 - p[1] for p in shuttle[i:j]]
            ys = [p[2] for p in shuttle[i:j]]
            width = max(xs) - min(xs)
            if max(xs) < 0.5 or max(ys) > 0.5 or width >= min(0.18, 0.4 * (last - first)):
                continue
            if 3 * (max(ys) - min(ys)) < aspect * width:
                candidates.append(range(i, j))
        # Never erase the only evidence for a rally or filter manual search outside it.
        if len(candidates) < len(flights):
            hidden.update(itertools.chain.from_iterable(candidates))
    return hidden


def _display_shuttle(shuttle, aspect=16 / 9, court=(), spans=(), events=(), viewports=()):
    """Hide weak overrun at a return. Keep the full signal for rally and hit detection."""

    def velocity(a, b):
        dt = b[0] - a[0]
        return (b[1] - a[1]) * aspect / dt, (b[2] - a[2]) / dt

    hidden = _background_arcs(shuttle, aspect, court, spans, events, viewports)
    for i in range(2, len(shuttle) - 3):
        a, b, c, d, e, f = shuttle[i - 2 : i + 4]
        if min(len(a), len(b), len(c)) < 4 or not c[3] < 0.5 <= a[3]:
            continue
        if any(not 0 < q[0] - p[0] <= 0.08 for p, q in itertools.pairwise((a, b, c, d, e, f))):
            continue
        # After contact a weak peak can continue along the old path for
        # one or two frames. Require an isolated jump in the return direction,
        # faster than both measured legs. Speeds are in frame heights/second.
        u, v = velocity(a, c)
        x, y = velocity(c, d)
        r, s = velocity(d, f)
        if x * u + y * v >= 0 or x * r + y * s <= 0:
            continue
        if hypot(x, y) > 2 * max(0.5, hypot(u, v), hypot(r, s)):
            hidden.add(i)
            if c[3] <= b[3] < 0.5:
                hidden.add(i - 1)
    return [point for i, point in enumerate(shuttle) if i not in hidden]


def analyze(path, config, progress):
    from . import vision
    from .contrast import recover_contrast
    from .exchange_recovery import recover_video
    from .exchanges import refine_windows
    from .flight import complete_flights, restore
    from .players import track as track_people
    from .replay_flights import recover as replay_flights
    from .replay_flights import supplement
    from .scene_changes import SceneChanges, registered_spans
    from .score_review import refine_score
    from .scoring import apply_estimates, match_opening, service_windows
    from .service_motion import ServiceObservations
    from .service_sequence import frame_replays
    from .service_sequence import refine as refine_sequence
    from .shuttle import Replay
    from .shuttle import track as track_shuttle

    # Reserve visible progress for the selective second pass. Its cost
    # varies from a few seconds to another full TrackNet scan on sparse clips.
    notify = progress
    scale = 0.8 if config["players"] else 1.0

    def progress(fraction, stage):
        notify(scale * fraction, stage)

    video = cv2.VideoCapture(str(path))
    try:
        duration = video.get(cv2.CAP_PROP_FRAME_COUNT) / video.get(cv2.CAP_PROP_FPS)
        aspect = video.get(cv2.CAP_PROP_FRAME_WIDTH) / video.get(cv2.CAP_PROP_FRAME_HEIGHT)
    finally:
        video.release()
    wrists, players, support, projections, motion = [], [], [], [], []
    scenes = SceneChanges()
    experimental = vision.experimental() and bool(config["players"])
    screen = None
    if experimental:
        from .screen_scores import ScreenScores

        screen = ScreenScores()
    services = ServiceObservations() if len(config["players"]) == 4 else None
    if config["players"]:
        progress(0.01, "Ищем игроков")
        players = track_people(
            path,
            config["at"],
            config["corners"],
            config["players"],
            lambda p: progress(0.01 + p * 0.38, "Отслеживаем игроков"),
            wrists=wrists,
            support=support,
            projections=projections,
            motion=motion,
            service_observations=services,
            scenes=scenes,
            screen=screen,
        )
    wrists.sort(key=lambda p: p[0])
    players.sort(key=lambda p: p[0])
    # Brief anonymous observations can corroborate motion during a switch of
    # sides. These must never become personal heatmaps or attributed hitters.
    physical = sorted((motion or players) + support, key=lambda p: p[0])
    start = 0.4 if config["players"] else 0.01
    progress(start, "Ищем волан")
    viewports, fragments, evidence = [], [], []
    replay = Replay() if config["players"] and config["corners"] else None
    shuttle = track_shuttle(
        path,
        lambda p: progress(start + (0.94 - start) * p, "Отслеживаем волан"),
        court=config["corners"],
        players=physical,
        viewports=viewports,
        fragments=fragments if wrists else None,
        evidence=evidence,
        replay=replay,
    )
    shuttle.sort(key=lambda p: p[0])
    if projections and (viewports or shuttle):
        from .player_model.portrait import recover

        before = {p[0] for p in players}
        recover(
            path,
            viewports,
            players,
            projections,
            wrists,
            len(config["players"]),
            lambda t: progress(0.94 + t * 0.02, "Сверяем корт после поворота камеры"),
            shuttle,
            service_observations=services,
            scene_cuts=scenes.confirmed(projections) if experimental else (),
        )
        physical = sorted(physical + [p for p in players if p[0] not in before])
    progress(0.965, "Сверяем движения и звук")
    shuttle, contact_path, isolated = _recover_net_flights(shuttle, physical, wrists, fragments)
    audio_track = peaks(path)
    audio = audio_track or []
    events = impact_events(contact_path, players, audio, wrists, aspect)
    spans = split_play(shuttle, physical, duration, events, isolated)
    spans, starts = service_windows(spans, players, evidence, duration)
    spans, launches = refine_windows(spans, players, evidence, shuttle, duration)
    starts.extend(launches)
    if viewports:
        from .rotation import rotation_serves

        spans, turns = rotation_serves(path, spans, players, viewports)
        starts.extend(turns)
    events = refine_contacts(contact_path, players, wrists, events, spans, aspect)
    events = confirm_returns(contact_path, players, wrists, audio, events, spans, aspect)
    progress(0.975, "Сверяем траектории")
    report = {
        "players": players,
        "shuttle": _display_shuttle(shuttle, aspect, config["corners"], spans, events, viewports),
        "viewports": viewports,
        **({"silent": True} if audio_track is None else {}),
        "projections": projections,
        "events": events,
        "me": config["me"],
        "mate": config.get("mate"),
    }
    if experimental:
        report["visionProfile"] = vision.PROFILE
    if projections:
        report["imageAspect"] = aspect
    if cuts := scenes.confirmed(projections):
        report["sceneCuts"] = cuts
    # Secondary observations improve the replay, without changing the original
    # hit counter or treating interpolated positions as evidence.
    visible = report["shuttle"]
    hidden = {p[0] for p in shuttle}.difference(p[0] for p in visible)
    extra = restore(evidence, visible, players, spans, config["corners"], hidden, viewports, aspect)
    if starts:
        covered = {p[0] for p in visible + extra}
        for p in starts:
            if p[0] not in covered and p[0] not in hidden:
                covered.add(p[0])
                extra.append(p)
        extra.sort(key=lambda p: p[0])
    if evidence and visible:
        spans, tails = complete_flights(
            spans,
            sorted(visible + extra),
            evidence,
            players,
            duration,
            config["corners"],
            hidden,
            viewports,
            aspect,
        )
        extra.extend(tails)
        corners = config["corners"]
        side_view = (
            len(corners) == 4 and abs(corners[2][0] + corners[3][0] - corners[0][0] - corners[1][0]) > 0.55
        )
        added = recover_contrast(
            path,
            sorted(visible + extra),
            spans,
            viewports,
            lambda t: progress(0.975 + 0.02 * t, "Уточняем полет волана"),
            side_view=side_view,
        )
        extra = sorted(extra + [p for p in added if p[0] not in hidden])
    if extra:
        report["flight"] = extra
    rows = []
    times = [e[0] for e in events]
    if cuts:
        spans = registered_spans(spans, cuts, projections, players, scenes.candidates)
    for start, end in spans:
        count = bisect_left(times, end) - bisect_left(times, start)
        rows.append(
            {
                "start": start,
                "end": end,
                "game": 1,
                "win": None,
                "serve": None,
                "mine": None,
                "autoHits": True,
                "hits": count or None,
            }
        )
    report["rallies"] = rows
    if not rows and not config["players"] and not visible and aspect < 0.95 and 2 <= duration <= 120:
        from .player_model.practice import measure, segment

        def update(t):
            progress(0.975 + 0.02 * t, "Разбираем технику замаха")

        practice = segment(measure(path, update), duration)
        if practice:
            report["practice"] = practice
    progress(0.996, "Проверяем подачи")
    apply_estimates(report)
    match_opening(report)
    refine_score(report, physical, path, lambda p: progress(0.996 + 0.001 * p, "Проверяем подачи"))
    measured = recover_video(
        report, physical, path, duration, lambda p: notify(scale + (0.93 - scale) * p, "Проверяем пропуски")
    )
    segmented = refine_sequence(
        report,
        services,
        duration,
        path=path,
        measured=measured,
        wrists=wrists,
        aspect=aspect,
        progress=lambda p: notify(0.93 + 0.01 * p, "Сверяем последнее очко"),
    )
    if segmented:
        replay_flights(
            report,
            path,
            duration,
            aspect,
            lambda p: notify(0.94 + 0.057 * p, "Уточняем полет волана"),
            wrists=wrists,
        )
        frame_replays(report, duration)
    if screen is not None:
        from .broadcast import attach

        if attach(report, screen.games()):
            apply_estimates(report)
    if replay is not None:
        supplement(
            report, replay.arcs, config["corners"], hidden, aspect, wrists, replay.centers, replay.legs
        )
    notify(0.997, "Собираем отчет")
    report["summary"] = summarize(report)
    return report
