"""Recognize a changed shirt only for a pair returning after a verified swap."""

from collections import deque
from dataclasses import replace

import numpy as np


class KitChange:
    """Compare two sets of footwear over time, conditioned on an established opposite pair.

    Restrict this fallback to the case where a single change of top made the two
    jerseys indistinguishable. A single returning player is never sufficient.
    """

    def __init__(self):
        self.change = None
        self.signatures = {}
        self.samples = {}

    def check(self, tracks, t, observations, change):
        if len(tracks) != 4 or abs(t - change) > 90:
            return
        if self.change != change:
            self.signatures.clear()
            self.samples.clear()
            self.change = change
        for side in (-1, 1):
            team = [p for p in tracks if p.side == side]
            if len(team) != 2 or any(p.initial is None or len(p.footwear) < 30 for p in team):
                continue
            if all(abs(t - p.last) < 3 for p in team):
                continue
            if any(abs(t - p.last) >= 0.4 for p in tracks if p.side != side):
                continue
            group = [
                q
                for q in observations
                if (q.court[1] - 0.5) * side > 0.045
                and 0 < q.court[0] < 1
                and 0 < q.court[1] < 1
                and q.person.score >= 0.45
            ]
            if len(group) != 2 or any(q.person.sole is None or q.person.shoes is None for q in group):
                continue
            if side not in self.signatures:
                history = [(p, np.median(p.footwear, axis=0)) for p in team]
                self.signatures[side] = sorted(history, key=lambda item: item[1][1])
            references = self.signatures[side]
            light, dark = sorted(group, key=lambda q: q.person.sole)
            if not self._distinct(references, light, dark):
                continue
            if any(
                abs(t - p.last) < 0.35 and np.linalg.norm(q.position - p.position) > 0.55 * p.height
                for (p, _), q in zip(references, (light, dark))
            ):
                continue
            run = self.samples.setdefault(side, deque(maxlen=12))
            if run and abs(t - run[-1][0]) > 1.2:
                run.clear()
            run.append((t, light, dark))
            if len(run) < 9 or abs(run[0][0] - t) < 1:
                continue
            self._confirm(references, run)

    @staticmethod
    def _distinct(references, light, dark):
        (first, ref_a), (second, ref_b) = references
        if ref_b[1] - ref_a[1] < 0.13 or ref_a[0] - ref_b[0] < 0.10:
            return False
        a, b = light.person, dark.person
        if b.sole - a.sole < 0.09 or a.shoes - b.shoes < 0.04 or a.sole > 0.13 or b.sole < 0.1:
            return False
        colors = np.linalg.norm(a.shirt - first.shirt), np.linalg.norm(b.shirt - second.shirt)
        return (
            min(colors) <= 0.35
            and max(colors) >= 0.48
            and abs(light.stature / ref_a[2] - 1) <= 0.34
            and abs(dark.stature / ref_b[2] - 1) <= 0.34
        )

    @staticmethod
    def _confirm(references, run):
        # Use a median across many frames to avoid adapting to a raised wrist,
        # partially hidden player, or a single high-contrast frame.
        anchors = []
        for col, (_, ref) in enumerate(references, 1):
            obs = [s[col] for s in run]
            colors = np.array([p.person.shirt for p in obs])
            shirt = np.median(colors, axis=0)
            stature = np.median([p.stature for p in obs])
            if np.median(np.linalg.norm(colors - shirt, axis=1)) > 0.15 or abs(stature / ref[2] - 1) > 0.22:
                return
            shoes = np.median([p.person.shoes for p in obs])
            sole = np.median([p.person.sole for p in obs])
            anchors.append((shirt, stature, shoes, sole))
        if np.linalg.norm(anchors[0][0] - anchors[1][0]) > 0.27:
            return
        for (track, _), (shirt, stature, shoes, sole) in zip(references, anchors):
            # Keep the original marker immutable for tracking the other direction.
            track.initial = replace(track.initial, shirt=shirt, shoes=shoes, sole=sole)
            track.shirt, track.stature, track.shoes, track.pattern_anchor = shirt, stature, shoes, sole
            if abs(track.last - run[-1][0]) >= 3:
                track.last = -np.inf
                track.velocity[:] = 0
        run.clear()
