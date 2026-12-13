"""Камера: гомография корт -> кадр во времени и участки, где вид непригоден.

Камера стоит на штативе или прислонена; ее иногда задевают и переставляют, перед ней ходят люди.
Раз в ~секунду берем ключевой кадр (декодировать только ключевые кадры дешево), уменьшаем
до 960x540 и ищем гомографию:

1. Особые точки ORB (люди закрыты рамками из PlayersRaw) сопоставляем с опорным кадром
   настройки и с последним хорошим образцом, RANSAC дает движение камеры A (кадр -> кадр).
2. Кандидаты H = A · H_пред; берем лучший по совпадению с белыми линиями и уточняем по линиям
   (court.refine_with_lines). Уточнение по линиям не дает копиться дрейфу цепочки.
3. Если ничего не сошлось, отмечаем причину: кадр повернут (люди «лежат», судя по позам),
   человек закрыл обзор, в кадре нет линий корта, или камеру сдвинули так, что корт не найти.

Между соседними хорошими образцами H интерполируется, если они близки (камера не прыгнула).
"""
from __future__ import annotations

import queue
import re
import subprocess
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator

import cv2
import numpy as np

from .. import schemas
from . import court
from .players import PlayersRaw
from .video import VideoInfo, read_frame

W, H = court.WORK_W, court.WORK_H
Q_OK = 0.30  # минимальная доля точек модели на линиях, чтобы считать вид пригодным
CLOSE = 0.03  # образцы ближе 3% ширины кадра интерполируем между собой
MIN_INLIERS = 30


# ---------------------------------------------------------------- результат

@dataclass
class CameraSegment:
    t0: float
    t1: float
    H: np.ndarray | None  # корт -> кадр (доли), None если вид непригоден
    ok: bool
    reason: str | None = None  # rotated / camera_moved / no_court / blocked
    quality: float = 0.0  # доля точек модели корта на белых линиях
    t: float | None = None  # момент образца внутри отрезка


_PROBE = np.array([(0.0, 0.0), (0.0, 6.1), (6.7, 0.0), (6.7, 6.1), (13.4, 0.0), (13.4, 6.1),
                   (3.35, 3.05), (10.05, 3.05), (2.0, 1.0), (11.4, 5.1)])


def _visible_probe(Hm: np.ndarray) -> np.ndarray:
    q = np.c_[_PROBE, np.ones(len(_PROBE))] @ Hm.T
    ok = q[:, 2] * court.front_sign(Hm) > 1e-6
    uv = np.full((len(_PROBE), 2), np.nan)
    uv[ok] = q[ok, :2] / q[ok, 2:3]
    return uv


def h_distance(Ha: np.ndarray, Hb: np.ndarray) -> float:
    """Насколько разные виды: наибольший сдвиг точек корта в кадре (доли ширины), только видимые точки."""
    a, b = _visible_probe(Ha), _visible_probe(Hb)
    inside = np.isfinite(a).all(1) & np.isfinite(b).all(1)
    inside &= (np.abs(a - 0.5) < 0.75).all(1) | (np.abs(b - 0.5) < 0.75).all(1)
    if inside.sum() < 2:
        return np.inf
    d = (a[inside] - b[inside]) * [1.0, H / W]
    return float(np.hypot(d[:, 0], d[:, 1]).max())


def _blend(Ha: np.ndarray, Hb: np.ndarray, w: float) -> np.ndarray:
    a, b = _visible_probe(Ha), _visible_probe(Hb)
    ok = np.isfinite(a).all(1) & np.isfinite(b).all(1)
    if ok.sum() < 4:
        return Ha if w < 0.5 else Hb
    return court.homography_from_points(list(map(tuple, a[ok] * (1 - w) + b[ok] * w)), list(map(tuple, _PROBE[ok])))


