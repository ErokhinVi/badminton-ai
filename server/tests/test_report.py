"""Отчет матча: мы/они по сторонам, геймы и счет, статистика, зоны, выводы без выдумок."""
from __future__ import annotations

import math

import numpy as np
import pytest

from bai import schemas
from bai.pipeline import report as rep
from bai.pipeline.camera import CameraSegment, CameraTrack
from bai.pipeline.rallies import RallyRaw, ShotRaw

FPS = 5.0
SETUP = schemas.SetupIn(format="doubles", me=(0.7, 0.8), partner=(0.6, 0.7),
                        court=[(0.9, 1.1), (1.3, 0.7), (0.2, 0.45), (-0.1, 0.6)])


class Tracks:
    """Треки как у tracking.Tracks: pos уже развернуты так, что мы на x < 6.7."""

    def __init__(self, duration: float, our_end=1, pos: dict | None = None):
        self.times = np.arange(0, duration, 1 / FPS)
        T = len(self.times)
        oe = our_end(self.times) if callable(our_end) else np.full(T, our_end)
        self.our_end = np.asarray(oe, int)
        self.pos = {p: np.full((T, 2), np.nan) for p in ("me", "partner", "opp1", "opp2")}
        for p, fn in (pos or {}).items():
            for k, t in enumerate(self.times):
                xy = fn(t)
                if xy is not None:
                    self.pos[p][k] = xy
        self.img = {p: np.full((T, 17, 3), np.nan, np.float32) for p in self.pos}
        self.near_end = 1


def cam(duration: float, skipped=()) -> CameraTrack:
    """Камера пригодна все время, кроме кусков skipped [(t0, t1, reason)]."""
    H = np.eye(3)
    segs, t = [], 0.0
    for a, b, reason in sorted(skipped):
        if a > t:
            segs.append(CameraSegment(t, a, H, True, None, 0.8, (t + a) / 2))
        segs.append(CameraSegment(a, b, None, False, reason, 0.0, (a + b) / 2))
        t = b
    if t < duration:
        segs.append(CameraSegment(t, duration, H, True, None, 0.8, (t + duration) / 2))
    return CameraTrack(segs)


def rally(t0, n_shots=3, first="low", landing=None, end="unknown", win=None, conf=0.7, hitters=None, track=None):
    """Розыгрыш: удары по очереди с половины first, бьющие по умолчанию me / opp1 (low / high)."""
    shots = []
    half = first
    for i in range(n_shots):
        hitter = (hitters[i] if hitters else ("me" if half == "low" else "opp1"))
        at = (4.0, 2.0) if half == "low" else (10.0, 4.0)
        shots.append(ShotRaw(t0 + i * 1.0, half, hitter, at))
        half = "high" if half == "low" else "low"
    t1 = t0 + max(1, n_shots) * 1.0 + 0.5
    return RallyRaw(t0=t0, t1=t1, shots=shots, landing=landing, end_kind=end, winner_half=win, confidence=conf,
                    server_half=shots[0].half if shots else None,
                    track=track if track is not None else [[(t0, 0.5, 0.4), (t0 + 0.1, 0.52, 0.38)]])


def build(rallies, tracks=None, duration=600.0, camera=None, fmt="doubles"):
    meta = rep.ReportMeta(duration=duration, id="m", title="Матч", date="2026-12-06", format=fmt,
                          names={"me": "Игрок A", "partner": "Игрок B", "opp1": "С1", "opp2": "С2"},
                          model_info={"shuttle": "TrackNetV3"})
    return rep.build_report(meta, rallies, tracks or Tracks(duration), camera or cam(duration), SETUP)


# --- стороны ------------------------------------------------------------------


def test_we_on_low_half_keep_coordinates():
    r = rally(10, n_shots=2, first="low", landing=(11.0, 1.0), end="in", win="high")
    out = build([r]).rallies[0]
    # последний удар с high (они), волан в поле у нас? Нет: упал на high, бил high -> так не бывает,
    # но отчет не пересчитывает исход, а только переводит половины
    assert out.winner == "them"
    assert out.server == "us"
    assert out.landing == (11.0, 1.0)
    assert [s.side for s in out.shots] == ["us", "them"]
    assert out.shots[0].at == (4.0, 2.0)
    assert out.shots[0].hitter == "me"


