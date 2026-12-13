"""Калибровка корта: модель линий, гомография по 4 точкам, уточнение по белым линиям."""
from __future__ import annotations

import numpy as np
import pytest

import court_scene as cs
from bai import schemas
from bai.pipeline import court


def test_court_lines_follow_bwf_sizes():
    lines = court.court_lines()
    xs = {round(a[0], 2) for a, b in lines if a[0] == b[0]}  # поперечные линии: x постоянный
    ys = {round(a[1], 2) for a, b in lines if a[1] == b[1]}  # продольные линии: y постоянный
    assert xs == {0.0, 0.76, 4.72, 8.68, 12.64, 13.4}
    assert ys == {0.0, 0.46, 3.05, 5.64, 6.1}
    centre = [(a, b) for a, b in lines if a[1] == b[1] == 3.05]
    # средняя линия только между короткой линией подачи и задней линией
    assert sorted((min(a[0], b[0]), max(a[0], b[0])) for a, b in centre) == [(0.0, 4.72), (8.68, 13.4)]
    assert court.COURT["length"] == 13.4 and court.COURT["width"] == 6.1


def test_homography_from_points_maps_corners_even_outside_frame():
    Hm = cs.view_h()
    got = cs.project(Hm, cs.VIEW_CORNERS)
    assert np.allclose(got, cs.VIEW_IMG, atol=1e-9)
    assert Hm[2, 2] == pytest.approx(1.0)
    # центр корта уходит в кадр, а не за горизонт
    u, v = cs.project(Hm, [(6.7, 3.05)])[0]
    assert 0 < u < 1 and 0 < v < 1


def test_setup_homography_puts_me_on_our_half():
    Hm = cs.view_h()
    me_xy = (3.0, 3.0)
    me = tuple(cs.project(Hm, [me_xy])[0])
    corners = [tuple(p) for p in cs.project(Hm, cs.VIEW_CORNERS)]
    H1 = court.setup_homography(corners, me)
    assert np.allclose(cs.project(H1, [me_xy]), [me], atol=1e-6)
    # человек отметил углы, начав с половины соперника: разворачиваем на 180 градусов
    swapped = corners[2:] + corners[:2]
    H2 = court.setup_homography(swapped, me)
    x, y = court.to_court(H2, [me])[0]
    assert x < 6.7
    assert np.allclose((x, y), me_xy, atol=1e-6)
    # углы поставлены по кругу в другую сторону (лево и право перепутаны): камера зеркала не дает
    mirrored = [corners[1], corners[0], corners[3], corners[2]]
    H3 = court.setup_homography(mirrored, me)
    assert np.allclose(court.to_court(H3, [me])[0], me_xy, atol=1e-6)
    assert court.handedness(H3) == 1


@pytest.mark.parametrize("seed", [1, 2, 3, 4])
def test_refine_with_lines_fixes_rough_corners(seed):
    Hm = cs.view_h()
    frame = cs.render(Hm, people=5, seed=seed)
    rough = court.homography_from_points(cs.jitter_corners(Hm, 0.015, seed), cs.VIEW_CORNERS)
    before = cs.in_frame_error(Hm, rough)
    H2, q = court.refine_with_lines(frame, rough)
    after = cs.in_frame_error(Hm, H2)
    assert before > 0.004
    assert after < 0.003, (before, after)
    assert cs.corner_error(Hm, H2) < 0.01
    assert q > 0.7


def test_refine_quality_is_low_without_court():
    Hm = cs.view_h()
    blank = np.full((540, 960, 3), (150, 40, 45), np.uint8)
    _, q = court.refine_with_lines(blank, Hm)
    assert q < 0.2


def test_refine_quality_drops_when_lines_do_not_match():
    Hm = cs.view_h()
    frame = cs.render(Hm, seed=5)
    _, q_good = court.refine_with_lines(frame, Hm)
    other = cs.view_h([(0.30, 0.30), (0.10, 0.35), (1.8, 2.6), (0.75, 0.38)])
    frame2 = cs.render(other, seed=5)
    q_bad = court.quality(frame2, Hm)
    assert q_good > 0.8
    assert q_bad < 0.4


def test_refine_accepts_full_hd_frames():
    Hm = cs.view_h()
    frame = cs.render(Hm, seed=7)
    big = np.repeat(np.repeat(frame, 2, axis=0), 2, axis=1)
    rough = court.homography_from_points(cs.jitter_corners(Hm, 0.01, 7), cs.VIEW_CORNERS)
    H2, q = court.refine_with_lines(big, rough)
    assert cs.in_frame_error(Hm, H2) < 0.003
    assert q > 0.7


