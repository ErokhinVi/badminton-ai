"""Чистка траектории волана и поиск розыгрышей на синтетических полетах."""
from __future__ import annotations

import numpy as np
import pytest

from synth_court import ASPECT, FPS, P_DEFAULT, P_SIDE, FakeCam, Scene, arc, floor_h, make_tracks, project

from bai.pipeline import rallies as R

H = floor_h(P_DEFAULT)
PLAYERS = {"me": (4.5, 2.0), "partner": (2.5, 4.0), "opp1": (9.0, 3.0), "opp2": (11.5, 1.5)}

# Точки ударов (3D) и кадры: подача me -> opp1 -> partner -> последний удар.
HIT_ME = (4.6, 2.0, 1.0)
HIT_OPP1 = (8.9, 3.0, 2.2)
HIT_PARTNER = (2.6, 4.0, 2.4)
F_SERVE, F_OPP1, F_PARTNER = 30, 53, 88


def wrists():
    return {
        "me": [(F_SERVE / FPS, HIT_ME)],
        "opp1": [(F_OPP1 / FPS, HIT_OPP1)],
        "partner": [(F_PARTNER / FPS, HIT_PARTNER)],
    }


def rally_scene(end=(10.5, 1.5, 0.0), n=300, offset=0, still_frames=45, end_frames=15, apex=0.2):
    """Розыгрыш из трех ударов. Возвращает сцену и кадр падения."""
    sc = Scene(n)
    o = offset
    sc.put3d(o + F_SERVE, arc(HIT_ME, HIT_OPP1, 1.2, F_OPP1 - F_SERVE + 1))
    sc.put3d(o + F_OPP1 + 1, arc(HIT_OPP1, HIT_PARTNER, 1.5, F_PARTNER - F_OPP1 + 1)[1:])
    f_land = o + F_PARTNER + end_frames - 1
    sc.put3d(o + F_PARTNER + 1, arc(HIT_PARTNER, end, apex, end_frames)[1:])
    sc.put3d(f_land + 1, [end] * still_frames)
    return sc, f_land


def ready_pose(tracks, t0, t1, P=P_DEFAULT):
    """Игроки в розыгрыше: левая рука с ракеткой поднята над головой (так стоят наготове) в [t0, t1]."""
    sel = (tracks.times >= t0) & (tracks.times <= t1)
    for pid, (x, y) in PLAYERS.items():
        if pid in tracks.img:
            tracks.img[pid][sel, 9, :2] = project(P, [(x, y - 0.15, 2.1)])[0]
    return tracks


def run(sc, cam=None, tracks=None, duration=None):
    cam = cam or FakeCam(H)
    tracks = tracks or make_tracks(P_DEFAULT, duration or sc.n / FPS + 1, PLAYERS, wrists())
    sh = R.clean_shuttle(sc.raw(), cam, tracks)
    return sh, R.find_rallies(sh, tracks, cam)


# --- геометрия ---------------------------------------------------------------


def test_camera_from_floor_homography_projects_points_above_floor():
    P = R.camera_from_h(H)
    assert P is not None
    pts = [(3.0, 3.0, 4.0), (10.0, 1.0, 2.0), (6.7, 0.0, 1.55)]
    got = project(P, pts)
    want = project(P_DEFAULT, pts)
    assert np.abs(got - want).max() < 1e-3


def test_camera_from_imperfect_homography_matches_visible_court():
    # телефон: главная точка не в центре, пиксели чуть не квадратные; идеальная модель камеры
    # такую гомографию не повторит точно, но по видимой части корта должна совпасть
    K = np.array([[0.42, 0.0, 0.46], [0.0, 0.78, 0.56], [0.0, 0.0, 1.0]])
    P0 = K @ np.linalg.inv(np.diag([0.75 / ASPECT, 0.75, 1.0]) @ np.array([[1, 0, 0.5], [0, 1, 0.5], [0, 0, 1.0]]) / 1.0
                           ) @ P_DEFAULT
    Hn = floor_h(P0)
    P = R.camera_from_h(Hn)
    assert P is not None
    grid = [(x, y) for x in np.arange(0, 13.5, 1.0) for y in np.arange(0, 6.2, 1.0)]
    want = np.c_[grid, np.ones(len(grid))] @ Hn.T
    want = want[:, :2] / want[:, 2:3]
    got = project(P, [(x, y, 0.0) for x, y in grid])
    vis = ((want > 0) & (want < 1)).all(1)
    assert vis.sum() > 20
    assert np.abs(got[vis] - want[vis]).max() < 0.02
    # высота смотрит вверх: точка над сеткой выше в кадре, чем ее основание
    top, base = project(P, [(6.7, 3.0, 1.55), (6.7, 3.0, 0.0)])
    assert top[1] < base[1] - 0.1


