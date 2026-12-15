"""Two shuttles in the same picture should not form a single flight."""

import pytest

from server.shuttle import WIDTH, Peak, _flights


@pytest.fixture(autouse=True)
def experimental_vision(monkeypatch):
    monkeypatch.setenv("BADMINTON_EXPERIMENTAL_VISION", "1")


def hall(mirror=False, offset=0, center=0.24, motion=True):
    def x(v):
        return 1 - v if mirror else v

    court = [(x(0.08), 0.31), (x(0.42), 0.34), (x(1.09), 0.96), (x(0.41), 0.79)]
    poses = [
        (i / 10, j, x(px), 0.72, 0.5, end, 0.9)
        for i in range(10)
        for j, (px, end) in enumerate(((center, 0.2), (center + 0.04, 0.3), (0.50, 0.6), (0.78, 0.89)))
    ]
    stamps = [i / 30 for i in range(30)]
    front = [Peak(i + offset, round(x(0.40 - i * 0.012) * WIDTH), 94 + i, 0.74, motion) for i in range(16)]
    back = [Peak(i, round(x(0.953 - i * 0.013) * WIDTH), 68 + i * 4, 0.97, True) for i in range(16)]
    return court, poses, stamps, front, back


def choose(hall, skip_front=False):
    court, poses, stamps, front, back = hall
    frames = [[] for t in stamps]
    for p in back if skip_front else back + front:
        frames[p.frame].append(p)
    evidence = []
    fragments = []
    result = _flights(frames, stamps, court, poses, fragments=fragments, evidence=evidence)
    xs = {round(x * WIDTH - 0.5) for t, x, y, q in result}
    return xs, evidence, fragments


@pytest.mark.parametrize("mirror", [False, True])
def test_stronger_second_shuttle_cannot_steal_a_flight(mirror):
    record = hall(mirror)
    front, back = record[-2:]
    xs, alternatives, fragments = choose(record)
    assert xs == {p.x for p in front}
    assert alternatives
    observed = [leg.points for leg in alternatives] + [points for _, _, points in fragments]
    assert all(round(x * WIDTH - 0.5) in xs for leg in observed for t, x, y, q in leg)
    assert choose(record, True)[0] == {p.x for p in back}


@pytest.mark.parametrize("options", [{"offset": 14}, {"motion": False}, {"center": 0.62}])
def test_no_competition_without_concurrent_motion_and_separate_teams(options):
    record = hall(**options)
    assert {p.x for p in record[-1]} <= choose(record)[0]


def test_frontal_camera_does_not_assume_left_or_right_marks_the_near_team():
    original = hall()
    court = [(0.1, 0.2), (0.9, 0.2), (1, 1), (0, 1)]
    assert choose((court, *original[1:]))[0] == {p.x for p in original[-1]}