def test_guess_court_finds_corners_on_clean_frame():
    Hm = cs.view_h()
    frame = cs.render(Hm, people=3, seed=11)
    guess = court.guess_court(frame, time_budget=60.0)  # без отсечки по времени: тест не зависит от загрузки CPU
    assert guess is not None and len(guess) == 4
    Hg = court.homography_from_points(guess, cs.VIEW_CORNERS)
    # ориентация (какая половина наша) по одному кадру неизвестна: сравниваем как множество точек
    assert min(cs.in_frame_error(Hm, Hg), cs.in_frame_error(Hm, court.flip_halves(Hg))) < 0.01


# ---------------------------------------------------------------- точки корта (SetupIn.court_points)

import synth_court as sc  # noqa: E402

# Камера у стойки сетки, как на настоящих видео: ближний угол одной половины за камерой,
# поэтому четыре угла выпуклым четырехугольником на кадре не поставить.
POST_CAM = court.proper(sc.floor_h(sc.look_at(C=(6.0, 7.4, 1.4), target=(8.5, 2.0, 0.3), f=0.62)))


def _visible_keys(Hm, margin=0.0):
    keys = [(x, y) for x in (0.0, 4.72, 6.7, 8.68, 13.4) for y in (0.0, 3.05, 6.1) if not (x == 6.7 and y == 3.05)]
    out = []
    for p in keys:
        q = Hm @ np.array([p[0], p[1], 1.0])
        u, v = q[:2] / q[2]
        if q[2] * court.front_sign(Hm) > 0 and -margin <= u <= 1 + margin and -margin <= v <= 1 + margin:
            out.append(p)
    return out


def test_post_camera_scene_has_a_corner_behind_the_camera():
    q = np.c_[np.array(court.SETUP_CORNERS), np.ones(4)] @ POST_CAM.T
    assert (q[:, 2] * court.front_sign(POST_CAM) < 0).any()
    assert court.handedness(POST_CAM) == 1


def test_court_points_give_exact_homography_for_side_camera():
    keys = _visible_keys(POST_CAM)
    assert len(keys) >= 5
    pts = keys[:4]
    img = [tuple(p) for p in court.to_image(POST_CAM, pts)]
    me_xy = (10.0, 3.0)
    me = tuple(court.to_image(POST_CAM, [me_xy])[0])
    Hm = court.setup_homography_points(pts, img, me)
    grid = [(x, y) for x in np.linspace(0, 13.4, 7) for y in np.linspace(0, 6.1, 4)]
    # «я» на половине x > 6.7: разворачиваем корт, наша половина та, где «я»
    assert np.allclose(court.to_image(court.flip_halves(Hm), grid), court.to_image(POST_CAM, grid), atol=1e-4)
    assert court.to_court(Hm, [me])[0][0] < court.NET


def test_court_points_use_all_points_least_squares():
    keys = _visible_keys(POST_CAM, margin=0.2)
    img = court.to_image(POST_CAM, keys)
    rng = np.random.default_rng(3)
    noisy = img + rng.normal(0, 0.004, img.shape)
    H4 = court.homography_from_points(noisy[:4], keys[:4])
    Hn = court.homography_from_points(noisy, keys)
    test_pts = [(x, y) for x in np.linspace(2, 11.4, 6) for y in np.linspace(0.5, 5.6, 4)]
    vis = [p for p in test_pts if 0 < court.to_image(POST_CAM, [p])[0][0] < 1 and 0 < court.to_image(POST_CAM, [p])[0][1] < 1]

    def err(Hm):
        return float(np.abs(court.to_image(Hm, vis) - court.to_image(POST_CAM, vis)).max())

    assert len(keys) > 6
    assert err(Hn) < err(H4)
    assert err(Hn) < 0.01


def test_court_points_slightly_outside_frame_are_fine():
    keys = _visible_keys(POST_CAM, margin=0.25)
    img = court.to_image(POST_CAM, keys)
    assert ((img < 0) | (img > 1)).any()  # часть точек за краем кадра
    assert court.court_points_problem(keys, img) is None
    Hm = court.setup_homography_points(keys, [tuple(p) for p in img], tuple(court.to_image(POST_CAM, [(3.0, 3.0)])[0]))
    assert np.allclose(court.to_image(Hm, keys), img, atol=1e-6)


def test_court_points_mirrored_left_right_are_fixed():
    keys = _visible_keys(POST_CAM)[:5]
    img = [tuple(p) for p in court.to_image(POST_CAM, keys)]
    mirrored = [(x, court.Wd - y) for x, y in keys]
    me = tuple(court.to_image(POST_CAM, [(3.0, 2.0)])[0])
    Hm = court.setup_homography_points(mirrored, img, me)
    assert court.handedness(Hm) == 1
    assert np.allclose(court.to_court(Hm, [me])[0], (3.0, 2.0), atol=1e-6)


