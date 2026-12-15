"""Use the marked frame to identify players, then associate poses in both directions."""

import time
from collections import Counter, deque
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from itertools import batched

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

from . import vision
from .player_model import calibration
from .player_model.camera import Camera, homography, project
from .player_model.court import find_corners
from .player_model.distant import far_end, smaller_end
from .player_model.pairs import PairReview
from .player_model.pose import Person, model, people, people_batch
from .player_model.singles import SinglesReview
from .player_model.uniform import KitChange
from .video import open_video, prefetch


@contextmanager
def _video(path):
    reader = open_video(path)
    try:
        if not reader.isOpened() or reader.get(cv2.CAP_PROP_FPS) <= 0:
            raise ValueError("Не удалось открыть видео")
        yield reader
    finally:
        reader.release()


def _frame(reader, at):
    fps = reader.get(cv2.CAP_PROP_FPS)
    last = max(0, int(reader.get(cv2.CAP_PROP_FRAME_COUNT)) - 1)
    reader.set(cv2.CAP_PROP_POS_FRAMES, min(last, max(0, round(at * fps))))
    ok, frame = reader.read()
    if not ok:
        raise ValueError("Не удалось прочитать кадр для разметки")
    return frame


def _select(found, matrix):
    sides = [[], []]
    for person in found:
        pos = project(matrix, person.foot)
        if pos is None or person.score < 0.25:
            continue
        x, y = pos
        if not (-0.12 <= x <= 1.12 and -0.10 <= y <= 1.10):
            continue
        # Prefer players away from neighboring courts and standing spectators.
        score = 0.5 * person.score + 1.4 * person.height + person.foot[1] - 0.55 * abs(x - 0.5)
        sides[int(y > 0.5)].append((score, x, person))
    count = min(2, len(sides[0]), len(sides[1]))
    selected = []
    for side in sides:
        chosen = sorted(side, key=lambda row: -row[0])[:count]
        selected.extend(row[2] for row in sorted(chosen, key=lambda row: row[1]))
    return selected


def detect(path: str, at: float) -> dict:
    with _video(path) as reader:
        frame = _frame(reader, at)
    found = people(model(), frame)
    # The editor suggests a single frame. Automatic analysis still requires consensus.
    view = calibration._view(at, frame, found)
    if view is not None:
        return {
            "corners": view.corners.round(6).tolist(),
            "players": [p.foot.round(6).tolist() for p in view.markers],
        }
    corners = find_corners(frame, found)
    selected = _select(found, homography(corners))
    return {"corners": corners, "players": [p.foot.round(5).tolist() for p in selected]}


@dataclass(slots=True)
class _Observation:
    person: Person
    position: np.ndarray
    court: np.ndarray
    stature: float


def _observations(found, alignment, matrix):
    if alignment is None:
        return []
    observations = []
    for p in found:
        if p.score < 0.26:
            continue
        xy = project(alignment, p.foot)
        if xy is None:
            continue
        court = project(matrix, xy)
        if court is None or not (-0.09 < court[0] < 1.09 and -0.15 < court[1] < 1.15):
            continue
        if any(np.linalg.norm(xy - o.position) < 0.06 * min(p.height, o.person.height) for o in observations):
            continue
        # A player walking towards the camera grows with the local perspective scale.
        scale = abs(matrix[2] @ [*xy, 1])
        stature = p.height * abs(alignment[1, 1]) / scale
        observations.append(_Observation(p, xy, court, stature))
    return observations


