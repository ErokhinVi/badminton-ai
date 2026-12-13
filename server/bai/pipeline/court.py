"""Корт: модель линий BWF, гомография корт -> кадр и ее уточнение по белым линиям.

Координаты корта как в schemas.py: x вдоль 0..13.4 (0 = наша задняя линия, сетка 6.7),
y поперек 0..6.1. Гомография всегда «корт -> кадр», кадр в долях ширины и высоты (0..1),
нормирована так, что H[2, 2] = 1.

Уточнение работает на кадре 960x540: маска белых линий (white top-hat по яркости и низкая
насыщенность), карта расстояний до ближайшей линии, и подгонка 8 параметров гомографии
методом наименьших квадратов с робастной функцией потерь по точкам модели, попавшим в кадр.
"""
from __future__ import annotations

import itertools
from typing import Sequence

import cv2
import numpy as np
from scipy.optimize import least_squares

Pt = tuple[float, float]

COURT = dict(length=13.4, width=6.1, net=6.7, short_service=1.98, long_service_doubles=0.76, side_singles=0.46)

L, Wd = COURT["length"], COURT["width"]
NET = COURT["net"]

# Порядок углов в SetupIn.court: наш левый задний, наш правый задний, их правый задний, их левый задний.
SETUP_CORNERS: list[Pt] = [(0.0, 0.0), (0.0, Wd), (L, Wd), (L, 0.0)]

WORK_W, WORK_H = 960, 540  # рабочее разрешение уточнения; «3 px» в качестве считаются в нем
GOOD_PX = 3.0


# ---------------------------------------------------------------- модель корта

def court_lines() -> list[tuple[Pt, Pt]]:
    """Все линии парного и одиночного корта (отрезки в координатах корта)."""
    ss = COURT["short_service"]
    ls = COURT["long_service_doubles"]
    sd = COURT["side_singles"]
    xs = [0.0, ls, NET - ss, NET + ss, L - ls, L]
    ys = [0.0, sd, Wd - sd, Wd]
    out: list[tuple[Pt, Pt]] = [((round(x, 2), 0.0), (round(x, 2), Wd)) for x in xs]
    out += [((0.0, round(y, 2)), (L, round(y, 2))) for y in ys]
    c = Wd / 2
    out += [((0.0, c), (round(NET - ss, 2), c)), ((round(NET + ss, 2), c), (L, c))]
    return out


# ---------------------------------------------------------------- гомографии

def _norm(H: np.ndarray) -> np.ndarray:
    H = np.asarray(H, float)
    if abs(H[2, 2]) < 1e-12:
        return H / np.linalg.norm(H)
    return H / H[2, 2]


def homography_from_points(img_pts: Sequence[Pt], court_pts: Sequence[Pt]) -> np.ndarray:
    """Гомография корт -> кадр (доли) по 4+ парам точек. Точки кадра могут быть за кадром."""
    src = np.asarray(court_pts, np.float64).reshape(-1, 2)
    dst = np.asarray(img_pts, np.float64).reshape(-1, 2)
    if len(src) != len(dst) or len(src) < 4:
        raise ValueError("нужно не меньше 4 пар точек")
    if len(src) == 4:
        H = cv2.getPerspectiveTransform(src.astype(np.float32), dst.astype(np.float32)).astype(np.float64)
        # уточним в double: getPerspectiveTransform считает во float32
        H, _ = cv2.findHomography(src, dst, 0) if np.isfinite(H).all() else (None, None)
    else:
        H, _ = cv2.findHomography(src, dst, 0)
    if H is None or not np.isfinite(H).all() or abs(np.linalg.det(H)) < 1e-15:
        raise ValueError("точки вырождены: три из них на одной прямой")
    return _norm(H)


def to_image(H: np.ndarray, court_pts) -> np.ndarray:
    p = np.asarray(court_pts, float).reshape(-1, 2)
    q = np.c_[p, np.ones(len(p))] @ np.asarray(H, float).T
    return q[:, :2] / q[:, 2:3]


def to_court(H: np.ndarray, img_pts) -> np.ndarray:
    p = np.asarray(img_pts, float).reshape(-1, 2)
    q = np.c_[p, np.ones(len(p))] @ np.linalg.inv(np.asarray(H, float)).T
    return q[:, :2] / q[:, 2:3]


FLIP = np.array([[-1.0, 0.0, L], [0.0, -1.0, Wd], [0.0, 0.0, 1.0]])


def flip_halves(H: np.ndarray) -> np.ndarray:
    """Та же картинка, но половины поменяны: точка (x, y) становится (13.4 - x, 6.1 - y)."""
    return _norm(np.asarray(H, float) @ FLIP)


MIRROR_Y = np.array([[1.0, 0.0, 0.0], [0.0, -1.0, Wd], [0.0, 0.0, 1.0]])


