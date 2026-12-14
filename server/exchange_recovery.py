"""Find exchanges omitted or split by the motion detector, without score labels."""

from bisect import bisect_left
from itertools import groupby, pairwise
from math import hypot
from statistics import median

from .scoring import (
    MIN_SERVICE_BREAK,
    _depth,
    _part,
    _position,
    apply_estimates,
    stances,
    valid,
)


def _scene(report):
    """Provide anonymous feet to the stance detector only on unseen ends."""
    named = [p for p in report["players"] if valid(p)]
    ends = {(p[0], p[5] > 0.5) for p in named}
    for t, u, v, q in report.get("serviceFeet", []):
        near = v > 0.5
        if q >= 0.40 and (t, near) not in ends and (t, not near) in ends:
            named.append([t, -1 if near else -2, None, None, u, v, q])
    return sorted(named, key=lambda p: p[0])


def _ready(people, pose, t):
    """A stable box just before contact and an opponent waiting across the net."""
    positions, other = [], []
    for tick, group in groupby(_part(people, t - 1.6, t + 0.12), key=lambda p: p[0]):
        frame = list(group)
        server = [p for p in frame if p[1] == pose.player and _position(p) < 0.88]
        away = [p for p in frame if (p[5] > 0.5) != pose.near and _depth(p) > 1.65]
        if len(server) == 1 and away and min(map(_position, away)) > _position(server[0]) + 0.25:
            positions.append(server[0])
            other.append(away)
    if len(positions) < 4 or positions[-1][0] - positions[0][0] < 0.5:
        return
    x = median(p[4] for p in positions)
    y = median(_depth(p) for p in positions)
    if not 1.97 < y < 3.25 or abs(x - 0.5) < 0.013 or abs(x - 0.5) > 0.16:
        return
    if sum(any((p[4] - 0.5) * (x - 0.5) < 0 for p in frame) for frame in other) < len(positions) * 0.6:
        return
    stable = [p for p in positions if abs(p[4] - x) * 6.1 < 0.32 and abs(_depth(p) - y) < 0.42]
    if len(stable) < max(4, 0.65 * len(positions)):
        return
    return (x > 0.5) == pose.near


def _supported(people, poses, shot, a, b):
    """Keep rediscovered play separate from a shuttle being handed back."""
    for pose in poses:
        if pose.start > a + 0.5 or pose.end < a - 1 or pose.quality < 0.53 or pose.end - pose.start < 1.1:
            continue
        if not any((p[5] > 0.5) != pose.near for p in _part(people, a - 0.7, a + 0.4)):
            continue
        for p in shot:
            t = p[0]
            if t > min(a + 2.25, b) or t > pose.end + 0.85:
                break
            if t < pose.start + 1 or p[3] < 0.45:
                continue
            leg = _part(shot, t, t + 0.55)
            if len(leg) < 6 or leg[-1][0] - t < 0.16:
                continue
            if max(hypot(q[1] - p[1], (q[2] - p[2]) * 9 / 16) for q in leg) < 0.035:
                continue
            if _ready(people, pose, t) is not None:
                return pose
    return None


def _inside(shot, players):
    # Reject an entire leg passing outside the tracked pair in a multi-court hall.
    xs = [p[2] for p in players if valid(p)]
    if not xs:
        return False
    lo, hi = min(xs) - 0.07, max(xs) + 0.07
    return sum(lo < p[1] < hi for p in shot) >= max(5, 0.5 * len(shot))


def _additions(report, people, track, duration, poses):
    from .analysis import split_play

    events = report.get("events", [])
    times = [t for t, _ in events]
    windows = split_play(track, report["players"], duration, events)
    existing = report["rallies"]
    result = []
    for a, b in windows:
        if b - a < 0.9 or any(
            r["start"] < b + MIN_SERVICE_BREAK and r["end"] > a - MIN_SERVICE_BREAK for r in existing
        ):
            continue
        shot = _part(track, a, b)
        if not _inside(shot, _part(report["players"], a, b)):
            continue
        pose = _supported(people, poses, shot, a, b)
        if pose is None:
            continue
        hits = bisect_left(times, b) - bisect_left(times, a)
        result.append({"start": a, "end": b, "hits": hits or None, "autoHits": True})
    return result


