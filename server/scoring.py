"""Court-relative rally scoring. Uncertain plays remain unassigned.

A service is identified independently from the player's sustained position
near the short service line and the first visible trajectory. In rally-point
badminton the next service gives evidence about the previous point.
"""

from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from itertools import groupby, pairwise
from math import hypot
from statistics import median

# Shorter interruptions cannot support inference from the next service.
MIN_SERVICE_BREAK = 1.2


def valid(p):
    return p[1] >= 0 and p[4] is not None and p[5] is not None and p[6] >= 0.32


def roster(players, me):
    # A roster follows players at a change of ends. Never assign teammates
    # from a single frame, a missing opponent or an unregistered position.
    votes = Counter()
    seen = {p[1] for p in players if valid(p)}
    if me not in seen or len(seen) not in (2, 4):
        return ()
    if len(seen) == 2:
        return (me,)
    for _, group in groupby(players, key=lambda p: p[0]):
        frame = {p[1]: p[5] for p in group if valid(p)}
        if len(frame) == 4:
            team = [i for i in frame if (frame[i] - 0.5) * (frame[me] - 0.5) > 0]
            if len(team) == 2:
                votes[next(i for i in team if i != me)] += 1
    if not votes:
        return ()
    mate, count = votes.most_common(1)[0]
    return (me, mate) if count >= max(4, sum(votes.values()) * 0.82) else ()


@dataclass
class Stance:
    start: float
    end: float
    player: int
    quality: float
    near: bool
    right: bool


def _depth(p):
    return abs(p[5] - 0.5) * 13.4


def _position(p):
    return hypot(abs(p[4] - 0.5) * 6.1 - 0.32, _depth(p) - 2.55)


def _distance(p, q):
    return hypot((p[4] - q[4]) * 6.1, (p[5] - q[5]) * 13.4)


def stances(players):
    """Sustained service positions; a player running through the T is not a serve."""
    result = []
    group = []

    def finish():
        if len(group) < 4:
            return
        a, b = group[0][0], group[-1][0]
        if b[0] - a[0] < 0.38:
            return
        y = median(p[5] for p, _ in group)
        x = median(p[4] for p, _ in group)
        score = median(q for _, q in group)
        result.append(Stance(a[0], b[0], a[1], score, y > 0.5, (x - 0.5) * (y - 0.5) > 0))

    for t, frame in groupby(players, key=lambda p: p[0]):
        people = [p for p in frame if valid(p)]
        if len(people) < 2:
            continue
        server = min(people, key=_position)
        others = [p for p in people if (p[5] - 0.5) * (server[5] - 0.5) < 0]
        if not others:
            continue
        opponent = min(others, key=_position)
        error, second = _position(server), _position(opponent)
        if error > 1.08 or second < error + 0.31 or not 1.90 <= _depth(server) <= 3.48:
            continue
        # The receiver waits diagonally opposite, often farther from the net.
        diagonal = (server[4] - 0.5) * (opponent[4] - 0.5) < 0
        q = min(1.0, second - error) + (0.25 if diagonal else 0) - 0.65 * error
        if group and (
            group[-1][0][1] != server[1]
            or t - group[-1][0][0] > 0.43
            or _distance(group[0][0], server) > 0.52
        ):
            finish()
            group = []
        group.append((server, q))
    finish()
    merged = []
    for stance in result:
        if merged and merged[-1].player == stance.player and stance.start - merged[-1].end < 0.9:
            merged[-1].end = stance.end
            merged[-1].quality = max(merged[-1].quality, stance.quality)
        else:
            merged.append(stance)
    return merged


def _part(data, start, end):
    return data[bisect_left(data, start, key=lambda p: p[0]) : bisect_right(data, end, key=lambda p: p[0])]


