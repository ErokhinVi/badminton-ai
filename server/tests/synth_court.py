"""Синтетический мир для тестов розыгрышей: камера, корт, игроки, полет волана.

Координаты корта как в schemas.py: x вдоль 0..13.4 (сетка 6.7), y поперек 0..6.1, z вверх.
Кадр: доли ширины и высоты. Камера смотрит на корт сбоку от сетки, как на настоящих видео.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

FPS = 30.0
ASPECT = 16 / 9


def look_at(C, target, f: float = 1.1, aspect: float = ASPECT) -> np.ndarray:
    """Матрица 3x4: точка корта (x, y, z) -> кадр (u, v) в долях."""
    C = np.asarray(C, float)
    fwd = np.asarray(target, float) - C
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, [0.0, 0.0, 1.0])
    right /= np.linalg.norm(right)
    down = np.cross(fwd, right)
    R = np.stack([right, down, fwd])
    K = np.array([[f / aspect, 0, 0.5], [0, f, 0.5], [0, 0, 1.0]])
    return K @ np.hstack([R, (-R @ C)[:, None]])


# Камера сбоку у сетки, ближняя боковая линия за кадром, дальняя видна целиком: как в матчах.
# Половина x < 6.7 справа в кадре, x > 6.7 слева.
P_DEFAULT = look_at(C=(6.6, 10.0, 1.3), target=(8.0, 0.0, 1.3), f=0.75)
# Камера как в матчах m1/m2: у ближней задней части корта за боковой линией; пол у камеры ниже кадра.
P_SIDE = look_at(C=(11.6, -1.2, 1.8), target=(6.7, 3.05, 1.2), f=0.75)


def project(P: np.ndarray, pts) -> np.ndarray:
    pts = np.atleast_2d(np.asarray(pts, float))
    h = np.hstack([pts, np.ones((len(pts), 1))]) @ P.T
    return h[:, :2] / h[:, 2:3]


def floor_h(P: np.ndarray) -> np.ndarray:
    """Гомография корт -> кадр для пола (z = 0)."""
    H = P[:, [0, 1, 3]].copy()
    return H / H[2, 2]


class FakeCam:
    """Заглушка CameraTrack: одна гомография на все видео, кроме окон без корта."""

    def __init__(self, H: np.ndarray, bad: list[tuple[float, float]] | None = None):
        self.H = H
        self.bad = bad or []
        self.segments = []

    def H_at(self, t: float):
        for a, b in self.bad:
            if a <= t < b:
                return None
        return self.H

    def skipped(self):
        return []


@dataclass
class FakeTracks:
    times: np.ndarray
    pos: dict
    img: dict
    our_end: np.ndarray


def make_tracks(P: np.ndarray, duration: float, players: dict, wrists: dict | None = None) -> FakeTracks:
    """players: id -> (x, y) стоят на месте; wrists: id -> list[(t, (x, y, z))] куда тянется рука в моменты ударов."""
    times = np.arange(0, duration, 0.2)
    pos, img = {}, {}
    wrists = wrists or {}
    for pid, (x, y) in players.items():
        pos[pid] = np.tile([x, y], (len(times), 1)).astype(float)
        k = np.zeros((len(times), 17, 3))
        base = {0: 1.7, 5: 1.45, 6: 1.45, 11: 0.95, 12: 0.95, 13: 0.5, 14: 0.5, 15: 0.08, 16: 0.08, 9: 1.0, 10: 1.0}
        for j in range(17):
            z = base.get(j, 1.2)
            k[:, j, :2] = project(P, [(x, y + (0.15 if j % 2 else -0.15), z)])[0]
            k[:, j, 2] = 0.9
        for t, w in wrists.get(pid, []):
            i = int(round(t / 0.2))
            if 0 <= i < len(times):
                k[i, 10, :2] = project(P, [w])[0]
        img[pid] = k
    return FakeTracks(times, pos, img, np.ones(len(times)))


def arc(a, b, apex: float, n: int) -> np.ndarray:
    """n точек полета из a в b (3D), парабола с подъемом apex над прямой."""
    s = np.linspace(0, 1, n)
    a, b = np.asarray(a, float), np.asarray(b, float)
    p = a[None] + (b - a)[None] * s[:, None]
    p[:, 2] += 4 * apex * s * (1 - s)
    return p


@dataclass
class Scene:
    """Покадровые детекции: накапливаем точки кадра (u, v) и превращаем в ShuttleRaw."""

    n: int
    P: np.ndarray = field(default_factory=lambda: P_DEFAULT)
    u: np.ndarray = None
    v: np.ndarray = None
    vis: np.ndarray = None

    def __post_init__(self):
        self.u = np.zeros(self.n, np.float32)
        self.v = np.zeros(self.n, np.float32)
        self.vis = np.zeros(self.n, bool)

    def put3d(self, start: int, pts3d) -> int:
        uv = project(self.P, pts3d)
        for k, (u, v) in enumerate(uv):
            i = start + k
            if 0 <= i < self.n:
                self.u[i], self.v[i], self.vis[i] = u, v, True
        return start + len(uv)

    def put_uv(self, idx, u: float, v: float) -> None:
        for i in idx:
            self.u[i], self.v[i], self.vis[i] = u, v, True

    def hide(self, idx) -> None:
        for i in idx:
            self.vis[i] = False

    def crop(self) -> None:
        """Точки за краем кадра детектор не видит."""
        self.vis &= (self.u >= 0) & (self.u <= 1) & (self.v >= 0) & (self.v <= 1)

    def raw(self):
        from bai.pipeline.shuttle import ShuttleRaw

        x = np.where(self.vis, self.u, 0).astype(np.float32)
        y = np.where(self.vis, self.v, 0).astype(np.float32)
        return ShuttleRaw(FPS, x, y, self.vis.copy(), np.where(self.vis, 0.9, 0.1).astype(np.float16),
                          np.where(self.vis, 20, 0).astype(np.int16))