def _tail(report, people):
    """Stop at a sustained meeting at the net followed by an empty end."""
    rows = report["rallies"]
    if len(rows) < 2:
        return
    meeting = []
    playing_since = None
    for t, group in groupby(people, key=lambda p: p[0]):
        frame = [p for p in group if 0.06 < p[4] < 0.94]
        playing = {p[5] > 0.5 for p in frame if _depth(p) > 1.85}
        if len(playing) == 2:
            if playing_since is None:
                playing_since = t
            if t - playing_since >= 0.5:
                meeting.clear()
        else:
            playing_since = None
        if sum(_depth(p) < 1.55 for p in frame) >= 2 and any(_depth(p) < 0.72 for p in frame):
            meeting.append(t)
    stop = next((x for x, y, z in zip(meeting, meeting[1:], meeting[2:]) if z - x < 0.55), None)
    if stop is not None and stop > rows[0]["start"]:
        rows[:] = [r for r in rows if r["start"] <= stop or r.get("serve") is not None]


def _brief_points(report, people, poses, track, existing):
    from .analysis import _flight_windows

    extras = []
    for a, b in _flight_windows(track):
        if b - a < 0.21 or any(r["start"] < b + 2.5 and r["end"] > a - 2.5 for r in existing + extras):
            continue
        shot = _part(track, a, b)
        if len(shot) < 8 or median(p[3] for p in shot) < 0.5:
            continue
        pose = _supported(people, poses, shot, a, b)
        if not pose or pose.quality < 0.65 or a - pose.start < 1.6:
            continue
        start = max(pose.start, a - 0.55)
        # A compact serve or the first return: require a receiver's
        # advance or a registered opposing contact. A stationary pair
        # with another court's shuttle overhead is not playing.
        earlier = _part(people, a - 1.6, a - 0.45)
        later = _part(people, a - 0.2, b + 0.55)
        reactions = []
        for j in {p[1] for p in earlier if p[1] >= 0 and (p[5] > 0.5) != pose.near}:
            prev = [p for p in earlier if p[1] == j]
            following = [p for p in later if p[1] == j]
            if len(prev) < 4 or len(following) < 3:
                continue
            x = median(p[2] for p in following)
            if min(abs(s[1] - x) for s in shot) > 0.14:
                continue
            if median(map(_depth, prev)) - min(map(_depth, following)) > 0.55 or any(
                hit == j for t, hit in _part(report.get("events", []), a, b + 0.15)
            ):
                reactions.append(j)
        if not reactions:
            continue
        end = min(b + 1.0, existing[-1]["end"]) if existing and b < existing[-1]["end"] else b + 0.1
        tail = _part(track, b + 0.2, b + 4.0)
        if tail and len(tail) >= 8 and not any(b < r["start"] < tail[-1][0] + 2 for r in existing):
            end = tail[-1][0] + 0.25
        if any(
            start < r["end"] + MIN_SERVICE_BREAK and end > r["start"] - MIN_SERVICE_BREAK
            for r in existing + extras
        ):
            continue
        hits = len(_part(report.get("events", []), start, end))
        extras.append(
            {"start": round(start, 3), "end": round(end, 3), "hits": hits or None, "autoHits": True}
        )
    return extras


