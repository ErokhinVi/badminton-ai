"""Stream one multipart file to disk and keep only its browser-compatible copy."""

import datetime
import json
import logging
import math
import os
import shutil
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from threading import BoundedSemaphore, Thread

from fastapi import HTTPException, Request
from python_multipart.exceptions import FormParserError
from python_multipart.multipart import MultipartParser, parse_options_header
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from . import orientation

MAX_BYTES = 4 * 1024**3
MAX_BODY = MAX_BYTES + 65536
DISK_RESERVE = 512 << 20
MAX_SECONDS = 4 * 3600
MAX_PIXELS = 8192 * 4320
STALL_SECONDS = 180
FFMPEG = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-filter_threads", "4", "-y"]
# Local, self-contained files only. Enforce the pixel limit in the decoder too.
MOV = [
    "-protocol_whitelist",
    "file",
    "-f",
    "mov",
    "-enable_drefs",
    "0",
    "-use_absolute_path",
    "0",
    "-max_pixels",
    str(MAX_PIXELS),
    "-i",
]
STREAMS = [
    "-map",
    "0:V:0",
    "-map",
    "0:a:0?",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
]
SOFTWARE = ["-c:v", "libx264", "-threads", "4", "-preset", "veryfast", "-crf", "20"]
NVENC = ["-c:v", "h264_nvenc", "-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", "20", "-b:v", "0"]
OUTPUT = [
    "-pix_fmt",
    "yuv420p",
    "-g",
    "60",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
]
FILTERS = (
    "fps=30,scale='if(gte(iw,ih),min(1920,iw),min(1080,iw))':"
    "'if(gte(iw,ih),min(1080,ih),min(1920,ih))':"
    "force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1"
)
INVALID_VIDEO = "Не удалось открыть видео. Выберите файл MP4 или MOV с видеодорожкой."
TOO_LARGE = "Файл больше 4 ГБ. Выберите видео поменьше."
NO_SPACE = "На сервере мало свободного места. Удалите ненужные записи или попробуйте позже."
logger = logging.getLogger(__name__)
upload_slots = BoundedSemaphore(4)
frame_slots = BoundedSemaphore(4)
clip_slots = BoundedSemaphore(2)


@contextmanager
def capacity(slots, wait=0):
    if not slots.acquire(timeout=wait):
        raise HTTPException(429, "Сервер занят. Попробуйте через несколько секунд.", {"Retry-After": "5"})
    try:
        yield
    finally:
        slots.release()


def check_space(folder: Path, incoming=0):
    if shutil.disk_usage(folder).free < DISK_RESERVE + incoming:
        raise HTTPException(507, NO_SPACE)


async def upload(request: Request, path: Path) -> float:
    with capacity(upload_slots):
        return await _receive_video(request, path)


