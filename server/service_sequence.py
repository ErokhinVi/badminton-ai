"""Translate a reliable doubles service sequence into automatic rally estimates."""

from itertools import pairwise

import numpy as np

from . import scoring
from .scene_changes import across_cut
from .serve_detection import Service, confirm_servers, detect, replay_ends
from .service_breaks import interrupted, suspect
from .service_finish import confirm_last, local_flights, point_end, restore_flights
from .service_gaps import leading_exchange
from .service_gaps import recover as recover_serves
from .service_motion import HZ, LENGTH, WIDTH, avg, launches, measure
from .storage import has_edits


def _net_greeting(last, m):
    """Three players meet at the net, at least one on each end."""
    sl = slice(round((last.end + 0.4) * HZ), round((last.end + 18.0) * HZ))
    depth = np.where(m.mask[sl], m.depth[sl], 20)
    return np.count_nonzero(((depth < 1.6).sum(1) >= 3) & (depth[:, ::2] < 1.35).all(1)) >= 4


def _bridge_change(services, m):
    """Locate a single break between two *observed* opposite team positions.

    Tracking may withhold names for several serves after the players return.
    Only propagate the end across continuous play. The individual serving
    player, their position and wrist track remain unknown.
    """
    observed = [i for i, s in enumerate(services) if s.home is not None]
    anchors = set(observed)
    for left, right in pairwise(observed):
        if right == left + 1 or left - 1 not in anchors or right + 1 not in anchors:
            continue
        a, b = services[left], services[right]
        if a.home == b.home or services[left - 1].home != a.home or services[right + 1].home != b.home:
            continue
        pauses = [services[i + 1].t - services[i].end for i in range(left, right)]
        longest = max(pauses)
        if not 25 <= longest <= 150 or b.t - a.end - longest > 120:
            continue
        cut = left + pauses.index(longest)
        start, stop = round(services[cut].end * HZ), round(services[cut + 1].t * HZ)
        # The players leave their ends during the interval. A long pause
        # with everyone still in place is insufficient evidence of a swap.
        if np.count_nonzero(m.mask[start:stop].sum(1) < 2) < HZ:
            continue
        for i in range(left, right):
            if i == cut:
                continue
            start, stop = round(services[i].end * HZ), round(services[i + 1].t * HZ)
            mask = m.mask[start:stop]
            if not HZ <= len(mask) < 22 * HZ:
                break
            both = mask[:, :2].any(1) & mask[:, 2:].any(1)
            visible = np.flatnonzero(both)
            if len(visible) < 0.75 * len(mask) or np.diff(np.r_[-1, visible, len(mask)]).max() > HZ:
                break
        else:
            for i in range(left + 1, right):
                services[i].home = a.home if i <= cut else b.home


def _reflected(services):
    """Infer a reversed service court from sustained service order after a change.

    A recording may start at any score. Only use a long run after an
    observed change of ends, and require both pairs to agree. Do not
    alter court coordinates or the diagonal used to evaluate a landing.
    """
    starts = [
        i
        for i in range(1, len(services))
        if services[i - 1].home is not None
        and services[i].home is not None
        and services[i - 1].home != services[i].home
        and services[i].t - services[i - 1].end > 7.5
    ]
    for first, last in pairwise([*starts, len(services)]):
        if last - first < 21:
            continue
        turns = {True: [], False: []}
        points = {True: 0, False: 0}
        for i in range(first, last):
            s = services[i]
            side = s.serving
            if side is None:
                break
            if i > first:
                prev = services[i - 1]
                if prev.serving == side and s.box is not None and s.box == prev.box:
                    continue
                points[side] += 1
            if s.box is not None:
                turns[side].append(s.box == (points[side] % 2 == 0))
        if min(map(len, turns.values())) < 3:
            continue
        if all(np.mean(v) >= 0.85 for v in turns.values()):
            return False
        if all(np.mean(v) <= 0.15 for v in turns.values()):
            return True
    return False