@dataclass
class CameraTrack:
    segments: list[CameraSegment]
    _starts: np.ndarray = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self.segments = sorted(self.segments, key=lambda s: s.t0)
        self._starts = np.array([s.t0 for s in self.segments])

    def _index(self, t: float) -> int | None:
        if not self.segments or t < self.segments[0].t0 or t > self.segments[-1].t1:
            return None
        i = int(np.searchsorted(self._starts, t, side="right")) - 1
        return max(0, min(i, len(self.segments) - 1))

    @staticmethod
    def _center(s: CameraSegment) -> float:
        return s.t if s.t is not None else (s.t0 + s.t1) / 2

    def H_at(self, t: float) -> np.ndarray | None:
        """Корт -> кадр (доли) в момент t или None, если вид непригоден."""
        i = self._index(t)
        if i is None:
            return None
        s = self.segments[i]
        if not s.ok or s.H is None:
            return None
        c = self._center(s)
        j = i + 1 if t >= c else i - 1
        if 0 <= j < len(self.segments):
            o = self.segments[j]
            if o.ok and o.H is not None and h_distance(s.H, o.H) < CLOSE:
                co = self._center(o)
                if co != c:
                    w = float(np.clip((t - c) / (co - c), 0.0, 1.0))
                    if w > 1e-6:
                        return _blend(s.H, o.H, w)
        return s.H

    def skipped(self) -> list[schemas.Skipped]:
        out: list[schemas.Skipped] = []
        for s in self.segments:
            if s.ok:
                continue
            reason = s.reason or "camera_moved"
            if out and out[-1].reason == reason and abs(out[-1].t1 - s.t0) < 1e-6:
                out[-1].t1 = s.t1
            else:
                out.append(schemas.Skipped(t0=s.t0, t1=s.t1, reason=reason))
        return out

    def analyzed_s(self) -> float:
        return float(sum(s.t1 - s.t0 for s in self.segments if s.ok))

    def to_dict(self) -> dict:
        return {"segments": [
            {"t0": s.t0, "t1": s.t1, "H": None if s.H is None else np.asarray(s.H).tolist(), "ok": s.ok,
             "reason": s.reason, "quality": s.quality, "t": s.t} for s in self.segments]}

    @classmethod
    def from_dict(cls, d: dict) -> "CameraTrack":
        return cls([CameraSegment(s["t0"], s["t1"], None if s["H"] is None else np.array(s["H"], float), s["ok"],
                                  s.get("reason"), s.get("quality", 0.0), s.get("t")) for s in d["segments"]])


# ---------------------------------------------------------------- чтение кадров

def _start_time(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=start_time",
                          "-of", "csv=p=0", str(path)], capture_output=True, text=True).stdout.strip()
    try:
        return float(out.splitlines()[0])
    except (ValueError, IndexError):
        return 0.0


def _keyframe_gap(path: Path, probe_s: float = 60.0) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-read_intervals", f"%+{probe_s}",
                          "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True).stdout
    ts = sorted(float(a) for a, f, *_ in (ln.split(",") + [""] for ln in out.splitlines() if "," in ln)
                if "K" in f and a not in ("", "N/A"))
    if len(ts) < 2:
        return np.inf
    return float(np.median(np.diff(ts)))