def handedness(H: np.ndarray) -> float:
    """+1 для настоящей камеры над полом в координатах schemas.py, -1 для зеркального корта.

    Корт симметричен, поэтому по линиям зеркальную гипотезу не отличить; а камера, которая смотрит
    на пол сверху, зеркала не дает. Знак = sign(det H) с поправкой на сторону «перед камерой».
    """
    return float(np.sign(np.linalg.det(H) * front_sign(H)))


def proper(H: np.ndarray) -> np.ndarray:
    """Убирает зеркальность (лево/право перепутаны): y -> 6.1 - y, если нужно."""
    return _norm(H @ MIRROR_Y) if handedness(H) < 0 else _norm(H)


def setup_homography(corners: Sequence[Pt], me: Pt) -> np.ndarray:
    """Гомография по 4 углам шага настройки.

    Порядок углов прощаем: если углы поставлены по кругу в другую сторону, убираем зеркальность;
    если «я» оказался на половине x > 6.7, разворачиваем корт (наша половина та, где стоит «я»).
    """
    H = proper(homography_from_points(corners, SETUP_CORNERS))
    x, _ = to_court(H, [me])[0]
    if x > NET:
        H = flip_halves(H)
    return H


# ---------------------------------------------------------------- точки корта шага настройки

IMG_REACH = (-0.5, 1.5)  # насколько точка кадра может быть за краем (доли кадра)
COURT_REACH = 0.5  # насколько точка корта может быть за линиями, м
COLLINEAR_M = 0.2  # три точки корта ближе 20 см к одной прямой считаем лежащими на ней
COLLINEAR_IMG = 0.004  # то же на кадре, в долях кадра
MAX_REPROJ = 0.15  # точка дальше этого от остальных (доли кадра) явно поставлена не туда


def _height(a, b, c) -> float:
    """Высота треугольника abc на самую длинную сторону: насколько точки далеки от одной прямой."""
    a, b, c = (np.asarray(p, float) for p in (a, b, c))
    area2 = abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
    side = max(np.hypot(*(b - a)), np.hypot(*(c - b)), np.hypot(*(a - c)))
    return float(area2 / side) if side > 0 else 0.0


def _general_quads(pts: np.ndarray, tol: float):
    """Четверки индексов, где никакие три точки не на одной прямой (с допуском tol)."""
    for quad in itertools.combinations(range(len(pts)), 4):
        if all(_height(pts[i], pts[j], pts[k]) >= tol for i, j, k in itertools.combinations(quad, 3)):
            yield quad


def court_points_problem(court_pts: Sequence[Pt], img_pts: Sequence[Pt]) -> str | None:
    """Что не так с точками корта шага настройки, по-русски для человека; None, если все хорошо."""
    src = np.asarray(court_pts, float).reshape(-1, 2)
    dst = np.asarray(img_pts, float).reshape(-1, 2)
    if len(src) != len(dst):
        return "Точек корта и точек на кадре должно быть поровну"
    if len(src) < 4:
        return "Нужно не меньше 4 точек корта"
    if not (np.isfinite(src).all() and np.isfinite(dst).all()):
        return "Координаты точек должны быть числами"
    lo, hi = IMG_REACH
    if ((dst < lo) | (dst > hi)).any():
        return "Точка корта слишком далеко за кадром. Ставьте точки на кадре или у самого края"
    r = COURT_REACH
    if ((src[:, 0] < -r) | (src[:, 0] > L + r) | (src[:, 1] < -r) | (src[:, 1] > Wd + r)).any():
        return "Точка не на корте: корт 13,4 м в длину и 6,1 м в ширину"
    d = np.hypot(*(src[:, None] - src[None]).transpose(2, 0, 1))
    if (d[np.triu_indices(len(src), 1)] < 0.05).any():
        return "Одна и та же точка корта отмечена дважды"
    quads = list(_general_quads(src, COLLINEAR_M))
    if not quads:
        if len(src) == 4:
            return "Три точки лежат на одной прямой корта. Замените одну из них точкой с другой линии"
        return "Точки лежат на одной-двух прямых корта. Нужны 4 точки, из которых никакие три не на одной прямой"
    # на кадре неколлинеарные точки корта не могут оказаться на одной прямой: камера смотрит на пол сверху
    for quad in quads:
        for i, j, k in itertools.combinations(quad, 3):
            if _height(dst[i], dst[j], dst[k]) < COLLINEAR_IMG:
                return "На кадре три точки стоят на одной прямой, а на корте нет. Проверьте, что каждая точка на своем месте"
    try:
        H = homography_from_points(dst, src)
    except ValueError:
        return "По этим точкам корт не строится. Проверьте, что каждая точка на своем месте"
    w = np.c_[src, np.ones(len(src))] @ H.T
    if not ((w[:, 2] > 0).all() or (w[:, 2] < 0).all()):
        return "Точки перепутались: корт выворачивается наизнанку. Проверьте, что каждая точка на своем месте"
    if len(src) > 4 and np.hypot(*(w[:, :2] / w[:, 2:3] - dst).T).max() > MAX_REPROJ:
        return "Одна из точек не сходится с остальными. Проверьте, что каждая точка на своем месте"
    return None