def service_windows(spans, players, arcs, duration):
    """Recover a brief point overlooked by motion-based segmentation.

    A single low serve into the tape can end without anyone running. Require a
    stationary service position, an opponent across the net, an observed
    launch toward the receiver and a subsequent descent. Keep these observed
    legs separate from the detector's contact evidence.
    """
    if not arcs or not players or not spans:
        return spans, []
    poses = stances(players)
    if not poses:
        return spans, []
    starts = [s.start for s in poses]
    windows = []
    for a, b in spans:
        # Keep both halves of a long exchange if the shuttle briefly leaves
        # the picture. A service stance or a short point still splits play.
        if (
            windows
            and 0 <= round(a - windows[-1][1], 6) < MIN_SERVICE_BREAK
            and b - a >= 3.0
            and windows[-1][1] - windows[-1][0] >= 3.0
            and not any(a - 2 < s.start < a and s.end >= a - 0.2 for s in poses)
        ):
            windows[-1] = (windows[-1][0], b)
        else:
            windows.append((a, b))
    extra = []
    marks = []
    times = [a for a, b in windows]
    for arc in sorted(arcs, key=lambda a: a.points[0][0]):
        path = arc.points
        first, last = path[0], path[-1]
        a, b = first[0], last[0]
        if (
            b - a < 0.45
            or b - a > 1.3
            or len(path) < 13
            or arc.moving < 0.28 * len(path)
            or arc.support < 10
            or not 0.26 < first[2] < 0.76
        ):
            continue
        i = bisect_left(times, a)
        if (
            (i and a - windows[i - 1][1] < 2.5)
            or (i < len(windows) and windows[i][0] - b < 2.5)
            or (extra and a - extra[-1][1] < 3.0)
        ):
            continue
        j = bisect_left(starts, a - 0.9)
        if not j:
            continue
        pose = poses[j - 1]
        if pose.end < a - 0.14 or pose.quality < 0.67 or a - pose.start < 1.6:
            continue
        people = [p for p in _part(players, a - 0.22, a + 0.13) if valid(p)]
        server = [p for p in people if p[1] == pose.player]
        far = [p for p in people if (p[5] > 0.5) != pose.near]
        if len(server) < 2 or len(far) < 2:
            continue
        x, y = median(p[2] for p in server), median(p[3] for p in server)
        direction = median(p[2] for p in far) - x
        if abs(direction) < 0.12 or not 0.065 < y - first[2] < 0.265:
            continue
        start = (first[1] - x) * (1 if direction > 0 else -1)
        advance = (last[1] - first[1]) * (1 if direction > 0 else -1)
        apex = min(p[2] for p in path)
        launch = (
            0.003 < start < 0.10
            and 0.06 < advance < 0.30
            and first[2] - apex > 0.026
            and last[2] - apex > 0.062
        )
        # A vertical fall by the net may be all that remains of a serve.
        # Only count one directly between a stationary server and receiver.
        tape = (
            0.10 < start < 0.17
            and -0.04 < advance < 0.015
            and min(last[1], first[1]) > 0.35
            and max(last[1], first[1]) < 0.65
            and 0.25 < start / abs(direction) < 0.87
            and last[2] - first[2] > 0.14
            and 0.08 < y - first[2] < 0.17
            and all(q[2] >= p[2] - 0.01 for p, q in pairwise(path))
        )
        if not launch and not tape:
            continue
        end = b + 0.32
        if launch and b < pose.end - 1:
            # Keep a return when the receiver steps in immediately after this
            # flight. Do not absorb a subsequent serve or another window.
            end = min(b + 2.35, pose.end + 0.35)
        end = min(end, (times[i] - 0.05 if i < len(times) else duration), duration)
        extra.append((round(max(0, a - (0.53 if tape else 0.18)), 3), round(end, 3)))
        marks.extend(path)
    return sorted(windows + extra), marks


def _side(positions, own):
    ballots = Counter((p[5] > 0.5) == (p[1] in own) for p in positions if valid(p) and _depth(p) > 0.5)
    if not ballots:
        return None
    side, count = ballots.most_common(1)[0]
    return side if count >= max(4, sum(ballots.values()) * 0.85) else None