def _games(services, even=True):
    last = None
    since = 0
    game = 1
    for i, s in enumerate(services):
        if s.home is not None and last != s.home:
            if last is None:
                last = s.home
            elif sum(item.home == s.home for item in services[i : i + 3]) >= 2 or (
                i > 0 and s.t - services[i - 1].end > 12
            ):
                # The odd box after a short opening can be the mid-game
                # change of ends at eleven, even if the recording began late.
                if since >= 2 and game < 3 and (s.box is None or s.box is even or since >= 21):
                    since = 0
                    game += 1
                last = s.home
        s.game = game
        since += 1


def _screened_box(s, m):
    """Check a diagonal held through an occlusion at a change of ends.

    A partner can hide the server from the camera. Require the same
    front position before and after the screen, with a receiver waiting
    across the diagonal and no intervening exchange. Never infer an ID.
    """
    if s.near is None:
        return
    i, j = (2, 0) if s.near else (0, 2)
    k = s.k
    a = max(0, k - 4 * HZ)
    ready = (
        (m.setup[a:k, int(s.near)] > 0.5)
        & (m.front[a:k, i] > 0.65)
        & m.mask[a:k, i + 1]
        & m.mask[a:k, j]
        & (m.x[a:k, i] * m.x[a:k, j] < -0.10)
    )
    prior = np.flatnonzero(ready) + a
    if len(prior) < HZ // 2 or np.diff(prior).max() > 2:
        return
    x = m.x[prior, i]
    if min(abs(x)) < 0.15 or np.ptp(x) > 0.35:
        return
    gap = slice(prior[-1] + 1, k)
    covered = m.mask[gap, i] & (m.depth[gap, i] > 3.6) & ~m.mask[gap, i + 1]
    receiver = m.mask[gap, j] & (m.x[gap, j] * x[-1] < -0.10)
    if len(covered) < HZ // 2 or (covered & receiver).mean() < 0.8:
        return
    if max(m.play[gap]) > 0.25 or max(m.pace[gap]) > 0.8:
        return
    later = slice(k, k + HZ)
    back = m.mask[later, i + 1] & (m.front[later, i] > 0.65)
    matches = (abs(m.x[later, i] - x[-1]) < 0.35) & (m.x[later, i] * x[-1] > 0.02)
    if (back & matches).sum() >= 3:
        return bool(x[-1] > 0) == s.near


def _continuous(a, b, m, activity, next_service=None, even=True):
    pause = b.t - a.end
    if pause < 1.2 or pause > 150:
        return False
    if a.home != b.home and a.home is not None and b.home is not None:
        same_server = a.actor is not None and a.actor == b.actor
        # At 0-0 the next service uses the opposite diagonal. A visible
        # formation can resolve this even on a short, mirrored recording.
        opening = False
        if (
            b.game != a.game
            and b.box is None
            and next_service is not None
            and next_service.home == b.home
            and next_service.box is not None
            and 1.2 <= next_service.t - b.end < 22
        ):
            observed = _screened_box(b, m)
            opening = next_service.box != (even if observed is None else observed)
        return pause > 7.5 and (b.box is even or same_server or a.game == b.game or opening)
    if pause < 22:
        return True
    z = slice(int((a.end + 1.5) * HZ), int((b.t - 2) * HZ))
    if len(m.play[z]) < 6 or m.mask[z].sum(1).mean() < 2.4:
        return False
    # A long wait may conceal another point. Ignore one idle handback.
    busy, launch = activity
    return np.percentile(m.pace[z], 90) < 0.86 and not (max(busy[z]) > 0.37 and max(launch[z]) > 0.25)


def _finish(game, anchor):
    """Only close a match when its observed score permits a winning point."""
    portion = game[anchor:] if anchor is not None else game
    if len(portion) < 20 or any(s.win is None and not s.repeated for s in portion[:-1]):
        return
    counts = [sum(s.win == j for s in portion[:-1]) for j in (True, False)]
    if counts[0] == counts[1]:
        return
    leader = counts[0] > counts[1]
    if anchor is not None:
        return leader
    proposed = [counts[0] + leader, counts[1] + (not leader)]
    if not scoring._finished(proposed) or scoring._finished(counts):
        return
    seen = {True: 0, False: 0}
    checked = ok = 0
    for s in portion:
        if s.serving is not None and s.box is not None:
            checked += 1
            ok += int((seen[s.serving] % 2 == 0) == s.box)
        if s.win is not None:
            seen[s.win] += 1
    if portion[0].box is True or (checked >= 10 and max(ok, checked - ok) >= checked * 0.85):
        return leader