def setup_homography_points(court_pts: Sequence[Pt], img_pts: Sequence[Pt], me: Pt) -> np.ndarray:
    """Гомография по точкам корта шага настройки (4 и больше, все точки по методу наименьших квадратов).

    Лево и право прощаем (убираем зеркальность); если «я» на половине x > 6.7, разворачиваем корт.
    ValueError с понятным текстом, если точки не годятся (court_points_problem).
    """
    problem = court_points_problem(court_pts, img_pts)
    if problem:
        raise ValueError(problem)
    H = proper(homography_from_points(img_pts, court_pts))
    x, _ = to_court(H, [me])[0]
    if x > NET:
        H = flip_halves(H)
    return H


def setup_homography_for(setup) -> np.ndarray:
    """Гомография корт -> кадр по SetupIn: court_points, если есть, иначе 4 угла court."""
    if setup.court_points:
        return setup_homography_points([tuple(p.court) for p in setup.court_points],
                                       [tuple(p.img) for p in setup.court_points], tuple(setup.me))
    if not setup.court:
        raise ValueError("Нет точек корта")
    return setup_homography(setup.court, setup.me)


def front_sign(H: np.ndarray) -> float:
    """Знак третьей координаты для точек пола перед камерой (по низу кадра, там всегда пол)."""
    p = np.linalg.inv(H) @ np.array([0.5, 1.0, 1.0])
    return 1.0 if p[2] >= 0 else -1.0


def horizon(H: np.ndarray) -> np.ndarray:
    """Прямая горизонта в кадре (доли): l, l·(u, v, 1) > 0 со стороны пола."""
    l = np.linalg.inv(np.asarray(H, float)).T @ np.array([0.0, 0.0, 1.0])
    if l @ np.array([0.5, 1.0, 1.0]) < 0:
        l = -l
    return l


# ---------------------------------------------------------------- правдоподобная камера

# доли кадра -> ширины кадра от центра (пиксели квадратные, главная точка в центре)
_CENTER = np.array([[1.0, 0.0, -0.5], [0.0, WORK_H / WORK_W, -0.5 * WORK_H / WORK_W], [0.0, 0.0, 1.0]])
FOCAL_RANGE = (0.25, 2.0)  # фокус в ширинах кадра: от сверхширокого (~110°) до зума (~28°)


def _focal2(Hc: np.ndarray) -> np.ndarray:
    """Квадрат фокуса по ортогональности осей корта: Hc (..., 3, 3) в центрированных ширинах кадра."""
    h1, h2 = Hc[..., :, 0], Hc[..., :, 1]
    den = h1[..., 2] * h2[..., 2]
    num = -(h1[..., 0] * h2[..., 0] + h1[..., 1] * h2[..., 1])
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(np.abs(den) > 1e-15, num / den, np.nan)


def focal_length(H: np.ndarray) -> float | None:
    """Фокус камеры (в ширинах кадра) из гомографии пола; None, если такой камеры не бывает.

    Оси корта на полу перпендикулярны, а у настоящей камеры пиксели квадратные и главная точка около центра,
    поэтому r1 · r2 = 0 дает f² = -(h11 h12 + h21 h22) / (h31 h32). Отрицательный f² значит, что «корт»
    вытянут так, как не сняла бы ни одна камера.
    """
    f2 = float(_focal2(_CENTER @ np.asarray(H, float)))
    return float(np.sqrt(f2)) if np.isfinite(f2) and f2 > 0 else None


def plausible_camera(H: np.ndarray) -> bool:
    f = focal_length(H)
    return f is not None and FOCAL_RANGE[0] <= f <= FOCAL_RANGE[1]


# ---------------------------------------------------------------- маска линий

def _work(frame_rgb: np.ndarray) -> np.ndarray:
    h, w = frame_rgb.shape[:2]
    if (w, h) != (WORK_W, WORK_H):
        frame_rgb = cv2.resize(frame_rgb, (WORK_W, WORK_H), interpolation=cv2.INTER_AREA)
    return frame_rgb


_GRID = None


def _grid() -> tuple[np.ndarray, np.ndarray]:
    global _GRID
    if _GRID is None:
        vv, uu = np.mgrid[0:WORK_H, 0:WORK_W]
        _GRID = ((uu / WORK_W).astype(np.float32), (vv / WORK_H).astype(np.float32))
    return _GRID