def _launch(shot, people, hits, own):
    """Use a visible launch and contact, never a service inferred from a loss."""
    if len(shot) < 4:
        return None, None
    a, b = shot[0], shot[3]
    if b[0] - a[0] > 0.19 or b[2] > a[2] + 0.015 or a[2] < 0.23:
        return None, None
    at = _part(people, a[0] - 0.33, a[0] + 0.18)
    group = defaultdict(list)
    for p in at:
        if valid(p):
            group[p[1]].append(p)
    dx = b[1] - a[1]
    if hits and abs(hits[0][0] - a[0]) < 0.17 and hits[0][1] in group:
        hitter = hits[0][1]
        if _depth(group[hitter][0]) >= 1.85:
            return hitter in own, hitter
    # In a side view, lateral flight direction distinguishes the serving pair.
    xs = [[p[2] for p in at if valid(p) and (p[1] in own) == team] for team in (True, False)]
    if not all(xs) or abs(dx) < 0.024:
        return None, None
    separation = median(xs[1]) - median(xs[0])
    if abs(separation) < 0.15:
        return None, None
    serving = separation * dx > 0
    candidates = []
    for i, samples in group.items():
        p = samples[0]
        if (i in own) != serving or not 1.7 < _depth(p) < 5.2:
            continue
        if not 0.035 < p[3] - a[2] < 0.42 or abs(a[1] - p[2]) > 0.23:
            continue
        candidates.append((_position(p), i))
    if not candidates:
        return None, None
    return serving, min(candidates)[1] if len(candidates) == 1 or min(candidates)[0] < 0.95 else None


def _serve(poses, row, shot, people, hits, own):
    start, end = row["start"], row["end"]
    # A short serve can disappear behind the tape. A long, unique
    # service stance may still identify the server at the known start.
    if not shot:
        candidates = [
            p
            for p in poses
            if p.start < start - 0.45
            and start - 0.25 <= p.end <= end + 0.75
            and p.end - p.start >= 0.95
            and p.quality >= 0.65
        ]
        if len(candidates) == 1:
            pose = candidates[0]
            return pose.player in own, pose.player, True
        return None, None, False
    first = shot[0][0]
    rank = []
    for pose in poses:
        if pose.end < start - 4.5 or pose.start >= min(end, first + 0.18, start + 1.5):
            continue
        if pose.quality < 0.15 or pose.end - pose.start < 0.5:
            continue
        # The server may stand still for several strokes. Prefer stances
        # established before the first flight and near the start of the clip.
        dt = max(0, first - pose.end)
        lead = min(1.0, first - pose.start)
        rank.append((pose.quality + lead * 0.52 - dt * 0.24, pose))
    best, pose = max(rank, default=(0, None), key=lambda s: s[0])
    direct, person = _launch(shot, people, hits, own)
    if pose is not None and best > 0.51:
        team = pose.player in own
        if direct is not None and direct != team and best < 1 and first - start < 0.75:
            return None, None, False
        return team, pose.player, best >= 1 and pose.end - pose.start > 0.8
    if first - start <= 1.3 and direct is not None:
        return direct, person, False
    return None, None, False


def _court_at_start(people, start, player):
    """Stable service box of a known server, only when clear of the centre line."""
    if player is None:
        return None
    marks = [
        p
        for p in _part(people, start - 0.8, start + 0.33)
        if valid(p) and p[1] == player and _position(p) < 0.88
    ]
    if len(marks) < 4:
        return None
    right = [(p[4] - 0.5) * (1 if p[5] > 0.5 else -1) for p in marks]
    if abs(median(right)) < 0.018 or max(right) - min(right) > 0.10:
        return None
    return median(right) > 0


def _partial_launch(shot, people, own):
    """A stable server and an outgoing serve while opponents are occluded."""
    if len(shot) < 8:
        return None, None
    first = shot[0]
    group = _part(people, first[0] - 0.86, first[0] + 0.37)
    near = [p for p in group if valid(p)]
    ends = {p[5] > 0.5 for p in near}
    if len(ends) != 1 or len({p[1] for p in near}) < 2:
        return None, None
    leg = _part(shot, first[0], first[0] + 0.36)
    if (
        len(leg) < 7
        or leg[0][2] - min(p[2] for p in leg) < 0.026
        or abs(leg[-1][1] - leg[0][1]) < 0.038
        or any(b[0] - a[0] > 0.087 for a, b in pairwise(leg))
    ):
        return None, None
    candidates = []
    for i in {p[1] for p in near}:
        marks = [p for p in near if p[1] == i and _position(p) < 0.74]
        if len(marks) < 3 or not any(p[0] <= first[0] + 0.035 for p in marks):
            continue
        x = median(p[2] for p in marks)
        height = median(p[3] for p in marks) - first[2]
        forward = (first[1] - x) * (1 if leg[-1][1] > first[1] else -1)
        if (
            0.01 < forward < 0.125
            and 0.075 < height < 0.29
            and max(_distance(marks[0], p) for p in marks) < 0.53
        ):
            candidates.append(i)
    if len(candidates) == 1:
        return candidates[0] in own, candidates[0]
    return None, None


