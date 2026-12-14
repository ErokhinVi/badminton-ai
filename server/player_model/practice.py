"""Identify close-up, single-player overhead practice without inventing a court.

All measurements here stay in the camera plane. They describe the visible
movement of the wrists relative to shoulders and hips, never a shuttle
contact, speed, point, or distance in metres.
"""

import itertools
from bisect import bisect_left, bisect_right
from math import isfinite

import cv2
import numpy as np

from ..video import open_video
from .pose import infer_pose, model


def foreground(session, image):
    boxes, poses, _, x, y, size = infer_pose(session, image)
    found = []
    for box, joints in zip(boxes[0], poses[0]):
        if box[4] < 0.55:
            continue
        height = (box[3] - box[1]) / size[1]
        if height < 0.27:
            continue
        coords = (joints[:, :2] - [x, y]) / size
        center = coords[[5, 6, 11, 12]].mean(axis=0)
        if not (0.15 < center[0] < 0.85 and 0.18 < center[1] < 0.87):
            continue
        marks = {}
        for name, i in (
            ("head", 0),
            ("ls", 5),
            ("rs", 6),
            ("le", 7),
            ("re", 8),
            ("lw", 9),
            ("rw", 10),
            ("lh", 11),
            ("rh", 12),
        ):
            if joints[i, 2] >= 0.55 and np.all((0 <= coords[i]) & (coords[i] <= 1)):
                marks[name] = coords[i].round(5).tolist()
        if all(k in marks for k in ("ls", "rs", "lh", "rh")):
            found.append((height, marks))
    found.sort(key=lambda r: r[0], reverse=True)
    if not found or found[0][0] < 0.37 or (len(found) > 1 and found[1][0] > found[0][0] * 0.63):
        return None
    return found[0][1]


def measure(path, progress):
    reader = open_video(path)
    try:
        fps = reader.get(cv2.CAP_PROP_FPS)
        total = reader.get(cv2.CAP_PROP_FRAME_COUNT)
        if not isfinite(fps) or not 19 <= fps <= 121 or not isfinite(total) or total < 1:
            return []
        step = max(1, round(fps / 30))
        session = None
        result = []
        for i in range(round(total)):
            if not reader.grab():
                break
            if i % step:
                continue
            if not i % (step * 15):
                progress(i / total)
            ok, image = reader.retrieve()
            if not ok:
                continue
            if session is None:
                if cv2.resize(image, (80, 120)).std() < 5:
                    if i >= fps * 2.5:
                        return []
                    continue
                session = model(progress)
            markers = foreground(session, image)
            if markers:
                result.append([round(i / fps, 5), markers])
            if i >= fps * 2.5 and len(result) < 0.18 * i / step:
                return []
        return result
    finally:
        reader.release()


def _repetitions(rows, arm):
    """Only keep continuous high-to-low swings, with a raised elbow in preparation."""

    other = "l" if arm == "r" else "r"
    frames = []
    elbow = []
    for t, marks in rows:
        center = [round((marks["ls"][j] + marks["rs"][j]) / 2, 5) for j in (0, 1)]
        hip = round((marks["lh"][1] + marks["rh"][1]) / 2, 5)
        height = hip - center[1]
        if height < 0.073:
            continue
        frames.append([t, marks.get(arm + "w"), marks.get(other + "w"), center, hip])
        elbow.append((center[1] - marks[arm + "e"][1]) / height if arm + "e" in marks else -2.0)
    times = [f[0] for f in frames]

    def high(i, j=1):
        center, hip = frames[i][3:]
        p = frames[i][j]
        return (center[1] - p[1]) / (hip - center[1]) if p else float("nan")

    def span(t0, t1):
        return range(bisect_left(times, t0), bisect_right(times, t1))

    out = []
    for i, t in enumerate(times):
        if out and t - out[-1]["peak"] < 0.8:
            continue
        if not high(i) > 0.65:
            continue
        pre = span(t - 0.24, t - 0.02)
        drop = span(t + 0.06, t + 0.31)
        if len(pre) < 3 or len(drop) < 3:
            continue
        if any(high(k) > high(i) for k in span(t - 0.16, t + 0.12)):
            continue
        if not any(0.1 < high(k) < high(i) - 0.12 and elbow[k] > 0.04 for k in pre):
            continue
        if not any(high(k) < -0.9 and elbow[k] < -0.21 for k in drop):
            continue
        track = [k for k in span(t - 0.17, t + 0.29) if frames[k][1]]
        if any(
            times[b] - times[a] > 0.105 or abs(frames[b][3][0] - frames[a][3][0]) > 0.14
            for a, b in itertools.pairwise(track)
        ):
            continue
        if times[track[0]] > t - 0.09 or times[track[-1]] < t + 0.16:
            continue
        # The free wrist has to remain high through the acceleration phase.
        # A missing joint or the aiming pose alone is not evidence.
        prep = max(
            (k for k in pre if times[k] <= t - 0.055 and high(k) > 0.1 and elbow[k] > 0.04), default=None
        )
        if prep is None or t - times[prep] > 0.14:
            continue
        free = span(times[prep], t + 0.14)
        held = len(free) >= 4 and all(high(k, 2) > 0.23 for k in free)
        finish = min((k for k in span(t + 0.1, t + 0.55) if frames[k][1]), key=high)
        out.append({"peak": t, "prep": times[prep], "freeHigh": held, "bottom": times[finish], "reset": None})
    for j, row in enumerate(out):
        peak = row["peak"]
        prev = out[j - 1]["peak"] if j else None
        after = out[j + 1]["peak"] if j + 1 < len(out) else None
        row["start"] = round(max(0, peak - 1.85, (prev + peak) / 2 if prev is not None else 0), 5)
        row["end"] = round(min(peak + 2.85, (peak + after) / 2 if after else peak + 2.85), 5)
        # Measure the first sustained return to chest level. A cut, loss of
        # tracking or the end of the recording is not a slow recovery.
        start = bisect_left(times, row["bottom"])
        for k in range(start + 1, len(times) - 2):
            if times[k + 2] > row["end"] or times[k] - times[k - 1] > 0.10 or not frames[k][1]:
                break
            if times[k + 2] - times[k] < 0.12 and all(high(n) >= -0.35 for n in range(k, k + 3)):
                row["reset"] = times[k]
                break
    return {"arm": arm, "frames": frames, "repeats": out}


def segment(rows, duration):
    if len(rows) < 20:
        return None
    trials = [_repetitions(rows, hand) for hand in ("l", "r")]
    pick = max(trials, key=lambda item: len(item["repeats"]))
    if len(pick["repeats"]) < 2 or all(t["repeats"] for t in trials):
        return None
    for row in pick["repeats"]:
        row["end"] = min(row["end"], duration)
        if row["bottom"] >= row["end"]:
            return None
    return pick
