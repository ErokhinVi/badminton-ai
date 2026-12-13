"""Синтетический кадр корта для тестов калибровки и камеры.

Рисуем OpenCV-шным пером красный пол, серую стену, белые линии нашего корта
и соседних кортов, сетку и «людей», которые закрывают линии. Вид похож на
настоящие матчи: камера у стойки сетки, ближняя боковая линия за кадром.
"""
from __future__ import annotations

import cv2
import numpy as np

from bai.pipeline import court

W, H = 960, 540

# Типичный вид (координаты корта schemas.py -> кадр в долях). Угол (13.4, 6.1) далеко за кадром.
VIEW_CORNERS = [(0.0, 0.0), (0.0, 6.1), (13.4, 6.1), (13.4, 0.0)]
VIEW_IMG = [(0.36, 0.42), (0.04, 0.47), (2.3, 3.5), (0.98, 0.60)]


def view_h(img_pts=None) -> np.ndarray:
    return court.homography_from_points(list(img_pts or VIEW_IMG), VIEW_CORNERS)


def project(Hm: np.ndarray, pts) -> np.ndarray:
    p = np.asarray(pts, float).reshape(-1, 2)
    q = np.c_[p, np.ones(len(p))] @ np.asarray(Hm).T
    return q[:, :2] / q[:, 2:3]


NET_X = 6.7


CAM_Z = 1.4  # высота камеры, м


def _lift(Hm, x, y, z) -> np.ndarray:
    """Где в кадре точка на высоте z над точкой пола (x, y): вертикаль до горизонта = высота камеры."""
    p = project(Hm, [(x, y)])[0]
    l = np.linalg.inv(Hm).T @ np.array([0.0, 0.0, 1.0])
    dv = (l[0] * p[0] + l[1] * p[1] + l[2]) / l[1]  # на сколько поднять точку до горизонта
    return p - [0, dv * z / CAM_Z]