def test_we_on_high_half_flip_sides_and_coordinates():
    r = rally(10, n_shots=2, first="high", landing=(2.0, 1.0), end="in", win="high",
              hitters=["me", "opp1"])
    out = build([r], tracks=Tracks(600, our_end=-1)).rallies[0]
    assert out.server == "us"
    assert out.winner == "us"
    # (x, y) -> (13.4 - x, 6.1 - y): мы всегда на x < 6.7
    assert out.landing == pytest.approx((11.4, 5.1))
    assert [s.side for s in out.shots] == ["us", "them"]
    assert out.shots[0].at == pytest.approx((3.4, 2.1))  # бил с (10.0, 4.0) половины high


def test_track_is_copied_segment_by_segment():
    segs = [[(1.0, 0.1, 0.2), (1.033, 0.11, 0.21)], [(2.0, 0.5, 0.5), (2.033, 0.51, 0.49), (2.066, 0.52, 0.48)]]
    out = build([rally(1.0, track=segs)]).rallies[0]
    assert len(out.track) == 2
    assert [(p.t, p.u, p.v) for p in out.track[1]] == segs[1]


# --- геймы и счет -------------------------------------------------------------


def test_games_split_on_side_change_and_score_resets():
    # мы на low до 300 с, после паузы (смена сторон) на high
    tracks = Tracks(600, our_end=lambda t: np.where(t < 300, 1, -1))
    rs = [rally(10, win="low", end="in", landing=(10.0, 3.0)),
          rally(40, win="high", end="in", landing=(3.0, 3.0)),
          rally(70, win="low", end="in", landing=(10.0, 3.0)),
          rally(340, win="high", end="in", landing=(3.0, 3.0)),  # мы теперь high: выиграли
          rally(370, win="high", end="in", landing=(3.0, 3.0))]
    out = build(rs, tracks=tracks)
    assert [r.game for r in out.rallies] == [1, 1, 1, 2, 2]
    assert [r.score_before for r in out.rallies] == [(0, 0), (1, 0), (1, 1), (0, 0), (1, 0)]
    assert out.games == [(2, 1), (2, 0)]
    assert out.won is True


def test_unknown_winner_marks_score_approximate_and_match_result_unknown():
    rs = [rally(10, win="low", end="in", landing=(10.0, 3.0)),
          rally(40, win=None),
          rally(70, win="high", end="in", landing=(3.0, 3.0))]
    out = build(rs)
    assert [r.score_before for r in out.rallies] == [(0, 0), (1, 0), (1, 0)]
    assert [r.score_approx for r in out.rallies] == [False, False, True]
    assert out.games == [(1, 1)]
    assert out.games_approx is True
    assert out.won is None  # один неизвестный розыгрыш мог решить гейм


def test_mid_game_side_change_in_third_game_is_not_a_new_game():
    # геймы 1 и 2 по 3 розыгрыша, в третьем стороны меняются при 11 очках
    ends = []
    t, rs = 10.0, []
    plan = [(1, 3, "low"), (-1, 3, "high"), (1, 11, "low"), (-1, 3, "high")]
    for end, n, win in plan:
        for _ in range(n):
            rs.append(rally(t, win=win, end="in", landing=(10.0, 3.0) if win == "low" else (3.0, 3.0)))
            ends.append((t, end))
            t += 30
        t += 60
    ends_t = np.array([e[0] for e in ends])
    ends_v = np.array([e[1] for e in ends])

    def our_end(times):
        k = np.clip(np.searchsorted(ends_t, times, side="right") - 1, 0, len(ends_t) - 1)
        return ends_v[k]

    out = build(rs, tracks=Tracks(t + 10, our_end=our_end), duration=t + 10)
    assert [r.game for r in out.rallies] == [1] * 3 + [2] * 3 + [3] * 14
    assert out.games == [(3, 0), (3, 0), (14, 0)]


# --- статистика ---------------------------------------------------------------