async def _receive_video(request: Request, path: Path) -> float:
    """Write directly into a server-generated path, even for chunked HTTP bodies."""
    content_type, params = parse_options_header(request.headers.get("content-type", ""))
    boundary = params.get(b"boundary")
    if content_type != b"multipart/form-data" or not boundary or len(boundary) > 200:
        raise HTTPException(422, "Выберите видео.")

    field, value = bytearray(), bytearray()
    accepted = complete = False
    next_check = 16 << 20

    def header_end():
        nonlocal accepted
        if field.lower() == b"content-disposition":
            _, options = parse_options_header(bytes(value))
            filename = options.get(b"filename", b"").lower()
            if options.get(b"name") != b"file" or not filename.endswith((b".mp4", b".mov")):
                raise HTTPException(422, INVALID_VIDEO)
            accepted = True
        field.clear()
        value.clear()

    def write(data, start, end):
        nonlocal next_check
        if not accepted:
            raise HTTPException(422, INVALID_VIDEO)
        total = output.tell() + end - start
        if total > MAX_BYTES:
            raise HTTPException(413, TOO_LARGE)
        if total >= next_check:
            check_space(path.parent, end - start)
            next_check = total + (16 << 20)
        output.write(data[start:end])

    def begin():
        if accepted:
            raise HTTPException(422, "Загрузите по одному видео за раз.")

    def finish():
        nonlocal complete
        complete = True

    parser = MultipartParser(
        boundary,
        {
            "on_part_begin": begin,
            "on_header_field": lambda b, i, j: field.extend(b[i:j]),
            "on_header_value": lambda b, i, j: value.extend(b[i:j]),
            "on_header_end": header_end,
            "on_part_data": write,
            "on_end": finish,
        },
    )
    try:
        await run_in_threadpool(check_space, path.parent, int(request.headers.get("content-length", "0")))
        with path.open("xb") as output:
            size = 0
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_BODY:
                    raise HTTPException(413, TOO_LARGE)
                if chunk:
                    await run_in_threadpool(parser.write, chunk)
            parser.finalize()
            if not complete or not output.tell():
                raise HTTPException(422, "Видео загрузилось не полностью. Попробуйте еще раз.")
    except ClientDisconnect as exc:
        raise HTTPException(400, "Загрузка прервана.") from exc
    except (FormParserError, ValueError) as exc:
        raise HTTPException(422, INVALID_VIDEO) from exc
    except OSError as exc:
        raise HTTPException(507, "Не удалось сохранить видео. Проверьте место на диске.") from exc
    return await run_in_threadpool(duration, path)


def duration(path: Path) -> float:
    try:
        raw = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "V:0",
                "-show_entries",
                "stream=duration,width,height:format=duration",
                "-of",
                "json",
                *MOV,
                path,
            ],
            timeout=30,
            stderr=subprocess.DEVNULL,
        )
        metadata = json.loads(raw)
        stream = metadata["streams"][0]
        seconds = float(stream.get("duration") or metadata["format"]["duration"])
        w, h = stream["width"], stream["height"]
        if min(w, h) < 2 or not math.isfinite(seconds) or seconds <= 0:
            raise ValueError()
        # Court tracking normalizes width, so extreme portrait aspect ratios
        # could otherwise produce a huge intermediate image from a tiny input.
        if max(w, h) > 8 * min(w, h):
            raise HTTPException(422, "Проверьте пропорции кадра. Видео слишком узкое.")
        if w * h > MAX_PIXELS or max(w, h) > 8192:
            raise HTTPException(422, "Разрешение выше 8K. Выберите видео меньшего размера.")
        if seconds > MAX_SECONDS:
            raise HTTPException(422, "Запись длиннее четырех часов. Разделите ее на несколько частей.")
        return seconds
    except FileNotFoundError as exc:
        raise HTTPException(503, "На сервере нужен FFmpeg с ffprobe.") from exc
    except (subprocess.SubprocessError, KeyError, IndexError, ValueError, TypeError) as exc:
        raise HTTPException(422, INVALID_VIDEO) from exc


def recorded_at(path: Path) -> datetime.datetime | None:
    """Only trust a local capture date that carries a device time zone. Ignore export and GPS tags."""
    try:
        raw = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format_tags=com.apple.quicktime.creationdate",
                "-of",
                "json",
                *MOV,
                path,
            ],
            timeout=10,
            stderr=subprocess.DEVNULL,
        )
        value = json.loads(raw)["format"]["tags"]["com.apple.quicktime.creationdate"]
        when = datetime.datetime.fromisoformat(value)
        if (
            when.tzinfo
            and when.year >= 1990
            and when <= datetime.datetime.now(when.tzinfo) + datetime.timedelta(minutes=5)
        ):
            return when
    except (OSError, KeyError, ValueError, TypeError, OverflowError, subprocess.SubprocessError):
        pass
    return None


def prepare(folder: Path, seconds: float, progress) -> float:
    dest = folder / "video.mp4"
    if seconds >= 15 and os.getenv("BADMINTON_NVENC", "auto") != "0":
        try:
            return transcode(folder, seconds, progress, dest, accelerated=True)
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            logger.info("NVENC unavailable for this input, retrying in software")
    return transcode(folder, seconds, progress, dest, accelerated=False)


