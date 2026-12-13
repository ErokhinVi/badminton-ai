"""Honor QuickTime's timed orientation only for verified upright / quarter-turn changes.

The static display matrix, if present, still belongs to ffmpeg's normal autorotation.
Read only atom headers and tiny orientation samples, never copy the mdat payload.
"""

import json
import math
import struct
import subprocess
from pathlib import Path

MAX_SAMPLES = 64
ORIENTATION = b"keydmdtacom.apple.quicktime.video-orientation"
UINT16 = b"\x00\x00\x00\x10dtyp\x00\x00\x00\x00\x00\x00\x00\x42"
SAMPLE = b"\x00\x00\x00\x0a\x00\x00\x00\x01"


def _boxes(source, bounds):
    """Skip payloads including 64-bit mdat and reject invalid lengths / excessive nesting width."""
    at, end = bounds
    for _ in range(256):
        if at == end:
            return
        if end - at < 8:
            raise ValueError()
        source.seek(at)
        size, tag = struct.unpack(">I4s", source.read(8))
        if size == 1:
            size = struct.unpack(">Q", source.read(8))[0]
        elif size == 0:
            size = end - at
        start = source.tell()
        at += size
        if not start <= at <= end:
            raise ValueError()
        yield tag, (start, at)
    raise ValueError()


def _child(source, bounds, tag):
    return next((box for kind, box in _boxes(source, bounds) if kind == tag), None)


def _track_id(source):
    # Other mebx streams can contain face or camera metadata. Match the actual
    # stsd key, key index and datatype in the same track as the tkhd track ID.
    source.seek(0)
    if source.read(12)[4:] != b"ftypqt  ":
        return None
    movie = _child(source, (0, source.seek(0, 2)), b"moov")
    if not movie:
        return None
    found = None
    for kind, track in _boxes(source, movie):
        if kind != b"trak":
            continue
        box = track
        for name in (b"mdia", b"minf", b"stbl", b"stsd"):
            box = _child(source, box, name)
            if not box:
                break
        if not box or box[1] - box[0] > 1024:
            continue
        source.seek(box[0])
        desc = source.read(box[1] - box[0])
        if (
            desc[:8] != struct.pack(">II", 0, 1)
            or desc[12:16] != b"mebx"
            or desc[28:32] != b"keys"
            or not desc[36:].startswith(struct.pack(">II", 1, len(ORIENTATION) + 4) + ORIENTATION + UINT16)
        ):
            continue
        header = _child(source, track, b"tkhd")
        if found is not None or not header or header[1] - header[0] < 24:
            return None
        source.seek(header[0])
        raw = source.read(24)
        if raw[0] not in (0, 1):
            return None
        found = struct.unpack_from(">I", raw, 20 if raw[0] else 12)[0]
    return found


def _windows(source, packets, duration):
    if not 2 <= len(packets) <= MAX_SAMPLES:
        return []
    end = 0.0
    upright = False
    turns = []
    for packet in packets:
        start, span = float(packet["pts_time"]), float(packet["duration_time"])
        if not (abs(start - end) < 0.001 and 0 < span <= duration + 0.05 and int(packet["size"]) == 10):
            return []
        end = start + span
        source.seek(int(packet["pos"]))
        data = source.read(10)
        if len(data) != 10 or data[:8] != SAMPLE:
            return []
        value = int.from_bytes(data[8:], "big")
        if value not in (1, 6):
            return []
        # Ignore sensor jitter briefer than one output frame.
        if span >= 1 / 30:
            if value == 6:
                turns.append((start, end))
            else:
                upright = True
    return turns if upright and abs(end - duration) < 0.05 else []


def _filters(width, height, windows):
    # Both filters see the same post-fps timestamps. Their frame counters differ
    # by one on some FFmpeg versions. Keep one canvas and one continuous A/V clock.
    scale = min(1, 1920 / width, 1080 / height)
    w, h = 2 * int(width * scale / 2), 2 * int(height * scale / 2)
    short = 2 * round(h * h / w / 2)
    when = "+".join(f"gte(t,{start:.6f})*lt(t,{end:.6f})" for start, end in windows)
    return (
        f"fps=30,scale=w='if({when},{h},{w})':h='if({when},{short},{h})':eval=frame,"
        f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:eval=frame,setsar=1,"
        f"rotate=PI/2:bilinear=0:enable='{when}'"
    )


def _probe(path, options, *args):
    return json.loads(
        subprocess.check_output(
            ["ffprobe", "-v", "error", *args, "-of", "json", *options, path],
            timeout=20,
            stderr=subprocess.DEVNULL,
        )
    )


def video_filter(path: Path, duration: float, input_options: list[str]) -> str | None:
    """None means use the normal filter graph and leave static rotation alone."""
    try:
        with path.open("rb") as source:
            track = _track_id(source)
            if not track:
                return None
            data = _probe(
                path,
                input_options,
                "-select_streams",
                f"i:{track}",
                "-read_intervals",
                f"%+#{MAX_SAMPLES + 1}",
                "-show_entries",
                "packet=pts_time,duration_time,size,pos:stream=codec_tag_string,nb_frames",
            )
            (stream,) = data["streams"]
            if stream["codec_tag_string"] != "mebx" or int(stream["nb_frames"]) != len(data["packets"]):
                return None
            windows = _windows(source, data["packets"], duration)
            if not windows:
                return None
        (video,) = _probe(
            path,
            input_options,
            "-select_streams",
            "V",
            "-show_entries",
            "stream=width,height,start_time,sample_aspect_ratio:stream_side_data=side_data_type,rotation",
        )["streams"]
        width, height = video["width"], video["height"]
        if (
            not 16 <= height < width <= 8192
            or not math.isclose(float(video["start_time"]), 0, abs_tol=0.001)
            or video.get("sample_aspect_ratio", "1:1") != "1:1"
            or any(
                "rotation" in s or s.get("side_data_type") == "Display Matrix"
                for s in video.get("side_data_list", [])
            )
        ):
            return None
        return _filters(width, height, windows)
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        OverflowError,
        struct.error,
        subprocess.SubprocessError,
    ):
        return None