def test_zones_count_only_in_with_landing_on_the_right_half():
    rs = [
        rally(10, first="high", n_shots=1, win="high", end="in", landing=(0.5, 0.5)),  # у нас сзади слева
        rally(40, first="high", n_shots=1, win="high", end="in", landing=(6.0, 5.5)),  # у нас у сетки справа
        rally(70, first="high", n_shots=1, win="high", end="out", landing=(-0.3, 3.0)),  # аут не считаем
        rally(100, first="high", n_shots=2, win="high", end="net", landing=(6.5, 3.0)),  # сетку не считаем
        rally(130, first="high", n_shots=1, win="high", end="in", landing=None),  # падения не видели
        rally(160, first="low", n_shots=1, win="low", end="in", landing=(12.9, 3.0)),  # выиграли: у них сзади
    ]
    s = build(rs).stats
    assert s.lost_zones.total == 2
    assert s.lost_zones.counts == [[0, 0, 1], [0, 0, 0], [1, 0, 0]]
    assert s.won_zones.total == 1
    assert s.won_zones.counts == [[0, 0, 0], [0, 0, 0], [0, 1, 0]]


def test_by_end_serve_and_rally_length():
    rs = [
        rally(10, n_shots=1, first="low", win="low", end="in", landing=(10.0, 3.0)),  # наша подача, наш удар в корт
        rally(40, n_shots=5, first="high", win="low", end="net", landing=(7.0, 3.0)),  # их подача, они в сетку
        rally(70, n_shots=8, first="low", win="high", end="out", landing=(-0.5, 3.0)),  # наша подача, наш аут
        rally(100, n_shots=12, first="high", win="high", end="in", landing=(1.0, 1.0)),  # их подача, их удар
        rally(130, n_shots=2, first="low", win=None),  # не ясно
        rally(160, n_shots=2, first="low", win="high", end="unknown"),  # победитель по следующей подаче
    ]
    s = build(rs).stats
    assert (s.points_won, s.points_lost) == (2, 3)
    assert s.by_end["our_winner"] == 1
    assert s.by_end["their_error_net"] == 1
    assert s.by_end["our_error_out"] == 1
    assert s.by_end["their_winner"] == 1
    assert s.by_end["unknown"] == 2
    assert s.serve == {"our_serves": 3, "won_on_our_serve": 1, "their_serves": 2, "won_on_their_serve": 1}
    assert s.rally_len_hist == [("1–3", 1, 1), ("4–6", 1, 0), ("7–10", 0, 1), ("11+", 0, 1)]


def test_formation_and_player_stats_from_positions():
    # в розыгрышах me у сетки, partner сзади (один впереди, другой сзади); me пробегает 1 м/с поперек
    def me(t):
        return (5.5, 1.0 + (t % 2.0))

    def partner(t):
        return (1.5, 3.0)

    tracks = Tracks(200, pos={"me": me, "partner": partner, "opp1": lambda t: (9.0, 2.0)})
    rs = [rally(10 + 20 * i, n_shots=3, first="low", win="low", end="in", landing=(10.0, 3.0),
                hitters=["me", "opp1", "partner"]) for i in range(6)]
    s = build(rs, tracks=tracks, duration=200).stats
    assert s.formation == {"front_back": 1.0, "side_by_side": 0.0}

    p = {x.id: x for x in s.players}
    assert set(p) == {"me", "partner", "opp1", "opp2"}
    assert p["me"].name == "Игрок A"
    assert p["me"].shots == 6 and p["partner"].shots == 6 and p["opp1"].shots == 6
    assert p["partner"].winners == 6  # последний удар partner, волан в корт у них
    assert p["me"].errors == 0
    assert p["partner"].distance_m == pytest.approx(0.0, abs=0.01)
    assert p["me"].distance_m > 5
    assert p["me"].heat.counts[0] == [p["me"].heat.counts[0][0], p["me"].heat.counts[0][1], 0]
    assert sum(p["me"].heat.counts[0]) == p["me"].heat.total  # всегда у сетки
    assert p["partner"].heat.counts[2][1] == p["partner"].heat.total  # сзади по центру
    assert p["opp2"].heat.total == 0 and p["opp2"].distance_m == 0