def line_mask(frame_rgb: np.ndarray, H: np.ndarray | None = None) -> np.ndarray:
    """Маска белых линий пола 960x540 (uint8 0/255). С H режем все выше горизонта."""
    img = _work(frame_rgb)
    gb = np.minimum(img[..., 1], img[..., 2])  # белое светлое во всех каналах, красный пол темный в G и B
    # white top-hat: узкие светлые полосы на фоне; широкие светлые стены уходят
    th = cv2.morphologyEx(gb, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 15)))
    sat = cv2.cvtColor(img, cv2.COLOR_RGB2HSV)[..., 1]
    mask = ((th > 22) & (sat < 110)).astype(np.uint8) * 255
    if H is not None:
        l = horizon(H)
        uu, vv = _grid()
        side = l[0] * uu + l[1] * vv + l[2]
        # выше горизонта только стены и лампы, у самого горизонта линии сливаются
        mask[side <= 0.01 * np.hypot(l[0], l[1])] = 0
    return mask


def _centerline(mask: np.ndarray) -> np.ndarray:
    """Средняя линия полос маски: локальные максимумы внутреннего расстояния до фона."""
    din = cv2.distanceTransform(mask, cv2.DIST_L2, 3)
    ridge = (din >= cv2.dilate(din, np.ones((3, 3), np.uint8))) & (mask > 0)
    return ridge.astype(np.uint8) * 255


def _dist(mask: np.ndarray) -> np.ndarray:
    """Расстояние (px) до средней линии ближайшей белой полосы: толстые ближние линии не дают «люфта»."""
    return cv2.distanceTransform(255 - _centerline(mask), cv2.DIST_L2, 5).astype(np.float32)


class LineMap:
    """Маска белых линий кадра и карта расстояний до них (960x540). Считается один раз на кадр."""

    def __init__(self, frame_rgb: np.ndarray, H: np.ndarray | None = None):
        self.mask = line_mask(frame_rgb, H)
        self.D = _dist(self.mask)

    @property
    def density(self) -> float:
        return float(np.count_nonzero(self.mask)) / self.mask.size


def _lookup(D: np.ndarray, uv: np.ndarray) -> np.ndarray:
    """Билинейная выборка карты расстояний; за краем добавляем расстояние до края."""
    h, w = D.shape
    # точки у горизонта уходят в бесконечность (inf, NaN): считаем их очень далекими от линий
    uv = np.where(np.isfinite(uv), uv, -1e6)
    u = np.clip(uv[:, 0], -1e6, 1e6)
    v = np.clip(uv[:, 1], -1e6, 1e6)
    uc = np.clip(u, 0, w - 1.001)
    vc = np.clip(v, 0, h - 1.001)
    out = np.hypot(u - uc, v - vc)
    u0 = uc.astype(np.int32)
    v0 = vc.astype(np.int32)
    fu = uc - u0
    fv = vc - v0
    d = (D[v0, u0] * (1 - fu) * (1 - fv) + D[v0, u0 + 1] * fu * (1 - fv)
         + D[v0 + 1, u0] * (1 - fu) * fv + D[v0 + 1, u0 + 1] * fu * fv)
    return d + out


# ---------------------------------------------------------------- точки модели в кадре

_DENSE = None


def _dense_court_points() -> tuple[np.ndarray, np.ndarray]:
    """Плотные точки всех линий (шаг 2 см) и номер линии для каждой точки."""
    global _DENSE
    if _DENSE is None:
        pts, ids = [], []
        for i, (a, b) in enumerate(court_lines()):
            n = int(np.hypot(b[0] - a[0], b[1] - a[1]) / 0.02) + 1
            s = np.linspace(0, 1, n)
            pts.append(np.c_[a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s])
            ids.append(np.full(n, i))
        _DENSE = (np.concatenate(pts), np.concatenate(ids))
    return _DENSE


def _boxes_mask(boxes, w=WORK_W, h=WORK_H) -> np.ndarray | None:
    if boxes is None or len(boxes) == 0:
        return None
    m = np.zeros((h, w), bool)
    for x1, y1, x2, y2 in np.asarray(boxes, float):
        a, b = int(max(0, x1 * w)), int(max(0, y1 * h))
        c, d = int(min(w, np.ceil(x2 * w))), int(min(h, np.ceil(y2 * h)))
        if c > a and d > b:
            m[b:d, a:c] = True
    return m


