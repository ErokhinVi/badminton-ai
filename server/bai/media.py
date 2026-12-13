"""Видео для браузера и кадр для шага «Кто есть кто».

- probe_upload: проверка, что загрузили видео (ffprobe), и его параметры;
- transcode: H.264 720p для браузера (crf 24, veryfast, ключевой кадр каждые 60, faststart, AAC 96k);
- pick_setup_frame: кадр, где на корте видно 2–4 людей в нижней половине кадра (RTMO-m),
  с рамками и точками стоп. Без модели людей не ищем и не выдумываем: people = [].
"""
from __future__ import annotations

import json
import logging
import subprocess
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Callable

import numpy as np

from .schemas import Pt, SetupPerson

log = logging.getLogger("bai.media")

IMAGE_CODECS = {"mjpeg", "png", "bmp", "gif", "webp", "tiff", "jpegls", "jpeg2000", "pam", "ppm", "pgm"}
MIN_DURATION = 1.0
PERSON_MIN_SCORE = 0.4
ANKLE_MIN_CONF = 0.3
MAX_PEOPLE = 12


class NotAVideo(ValueError):
    """Файл не похож на видео."""


@dataclass(frozen=True)
class VideoProbe:
    width: int  # с учетом поворота, как видит зритель
    height: int
    fps: float
    duration: float
    codec: str
    rotation: int


def probe_upload(path: str | Path) -> VideoProbe:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-show_format", "-of", "json", str(path)],
            check=True, capture_output=True, text=True, timeout=60,
        ).stdout
        data = json.loads(out)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, json.JSONDecodeError) as e:
        raise NotAVideo("ffprobe не смог прочитать файл") from e
    streams = data.get("streams") or []
    if not streams:
        raise NotAVideo("в файле нет видеодорожки")
    s = streams[0]
    codec = s.get("codec_name") or ""
    if codec in IMAGE_CODECS:
        raise NotAVideo("это картинка, а не видео")
    try:
        duration = float(s.get("duration") or data.get("format", {}).get("duration") or 0)
        fps = float(Fraction(s.get("avg_frame_rate") or "0/1")) if s.get("avg_frame_rate") not in (None, "0/0") else 0.0
        if not fps:
            fps = float(Fraction(s.get("r_frame_rate") or "30/1"))
        w, h = int(s["width"]), int(s["height"])
    except (KeyError, ValueError, ZeroDivisionError) as e:
        raise NotAVideo("не удалось прочитать параметры видео") from e
    if duration < MIN_DURATION or w <= 0 or h <= 0:
        raise NotAVideo("видео слишком короткое")
    rotation = 0
    for sd in s.get("side_data_list") or []:
        if "rotation" in sd:
            rotation = int(sd["rotation"])
    if "rotate" in (s.get("tags") or {}):
        rotation = int(s["tags"]["rotate"])
    rotation %= 360
    if rotation in (90, 270):
        w, h = h, w
    return VideoProbe(w, h, fps, duration, codec, rotation)


# Короткая сторона не больше 720, без увеличения; размеры четные.
SCALE_720 = (
    "scale=w='if(gte(iw,ih),-2,min(720,trunc(iw/2)*2))':"
    "h='if(gte(iw,ih),min(720,trunc(ih/2)*2),-2)'"
)


def transcode(
    src: str | Path,
    dst: str | Path,
    *,
    duration: float,
    progress: Callable[[float], None] | None = None,
    threads: int = 0,
) -> None:
    """Перекодирует в H.264 для браузера. Пишет во временный файл и переименовывает в конце."""
    dst = Path(dst)
    part = dst.with_name(dst.name + ".part.mp4")
    cmd = [
        "ffmpeg", "-y", "-v", "error", "-nostats", "-progress", "pipe:1",
        "-i", str(src),
        "-map", "0:v:0", "-map", "0:a:0?",
        "-vf", SCALE_720,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-g", "60",
        "-pix_fmt", "yuv420p", "-profile:v", "high",
        "-c:a", "aac", "-b:a", "96k", "-ac", "2",
        "-movflags", "+faststart",
        "-threads", str(threads),
        str(part),
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert proc.stdout is not None
    try:
        for line in proc.stdout:
            key, _, value = line.strip().partition("=")
            if key == "out_time_us" and progress and duration > 0:
                try:
                    progress(min(0.99, max(0.0, int(value) / 1e6 / duration)))
                except ValueError:
                    pass
        err = proc.stderr.read() if proc.stderr else ""
        code = proc.wait()
    except BaseException:
        proc.kill()
        proc.wait()
        part.unlink(missing_ok=True)
        raise
    if code != 0:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"ffmpeg завершился с кодом {code}: {err.strip()[-500:]}")
    part.replace(dst)
    if progress:
        progress(1.0)


