"""Поиск волана в каждом кадре моделью TrackNetV3 (ONNX, CPU или GPU).

Сырой выход: для каждого кадра центр самого крупного пятна на тепловой карте
(в долях ширины и высоты кадра), признак видимости и пиковое значение карты.
Чистка траектории и разбиение на розыгрыши делаются дальше, в rallies.py.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from .video import VideoInfo, iter_frames

W, H = 512, 288
SEQ = 8
CHUNK_SEC = 30.0


@dataclass
class ShuttleRaw:
    fps: float
    x: np.ndarray  # (N,) float32, доля ширины кадра
    y: np.ndarray  # (N,) float32, доля высоты кадра
    vis: np.ndarray  # (N,) bool
    peak: np.ndarray  # (N,) float16, максимум тепловой карты
    area: np.ndarray  # (N,) int16, площадь пятна в пикселях карты 512x288

    def save(self, path: str | Path) -> None:
        np.savez_compressed(path, fps=self.fps, x=self.x, y=self.y, vis=self.vis, peak=self.peak, area=self.area)

    @classmethod
    def load(cls, path: str | Path) -> "ShuttleRaw":
        d = np.load(path)
        return cls(float(d["fps"]), d["x"], d["y"], d["vis"], d["peak"], d["area"])


def _session(onnx_path: str | Path, threads: int):
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.intra_op_num_threads = threads
    so.inter_op_num_threads = 1
    providers = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in ort.get_available_providers()]
    return ort.InferenceSession(str(onnx_path), so, providers=providers)


def _blob(hm: np.ndarray) -> tuple[float, float, bool, float, int]:
    peak = float(hm.max())
    mask = (hm > 0.5).astype(np.uint8)
    if not mask.any():
        return 0.0, 0.0, False, peak, 0
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best = max(cnts, key=lambda c: cv2.boundingRect(c)[2] * cv2.boundingRect(c)[3])
    x, y, w, h = cv2.boundingRect(best)
    return (x + w / 2) / W, (y + h / 2) / H, True, peak, int(w * h)


def detect_video(
    video: VideoInfo,
    onnx_path: str | Path,
    *,
    threads: int = 4,
    progress: Callable[[float], None] | None = None,
) -> ShuttleRaw:
    sess = _session(onnx_path, threads)
    n_total = max(1, video.frames)
    xs: list[float] = []
    ys: list[float] = []
    vis: list[bool] = []
    peaks: list[float] = []
    areas: list[int] = []
    chunk = max(SEQ, int(round(CHUNK_SEC * video.fps)) // SEQ * SEQ)
    buf: list[np.ndarray] = []

    def flush(frames: list[np.ndarray]) -> None:
        if not frames:
            return
        arr = np.stack(frames)  # (n, H, W, 3) uint8 RGB
        median = np.median(arr[:: max(1, len(arr) // 60)], axis=0).astype(np.float32)
        med_chw = np.moveaxis(median, -1, 0) / 255.0
        n = len(arr)
        for s in range(0, n, SEQ):
            seq = arr[s : s + SEQ]
            real = len(seq)
            if real < SEQ:
                seq = np.concatenate([seq, np.repeat(seq[-1:], SEQ - real, axis=0)])
            x = np.concatenate([med_chw[None], np.moveaxis(seq.astype(np.float32), -1, 1) / 255.0]).reshape(1, (SEQ + 1) * 3, H, W)
            hm = sess.run(None, {"x": x.astype(np.float32)})[0][0]
            for i in range(real):
                bx, by, v, p, a = _blob(hm[i])
                xs.append(bx); ys.append(by); vis.append(v); peaks.append(p); areas.append(a)
        if progress:
            progress(min(1.0, len(xs) / n_total))

    # fps=video.fps: ровная частота кадров, иначе время кадра k = k/fps уплывает у видео с переменной частотой
    for frame in iter_frames(video.path, (W, H), fps=video.fps):
        buf.append(frame)
        if len(buf) >= chunk:
            flush(buf)
            buf = []
    flush(buf)
    return ShuttleRaw(
        video.fps,
        np.asarray(xs, np.float32), np.asarray(ys, np.float32), np.asarray(vis, bool),
        np.asarray(peaks, np.float16), np.asarray(areas, np.int16),
    )


def export_onnx(pt_path: str | Path, onnx_path: str | Path) -> None:
    """Перевод весов TrackNetV3 (TrackNet_best.pt) в ONNX. Нужен torch."""
    import torch

    from .tracknet_model import TrackNet

    ck = torch.load(str(pt_path), map_location="cpu", weights_only=False)
    pd = ck["param_dict"]
    assert pd["seq_len"] == SEQ and pd["bg_mode"] == "concat", pd
    m = TrackNet(in_dim=(SEQ + 1) * 3, out_dim=SEQ)
    m.load_state_dict(ck["model"])
    m.eval()
    x = torch.rand(1, (SEQ + 1) * 3, H, W)
    torch.onnx.export(m, x, str(onnx_path), input_names=["x"], output_names=["y"],
                      dynamic_axes={"x": {0: "b"}, "y": {0: "b"}}, opset_version=17, dynamo=False)


if __name__ == "__main__":
    import argparse

    from .video import probe

    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("out")
    ap.add_argument("--model", required=True)
    ap.add_argument("--threads", type=int, default=4)
    a = ap.parse_args()
    info = probe(a.video)
    t0 = time.time()
    last = [0.0]

    def prog(p: float) -> None:
        if p - last[0] >= 0.02:
            last[0] = p
            print(f"{a.video}: {p:.0%} {time.time() - t0:.0f}s", flush=True)

    raw = detect_video(info, a.model, threads=a.threads, progress=prog)
    raw.save(a.out)
    print("done", len(raw.x), "frames, visible", int(raw.vis.sum()), f"{time.time() - t0:.0f}s", flush=True)
