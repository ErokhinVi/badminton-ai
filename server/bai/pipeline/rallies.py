"""Волан и розыгрыши: чистка траектории, поиск розыгрышей, удары, падение и исход.

Вход: ShuttleRaw (центр пятна TrackNetV3 в каждом кадре), CameraTrack (гомография корт -> кадр
по времени), Tracks (игроки 5 кадров/с со скелетами в кадре).

Координаты корта внутренние, как их задает гомография: половина low = x < 6.7, high = x > 6.7.
Перевод в «мы/они» делает report.py по tracks.our_end, здесь его нет.

Главное правило: не выдумывать. Точка падения есть, только если волан видели лежащим на полу;
победитель есть, только если видели падение или следующую подачу. Иначе None и низкая уверенность.

Как устроено:
1. clean_shuttle: точки, чей луч не проходит через объем над кортом, выбрасываем; остальные
   склеиваем в треклеты по прогнозу скорости; медленные участки (лампы, одежда, волан в руке)
   отделяем от полета; короткие и вялые треклеты выбрасываем; одновременно летит один волан;
   лежащий волан оставляем только сразу после полета, на полу и не у запястья игрока.
2. find_rallies: сетка времени 0.1 с с тремя свидетельствами: полет волана, волан лег, движение
   игроков похоже на подачу (все стояли и разом двинулись). Розыгрыши — лучший набор
   непересекающихся отрезков (динамика по концам): полет внутри, подача в начале, падение в конце,
   между розыгрышами пауза не короче MIN_BETWEEN. Волан часто не виден (детектор держится за
   неподвижный белый предмет), поэтому подача по игрокам — главный признак начала.
   Удары: подача (начало) и развороты ряда x; бьющий — ближайший игрок на той половине.
   Исход по точке падения (линии парного корта, правила подачи), иначе по следующей подаче.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal, NamedTuple, Optional

import numpy as np

from .shuttle import ShuttleRaw

if TYPE_CHECKING:  # pragma: no cover
    from .camera import CameraTrack
    from .tracking import Tracks

Half = Literal["low", "high"]

L, W, NET = 13.4, 6.1, 6.7
SHORT_SERVICE = 1.98
ASPECT = 16 / 9

# Объем над кортом, где может быть наш волан (метры): корт с запасом и до 7 м в высоту.
# Камера стоит сбоку, поэтому почти любой луч проходит через этот объем; отсекаются только
# пол между камерой и кортом, все за задними линиями сбоку и выше 7 м над дальней частью.
BOX_LO = np.array([-1.0, -0.5, 0.0])
BOX_HI = np.array([L + 1.0, W + 0.5, 7.0])
MIN_DEPTH = 0.0  # м: ближе к камере волана не бывает (0 = не отсекаем)
GEO_TOL = 0.01  # доля кадра: при меньшем сдвиге корта модель камеры не пересчитываем

# Склейка точек в треклеты (координаты кадра в долях высоты, по горизонтали умножены на ASPECT).
MAX_GAP = 7  # кадров без точки внутри одного треклета
STEP = 0.10  # максимальный шаг за кадр без прогноза
TOL = 0.035  # допуск от прогноза по скорости
TOL_GAP = 0.015  # добавка к допуску на каждый пропущенный кадр
MIN_LEN = 5  # минимум точек в треклете
FILL = 3  # заполняем дыры не длиннее стольких кадров

# Скорость в кадре (изотропные единицы в секунду). Волан в полете быстрее; медленное и
# неподвижное (лампы, белая одежда, кроссовки, лежащий волан) в полет не берем.
SLOW = 0.18  # медленнее этого точка «стоит»
SLOW_MIN = 8  # кадров подряд медленно = лежит или мусор
MIN_SPEED = 0.25  # медианная скорость участка полета
MIN_RANGE = 0.05  # размах участка полета
STILL_KEEP = 1.0  # секунд лежащего волана после падения оставляем
LAND_LINK = 0.5  # с: неподвижная точка начинается не позже стольких секунд после полета
LAND_DIST = 0.05  # и не дальше от его конца

# Розыгрыши (поиск отрезков: константы у find_rallies).
EXIT_V = 0.8  # доля высоты: волан, ушедший вниз за кадр ниже этого, упал у камеры
NEXT_SERVE_GAP = 20.0  # с: дальше следующую подачу не используем (между розыгрышами обычно < 14 с)
LAST_GUARD = 0.6  # с: такой последний «удар» перед падением без бьющего рядом не считаем
LEAD_BLIP = 0.5  # с: короткий треклет перед подачей, который не перелетает сетку, = посторонний блик,
LEAD_JUMP = 0.25  # если следующий треклет начинается далеко от его конца (доля высоты кадра)
LEAD_GAP = 0.1  # после паузы не короче этой (с) и сам перелетает сетку


class ShotRaw(NamedTuple):
    t: float
    half: Half  # половина корта бьющего
    hitter: Optional[str]  # PlayerId или None
    at: Optional[tuple[float, float]]  # где стоял бьющий, координаты корта


@dataclass
class RallyRaw:
    t0: float
    t1: float
    shots: list[ShotRaw] = field(default_factory=list)
    landing: Optional[tuple[float, float]] = None
    end_kind: str = "unknown"  # in | out | net | fault | unknown
    winner_half: Optional[Half] = None
    confidence: float = 0.0
    track: list[list[tuple[float, float, float]]] = field(default_factory=list)
    # подающая половина: shots[0].half, если подачу видели; иначе None (первый видимый удар не подача)
    server_half: Optional[Half] = None


@dataclass
class Shuttle:
    """Чистая траектория по кадрам исходного видео. NaN = точки нет."""

    fps: float
    t: np.ndarray  # (N,) секунды
    u: np.ndarray  # (N,) доля ширины кадра
    v: np.ndarray  # (N,) доля высоты кадра
    real: np.ndarray  # (N,) bool: точка детектора (не заполненная)
    track: np.ndarray  # (N,) int32: номер треклета, -1 нет
    still: np.ndarray  # (N,) bool: волан лежит (сразу после падения)


# ---------------------------------------------------------------- геометрия камеры


def _decompose(Hp: np.ndarray, f: float, aspect: float) -> tuple[np.ndarray, np.ndarray]:
    """Поворот (собственный) и сдвиг камеры с фокусом f по гомографии пола в «пикселях высоты»."""
    K = np.array([[f, 0, aspect / 2], [0, f, 0.5], [0, 0, 1.0]])
    M = np.linalg.inv(K) @ Hp
    lam = 2 / (np.linalg.norm(M[:, 0]) + np.linalg.norm(M[:, 1]))
    if (M @ np.array([NET, W / 2, 1.0]))[2] < 0:
        lam = -lam
    r1, r2, t = lam * M[:, 0], lam * M[:, 1], lam * M[:, 2]
    U, _, Vt = np.linalg.svd(np.stack([r1, r2, np.cross(r1, r2)], 1))
    R = U @ Vt
    if np.linalg.det(R) < 0:
        R = U @ np.diag([1, 1, -1]) @ Vt
    return R, t


def camera_from_h(H: np.ndarray, aspect: float = ASPECT) -> np.ndarray | None:
    """Матрица камеры 3x4 (корт x, y, z вверх -> кадр в долях) по гомографии пола.

    Модель: квадратные пиксели, главная точка около центра кадра (у телефонов она бывает сдвинута).
    Начальное приближение из разложения гомографии, дальше подгонка фокуса, главной точки, поворота
    и положения камеры под видимую часть корта. None, если гомография на камеру не похожа.
    """
    import cv2
    from scipy.optimize import least_squares

    H = np.asarray(H, float)
    if H.shape != (3, 3) or not np.isfinite(H).all():
        return None
    H = H / H[2, 2] if abs(H[2, 2]) > 1e-12 else H / np.linalg.norm(H)
    # видимые точки пола: сетка по корту с небольшим запасом, попавшая в кадр перед камерой
    g = np.array([(x, y) for x in np.arange(-0.5, L + 0.51, 0.5) for y in np.arange(-0.5, W + 0.51, 0.5)])
    q = np.c_[g, np.ones(len(g))] @ H.T
    with np.errstate(divide="ignore", invalid="ignore"):
        uv = q[:, :2] / q[:, 2:3]
    inside = (uv > 0).all(1) & (uv < 1).all(1)
    if inside.sum() < 6:
        return None
    sgn = np.sign(np.median(q[inside, 2]))
    vis = inside & (q[:, 2] * sgn > 0)
    if vis.sum() < 6:
        return None
    G = np.c_[g[vis], np.zeros(vis.sum())]
    target = uv[vis] * [aspect, 1.0]
    Hp = np.diag([aspect, 1.0, 1.0]) @ H

    def proj(p: np.ndarray) -> np.ndarray:
        cam = G @ cv2.Rodrigues(p[1:4])[0].T + p[4:7]
        f = np.exp(np.clip(p[0], -5.0, 5.0))
        return np.stack([f * cam[:, 0] / cam[:, 2] + p[7], f * cam[:, 1] / cam[:, 2] + p[8]], 1)

    def resid(p: np.ndarray) -> np.ndarray:
        return np.r_[(proj(p) - target).ravel(), 0.05 * (p[7] - aspect / 2), 0.05 * (p[8] - 0.5)]

    best = None
    for f0 in (0.85, 1.4, 0.6, 2.2):
        R0, t0 = _decompose(Hp, f0, aspect)
        x0 = np.r_[np.log(f0), cv2.Rodrigues(R0)[0].ravel(), t0, aspect / 2, 0.5]
        try:
            res = least_squares(resid, x0, method="lm", max_nfev=800)
        except ValueError:
            continue
        cam = G @ cv2.Rodrigues(res.x[1:4])[0].T + res.x[4:7]
        if (cam[:, 2] <= 0).any() or not np.isfinite(res.x).all():
            continue
        if best is None or res.cost < best.cost:
            best = res
        if np.sqrt(((proj(best.x) - target) ** 2).mean()) < 0.003:  # уже сошлось, остальные старты не нужны
            break
    if best is None:
        return None
    e = proj(best.x) - target
    if np.sqrt((e**2).mean()) > 0.02 or np.abs(e).max() > 0.06:
        return None
    p = best.x
    Rm = cv2.Rodrigues(p[1:4])[0]
    t = p[4:7]
    if (-Rm.T @ t)[2] < 0:  # ось z корта должна смотреть вверх: камера над полом
        Rm = Rm.copy()
        Rm[:, 2] *= -1
    f = float(np.exp(p[0]))
    K = np.array([[f, 0, p[7]], [0, f, p[8]], [0, 0, 1.0]])
    return np.diag([1 / aspect, 1.0, 1.0]) @ K @ np.hstack([Rm, t[:, None]])


def _rays(P: np.ndarray, u: np.ndarray, v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Центр камеры и направления лучей (N, 3): точка луча X = C + s * D, s > 0 перед камерой."""
    M = P[:, :3]
    Minv = np.linalg.inv(M)
    C = -Minv @ P[:, 3]
    D = (Minv @ np.stack([u, v, np.ones_like(u)])).T
    return C, D