def save_jpeg(frame_rgb: np.ndarray, path: str | Path, *, width: int | None = None, quality: int = 88) -> None:
    import cv2

    img = frame_rgb
    if width and img.shape[1] > width:
        h = int(round(img.shape[0] * width / img.shape[1] / 2) * 2)
        img = cv2.resize(img, (width, h), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("не удалось сохранить кадр")
    Path(path).write_bytes(buf.tobytes())


# --- кадр для настройки ---


def candidate_times(duration: float, n: int = 8) -> list[float]:
    """n моментов, равномерно по видео, без самого начала и конца (там обычно настройка камеры)."""
    a = min(duration * 0.05, 10.0)
    b = duration - min(duration * 0.05, 5.0)
    if b <= a:
        a, b = duration * 0.1, duration * 0.9
    return [round(float(t), 3) for t in np.linspace(a, b, n + 2)[1:-1]]


def people_from_detections(
    boxes: np.ndarray, scores: np.ndarray, kpts: np.ndarray, *, min_score: float = PERSON_MIN_SCORE,
) -> list[tuple[SetupPerson, float]]:
    """Детекции RTMO в долях кадра → люди с точкой между стоп (лодыжки или низ рамки)."""
    out: list[tuple[SetupPerson, float]] = []
    for b, s, k in zip(boxes, scores, kpts, strict=True):
        if float(s) < min_score:
            continue
        u1, v1, u2, v2 = (float(x) for x in np.clip(b, 0.0, 1.0))
        la, ra = k[15], k[16]
        if la[2] >= ANKLE_MIN_CONF and ra[2] >= ANKLE_MIN_CONF:
            foot: Pt = (float((la[0] + ra[0]) / 2), float((la[1] + ra[1]) / 2))
        else:
            foot = ((u1 + u2) / 2, v2)
        out.append((SetupPerson(box=(u1, v1, u2, v2), foot=foot), float(s)))
    out.sort(key=lambda ps: -ps[1])
    return out[:MAX_PEOPLE]


def choose_setup_index(cands: list[list[tuple[SetupPerson, float]]]) -> int:
    """Лучший кадр: 2–4 человека в нижней половине кадра (наш корт), из таких — где людей больше."""
    if not cands:
        raise ValueError("нет кадров")

    def key(i: int):
        lower = [s for p, s in cands[i] if p.foot[1] >= 0.5]
        n = len(lower)
        ok = 2 <= n <= 4
        mean = float(np.mean(lower)) if lower else 0.0
        return (ok, n if ok else -abs(n - 3), mean, -abs(i - (len(cands) - 1) / 2))

    if not any(cands):
        return (len(cands) - 1) // 2
    return max(range(len(cands)), key=key)


def detect_people(detector, frame_rgb: np.ndarray) -> list[tuple[SetupPerson, float]]:
    import cv2

    from .pipeline.players import IN

    h, w = frame_rgb.shape[:2]
    s = IN / max(w, h)
    sw, sh = int(round(w * s)), int(round(h * s))
    small = cv2.resize(cv2.cvtColor(frame_rgb, cv2.COLOR_RGB2BGR), (sw, sh), interpolation=cv2.INTER_AREA)
    boxes, scores, kpts = detector(small)
    boxes = boxes / np.array([sw, sh, sw, sh], np.float32)
    kpts = kpts.copy()
    kpts[..., 0] /= sw
    kpts[..., 1] /= sh
    return people_from_detections(boxes, scores, kpts)


def pose_model_path(models_dir: Path) -> Path | None:
    p = Path(models_dir) / "rtmo-m.onnx"
    return p if p.exists() else None


def pick_setup_frame(
    video_path: str | Path, width: int, height: int, duration: float, models_dir: Path, *, n: int = 8,
) -> tuple[float, np.ndarray, list[SetupPerson]]:
    """Кадр для шага настройки: (время, кадр RGB, люди). Видео уже перекодировано для браузера."""
    from .pipeline.video import read_frame

    times = candidate_times(duration, n)
    model = pose_model_path(models_dir)
    if model is None:
        log.info("нет %s: кадр настройки без поиска людей", Path(models_dir) / "rtmo-m.onnx")
        t = times[len(times) // 2]
        return t, read_frame(video_path, t, (width, height)), []

    from .pipeline.players import PoseDetector

    detector = PoseDetector(model, threads=2)
    kept: list[float] = []
    frames: list[np.ndarray] = []
    cands: list[list[tuple[SetupPerson, float]]] = []
    for t in times:
        try:
            f = read_frame(video_path, t, (width, height))
        except ValueError:
            continue
        kept.append(t)
        frames.append(f)
        cands.append(detect_people(detector, f))
    if not frames:
        raise RuntimeError("не удалось прочитать ни одного кадра")
    i = choose_setup_index(cands)
    return kept[i], frames[i], [p for p, _ in cands[i]]


def guess_court(frame_rgb: np.ndarray) -> list[Pt] | None:
    """Подсказка 4 углов корта, если модуль корта уже есть. Любая ошибка = нет подсказки."""
    try:
        from .pipeline import court  # type: ignore[attr-defined]
    except ImportError:
        return None
    fn = getattr(court, "guess_court", None)
    if fn is None:
        return None
    try:
        pts = fn(frame_rgb)
    except Exception:  # noqa: BLE001
        log.exception("guess_court упал")
        return None
    if pts is None:
        return None
    pts = [(float(u), float(v)) for u, v in pts]
    return pts if len(pts) == 4 else None
