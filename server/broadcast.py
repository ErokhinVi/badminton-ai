"""Cross-check a displayed score against observed play on the selected court."""

from collections import Counter
from dataclasses import dataclass

from . import singles
from .scoring import _part, _side


@dataclass
class Play:
    index: int
    start: float
    end: float
    active: bool
    side: bool
    near_serve: bool | None


def _plays(report):
    people = report["players"]
    team = report["scoreTeam"]
    poses = singles.stances(people) if len(team) == 1 else None
    earlier = 0
    for i, r in enumerate(report["rallies"]):
        estimate = r.get("estimate", {})
        a, b = estimate.get("play") or (r["start"], r["end"])
        side = _side(_part(people, a - 0.15, b), team)
        near = None
        if poses is not None:
            pose = singles.setup(r, poses, earlier, report)
            if pose is not None:
                near = pose.near
        elif side is not None and estimate.get("server") is not None and estimate.get("serve") is not None:
            near = estimate["serve"] == side
        if side is not None:
            yield Play(i, a, b, (b - a > 2.5 or (r.get("hits") or 0) > 1), side, near)
        earlier = b


def _match(change, plays):
    old, new = change.before, change.after
    choices = []
    for play in plays:
        if play.start >= old.end - 0.15 or not new.start - 7 <= play.end <= new.start + 1.6:
            continue
        if old.start > play.start + 1.6 or min(play.end, old.end) < max(play.start, old.start) - 0.1:
            continue
        choices.append(play)
    if len(choices) > 1:
        choices = [p for p in choices if p.active]
    if len(choices) == 1:
        return choices[0]


def _orientation(votes, i):
    # The point being judged cannot validate its own row or the mapping.
    others = [(same, near) for j, same, near in votes if j != i]
    if len(others) < 4:
        return None
    n = sum(same for same, _ in others)
    upper_near = n > len(others) / 2
    if max(n, len(others) - n) < 0.80 * len(others):
        return None
    if len({near for same, near in others if same == upper_near}) < 2:
        return None
    return upper_near


def _results(game, plays):
    links = []
    for change in game:
        if (play := _match(change, plays)) is not None:
            links.append((change, play))
    uses = Counter(p.index for _, p in links)
    links = [(c, p) for c, p in links if uses[p.index] == 1]
    votes = [
        (p.index, (p.near_serve == p.side) == c.serving_upper, p.near_serve == p.side)
        for c, p in links
        if p.near_serve is not None and c.serving_upper is not None
    ]
    for c, p in links:
        upper_own = _orientation(votes, p.index)
        if upper_own is None:
            continue
        upper_near = upper_own == p.side
        wins = c.upper == upper_near
        serves = None if c.serving_upper is None else c.serving_upper == upper_near
        yield p.index, wins, serves


def _unchanged(game, plays):
    # A lingering score is not a new point. This catches hand-backs between
    # exchanges. Keep the footage; an overturned point can look just as brief.
    for p in plays:
        for c in game:
            if c.after.start <= p.start + 0.3 and c.after.end >= p.end + 7:
                yield p.index
                break


def _separate(report, games, plays):
    """Split a highlight edit only when both sides contain observed flights."""
    if len(report["scoreTeam"]) != 1 or report.get("serviceSequence"):
        return
    times = []
    for game in games:
        if sum(1 for _ in _results(game, plays)) >= 4:
            for c in game:
                a, b = c.before.end, c.after.start
                edits = [t for t in report.get("sceneCuts", ()) if a - 0.5 <= t <= b + 0.25]
                t = min(edits, key=lambda t: abs(t - b)) if edits else b
                times.append(round(t, 4))
    if not times:
        return
    flight = sorted([*report.get("shuttle", ()), *report.get("flight", ())])
    people = report["players"]

    def observed(start, end):
        points = _part(flight, start, end)
        if len(points) < 5 or points[-1][0] - points[0][0] < 0.16:
            return False
        return _side(_part(people, start, end), report["scoreTeam"]) is not None

    updated = []
    for row in report["rallies"]:
        a, b = row["start"], row["end"]
        starts = [a]
        for t in sorted(times):
            if t - starts[-1] < 1.6 or b - t < 1.6:
                continue
            if observed(starts[-1], t - 0.1) and observed(t + 0.1, b):
                starts.append(t)
        if len(starts) == 1:
            updated.append(row)
            continue
        for start, end in zip(starts, [s - 0.04 for s in starts[1:]] + [b], strict=True):
            count = len(_part(report.get("events", []), start, end))
            updated.append(
                {
                    "start": start,
                    "end": round(end, 4),
                    "win": None,
                    "serve": None,
                    "mine": None,
                    "game": 1,
                    "autoHits": True,
                    "hits": count or None,
                }
            )
    if len(updated) > len(report["rallies"]):
        report["rallies"] = updated
        return True
    return False


def attach(report, games):
    """Retain only aligned decisions, not the graphics or other writing."""
    if not games or not report.get("scoreTeam") or report.get("edited"):
        return
    if any(row.get("review") for row in report["rallies"]):
        return
    plays = list(_plays(report))
    split = _separate(report, games, plays)
    if split:
        plays = list(_plays(report))
    evidence = {}
    for game in games:
        results = list(_results(game, plays))
        if not results:
            continue
        for i, win, serve in results:
            row = report["rallies"][i]
            item = [row["start"], row["end"], win, serve]
            evidence[i] = item if evidence.get(i, item) == item else None
        if len(results) >= 4:
            for i in _unchanged(game, plays):
                row = report["rallies"][i]
                evidence.setdefault(i, [row["start"], row["end"], None, None])
    if points := [p for p in evidence.values() if p]:
        report["displayScores"] = points
        return True
    return bool(split)


def apply(report, estimates, own):
    if report.get("edited"):
        return
    evidence = {(a, b): (win, serve) for a, b, win, serve in report["displayScores"]}
    for row, e in zip(report["rallies"], estimates, strict=True):
        a, b = row["start"], row["end"]
        if row.get("review") or (a, b) not in evidence or e.get("source") == "board":
            continue
        near = _side(_part(report["players"], a - 0.15, b), own)
        if near is None:
            continue
        winner, server = evidence[a, b]
        if winner is None:
            if e.get("source") == "service":
                e.update(win=None, source=None, withheld="gap")
            continue
        e.update(win=winner == near, source="board")
        e.pop("withheld", None)
        if server is not None and len(own) == 1:
            e["serve"] = server == near
            if e["serve"]:
                e["server"] = own[0]
            elif e.get("server") in own:
                e["server"] = None