def visible_points(H: np.ndarray, spacing: float = 3.0, margin: float = 2.0,
                   exclude: np.ndarray | None = None) -> np.ndarray:
    """Точки линий корта, видимые в кадре 960x540 при гомографии H, примерно через spacing px.

    Возвращает (N, 2) в координатах корта.
    """
    P, ids = _dense_court_points()
    H = np.asarray(H, float)
    q = np.c_[P, np.ones(len(P))] @ H.T
    sgn = front_sign(H)
    wq = q[:, 2] * sgn
    ok = wq > 1e-9
    uv = np.full((len(P), 2), -1e9)
    uv[ok] = q[ok, :2] / q[ok, 2:3] * [WORK_W, WORK_H]
    l = horizon(H)
    side = (uv / [WORK_W, WORK_H]) @ l[:2] + l[2]
    ok &= (uv[:, 0] >= margin) & (uv[:, 0] <= WORK_W - 1 - margin)
    ok &= (uv[:, 1] >= margin) & (uv[:, 1] <= WORK_H - 1 - margin)
    ok &= side > 0.02 * np.hypot(l[0], l[1])  # у самого горизонта линии ненадежны
    if exclude is not None:
        ui = np.clip(uv[:, 0], 0, WORK_W - 1).astype(int)
        vi = np.clip(uv[:, 1], 0, WORK_H - 1).astype(int)
        ok &= ~exclude[vi, ui]
    # прореживание по длине дуги в кадре, отдельно по каждой линии
    sel = np.where(ok)[0]
    if len(sel) == 0:
        return P[:0]
    seg = np.diff(uv[sel], axis=0)
    step = np.hypot(seg[:, 0], seg[:, 1])
    same = ids[sel][1:] == ids[sel][:-1]
    step = np.where(same, step, 0.0)
    arc = np.concatenate([[0.0], np.cumsum(step)])
    bucket = np.floor(arc / spacing).astype(np.int64) + ids[sel] * 10_000_000
    first = np.concatenate([[True], bucket[1:] != bucket[:-1]])
    keep = np.zeros(len(P), bool)
    keep[sel[first]] = True
    return P[keep]


# ---------------------------------------------------------------- качество и уточнение

def _quality_from(D: np.ndarray, H: np.ndarray, exclude=None) -> float:
    pts = visible_points(H, exclude=exclude)
    if len(pts) < 30:
        return 0.0
    uv = to_image(H, pts) * [WORK_W, WORK_H]
    return float((_lookup(D, uv) < GOOD_PX).mean())


def quality(frame_rgb: np.ndarray | LineMap, H: np.ndarray, exclude_boxes=None) -> float:
    """Доля видимых точек модели, лежащих ближе 3 px (в 960x540) к белой линии."""
    lm = frame_rgb if isinstance(frame_rgb, LineMap) else LineMap(frame_rgb, H)
    return _quality_from(lm.D, H, _boxes_mask(exclude_boxes))


def _control_points(pts_court: np.ndarray, H: np.ndarray) -> np.ndarray:
    """4 точки корта, задающие параметризацию: крайние видимые точки в кадре."""
    uv = to_image(H, pts_court)
    idx = [np.argmin(uv[:, 0] + uv[:, 1]), np.argmax(uv[:, 0] - uv[:, 1]),
           np.argmax(uv[:, 0] + uv[:, 1]), np.argmin(uv[:, 0] - uv[:, 1])]
    ctrl = pts_court[idx]
    # если крайние точки почти на одной прямой, берем углы видимой части корта
    q = to_image(H, ctrl) * [WORK_W, WORK_H]
    area = abs(cv2.contourArea(q.astype(np.float32)))
    if area < 0.02 * WORK_W * WORK_H:
        lo, hi = pts_court.min(0), pts_court.max(0)
        ctrl = np.array([[lo[0], lo[1]], [lo[0], hi[1]], [hi[0], hi[1]], [hi[0], lo[1]]])
    return ctrl


def _H_from_ctrl(ctrl_court: np.ndarray, ctrl_px: np.ndarray) -> np.ndarray:
    Hp = cv2.getPerspectiveTransform(ctrl_court.astype(np.float32), ctrl_px.reshape(4, 2).astype(np.float32))
    S = np.diag([1.0 / WORK_W, 1.0 / WORK_H, 1.0])
    return _norm(S @ Hp.astype(np.float64))


def _fit(D: np.ndarray, H0: np.ndarray, pts: np.ndarray, f_scale: float, prior_px: float, max_nfev: int):
    ctrl = _control_points(pts, H0)
    x0 = (to_image(H0, ctrl) * [WORK_W, WORK_H]).ravel()
    n = len(pts)
    wp = np.sqrt(n) / prior_px / 4.0
    P1 = np.c_[pts, np.ones(n)]

    def fun(x):
        try:
            Hc = _H_from_ctrl(ctrl, x)
        except cv2.error:
            return np.full(n + 8, 1e3)
        q = P1 @ Hc.T
        with np.errstate(divide="ignore", invalid="ignore"):
            uv = q[:, :2] / q[:, 2:3] * [WORK_W, WORK_H]
        r = _lookup(D, uv)
        return np.concatenate([r, (x - x0) * wp])

    res = least_squares(fun, x0, loss="soft_l1", f_scale=f_scale, method="trf",
                        diff_step=0.3 / np.maximum(np.abs(x0), 1.0), max_nfev=max_nfev)
    return _H_from_ctrl(ctrl, res.x)