def _floor(frame, x, y):
    _, a, b, c, d, e, f, g, h = frame
    a, b, d, e = a - x * g, b - x * h, d - y * g, e - y * h
    det = a * e - b * d
    if abs(det) < 1e-6:
        return None
    return ((x - c) * e - (y - f) * b) / det, ((y - f) * a - (x - c) * d) / det


def _net_drop(shot, timestamps, people, u, v):
    """A steep shot into the bottom of the net from the hitter's side.

    Only use a side view, a continuous descent and a stable court. An
    ambiguous drop on the far side might still be a successful net shot.
    Back-project the terminal point only, never the airborne leg.
    """
    t, x, y = shot[-1][:3]
    if len(shot) < 7 or not 0.06 < u < 0.94 or abs(v - 0.5) < 0.003:
        return False
    leg = shot[-7:]
    a, b, c = leg[0][:3]
    dx = x - b
    if not (0.09 <= t - a < 0.32 and abs(dx) > 0.075 and y - c > 0.175):
        return False
    if any(not 0 < q[0] - p[0] < 0.0668 or q[2] <= p[2] or (q[1] - p[1]) * dx <= 0 for p, q in pairwise(leg)):
        return False
    frames = _part(timestamps, t - 0.23, t + 0.23)
    if len(frames) < 3 or not frames[0][0] < t < frames[-1][0]:
        return False
    for frame in frames:
        xy = _floor(frame, x, y)
        if not xy or abs(xy[1] - v) > 0.012 or (xy[1] - 0.5) * (v - 0.5) <= 0:
            return False
    nearby = [p for p in _part(people, a - 0.27, a + 0.06) if valid(p)]
    side = [p for p in nearby if (p[5] > 0.5) == (v > 0.5)]
    other = [p[2] for p in nearby if (p[5] > 0.5) != (v > 0.5)]
    if not other or not side:
        return False
    separation = median(other) - median(p[2] for p in side)
    return (
        abs(separation) > 0.19
        and separation * dx > 0
        and any(
            0.02 < (b - p[2]) * (1 if dx > 0 else -1) < 0.23
            and 0.18 < p[3] - c < 0.48
            and abs(p[3] - y) < 0.14
            for p in side
        )
    )


def _landing(shot, timestamps, people, side, hits):
    """Only back-project a terminal descent at floor level in a registered frame."""
    if len(shot) < 5 or not timestamps or side is None:
        return None
    end = shot[-1]
    t, x, y = end[:3]
    if not (0.03 < x < 0.97 and 0.32 < y < 0.97):
        return None
    if hits and hits[-1][0] >= t - 0.16:
        return None
    leg = shot[-5:]
    if any(b[0] - a[0] > 0.083 or b[2] < a[2] - 0.008 for a, b in pairwise(leg)):
        return None
    if y - leg[0][2] < 0.043:
        return None
    near = _part(timestamps, t - 0.09, t + 0.09)
    if not near:
        return None
    frame = min(near, key=lambda p: abs(p[0] - t))
    xy = _floor(frame, x, y)
    if xy is None:
        return None
    u, v = xy
    if not (0.035 < u < 0.965 and 0.035 < v < 0.965):
        return None
    if abs(v - 0.5) <= 0.045:
        return (v > 0.5) != side if _net_drop(shot, timestamps, people, u, v) else None
    # A missing peak at waist height is not a landing. Require nearby feet
    # at a comparable image height, away from court and net boundaries.
    close = [p for p in _part(people, t - 0.25, t + 0.25) if valid(p) and (p[5] > 0.5) == (v > 0.5)]
    if not close or y < min(p[3] for p in close) - 0.044:
        return None
    return (v > 0.5) != side


