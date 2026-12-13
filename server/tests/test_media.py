"""Подготовка видео: проверка файла, перекодирование, выбор кадра для настройки."""
from __future__ import annotations

import json
import subprocess

import numpy as np
import pytest


def _make(tmp_path, name: str, size: str, seconds: float = 1.0, audio: bool = False):
    out = tmp_path / name
    cmd = ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"testsrc=size={size}:rate=30"]
    if audio:
        cmd += ["-f", "lavfi", "-i", "sine=frequency=440"]
    cmd += ["-t", str(seconds), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
    if audio:
        cmd += ["-c:a", "aac", "-shortest"]
    subprocess.run(cmd + [str(out)], check=True)
    return out


def _streams(path) -> list[dict]:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return json.loads(out)["streams"]


def test_probe_upload_accepts_video(tiny_video):
    from bai.media import probe_upload

    info = probe_upload(tiny_video)
    assert (info.width, info.height) == (640, 360)
    assert abs(info.duration - 3.0) < 0.1
    assert abs(info.fps - 30) < 0.01


@pytest.mark.parametrize("content", [b"", b"hello world", b"\x00" * 4096])
def test_probe_upload_rejects_garbage(tmp_path, content):
    from bai.media import NotAVideo, probe_upload

    p = tmp_path / "x.mov"
    p.write_bytes(content)
    with pytest.raises(NotAVideo):
        probe_upload(p)


def test_probe_upload_rejects_image(tmp_path):
    from bai.media import NotAVideo, probe_upload

    img = tmp_path / "a.png"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240", "-frames:v", "1", str(img)], check=True)
    with pytest.raises(NotAVideo):
        probe_upload(img)


def test_transcode_caps_short_side_at_720_and_keeps_audio(tmp_path):
    from bai.media import transcode

    src = _make(tmp_path, "big.mp4", "1280x960", seconds=1.0, audio=True)
    dst = tmp_path / "out.mp4"
    seen: list[float] = []
    transcode(src, dst, duration=1.0, progress=seen.append)
    streams = _streams(dst)
    v = next(s for s in streams if s["codec_type"] == "video")
    a = next(s for s in streams if s["codec_type"] == "audio")
    assert (v["width"], v["height"]) == (960, 720)
    assert v["codec_name"] == "h264" and a["codec_name"] == "aac"
    assert seen and seen[-1] == 1.0


def test_transcode_portrait_is_not_upscaled(tmp_path):
    from bai.media import transcode

    src = _make(tmp_path, "tall.mp4", "360x640", seconds=0.5)
    dst = tmp_path / "out.mp4"
    transcode(src, dst, duration=0.5)
    v = next(s for s in _streams(dst) if s["codec_type"] == "video")
    assert (v["width"], v["height"]) == (360, 640)


def test_candidate_times_inside_video():
    from bai.media import candidate_times

    for d in (3.0, 60.0, 1800.0):
        ts = candidate_times(d, 8)
        assert len(ts) == 8
        assert ts == sorted(ts)
        assert all(0 < t < d for t in ts)


def _person(u: float, v: float):
    from bai.schemas import SetupPerson

    return SetupPerson(box=(u - 0.03, v - 0.2, u + 0.03, v), foot=(u, v))


def test_choose_setup_frame_prefers_2_to_4_people_low_in_frame():
    from bai.media import choose_setup_index

    upper = [(_person(0.2, 0.3), 0.9)] * 4  # люди в верхней половине кадра (соседний корт) не считаются
    cands = [
        [],
        upper,
        [(_person(0.5, 0.8), 0.9)] * 6,
        [(_person(0.5, 0.8), 0.6)] * 2,
        [(_person(0.5, 0.8), 0.6)] * 3 + upper,
        [(_person(0.5, 0.8), 0.9)],
    ]
    assert choose_setup_index(cands) == 4


def test_choose_setup_frame_without_people_takes_middle():
    from bai.media import choose_setup_index

    assert choose_setup_index([[], [], [], [], []]) == 2


def test_people_from_detections_uses_ankles_or_box_bottom():
    from bai.media import people_from_detections

    boxes = np.array([[0.1, 0.2, 0.3, 0.9], [0.5, 0.4, 0.6, 0.8], [0.7, 0.1, 0.8, 0.2]], np.float32)
    scores = np.array([0.9, 0.8, 0.2], np.float32)
    kpts = np.zeros((3, 17, 3), np.float32)
    kpts[0, 15] = (0.15, 0.88, 0.9)
    kpts[0, 16] = (0.25, 0.86, 0.9)
    kpts[1, 15] = (0.52, 0.79, 0.1)  # лодыжка не видна: берем низ рамки
    out = people_from_detections(boxes, scores, kpts)
    assert len(out) == 2  # слабую детекцию отбросили
    (p0, s0), (p1, s1) = out
    assert p0.foot == pytest.approx((0.2, 0.87))
    assert p1.foot == pytest.approx((0.55, 0.8))
    assert p0.box == pytest.approx((0.1, 0.2, 0.3, 0.9))
    assert s0 == pytest.approx(0.9)