def _interval_repeat(services, i, even=True):
    """Distinguish a repeated restart from the point that caused the interval.

    At the change of ends at eleven in the decider, the leading pair
    resumes from the odd court. If they first use the old even box, then
    reset to the odd box, count the point *before* the interval only.
    """
    if i + 2 >= len(services):
        return False
    a, b, c = services[i : i + 3]
    if not (
        a.game == b.game == c.game == 3
        and a.home is not None
        and b.home is not None
        and a.home != b.home == c.home
        and b.t - a.end > 7.5
    ):
        return False
    if not (
        b.serving is not None
        and a.serving == b.serving == c.serving
        and b.box is even
        and c.box is (not even)
    ):
        return False
    prior = [s for s in services[:i] if s.game == a.game]
    return (
        all(s.win is not None for s in prior)
        and sum(s.win == b.serving for s in prior) == 10
        and sum(s.win != b.serving for s in prior) <= 10
    )


def _still_in_play(last: Service, m, duration: float) -> bool:
    """A flipped card is not a finish while the same exchange continues."""
    tail = slice(round((last.end + 0.5) * HZ), round(min(duration, last.end + 3.5) * HZ))
    active = m.energy[tail] > 0
    if len(active) < HZ or active.mean() < 0.6 or m.play[tail].sum() < HZ / 2:
        return False
    # A handback alone can give a long flight. Require sustained play
    # together with an actual swing or a fast move towards the shuttle.
    move = (m.raised[tail] > 0.72) | (m.speed[tail] > 2.0)
    return bool((move.any(axis=1) & active).sum() >= 2)