class _Track:
    def __init__(self, mark, at, matrix):
        self.last = at
        self.position = np.asarray(mark, dtype=float)
        self.velocity = np.zeros(2)
        self.footwear = deque(maxlen=144)
        self.pattern_anchor = None
        self.height = self.initial = self.shirt = self.shoes = self.stature = None
        pos = project(matrix, self.position)
        self.side = np.sign(pos[1] - 0.5) if pos is not None else 0

    def appearance(self, obs):
        if self.initial is None:
            return 1.0
        person = obs.person
        color = 0.5 * (
            np.linalg.norm(person.shirt - self.shirt) + np.linalg.norm(person.shirt - self.initial.shirt)
        )
        shoes = 0
        if self.shoes is not None and person.shoes is not None:
            shoes = 0.55 * abs(person.shoes - self.shoes) + 0.45 * abs(person.shoes - self.initial.shoes)
        if self.pattern_anchor is not None and person.sole is not None:
            shoes += 1.2 * abs(person.sole - self.pattern_anchor)
        size = abs(np.log(obs.stature / self.stature))
        return 0.85 * color + 0.95 * shoes + 0.4 * size

    def cost(self, t, obs, aspect):
        dt = abs(t - self.last)
        x, y = obs.court
        if self.side * (y - 0.5) < -0.035:
            return 10
        prediction = self.position + min(dt, 0.25) * self.velocity
        distance = np.linalg.norm((obs.position - prediction) * [aspect, 1])
        if self.height is None:
            return distance / (0.12 + dt * 0.25) if dt <= 0.4 else 10

        looks = self.appearance(obs)
        # After a kit change both shirts can look alike. Beyond the prediction
        # horizon, retain a fading position cue even on a short reacquisition.
        penalty = 0.0
        if self.pattern_anchor is not None and 0.25 < dt < 3:
            penalty = 0.5 * min(1.0, distance / self.height) * (1 - dt / 3)
        if dt > 0.65:
            # A stale image position has little value after a pause or a change of ends.
            if not (-0.01 <= x <= 1.01 and -0.05 <= y <= 1.05) or looks > 0.41:
                return 10
            return 0.23 + penalty + looks + 0.16 * (1 - obs.person.score)
        travel = (0.24 + 2.35 * dt) * self.height
        motion = distance / travel
        if looks > 0.61 or motion > 1.18:
            return 10
        return 0.65 * motion + penalty + looks + 0.12 * (1 - obs.person.score)

    def update(self, t, obs):
        person, position = obs.person, obs.position
        dt = abs(t - self.last)
        if 0.01 < dt < 0.45:
            self.velocity = 0.35 * self.velocity + 0.65 * (position - self.position) / dt
        else:
            self.velocity = np.zeros(2)
        if person.score > 0.5 and person.sole is not None and person.shoes is not None:
            self.footwear.append((person.shoes, person.sole, obs.stature))
        self.last, self.position = t, position
        if self.height is None:
            self.initial = person
            self.shirt, self.shoes = person.shirt, person.shoes
            self.height = person.height
            self.stature = obs.stature
        else:
            self.height = 0.7 * self.height + 0.3 * person.height
            self.shirt = 0.92 * self.shirt + 0.08 * person.shirt
            self.stature = 0.95 * self.stature + 0.05 * obs.stature
            if self.shoes is not None and person.shoes is not None:
                self.shoes = 0.95 * self.shoes + 0.05 * person.shoes


class _Ends:
    """Require repeated evidence for a joint swap, never switch a single player."""

    def __init__(self):
        self.pending = []
        self.returning = deque()
        self.changes = []
        self.kit = KitChange()

    def changing(self, tracks, t, observations):
        # A manually placed marker may have no visible pose in the initial
        # frames. Let the remaining players on both ends establish a change.
        tracks = [p for p in tracks if p.initial is not None and p.side != 0]
        n = len(tracks)
        if n < 2 or len(observations) < max(2, n - 1):
            return False
        costs = np.full((n, len(observations) + n), 0.75)
        opposite = np.zeros_like(costs, dtype=bool)
        for i, track in enumerate(tracks):
            for j, obs in enumerate(observations):
                if abs(obs.court[1] - 0.5) > 0.08 and 0 <= obs.court[0] <= 1:
                    costs[i, j] = min(0.75, track.appearance(obs))
                    opposite[i, j] = track.side * (obs.court[1] - 0.5) < 0
        normal = np.where(opposite, 0.75, costs)
        swapped = np.where(opposite, costs, 0.75)
        current = normal[linear_sum_assignment(normal)]
        switched = swapped[linear_sum_assignment(swapped)]
        evidence = {track.side for track, cost in zip(tracks, switched) if cost < 0.40}
        gain = current.sum() - switched.sum()
        reliable = len(evidence) == 2 and gain >= 0.17 * n
        if not reliable:
            self.pending.clear()
            if not self._partners_returned(tracks, current, switched, t, gain, evidence):
                return False
        else:
            if self.pending and abs(t - self.pending[-1]) > 0.5:
                self.pending.clear()
            self.pending.append(t)
            if len(self.pending) < 6 or abs(t - self.pending[0]) < 0.6:
                return True
        self.pending.clear()
        self.returning.clear()
        self.changes.append(t)
        for track in tracks:
            track.side *= -1
            track.last = -np.inf
            track.velocity[:] = 0
        return False

    def _partners_returned(self, tracks, current, switched, t, gain, evidence):
        """Resolve a change with two similar opponents after a long break.

        A player on each end can still fit the old shirt colour while both
        partners disappear. Require the complete quartet on the opposite
        ends over several seconds. Never suspend tracking on a weak vote.
        """
        if len(tracks) != 4 or gain < -0.17 * len(tracks):
            self.returning.clear()
            return False
        if len(evidence) != 2 or gain < 2 * 0.17 or max(switched) >= 0.50:
            return False
        missing = [p for p, cost in zip(tracks, current) if cost >= 0.60]
        if len(missing) != 2 or missing[0].side == missing[1].side:
            return False
        if any(not np.isfinite(p.last) or abs(t - p.last) <= 4 for p in missing):
            return False
        while self.returning and abs(t - self.returning[0]) > 6:
            self.returning.popleft()
        self.returning.append(t)
        return len(self.returning) >= 10 and abs(t - self.returning[0]) >= 3

    def discard_transitions(self, rows, at):
        # A switch is confirmed only after several samples. The last few
        # assignments around the net can still belong to the previous pair.
        for change in self.changes:
            rows[:] = [row for row in rows if row[0] == at or abs(row[0] - change) > 1.5]