# --- чистка ------------------------------------------------------------------


def test_clean_links_flight_and_fills_short_holes_only():
    sc = Scene(120)
    pts = arc((3.0, 2.0, 1.0), (10.0, 3.0, 1.5), 2.0, 60)
    sc.put3d(10, pts)
    sc.hide([30, 31])  # дыра 2 кадра: заполняем
    sc.hide(range(50, 56))  # дыра 6 кадров: не заполняем
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 5, PLAYERS))
    truth = project(P_DEFAULT, pts)
    assert np.isfinite(sh.u[30]) and not sh.real[30]
    assert abs(sh.u[30] - truth[20, 0]) < 0.01 and abs(sh.v[31] - truth[21, 1]) < 0.01
    assert np.isnan(sh.u[50:56]).all()
    assert sh.real[10:30].all() and sh.real[56:70].all()
    assert len(set(sh.track[[10, 40, 60]])) == 1  # одна траектория через обе дыры


def test_clean_drops_short_blips():
    sc = Scene(60)
    sc.put3d(20, arc((5.0, 3.0, 2.0), (5.5, 3.0, 2.2), 0.0, 3))
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 3, PLAYERS))
    assert np.isnan(sh.u).all()


def test_clean_drops_intruder_and_keeps_our_flight_whole():
    sc = Scene(100)
    sc.put3d(0, arc((3.0, 2.0, 1.0), (10.0, 3.0, 1.5), 2.0, 80))
    lamp_u, lamp_v = project(P_DEFAULT, [(12.0, -1.0, 4.0)])[0]
    sc.put_uv(range(30, 34), lamp_u, lamp_v)  # чужой волан 4 кадра посреди нашего полета
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 4, PLAYERS))
    assert np.isnan(sh.u[30:34]).all() or not sh.real[30:34].any()
    assert sh.track[29] == sh.track[34] >= 0


def test_clean_drops_static_white_object():
    sc = Scene(150)
    u, v = project(P_DEFAULT, [(5.0, -1.0, 3.0)])[0]
    sc.put_uv(range(0, 150), u, v)
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 6, PLAYERS))
    assert not sh.real.any()


def test_clean_keeps_one_shuttle_when_two_flights_interleave():
    sc = Scene(120)
    ours = project(P_DEFAULT, arc((3.0, 2.0, 1.0), (10.0, 3.0, 1.5), 2.0, 80))
    other = project(P_DEFAULT, arc((17.0, -3.0, 1.0), (12.0, -8.0, 4.0), 1.5, 40))
    for k in range(80):
        if 20 <= k < 60 and k % 2:  # детектор прыгает между двумя воланами через кадр
            sc.put_uv([10 + k], *other[k - 20])
        else:
            sc.put_uv([10 + k], *ours[k])
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 4, PLAYERS))
    kept = np.flatnonzero(sh.real)
    assert len(kept) >= 50
    got = np.c_[sh.u[kept], sh.v[kept]]
    assert np.abs(got - ours[kept - 10]).max() < 1e-3  # остался только наш


def test_clean_drops_jittery_static_object():
    rng = np.random.default_rng(0)
    sc = Scene(150)
    u, v = project(P_DEFAULT, [(5.0, -1.0, 3.0)])[0]
    for i in range(150):  # пятно дрожит на 1-2 пикселя карты 512x288
        sc.put_uv([i], u + rng.integers(-1, 2) / 512, v + rng.integers(-1, 2) / 288)
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 6, PLAYERS))
    assert not sh.real.any()


