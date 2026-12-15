"""A change in appearance or stance alone must not create a service or side switch."""

from copy import deepcopy
from types import SimpleNamespace

import pytest

from server import scoring, singles, vision
from server.player_model.singles import SinglesReview


def pair(t, near=0.54, far=0.34):
    return [[t, 0, 0.53, 0.80, near, 0.80, 0.92], [t, 1, 0.43, 0.48, far, 0.31, 0.89]]


def rally(t):
    return {"start": t, "end": t + 2.0, "game": 1, "win": None, "serve": None, "mine": None, "hits": 1}


@pytest.mark.parametrize("mirror", [False, True])
def test_wide_receiver_closer_to_the_short_line_is_not_the_server(mirror):
    people = []
    for j in range(50):
        near, far = (0.46, 0.65) if mirror else (0.54, 0.35)
        people.extend(pair(j / 10, near, far))
    report = {"rallies": [rally(1)], "players": people, "me": 0, "visionProfile": vision.PROFILE}
    scoring.apply_estimates(report)
    row = report["rallies"][0]
    assert row["serve"] is True and row["mine"] is True
    scoring.select_player(report, 1, None)
    assert row["serve"] is False and row["mine"] is False


def test_a_moving_receiver_or_a_stance_across_a_cut_is_insufficient():
    people = [p for j in range(10) for p in pair(j / 10)]
    assert singles.setup(rally(1), singles.stances(people), 0, {})
    assert not singles.setup(rally(1), singles.stances(people), 0, {"sceneCuts": [0.95]})
    for j, p in enumerate(people[1::2]):
        p[5] += 0.025 * j
    assert not singles.stances(people)


def test_returning_a_shuttle_from_the_corner_does_not_count_as_a_serve():
    people = [p for j in range(12) for p in pair(j / 10, 0.96, 0.72)]
    assert singles.retrieving(rally(1), people)
    assert not singles.retrieving(dict(rally(1), hits=5), people)
    assert not singles.retrieving(rally(1), pair(0.96, 0.96, 0.72))
    assert not singles.retrieving(rally(1), pair(0.09) + pair(0.2) + people[6:])


def recovered(swap=True, spare=False, ambiguous=False, brief=False, similar=False):
    bank = SinglesReview()
    colors = [(0.2, 0.3, 0.85), (0.84, 0.72, 0.69) if not similar else (0.22, 0.32, 0.82)]
    people = []
    wrists = []

    def add(t, near, owner, anonymous):
        y = 0.72 if near else 0.24
        label = -1 if anonymous else int(near)
        p = [t, label, 0.48, y, 0.49, y, 0.91]
        person = SimpleNamespace(
            shirt=colors[owner], shoes=0.6, sole=0.3, height=0.19, wrists=[(0.3, y - 0.1)]
        )
        bank.add(p, SimpleNamespace(person=person, stature=0.19, court=(0.5, y)))
        if not anonymous:
            people.append(p)
            wrists.append([t, label, 0.3, y - 0.1])

    for j in range(20):
        for near in (False, True):
            add(j / 10, near, int(near), False)
    for j in range(4 if brief else 20):
        for near in (False, True):
            add(18 + j / 10, near, int(near != swap), spare and near)
            if ambiguous and near:
                add(18 + j / 10, near, 0, True)
    old = deepcopy(people)
    bank.apply(people, wrists, [-1, 1], 1.0, 16 / 9)
    assert [(p[0], p[1]) for p in people] == [(p[0], p[1]) for p in wrists]
    return people, old


def test_singles_shirts_and_wrists_change_ends_together():
    actual, old = recovered()
    assert len(actual) == len(old)
    assert all((p[5] > 0.5) == ((p[1] == 1) != (p[0] > 10)) for p in actual)


def test_unique_pose_is_restored_only_between_two_continuous_observations():
    actual, old = recovered(spare=True)
    assert len(actual) == len(old) + 18
    assert all(p[1] == 0 for p in actual if p[0] > 10 and p[5] > 0.5)
    assert len({(p[0], p[1]) for p in actual}) == len(actual)


@pytest.mark.parametrize(
    "kwargs", [{"swap": False}, {"brief": True}, {"similar": True}, {"spare": True, "ambiguous": True}]
)
def test_no_change_on_weak_contradictory_or_missing_pair_evidence(kwargs):
    actual, old = recovered(**kwargs)
    assert actual == old