def _sample(t, index, obs):
    person, court = obs.person, obs.court
    mapped = [None, None]
    if np.all((0 <= court) & (court <= 1)):
        mapped = court.round(5).tolist()
    return [t, int(index), *person.foot.round(5).tolist(), *mapped, round(person.score, 4)]


class _Support:
    """Unidentified movement for rally detection only. Never assign a roster ID."""

    def __init__(self, team_size):
        self.team_size = team_size
        self.previous = []
        self.last = -np.inf
        self.rows = []

    def add(self, t, observations, used):
        # Both halves must be occupied. Count identified players even when
        # temporarily outside the lines so no spectator can fill their slot.
        sides = [[], []]
        for j, obs in enumerate(observations):
            x, y = obs.court
            if j in used or (obs.person.score >= 0.45 and 0.01 < x < 0.99 and 0.01 < y < 0.99):
                sides[int(y > 0.5)].append(j)
        current = []
        if all(sides):
            for side in sides:
                if len(side) <= self.team_size:
                    current.extend(observations[j] for j in side if j not in used)

        # Link only mutually unambiguous detections in adjacent frames. A gap
        # or a crossing starts a new movement, even in identical uniforms.
        dt = abs(t - self.last)
        links = [[] for _ in current]
        if 0 < dt <= 0.2:
            for i, a in enumerate(current):
                for key, b in self.previous:
                    x, y = a.court - b.court
                    if (
                        (a.court[1] - 0.5) * (b.court[1] - 0.5) > 0
                        and np.hypot(x * 6.1, y * 13.4) <= 8 * dt
                        and np.linalg.norm(a.person.shirt - b.person.shirt) < 0.35
                    ):
                        links[i].append(key)
        uses = Counter(key for matches in links for key in matches)
        self.last, self.previous = t, []
        for obs, matches in zip(current, links):
            key = matches[0] if len(matches) == 1 and uses[matches[0]] == 1 else -1 - len(self.rows)
            self.rows.append(_sample(t, key, obs))
            self.previous.append((key, obs))

    def confirmed(self):
        counts = Counter(row[1] for row in self.rows)
        return [row for row in self.rows if counts[row[1]] >= 3]


