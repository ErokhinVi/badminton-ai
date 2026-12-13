"""Only tracked clothing, shoe colour and motion. No biometric matching."""

import numpy as np
import pytest

from server import players
from server.player_model.pose import Person, _dark_fraction

BLUE = np.array([0.75, 0.1, 0.12])
GREEN = np.array([0.1, 0.7, 0.14])
WHITE = np.array([0.8, 0.8, 0.8])
RED = np.array([0.07, 0.12, 0.75])


def athlete(x, y, shirt, light=False, height=0.25, cropped=False):
    foot = np.array([x, y])
    box = np.array([x - 0.04, y - height, x + 0.04, y])
    p = Person(
        foot, box, shirt, [], 0.88, 0.7 if light else 0.39, None if cropped else (0.02 if light else 0.28)
    )
    return players._Observation(p, foot, foot, height)


def setup_match():
    matrix = np.eye(3)
    initial = [
        athlete(0.6, 0.68, WHITE, True),
        athlete(0.3, 0.2, BLUE),
        athlete(0.4, 0.69, RED),
        athlete(0.6, 0.2, GREEN, True),
    ]
    tracks = [players._Track(o.position, 0, matrix) for o in initial]
    for i in range(40):
        for track, obs in zip(tracks, initial):
            track.update(i * 0.13, obs)
    ends = players._Ends()
    assert not ends.changes
    for p in tracks:
        p.side *= -1
        p.last = -np.inf
    ends.changes.append(20.0)
    return tracks, ends


def after_change(
    tracks,
    ends,
    *,
    count=15,
    start=25,
    uncertain=False,
    crowded=False,
    same_top=True,
    cropped=False,
    height=0.25,
):
    observations = [
        athlete(0.6, 0.76, GREEN, True),
        athlete(0.75, 0.28, RED, uncertain),
        athlete(0.4, 0.27, RED if same_top else BLUE, True, height, cropped),
        athlete(0.3, 0.68, BLUE),
    ]
    if crowded:
        observations.append(athlete(0.45, 0.25, RED, True))
    found = [q.person for q in observations]
    rows = []
    for i in range(count):
        players._associate(
            tracks,
            start + i * 0.13,
            found if i % 2 else found[::-1],
            np.eye(3),
            np.eye(3),
            1.78,
            rows,
            [],
            ends,
        )
    return rows


def test_change_of_top_matches_both_shoe_patterns_after_change_of_ends():
    tracks, ends = setup_match()
    after_change(tracks, ends, count=5)
    np.testing.assert_array_equal(tracks[0].initial.shirt, WHITE)
    rows = after_change(tracks, ends, start=25.65)
    np.testing.assert_array_equal(tracks[0].initial.shirt, RED)
    assert {r[1]: r[2] for r in rows[-4:]} == {0: 0.4, 1: 0.3, 2: 0.75, 3: 0.6}
    assert ends.changes == [20.0]


@pytest.mark.parametrize(
    "options",
    [
        {"uncertain": True},
        {"crowded": True},
        {"cropped": True},
        {"height": 0.37},
        {"same_top": False},
        {"start": 130},
    ],
)
def test_no_jersey_update_without_joint_evidence(options):
    tracks, ends = setup_match()
    after_change(tracks, ends, **options)
    np.testing.assert_array_equal(tracks[0].initial.shirt, WHITE)


def test_no_jersey_update_without_verified_change_or_with_short_history():
    tracks, ends = setup_match()
    ends.changes.clear()
    after_change(tracks, ends)
    np.testing.assert_array_equal(tracks[0].initial.shirt, WHITE)
    tracks, ends = setup_match()
    tracks[0].footwear.clear()
    after_change(tracks, ends)
    np.testing.assert_array_equal(tracks[0].initial.shirt, WHITE)


def test_shoe_patch_rejects_crops_and_uses_original_resolution():
    image = np.full((120, 180, 3), (30, 40, 162), np.uint8)
    image[52:72, 32:50] = 17
    image[52:72, 72:90] = 242
    assert _dark_fraction(image, np.array([[40.0, 60.0], [80.0, 60.0]]), 80) == pytest.approx(0.5)
    assert _dark_fraction(image, np.array([[0.0, 60.0]]), 80) is None
    assert _dark_fraction(image, np.array([[42.0, 119.0]]), 80) is None
    assert _dark_fraction(image, np.empty((0, 2)), 80) is None