def infer(report):
    """Return one estimate per rally. Never use corrected outcomes as model features."""
    rows = report["rallies"]
    players = report.get("players", [])
    me = report.get("me")
    own = roster(players, 0 if me is None else me)
    if not own or (report.get("mate") is not None and report["mate"] not in own):
        return [], ()
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    poses = stances(players)
    estimates, sides, landings = [], [], []
    for row in rows:
        a, b = row["start"], row["end"]
        shot = _part(track, a, b)
        people = _part(players, a - 1.6, b + 0.25)
        hits = _part(report.get("events", []), a, b)
        side = _side(people, own)
        serve, server, strong = _serve(poses, row, shot, people, hits, own)
        if serve is None:
            serve, server = _partial_launch(shot, people, own)
        service_box = _court_at_start(people, a, server)
        sides.append(side)
        last = _landing(shot, report.get("projections", []), people, side, hits)
        landings.append(last if shot and b - shot[-1][0] < 0.95 else None)
        estimates.append(
            {
                "serve": serve,
                "server": server,
                "strong": strong,
                "win": None,
                "source": None,
                "box": service_box,
            }
        )
    game = 1
    old_side = None
    since = 0
    for i, state in enumerate(estimates):
        side = sides[i]
        if side is not None and side != old_side:
            confirmed = sides[i : i + 3].count(side) >= 2
            if old_side is None or confirmed:
                if old_side is not None and since >= 2 and game < 3:
                    game += 1
                    since = 0
                old_side = side
        since += 1
        state["game"] = game
        if i:
            prev = estimates[i - 1]
            dt = rows[i]["start"] - rows[i - 1]["end"]
            # BWF 7.6, 11.1 and 11.3. Identical serves by the same
            # player from the same box may be a let or a missing point.
            same = prev["server"] is not None and prev["server"] == state["server"]
            both = same and prev["box"] is not None and state["box"] is not None
            if both and prev["box"] == state["box"] and prev["game"] == game:
                landings[i - 1] = None
                continue
            if (
                prev["game"] == game
                and MIN_SERVICE_BREAK <= round(dt, 6) <= 30
                and state["serve"] is not None
                and (state["strong"] or dt <= 18 or both)
            ):
                prev.update(win=state["serve"], source="service")
            elif (
                prev["game"] != game
                and state["serve"] is not None
                and state["box"] is True
                and 8 <= dt <= 150
                and sides[i] is not None
                and sides[i - 1] is not None
                and sides[i] != sides[i - 1]
            ):
                # The winning pair opens the next game. Require a real end
                # change and a plausible complete game, never a short cut.
                previous = [v for v in estimates[:i] if v["game"] == prev["game"]]
                if (
                    len(previous) >= 21
                    and sum(v["win"] == state["serve"] for v in previous) >= 19
                    and sum(v["win"] is None for v in previous) <= 3
                ):
                    prev.update(win=state["serve"], source="service")
    for e, last in zip(estimates, landings):
        if e["win"] is None and last is not None:
            e.update(win=last, source="landing")
        e.pop("strong")
        e.pop("box")
    return estimates, own


def apply_estimates(report):
    """Populate unedited reports. Human corrections are authoritative."""
    if report.get("edited") or not report.get("rallies") or any(r.get("review") for r in report["rallies"]):
        return
    rows = report["rallies"]
    if any(
        "estimate" not in row
        and (
            row.get("win") is not None
            or row.get("serve") is not None
            or row.get("mine") is not None
            or row.get("game", 1) != 1
            or row.get("autoHits") is False
        )
        for row in rows
    ):
        return
    from .attribution import attribute

    estimates, own = infer(report)
    attribute(report, estimates, own)
    for row in rows:
        if row.pop("estimate", None) is not None:
            row.update(win=None, serve=None, mine=None, game=1)
    report.pop("scoreTeam", None)
    if estimates:
        report["scoreTeam"] = list(own)
    me = report.get("me")
    for row, e in zip(rows, estimates):
        mine = e["server"] == me if me is not None and e["server"] is not None else None
        row.update(estimate=e, serve=e["serve"], mine=mine, win=e["win"], game=e["game"])