def _chamfer(D: np.ndarray, H: np.ndarray, pts: np.ndarray, cap: float) -> float:
    uv = to_image(H, pts) * [WORK_W, WORK_H]
    return float(np.minimum(_lookup(D, uv), cap).mean())


def _shift(H: np.ndarray, du: float, dv: float) -> np.ndarray:
    T = np.array([[1.0, 0, du / WORK_W], [0, 1.0, dv / WORK_H], [0, 0, 1.0]])
    return _norm(T @ H)


def _area_ratio(Ha: np.ndarray, Hb: np.ndarray) -> float:
    """Во сколько раз отличается площадь корта в кадре (по сетке точек, видимых в Ha)."""
    xs, ys = np.meshgrid(np.linspace(0, L, 9), np.linspace(0, Wd, 5))
    P = np.c_[xs.ravel(), ys.ravel()]
    a, b = to_image(Ha, P), to_image(Hb, P)
    ok = (np.abs(a - 0.5) < 0.6).all(1)
    if ok.sum() < 3:
        return 1.0
    ha = cv2.contourArea(cv2.convexHull(a[ok].astype(np.float32)))
    hb = cv2.contourArea(cv2.convexHull(b[ok].astype(np.float32)))
    if min(ha, hb) <= 1e-9:
        return np.inf
    return float(max(ha, hb) / min(ha, hb))


def refine_with_lines(frame_rgb: np.ndarray | LineMap, H: np.ndarray, *, exclude_boxes=None,
                      search_px: float = 16.0) -> tuple[np.ndarray, float]:
    """Уточнение гомографии по белым линиям кадра. Возвращает (H, качество 0..1).

    frame_rgb: кадр RGB любого размера (приводится к 960x540) или готовая LineMap этого кадра.
    exclude_boxes: рамки людей (x1, y1, x2, y2 в долях), точки модели внутри них не учитываются.
    search_px: насколько далеко (в px 960x540) искать сдвиг перед подгонкой.
    Если линий не видно, возвращает исходную H и качество около 0.
    """
    H = _norm(H)
    D = (frame_rgb if isinstance(frame_rgb, LineMap) else LineMap(frame_rgb, H)).D
    excl = _boxes_mask(exclude_boxes)
    pts = visible_points(H, spacing=4.0, exclude=excl)
    if len(pts) < 30:
        return H, _quality_from(D, H, excl)
    # грубый поиск сдвига: подгонка по расстояниям сходится, только если старт близко
    best, best_s = H, _chamfer(D, H, pts, 12.0)
    step = max(4.0, search_px / 3)
    for du, dv in itertools.product(np.arange(-search_px, search_px + 0.1, step), repeat=2):
        if du == 0 and dv == 0:
            continue
        Hs = _shift(H, du, dv)
        s = _chamfer(D, Hs, pts, 12.0)
        if s < best_s - 0.05:
            best, best_s = Hs, s
    Hc = best
    for f_scale, prior, nfev in ((6.0, 60.0, 60), (2.5, 60.0, 80), (1.5, 60.0, 80)):
        pts = visible_points(Hc, spacing=4.0, exclude=excl)
        if len(pts) < 30:
            break
        Hc = _fit(D, Hc, pts, f_scale, prior, nfev)
    q = _quality_from(D, Hc, excl)
    q0 = _quality_from(D, H, excl)
    S = np.diag([WORK_W, WORK_H, 1.0])
    if q < q0 or not _spread_ok((S @ Hc)[None])[0] or _area_ratio(H, Hc) > 2.0:
        return H, q0
    return Hc, q


# ---------------------------------------------------------------- автоподсказка углов

def _hough_lines(mask: np.ndarray, top: int = 14) -> np.ndarray:
    """Длинные прямые маски линий: (n, 3) однородные прямые в px и их суммарная длина."""
    segs = cv2.HoughLinesP(mask, 1, np.pi / 360, threshold=30, minLineLength=35, maxLineGap=6)
    if segs is None:
        return np.zeros((0, 4))
    segs = segs.reshape(-1, 4).astype(float)
    th = np.arctan2(segs[:, 3] - segs[:, 1], segs[:, 2] - segs[:, 0]) % np.pi
    nrm = np.c_[-np.sin(th), np.cos(th)]
    rho = (segs[:, :2] * nrm).sum(1)
    ln = np.hypot(segs[:, 2] - segs[:, 0], segs[:, 3] - segs[:, 1])
    order = np.argsort(-ln)
    used = np.zeros(len(segs), bool)
    out = []
    for i in order:
        if used[i]:
            continue
        dth = np.abs((th - th[i] + np.pi / 2) % np.pi - np.pi / 2)
        same = (~used) & (dth < np.radians(1.5)) & (np.abs(rho * np.sign(np.cos(th - th[i])) - rho[i]) < 5)
        used |= same
        w = ln[same]
        t = th[i]
        r = float(np.average(rho[same] * np.sign(np.cos(th[same] - t)), weights=w))
        out.append((-np.sin(t), np.cos(t), -r, float(w.sum())))
        if len(out) >= top:
            break
    return np.array(out)