def _prepared_service(last: Service, m, report, own, duration):
    """A new service stance can be visible even when the recording ends before contact.

    Check both pairs on the same court. Require a sustained diagonal setup,
    with rackets ready and play stopped. A pickup alone says nothing.
    """
    if last.win is not None or last.home is None or last.near is None or last.box is None or last.repeated:
        return
    if not 3.75 <= duration - last.end <= 17:
        return
    end = round(duration * HZ)
    if len(m.x) < end - 2:
        return
    end = min(end, len(m.x))
    final = slice(end - HZ // 2, end)
    stance = slice(end - HZ, end)
    hold = slice(end - round(1.5 * HZ), end)
    if m.pace[stance].mean() > 0.25 or m.pace[final].mean() > 0.10 or m.play[hold].any():
        return
    setup = m.setup[stance].mean(0)
    side = int(setup.argmax())
    if setup[side] < 0.70 or setup[1 - side] > 0.12 or np.mean(m.setup[hold, side] > 0.6) < 0.8:
        return
    near = bool(side)
    server, receiver = side * 2, (1 - side) * 2
    seen = m.mask[stance]
    if not m.mask[final].all() or seen.all(1).sum() < HZ - 1 or not seen[:, [server, receiver]].all():
        return
    people = scoring._part(report["players"], duration - 1.6, duration)
    if scoring._side(people, own) != last.home:
        return

    x = m.x[stance, server]
    depth = m.depth[stance]
    if np.ptp(x) > 0.28 or np.ptp(depth[:, server]) > 0.32 or min(abs(x)) < 0.12 or max(abs(x)) > 0.85:
        return
    if np.median(depth[:, server + 1]) < 3.8 or np.median(depth[:, server]) > 3.2:
        return
    if np.mean(x * m.x[stance, receiver] < -0.08) < 0.75:
        return
    if np.median(depth[:, receiver + 1] - depth[:, receiver]) < 0.20:
        return
    if near == last.near:
        # Keeping the serve requires the same player in the opposite box.
        box = bool(np.median(x) > 0) == near
        if box == last.box or last.actor is None:
            return
        front = [
            p[1]
            for p in people
            if p[0] >= duration - 1.0
            and scoring.valid(p)
            and (p[5] > 0.5) == near
            and abs(p[4] - 0.5) * WIDTH < 1
            and 1.55 < abs(p[5] - 0.5) * LENGTH < 3.6
        ]
        if len(front) < 4 or set(front) != {last.actor}:
            return

    ready = ((m.raised[stance] + 0.6 * m.wing[stance]) > 0.4).sum(axis=0) >= 2
    if ready.sum() < 2 or not (ready[server] or ready[receiver]):
        return
    # Another exchange in the gap would break the link to the previous point.
    pause = slice(round((last.end + 1.5) * HZ), end)
    if np.max(avg(m.play, 0, 1.5)[pause] * avg(m.pace, 0, 1.5)[pause]) > 0.35:
        return
    return near == last.home


def _decide(report, m, services, duration, cards, path=None) -> bool:
    """Assign the supported points and return whether the last one needs another look."""
    _bridge_change(services, m)
    even = not _reflected(services)
    _games(services, even)
    for index in suspect(services):
        services[index].disputed = True
    activity = poses = None
    for i, (a, b) in enumerate(pairwise(services)):
        if across_cut(report, (a.t + a.end) * 0.5, b.t + 0.25):
            a.withheld = "gap"
            continue
        if b.disputed:
            a.withheld = "server"
            continue
        if a.repeated or b.serving is None:
            continue
        if a.serving == b.serving and a.box is not None and a.box == b.box and a.game == b.game:
            if _interval_repeat(services, i, even):
                a.win = b.serving
                a.source = "service"
                b.repeated = True
                continue
            # Possible let or missing launch. The next server cannot resolve this.
            a.repeated = True
            continue
        pause = b.t - a.end
        if pause >= 6 and poses is None:
            poses = launches(m)
        if pause >= 22 and activity is None:
            activity = (avg(m.play, 0, 2) * avg(m.pace, 0, 2), poses.raw)
        next_service = services[i + 2] if i + 2 < len(services) else None
        if _continuous(a, b, m, activity, next_service, even):
            if interrupted(services, i, m, poses):
                a.withheld = "gap"
                continue
            a.win = b.serving
            a.source = "service"
    last = services[-1]
    if last.home is None or across_cut(report, (last.t + last.end) * 0.5, min(duration, last.end + 12.0)):
        return False
    if duration - last.end < 2.1:
        return True
    game = [s for s in services if s.game == last.game]
    win = point_end(last, report, path)
    anchor, near = cards.read(game)
    if win is not None:
        if near is None or (near == last.home) == win:
            last.win = bool(win)
            last.source = "landing"
        # A recheck of the same descent cannot resolve a conflicting board.
        return False
    if near is not None:
        if _still_in_play(last, m, duration):
            return False
        last.win = bool(near == last.home)
        last.source = "board"
    elif _net_greeting(last, m):
        winner = _finish(game, anchor)
        if winner is not None:
            last.win = winner
            last.source = "finish"
    return last.win is None


def _warmup(m, services):
    # Both pairs trading shots in parallel lanes for an extended period.
    # Do not trim when a game was already established.
    x = m.x.reshape(-1, 2, 2)
    y = m.depth.reshape(-1, 2, 2)
    lanes = ((x.max(2) > 0.65) & (x.min(2) < -0.65) & (y.min(2) > 1.95)).all(1)
    # Estimate how often both exchanges run in parallel while all four
    # players can be seen. Missing frames alone must not end the drill.
    visible = avg(m.mask.all(1), -30, 0)
    drills = np.flatnonzero(avg(lanes, -30, 0) > 0.55 * np.maximum(0.5, visible))
    if len(drills):
        cutoff = (drills[-1] + 1) / HZ
        if sum(s.t < cutoff for s in services) <= 1:
            return float(cutoff)
    return 0.0


def _practice_only(m, services, opening, rows):
    """Do not let the fallback award points during a parallel hitting drill."""
    if services or opening < 30 or not rows or rows[-1]["end"] > opening:
        return False
    if m.mask.all(1).sum() < HZ * 20:
        return False
    # Keep the flight analysis on clips with even one sustained service
    # formation. A long rally and a warm-up can both look like lane drills.
    return avg(m.setup.max(1), -1, 0).max() < 0.55


def _reliable(m, services, rows, duration, opening):
    if not services:
        return False
    # Re-segment only a full doubles court with regular pose observations.
    # Partial views and scattered strokes keep the flight-based analysis.
    # A camera often continues recording an empty court after the match.
    end = max(services[-1].end, rows[-1]["end"] if rows else 0.0)
    # Exclude camera setup, while keeping the first measured flight even
    # when its service is hidden. Missing positions during play still count.
    first_row = next((r["start"] for r in rows if r["end"] > opening), duration)
    start = max(opening, min(services[0].t, first_row))
    visible = m.mask[round(start * HZ) : round(end * HZ)].sum(1)
    if end <= start or np.count_nonzero(visible >= 3) < 0.60 * HZ * (end - start):
        return False
    known = [s for s in services if s.serving is not None]
    # A recording starting mid-exchange has no first serving observation.
    starts = len(services) - int(services[0].near is None)
    if not known or len(known) < 0.80 * starts:
        return False
    if np.median([s.strength for s in known]) < 0.17:
        return False
    original = sum(row["end"] > opening for row in rows)
    if len(services) < 0.64 * original:
        return False
    if len(services) == 1 and (not opening or known[0].strength < 0.35):
        return False
    return all(s.t < s.end <= duration + 0.001 for s in services)


def _opening(report, services, cards, path):
    frames = report.get("projections", [])
    if not frames or not path or report.get("viewports"):
        return
    first = services[0]
    game = [s for s in services if s.game == first.game]
    visible = frames[0][0]
    span = cards.opening(game, path, visible)
    if span is None:
        return
    start, end = span
    # Keep the action that preceded camera alignment, without assigning
    # a server, player or court position that was never observed.
    if end + 2.0 >= visible:
        return
    previous = Service(
        start,
        None,
        None,
        None,
        first.home,
        k=round(start * HZ),
        end=round(end + 0.65, 3),
        game=first.game,
        win=first.serving,
        source="board",
    )
    first.t = min(first.t, max(previous.end + 1.5, visible - 0.5))
    services.insert(0, previous)


def _play_window(service, start, track):
    """Use visible flight to extend the active span past a delayed pose response."""
    a = max(start, round(service.t, 3))
    b = min(service.end, round(service.play_end, 3))
    marks = [p[0] for p in scoring._part(track, start, service.end) if p[3] >= 0.45]
    if len(marks) >= 3:
        if marks[2] - marks[0] <= 0.15:
            a = min(a, marks[0])
        if marks[-1] - marks[-3] <= 0.15:
            b = max(b, marks[-1])
    return [a, b]


def _waiting(s: Service, following: Service, m, report) -> bool:
    """Two attempts to set up the same service with no play on the first attempt."""
    if (
        not s.repeated
        or s.win is not None
        or s.from_wrist
        or s.actor is None
        or s.box is None
        or s.near is None
        or s.home is None
        or (s.actor, s.near, s.home, s.box, s.game)
        != (following.actor, following.near, following.home, following.box, following.game)
    ):
        return False
    # A real let, a short fault or missing players are reasons to keep the replay.
    start, stop = s.t, s.end
    if (
        stop - start < 1.5
        or stop > following.t
        or any(
            scoring._part(report.get(field, []), start - 0.5, stop)
            for field in ("events", "shuttle", "flight")
        )
    ):
        return False
    span = slice(round(start * HZ), round(stop * HZ))
    return (
        0 <= span.start < span.stop <= len(m.mask)
        and m.mask[span].all()
        and not m.play[span].any()
        and not m.recorded[span].any()
        and m.speed[span].max() < 0.65
        and m.raised[span, int(s.near) * 2].max() < 0.4
    )


def _write(report, services, own, duration):
    rows = []
    observations = []
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])
    times = [e[0] for e in report.get("events", [])]
    for s in services:
        start = round(max(0.0, s.t - 1, rows[-1]["end"] + 0.1 if rows else 0.0), 3)
        play = None
        if s.near is not None and s.play_end is not None:
            a, b = _play_window(s, start, track)
            if a < b:
                play = [a, b]
        rows.append(
            {
                "start": start,
                "end": s.end,
                "game": 1,
                "win": None,
                "serve": None,
                "mine": None,
                "autoHits": True,
                "hits": scoring.count_hits(times, start, s.end, play),
            }
        )
        observations.append(
            {
                "start": start,
                "end": s.end,
                "game": s.game,
                "serve": s.serving,
                "server": s.actor,
                "win": s.win,
                "source": s.source,
            }
        )
        # Replay bounds include a lead-in and time to see the reaction.
        # Neither interval is active play or evidence of a late return.
        if play:
            observations[-1]["play"] = play
        if s.win is None:
            # Keep the uncertainty separate from the source of an awarded
            # point. A repeated formation can also mean a missed exchange.
            if s.repeated:
                observations[-1]["withheld"] = "repeat"
            elif s.withheld:
                observations[-1]["withheld"] = s.withheld
            elif s is services[-1]:
                observations[-1]["withheld"] = "cut" if s.end >= duration - 0.1 else "last"
    report["rallies"] = rows
    report["serviceSequence"] = {"team": list(own), "points": observations}
    scoring.apply_estimates(report)