def _encode(command, dest, seconds, progress=None):
    """Keep the caller cancellable even when ffmpeg stops reporting progress."""
    check_space(dest.parent)
    last_output = began = time.monotonic()
    encoded = 0.0

    def read_progress():
        nonlocal last_output, encoded
        for line in proc.stdout:
            if line.startswith(b"out_time_us="):
                stamp = line.partition(b"=")[2].strip()
                if stamp.isdigit() and len(stamp) < 20 and int(stamp) / 1e6 > encoded:
                    encoded = int(stamp) / 1e6
                    last_output = time.monotonic()

    try:
        proc = subprocess.Popen(
            [*FFMPEG, "-progress", "pipe:1", *command, dest],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
    except FileNotFoundError as exc:
        raise HTTPException(503, "На сервере нужен FFmpeg.") from exc
    with proc:
        reader = Thread(target=read_progress, daemon=True)
        reader.start()
        try:
            while proc.poll() is None:
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    now = time.monotonic()
                    if now - last_output > STALL_SECONDS or now - began > max(300, 5 * seconds):
                        raise HTTPException(504, "Обработка видео заняла слишком много времени.")
                    check_space(dest.parent)
                    if progress:
                        progress(min(0.98, encoded / seconds), "Готовим видео для просмотра")
        finally:
            if proc.poll() is None:
                proc.kill()
            reader.join(timeout=5)
        check_space(dest.parent)
        if proc.returncode:
            raise HTTPException(422, "Не удалось подготовить видео. Проверьте файл.")
    actual = duration(dest)
    if abs(actual - seconds) > max(0.5, seconds * 0.002):
        raise HTTPException(422, "Длительность записи изменилась при обработке. Проверьте исходный файл.")
    return actual


def transcode(folder, seconds, progress, dest, accelerated):
    decoding = ["-hwaccel", "cuda"] if accelerated else []
    codec = NVENC if accelerated else SOFTWARE
    command = [
        *decoding,
        "-threads",
        "4",
        *MOV,
        folder / "original",
        "-t",
        str(seconds),
        "-vf",
        orientation.video_filter(folder / "original", seconds, MOV) or FILTERS,
        *STREAMS,
        *codec,
        *OUTPUT,
    ]
    seconds = _encode(command, dest, seconds, progress)
    # The single background conversion worker must not compete with slider requests.
    (folder / "poster.jpg").write_bytes(_frame(dest, 0))
    return seconds


def frame(path: Path, at: float) -> bytes:
    with capacity(frame_slots, wait=1):
        return _frame(path, at)


def _frame(path: Path, at: float) -> bytes:
    try:
        data = subprocess.check_output(
            [
                *FFMPEG,
                "-ss",
                f"{at:.6f}",
                "-threads",
                "2",
                *MOV,
                path,
                "-frames:v",
                "1",
                "-threads",
                "2",
                "-c:v",
                "mjpeg",
                "-q:v",
                "2",
                "-f",
                "image2pipe",
                "pipe:1",
            ],
            timeout=30,
            stderr=subprocess.DEVNULL,
        )
        if not data:
            raise ValueError()
        return data
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise HTTPException(422, "Не удалось прочитать кадр. Выберите другое время.") from exc


def clip(path: Path, destination: Path, start: float, end: float):
    with capacity(clip_slots, wait=1):
        try:
            _encode(
                [
                    "-ss",
                    f"{start:.6f}",
                    "-threads",
                    "2",
                    *MOV,
                    path,
                    "-t",
                    f"{end - start:.6f}",
                    *STREAMS,
                    *SOFTWARE,
                    *OUTPUT,
                ],
                destination,
                end - start,
            )
        except (OSError, subprocess.SubprocessError, HTTPException) as exc:
            destination.unlink(missing_ok=True)
            if isinstance(exc, HTTPException) and exc.status_code != 422:
                raise
            logger.warning("Clip encoding failed: %s", type(exc).__name__)
            raise HTTPException(422, "Не удалось вырезать клип. Проверьте его границы.") from exc