def test_formation_shares_add_up_to_100_percent():
    from bai.pipeline.report import _formation

    class T:
        pos = {"me": np.array([[1.0, 1.0]] * 81 + [[1.0, 1.0]] * 119), "partner": np.array([[4.0, 1.0]] * 81 + [[1.0, 4.0]] * 119)}

    f = _formation(T, np.ones(200, bool))
    js_round = lambda x: math.floor(x * 100 + 0.5)  # как Math.round во фронте
    assert js_round(f["front_back"]) + js_round(f["side_by_side"]) == 100


def test_player_errors_go_to_last_hitter():
    rs = [rally(10 + 20 * i, n_shots=2, first="high", win="high", end="net", landing=(6.4, 3.0),
                hitters=["opp1", "partner"]) for i in range(3)]
    p = {x.id: x for x in build(rs).stats.players}
    assert p["partner"].errors == 3
    assert p["me"].errors == 0


# --- пустые и скудные данные --------------------------------------------------


def test_empty_match_is_honest():
    out = build([], camera=cam(600, skipped=[(0.0, 80.0, "rotated")]))
    assert out.rallies == []
    assert out.stats is None
    assert out.insights == []
    assert out.games == []
    assert out.won is None
    assert out.coverage.total_s == 600
    assert out.coverage.analyzed_s == pytest.approx(520)
    assert [(s.t0, s.t1, s.reason) for s in out.coverage.skipped] == [(0.0, 80.0, "rotated")]
    schemas.MatchReport.model_validate(out.model_dump())


def test_no_landings_no_zones_and_no_zone_insights():
    rs = [rally(10 + 30 * i, win="high" if i % 2 else "low", end="unknown") for i in range(12)]
    out = build(rs)
    assert out.stats.lost_zones.total == 0 and out.stats.won_zones.total == 0
    assert not any(i.key in ("back-court", "front-court") for i in out.insights)
    assert out.stats.formation is None  # позиций пары нет


# --- выводы -------------------------------------------------------------------


def _lost(t, end, landing=None, n_shots=2):
    # подаем мы (low), последний удар наш при четном числе ударов не выходит, поэтому
    # последний бьющий для сетки/аута — мы: первая половина low, n_shots нечетное
    return rally(t, n_shots=n_shots, first="low", win="high", end=end, landing=landing,
                 hitters=["me", "opp1", "partner", "opp2", "me"][:n_shots])


def test_net_errors_insight_needs_enough_lost_rallies():
    few = [_lost(10 + 30 * i, "net", (6.2, 3.0), n_shots=3) for i in range(4)]
    assert not any(i.key == "net-errors" for i in build(few).insights)

    many = [_lost(10 + 30 * i, "net", (6.2, 3.0), n_shots=3) for i in range(4)]
    many += [_lost(200 + 30 * i, "in", (1.0, 3.0), n_shots=2) for i in range(4)]
    out = build(many)
    ins = {i.key: i for i in out.insights}
    assert "net-errors" in ins
    net = ins["net-errors"]
    assert net.value == "4 из 8"
    assert sorted(net.rally_ids) == [1, 2, 3, 4]
    assert net.drill and net.drill["name"] and net.drill["how"] and net.drill["minutes"] > 0
    assert net.text and net.detail


def test_back_court_insight_with_rally_ids():
    rs = [_lost(10 + 30 * i, "in", (0.8, 1.0 + i % 3)) for i in range(5)]
    rs += [_lost(200 + 30 * i, "in", (5.5, 3.0)) for i in range(3)]
    ins = {i.key: i for i in build(rs).insights}
    assert "back-court" in ins
    assert ins["back-court"].value == "5 из 8"
    assert ins["back-court"].rally_ids == [1, 2, 3, 4, 5]


def test_insights_are_limited_and_each_has_a_number_and_a_drill():
    rs = []
    t = 10.0
    for i in range(40):
        kind = i % 4
        if kind == 0:
            rs.append(_lost(t, "net", (6.3, 3.0), n_shots=3))
        elif kind == 1:
            rs.append(_lost(t, "in", (0.7, 2.0)))
        elif kind == 2:
            rs.append(rally(t, n_shots=1, first="high", win="high", end="in", landing=(0.9, 1.0)))
        else:
            rs.append(rally(t, n_shots=9, first="low", win="low", end="in", landing=(12.0, 3.0)))
        t += 25
    out = build(rs, duration=t + 10)
    assert 3 <= len(out.insights) <= 5
    for i in out.insights:
        assert any(ch.isdigit() for ch in i.value)
        assert i.drill is not None
        assert i.rally_ids
        assert all(1 <= rid <= len(rs) for rid in i.rally_ids)
    assert len({i.key for i in out.insights}) == len(out.insights)