def _draw_segment(img, Hm, a, b, color, base_thick=0.05):
    """Отрезок пола толщиной base_thick метров: рисуем полосой, чтобы дальние линии были тоньше."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    n = np.array([-d[1], d[0]]) / (np.linalg.norm(d) + 1e-9) * base_thick / 2
    quad = np.array([a - n, b - n, b + n, a + n])
    # режем на куски, чтобы не проецировать точки за камерой
    steps = 60
    for i in range(steps):
        s0, s1 = i / steps, (i + 1) / steps
        q = np.array([quad[0] + (quad[1] - quad[0]) * s0, quad[0] + (quad[1] - quad[0]) * s1,
                      quad[3] + (quad[2] - quad[3]) * s1, quad[3] + (quad[2] - quad[3]) * s0])
        h = np.c_[q, np.ones(4)] @ np.asarray(Hm).T
        if (h[:, 2] <= 1e-6).any():
            continue
        uv = h[:, :2] / h[:, 2:3] * [W, H]
        if np.abs(uv).max() > 1e5:
            continue
        cv2.fillConvexPoly(img, np.round(uv * 16).astype(np.int32), color, cv2.LINE_AA, shift=4)


_TEXTURE = None


def _texture() -> tuple[np.ndarray, np.ndarray]:
    """Неподвижный «рисунок» стены и потолка в базовом виде камеры: лампы, щиты, балки."""
    global _TEXTURE
    if _TEXTURE is None:
        rng = np.random.default_rng(123)
        tex = np.zeros((H, W, 3), np.uint8)
        alpha = np.zeros((H, W), np.uint8)
        for _ in range(160):
            x, y = int(rng.uniform(-50, W + 50)), int(rng.uniform(-50, H * 0.45))
            w, h = int(rng.uniform(6, 60)), int(rng.uniform(4, 30))
            col = tuple(int(c) for c in rng.integers(20, 255, 3))
            cv2.rectangle(tex, (x, y), (x + w, y + h), col, -1)
            cv2.rectangle(alpha, (x, y), (x + w, y + h), 255, -1)
        _TEXTURE = (tex, alpha)
    return _TEXTURE


def to_px(A: np.ndarray) -> np.ndarray:
    S = np.diag([W, H, 1.0])
    return S @ A @ np.linalg.inv(S)


def render(Hm: np.ndarray, *, people: int = 0, neighbors: bool = True, seed: int = 0,
           noise: float = 6.0, rotate: bool = False, texture_A: np.ndarray | None = None) -> np.ndarray:
    """Кадр RGB 960x540: корт с гомографией Hm (корт -> кадр в долях).

    texture_A: движение камеры (гомография кадра в долях) относительно базового вида; с ним на стене
    рисуется неподвижный узор, по которому камеру можно сопоставить между кадрами.
    """
    rng = np.random.default_rng(seed)
    img = np.zeros((H, W, 3), np.uint8)
    img[:] = (150, 40, 45)  # красный пол (RGB)
    # горизонт: образ бесконечно удаленной прямой пола; выше него стена
    Hinv = np.linalg.inv(Hm)
    # точка кадра лежит выше горизонта, если ее прообраз имеет w <= 0
    vv, uu = np.mgrid[0:H, 0:W]
    w = Hinv[2, 0] * (uu / W) + Hinv[2, 1] * (vv / H) + Hinv[2, 2]
    w0 = Hinv[2, 0] * 0.5 + Hinv[2, 1] * 0.95 + Hinv[2, 2]  # низ кадра точно пол
    floor = np.sign(w) == np.sign(w0)
    # стена начинается чуть ниже горизонта (зал конечный): там, где до точки пола > 25 м
    p = np.stack([uu / W, vv / H, np.ones_like(uu, float)], -1) @ Hinv.T
    far = np.hypot(p[..., 0] / p[..., 2] - 6.7, p[..., 1] / p[..., 2] - 3.05) > 25
    wall = ~floor | far
    img[wall] = (175, 175, 170)
    img[wall & (vv < H * 0.15)] = (120, 60, 50)
    color = (235, 230, 225)
    segs = court.court_lines()
    for a, b in segs:
        _draw_segment(img, Hm, a, b, color)
    if neighbors:
        for dy in (-8.1, 8.1):
            for a, b in segs:
                _draw_segment(img, Hm, (a[0], a[1] + dy), (b[0], b[1] + dy), color)
    img[wall] = np.where(img[wall] == color, (175, 175, 170), img[wall])
    if texture_A is not None:
        tex, alpha = _texture()
        M = to_px(texture_A)
        tw = cv2.warpPerspective(tex, M, (W, H))
        aw = cv2.warpPerspective(alpha, M, (W, H)) > 127
        sel = aw & wall
        img[sel] = tw[sel]
    # сетка: белая лента на высоте 1.55 м
    ta, tb = _lift(Hm, NET_X, -0.1, 1.55), _lift(Hm, NET_X, 6.2, 1.55)
    cv2.line(img, tuple(np.int32(ta * [W, H])), tuple(np.int32(tb * [W, H])), (240, 240, 240), 2, cv2.LINE_AA)
    for _ in range(people):
        x, y = rng.uniform(1, 12.4), rng.uniform(0.5, 5.6)
        u, v = project(Hm, [(x, y)])[0]
        if not (0.02 < u < 0.98 and 0.05 < v < 0.98):
            continue
        top = _lift(Hm, x, y, 1.7)[1]
        half = (v - top) * 0.15 * H / W
        x1, y1, x2, y2 = int((u - half) * W), int(top * H), int((u + half) * W), int(v * H)
        cv2.rectangle(img, (x1, y1), (x2, y2), tuple(int(c) for c in rng.integers(0, 90, 3)), -1)
    img = cv2.GaussianBlur(img, (3, 3), 0.8)
    img = np.clip(img.astype(np.float32) + rng.normal(0, noise, img.shape), 0, 255).astype(np.uint8)
    if rotate:
        img = cv2.resize(np.rot90(img).copy(), (W, H))
    return img


def corner_error(Ha: np.ndarray, Hb: np.ndarray) -> float:
    """Ошибка между гомографиями: медиана по 4 углам и 2 точкам сетки, в долях ширины кадра."""
    pts = [(0, 0), (0, 6.1), (13.4, 6.1), (13.4, 0), (6.7, 0), (6.7, 6.1)]
    a, b = project(Ha, pts), project(Hb, pts)
    d = (a - b) * [1.0, H / W]
    return float(np.median(np.hypot(d[:, 0], d[:, 1])))


def in_frame_error(Ha: np.ndarray, Hb: np.ndarray) -> float:
    """Средняя ошибка точек корта, видимых в кадре (сетка 0.5 м), в долях ширины."""
    xs, ys = np.meshgrid(np.arange(0, 13.41, 0.5), np.arange(0, 6.11, 0.5))
    pts = np.c_[xs.ravel(), ys.ravel()]
    a, b = project(Ha, pts), project(Hb, pts)
    ok = (a[:, 0] > 0) & (a[:, 0] < 1) & (a[:, 1] > 0) & (a[:, 1] < 1)
    d = (a[ok] - b[ok]) * [1.0, H / W]
    return float(np.hypot(d[:, 0], d[:, 1]).mean())


def jitter_corners(Hm: np.ndarray, amount: float, seed: int) -> list[tuple[float, float]]:
    """4 угла корта в кадре со сдвигом до amount (доли кадра), как ставит их человек."""
    rng = np.random.default_rng(seed)
    p = project(Hm, VIEW_CORNERS)
    p = p + rng.uniform(-amount, amount, p.shape)
    return [tuple(map(float, q)) for q in p]


def person_box(Hm: np.ndarray, x: float, y: float) -> tuple[float, float, float, float]:
    """Рамка человека ростом 1.7 м, стоящего в точке корта (x, y), в долях кадра."""
    u, v = project(Hm, [(x, y)])[0]
    top = _lift(Hm, x, y, 1.7)[1]
    half = (v - top) * 0.15 * H / W
    return (u - half, top, u + half, v)


def draw_box(img: np.ndarray, box, color) -> None:
    x1, y1, x2, y2 = box
    cv2.rectangle(img, (int(x1 * W), int(y1 * H)), (int(x2 * W), int(y2 * H)), tuple(int(c) for c in color), -1)


def skeleton(box, horizontal: bool = False, conf: float = 0.9) -> np.ndarray:
    """17 точек COCO внутри рамки: голова сверху, лодыжки снизу (или поперек, если кадр повернут)."""
    x1, y1, x2, y2 = box
    # доли высоты фигуры от макушки: нос, глаза, уши, плечи, локти, запястья, бедра, колени, лодыжки
    fr = [0.06, 0.05, 0.05, 0.06, 0.06, 0.18, 0.18, 0.33, 0.33, 0.45, 0.45, 0.52, 0.52, 0.74, 0.74, 0.96, 0.96]
    side = [0, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 1]
    k = np.zeros((17, 3), np.float32)
    for j in range(17):
        if not horizontal:
            k[j] = ((x1 + x2) / 2 + side[j] * (x2 - x1) * 0.25, y1 + fr[j] * (y2 - y1), conf)
        else:
            k[j] = (x1 + fr[j] * (x2 - x1), (y1 + y2) / 2 + side[j] * (y2 - y1) * 0.25, conf)
    return k


def players_raw(times, boxes_per_frame, horizontal_until: float = -1.0):
    """PlayersRaw из списков рамок по кадрам (5 кадров/с)."""
    from bai.pipeline.players import PlayersRaw

    offs, box, score, kpt = [0], [], [], []
    for t, boxes in zip(times, boxes_per_frame):
        for b in boxes:
            box.append(b)
            score.append(0.9)
            kpt.append(skeleton(b, horizontal=t < horizontal_until))
        offs.append(offs[-1] + len(boxes))
    return PlayersRaw(np.asarray(times, np.float32), np.asarray(offs, np.int32),
                      np.asarray(box, np.float32).reshape(-1, 4), np.asarray(score, np.float32),
                      np.asarray(kpt, np.float32).reshape(-1, 17, 3))


def write_video(path, frames, fps: float, gop: int) -> None:
    """Кадры RGB -> mp4 (H.264), ключевой кадр каждые gop кадров."""
    import subprocess

    h, w = frames[0].shape[:2]
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps),
           "-i", "-", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-g", str(gop),
           "-keyint_min", str(gop), "-sc_threshold", "0", "-pix_fmt", "yuv420p", str(path)]
    subprocess.run(cmd, input=b"".join(np.ascontiguousarray(f).tobytes() for f in frames), check=True)