def test_setup_homography_for_prefers_court_points():
    keys = _visible_keys(POST_CAM)[:4]
    img = [tuple(p) for p in court.to_image(POST_CAM, keys)]
    me = tuple(court.to_image(POST_CAM, [(3.0, 2.0)])[0])
    setup = schemas.SetupIn(format="doubles", me=me, court=[(0.1, 0.9), (0.9, 0.9), (0.7, 0.3), (0.3, 0.3)],
                            court_points=[{"court": c, "img": i} for c, i in zip(keys, img)])
    assert np.allclose(court.setup_homography_for(setup), POST_CAM, atol=1e-6)
    old = schemas.SetupIn(format="doubles", me=(0.5, 0.8), court=[(0.1, 0.9), (0.9, 0.9), (0.7, 0.3), (0.3, 0.3)])
    assert np.allclose(court.setup_homography_for(old), court.setup_homography(old.court, old.me))


def _problem(court_pts, img_pts):
    return court.court_points_problem(court_pts, img_pts)


def test_court_points_problems_are_explained_in_russian():
    keys = _visible_keys(POST_CAM)
    img = [tuple(p) for p in court.to_image(POST_CAM, keys)]
    assert _problem(keys[:4], img[:4]) is None
    # мало точек
    assert "4" in _problem(keys[:3], img[:3])
    # три точки на одной линии корта (дальняя боковая) и четвертая
    some = [(0.1, 0.5), (0.5, 0.45), (0.9, 0.5), (0.5, 0.9), (0.3, 0.7)]
    line = [(0.0, 0.0), (6.7, 0.0), (13.4, 0.0), (6.7, 6.1)]
    msg = _problem(line, some[:4])
    assert msg and "прям" in msg
    # пять точек, но четыре на одной линии: все равно не хватает
    line5 = [(0.0, 0.0), (4.72, 0.0), (6.7, 0.0), (13.4, 0.0), (6.7, 6.1)]
    assert _problem(line5, some)
    # одна и та же точка дважды
    assert _problem(keys[:4] + keys[:1], img[:4] + img[:1])
    # точка далеко за кадром
    far = list(img[:4])
    far[0] = (3.5, 0.5)
    assert "кадр" in _problem(keys[:4], far)
    # точка не на корте
    assert "корт" in _problem([(20.0, 0.0)] + keys[1:4], img[:4])
    # на кадре три точки на одной прямой
    flat = [(0.2, 0.5), (0.4, 0.5), (0.6, 0.5), (0.5, 0.8)]
    assert "кадр" in _problem(keys[:4], flat)
    # две точки поменяли местами: четырехугольник вывернут
    sq = [(0.0, 0.0), (13.4, 0.0), (13.4, 6.1), (0.0, 6.1)]
    ok_img = [(0.3, 0.3), (0.7, 0.3), (0.9, 0.9), (0.1, 0.9)]
    bow = [ok_img[1], ok_img[0], ok_img[2], ok_img[3]]
    assert _problem(sq, ok_img) is None
    assert _problem(sq, bow) and "перепутал" in _problem(sq, bow)
    # нечисла
    assert _problem([(float("nan"), 0.0)] + keys[1:4], img[:4])


def test_bad_court_points_raise_value_error():
    with pytest.raises(ValueError):
        court.setup_homography_points([(0.0, 0.0), (6.7, 0.0), (13.4, 0.0), (6.7, 6.1)],
                                      [(0.1, 0.5), (0.5, 0.5), (0.9, 0.5), (0.5, 0.9)], (0.5, 0.9))


# ---------------------------------------------------------------- правдоподобная камера (для подсказки корта)

def test_focal_length_of_synthetic_camera():
    for f in (0.5, 0.62, 1.1):
        Hm = court.proper(sc.floor_h(sc.look_at(C=(6.0, 7.4, 1.4), target=(8.5, 2.0, 0.3), f=f)))
        # look_at задает фокус в долях высоты кадра; в ширинах кадра это f / (16/9)
        assert court.focal_length(Hm) == pytest.approx(f / (16 / 9), rel=1e-3)
        assert court.plausible_camera(Hm)


def test_degenerate_guess_is_not_a_camera():
    # «корт» из настоящей ошибки подсказки: вытянутая полоса через весь кадр, такой камеры не бывает
    bad = np.array([[0.0157874155, -0.0026537366, -0.1383273005],
                    [-0.0332901771, -0.0026641263, 0.2810738683],
                    [-0.1168606636, -0.0061058275, 1.0]])
    assert court.focal_length(bad) is None
    assert not court.plausible_camera(bad)


def test_distance_lookup_is_finite_for_points_at_infinity():
    # точка модели у самого горизонта уходит в бесконечность: подгонка не должна падать на inf и NaN
    D = np.zeros((540, 960), np.float32)
    got = court._lookup(D, np.array([[np.inf, 5.0], [np.nan, 1.0], [-np.inf, np.inf], [10.0, 10.0]]))
    assert np.isfinite(got).all()
    assert (got[:3] >= 100).all() and got[3] == 0

