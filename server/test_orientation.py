"""Synthetic QuickTime atoms and rendered frames, independent of user recordings."""

import json
import struct
import subprocess

import cv2
import pytest

from server import media, orientation


def box(tag, data):
    return struct.pack(">I4s", 8 + len(data), tag) + data


def mov(tmp_path, monkeypatch, *, key=b"video-orientation", values=(1, 6, 1, 6, 1), rotation=False):
    # Extended-size mdat precedes moov, as in a camera file without faststart.
    ftyp = box(b"ftyp", b"qt  " + b"\0" * 8)
    samples = b"".join(struct.pack(">IIH", 10, 1, code) for code in values)
    mdat = struct.pack(">I4sQ", 1, b"mdat", 16 + len(samples)) + samples
    keyd = box(b"keyd", b"mdtacom.apple.quicktime." + key)
    dtype = box(b"dtyp", struct.pack(">II", 0, 66))
    keys = box(b"keys", box(struct.pack(">I", 1), keyd + dtype))
    desc = box(b"mebx", b"\0" * 7 + b"\1" + keys)
    table = box(b"stsd", struct.pack(">II", 0, 1) + desc)
    header = box(b"tkhd", struct.pack(">6I", 0, 0, 0, 7, 0, 0))
    track = box(b"trak", header + box(b"mdia", box(b"minf", box(b"stbl", table))))
    path = tmp_path / "input.mov"
    path.write_bytes(ftyp + mdat + box(b"moov", track))
    times = (0, 0.731667, 0.74, 0.741667, 76.811667, 100)
    packets = [
        {
            "pts_time": str(t),
            "duration_time": str(times[i + 1] - t),
            "size": "10",
            "pos": str(len(ftyp) + 16 + i * 10),
        }
        for i, t in enumerate(times[:-1])
    ]

    def probe(_path, _options, *args):
        if "i:7" in args:
            assert "-read_intervals" in args and "-show_data" not in args
            return {"streams": [{"codec_tag_string": "mebx", "nb_frames": "5"}], "packets": packets}
        assert "V" in args
        side_data = [{"side_data_type": "Display Matrix", "rotation": 90}] if rotation else []
        return {"streams": [{"width": 1920, "height": 1080, "side_data_list": side_data, "start_time": "0"}]}

    monkeypatch.setattr(orientation, "_probe", probe)
    return path, packets


def test_timed_tag_requires_matching_track_and_unbroken_timeline(tmp_path, monkeypatch):
    path, packets = mov(tmp_path, monkeypatch)
    filters = orientation.video_filter(path, 100, media.MOV)
    assert "gte(t,0.741667)*lt(t,76.811667)" in filters
    assert "0.731667" not in filters
    assert orientation.video_filter(path, 101, media.MOV) is None
    packets[3]["pts_time"] = "0.8"
    assert orientation.video_filter(path, 100, media.MOV) is None


@pytest.mark.parametrize(
    "changes",
    [
        {"key": b"detected-face"},
        {"values": (1, 1, 1, 1, 1)},
        {"values": (1, 6, 1, 1, 1)},
        {"values": (1, 6, 1, 8, 1)},
        {"rotation": True},
    ],
)
def test_unconfirmed_metadata_does_not_override_autorotation(tmp_path, monkeypatch, changes):
    path, _ = mov(tmp_path, monkeypatch, **changes)
    assert orientation.video_filter(path, 100, media.MOV) is None


def test_truncated_atoms_and_non_quicktime_skip_probing(tmp_path, monkeypatch):
    path = tmp_path / "video"
    monkeypatch.setattr(orientation, "_probe", lambda *args: pytest.fail("unexpected ffprobe"))
    for data in (b"", b"\0\0\0\x0cftypisom", box(b"ftyp", b"qt  ") + struct.pack(">I4s", 1, b"mdat")):
        path.write_bytes(data)
        assert orientation.video_filter(path, 2, media.MOV) is None


def test_turn_preserves_audio_edges_and_frame_count(tmp_path, monkeypatch):
    original = tmp_path / "original"
    colors = (
        "color=white:size=320x180:rate=30:duration=3,"
        "drawbox=x=0:y=0:w=160:h=90:color=red:t=fill,"
        "drawbox=x=0:y=90:w=160:h=90:color=blue:t=fill"
    )
    subprocess.run(
        [
            *media.FFMPEG,
            "-f",
            "lavfi",
            "-i",
            colors,
            "-f",
            "lavfi",
            "-i",
            "sine=duration=3",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-f",
            "mov",
            original,
        ],
        check=True,
    )
    with monkeypatch.context() as patch:
        patch.setattr(orientation, "video_filter", lambda *_: orientation._filters(320, 180, [(1, 2)]))
        assert media.prepare(tmp_path, 3, lambda *_: None) == 3
    path = tmp_path / "video.mp4"
    raw = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_name,duration",
            "-of",
            "json",
            path,
        ]
    )
    streams = json.loads(raw)["streams"]
    assert [s["codec_name"] for s in streams] == ["h264", "aac"]
    assert all(abs(float(s["duration"]) - 3) < 0.05 for s in streams)
    cap = cv2.VideoCapture(str(path))
    try:
        assert cap.get(cv2.CAP_PROP_FRAME_COUNT) == 90
        for i in range(90):
            ok, frame = cap.read()
            assert ok and frame.shape == (180, 320, 3)
            if 30 <= i < 60:
                # Black side bars. Red top left rotates to top right, blue to top left.
                assert frame[:, :100].mean() < 5 and frame[:, -100:].mean() < 5
                assert frame[40, 185, 2] > 230 and frame[40, 135, 0] > 230
                assert frame[150, 135].min() > 230
            else:
                assert frame[40, 3, 2] > 230 and frame[140, 3, 0] > 230
                assert frame[40, 315].min() > 230
    finally:
        cap.release()

    # A normal phone file using only a display matrix stays on ffmpeg's own path.
    upright = tmp_path / "vertical.mov"
    subprocess.run(
        [
            *media.FFMPEG,
            "-display_rotation:v:0",
            "90",
            "-i",
            original,
            "-c",
            "copy",
            upright,
        ],
        check=True,
    )
    upright.replace(original)
    assert orientation.video_filter(original, 3, media.MOV) is None
    assert media.prepare(tmp_path, 3, lambda *_: None) == 3
    cap = cv2.VideoCapture(str(path))
    try:
        assert cap.read()[1].shape == (320, 180, 3)
    finally:
        cap.release()