def sample_frames(path: str | Path, every: float = 1.0, *, start: float = 0.0,
                  duration: float | None = None) -> Iterator[tuple[float, np.ndarray]]:
    """Кадры RGB 960x540 примерно раз в every секунд: (время от начала видео, кадр).

    Если ключевые кадры идут не реже чем раз в 2.5*every, декодируем только их (быстро),
    иначе декодируем все и прореживаем.
    """
    path = Path(path)
    t_start = _start_time(path)
    keys_only = _keyframe_gap(path) <= 2.5 * every
    sel = f"select='isnan(prev_selected_t)+gte(t-prev_selected_t\\,{every * 0.9:.3f})'"
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-loglevel", "info", "-threads", "2"]
    if keys_only:
        cmd += ["-skip_frame", "nokey"]
    if start:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", str(path)]
    if duration is not None:
        cmd += ["-t", f"{duration:.3f}"]
    cmd += ["-an", "-vf", f"{sel},showinfo,scale={W}:{H}:flags=area", "-fps_mode", "passthrough",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=W * H * 3 * 2)
    times: "queue.Queue[float | None]" = queue.Queue()
    pat = re.compile(rb"pts_time:\s*([-0-9.eE+]+)")

    def read_err() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            if b"Parsed_showinfo" in line:
                m = pat.search(line)
                if m:
                    times.put(float(m.group(1)))
        times.put(None)

    th = threading.Thread(target=read_err, daemon=True)
    th.start()
    n = W * H * 3
    # при -ss перед -i метки времени начинаются с нуля, иначе с start_time потока
    offset = start if start else -t_start
    try:
        assert proc.stdout is not None
        while True:
            buf = proc.stdout.read(n)
            if len(buf) < n:
                break
            t = times.get(timeout=30)
            if t is None:
                break
            yield max(0.0, t + offset), np.frombuffer(buf, np.uint8).reshape(H, W, 3)
    finally:
        proc.kill()
        proc.wait()
        th.join(timeout=1)


# ---------------------------------------------------------------- люди и повороты

def _frame_index(players: PlayersRaw | None, t: float, tol: float = 0.25) -> int | None:
    if players is None or len(players.times) == 0:
        return None
    k = int(np.argmin(np.abs(players.times - t)))
    return k if abs(players.times[k] - t) <= tol else None


def boxes_at(players: PlayersRaw | None, t: float, min_score: float = 0.3, pad: float = 0.1) -> np.ndarray:
    """Рамки людей (доли) в ближайшем кадре детекций, чуть расширенные."""
    k = _frame_index(players, t)
    if k is None:
        return np.zeros((0, 4))
    b, s, _ = players.frame(k)
    b = np.asarray(b[s >= min_score], float)
    if len(b) == 0:
        return np.zeros((0, 4))
    w = (b[:, 2] - b[:, 0])[:, None]
    h = (b[:, 3] - b[:, 1])[:, None]
    return np.hstack([b[:, :2] - pad * np.hstack([w, h]), b[:, 2:] + pad * np.hstack([w, h])])


def upright_votes(players: PlayersRaw, aspect: float = 16 / 9) -> tuple[np.ndarray, np.ndarray]:
    """Для каждого кадра детекций: сколько уверенных людей стоит вертикально и сколько «лежит».

    Вектор бедра -> плечи (или лодыжки -> голова) у стоящего человека в обычном кадре вертикален.
    Если у большинства он горизонтален, кадр повернут на 90 градусов.
    """
    F = len(players.times)
    up = np.zeros(F, int)
    side = np.zeros(F, int)
    for k in range(F):
        b, s, kp = players.frame(k)
        for i in range(len(b)):
            if s[i] < 0.4:
                continue
            p = kp[i]
            vec = None
            sh, hp = p[[5, 6]], p[[11, 12]]
            if (sh[:, 2] > 0.5).all() and (hp[:, 2] > 0.5).all():
                vec = sh[:, :2].mean(0) - hp[:, :2].mean(0)
            else:
                head, an = p[[0, 1, 2]], p[[15, 16]]
                if (head[:, 2] > 0.5).any() and (an[:, 2] > 0.5).any():
                    vec = head[head[:, 2] > 0.5, :2].mean(0) - an[an[:, 2] > 0.5, :2].mean(0)
            if vec is None:
                continue
            dx, dy = vec[0] * aspect, vec[1]
            if np.hypot(dx, dy) < 0.02:
                continue
            if abs(dx) > abs(dy):
                side[k] += 1
            else:
                up[k] += 1
    return up, side