def _associate(
    tracks, t, found, alignment, matrix, aspect, rows, wrists, ends=None, support=None, review=None
):
    observations = _observations(found, alignment, matrix)
    if not observations or (ends and ends.changing(tracks, t, observations)):
        return
    if ends and ends.changes:
        ends.kit.check(tracks, t, observations, ends.changes[-1])
    # After a joint disappearance, the previous end alone no longer identifies
    # a player. A recent observation or a confirmed switch anchors both teams.
    uncertain_ends = (not ends or not ends.changes or abs(t - ends.changes[-1]) > 2) and all(
        abs(t - p.last) > 2 for p in tracks if p.initial is not None
    )
    # Each player can go missing, so assignment never has to force a bad detection.
    costs = np.ones((len(tracks), len(observations) + len(tracks)))
    for i, track in enumerate(tracks):
        for j, obs in enumerate(observations):
            costs[i, j] = track.cost(t, obs, aspect)
    assignment = {i: j for i, j in zip(*linear_sum_assignment(costs)) if costs[i, j] < 1}
    used = set()
    for i, j in assignment.items():
        track, obs = tracks[i], observations[j]
        if abs(t - track.last) > 0.65:
            if uncertain_ends:
                # The cost matrix excludes opponents. Compare their appearance
                # explicitly before trusting this first identification.
                limit = track.appearance(obs) + 0.07
                if any(other.side * track.side < 0 and other.appearance(obs) < limit for other in tracks):
                    continue
            # Do not guess which similarly dressed teammate returned from an occlusion.
            if min(np.delete(costs[:, j], i)) < costs[i, j] + 0.09:
                continue
            if min(np.delete(costs[i], j)) < costs[i, j] + 0.07:
                continue
            # One kit in the pair may have changed entirely. An isolated weak
            # resemblance cannot establish who returned after a long break.
            if costs[i, j] > 0.44 and any(
                k not in assignment and other.side == track.side and abs(t - other.last) > 2
                for k, other in enumerate(tracks)
            ):
                continue
        track.update(t, obs)
        used.add(j)
        rows.append(_sample(t, i, obs))
        if review is not None:
            review.add(rows[-1], obs)
        if wrists is not None:
            wrists.extend([t, int(i), *xy] for xy in obs.person.wrists)
    if support is not None:
        support.add(t, observations, used)
    if review is not None:
        for j, obs in enumerate(observations):
            if j not in used:
                review.add(_sample(t, -1, obs), obs)


def _weak_edge(row):
    _, _, u, v, _, _, score = row
    return score < 0.45 and min(u, 1 - u, v, 1 - v) < 0.025


def _anonymous_motion(rows, support):
    """Keep the original sampling cadence for motion, independent of attribution."""
    first = min((p[1] for p in support), default=0) - 1
    return [[p[0], first - p[1], *p[2:]] for p in rows if not _weak_edge(p)]


def _invalid_positions(rows):
    """Check the original sequence so a bad measurement cannot cascade."""
    previous = {}
    invalid = set()
    for row in rows:
        t, i, _, _, x, y, _ = row
        if _weak_edge(row):
            invalid.add((t, i))
            continue
        prev = previous.get(i)
        if prev is not None and x is not None and prev[4] is not None:
            dt = t - prev[0]
            if 0 < dt <= 0.3:
                distance = np.hypot((x - prev[4]) * 6.1, (y - prev[5]) * 13.4)
                if distance > max(1.0, 10 * dt):
                    invalid.update(((prev[0], i), (t, i)))
        previous[i] = row
    return invalid


def _unconfirmed_pairs(rows, sides, at):
    """After both partners disappear, require joint evidence before naming either."""
    uncertain = set()
    for side in (-1, 1):
        ids = {i for i, current in enumerate(sides) if current == side}
        if len(ids) != 2:
            continue
        by_time = {}
        for row in rows:
            if row[1] in ids:
                by_time.setdefault(row[0], []).append(row)
        # Work outwards from the marked frame, as in the actual tracker.
        for direction in (1, -1):
            times = iter(by_time) if direction > 0 else reversed(by_time)
            established = waiting = False
            last = at
            run = []
            for t in times:
                if direction * (t - at) < 0:
                    continue
                batch = by_time[t]
                strong = [p for p in batch if p[4] is not None and p[6] >= 0.45]
                paired = len(strong) == 2 and (strong[0][5] - 0.5) * (strong[1][5] - 0.5) > 0
                if established and abs(t - last) > 30:
                    waiting = True
                if strong:
                    last = t
                established |= paired
                if not waiting:
                    continue
                uncertain.update((t, p[1]) for p in batch)
                if not paired or (run and abs(t - run[-1]) > 0.2):
                    run.clear()
                if paired:
                    run.append(t)
                if len(run) == 3:
                    uncertain.difference_update((u, i) for u in run for i in ids)
                    waiting = False
                    run.clear()
    return uncertain