def _replay_tail(track, players, start, play):
    """Allow for a high lift leaving the frame or an unseen reply to a short serve."""
    a, b = play
    marks = [p for p in scoring._part(track, start, b + 0.15) if p[3] >= 0.45]
    if len(marks) >= 3 and marks[-3][0] >= b - 0.45:
        # A visible launch that is still rising above the players is not a landing.
        first, mid, last = marks[-3:]
        if first[2] > mid[2] > last[2] and first[2] - last[2] > 0.015:
            feet = [p[3] for p in scoring._part(players, b - 0.5, b + 0.5) if scoring.valid(p)]
            if feet and first[2] < np.percentile(feet, 15):
                return 3.5
        return 1.5
    if b - a <= 3 and (not marks or marks[-1][0] - marks[0][0] < 0.6):
        return 3.25
    return 1.75


def _align_start(p, row, track, times):
    """Include a recovered launch that predates the first response on court.

    The second pass sees small, fast serves that the original track missed.
    Only count a moving run of independent frames inside the original search
    window. A pickup after the play cannot move either boundary.
    """
    play = p.get("play")
    estimate = row.get("estimate")
    if not play or not estimate or estimate.get("play") != play:
        return
    start, end = p.get("window", (p["start"], p["end"]))
    a, b = play
    if not start < a < b <= end:
        return
    early = [q for q in scoring._part(track, start, min(a + 0.15, b)) if q[3] >= 0.45]
    if len(early) < 3 or early[0][0] >= a:
        return
    first = early[0]
    run = [q for q in early if q[0] - first[0] <= 0.15]
    last = run[-1]
    if len({q[0] for q in run}) < 3 or last[0] - first[0] < 0.05:
        return
    if abs(last[1] - first[1]) + abs(last[2] - first[2]) < 0.01:
        return
    p["play"] = estimate["play"] = [first[0], b]
    if row.get("autoHits"):
        row["hits"] = scoring.count_hits(times, start, end, p["play"])


