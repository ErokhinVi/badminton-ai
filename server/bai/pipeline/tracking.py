"""Игроки нашего корта: кто где стоит в каждый момент (5 раз в секунду).

1. Стопы каждого человека (середина лодыжек, иначе низ рамки) переводим в координаты корта
   через гомографию камеры; оставляем тех, кто в пределах корта ±0.8 м.
2. Внешность: HSV-гистограмма торса (по плечам и бедрам) и шорт (бедра и колени) на ключевых
   кадрах, примерно раз в секунду. По кликам шага настройки знаем, кто я и кто партнер.
3. Какая команда на какой половине (our_end): скрытая марковская цепь по внешности людей на
   каждой половине; смена сторон дорогая, поэтому случается только при устойчивых признаках
   (команды меняются сторонами между геймами).
4. Внутри половины: венгерский алгоритм между местами команды и людьми по расстоянию на корте
   (плюс внешность, когда она есть). Если после пропажи обоих игроков команды нельзя
   уверенно сказать, кто есть кто, позиция личности NaN: лучше «не знаем», чем ошибка.

Координаты в Tracks.pos развернуты так, что «мы» всегда на половине x < 6.7.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

import cv2
import numpy as np
from scipy.optimize import linear_sum_assignment

from .. import schemas
from . import court
from .camera import CameraTrack, sample_frames
from .players import PlayersRaw
from .video import VideoInfo

L, WD, NET = court.L, court.Wd, court.NET
MARGIN = 0.8  # м за линиями корта, где человек еще считается игроком
IDS = {"doubles": ("me", "partner", "opp1", "opp2"), "singles": ("me", "opp1")}
TEAM = {"me": "us", "partner": "us", "opp1": "them", "opp2": "them"}
MATE = {"me": "partner", "partner": "me", "opp1": "opp2", "opp2": "opp1"}

SPEED = 6.0  # м/с, быстрее игрок не бегает
MISS = 1.4  # цена «место команды пустое в этом кадре»
APP_W = 2.5  # вес внешности в цене назначения
SURE = 0.12  # разница расстояний внешности, после которой уверены, кто это
DISTINCT = 0.25  # прототипы партнеров ближе этого: по внешности их не различить
PROTO_RATE = 0.05  # скорость подстройки образца внешности, когда в личности уверены
SWITCH_COST = 6.0  # цена смены сторон в цепочке our_end
MIN_END_S = 60.0  # между сменами сторон проходит минимум минута (гейм не короче)


@dataclass
class Tracks:
    times: np.ndarray  # (T,) секунды, 5 кадров/с
    pos: dict[str, np.ndarray]  # (T, 2) координаты корта, «мы» на x < 6.7; NaN, если не видно или не уверены
    img: dict[str, np.ndarray]  # (T, 17, 3) точки скелета в кадре (доли) и уверенность; NaN, если нет
    our_end: np.ndarray  # (T,) +1: мы на половине x < 6.7 корта камеры (как на кадре настройки), -1: на другой
    near_end: int = 0  # какая половина корта камеры ближе к камере: +1 (x < 6.7), -1 (x > 6.7), 0 не знаем
    extra: dict = field(default_factory=dict)  # отладка: прототипы внешности, число кандидатов

    def ends(self) -> np.ndarray:
        """near/far для каждого кадра: на какой половине кадра стоим мы (как поле ends в разборе)."""
        if self.near_end == 0:
            return np.full(len(self.times), "", object)
        return np.where(self.our_end == self.near_end, "near", "far").astype(object)


# ---------------------------------------------------------------- стопы и кандидаты

ANKLE_UP = 0.045  # лодыжка выше пола примерно на 4.5% роста (8 см): иначе дальние игроки «уезжают» на полметра


def foot_point(box, kpt, conf: float = 0.3) -> tuple[float, float]:
    """Точка между стоп в кадре (доли): середина лодыжек 15, 16, если обе уверенные, иначе низ рамки.

    От лодыжек опускаемся к полу на ANKLE_UP высоты рамки, но не ниже низа рамки.
    """
    a = np.asarray(kpt)[15:17]
    if (a[:, 2] > conf).all():
        v = float(a[:, 1].mean()) + ANKLE_UP * float(box[3] - box[1])
        return float(a[:, 0].mean()), min(v, float(box[3]))
    return float((box[0] + box[2]) / 2), float(box[3])


def _out_of_bounds(xy: np.ndarray) -> np.ndarray:
    dx = np.maximum(0, np.maximum(-xy[..., 0], xy[..., 0] - L))
    dy = np.maximum(0, np.maximum(-xy[..., 1], xy[..., 1] - WD))
    return np.hypot(dx, dy)


@dataclass
class _Frame:
    det: np.ndarray  # индексы детекций в PlayersRaw
    xy: np.ndarray  # (n, 2) координаты корта камеры
    feat: list  # внешность или None


def _candidates(players: PlayersRaw, cam: CameraTrack, features: dict | None, min_score: float = 0.3) -> list[_Frame]:
    out = []
    empty = _Frame(np.zeros(0, int), np.zeros((0, 2)), [])
    for k, t in enumerate(players.times):
        a, b = int(players.off[k]), int(players.off[k + 1])
        Hm = cam.H_at(float(t))
        if Hm is None or b == a:
            out.append(empty)
            continue
        idx = np.arange(a, b)
        idx = idx[players.score[a:b] >= min_score]
        if len(idx) == 0:
            out.append(empty)
            continue
        feet = np.array([foot_point(players.box[i], players.kpt[i]) for i in idx])
        l = court.horizon(Hm)
        below = feet @ l[:2] + l[2] > 0
        xy = court.to_court(Hm, feet)
        ok = below & (_out_of_bounds(xy) <= MARGIN) & np.isfinite(xy).all(1)
        idx, xy = idx[ok], xy[ok]
        feat = [features.get(int(i)) if features else None for i in idx]
        out.append(_Frame(idx, xy, feat))
    return out


# ---------------------------------------------------------------- внешность

def torso_feature(frame_rgb: np.ndarray, kpt: np.ndarray, conf: float = 0.3) -> np.ndarray | None:
    """Внешность человека: корни HSV-гистограмм торса (плечи-бедра) и шорт (бедра-колени)."""
    h, w = frame_rgb.shape[:2]
    p = np.asarray(kpt, float)
    hsv = None
    parts = []
    for poly in ((5, 6, 12, 11), (11, 12, 14, 13)):
        if (p[list(poly), 2] < conf).any():
            parts.append(None)
            continue
        q = p[list(poly), :2] * [w, h]
        c = q.mean(0)
        q = c + 0.75 * (q - c)  # отступ от краев, чтобы не захватить пол
        hull = cv2.convexHull(np.round(q).astype(np.int32))
        mask = np.zeros((h, w), np.uint8)
        cv2.fillConvexPoly(mask, hull, 1)
        if mask.sum() < 12:
            parts.append(None)
            continue
        if hsv is None:
            hsv = cv2.cvtColor(frame_rgb, cv2.COLOR_RGB2HSV)
        hist = cv2.calcHist([hsv], [0, 1, 2], mask, [12, 4, 4], [0, 180, 0, 256, 0, 256]).ravel()
        parts.append(np.sqrt(hist / max(hist.sum(), 1e-9)))
    if parts[0] is None:
        return None
    if parts[1] is None:
        parts[1] = parts[0]
    return (np.concatenate(parts) / np.sqrt(2)).astype(np.float32)


def appearance_features(video: VideoInfo, players: PlayersRaw, every: float = 1.0,
                        progress: Callable[[float], None] | None = None) -> dict[int, np.ndarray]:
    """Внешность людей на ключевых кадрах (~раз в секунду): индекс детекции -> вектор."""
    feats: dict[int, np.ndarray] = {}
    times = players.times
    for t, frame in sample_frames(video.path, every):
        k = int(np.argmin(np.abs(times - t))) if len(times) else -1
        if k < 0 or abs(times[k] - t) > 0.12:
            continue
        for i in range(int(players.off[k]), int(players.off[k + 1])):
            if players.score[i] < 0.3:
                continue
            f = torso_feature(frame, players.kpt[i])
            if f is not None:
                feats[i] = f
        if progress and video.duration:
            progress(min(1.0, t / video.duration))
    return feats


def _d(a, b) -> float:
    return float(np.linalg.norm(np.asarray(a) - np.asarray(b)))


# ---------------------------------------------------------------- места игроков

@dataclass
class _Slot:
    name: str
    xy: np.ndarray | None = None
    t: float = -1e9
    sure: bool = False
    proto: np.ndarray | None = None
    samples: list = field(default_factory=list)
    ev: float = 0.0  # сумма свидетельств внешности «это я, а не партнер» с последнего разрыва
    margin: float = 0.0  # свидетельство последнего кадра


def _team_assign(slots: list[_Slot], fr: _Frame, cand: np.ndarray, t: float) -> dict[str, int]:
    """Назначение мест одной команды кандидатам (индексы в fr). Возвращает имя -> индекс кандидата."""
    n_s, n_c = len(slots), len(cand)
    if n_s == 0 or n_c == 0:
        return {}
    big = 1e6
    cost = np.full((n_s, n_c + n_s), big)
    for i, s in enumerate(slots):
        other = slots[1 - i] if n_s == 2 else None
        for j, c in enumerate(cand):
            xy = fr.xy[c]
            if s.xy is not None:
                dt = max(abs(t - s.t), 0.2)  # проход бывает и назад во времени
                reach = 1.0 + SPEED * dt
                d = float(np.hypot(*(xy - s.xy)))
                if d > reach and dt < 3.0:
                    continue
                cc = min(d / reach, 1.0)
            else:
                cc = 0.8
            cc += 0.6 * float(_out_of_bounds(xy))
            f = fr.feat[c]
            if f is not None and s.proto is not None and other is not None and other.proto is not None:
                if _d(s.proto, other.proto) >= DISTINCT:
                    cc += APP_W * (_d(f, s.proto) - _d(f, other.proto)) / 2
            cost[i, j] = cc
        cost[i, n_c + i] = MISS
    r, cidx = linear_sum_assignment(cost)
    out = {}
    for i, j in zip(r, cidx):
        if j < n_c and cost[i, j] < big:
            out[slots[i].name] = int(cand[j])
    return out


def _update_sureness(slots: list[_Slot], got: dict[str, int], fr: _Frame, t: float) -> None:
    """Уверенность в личности после назначения кадра (до обновления позиций мест)."""
    by = {s.name: s for s in slots}
    cont = {}
    for s in slots:
        if s.name not in got:
            continue
        xy = fr.xy[got[s.name]]
        gap = abs(t - s.t)
        cont[s.name] = s.xy is not None and gap <= 1.0 and float(np.hypot(*(xy - s.xy))) <= 1.0 + SPEED * gap
    margins = {}
    for s in slots:
        if s.name not in got:
            continue
        mate = by.get(MATE[s.name])
        f = fr.feat[got[s.name]]
        if not cont.get(s.name, False):
            s.ev = 0.0
        if (f is not None and s.proto is not None and mate is not None and mate.proto is not None
                and _d(s.proto, mate.proto) >= DISTINCT):
            fm = fr.feat[got[mate.name]] if mate.name in got else None
            if fm is not None:
                # оба видны: сравниваем пару целиком, так общий сдвиг (свет, другая половина корта)
                # не мешает понять, кто из двоих кто
                pair = (_d(f, mate.proto) + _d(fm, s.proto)) - (_d(f, s.proto) + _d(fm, mate.proto))
                margins[s.name] = pair / 2
            else:
                margins[s.name] = _d(f, mate.proto) - _d(f, s.proto)  # > 0: похож на себя, а не на партнера
            s.ev += margins[s.name]
    for s in slots:
        s.margin = margins.get(s.name, 0.0)
    # оба похожи друг на друга больше, чем на себя: личности перепутаны, меняем местами
    if len(slots) == 2 and all(n.name in got for n in slots) and all(n.ev <= -SURE for n in slots):
        a, b = slots
        got[a.name], got[b.name] = got[b.name], got[a.name]
        a.ev, b.ev = -b.ev, -a.ev
        a.sure = b.sure = True
        return
    for s in slots:
        if s.name not in got:
            continue
        mate = by.get(MATE[s.name])
        if s.ev >= SURE:
            s.sure = True
            continue
        if s.ev <= -SURE:
            # похож на партнера, но партнер уверенно опознан рядом: значит, это все-таки я
            # (переоделся, сменился свет); подстраиваем образец под новый вид
            if mate is not None and mate.name in got and mate.ev >= SURE:
                s.sure, s.ev = True, SURE
            else:
                s.sure = False
            continue
        if mate is None:  # одиночка: на половине один игрок команды
            s.sure = s.sure or cont.get(s.name, False) or s.xy is None
            continue
        if not cont.get(s.name, False):
            # вернулся после пропажи: уверены, только если партнер виден непрерывно и уверен
            s.sure = bool(mate.name in got and cont.get(mate.name, False) and mate.sure)
            continue
        # оба рядом: могли поменяться местами, и по положению этого не различить
        if mate.name in got and mate.xy is not None and s.xy is not None:
            a = fr.xy[got[s.name]]
            b = fr.xy[got[mate.name]]
            keep = np.hypot(*(a - s.xy)) + np.hypot(*(b - mate.xy))
            swap = np.hypot(*(a - mate.xy)) + np.hypot(*(b - s.xy))
            if swap - keep < 0.5:
                s.sure = False
                s.ev = 0.0


def _run(frames: list[_Frame], times: np.ndarray, order, slots: dict[str, _Slot], our_end: np.ndarray,
         collect: bool = False) -> dict[str, np.ndarray]:
    """Проход по кадрам в заданном порядке. Возвращает имя -> индекс детекции на кадр (-1 нет, -2 не уверены)."""
    F = len(times)
    res = {n: np.full(F, -1, int) for n in slots}
    teams = {"us": [s for s in slots.values() if TEAM[s.name] == "us"],
             "them": [s for s in slots.values() if TEAM[s.name] == "them"]}
    for k in order:
        fr = frames[k]
        t = float(times[k])
        if len(fr.det) == 0:
            continue
        half_a = fr.xy[:, 0] < NET
        for team, ss in teams.items():
            on_a = (our_end[k] > 0) == (team == "us")
            cand = np.where(half_a == on_a)[0]
            got = _team_assign(ss, fr, cand, t)
            _update_sureness(ss, got, fr, t)
            for s in ss:
                if s.name not in got:
                    continue
                c = got[s.name]
                s.xy, s.t = fr.xy[c].copy(), t
                res[s.name][k] = fr.det[c] if s.sure else -2
                f = fr.feat[c]
                if collect and s.sure and f is not None:
                    s.samples.append(f)
                elif s.sure and f is not None and s.proto is not None and s.margin > 0:
                    # одежда и свет меняются по ходу матча: медленно подстраиваем образец, но только
                    # по кадрам, где человек похож на себя больше, чем на партнера, и не сближая образцы
                    new = (1 - PROTO_RATE) * s.proto + PROTO_RATE * f
                    mate = slots.get(MATE[s.name])
                    if mate is None or mate.proto is None or _d(new, mate.proto) >= 2 * DISTINCT:
                        s.proto = new
    return res


# ---------------------------------------------------------------- кто есть кто на кадре настройки

def _pick(fr: _Frame, players: PlayersRaw, click, exclude=()) -> int | None:
    """Кандидат кадра, на которого нажали: рамка содержит точку (или ближайшая), индекс в fr."""
    if click is None or len(fr.det) == 0:
        return None
    u, v = click
    best, best_d = None, np.inf
    for j, i in enumerate(fr.det):
        if j in exclude:
            continue
        x1, y1, x2, y2 = players.box[i]
        dx = max(x1 - u, 0, u - x2)
        dy = max(y1 - v, 0, v - y2)
        d = np.hypot(dx, dy) + 0.05 * np.hypot(u - (x1 + x2) / 2, v - (y1 + y2) / 2)
        if d < best_d:
            best, best_d = j, d
    return best if best_d < 0.08 else None


def _setup_slots(frames, players, times, setup: schemas.SetupIn, setup_t: float, ids) -> tuple[dict, int, int]:
    """Места игроков на кадре настройки. Возвращает (места, кадр настройки, our_end на нем)."""
    order = np.argsort(np.abs(times - setup_t))[:11]  # кадр настройки или ближайшие (±1 с)
    for k0 in order:
        fr = frames[k0]
        me = _pick(fr, players, setup.me)
        if me is not None:
            break
    else:
        raise ValueError("на кадре настройки не нашли игрока, на которого нажали")
    end0 = 1 if fr.xy[me, 0] < NET else -1
    slots = {n: _Slot(n) for n in ids}
    used = {me}
    slots["me"].xy, slots["me"].t, slots["me"].sure = fr.xy[me].copy(), float(times[k0]), True
    ours = (fr.xy[:, 0] < NET) == (end0 > 0)
    if "partner" in slots:
        p = _pick(fr, players, setup.partner, exclude=used) if setup.partner else None
        if p is None:
            rest = [j for j in np.where(ours)[0] if j not in used]
            if rest:
                p = min(rest, key=lambda j: float(_out_of_bounds(fr.xy[j])) + 0.01 * np.hypot(*(fr.xy[j] - fr.xy[me])))
        if p is not None:
            used.add(p)
            slots["partner"].xy, slots["partner"].t, slots["partner"].sure = fr.xy[p].copy(), float(times[k0]), True
    opp = sorted([j for j in np.where(~ours)[0]], key=lambda j: float(_out_of_bounds(fr.xy[j])))
    opp_names = [n for n in ("opp1", "opp2") if n in slots]
    opp = sorted(opp[: len(opp_names)], key=lambda j: fr.xy[j, 1] * end0)
    for n, j in zip(opp_names, opp):
        slots[n].xy, slots[n].t, slots[n].sure = fr.xy[j].copy(), float(times[k0]), True
    return slots, int(k0), end0


def _copy_slots(slots: dict[str, _Slot]) -> dict[str, _Slot]:
    return {n: _Slot(n, None if s.xy is None else s.xy.copy(), s.t, s.sure, s.proto) for n, s in slots.items()}


# ---------------------------------------------------------------- стороны (our_end)

def _side_evidence(fr: _Frame, protos: dict[str, np.ndarray]) -> float:
    """> 0: внешность людей говорит, что мы на половине x < 6.7; < 0: что на другой."""
    us = [protos[n] for n in ("me", "partner") if n in protos]
    them = [protos[n] for n in ("opp1", "opp2") if n in protos]
    if not us or not them:
        return 0.0
    e = 0.0
    for j, f in enumerate(fr.feat):
        if f is None:
            continue
        s = min(_d(f, p) for p in them) - min(_d(f, p) for p in us)
        s = float(np.clip(s, -0.4, 0.4))
        e += s if fr.xy[j, 0] < NET else -s
    return e


def _viterbi_ends(ev: np.ndarray, has: np.ndarray, k0: int, end0: int) -> np.ndarray:
    """Наиболее вероятная последовательность сторон (+1/-1) по свидетельствам кадров."""
    F = len(ev)
    states = np.array([1, -1])
    score = np.zeros(2)
    back = np.zeros((F, 2), int)
    for k in range(F):
        emit = states * ev[k] * 4.0 if has[k] else np.zeros(2)
        stay = score
        move = score[::-1] - SWITCH_COST
        back[k] = np.where(stay >= move, [0, 1], [1, 0])
        score = np.maximum(stay, move) + emit
        if k == k0:  # на кадре настройки сторона известна
            score = np.where(states == end0, score, -1e9)
    out = np.zeros(F, int)
    s = int(np.argmax(score))
    for k in range(F - 1, -1, -1):
        out[k] = states[s]
        s = back[k, s]
    return out


def _min_dwell(ends: np.ndarray, times: np.ndarray, k0: int, min_s: float) -> np.ndarray:
    """Убираем короткие участки стороны (< min_s): команды не меняются сторонами посреди гейма."""
    e = ends.copy()
    while True:
        cut = np.where(np.diff(e) != 0)[0] + 1
        bounds = np.r_[0, cut, len(e)]
        runs = [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1)]
        if len(runs) <= 1:
            return e
        short = [(times[min(b, len(times) - 1)] - times[a], a, b) for a, b in runs[1:-1]
                 if times[min(b, len(times) - 1)] - times[a] < min_s and not (a <= k0 < b)]
        if not short:
            return e
        _, a, b = min(short)
        e[a:b] = e[a - 1]


# ---------------------------------------------------------------- сборка

def _near_end(cam: CameraTrack, t: float) -> int:
    Hm = cam.H_at(t)
    if Hm is None:
        return 0

    def scale(x):
        p = court.to_image(Hm, [(x, 2.55), (x + 1, 2.55), (x, 3.55)])
        a, b = p[1] - p[0], p[2] - p[0]
        return abs(a[0] * b[1] - a[1] * b[0])

    return 1 if scale(NET / 2) > scale(NET + NET / 2) else -1


def build_tracks(players: PlayersRaw, cam: CameraTrack, setup: schemas.SetupIn, setup_t: float, fmt: str, *,
                 video: VideoInfo | None = None, features: dict[int, np.ndarray] | None = None,
                 progress: Callable[[float], None] | None = None) -> Tracks:
    """Треки игроков нашего корта.

    features: внешность детекций (индекс -> вектор). Если не дана, а дан video, считаем ее сами
    по ключевым кадрам. Без внешности смену сторон не увидеть: our_end останется как на настройке.
    """
    ids = IDS["singles" if fmt == "singles" else "doubles"]
    times = np.asarray(players.times, float)
    F = len(times)
    if features is None and video is not None:
        features = appearance_features(video, players, progress=progress)
    frames = _candidates(players, cam, features)
    slots, k0, end0 = _setup_slots(frames, players, times, setup, setup_t, ids)

    # прототипы внешности: проходим ±30 с от настройки по одному положению
    win = np.where(np.abs(times - times[k0]) <= 30)[0]
    flat = np.full(F, end0)
    boot = _copy_slots(slots)
    _run(frames, times, [k for k in win if k >= k0], boot, flat, collect=True)
    boot2 = _copy_slots(slots)
    _run(frames, times, [k for k in win[::-1] if k <= k0], boot2, flat, collect=True)
    protos = {}
    for n in ids:
        smp = boot[n].samples + boot2[n].samples
        if len(smp) >= 2:
            protos[n] = np.mean(smp, axis=0)
            slots[n].proto = protos[n]

    # стороны
    ev = np.array([_side_evidence(fr, protos) for fr in frames])
    has = np.array([any(f is not None for f in fr.feat) for fr in frames])
    our_end = _viterbi_ends(ev, has, k0, end0) if protos else flat.copy()
    our_end = _min_dwell(our_end, times, k0, MIN_END_S)

    fwd = _run(frames, times, range(k0, F), _copy_slots(slots), our_end)
    bwd = _run(frames, times, range(k0, -1, -1), _copy_slots(slots), our_end)
    pos, img = {}, {}
    for n in ids:
        det = np.where(np.arange(F) >= k0, fwd[n], bwd[n])
        P = np.full((F, 2), np.nan)
        K = np.full((F, 17, 3), np.nan, np.float32)
        for k in np.where(det >= 0)[0]:
            i = det[k]
            j = int(np.where(frames[k].det == i)[0][0])
            xy = frames[k].xy[j]
            if our_end[k] < 0:
                xy = np.array([L - xy[0], WD - xy[1]])
            P[k] = xy
            K[k] = players.kpt[i]
        pos[n], img[n] = P, K
    return Tracks(times, pos, img, our_end.astype(int), _near_end(cam, float(times[k0])),
                  extra=dict(k0=k0, end0=end0, protos=protos, evidence=ev))