def test_report_validates_and_keeps_meta():
    out = build([rally(10, win="low", end="in", landing=(10.0, 3.0))])
    m = schemas.MatchReport.model_validate_json(out.model_dump_json())
    assert m.names["me"] == "Игрок A"
    assert m.format == "doubles" and m.status == "ready"
    assert m.model_info["shuttle"] == "TrackNetV3"
    assert m.minutes == pytest.approx(10.0)


def test_low_confidence_winner_is_not_trusted():
    rs = [rally(10, win="low", end="in", landing=(10.0, 3.0), conf=0.9),
          rally(40, win="high", end="out", landing=(14.0, 3.0), conf=0.35),
          rally(70, win="high", end="in", landing=(3.0, 3.0), conf=0.5)]
    out = build(rs)
    assert [r.winner for r in out.rallies] == ["us", None, "them"]
    assert out.rallies[1].end_kind == "out"  # как закончился, видно, но кто выиграл — не уверены
    assert out.rallies[2].score_approx is True
    assert (out.stats.points_won, out.stats.points_lost) == (1, 1)


def test_own_errors_insight_counts_net_out_and_faults():
    rs = [_lost(10 + 30 * i, end, (6.2, 3.0) if end == "net" else (6.0, 3.0), n_shots=3)
          for i, end in enumerate(["net", "net", "fault", "fault", "fault", "out"])]
    rs[-1].landing = (14.0, 3.0)
    rs += [_lost(300 + 30 * i, "in", (1.0, 3.0), n_shots=2) for i in range(2)]
    ins = {i.key: i for i in build(rs).insights}
    assert "own-errors" in ins
    assert ins["own-errors"].value == "6 из 8"
    assert ins["own-errors"].rally_ids == [1, 2, 3, 4, 5, 6]
    assert "2 в сетку, 1 в аут, 3 нарушения" in ins["own-errors"].detail


def test_error_shares_count_only_rallies_with_known_ending():
    # 3 в сетку и 2 их удара в корт + 10 проигранных, где победитель известен, а конец не виден
    rs = [_lost(10 + 30 * i, "net", (6.2, 3.0), n_shots=3) for i in range(3)]
    rs += [_lost(200 + 30 * i, "in", (1.0, 3.0), n_shots=2) for i in range(2)]
    rs += [_lost(400 + 30 * i, "unknown", None, n_shots=3) for i in range(10)]
    ins = {i.key: i for i in build(rs).insights}
    assert ins["own-errors"].value == "3 из 5"
    assert ins["net-errors"].value == "3 из 5"
    assert "видно" in ins["own-errors"].detail
    # а если розыгрышей с видимым концом меньше пяти, выводов об ошибках нет
    few = rs[:2] + rs[3:4] + rs[5:]
    assert not {"own-errors", "net-errors"} & {i.key for i in build(few).insights}


def test_insight_text_agrees_with_number_after_iz():
    from bai.pipeline.report import _ins

    drill = {"name": "x", "how": "y", "minutes": 5}
    t = lambda v, text: _ins("k", v, text, "d", drill, [1], 1.0)[1].text
    assert t("10 из 31", "розыгрышей на своей подаче выигрываем") == "розыгрыша на своей подаче выигрываем"
    assert t("3 из 21", "проигранных очков — наш аут") == "проигранного очка — наш аут"
    assert t("3 из 11", "проигранных очков — наш аут") == "проигранных очков — наш аут"
    assert t("4 из 12", "коротких розыгрышей выигрываем") == "коротких розыгрышей выигрываем"
    assert t("1 из 21", "коротких розыгрышей выигрываем") == "короткого розыгрыша выигрываем"


def test_zone_insights_need_eight_landings():
    rs = [_lost(10 + 30 * i, "in", (0.8, 1.0 + i % 3)) for i in range(5)]
    rs += [_lost(200 + 30 * i, "in", (5.5, 3.0)) for i in range(2)]
    assert "back-court" not in {i.key for i in build(rs).insights}