def _rotated_at(players: PlayersRaw | None, votes, t: float, window: float = 1.5) -> bool:
    """Кадр повернут, если у большинства уверенных людей вокруг t тело горизонтально.

    Если людей рядом по времени мало, окно расширяем до ±5 с.
    """
    if players is None or votes is None or len(players.times) == 0:
        return False
    up, side = votes
    for w in (window, 5.0):
        sel = np.abs(players.times - t) <= w
        u, s = up[sel].sum(), side[sel].sum()
        if u + s >= 4:
            break
    return s >= 2 and s >= 1.5 * u


def _blocked(boxes: np.ndarray) -> bool:
    """Кто-то стоит вплотную к камере: рамка больше четверти кадра или почти во всю высоту."""
    if len(boxes) == 0:
        return False
    b = np.clip(boxes, 0, 1)
    area = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    return bool((area > 0.25).any() or ((b[:, 3] - b[:, 1]) > 0.85).any())


# ---------------------------------------------------------------- регистрация

class _Features:
    def __init__(self, n: int = 1500):
        self.orb = cv2.ORB_create(n, scaleFactor=1.2, nlevels=8, fastThreshold=12)
        self.bf = cv2.BFMatcher(cv2.NORM_HAMMING)

    def compute(self, frame_rgb: np.ndarray, boxes: np.ndarray):
        g = cv2.cvtColor(frame_rgb, cv2.COLOR_RGB2GRAY)
        mask = np.full(g.shape, 255, np.uint8)
        for x1, y1, x2, y2 in np.clip(boxes, -1, 2):
            cv2.rectangle(mask, (int(x1 * W), int(y1 * H)), (int(np.ceil(x2 * W)), int(np.ceil(y2 * H))), 0, -1)
        kp, des = self.orb.detectAndCompute(g, mask)
        pts = np.float32([k.pt for k in kp]) if kp else np.zeros((0, 2), np.float32)
        return pts, des

    def register(self, a, b) -> tuple[np.ndarray | None, int]:
        """Движение камеры от кадра a к кадру b: гомография в долях кадра и число согласных точек."""
        pa, da = a
        pb, db = b
        if da is None or db is None or len(pa) < MIN_INLIERS or len(pb) < MIN_INLIERS:
            return None, 0
        good = []
        for m in self.bf.knnMatch(da, db, k=2):
            if len(m) == 2 and m[0].distance < 0.8 * m[1].distance:
                good.append(m[0])
        if len(good) < MIN_INLIERS:
            return None, 0
        src = pa[[m.queryIdx for m in good]]
        dst = pb[[m.trainIdx for m in good]]
        A, inl = cv2.findHomography(src, dst, cv2.USAC_MAGSAC, 3.0, maxIters=2000, confidence=0.995)
        if A is None or inl is None:
            return None, 0
        n_in = int(inl.sum())
        if n_in < MIN_INLIERS or n_in < 0.15 * len(good):
            return None, n_in
        S = np.diag([W, H, 1.0])
        Af = np.linalg.inv(S) @ A @ S
        # отбрасываем вырожденные и «выворачивающие» кадр преобразования
        c = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], float)
        q = np.c_[c, np.ones(4)] @ Af.T
        if (q[:, 2] <= 0).any():
            return None, n_in
        q = q[:, :2] / q[:, 2:3]
        area = cv2.contourArea(q.astype(np.float32))
        if not (0.3 < area < 3.0) or not cv2.isContourConvex(q.astype(np.float32)):
            return None, n_in
        return Af, n_in


# ---------------------------------------------------------------- главный проход

