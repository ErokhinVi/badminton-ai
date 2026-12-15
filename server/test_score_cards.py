"""Only award a final point once the visible scoreboard has settled."""

from types import SimpleNamespace

import numpy as np
import pytest

from server.score_cards import ScoreCards, _settled_change


def decide(after, expected=None, step=0.2):
    digits = np.eye(9, dtype=np.float32)
    last = SimpleNamespace(t=2, end=5)
    times = np.r_[np.arange(6) * 0.2 + 1.5, 6 + np.arange(len(after)) * step]
    cards = digits[np.asarray([(1, 2)] * 6 + after)]
    return _settled_change(times, cards, last, expected)


@pytest.mark.parametrize("side", [False, True])
def test_one_digit_settles_after_rotation_or_hand_obstruction(side):
    new = (1, 3) if side else (3, 2)
    assert decide([new] * 6 + [(1, 2)] + [new] * 6, side) is side
    assert decide([(1, 2)] * 6 + [(4, 7)] + [new] * 5, side) is side
    assert decide([new] * 6, None) is None
    assert decide([new] * 6, not side) is None


@pytest.mark.parametrize(
    "frames",
    [
        [(1, 3)] * 8 + [(1, 2)] * 2,
        [(1, 3)] * 8 + [(1, 2)] + [(1, 3)] * 3,
        [(3, 4)] * 9,
        [(3, 2)] * 6 + [(1, 3)] * 5,
        [(1, 3)] * 3,
    ],
)
def test_do_not_award_a_point_when_the_cards_revert_or_disagree(frames):
    assert decide(frames, True) is None


def test_repeated_frames_of_a_single_flash_do_not_count():
    assert decide([(1, 3)] * 10, True, step=0.025) is None
    assert decide([(1, i) for i in range(3, 9)]) is None


def test_disputed_server_does_not_determine_orientation():
    digits = np.eye(8, dtype=np.float32)
    cards = ScoreCards()
    services = [
        SimpleNamespace(t=3 + i * 8, end=6 + i * 8, source="service", home=True, near=True, disputed=False)
        for i in range(2)
    ]
    for i, t in enumerate((3, 11, 16)):
        cards.posts[0].extend((t + j * 0.2, digits[[1, i]]) for j in range(6))
    assert cards.read(services)[1] is True
    services[1].disputed = True
    assert cards.read(services) == (None, None)
