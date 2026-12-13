"""Калибровка корта: модель линий, гомография по 4 точкам, уточнение по белым линиям."""
from __future__ import annotations

import numpy as np
import pytest

import court_scene as cs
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