def test_clean_drops_slow_drifting_object():
    sc = Scene(120)
    # белая футболка идущего человека: ~1 м/с вдоль корта на дальней стороне
    sc.put3d(0, arc((3.0, 0.5, 1.2), (7.0, 0.5, 1.2), 0.0, 120))
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 5, PLAYERS))
    assert not sh.real.any()


def test_clean_drops_points_outside_court_volume():
    sc = Scene(60)
    # белый кроссовок зрителя на полу между камерой и ближней боковой линией
    sc.put3d(0, arc((5.0, 7.4, 0.05), (9.0, 7.4, 0.05), 0.0, 40))
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 3, PLAYERS))
    assert not sh.real.any()


def test_clean_ignores_time_without_court():
    sc, _ = rally_scene()
    sh = R.clean_shuttle(sc.raw(), FakeCam(H, bad=[(0.0, 100.0)]), make_tracks(P_DEFAULT, 11, PLAYERS))
    assert not sh.real.any()


def test_clean_keeps_shuttle_lying_after_landing():
    sc, f_land = rally_scene()
    sh = R.clean_shuttle(sc.raw(), FakeCam(H), make_tracks(P_DEFAULT, 11, PLAYERS, wrists()))
    assert sh.real[f_land + 5] and sh.still[f_land + 5]
    assert not sh.still[F_OPP1]


# --- розыгрыши ---------------------------------------------------------------


def test_full_rally_shots_landing_and_winner():
    sc, f_land = rally_scene()
    _, rallies = run(sc)
    assert len(rallies) == 1
    r = rallies[0]
    assert abs(r.t0 - F_SERVE / FPS) < 0.2
    assert abs(r.t1 - f_land / FPS) < 0.3
    assert [s.half for s in r.shots] == ["low", "high", "low"]
    assert [s.hitter for s in r.shots] == ["me", "opp1", "partner"]
    for s, f in zip(r.shots, [F_SERVE, F_OPP1, F_PARTNER]):
        assert abs(s.t - f / FPS) < 0.1
    assert r.shots[0].at is not None and abs(r.shots[0].at[0] - 4.5) < 0.5
    assert r.landing is not None and np.hypot(r.landing[0] - 10.5, r.landing[1] - 1.5) < 0.3
    assert r.end_kind == "in"
    assert r.winner_half == "low"
    assert r.confidence >= 0.5


def test_wobble_in_final_fall_is_not_a_shot():
    # у самого пола оценка x дрожит: перед падением ряд x «разворачивается» больше чем на 1 м,
    # но рядом нет ни одного игрока — это не удар, последний удар остается за partner
    sc = Scene(300)
    sc.put3d(F_SERVE, arc(HIT_ME, HIT_OPP1, 1.2, F_OPP1 - F_SERVE + 1))
    sc.put3d(F_OPP1 + 1, arc(HIT_OPP1, HIT_PARTNER, 1.5, F_PARTNER - F_OPP1 + 1)[1:])
    k = sc.put3d(F_PARTNER + 1, arc(HIT_PARTNER, (12.3, 0.8, 0.5), 0.3, 15)[1:])
    xs = [12.35, 12.35, 12.3, 12.2, 12.0, 11.75, 11.5, 11.25, 11.05, 10.9, 10.8]
    k = sc.put3d(k, [(x, 0.8, 0.45 * (1 - i / 10)) for i, x in enumerate(xs)])
    sc.put3d(k, [(10.8, 0.8, 0.0)] * 40)
    players = PLAYERS | {"opp2": (12.5, 5.5)}
    _, rallies = run(sc, tracks=make_tracks(P_DEFAULT, 300 / FPS + 1, players, wrists()))
    assert len(rallies) == 1
    r = rallies[0]
    assert [s.half for s in r.shots] == ["low", "high", "low"]
    assert r.end_kind == "in" and r.winner_half == "low"


def test_track_has_only_real_points_and_splits_on_gaps():
    sc, _ = rally_scene()
    sc.hide([40, 41])  # 2 кадра: тот же отрезок
    sc.hide(range(65, 69))  # 4 кадра: новый отрезок
    _, rallies = run(sc)
    assert len(rallies) == 1
    segs = rallies[0].track
    assert len(segs) == 2
    times = [t for seg in segs for t, _, _ in seg]
    hidden = [f / FPS for f in [40, 41, 65, 66, 67, 68]]
    assert all(min(abs(t - h) for t in times) > 1e-6 for h in hidden)
    assert segs[0][-1][0] < 65 / FPS < segs[1][0][0]
    for seg in segs:
        for t, u, v in seg:
            assert 0 <= u <= 1 and 0 <= v <= 1


