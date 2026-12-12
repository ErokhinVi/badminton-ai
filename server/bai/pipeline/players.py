"""Игроки: рамки и 17 точек скелета (COCO) моделью RTMO-m (ONNX, Apache-2.0).

Модель одностадийная: люди и позы за один проход, без отдельного детектора.
Сырой выход сохраняется для выбранной частоты кадров (по умолчанию 5 в секунду).
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np

from .video import VideoInfo, iter_frames

IN = 640
SCORE_MIN = 0.25


@dataclass
class PlayersRaw:
    """Ровный набор детекций. Детекции кадра k: det[off[k]:off[k+1]]."""

    times: np.ndarray  # (F,) секунды
    off: np.ndarray  # (F+1,) int32
    box: np.ndarray  # (D, 4) float32, x1 y1 x2 y2 в долях кадра
    score: np.ndarray  # (D,) float32
    kpt: np.ndarray  # (D, 17, 3) float32: x, y в долях кадра и уверенность

    def frame(self, k: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        a, b = self.off[k], self.off[k + 1]
        return self.box[a:b], self.score[a:b], self.kpt[a:b]

    def save(self, path: str | Path) -> None:
        np.savez_compressed(path, times=self.times, off=self.off, box=self.box, score=self.score, kpt=self.kpt)

    @classmethod
    def load(cls, path: str | Path) -> "PlayersRaw":
        d = np.load(path)
        return cls(d["times"], d["off"], d["box"], d["score"], d["kpt"])


class PoseDetector:
    def __init__(self, onnx_path: str | Path, threads: int = 4):
        import onnxruntime as ort

        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        so.inter_op_num_threads = 1
        providers = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in ort.get_available_providers()]
        self.sess = ort.InferenceSession(str(onnx_path), so, providers=providers)
        self.inp = self.sess.get_inputs()[0].name

    def __call__(self, bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """bgr: кадр, уже уменьшенный так, что длинная сторона = 640. Возвращает координаты в пикселях этого кадра."""
        h, w = bgr.shape[:2]
        pad = np.full((IN, IN, 3), 114, np.uint8)
        pad[:h, :w] = bgr
        dets, kpts = self.sess.run(None, {self.inp: pad.transpose(2, 0, 1)[None].astype(np.float32)})
        dets, kpts = dets[0], kpts[0]
        keep = dets[:, 4] >= SCORE_MIN
        return dets[keep, :4], dets[keep, 4], kpts[keep]


def detect_video(
    video: VideoInfo,
    onnx_path: str | Path,
    *,
    fps: float = 5.0,
    threads: int = 4,
    progress: Callable[[float], None] | None = None,
) -> PlayersRaw:
    det = PoseDetector(onnx_path, threads)
    vw, vh = video.width, video.height
    s = IN / max(vw, vh)
    w, h = int(round(vw * s)), int(round(vh * s))
    times, offs, boxes, scores, kps = [], [0], [], [], []
    n_exp = max(1, int(video.duration * fps))
    for i, frame in enumerate(iter_frames(video.path, (w, h), fps=fps, pix_fmt="bgr24")):
        b, sc, k = det(frame)
        b = b / np.array([w, h, w, h], np.float32)
        k = k.copy()
        k[..., 0] /= w
        k[..., 1] /= h
        times.append(i / fps)
        boxes.append(b); scores.append(sc); kps.append(k)
        offs.append(offs[-1] + len(b))
        if progress and i % 50 == 0:
            progress(min(1.0, i / n_exp))
    return PlayersRaw(
        np.asarray(times, np.float32), np.asarray(offs, np.int32),
        np.concatenate(boxes).astype(np.float32) if boxes else np.zeros((0, 4), np.float32),
        np.concatenate(scores).astype(np.float32) if scores else np.zeros((0,), np.float32),
        np.concatenate(kps).astype(np.float32) if kps else np.zeros((0, 17, 3), np.float32),
    )


if __name__ == "__main__":
    import argparse

    from .video import probe

    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("out")
    ap.add_argument("--model", required=True)
    ap.add_argument("--fps", type=float, default=5.0)
    ap.add_argument("--threads", type=int, default=4)
    a = ap.parse_args()
    info = probe(a.video)
    t0 = time.time()
    raw = detect_video(info, a.model, fps=a.fps, threads=a.threads,
                       progress=lambda p: print(f"{a.video}: {p:.0%} {time.time() - t0:.0f}s", flush=True))
    raw.save(a.out)
    print("done", len(raw.times), "frames,", len(raw.box), "detections", f"{time.time() - t0:.0f}s", flush=True)