def frame_replays(report, duration):
    """Leave time to see the serve and the landing, even if tracking ended in flight.

    Run once, after all searches. Each window is bounded by the previous and
    next replay. Extra footage is never used for scoring, attribution or stats.
    """
    points = (report.get("serviceSequence") or {}).get("points", [])
    rows = report["rallies"]
    if not points or len(rows) != len(points) or has_edits(report):
        return
    if any(
        "window" in p or r["start"] != p["start"] or r["end"] != p["end"]
        for p, r in zip(points, rows, strict=True)
    ):
        return
    track = sorted([*report.get("shuttle", []), *report.get("flight", [])])

    times = [e[0] for e in report.get("events", [])]
    spans = []
    for p in points:
        start, end = p["start"], p["end"]
        if play := p.get("play"):
            a, b = play
            service = [p[0] for p in scoring._part(track, start, a + 0.15) if p[3] >= 0.45]
            lead = 1.0 if len(service) >= 3 and service[0] >= a - 0.45 else 2.0
            tail = _replay_tail(track, report.get("players", []), start, play)
            start = min(start, max(0.0, round(a - lead, 3)))
            end = max(end, min(duration, round(b + tail, 3)))
        spans.append([start, end])

    for i, (left, right) in enumerate(pairwise(spans)):
        if left[1] + 0.1 <= right[0]:
            continue
        # Share the unused break. Do not cut either original measurement.
        mid = (rows[i]["end"] + rows[i + 1]["start"]) / 2
        left[1] = max(rows[i]["end"], min(left[1], round(mid - 0.05, 3)))
        right[0] = min(rows[i + 1]["start"], max(right[0], round(mid + 0.05, 3)))
    for i, (p, r, (start, end)) in enumerate(zip(points, rows, spans, strict=True)):
        if play := p.get("play"):
            # A brief track can start at the return, with the serve out
            # of frame. Allow for that and a reaction after the landing.
            # Only use the free break left after sharing the flight windows.
            if play[1] - play[0] <= 3:
                previous = rows[i - 1]["end"] + 0.1 if i else 0.0
                start = min(start, round(max(previous, play[0] - 2.5), 3))
            limit = spans[i + 1][0] - 0.1 if i + 1 < len(spans) else duration
            end = max(end, min(round(end + 1.0, 3), round(limit, 3), duration))
        if (start, end) != (r["start"], r["end"]):
            p["window"] = [r["start"], r["end"]]
            r["start"] = p["start"] = start
            r["end"] = p["end"] = end
        _align_start(p, r, track, times)