def test_no_landing_invented_when_shuttle_lost_in_air():
    sc, _ = rally_scene()
    sc.hide(range(F_PARTNER + 6, sc.n))  # последний удар: волан пропал в воздухе
    _, rallies = run(sc)
    assert len(rallies) == 1
    r = rallies[0]
    assert r.landing is None
    assert r.end_kind == "unknown"
    assert r.winner_half is None
    assert r.confidence <= 0.3
    assert len(r.shots) == 3


def test_out_wide_gives_point_to_receiving_half():
    sc, _ = rally_scene(end=(10.0, -0.6, 0.0))  # за дальней боковой
    _, rallies = run(sc)
    r = rallies[0]
    assert r.end_kind == "out"
    assert r.winner_half == "high"


def test_net_gives_point_to_other_half():
    sc = Scene(300)
    sc.put3d(F_SERVE, arc(HIT_ME, HIT_OPP1, 1.2, F_OPP1 - F_SERVE + 1))
    sc.put3d(F_OPP1 + 1, arc(HIT_OPP1, HIT_PARTNER, 1.5, F_PARTNER - F_OPP1 + 1)[1:])
    sc.put3d(F_PARTNER + 1, arc(HIT_PARTNER, (6.55, 3.0, 1.0), 0.3, 16)[1:])  # в трос
    sc.put3d(F_PARTNER + 16, arc((6.55, 3.0, 1.0), (6.5, 3.0, 0.0), 0.0, 10))  # отвесно вниз
    sc.put3d(F_PARTNER + 26, [(6.5, 3.0, 0.0)] * 40)
    _, rallies = run(sc)
    r = rallies[0]
    assert r.end_kind == "net"
    assert r.winner_half == "high"
    assert len(r.shots) == 3


def test_shuttle_stuck_in_net_from_near_side_is_net_error():
    # камера на стороне high: волан, оставшийся в сетке со стороны high у самого низа (0.1 м),
    # проецируется на пол чуть за сетку (половина low) — это не падение в поле low, а сетка high
    P = P_SIDE
    sc = Scene(300, P=P)
    srv, ret, net = (9.0, 3.0, 1.0), (4.6, 2.0, 1.2), (6.75, 3.0, 0.1)
    sc.put3d(30, arc(srv, ret, 1.0, 25))
    sc.put3d(55, arc(ret, (9.5, 3.5, 2.0), 2.0, 30)[1:])
    sc.put3d(84, arc((9.5, 3.5, 2.0), net, 0.2, 12)[1:])
    sc.put3d(95, [net] * 40)
    sc.crop()
    w = {"opp1": [(30 / FPS, srv), (84 / FPS, (9.5, 3.5, 2.0))], "me": [(55 / FPS, ret)]}
    players = {"me": (4.6, 2.3), "partner": (2.5, 4.0), "opp1": (9.6, 3.6), "opp2": (11.5, 1.5)}
    tracks = make_tracks(P, 300 / FPS + 1, players, w)
    _, rallies = run(sc, cam=FakeCam(floor_h(P)), tracks=tracks)
    assert len(rallies) == 1
    r = rallies[0]
    assert [s.half for s in r.shots] == ["high", "low", "high"]
    assert r.landing is not None and R.NET - R.NET_FAR < r.landing[0] < R.NET  # проекция за сеткой
    assert r.end_kind == "net" and r.winner_half == "low"
    assert r.confidence < 0.8