def _filter_identities(rows, wrists, sides, at, changes):
    """Do not attribute unreliable measurements to an individual."""
    invalid = _invalid_positions(rows)
    valid = [p for p in rows if (p[0], p[1]) not in invalid or p[0] == at]
    uncertain = _unconfirmed_pairs(valid, sides, at)
    for change in changes:
        # A switch is detected with a delay, in either tracking direction.
        direction = 1 if change > at else -1
        uncertain.update((p[0], p[1]) for p in valid if p[0] != at and 0 < (change - p[0]) * direction <= 3)
    rows[:] = [p for p in valid if (p[0], p[1]) not in uncertain]
    if wrists is not None:
        kept = {(p[0], p[1]) for p in rows}
        wrists[:] = [p for p in wrists if (p[0], p[1]) in kept]


def _court_frames(matrix, frames, rows):
    """Use the exact registration that produced each observed court position.

    Eight coefficients map the normalized floor back to a video frame. Never
    extrapolate over a lost registration, side switch, or unobserved sample.
    """
    result = []
    for t in sorted({p[0] for p in rows if p[4] is not None and p[5] is not None}):
        alignment = frames.get(t)
        if alignment is None:
            continue
        try:
            inverse = np.linalg.inv(matrix @ alignment)
        except np.linalg.LinAlgError:
            continue
        if not np.isfinite(inverse).all() or abs(inverse[2, 2]) < 1e-8:
            continue
        coefficients = (inverse / inverse[2, 2]).ravel()[:8]
        if np.max(np.abs(coefficients)) < 1000:
            result.append([t, *coefficients.round(7).tolist()])
    return result


def _samples(reader, fps, at):
    step = max(1, round(fps / 8))
    idx = -1
    while reader.grab():
        idx += 1
        if idx % step:
            continue
        ok, frame = reader.retrieve()
        if not ok:
            continue
        stamp = reader.get(cv2.CAP_PROP_POS_MSEC) / 1000
        t = round(stamp if stamp > 0 else idx / fps, 4)
        if abs(t - at) >= step / fps / 2:
            yield idx, t, frame


def _matched(found, marks, aspect):
    feet = [p.foot for p in found if p.score >= 0.32]
    if not feet or not len(marks):
        return 0
    diff = np.asarray(feet)[:, None] - np.asarray(marks)
    close = np.linalg.norm(diff * [aspect, 1], axis=2) < 0.045
    # A nearby foot in an occluded pair can support at most one mark.
    return int(close[linear_sum_assignment(~close)].sum())


def _pose_margin(frame, origins, marks, session):
    """Keep calibration scale when the full frame loses distant players."""
    h, w = frame.shape[:2]
    dx = round(w / 6)
    if w <= h or dx < 1 or any(not 0.21 < x < 0.79 for x, _ in marks):
        return 0

    count = _matched(origins, marks, w / h)
    if count == len(marks):
        return 0
    focused = people(session, frame[:, dx : w - dx])
    _restore_width(focused, dx, w)
    if _matched(focused, marks, w / h) <= count:
        return 0
    origins[:] = focused
    return dx


def _pose_detail(frame, origins, corners, marks, session):
    """Keep a second crop only when it recovers the missing markers."""
    aspect = frame.shape[1] / frame.shape[0]
    if len(marks) != 4 and not (len(marks) == 2 and vision.experimental()):
        return
    if _matched(origins, marks, aspect) == len(marks):
        return
    region = far_end(frame.shape, corners, origins) if len(marks) == 4 else smaller_end(frame.shape, corners)
    if region:
        merged = region.merge(frame.shape, origins, people(session, region.crop(frame)))
        if _matched(merged, marks, aspect) == len(marks):
            origins[:] = merged
            return region


def _restore_width(found, dx, w):
    scale, offset = np.array([1 - 2 * dx / w, 1]), np.array([dx / w, 0])
    for p in found:
        p.foot = p.foot * scale + offset
        p.box = (p.box.reshape(2, 2) * scale + offset).ravel()
        p.wrists = [(xy * scale + offset).round(5).tolist() for xy in p.wrists]