def select_player(report, me, mate):
    """Keep edited results relative to the chosen team, including manual overrides.

    Reviewer notes and the actual server are player IDs that stay fixed across
    a change of perspective. Clear personal attribution on deselection while
    leaving the same team on the left of the scoreboard.
    """
    previous = report.get("me")
    previous_mate = report.get("mate")
    report.update(me=me, mate=mate)
    if not report.get("edited") and not any(r.get("review") for r in report["rallies"]):
        apply_estimates(report)
        return
    if (previous, previous_mate) == (me, mate):
        return
    old = report.get("scoreTeam") or [i for i in (previous, previous_mate) if i is not None]
    if not old:
        # Legacy reports have no reliable orientation.
        return
    new = [i for i in (me, mate) if i is not None] or old
    flip = set(new).isdisjoint(old)
    if not flip and set(old) != set(new):
        # A change in the actual pairing is not a switch to the opposite team.
        # Keep the original annotations rather than assigning ambiguous serves.
        return
    for r in report["rallies"]:
        e = r.get("estimate")
        server = r.get("servedBy")
        if server is None and e and e["serve"] == r.get("serve"):
            server = e["server"]
        if previous is not None and r.get("serve") is True and r.get("mine") is not None:
            server = previous if r["mine"] else previous_mate
            if server is not None and (not e or server != e["server"]):
                r["servedBy"] = server
        if flip:
            for record in (r, e):
                if record:
                    for key in ("serve", "win"):
                        if record.get(key) is not None:
                            record[key] = not record[key]
        r["mine"] = (
            server == me
            if server is not None and me is not None and (server in new) == r.get("serve")
            else None
        )
    report["scoreTeam"] = list(new)


def _personal_error(r, me):
    note = r.get("review") or (r.get("estimate") or {}).get("fault")
    if (
        r.get("win") is not False
        or not note
        or note.get("outcome") is not False
        or me not in note.get("side", [])
        or note.get("player") != me
        or note.get("reason") in (None, "winner", "reply", "unclear")
    ):
        return None
    if note.get("reason") == "serve" and not (r.get("mine") and r.get("serve")):
        return None
    if note.get("shot") == "return" and r.get("serve") is not False:
        return None
    return note["reason"]


def carry_annotations(before, after):
    """Do not accept machine provenance or private coaching notes from a PATCH."""
    previous = {(r["start"], r["end"]): r for r in before}
    for r in after:
        old = previous.get((r["start"], r["end"]))
        if old is None:
            continue
        if "servedBy" in old and all(r.get(k) == old.get(k) for k in ("serve", "mine")):
            r["servedBy"] = old["servedBy"]
        for key in ("estimate", "review"):
            if key in old:
                r[key] = old[key]


def _finished(points):
    high, low = max(points), min(points)
    return (high == 21 and low <= 19) or (21 < high <= 30 and high - low == 2) or (high == 30 and low == 29)


def overview(rows, scores, me=None):
    """Keep unknown points out of denominators, including service conversion."""
    result = {}
    if not rows:
        return result
    result["seconds"] = round(sum(r["end"] - r["start"] for r in rows), 2)
    result["estimated"] = sum(
        1 for r in rows if r.get("estimate") and r["win"] is not None and r["estimate"]["win"] == r["win"]
    )
    for name in ("serve", "return", "mine"):
        known = [
            r
            for r in rows
            if r["win"] is not None
            and (
                (r.get("mine") is True and r.get("serve") is True)
                if name == "mine"
                else r.get("serve") is (name == "serve")
            )
        ]
        if known:
            result[name] = [sum(r["win"] is True for r in known), len(known)]
    if me is not None:
        errors = Counter(reason for r in rows if (reason := _personal_error(r, me)))
        if errors:
            result["errors"] = dict(errors)
    sets = [0, 0]
    groups = {r["game"] for r in rows}
    complete = groups == set(range(1, len(groups) + 1)) and len(groups) <= 3
    for g in sorted(groups):
        if max(sets) == 2:
            complete = False
        points = scores.get(g, [0, 0])
        group = [r for r in rows if r["game"] == g]
        missing = len(group) - sum(points)
        # Edited points can create an impossible final score. Do not announce a
        # winner from a mere lead, or if unresolved points could reverse it.
        if (
            not _finished(points)
            or missing >= abs(points[0] - points[1])
            or missing > 0.1 * len(group)
            or (missing and not any(r.get("estimate") for r in group))
        ):
            complete = False
            continue
        sets[0 if points[0] > points[1] else 1] += 1
    if sum(sets) and max(sets) <= 2:
        result["games"] = sets
    if complete and (max(sets) == 2 or (len(groups) == 1 and sum(sets) == 1)):
        result["result"] = "won" if sets[0] > sets[1] else "lost"
    return result