def test_drop_shot_beyond_net_is_a_point_for_hitter():
    # та же камера: укороченный от high падает в 1 м за сеткой — это падение в поле low,
    # а не сетка (зона сетки на дальней половине узкая)
    P = P_SIDE
    sc = Scene(300, P=P)
    srv, ret, drop = (9.0, 3.0, 1.0), (4.6, 2.0, 1.2), (5.7, 3.0, 0.0)
    sc.put3d(30, arc(srv, ret, 1.0, 25))
    sc.put3d(55, arc(ret, (9.5, 3.5, 2.0), 2.0, 30)[1:])
    sc.put3d(84, arc((9.5, 3.5, 2.0), drop, 0.4, 14)[1:])
    sc.put3d(97, [drop] * 40)
    sc.crop()
    w = {"opp1": [(30 / FPS, srv), (84 / FPS, (9.5, 3.5, 2.0))], "me": [(55 / FPS, ret)]}
    players = {"me": (4.6, 2.3), "partner": (2.5, 4.0), "opp1": (9.6, 3.6), "opp2": (11.5, 1.5)}
    tracks = make_tracks(P, 300 / FPS + 1, players, w)
    _, rallies = run(sc, cam=FakeCam(floor_h(P)), tracks=tracks)
    assert len(rallies) == 1
    r = rallies[0]
    assert r.landing is not None and abs(r.landing[0] - 5.7) < 0.3
    assert r.end_kind == "in" and r.winner_half == "high"


def test_short_serve_is_fault():
    sc = Scene(200)
    sc.put3d(F_SERVE, arc(HIT_ME, (7.6, 2.5, 0.0), 0.8, 22))  # не долетел до линии подачи
    sc.put3d(F_SERVE + 22, [(7.6, 2.5, 0.0)] * 40)
    _, rallies = run(sc)
    assert len(rallies) == 1
    r = rallies[0]
    assert len(r.shots) == 1 and r.shots[0].half == "low"
    assert r.end_kind == "fault"
    assert r.winner_half == "high"


def test_short_blip_before_serve_is_not_a_shot():
    # за 0.4 с до подачи мелькнул посторонний белый предмет у принимающих (0.2 с, через сетку не летит)
    sc = Scene(200)
    sc.put3d(F_SERVE - 18, arc((10.0, 3.0, 2.3), (10.1, 3.0, 2.9), 0.0, 6))
    sc.put3d(F_SERVE, arc(HIT_ME, (7.6, 2.5, 0.0), 0.8, 22))  # подача не долетела до линии
    sc.put3d(F_SERVE + 22, [(7.6, 2.5, 0.0)] * 40)
    sh, rallies = run(sc)
    assert np.isfinite(sh.u[F_SERVE - 16])  # чистка блик оставила: его отсекает поиск розыгрыша
    assert len(rallies) == 1
    r = rallies[0]
    assert abs(r.t0 - F_SERVE / FPS) < 0.1
    assert [s.half for s in r.shots] == ["low"]
    assert r.end_kind == "fault" and r.winner_half == "high"


def test_feed_to_server_is_not_a_rally():
    sc = Scene(200)
    sc.put3d(60, arc((9.5, 3.0, 1.2), (5.0, 2.5, 1.1), 0.8, 20))  # перекинули волан подающему, поймали в руку
    _, rallies = run(sc)
    assert rallies == []


def test_slow_high_feed_is_not_a_rally():
    sc = Scene(200)
    # opp1 перекидывает волан высокой свечой подающему, 1.8 с в воздухе, me ловит
    sc.put3d(30, arc(HIT_OPP1, (4.6, 2.0, 1.2), 4.0, 54))
    w = {"opp1": [(30 / FPS, HIT_OPP1)], "me": [(83 / FPS, (4.6, 2.0, 1.2))]}
    _, rallies = run(sc, tracks=make_tracks(P_DEFAULT, 8, PLAYERS, w))
    assert rallies == []