def _vp_families(lines: np.ndarray) -> list[np.ndarray]:
    """Делим прямые на два семейства по точкам схода (перспектива параллельных линий корта)."""
    n = len(lines)
    if n < 4:
        return []
    L3 = lines[:, :3]
    best_sets = []
    remaining = np.arange(n)
    for _ in range(2):
        if len(remaining) < 2:
            return []
        best, best_w = None, 0.0
        for i, j in itertools.combinations(remaining, 2):
            vp = np.cross(L3[i], L3[j])
            if np.abs(vp).max() < 1e-12:
                continue
            # прямая проходит через точку схода, если угол между ней и направлением на точку мал
            if abs(vp[2]) > 1e-9:
                p = vp[:2] / vp[2]
                dist = np.abs(L3[remaining] @ np.r_[p, 1.0])  # прямые нормированы: это расстояние в px
                far = np.hypot(*(p - [WORK_W / 2, WORK_H / 2]))
                inl = dist < max(3.0, 0.006 * far)
            else:  # точка схода на бесконечности: параллельные прямые
                d = vp[:2] / np.linalg.norm(vp[:2])
                inl = np.abs(L3[remaining, :2] @ d) < 0.01
            w = lines[remaining[inl], 3].sum()
            if w > best_w:
                best, best_w = remaining[inl], w
        if best is None or len(best) < 2:
            return []
        best_sets.append(best)
        remaining = np.setdiff1d(remaining, best)
    return best_sets


def _spread_ok(Hs: np.ndarray, min_px: float = 40.0) -> np.ndarray:
    """Гипотеза не схлопывает корт: длина и ширина корта в кадре не меньше min_px (Hs в px)."""
    pts = np.array([(0.0, Wd / 2, 1.0), (L, Wd / 2, 1.0), (NET, 0.0, 1.0), (NET, Wd, 1.0)])
    q = np.einsum("nij,kj->nki", Hs, pts)
    w = q[..., 2]
    uv = q[..., :2] / np.where(np.abs(w) < 1e-12, 1e-12, w)[..., None]
    a = np.hypot(*(uv[:, 0] - uv[:, 1]).T)
    b = np.hypot(*(uv[:, 2] - uv[:, 3]).T)
    # точка за камерой (w другого знака) значит, что отрезок «через бесконечность»: он длинный
    sgn = np.sign(w)
    a = np.where(sgn[:, 0] != sgn[:, 1], np.inf, a)
    b = np.where(sgn[:, 2] != sgn[:, 3], np.inf, b)
    return np.isfinite(Hs).all(axis=(1, 2)) & (a >= min_px) & (b >= min_px)


def _frame_area(H: np.ndarray, v_min: float = 0.0) -> float:
    """Какую долю кадра (ниже v_min) занимает корт (по сетке точек корта 0.25 м)."""
    xs, ys = np.meshgrid(np.arange(0, L + 0.01, 0.25), np.arange(0, Wd + 0.01, 0.25))
    P = np.c_[xs.ravel(), ys.ravel()]
    q = np.c_[P, np.ones(len(P))] @ H.T
    ok = q[:, 2] * front_sign(H) > 0
    uv = q[ok, :2] / q[ok, 2:3]
    uv = uv[(uv >= 0).all(1) & (uv <= 1).all(1) & (uv[:, 1] >= v_min)]
    if len(uv) < 3:
        return 0.0
    return float(cv2.contourArea(cv2.convexHull(uv.astype(np.float32))))