def track(
    path: str,
    at: float,
    corners: list,
    players: list,
    progress: Callable[[float], None],
    wrists: list | None = None,
    support: list | None = None,
    projections: list | None = None,
    motion: list | None = None,
    service_observations=None,
    scenes=None,
    screen=None,
) -> list:
    """Return named positions. Motion and support contain disjoint, anonymous tracks."""
    if len(players) not in (2, 4):
        raise ValueError("Отметь двух или четырех игроков")
    matrix = homography(corners)
    progress(0.0)
    session = model(progress)
    earlier, rows = [], []
    frames = {at: np.eye(3)} if projections is not None else None
    anonymous = _Support(len(players) // 2) if support is not None else None
    review = PairReview() if len(players) == 4 else None
    if len(players) == 2 and vision.experimental():
        review = SinglesReview()
    with _video(path) as reader:
        reference = _frame(reader, at)
        aspect = reference.shape[1] / reference.shape[0]
        origins = people(session, reference)
        detail = _pose_detail(reference, origins, corners, players, session)
        margin = 0 if detail else _pose_margin(reference, origins, players, session)
        camera = Camera(reference, origins)
        forward = [_Track(mark, at, matrix) for mark in players]
        sides = [track.side for track in forward]
        backward = [_Track(mark, at, matrix) for mark in players]
        forward_ends, backward_ends = _Ends(), _Ends()
        _associate(forward, at, origins, np.eye(3), matrix, aspect, rows, wrists, review=review)
        _associate(backward, at, origins, np.eye(3), matrix, aspect, [], None)
        reader.set(cv2.CAP_PROP_POS_FRAMES, 0)
        fps = reader.get(cv2.CAP_PROP_FPS)
        total = max(1, int(reader.get(cv2.CAP_PROP_FRAME_COUNT)))
        tick = time.monotonic()
        batch = 4 if "CUDAExecutionProvider" in session.get_providers() else 1
        with prefetch(batched(_samples(reader, fps, at), batch)) as groups:
            for group in groups:
                if time.monotonic() - tick >= 0.6:
                    progress(0.96 * min(group[0][0] / total, 1))
                    tick = time.monotonic()
                images = [frame for _, _, frame in group]
                if margin:
                    images = [image[:, margin:-margin] for image in images]
                detections = people_batch(session, images)
                if detail:
                    close = people_batch(session, [detail.crop(image) for image in images])
                    detections = [
                        detail.merge(reference.shape, found, extra)
                        for found, extra in zip(detections, close, strict=True)
                    ]
                if margin:
                    for found in detections:
                        _restore_width(found, margin, reference.shape[1])
                for (_, t, frame), found in zip(group, detections, strict=True):
                    if scenes is not None:
                        scenes.add(t, frame)
                    if screen is not None:
                        screen.add(t, frame)
                    alignment = camera.align(frame, found)
                    if frames is not None and alignment is not None:
                        frames[t] = alignment
                    if service_observations is not None and alignment is not None:
                        service_observations.add(t, frame, found, matrix @ alignment)
                    if t < at:
                        earlier.append((t, found, alignment))
                    else:
                        _associate(
                            forward,
                            t,
                            found,
                            alignment,
                            matrix,
                            aspect,
                            rows,
                            wrists,
                            forward_ends,
                            anonymous,
                            review,
                        )
    for i, sample in enumerate(reversed(earlier)):
        if time.monotonic() - tick >= 0.6:
            progress(0.96 + 0.04 * i / len(earlier))
            tick = time.monotonic()
        _associate(backward, *sample, matrix, aspect, rows, wrists, backward_ends, anonymous, review)
    for data in (rows, wrists, anonymous.rows if anonymous else None):
        if data is not None:
            forward_ends.discard_transitions(data, at)
            backward_ends.discard_transitions(data, at)
            data.sort(key=lambda row: row[0])
    if anonymous is not None:
        support.extend(anonymous.confirmed())
    if motion is not None:
        motion.extend(_anonymous_motion(rows, support or []))
    _filter_identities(rows, wrists, sides, at, forward_ends.changes + backward_ends.changes)
    # Corrections apply to named tracks and hands only. Preserve anonymous
    # movements and their sampling cadence for rally detection.
    if review is not None:
        review.apply(rows, wrists, sides, at, aspect)
    if projections is not None:
        projections.extend(_court_frames(matrix, frames, rows))
    progress(1.0)
    return rows