def test_rally_bridges_long_invisible_clear():
    sc = Scene(500)
    sc.put3d(F_SERVE, arc(HIT_ME, HIT_OPP1, 1.2, F_OPP1 - F_SERVE + 1))
    sc.put3d(F_OPP1 + 1, arc(HIT_OPP1, HIT_PARTNER, 1.5, F_PARTNER - F_OPP1 + 1)[1:])
    # partner бьет высоко-далеко: волан 3 с за кадром, потом снова виден у opp2 и падает в поле
    far = (11.0, 1.5, 2.0)
    sc.put3d(F_PARTNER + 100, arc(far, (3.0, 3.0, 0.0), 1.0, 30)[:])
    sc.put3d(F_PARTNER + 130, [(3.0, 3.0, 0.0)] * 30)
    w = wrists()
    w["opp2"] = [((F_PARTNER + 100) / FPS, far)]
    # пока волан за кадром, игроки в розыгрыше (ракетки наготове): по ним и видно, что розыгрыш идет
    tracks = ready_pose(make_tracks(P_DEFAULT, 18, PLAYERS, w), F_SERVE / FPS, (F_PARTNER + 130) / FPS)
    _, rallies = run(sc, tracks=tracks)
    assert len(rallies) == 1
    r = rallies[0]
    assert abs(r.t0 - F_SERVE / FPS) < 0.2 and abs(r.t1 - (F_PARTNER + 129) / FPS) < 0.3
    assert r.winner_half == "high"


def test_rally_not_bridged_after_shuttle_falls_out_of_frame_bottom():
    # последний удар уходит вниз за край кадра у камеры: падение не видно, розыгрыш кончился;
    # через 2.5 с волан перекидывают через сетку туда-обратно (не розыгрыш, но два перелета)
    P = P_SIDE
    sc = Scene(400, P=P)
    sc.put3d(F_SERVE, arc(HIT_ME, HIT_OPP1, 1.2, F_OPP1 - F_SERVE + 1))
    sc.put3d(F_OPP1 + 1, arc(HIT_OPP1, HIT_PARTNER, 1.5, F_PARTNER - F_OPP1 + 1)[1:])
    end = sc.put3d(F_PARTNER + 1, arc(HIT_PARTNER, (10.0, 0.3, 0.0), 0.5, 25)[1:])
    sc.crop()
    last = np.flatnonzero(sc.vis[:end]).max()
    assert last < end - 1 and sc.v[last] > 0.8  # волан ушел за нижний край кадра
    k = last + 75
    sc.put3d(k, arc((9.0, 3.0, 1.0), (4.0, 3.0, 1.0), 1.0, 20))
    sc.put3d(k + 20, arc((4.0, 3.0, 1.0), (9.0, 2.0, 1.0), 1.0, 20)[1:])
    w = wrists()
    w["opp1"].append((k / FPS, (9.0, 3.0, 1.0)))
    tracks = make_tracks(P, 400 / FPS + 1, PLAYERS, w)
    _, rallies = run(sc, cam=FakeCam(floor_h(P)), tracks=tracks)
    assert len(rallies) >= 1
    assert abs(rallies[0].t0 - F_SERVE / FPS) < 0.2
    assert rallies[0].t1 <= (last + 1) / FPS


def test_stray_flight_after_rally_is_not_glued():
    sc, _ = rally_scene(n=400)
    sc.hide(range(F_PARTNER + 6, 400))  # падение не видно
    # через 2 с чужой волан у дальней задней линии, через сетку не летит
    sc.put3d(F_PARTNER + 66, arc((12.5, 0.5, 2.5), (12.0, 1.0, 1.0), 0.5, 20))
    _, rallies = run(sc)
    assert len(rallies) == 1
    # конец не видели: к последней точке добавляется только обычный хвост TAIL, чужой полет не приклеен
    assert rallies[0].t1 <= (F_PARTNER + 6) / FPS + R.TAIL + 0.05
    assert rallies[0].t1 < (F_PARTNER + 66) / FPS


def test_flight_after_players_relax_is_not_glued():
    # падения не видели; игроки расслабились (руки опущены) на 3 с, потом волан перекинули через
    # сетку, подняв руки. Розыгрыш кончился до паузы: перекидку к нему не приклеиваем.
    sc, _ = rally_scene(n=500)
    sc.hide(range(F_PARTNER + 6, 500))
    f_feed = F_PARTNER + 6 + 100
    sc.put3d(f_feed, arc((9.0, 3.0, 1.5), (4.5, 2.0, 1.0), 1.0, 25))
    tracks = make_tracks(P_DEFAULT, 500 / FPS + 1, PLAYERS, wrists())
    tracks = ready_pose(tracks, F_SERVE / FPS, (F_PARTNER + 6) / FPS)
    tracks = ready_pose(tracks, (f_feed - 10) / FPS, (f_feed + 30) / FPS)
    _, rallies = run(sc, tracks=tracks)
    assert rallies and rallies[0].t1 < f_feed / FPS - 1.5