def guess_court(frame_rgb: np.ndarray, *, time_budget: float = 4.0) -> list[Pt] | None:
    """Подсказка 4 углов корта (порядок SETUP_CORNERS, доли кадра; могут быть за кадром).

    Какая половина «наша», по одному кадру не понять: это решает клик «я» (setup_homography).
    Ищем длинные белые прямые, делим их на два семейства по точкам схода, перебираем пары прямых
    каждого семейства как пары линий модели корта и оцениваем гипотезы по совпадению всех линий.
    Возвращает None, если уверенной гипотезы нет.
    """
    import time

    t_end = time.time() + time_budget
    lm = LineMap(frame_rgb)
    mask = _centerline(lm.mask)
    mask[: int(WORK_H * 0.25)] = 0  # потолок и лампы
    lines = _hough_lines(mask)
    fams = _vp_families(lines)
    if len(fams) != 2:
        return None
    X = [0.0, 0.76, 4.72, 8.68, 12.64, 13.4]
    Y = [0.0, 0.46, 5.64, 6.1]
    P, _ = _dense_court_points()
    P = P[:: max(1, len(P) // 400)]
    P1 = np.c_[P, np.ones(len(P))]
    S = np.diag([1.0 / WORK_W, 1.0 / WORK_H, 1.0])
    # прямые i, j = линии y = ya, yb (вдоль корта), k, l = линии x = xa, xb (поперек);
    # углы четырехугольника: (i,k)=(xa,ya), (i,l)=(xb,ya), (j,l)=(xb,yb), (j,k)=(xa,yb)
    src = np.array([[(xa, ya), (xb, ya), (xb, yb), (xa, yb)]
                    for ya, yb in itertools.combinations(Y, 2) for xa, xb in itertools.combinations(X, 2)], np.float32)
    cand = []
    for fa, fb in ((fams[0], fams[1]), (fams[1], fams[0])):  # какое семейство идет вдоль корта
        for (i, j), (k, l) in itertools.product(itertools.combinations(fa, 2), itertools.combinations(fb, 2)):
            if time.time() > t_end:
                break
            Li, Lj, Lk, Ll = (lines[q, :3] for q in (i, j, k, l))
            pts = [np.cross(a, b) for a, b in ((Li, Lk), (Li, Ll), (Lj, Ll), (Lj, Lk))]
            if any(abs(p[2]) < 1e-9 for p in pts):
                continue
            img = np.array([p[:2] / p[2] for p in pts])
            if np.abs(img).max() > 20 * WORK_W:
                continue
            for flip in (False, True):
                dst = (img if not flip else img[[1, 0, 3, 2]]).astype(np.float32)
                Hs = np.array([cv2.getPerspectiveTransform(sv, dst) for sv in src])
                q = P1 @ Hs.transpose(0, 2, 1)  # (n, m, 3)
                w = q[..., 2]
                uv = q[..., :2] / np.where(np.abs(w) < 1e-12, 1e-12, w)[..., None]
                sgn = np.sign(np.einsum("nij,j->ni", np.linalg.inv(Hs), [WORK_W / 2, WORK_H, 1.0])[:, 2])
                vis = (w * sgn[:, None] > 0) & (uv[..., 0] >= 2) & (uv[..., 0] < WORK_W - 3) & (uv[..., 1] >= 2) & (uv[..., 1] < WORK_H - 3)
                d = np.full(vis.shape, 10.0)
                d[vis] = _lookup(lm.D, uv[vis])
                inl = (vis & (d < 3)).sum(1)
                out = (vis & (d >= 3)).sum(1)
                score = inl - 0.5 * out
                score[~_spread_ok(Hs)] = -1e9
                # гипотеза, которую не сняла бы ни одна камера (вытянутая полоса вместо корта), не годится
                f2 = _focal2(_CENTER @ S @ Hs)
                lo, hi = FOCAL_RANGE
                score[~((f2 >= lo * lo) & (f2 <= hi * hi))] = -1e9
                for m in np.argsort(-score)[:3]:
                    if score[m] > 0:
                        cand.append((float(score[m]), S @ Hs[m]))
    if not cand:
        return None
    cand.sort(key=lambda c: -c[0])
    # разные корты (наш и соседние) дают одинаково хорошие гипотезы: берем лучшие из разных мест
    distinct, centers = [], []
    for sc, Hc in cand:
        c = to_image(Hc, [(NET, Wd / 2)])[0] * [WORK_W, WORK_H]
        if not np.isfinite(c).all() or any(np.hypot(*(c - o)) < 40 for o in centers):
            continue
        centers.append(c)
        distinct.append((sc, Hc))
        if len(distinct) >= 14:
            break
    refined = []
    for sc, Hc in distinct:
        if time.time() > t_end + 4.0:
            break
        Hr, q = refine_with_lines(lm, _norm(Hc))
        if not plausible_camera(Hr):
            continue
        n_vis = len(visible_points(Hr, spacing=4.0))
        refined.append((q * min(1.0, n_vis / 150), Hr))
    if not refined:
        return None
    top = max(v for v, _ in refined)
    if top < 0.5:
        return None
    good = [Hr for v, Hr in refined if v >= 0.7 * top]
    # наш корт обычно ближе всех к камере: больше всех занимает низ кадра. Если по этому признаку
    # два разных корта почти равны, подсказка ненадежна: лучше не подсказывать, чем подсказать не тот корт
    ranked = sorted(good, key=lambda h: -_frame_area(h, 0.5))
    best = ranked[0]
    c0 = to_image(best, [(NET, Wd / 2)])[0]
    for h in ranked[1:]:
        if np.hypot(*((to_image(h, [(NET, Wd / 2)])[0] - c0) * [WORK_W, WORK_H])) < 40:
            continue
        if _frame_area(h, 0.5) >= 0.5 * _frame_area(best, 0.5):
            return None
        break
    if not plausible_camera(best):
        return None
    best = proper(best)
    return [tuple(map(float, p)) for p in to_image(best, SETUP_CORNERS)]
