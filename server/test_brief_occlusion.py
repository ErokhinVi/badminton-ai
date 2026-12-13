"""Short occlusions after a verified kit change. No footage or model required."""

import numpy as np
import pytest

from server import players
from server.player_model.pose import Person


def observed(x, shoes, sole):
    foot = np.array([x, 0.4])
    box = np.array([x - 0.05, 0.1, x + 0.05, 0.4])
    kit = np.full(3, 0.5)
    person = Person(foot, box, kit, [], 0.9, shoes, sole)
    return players._Observation(person, foot, foot, person.height)


def tracked(last, x, shoes, sole):
    obs = observed(x, shoes, sole)
    track = players._Track(obs.position, last, np.eye(3))
    track.update(last, obs)
    track.pattern_anchor = sole
    return track


@pytest.mark.parametrize("direction", [1, -1])
def test_stale_teammate_cannot_take_a_nearby_continuing_track(direction):
    lost = tracked(5 - direction * 1.4, 0.62, 0.50, 0.18)
    recent = tracked(5 - direction * 0.13, 0.30, 0.70, 0.02)
    tracks = [lost, recent][::direction]
    # Only one athlete visible. The footwear measurement fits both equally.
    target = observed(0.39, 0.60, 0.10)
    rows = []
    players._associate(tracks, 5, [target.person], np.eye(3), np.eye(3), 1, rows, None)
    assert len(rows) == 1 and tracks[rows[0][1]] is recent


def test_brief_overlap_does_not_jump_to_a_better_looking_distant_foot():
    track = tracked(0, 0.3, 0.7, 0.02)
    close = observed(0.31, 0.53, 0.12)
    far = observed(0.44, 0.70, 0.02)
    assert track.cost(0.4, close, 1) < track.cost(0.4, far, 1)


def test_normal_steps_and_long_breaks_keep_the_original_matching_cost():
    track = tracked(0, 0.3, 0.7, 0.02)
    target = observed(0.44, 0.70, 0.02)
    for t in (0.13, 3.0, 30):
        track.pattern_anchor = None
        before = track.cost(t, target, 1)
        track.pattern_anchor = target.person.sole
        assert track.cost(t, target, 1) == pytest.approx(before)