def _box_interval(C: np.ndarray, D: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Отрезок луча [s_in, s_out] внутри объема над кортом; s_out < s_in, если луч его не задевает."""
    with np.errstate(divide="ignore", invalid="ignore"):
        a = (BOX_LO[None] - C[None]) / D
        b = (BOX_HI[None] - C[None]) / D
    lo = np.where(np.isnan(a), -np.inf, np.minimum(a, b))
    hi = np.where(np.isnan(a), np.inf, np.maximum(a, b))
    s_in = np.maximum(lo.max(1), 0.0)
    s_out = hi.min(1)
    return s_in, s_out


def _to_court(H: np.ndarray, u: float, v: float) -> tuple[float, float] | None:
    q = np.linalg.inv(H) @ np.array([u, v, 1.0])
    if abs(q[2]) < 1e-12:
        return None
    x, y = q[0] / q[2], q[1] / q[2]
    # точка за линией горизонта дает «пол позади камеры»: проверяем обратной проекцией
    back = H @ np.array([x, y, 1.0])
    if back[2] * q[2] <= 0 or not np.isfinite([x, y]).all():
        return None
    return float(x), float(y)


class _Geo:
    """Камера на отрезке времени: гомография пола, матрица 3x4 и оценка положения точек кадра."""

    def __init__(self, H: np.ndarray, aspect: float):
        self.H = np.asarray(H, float)
        self.P = camera_from_h(self.H, aspect)

    def in_volume(self, u: np.ndarray, v: np.ndarray) -> np.ndarray:
        if self.P is None:
            return np.ones(len(u), bool)
        C, D = _rays(self.P, u, v)
        s_in, s_out = _box_interval(C, D)
        far = s_out * np.linalg.norm(D, axis=1)
        return (s_out > s_in) & (far >= MIN_DEPTH)

    def along(self, u: np.ndarray, v: np.ndarray) -> np.ndarray:
        """Примерная координата x (вдоль корта) точки кадра: точка луча над средней линией корта."""
        if self.P is None:
            out = np.full(len(u), np.nan)
            for i, (a, b) in enumerate(zip(u, v)):
                c = _to_court(self.H, a, b)
                if c:
                    out[i] = c[0]
            return out
        C, D = _rays(self.P, u, v)
        s_in, s_out = _box_interval(C, D)
        with np.errstate(divide="ignore", invalid="ignore"):
            s = (W / 2 - C[1]) / D[:, 1]
        s = np.where(np.isfinite(s), s, (s_in + s_out) / 2)
        ok = s_out > s_in
        s = np.where(ok, np.clip(s, s_in, s_out), s)
        x = C[0] + s * D[:, 0]
        return np.where(ok & (s > 0), x, np.nan)


_PROBE = np.array([[0.0, 0.0], [0.0, W], [NET, 0.0], [NET, W], [L, 0.0], [L, W], [3.35, W / 2], [10.05, W / 2]])


def _geo_per_frame(cam, t: np.ndarray, aspect: float, need: np.ndarray | None = None,
                   step: float = 0.5) -> tuple[np.ndarray, list[_Geo]]:
    """Для каждого кадра номер геометрии (-1 = камера непригодна). H берем раз в step секунд
    и только там, где есть точки (need). Модель камеры переиспользуем, пока корт в кадре
    сдвинулся меньше GEO_TOL; для проекции на пол потом берется точная H момента."""
    n = len(t)
    gi = np.full(n, -1, np.int32)
    geos: list[_Geo] = []
    if n == 0:
        return gi, geos
    grid = np.arange(0.0, t[-1] + step, step)
    k = np.clip(np.round(t / step).astype(int), 0, len(grid) - 1)
    want = np.zeros(len(grid), bool)
    want[np.unique(k if need is None else k[need])] = True
    idx = np.full(len(grid), -1, np.int32)
    keys: list[tuple[np.ndarray, np.ndarray]] = []
    for j in np.flatnonzero(want):
        H = cam.H_at(float(grid[j]))
        if H is None:
            continue
        H = np.asarray(H, float)
        q = np.c_[_PROBE, np.ones(len(_PROBE))] @ H.T
        with np.errstate(divide="ignore", invalid="ignore"):
            key = q[:, :2] / q[:, 2:3]
        vis = np.isfinite(key).all(1) & (np.abs(key - 0.5) < 0.7).all(1)
        found = -1
        for gidx in range(len(keys) - 1, max(-1, len(keys) - 30), -1):
            kk, kv = keys[gidx]
            both = vis & kv
            if both.sum() >= 3 and np.abs(key[both] - kk[both]).max() < GEO_TOL:
                found = gidx
                break
        if found < 0:
            geos.append(_Geo(H, aspect))
            keys.append((key, vis))
            found = len(geos) - 1
        idx[j] = found
    gi[:] = idx[k]
    return gi, geos


# ---------------------------------------------------------------- чистка


def _link(p: np.ndarray, ok: np.ndarray) -> np.ndarray:
    """Склейка точек кадров в треклеты по прогнозу скорости. p: (N, 2) изотропные координаты."""
    n = len(p)
    ids = np.full(n, -1, np.int32)
    active: list[dict] = []
    next_id = 0
    for i in np.flatnonzero(ok):
        best, best_d = None, np.inf
        keep = []
        for tr in active:
            gap = i - tr["last"]
            if gap > MAX_GAP:
                continue
            keep.append(tr)
            step_d = np.linalg.norm(p[i] - tr["pos"])
            if step_d > STEP * gap:
                continue
            if tr["vel"] is not None:
                d = np.linalg.norm(p[i] - (tr["pos"] + tr["vel"] * gap))
                if d > TOL + TOL_GAP * gap and step_d > TOL:
                    continue
            else:
                d = step_d
            if d < best_d:
                best, best_d = tr, d
        active = keep
        if best is None:
            best = {"id": next_id, "last": i, "pos": p[i], "vel": None}
            next_id += 1
            active.append(best)
        else:
            gap = i - best["last"]
            vel = (p[i] - best["pos"]) / gap
            best["vel"] = vel if best["vel"] is None else 0.5 * vel + 0.5 * best["vel"]
            best["last"], best["pos"] = i, p[i]
        ids[i] = best["id"]
    return ids


def _speeds(p: np.ndarray, idx: np.ndarray, fps: float) -> np.ndarray:
    """Скорость в каждой точке треклета (кадры idx): медиана шагов в окне +-3 точки, ед/с."""
    m = len(idx)
    if m < 2:
        return np.zeros(m)
    steps = np.linalg.norm(np.diff(p[idx], axis=0), axis=1) / np.diff(idx) * fps
    sp = np.empty(m)
    for j in range(m):
        sp[j] = np.median(steps[max(0, j - 3) : min(m - 1, j + 3)])
    return sp


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """Серии True: список (начало, конец включительно)."""
    out = []
    j, m = 0, len(mask)
    while j < m:
        if mask[j]:
            k = j
            while k + 1 < m and mask[k + 1]:
                k += 1
            out.append((j, k))
            j = k + 1
        else:
            j += 1
    return out


def _on_floor(geo: _Geo, u: float, v: float, margin: float = 1.5) -> bool:
    c = _to_court(geo.H, u, v)
    return c is not None and -margin <= c[0] <= L + margin and -margin <= c[1] <= W + margin


def clean_shuttle(raw: ShuttleRaw, cam: "CameraTrack", tracks: "Tracks", *, aspect: float = ASPECT) -> Shuttle:
    """Только наш корт, без выбросов; короткие дыры (<= 3 кадров) внутри полета заполнены."""
    n = len(raw.x)
    fps = float(raw.fps)
    t = np.arange(n) / fps
    u = raw.x.astype(float)
    v = raw.y.astype(float)
    ok = raw.vis.astype(bool) & np.isfinite(u) & np.isfinite(v)
    gi, geos = _geo_per_frame(cam, t, aspect, need=ok)
    ok &= gi >= 0
    for k, g in enumerate(geos):
        sel = ok & (gi == k)
        if sel.any():
            ok[sel] = g.in_volume(u[sel], v[sel])

    p = np.stack([u * aspect, v], 1)
    ids = _link(p, ok)

    keep = np.zeros(n, bool)
    still = np.zeros(n, bool)
    parts = []  # (кадры, лежит?) по треклетам в порядке времени
    for tid in np.unique(ids[ids >= 0]):
        idx = np.flatnonzero(ids == tid)
        if len(idx) < MIN_LEN:
            continue
        slow = _speeds(p, idx, fps) < SLOW
        lying = np.zeros(len(idx), bool)
        for j, k in _runs(slow):
            if idx[k] - idx[j] + 1 >= SLOW_MIN:
                lying[j : k + 1] = True
        for j, k in _runs(~lying):
            parts.append((idx[j : k + 1], False))
        for j, k in _runs(lying):
            parts.append((idx[j : k + 1], True))
    parts.sort(key=lambda x: x[0][0])

    def flying(fr: np.ndarray) -> bool:
        if len(fr) < MIN_LEN:
            return False
        steps = np.linalg.norm(np.diff(p[fr], axis=0), axis=1) / np.diff(fr) * fps
        return np.median(steps) >= MIN_SPEED and np.linalg.norm(p[fr].max(0) - p[fr].min(0)) >= MIN_RANGE

    # Волан один: если два полета идут одновременно (детектор прыгает между нашим и чужим),
    # оставляем более длинный, у второго убираем общее время.
    flights = sorted((fr for fr, ly in parts if not ly and flying(fr)), key=len, reverse=True)
    chosen: list[np.ndarray] = []
    for fr in flights:
        span = np.zeros(n, bool)
        for c in chosen:
            if c[0] <= fr[-1] and fr[0] <= c[-1]:
                span[c[0] : c[-1] + 1] = True
        rest = fr[~span[fr]]
        if len(rest) == len(fr):
            chosen.append(fr)
        elif len(rest):
            chosen += [q for q in np.split(rest, np.flatnonzero(np.diff(rest) > MAX_GAP) + 1) if flying(q)]
    parts = [(c, False) for c in chosen] + [(fr, True) for fr, ly in parts if ly]
    parts.sort(key=lambda x: x[0][0])

    flight_ends: list[tuple[int, np.ndarray]] = []  # конец каждого полета: кадр и точка
    for fr, is_lying in parts:
        if not is_lying:
            keep[fr] = True
            flight_ends.append((int(fr[-1]), p[fr[-1]]))
            continue
        # лежит: оставляем только сразу после полета (тот же треклет или рядом по месту) и на полу
        f0 = int(fr[0])
        prev = [e for e in flight_ends if 0 < f0 - e[0] <= LAND_LINK * fps]
        if not any(np.linalg.norm(p[f0] - e[1]) < LAND_DIST or ids[e[0]] == ids[f0] for e in prev):
            continue
        g = geos[gi[f0]] if gi[f0] >= 0 else None
        if g is None or not _on_floor(g, u[f0], v[f0]):
            continue
        if _in_hand(tracks, float(t[f0]), u[f0], v[f0], aspect):  # поймали, а не упал
            continue
        fr = fr[fr < f0 + STILL_KEEP * fps]
        keep[fr] = True
        still[fr] = True

    out_u = np.where(keep, u, np.nan)
    out_v = np.where(keep, v, np.nan)
    real = keep.copy()
    track = np.where(keep, ids, -1).astype(np.int32)
    # заполняем короткие дыры внутри одного треклета (не внутри «лежит»)
    kept = np.flatnonzero(keep)
    for a, b in zip(kept[:-1], kept[1:]):
        if 1 < b - a <= FILL + 1 and track[a] == track[b] and not still[a] and not still[b]:
            for i in range(a + 1, b):
                w = (i - a) / (b - a)
                out_u[i] = (1 - w) * u[a] + w * u[b]
                out_v[i] = (1 - w) * v[a] + w * v[b]
                track[i] = track[a]
    return Shuttle(fps, t, out_u, out_v, real, track, still)


# ---------------------------------------------------------------- розыгрыши


TURN_MIN = 0.8  # м: разворот вдоль корта меньше этого считаем дрожанием
HIT_REACH = 0.8  # доля роста игрока в кадре: так далеко от запястья волан еще считаем ударом
HIT_DT = 0.25  # с: скелет берем не дальше этого от момента удара
HAND_REACH = 0.3  # доля роста: волан так близко к запястью считаем «в руке»
LINE_TOL = 0.08  # м: ближе к линии не уверены, в поле или аут
NET_ZONE = 1.0  # м от сетки: падение на стороне бьющего здесь = сетка
# Волан в сетке камера видит на фоне дальней половины, и проекция на пол уводит его за сетку.
# «Падение» на дальней половине ближе NET_FAR к сетке считаем сеткой (очко дальней половине), но
# без уверенности. Дальше от сетки это обычное падение: на m1 и m2 из 9 таких падений в 0.5-1.5 м
# за сеткой 8 были в поле (проиграла дальняя половина), так что прежняя зона 2.5 м была ошибкой.
NET_FAR = 0.4
OUT_CONF = 0.35  # аут по проекции часто ложный (на m1, m2 верен 1 из 5): только слабое свидетельство
SHORT_MARGIN = 0.3  # м: подача короче линии подачи на столько — точно не долетела


def _player_at(tracks, pid: str, t: float):
    times = np.asarray(tracks.times, float)
    if len(times) == 0:
        return None
    k = int(np.clip(np.searchsorted(times, t), 1, len(times) - 1))
    k = k - 1 if abs(times[k - 1] - t) <= abs(times[k] - t) else k
    if abs(times[k] - t) > HIT_DT:
        return None
    kp = np.asarray(tracks.img[pid][k], float)
    if not np.isfinite(kp[:, :2]).any():
        return None
    return kp


def _feet(kp: np.ndarray) -> np.ndarray | None:
    a = kp[[15, 16]]
    a = a[(a[:, 2] > 0.2) & np.isfinite(a[:, 0])]
    return a[:, :2].mean(0) if len(a) else None


def _body(kp: np.ndarray) -> tuple[np.ndarray, float] | None:
    """Точка между стоп и рост игрока в кадре (доли высоты)."""
    feet = _feet(kp)
    head = kp[[0, 5, 6]]
    head = head[(head[:, 2] > 0.2) & np.isfinite(head[:, 0])]
    if feet is None or not len(head):
        return None
    return feet, abs(feet[1] - head[:, 1].mean()) * 1.15


def _wrist_dist(kp: np.ndarray, u: float, v: float, aspect: float) -> float:
    wr = kp[[9, 10]]
    wr = wr[(wr[:, 2] > 0.2) & np.isfinite(wr[:, 0])]
    if not len(wr):
        return np.inf
    return float(np.min(np.hypot((wr[:, 0] - u) * aspect, wr[:, 1] - v)))


def _in_hand(tracks, t: float, u: float, v: float, aspect: float) -> bool:
    """Волан у запястья игрока (держат в руке), а не лежит на полу."""
    for pid in getattr(tracks, "img", {}) or {}:
        kp = _player_at(tracks, pid, t)
        if kp is None:
            continue
        b = _body(kp)
        if b is not None and _wrist_dist(kp, u, v, aspect) < HAND_REACH * b[1]:
            return True
    return False


def _floor_h(cam, t: float, geo: _Geo) -> np.ndarray:
    """Точная гомография пола в момент t (модель камеры может быть от соседнего момента)."""
    H = cam.H_at(float(t))
    return geo.H if H is None else np.asarray(H, float)


def _hitter(tracks, t: float, uv: np.ndarray, half: Half, H: np.ndarray, aspect: float):
    """Ближайший к волану игрок на половине half: (id, где стоял) или (None, None)."""
    best, best_d = None, np.inf
    for pid in getattr(tracks, "img", {}) or {}:
        kp = _player_at(tracks, pid, t)
        if kp is None:
            continue
        b = _body(kp)
        if b is None:
            continue
        feet, hgt = b
        at = _to_court(H, float(feet[0]), float(feet[1]))
        if at is None or (at[0] < NET) != (half == "low"):
            continue
        d = _wrist_dist(kp, float(uv[0]), float(uv[1]), aspect)
        if d <= max(HIT_REACH * hgt, 0.04) and d / max(hgt, 1e-3) < best_d:
            best, best_d = (pid, (round(at[0], 2), round(at[1], 2))), d / max(hgt, 1e-3)
    return best if best else (None, None)


def _zigzag(x: np.ndarray) -> tuple[int, list[tuple[int, int]]]:
    """Направление первого перелета (+1 к x = 13.4, -1 к 0, 0 не ясно) и развороты ряда x.

    Разворот засчитываем, когда ряд отошел от своего экстремума на TURN_MIN;
    возвращаем (позиция экстремума, +1 максимум / -1 минимум).
    """
    turns: list[tuple[int, int]] = []
    first = direction = 0
    lo_i = hi_i = ext_i = 0
    for i in range(1, len(x)):
        if direction == 0:
            hi_i = i if x[i] > x[hi_i] else hi_i
            lo_i = i if x[i] < x[lo_i] else lo_i
            if x[hi_i] - x[lo_i] >= TURN_MIN:
                direction, ext_i = (1, hi_i) if hi_i > lo_i else (-1, lo_i)
                first = direction
            continue
        if (x[i] - x[ext_i]) * direction > 0:
            ext_i = i
        elif abs(x[i] - x[ext_i]) >= TURN_MIN:
            turns.append((ext_i, direction))
            direction, ext_i = -direction, i
    return first, turns


def _crossings(x: np.ndarray, hyst: float = 0.5) -> int:
    """Сколько раз ряд x перешел через сетку (с запасом hyst, чтобы дрожание у сетки не считалось)."""
    side, n = 0, 0
    for xi in x:
        s = 1 if xi > NET + hyst else -1 if xi < NET - hyst else 0
        if s and side and s != side:
            n += 1
        side = s or side
    return n


def _in_court(x: float, y: float) -> int:
    """+1 в поле, -1 аут, 0 у линии (не уверены). Линии парного корта."""
    d = min(x, L - x, y, W - y)
    if abs(d) < LINE_TOL:
        return 0
    return 1 if d > 0 else -1


def _other(h: Half) -> Half:
    return "high" if h == "low" else "low"


def _segments(sh: Shuttle, a: int, b: int) -> list[list[tuple[float, float, float]]]:
    idx = [i for i in range(a, b + 1) if sh.real[i] and np.isfinite(sh.u[i])]
    segs: list[list[tuple[float, float, float]]] = []
    prev = None
    for i in idx:
        if prev is None or i - prev > 3:
            segs.append([])
        segs[-1].append((round(float(sh.t[i]), 3), round(float(sh.u[i]), 4), round(float(sh.v[i]), 4)))
        prev = i
    return [s for s in segs if len(s) >= 2]


def _our_end_at(tracks, t: float) -> float:
    oe = getattr(tracks, "our_end", None)
    times = np.asarray(getattr(tracks, "times", []), float)
    if oe is None or len(times) == 0:
        return 1.0
    k = int(np.clip(np.searchsorted(times, t), 0, len(times) - 1))
    return float(oe[k])


# ---------------------------------------------------------------- активность игроков

ACT_SMOOTH = 3  # кадров треков (5 в секунду) в сглаживании скорости
ACT_CAP = 8.0  # м/с: быстрее не бегают, это ошибка трека
SERVE_PRE = 1.0  # с перед подачей: все стоят в стойках
SERVE_POST = (0.2, 1.2)  # с после подачи: все двинулись
SERVE_LAG = 0.2  # с: всплеск движения по трекам (5 кадров/с, сглаживание) запаздывает за подачей


def _activity(tracks) -> tuple[np.ndarray, np.ndarray]:
    """Средняя скорость игроков нашего корта (м/с) в кадрах треков; NaN, где видно мало игроков.

    Личности не нужны: скорость каждого места трека сглаживаем по ACT_SMOOTH кадрам и усредняем
    по видимым (пара: хотя бы трое из четырех, одиночка: оба).
    """
    times = np.asarray(getattr(tracks, "times", []), float)
    pos = getattr(tracks, "pos", None) or {}
    if len(times) < 3 or not pos:
        return times, np.full(len(times), np.nan)
    from scipy.ndimage import uniform_filter1d

    P = np.stack([np.asarray(pos[p], float) for p in pos], 1)  # (T, n, 2)
    V = np.full(P.shape[:2], np.nan)
    with np.errstate(invalid="ignore"):
        V[1:] = np.linalg.norm(np.diff(P, axis=0), axis=2) / np.maximum(np.diff(times), 1e-3)[:, None]
    oe = getattr(tracks, "our_end", None)
    if oe is not None and len(oe) == len(times):
        V[1:][np.diff(np.asarray(oe, float)) != 0] = np.nan  # смена сторон: координаты развернуты
    V = np.minimum(V, ACT_CAP)
    ok = np.isfinite(V).astype(float)
    w = uniform_filter1d(ok, ACT_SMOOTH, axis=0, mode="constant")
    s = uniform_filter1d(np.where(ok > 0, V, 0.0), ACT_SMOOTH, axis=0, mode="constant") / np.maximum(w, 1e-9)
    s[w < 0.3] = np.nan
    n = np.isfinite(s).sum(1)
    need = max(1, P.shape[1] - 1)
    act = np.where(n >= need, np.where(np.isfinite(s), s, 0.0).sum(1) / np.maximum(n, 1), np.nan)
    return times, act


def _serve_evidence(times: np.ndarray, act: np.ndarray, grid: np.ndarray) -> np.ndarray:
    """Насколько момент grid похож на подачу, по движению игроков (примерно лог-отношение правдоподобий).

    Перед подачей все четверо стоят 1-2 с (подающий и принимающий в стойках, партнеры на местах),
    сразу после подачи все двигаются. В паузе кто-то почти всегда ходит (за воланом, на место).
    Шкала оценена по матчу m1 (доля моментов подачи и остальных моментов с такими «до» и «прирост»):
    спокойно (< 0.3 м/с) и прирост > 0.6 м/с — около +2.6; до подачи ходят (> 0.7 м/с) — от -1 до -3.
    """
    out = np.zeros(len(grid))
    T = len(times)
    if T < 8 or not np.isfinite(act).any():
        return out
    dt = float(np.median(np.diff(times)))
    kpre = max(1, round(SERVE_PRE / dt))
    k0, k1 = round(SERVE_POST[0] / dt), round(SERVE_POST[1] / dt) + 1
    f = np.isfinite(act)
    cs = np.r_[0.0, np.cumsum(np.where(f, act, 0.0))]
    cn = np.r_[0, np.cumsum(f)]
    i = np.arange(T)
    lo = np.clip(i - kpre, 0, T)
    a, b = np.clip(i + k0, 0, T), np.clip(i + k1, 0, T)
    n_pre, n_post = cn[i] - cn[lo], cn[b] - cn[a]
    with np.errstate(invalid="ignore", divide="ignore"):
        pre = (cs[i] - cs[lo]) / n_pre
        rise = (cs[b] - cs[a]) / n_post - pre
    calm = np.where(pre < 0.3, 1.0, np.where(pre < 0.5, 0.6, np.where(pre < 0.7, 0.0, -1.0)))
    s = np.where(calm > 0, calm * np.clip((rise - 0.1) / 0.5, 0, 1) * 2.6 - 0.3 * (rise < 0.3), calm * 2.5)
    s[(n_pre < 0.6 * kpre) | (n_post < 0.6 * (k1 - k0)) | ~np.isfinite(s)] = 0.0
    return np.interp(grid + SERVE_LAG, times, s, left=0.0, right=0.0)


# Розыгрыш по позам игроков: логистическая модель по трем признакам, обучена на матче m1
# (доля шагов розыгрыша 0.29), на матче m2 различает розыгрыш и паузу с AUC 0.88.
# В розыгрыше запястья быстрые и подняты выше плеч (ракетки наготове), игроки дальше от сетки;
# в паузе руки опущены, все сходятся к сетке и за воланом.
PLAY_COEF = (17.6, 11.3, 0.62)  # скорость запястий (рост/0.2 с), запястья над плечами (рост), до сетки (м)
PLAY_BIAS = -3.97 + 0.72  # свободный член минус априорный логит доли розыгрышей
PLAY_SMOOTH = 11  # кадров треков (2.2 с)
PLAY_CLIP = (-1.5, 4.0)  # поза — вспомогательный признак: «не похоже на розыгрыш» не перевешивает полет


def _pose_llr(tracks, aspect: float = ASPECT) -> tuple[np.ndarray, np.ndarray]:
    """Лог-отношение правдоподобий «идет розыгрыш» по позам игроков в кадрах треков; 0, где не видно."""
    times = np.asarray(getattr(tracks, "times", []), float)
    img = getattr(tracks, "img", None) or {}
    pos = getattr(tracks, "pos", None) or {}
    if len(times) < 3 or not img:
        return times, np.zeros(len(times))
    from scipy.ndimage import uniform_filter1d

    ids = [p for p in img if p in pos] or list(img)
    K = np.stack([np.asarray(img[p], float) for p in ids], 1)  # (T, n, 17, 3)
    with np.errstate(invalid="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        sh_y = np.nanmean(K[:, :, [5, 6], 1], 2)
        hgt = np.abs(np.nanmean(K[:, :, [15, 16], 1], 2) - sh_y)
    hgt = np.where(hgt > 0.01, hgt, np.nan)
    wr = np.full(hgt.shape, np.nan)
    up = np.full(hgt.shape, np.nan)
    for j in (9, 10):
        d = np.hypot(np.diff(K[:, :, j, 0], axis=0) * aspect, np.diff(K[:, :, j, 1], axis=0)) / hgt[1:]
        wr[1:] = np.fmax(wr[1:], np.minimum(d, 2.0))
        up = np.fmax(up, (sh_y - K[:, :, j, 1]) / hgt)
    dnet = (np.abs(np.stack([np.asarray(pos[p], float)[:, 0] for p in ids], 1) - NET)
            if all(p in pos for p in ids) else np.full(hgt.shape, np.nan))

    def smooth(x: np.ndarray) -> np.ndarray:
        ok = np.isfinite(x).astype(float)
        w = uniform_filter1d(ok, PLAY_SMOOTH, axis=0, mode="constant")
        s = uniform_filter1d(np.where(ok > 0, x, 0.0), PLAY_SMOOTH, axis=0, mode="constant") / np.maximum(w, 1e-9)
        s[w < 0.2] = np.nan
        return np.nanmean(s, 1)

    with np.errstate(all="ignore"), warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        f = np.stack([smooth(wr), smooth(up), smooth(dnet)], 1)
    z = f @ np.asarray(PLAY_COEF) + PLAY_BIAS
    return times, np.where(np.isfinite(z), np.clip(z, PLAY_CLIP[0], PLAY_CLIP[1]), 0.0)


# ---------------------------------------------------------------- разбиение на розыгрыши

SEG_STEP = 0.1  # с: шаг сетки времени
# Полет волана в шаге: лог-отношение правдоподобий «розыгрыш против паузы» (по m1: полет есть
# в 38% шагов розыгрыша и в 9% шагов паузы). Соседние шаги полета зависимы (один треклет), поэтому
# с весом FLY_W < 1.
FLY_HIT, FLY_MISS, FLY_W = 1.44, -0.38, 0.25
PLAY_W = 0.1  # вес позы игроков на шаг (признаки сглажены по 2.2 с, соседние шаги зависимы)
SERVE_W = 2.0  # вес признака подачи в начале розыгрыша
NO_SERVE = -1.5  # начала без признаков подачи (подача не видна или это не розыгрыш)
SERVE_MIN = 0.3  # признак подачи слабее этого не считаем
LAND_END = 2.5  # волан лег в конце розыгрыша
LAND_IN = 4.0  # волан лег, а «розыгрыш» продолжается: штраф (дальше перекидка или подбор)
RALLY_COST = 2.0  # цена еще одного розыгрыша (априорная редкость)
MIN_DUR, MAX_DUR = 0.5, 18.0  # с: длительность розыгрыша
MIN_BETWEEN = 5.0  # с: между концом розыгрыша и следующей подачей (в эталоне >= 5.5 с)
LEAD = 0.2  # с: удар подачи раньше всплеска движения игроков (после сдвига SERVE_LAG)
FLIGHT_LEAD = 0.05  # с: детектор подхватывает волан через кадр-другой после удара
TAIL = 0.8  # с: если падения не видели, розыгрыш обычно длится еще немного после последней точки
END_ANY = True  # конец розыгрыша в любом шаге (не только на полете или падении)
SERVE_SEEN = 0.8  # с: первый полет начался так близко к началу = видели подачу
# Игроки расслаблены (поза «не розыгрыш» с уверенностью DEAD_PL) дольше DEAD_RUN подряд — это
# пауза, даже если волан летает (подбор, перекидка): розыгрыш через такой отрезок не тянем.
# На m1/m2 такой отрезок есть внутри 3 из 126 розыгрышей и в 72-87% пауз между ними.
DEAD_PL, DEAD_RUN, DEAD_FLY = -1.0, 1.5, 0.2
# Средняя поза за отрезок не ниже KEEP_PL (игроки все время в стойках): отрезок без видимой подачи
# и без обмена через сетку все равно розыгрыш (волан просто плохо виден). На m1/m2 такие отрезки
# с позой >= 1.2 все были розыгрышами, с позой < 1 — нет.
KEEP_PL = 1.0


def _segment(F: np.ndarray, L: np.ndarray, SS: np.ndarray, ok: np.ndarray,
             PL: np.ndarray | None = None) -> list[tuple[int, int, float]]:
    """Лучший набор непересекающихся розыгрышей (шаги [a, b]) на сетке SEG_STEP: динамика по концам.

    F: полет в шаге, L: волан лег в шаге, SS: признак подачи, ok: камера пригодна.
    Оценка розыгрыша = сумма свидетельств полета + подача в начале + падение в конце
    - штраф за падение внутри - RALLY_COST; между розыгрышами не меньше MIN_BETWEEN.
    """
    from scipy.ndimage import maximum_filter1d

    T = len(F)
    emis = FLY_W * (F * FLY_HIT + (1 - F) * FLY_MISS)
    if PL is not None:
        emis = emis + PLAY_W * PL
    cs = np.r_[0.0, np.cumsum(emis)]
    csL = np.r_[0, np.cumsum(L > 0)]
    ssm = maximum_filter1d(SS, 7)  # подача в пределах +-0.3 с от начала
    start_sc = np.where(ssm > SERVE_MIN, SERVE_W * ssm, NO_SERVE)
    land_near = np.convolve((L > 0).astype(float), np.ones(9), "same") > 0
    fstart = (F > 0) & ~np.r_[False, F[:-1] > 0]
    peak = (SS > 0.5) & (SS >= maximum_filter1d(SS, 11))
    starts = np.flatnonzero((fstart | peak) & ok)
    ends = np.flatnonzero(((F > 0) | (L > 0) | (PL is not None and END_ANY)) & ok)
    mind, maxd = round(MIN_DUR / SEG_STEP), round(MAX_DUR / SEG_STEP)
    gap = round(MIN_BETWEEN / SEG_STEP)
    tail = round(0.5 / SEG_STEP)
    # последний шаг, которым кончается «мертвый» отрезок длины DEAD_RUN (до шага b): игроки все
    # время расслаблены, а волан летал не больше DEAD_FLY доли шагов (подбор, перекидка)
    D = round(DEAD_RUN / SEG_STEP)
    full = np.zeros(T, bool)
    if PL is not None and T >= D:
        cd = np.r_[0, np.cumsum(PL < DEAD_PL)]
        cf = np.r_[0, np.cumsum(F > 0)]
        full[D - 1:] = ((cd[D:] - cd[:-D]) == D) & ((cf[D:] - cf[:-D]) <= DEAD_FLY * D)
    last_full = np.maximum.accumulate(np.where(full, np.arange(T), -1))
    best = np.zeros(T + 1)
    choice: dict[int, tuple[int, int, float]] = {}
    is_end = np.zeros(T, bool)
    is_end[ends] = True
    for b in range(T):
        best[b + 1] = best[b]
        if not is_end[b]:
            continue
        first = b - maxd if last_full[b] < 0 else max(b - maxd, last_full[b] - D + 2)
        lo, hi = np.searchsorted(starts, first), np.searchsorted(starts, b - mind, side="right")
        s = starts[lo:hi]
        if not len(s):
            continue
        inner = csL[np.maximum(s, b - tail)] - csL[s]
        sc = cs[b + 1] - cs[s] + start_sc[s] + LAND_END * land_near[b] - LAND_IN * inner - RALLY_COST
        tot = best[np.maximum(0, s - gap)] + sc
        j = int(np.argmax(tot))
        if tot[j] > best[b + 1]:
            best[b + 1] = tot[j]
            choice[b + 1] = (int(s[j]), b, float(ssm[s[j]]))
    out = []
    i = T
    while i > 0:
        if i in choice and best[i] != best[i - 1]:
            a, b, ss = choice[i]
            out.append((a, b, ss))
            i = max(0, a - gap)
        else:
            i -= 1
    return out[::-1]


def find_rallies(sh: Shuttle, tracks: "Tracks", cam: "CameraTrack", *, aspect: float = ASPECT) -> list[RallyRaw]:
    """Розыгрыши: начало (подача), удары, падение, исход. Время в секундах полного видео.

    1. Сетка 0.1 с: где видели полет волана, где он лег, насколько момент похож на подачу (игроки
       стояли и разом двинулись), где камера пригодна.
    2. Разбиение динамикой (_segment): розыгрыш = отрезок с полетом, подачей в начале и падением
       в конце; между розыгрышами пауза не короче MIN_BETWEEN.
    3. Для каждого отрезка удары (подача и развороты полета вдоль корта), падение и исход;
       отрезки без подачи, падения и обмена через сетку отбрасываем (перекидка, чужой волан).
    4. Победитель без видимого падения: кто подает следующий розыгрыш.
    """
    n = len(sh.t)
    if n == 0:
        return []
    gi, geos = _geo_per_frame(cam, sh.t, aspect, need=np.isfinite(sh.u))
    has = np.isfinite(sh.u) & (gi >= 0)
    fly = has & ~sh.still
    xa = np.full(n, np.nan)
    for k, g in enumerate(geos):
        sel = fly & (gi == k)
        if sel.any():
            xa[sel] = g.along(sh.u[sel], sh.v[sel])
    fly &= np.isfinite(xa)

    T = int(np.ceil(sh.t[-1] / SEG_STEP)) + 1
    grid = np.arange(T) * SEG_STEP
    k = np.minimum((sh.t / SEG_STEP).astype(int), T - 1)
    F = np.zeros(T)  # вес полета в шаге 0..1
    L = np.zeros(T)  # волан лег или упал вниз за кадр у камеры
    for run in _runs_of(sh, fly & sh.real, 0, n - 1) if (fly & sh.real).any() else []:
        np.maximum.at(F, k[run], _piece_weight(xa[run]))
        if _exits_below(sh, run):
            L[k[run[-1]]] = 1
    land = sh.still & ~np.r_[False, sh.still[:-1]] & (gi >= 0)
    L[k[land]] = 1
    step_ok = np.array([cam.H_at(float(x)) is not None for x in grid[::5]]).repeat(5)[:T]
    ta, act = _activity(tracks)
    SS = _serve_evidence(ta, act, grid)
    SS[~step_ok] = 0.0
    tp, pl = _pose_llr(tracks, aspect)
    PL = np.interp(grid, tp, pl, left=0.0, right=0.0) if len(tp) else np.zeros(T)
    PL[~step_ok] = 0.0
    has_players = bool(getattr(tracks, "img", None))

    rallies: list[RallyRaw] = []
    for a, b, ss in _segment(F, L, SS, step_ok, PL):
        pose_ev = float(PL[a : b + 1].mean()) >= KEEP_PL
        r = _make_rally(sh, cam, tracks, geos, gi, fly, xa, a, b, ss > SERVE_MIN, has_players, aspect, pose_ev)
        if r is not None:
            rallies.append(r)
    _next_serve(rallies, tracks)
    return rallies


PIECE_SPAN = (0.3, 0.3)  # м вдоль корта: кусок полета короче почти ничего не говорит


def _piece_weight(x: np.ndarray) -> float:
    """Насколько кусок полета похож на удар нашего розыгрыша: 1, если перелетел сетку или прошел
    вдоль корта больше PIECE_SPAN[1]; 0.25, если сдвинулся меньше PIECE_SPAN[0] (блик, чужой волан,
    волан в руке); между ними 0.5."""
    span = float(np.nanmax(x) - np.nanmin(x)) if len(x) else 0.0
    if _spans_net(x) or span >= PIECE_SPAN[1]:
        return 1.0
    return 0.5 if span >= PIECE_SPAN[0] else 0.25


def _exits_below(sh: Shuttle, run: np.ndarray) -> bool:
    """Кусок полета кончается падением вниз за край кадра у камеры (дальше волана не видно)."""
    last = run[-min(6, len(run)):]
    return len(last) >= 2 and sh.v[run[-1]] > EXIT_V and sh.v[last[-1]] > sh.v[last[0]]


def _make_rally(sh: Shuttle, cam, tracks, geos, gi, fly, xa, a: int, b: int, serve_ev: bool,
                has_players: bool, aspect: float, pose_ev: bool = False) -> Optional[RallyRaw]:
    """Розыгрыш по отрезку сетки [a, b]: удары, падение, исход, трек. None, если это не розыгрыш.

    serve_ev: в начале видна подача по движению игроков; pose_ev: игроки весь отрезок в стойках."""
    fps = sh.fps
    n = len(sh.t)
    fa = int(np.clip(np.ceil(a * SEG_STEP * fps), 0, n - 1))
    fb = int(np.clip(np.floor((b + 1) * SEG_STEP * fps), 0, n - 1))
    frames = np.flatnonzero(fly[fa : fb + 1]) + fa
    if len(frames):
        fa2 = _skip_lead_blips(sh, fly, xa, int(frames[0]), int(frames[-1]))
        if fa2 > frames[0] and not serve_ev:
            frames = frames[frames >= fa2]
    lie = np.flatnonzero(sh.still[fa : fb + int(0.4 * fps) + 1]) + fa
    f_land, landing = (None, None)
    if len(lie) and len(frames) and lie[0] > frames[0]:
        f_land, landing = _landing(sh, cam, geos, gi, int(lie[0]) - 1)
    t_first = float(sh.t[frames[0]]) if len(frames) else None
    t0 = a * SEG_STEP - LEAD
    if t_first is not None and (not serve_ev or t_first - FLIGHT_LEAD < t0):
        t0 = t_first - FLIGHT_LEAD
    t0 = max(0.0, t0)
    if f_land is not None:
        t1 = float(sh.t[f_land])
        frames = frames[frames < f_land]
    elif len(frames):
        # падения не видели: розыгрыш обычно идет еще немного после последней точки,
        # кроме случая, когда волан упал вниз за край кадра у камеры
        t1 = float(sh.t[frames[-1]]) + (0.0 if _exits_below(sh, frames) else TAIL)
        if not _exits_below(sh, frames):
            t1 = max(t1, (b + 1) * SEG_STEP)
    else:
        t1 = (b + 1) * SEG_STEP + TAIL

    shots: list[ShotRaw] = []
    anchored = 0
    exchanges = 0
    if len(frames) >= 2:
        x = xa[frames]
        d0, turns = _zigzag(x)
        exchanges = _crossings(x) + len(turns)
        if d0 != 0:
            hits: list[tuple[int, Half]] = [(int(frames[0]), "low" if d0 > 0 else "high")]
            for pos, kind in turns:
                hits.append((int(frames[pos]), "high" if kind > 0 else "low"))
            for f, half in hits:
                Hf = _floor_h(cam, sh.t[f], geos[gi[f]])
                pid, at = _hitter(tracks, float(sh.t[f]), np.array([sh.u[f], sh.v[f]]), half, Hf, aspect)
                anchored += pid is not None
                shots.append(ShotRaw(round(float(sh.t[f]), 3), half, pid, at))
    # без подачи, без падения и без обмена через сетку — перекидка подающему или чужой волан,
    # если только игроки весь отрезок не стоят в игровых стойках
    if not serve_ev and not pose_ev and landing is None and exchanges < 2:
        return None
    if not serve_ev and not pose_ev and has_players and shots and anchored == 0:
        return None
    if (LAST_GUARD and f_land is not None and len(shots) > 1 and shots[-1].hitter is None
            and sh.t[f_land] - shots[-1].t < LAST_GUARD):
        shots = shots[:-1]
    served = bool(shots) and t_first is not None and t_first - t0 <= SERVE_SEEN + LEAD
    r = RallyRaw(t0=round(t0, 3), t1=round(max(t1, t0 + MIN_DUR), 3), shots=shots, landing=landing,
                 server_half=shots[0].half if served else None)
    _outcome(r, _far_half(geos[gi[f_land]]) if f_land is not None else None)
    r.track = _segments(sh, max(0, int(t0 * fps)), min(n - 1, int(r.t1 * fps)))
    return r


def _runs_of(sh: Shuttle, fly: np.ndarray, a: int, b: int) -> list[np.ndarray]:
    """Кадры полета [a, b], разбитые на треклеты (смена номера или пауза длиннее MAX_GAP)."""
    frames = np.flatnonzero(fly[a : b + 1]) + a
    cut = (np.diff(frames) > MAX_GAP) | (np.diff(sh.track[frames]) != 0)
    return np.split(frames, np.flatnonzero(cut) + 1)


def _spans_net(x: np.ndarray) -> bool:
    return bool(len(x)) and x.min() < NET - 0.5 and x.max() > NET + 0.5


def _skip_lead_blips(sh: Shuttle, fly: np.ndarray, xa: np.ndarray, a: int, b: int) -> int:
    """Начало розыгрыша без посторонних бликов перед подачей.

    Подача, если ее видно, перелетает сетку. Короткий треклет перед ней, который сам сетку
    не перелетает, отделен паузой и кончается далеко от начала следующего, — это чужой волан
    или белый предмет, а не удар (при ударе волан до и после рядом с ракеткой).
    """
    runs = _runs_of(sh, fly, a, b)
    while len(runs) >= 2:
        r0, r1 = runs[0], runs[1]
        e, s0 = r0[-1], r1[0]
        jump = np.hypot((sh.u[s0] - sh.u[e]) * ASPECT, sh.v[s0] - sh.v[e])
        if not ((r0[-1] - r0[0]) < LEAD_BLIP * sh.fps and (s0 - e) >= LEAD_GAP * sh.fps
                and jump >= LEAD_JUMP and not _spans_net(xa[r0]) and _spans_net(xa[r1])):
            break
        runs = runs[1:]
    return int(runs[0][0])


def _landing(sh: Shuttle, cam, geos: list[_Geo], gi: np.ndarray, b: int):
    """Падение сразу после кадра b: (кадр, точка корта) или (None, None), если волан лежащим не видели."""
    lie = np.flatnonzero(sh.still[b + 1 : b + 1 + int(LAND_LINK * sh.fps) + 1]) + b + 1
    if not len(lie):
        return None, None
    f = int(lie[0])
    if gi[f] < 0:  # камера в этот момент непригодна: где лег волан, не знаем
        return None, None
    run = np.flatnonzero(sh.still[f : f + 10]) + f
    c = _to_court(_floor_h(cam, sh.t[f], geos[gi[f]]), float(np.median(sh.u[run])), float(np.median(sh.v[run])))
    if c is None:
        return None, None
    return f, (round(c[0], 2), round(c[1], 2))


def _far_half(geo: _Geo) -> Optional[Half]:
    """Половина корта, дальняя от камеры."""
    if geo.P is not None:
        C, _ = _rays(geo.P, np.zeros(1), np.zeros(1))
        return "low" if C[0] > NET else "high"
    return None


def _outcome(r: RallyRaw, far: Optional[Half] = None) -> None:
    """Исход по точке падения. Без падения исход не придумываем.

    Главное правило: очко проиграла половина, где волан лег, — так и при попадании в поле,
    и при ошибке в сетку или срезке на свою сторону (так верно для 35 из 38 падений m1, m2).
    Последний удар для победителя не нужен: развороты полета часто теряются. Исключения:
    волан в сетке на фоне дальней половины (NET_FAR), явно короткая подача, аут (слабо).
    """
    if r.landing is None:
        r.end_kind, r.winner_half, r.confidence = "unknown", None, 0.1
        return
    x, y = r.landing
    land: Half = "low" if x < NET else "high"
    last = r.shots[-1].half if r.shots else None
    sure = abs(x - NET) > 0.15
    if far is not None and land == far and abs(x - NET) < NET_FAR:
        r.end_kind, r.winner_half, r.confidence = "net", land, 0.45
        return
    # подачу видели, больше ударов не было, и волан лег явно до линии подачи: ошибка подающих
    short = abs(x - NET) < SHORT_SERVICE - SHORT_MARGIN
    if len(r.shots) == 1 and r.server_half is not None and land != r.server_half and short:
        r.end_kind, r.winner_half, r.confidence = "fault", land, 0.6
        return
    inside = _in_court(x, y)
    if inside < 0:
        r.end_kind, r.winner_half, r.confidence = "out", land, OUT_CONF
        return
    if last == land:  # не перелетел: сетка или срезка на своей стороне
        r.end_kind = "net" if abs(x - NET) < NET_ZONE else "fault"
    else:
        r.end_kind = "in" if inside > 0 else "unknown"
    r.winner_half = _other(land)
    r.confidence = 0.7 if sure and inside > 0 else 0.45


NEXT_SERVE_CONF = 0.55  # победитель только по следующей подаче (на m1 верно ~70%)


def _next_serve(rallies: list[RallyRaw], tracks) -> None:
    """Подает выигравший прошлый розыгрыш: вторая, независимая подсказка о победителе.

    Подающую половину знаем, если видели подачу (server_half). Если между розыгрышами слишком
    долго (NEXT_SERVE_GAP), вероятно, мы пропустили розыгрыш, и подсказки нет. Обе подсказки
    согласны — уверенность выше; спорят — берем более надежную, но уверенность ниже порога отчета.
    """
    for r, nxt in zip(rallies[:-1], rallies[1:]):
        if nxt.server_half is None or nxt.t0 - r.t1 > NEXT_SERVE_GAP:
            continue
        swapped = _our_end_at(tracks, r.t1) != _our_end_at(tracks, nxt.t0)
        implied: Half = _other(nxt.server_half) if swapped else nxt.server_half
        if r.winner_half is None:
            r.winner_half, r.confidence = implied, NEXT_SERVE_CONF
        elif r.winner_half == implied:
            r.confidence = min(0.95, max(r.confidence, NEXT_SERVE_CONF) + 0.2)
        else:
            if NEXT_SERVE_CONF > r.confidence:
                r.winner_half = implied
            r.confidence = min(0.3, r.confidence)