def camera_track(video: VideoInfo, ref_t: float, H_ref: np.ndarray, players: PlayersRaw | None, *,
                 every: float = 1.0, progress: Callable[[float], None] | None = None,
                 t_range: tuple[float, float] | None = None) -> CameraTrack:
    """Гомография корт -> кадр по всему видео. H_ref: корт -> кадр (доли) на опорном кадре ref_t.

    t_range: только кусок видео (для проверок), по умолчанию все видео.
    """
    feats = _Features()
    ref = read_frame(video.path, ref_t, (W, H))
    ref_boxes = boxes_at(players, ref_t)
    H_ref, q_ref = court.refine_with_lines(ref, court._norm(H_ref), exclude_boxes=ref_boxes)
    ref_f = feats.compute(ref, ref_boxes)
    votes = upright_votes(players, video.display_size[0] / video.display_size[1]) if players is not None else None

    samples: list[tuple[float, np.ndarray | None, bool, str | None, float]] = []
    prev_f, prev_H = ref_f, H_ref
    a, b = t_range if t_range else (0.0, None)
    for t, frame in sample_frames(video.path, every, start=a, duration=None if b is None else b - a):
        boxes = boxes_at(players, t)
        if _rotated_at(players, votes, t):
            samples.append((t, None, False, "rotated", 0.0))
            continue
        f = feats.compute(frame, boxes)
        cands: list[np.ndarray] = []
        # сначала соседний хороший образец (вид почти тот же), опорный кадр: когда сосед не сошелся
        # и раз в несколько образцов, чтобы цепочка не уплывала
        if prev_f is not ref_f:
            A2, _ = feats.register(prev_f, f)
            if A2 is not None:
                cands.append(court._norm(A2 @ prev_H))
        if not cands or len(samples) % 5 == 0:
            A, _ = feats.register(ref_f, f)
            if A is not None:
                cands.append(court._norm(A @ H_ref))
        registered = bool(cands)
        cands.append(prev_H)
        lm = court.LineMap(frame, cands[0])
        scored = [(court.quality(lm, Hc, boxes), i, Hc) for i, Hc in enumerate(cands)]
        q0, _, best = max(scored, key=lambda x: (x[0], -x[1]))
        Hn, q = court.refine_with_lines(lm, best, exclude_boxes=boxes)
        # без совпадения особых точек верим только уверенной подгонке по линиям
        ok = q >= (Q_OK if registered else 1.5 * Q_OK)
        if ok:
            samples.append((t, Hn, True, None, q))
            prev_f, prev_H = f, Hn
        else:
            if _blocked(boxes):
                reason = "blocked"
            elif lm.density < 0.002:
                reason = "no_court"
            else:
                reason = "camera_moved"
            samples.append((t, None, False, reason, q))
        if progress and video.duration:
            progress(min(1.0, t / video.duration))

    return _segments(samples, video.duration if b is None else b, a)


def _smooth_reasons(samples: list) -> list:
    """Короткий непригодный кусок без людей внутри повернутого участка тоже считаем повернутым."""
    out = list(samples)
    n = len(out)
    i = 0
    while i < n:
        if out[i][2] or out[i][3] == "rotated":
            i += 1
            continue
        j = i
        while j < n and not out[j][2] and out[j][3] != "rotated":
            j += 1
        before = i > 0 and out[i - 1][3] == "rotated"
        after = j < n and out[j][3] == "rotated"
        if j - i <= 5 and (before and (after or j == n) or after and i == 0):
            for k in range(i, j):
                t, Hm, ok, reason, q = out[k]
                out[k] = (t, None, False, "rotated", q)
        i = j
    return out


def _segments(samples, duration: float, start: float = 0.0) -> CameraTrack:
    samples = _smooth_reasons(samples)
    segs: list[CameraSegment] = []
    n = len(samples)
    for i, (t, Hm, ok, reason, q) in enumerate(samples):
        t0 = min(start, t) if i == 0 else (samples[i - 1][0] + t) / 2
        t1 = max(duration, t) if i == n - 1 else (t + samples[i + 1][0]) / 2
        segs.append(CameraSegment(float(t0), float(t1), Hm, ok, reason, float(q), float(t)))
    return CameraTrack(segs)