def _handoffs(report, track, added, existing):
    """Distinguish a vertical hand-back from a screened high serve that
    follows it. Never re-time a rally containing a real return.
    """
    from .analysis import _flight_windows
    from .scoring import _hidden_launch

    if len(report.get("scoreTeam", [])) != 2:
        return
    for i, row in enumerate(existing[1:-1], 1):
        a, b = row["start"], row["end"]
        if b - a > 2.5 or existing[i - 1].get("win") is not None:
            continue
        drop = _part(track, a, b)
        if (
            len(drop) < 8
            or drop[-1][2] - drop[0][2] < 0.15
            or max(p[1] for p in drop) - min(p[1] for p in drop) > 0.035
            or any(q[2] < p[2] - 0.01 for p, q in pairwise(drop))
            or _part(report.get("events", []), a, drop[-1][0] - 0.12)
        ):
            continue
        right = min(existing[i + 1]["start"] - MIN_SERVICE_BREAK, b + 10)
        bursts = _flight_windows(_part(track, b, right))
        if not bursts:
            continue
        start, end = bursts[0]
        if start - b < 2.5 or end - start < 0.3 or end + 1 > right or not _part(added, start, end):
            continue
        shot = _part(track, start, end)
        screen = _hidden_launch(shot, report["players"])
        if screen is None:
            continue
        # The player who collected the falling shuttle must be the one
        # who then disappeared behind the stationary partner.
        waiting = _part(report["players"], drop[-1][0] - 0.25, drop[-1][0] + 0.25)
        if not any(
            valid(p)
            and p[1] == screen[1]
            and abs(p[2] - drop[-1][1]) < 0.055
            and 0.01 < p[3] - drop[-1][2] < 0.25
            for p in waiting
        ):
            continue
        a, b = round(start - 0.2, 3), round(end + 1, 3)
        row.update(start=a, end=b, hits=len(_part(report.get("events", []), a, b)) or None, serve=None)


def _restart(report, people, poses, track, existing):
    """A serve can fall untouched after an interval. Check the actual
    service court, a visible descent, and the next setup across the T.
    """
    from .analysis import _flight_windows
    from .scoring import _floor, _side

    own = report.get("scoreTeam")
    if not own:
        return []
    found = []
    for prev, nxt in pairwise(existing):
        if not 30 < nxt["start"] - prev["end"] < 120 or nxt.get("serve") is None:
            continue
        a = nxt["start"]
        side = _side(_part(report["players"], a - 1.6, a + 0.6), own)
        if side is None:
            continue
        near = side == nxt["serve"]
        setup = [
            p for p in poses if p.near == near and p.quality > 0.65 and p.start < a - 0.8 and p.end > a - 0.35
        ]
        if len(setup) != 1:
            continue
        for start, end in _flight_windows(_part(track, a - 18, a - 3)):
            leg = _part(track, start, end)
            if (
                len(leg) < 12
                or not 0.42 < end - start < 1.6
                or median(p[3] for p in leg) < 0.65
                or leg[-1][2] - leg[-7][2] < 0.05
                or any(q[0] - p[0] > 0.08 for p, q in pairwise(leg))
            ):
                continue
            frames = _part(report["projections"], end - 0.09, end + 0.09)
            if not frames:
                continue
            pos = _floor(min(frames, key=lambda p: abs(p[0] - end)), *leg[-1][1:3])
            if not pos or not (
                0.06 < pos[0] < 0.94 and 0.155 < abs(pos[1] - 0.5) < 0.435 and (pos[1] > 0.5) != near
            ):
                continue
            if _side(_part(report["players"], start - 1, end), own) != side:
                continue
            servers = [
                p
                for p in poses
                if p.near == near
                and p.start < start - 1.5
                and p.end > start - 0.1
                and p.right != setup[0].right
                and _ready(people, p, start) == p.right
                and (pos[0] > 0.5) != (p.right == p.near)
            ]
            if len(servers) != 1:
                continue
            found.append(
                {"start": round(start - 0.3, 3), "end": round(end + 0.4, 3), "hits": None, "autoHits": True}
            )
            break
    return found


def _between_serves(rows, people, poses):
    """Exclude an unplayed hand-back between two consecutive boxes of
    the same server. Require the opponents walking in from a baseline.
    """
    from .scoring import _court_at_start

    skip = set()
    for i, mid in enumerate(rows[1:-1], 1):
        a, b = mid["start"], mid["end"]
        first, last = rows[i - 1], rows[i + 1]
        if (
            mid.get("serve") is not None
            or mid.get("hits")
            or b - a > 3
            or last["start"] - first["end"] > 16
            or first.get("game") != last.get("game")
        ):
            continue
        server = first.get("estimate", {}).get("server")
        if server is None or server != last.get("estimate", {}).get("server"):
            continue
        boxes = {_court_at_start(people, r["start"], server) for r in (first, last)}
        if boxes != {True, False}:
            continue
        if any(p.start < a + 0.4 and p.end > a - 0.35 and p.end - p.start >= 0.7 for p in poses):
            continue
        end = [p for p in _part(people, last["start"] - 0.4, last["start"]) if p[1] == server]
        if not end:
            continue
        near = end[-1][5] > 0.5

        def depth_window(t, near=near):
            return [_depth(p) for p in _part(people, t - 0.45, t + 0.1) if (p[5] > 0.5) != near]

        before, after = depth_window(a), depth_window(b)
        if (
            len(before) >= 5
            and len(after) >= 5
            and min(before) > 3.6
            and max(before) > 5.9
            and max(after) < 4.4
        ):
            skip.add(i)
    return [r for i, r in enumerate(rows) if i not in skip]