def test_feed_caught_and_held_is_not_a_landing():
    sc = Scene(200)
    # me ловит волан и держит у опущенной руки; проекция на пол попадает в корт,
    # так что отличить от падения можно только по тому, что волан в руке игрока
    hand = (5.0, 4.8, 0.6)
    sc.put3d(60, arc((9.5, 3.0, 1.2), hand, 0.8, 20))
    sc.put3d(80, [hand] * 40)
    w = {"me": [(t * 0.2, hand) for t in range(13, 21)]}
    tracks = make_tracks(P_DEFAULT, 8, PLAYERS | {"me": (5.0, 5.0)}, w)
    sh, rallies = run(sc, tracks=tracks)
    assert not sh.still.any()
    assert rallies == []


def test_landing_ends_rally_and_following_feed_is_not_glued():
    sc, f_land = rally_scene(still_frames=20)
    # через 0.8 с после падения волан перекидывают подающему
    f_feed = f_land + 20 + 4
    sc.put3d(f_feed, arc((10.5, 1.5, 1.0), (5.0, 2.5, 1.1), 0.8, 20))
    _, rallies = run(sc)
    assert len(rallies) == 1
    assert abs(rallies[0].t1 - f_land / FPS) < 0.3
    assert rallies[0].end_kind == "in"


def test_feed_landing_soon_after_rally_is_not_a_rally():
    # через 3 с после падения волан перекидывают подающему, он падает на пол: между
    # настоящими розыгрышами проходит больше 5 с, так что это не подача
    sc, f_land = rally_scene(still_frames=20, n=400)
    f_feed = f_land + 90
    sc.put3d(f_feed, arc((10.5, 1.5, 1.0), (3.0, 3.5, 0.0), 1.5, 30))
    sc.put3d(f_feed + 30, [(3.0, 3.5, 0.0)] * 20)
    w = wrists()
    w["opp2"] = [(f_feed / FPS, (10.5, 1.5, 1.0))]
    _, rallies = run(sc, tracks=make_tracks(P_DEFAULT, 400 / FPS + 1, PLAYERS, w))
    assert len(rallies) == 1
    assert abs(rallies[0].t1 - f_land / FPS) < 0.3


def test_neighbor_court_rally_is_ignored():
    sc = Scene(300)
    a, b, c = (16.5, -1.0, 1.0), (18.5, -6.0, 2.0), (16.0, -2.0, 1.5)  # соседний корт за нашей задней линией
    sc.put3d(30, arc(a, b, 1.5, 30))
    sc.put3d(60, arc(b, c, 1.5, 30)[1:])
    sc.put3d(89, arc(c, b, 1.5, 30)[1:])
    _, rallies = run(sc)
    assert rallies == []


def test_winner_from_next_serve_when_landing_unseen():
    n = 600
    sc, _ = rally_scene(n=n)
    sc.hide(range(F_PARTNER + 6, 300))  # падение первого розыгрыша не видно
    # Второй розыгрыш через 6 с: подает opp1 с половины high, падение в поле low.
    o = 300
    sc.put3d(o + 30, arc((9.0, 3.2, 1.0), (4.6, 2.0, 1.2), 1.0, 24))
    sc.put3d(o + 54, arc((4.6, 2.0, 1.2), (9.5, 1.0, 0.0), 1.0, 24)[1:])
    sc.put3d(o + 78, [(9.5, 1.0, 0.0)] * 40)
    w = wrists()
    w["opp1"].append(((o + 30) / FPS, (9.0, 3.2, 1.0)))
    w["me"].append(((o + 53) / FPS, (4.6, 2.0, 1.2)))
    tracks = make_tracks(P_DEFAULT, n / FPS + 1, PLAYERS, w)
    _, rallies = run(sc, tracks=tracks)
    assert len(rallies) == 2
    first, second = rallies
    assert second.shots[0].half == "high"
    assert first.landing is None
    assert first.winner_half == "high"
    assert 0.3 <= first.confidence < 0.8
    assert second.end_kind == "in" and second.winner_half == "low"
