"""Чтение видео через ffmpeg: метаданные и поток кадров нужного размера."""
from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Iterator

import numpy as np


@dataclass(frozen=True)
class VideoInfo:
    path: Path
    width: int
    height: int
    fps: float
    duration: float
    frames: int
    rotation: int = 0

    @property
    def display_size(self) -> tuple[int, int]:
        if self.rotation in (90, 270, -90):
            return self.height, self.width
        return self.width, self.height


def probe(path: str | Path) -> VideoInfo:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-show_format", "-of", "json", str(path)],
        check=True, capture_output=True, text=True,
    ).stdout
    data = json.loads(out)
    if not data.get("streams"):
        raise ValueError("в файле нет видеодорожки")
    s = data["streams"][0]
    fps = float(Fraction(s.get("avg_frame_rate") or s.get("r_frame_rate") or "30/1")) or 30.0
    duration = float(s.get("duration") or data.get("format", {}).get("duration") or 0)
    frames = int(s.get("nb_frames") or round(duration * fps))
    rotation = 0
    for sd in s.get("side_data_list", []) or []:
        if "rotation" in sd:
            rotation = int(sd["rotation"])
    if "rotate" in (s.get("tags") or {}):
        rotation = int(s["tags"]["rotate"])
    return VideoInfo(Path(path), int(s["width"]), int(s["height"]), fps, duration, frames, rotation % 360)


def iter_frames(
    path: str | Path,
    size: tuple[int, int],
    *,
    fps: float | None = None,
    start: float = 0.0,
    duration: float | None = None,
    pix_fmt: str = "rgb24",
    threads: int = 2,
) -> Iterator[np.ndarray]:
    """Отдает кадры (H, W, 3) uint8 размера size=(W, H). fps=None значит все кадры."""
    w, h = size
    vf = []
    if fps:
        vf.append(f"fps={fps}")
    vf.append(f"scale={w}:{h}:flags=area")
    cmd = ["ffmpeg", "-v", "error", "-threads", str(threads)]
    if start:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", str(path)]
    if duration is not None:
        cmd += ["-t", f"{duration:.3f}"]
    cmd += ["-an", "-vf", ",".join(vf), "-pix_fmt", pix_fmt, "-f", "rawvideo", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=w * h * 3 * 4)
    n = w * h * 3
    try:
        assert proc.stdout is not None
        while True:
            buf = proc.stdout.read(n)
            if len(buf) < n:
                break
            yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
    finally:
        if proc.stdout:
            proc.stdout.close()
        proc.kill()
        proc.wait()


def read_frame(path: str | Path, t: float, size: tuple[int, int], pix_fmt: str = "rgb24") -> np.ndarray:
    for f in iter_frames(path, size, start=t, duration=0.5, pix_fmt=pix_fmt):
        return f.copy()
    raise ValueError(f"не удалось прочитать кадр на {t:.2f} с")