def _local_flights(report, measured):
    """Check individual continuous flights before combining views. One
    good serve must not legitimize an unrelated neighbouring exchange."""
    from .score_review import _other_court

    start = 0
    for i, point in enumerate(measured):
        if i + 1 < len(measured) and measured[i + 1][0] - point[0] <= 0.1:
            continue
        row = {"start": measured[start][0], "end": point[0]}
        if not _other_court(report, measured, row):
            yield from measured[start : i + 1]
        start = i + 1


def refine(report, measured, feet, duration):
    from .rescan import compatible
    from .storage import has_edits

    if has_edits(report) or not report.get("players") or not report.get("projections"):
        return
    if feet:
        report["serviceFeet"] = sorted([*report.get("serviceFeet", []), *feet])
    original = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    added = compatible(_local_flights(report, measured), original)
    combined = sorted(original + added)
    people = _scene(report)
    poses = stances(people, anonymous=True)
    _handoffs(report, combined, added, report["rallies"])
    restarts = _restart(report, people, poses, combined, report["rallies"])
    report["rallies"].extend(restarts)
    report["rallies"].sort(key=lambda row: row["start"])
    extra = _additions(report, people, combined, duration, poses)
    extra += _brief_points(
        report, people, poses, combined, sorted(report["rallies"] + extra, key=lambda r: r["start"])
    )
    extra = [r for r in extra if r["end"] <= duration and _part(added, r["start"], r["end"])]
    rows = report["rallies"]
    rows.extend(extra)
    rows.sort(key=lambda r: r["start"])
    _tail(report, people)
    recovered = [
        p
        for row in rows
        for p in _part(added, row["start"] + (0.45 if row.get("serve") is not None else 0), row["end"])
    ]
    if recovered:
        report["flight"] = sorted([*report.get("flight", []), *recovered])
    apply_estimates(report)
    kept = _between_serves(rows, people, poses)
    if len(kept) < len(rows):
        rows[:] = kept
        apply_estimates(report)


def recover_video(report, physical, path, duration, progress):
    from .player_model.service import missing_feet
    from .rescan import observe, scan_windows

    if not report.get("players") or report.get("edited") or not report.get("projections"):
        return
    if report["rallies"] and not report.get("scoreTeam"):
        return
    if any(r.get("review") or not r.get("estimate") or r.get("autoHits") is False for r in report["rallies"]):
        return
    windows, detail = scan_windows(report, duration)
    if not windows:
        return
    measured = observe(path, windows, report["projections"], detail, lambda p: progress(p * 0.8))
    # Do not rescan all feet on a sparse video. Only revisit unoccupied
    # service courts around measured flights and missed service windows.
    feet = missing_feet(
        report, physical, path, foot_windows(report, windows, measured), lambda p: progress(0.8 + 0.2 * p)
    )
    refine(report, measured, feet, duration)
    return measured


def foot_windows(report, windows, measured):
    from .analysis import _flight_windows

    if not windows:
        return []
    track = sorted([*report.get("shuttle", []), *report.get("flight", []), *measured])
    result = []
    for lo, hi in windows:
        for a, b in _flight_windows(_part(track, lo, hi)):
            if b - a < 0.16:
                continue
            start, end = max(0.0, a - 3.8), min(hi, b + 0.65)
            if result and result[-1][1] >= start:
                result[-1] = (result[-1][0], max(result[-1][1], end))
            else:
                result.append((start, end))
    return result