def refine(
    report, observations, duration, *, path=None, measured=(), wrists=(), aspect=16 / 9, progress=None
):
    """Use only the current video's anonymous poses and unedited observations."""
    if not observations or not observations.samples or has_edits(report):
        return False
    me = report.get("me")
    own = scoring.roster(report.get("players", []), me if me is not None else 0)
    if len(own) != 2 or (report.get("mate") is not None and report["mate"] not in own):
        return False
    samples = np.asarray(observations.samples)
    m = measure(report, samples)
    services = detect(m, report, own, duration, wrists=wrists, aspect=aspect)
    opening = _warmup(m, services)
    if opening:
        if _practice_only(m, services, opening, report["rallies"]):
            report["rallies"] = []
            report.pop("scoreTeam", None)
            report["warmupOnly"] = True
            return True
        services = [s for s in services if s.t > opening]
    extra = local_flights(report, measured)
    if not opening:
        recovered = recover_serves(report, services, extra, samples, own, duration, wrists, aspect)
        if recovered:
            m, services, extra = recovered
        early = leading_exchange(report, services, m, own, aspect)
        if early:
            services.insert(0, early)
    if not _reliable(m, services, report["rallies"], duration, opening):
        return False
    restore_flights(report, services, extra)
    confirm_servers(report, services, wrists, aspect, own)
    needs_confirmation = _decide(report, m, services, duration, observations.cards, path)
    if needs_confirmation and len(services) > 1:
        prepared = _prepared_service(services[-1], m, report, own, duration)
        confirm_last(
            report,
            services[-1],
            duration,
            wrists,
            aspect,
            path,
            progress or (lambda _: None),
            prepared=prepared,
        )
    replay_ends(m, services, duration)
    if not opening:
        _opening(report, services, observations.cards, path)
    # Resolve points before dropping an idle setup. Its server can still be
    # the only observation of who won the preceding exchange.
    services = [s for s, nxt in pairwise(services) if not _waiting(s, nxt, m, report)] + services[-1:]
    _write(report, services, own, duration)
    return True
