"""Synthetic doubles. Only relative appearance in the current clip is meaningful."""

from types import SimpleNamespace

import pytest

from server.player_model.pairs import PairReview


class Court:
    def __init__(self, team=(0, 1), mirror=False):
        self.pair = team
        self.other = tuple(i for i in range(4) if i not in team)
        self.sides = [1 if i in team else -1 for i in range(4)]
        self.reverse = mirror
        self.rows = []
        self.hands = []
        self.review = PairReview()

    def add(self, t, i, x, y, dark, shirt=0.18, confidence=0.8):
        if self.reverse:
            x = 1 - x
        row = [t, i, x, y, x, y, confidence]
        hand = [x, y - 0.05]
        person = SimpleNamespace(
            shirt=(shirt, shirt, shirt),
            sole=dark,
            shoes=None if dark is None else 1 - dark,
            height=0.22,
            wrists=[hand],
        )
        self.review.add(row, SimpleNamespace(person=person, stature=0.1, court=(x, y)))
        if i >= 0:
            self.rows.append(row)
            self.hands.append([t, i, *hand])

    def mark(self, light=0.08, dark=0.72, shirt=0.18):
        for k in range(41):
            self.add(10 + k / 10, self.pair[0], 0.25, 0.78, light)
            self.add(10 + k / 10, self.pair[1], 0.75, 0.74, dark, shirt)

    def finish(self, wrists=True):
        self.rows.sort(key=lambda p: p[0])
        self.hands.sort(key=lambda p: p[0])
        self.review.apply(self.rows, self.hands if wrists else None, self.sides, 12, 16 / 9)
        assert len({(t, i) for t, i, *_ in self.rows}) == len(self.rows)
        assert self.rows == sorted(self.rows, key=lambda p: p[0])
        if wrists:
            assert self.hands == sorted(self.hands, key=lambda p: p[0])
            assert {(t, i, x, y - 0.05) for t, i, x, y, *_ in self.rows} == {tuple(p) for p in self.hands}
        return {(t, i): x for t, i, x, *_ in self.rows}


@pytest.mark.parametrize("team", [(0, 1), (3, 2), (2, 0)])
@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("earlier", [False, True])
def test_recover_partner_across_end_change(team, reverse, earlier):
    c = Court(team, reverse)
    c.mark()
    start = 1 if earlier else 20
    # A glossy far end changes both tones. The two measured tracks stay continuous.
    for k in range(52):
        t = start + k / 10
        c.add(t, team[1], 0.25, 0.23, 0.02)
        if not 19 <= k <= 23:
            c.add(t, team[0], 0.75, 0.26, 0.38)
        c.add(t, c.other[0], 0.44, 0.77, 0.1)
        c.add(t, c.other[1], 0.56, 0.74, 0.1)
    result = c.finish()
    expected = 0.75 if reverse else 0.25
    assert result[12, team[0]] == expected
    for k in range(52):
        t = start + k / 10
        assert result[t, team[0]] == expected
        assert ((t, team[1]) in result) == (not 19 <= k <= 23)
        assert result[t, c.other[0]] == pytest.approx(0.56 if reverse else 0.44)


@pytest.mark.parametrize(
    "case",
    ["no_tone", "same_shoes", "different_kit", "single", "separate", "weak", "different_shirts", "outlier"],
)
def test_no_name_change_on_ambiguous_evidence(case):
    c = Court()
    if case == "no_tone":
        c.mark(None, None)
    elif case == "same_shoes":
        c.mark(0.12, 0.22)
    elif case == "different_kit":
        c.mark(shirt=0.8)
    else:
        c.mark()
    for k in range(50):
        t = 20 + k / 10
        change = case != "outlier" or k == 22
        c.add(t, 0, 0.25, 0.25, 0.64 if change else 0.05)
        if case != "single":
            c.add(
                t,
                1,
                0.75,
                0.73 if case == "separate" else 0.25,
                0.05 if change else 0.64,
                shirt=0.75 if case == "different_shirts" else 0.18,
                confidence=0.3 if case == "weak" else 0.85,
            )
    initial = {(t, i): x for t, i, x, *_ in c.rows}
    assert c.finish() == initial


@pytest.mark.parametrize(
    "cause",
    [
        "good",
        "no_hands",
        "short",
        "crowded",
        "conflict",
        "same",
        "no_opponent",
        "weak",
        "cross_net",
        "bystander",
        "jump",
    ],
)
def test_only_unique_sustained_measurements_can_fill_a_missing_slot(cause):
    c = Court()
    c.mark()
    for k in range(2 if cause == "short" else 6):
        t = 19 + k * 0.125
        c.add(t, 0, 0.3, 0.74, 0.05)
        if cause != "no_opponent":
            c.add(t, 2, 0.22, 0.21, 0.08)
        if cause == "conflict":
            c.add(t, 3, 0.6, 0.77, 0.5)
        if cause == "crowded":
            c.add(t, -1, 0.1, 0.76, 0.5)
        c.add(
            t,
            -1,
            0.42 if cause == "jump" and k % 2 else 0.75,
            0.25 if cause == "cross_net" else 0.71,
            0.07 if cause == "same" else 0.71,
            shirt=0.8 if cause == "bystander" else 0.18,
            confidence=0.25 if cause == "weak" else 0.87,
        )
    result = c.finish(wrists=cause != "no_hands")
    restored = [x for (t, i), x in result.items() if i == 1 and t >= 19]
    assert restored == ([0.75] * 6 if cause in ("good", "no_hands") else [])
