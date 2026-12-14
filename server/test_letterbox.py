"""TrackNet letterbox regressions. No model download or GPU required."""

from pathlib import Path
from threading import Event

import cv2
import numpy as np
import pytest

from server import shuttle
from server.letterbox import active_bounds, margins


def _frame(brightness, dx=0, dy=0, width=320, height=180):
    image = np.zeros((height, width, 3), np.uint8)
    image[dy : height - dy, dx : width - dx] = brightness
    return image


@pytest.mark.parametrize("dx,dy", [(0, 0), (110, 0), (0, 36)])
def test_padding_measured_in_source_pixels(dx, dy):
    image = _frame(80, dx, dy)
    assert margins(image) == (dx, dy)


def test_dark_arena_black_frames_and_asymmetric_edges_are_not_crops():
    # Contrast in the centre and a gradual falloff into very dark stands.
    y, x = np.mgrid[-1:1:180j, -1:1:320j]
    arena = np.uint8(145 * np.maximum(0, 1 - x * x - y * y) ** 2)
    arena = cv2.cvtColor(arena, cv2.COLOR_GRAY2BGR)
    cv2.circle(arena, (90, 66), 4, (245, 245, 245), -1)
    uneven = _frame(93, dx=90)
    uneven[:, :110] = 0
    for image in [arena, uneven, _frame(0), _frame(18, dx=60), _frame(7)]:
        assert margins(image) == (0, 0)
        assert active_bounds(image) == (0, 0, 320, 180)


def test_offset_video_is_a_crop_for_calibration_but_not_a_centred_viewport():
    y, x = np.mgrid[:120, :320]
    image = cv2.cvtColor((40 + (x + y) % 130).astype(np.uint8), cv2.COLOR_GRAY2BGR)
    shifted = cv2.copyMakeBorder(image, 15, 45, 0, 0, cv2.BORDER_CONSTANT)
    assert active_bounds(shifted) == (0, 15, 320, 135)
    assert margins(shifted) == (0, 0)
    assert active_bounds(shifted[15:]) == (0, 0, 320, 165)
    # A stray bright feature along the border is not padding.
    shifted[:15, :, :] = 26
    assert active_bounds(shifted) == (0, 0, 320, 180)


def test_regular_match_stays_full_frame():
    clip = Path(__file__).parents[1] / "web/public/doubles.mp4"
    if not clip.is_file():
        pytest.skip("Optional local demo video")
    video = cv2.VideoCapture(str(clip))
    try:
        for i in np.linspace(0, video.get(cv2.CAP_PROP_FRAME_COUNT), 12, endpoint=False):
            video.set(cv2.CAP_PROP_POS_FRAMES, int(i))
            ok, image = video.read()
            assert ok and margins(image) == (0, 0)
    finally:
        video.release()


class _Video:
    def __init__(self, frames):
        self.frames = frames
        self.i = -1
        self.released = False

    def isOpened(self):
        return True

    def get(self, key):
        return {
            cv2.CAP_PROP_POS_MSEC: self.i * 1000 / 30,
            cv2.CAP_PROP_FPS: 30,
            cv2.CAP_PROP_FRAME_COUNT: len(self.frames),
        }[key]

    def grab(self):
        self.i += 1
        return self.i < len(self.frames)

    def retrieve(self):
        return True, self.frames[self.i]

    def release(self):
        self.released = True


def test_decoder_groups_match_inference_overlap_and_keep_tail():
    count = shuttle.BLOCK * 2 + shuttle.WINDOW + 5
    blocks = list(shuttle._blocks(iter(range(count))))
    assert [len(block) for block in blocks] == [shuttle.BLOCK + shuttle.WINDOW, shuttle.BLOCK, 5]
    assert [frame for block in blocks for frame in block] == list(range(count))


def test_a_two_frame_flash_does_not_change_the_view():
    regular = _frame(145)
    flash = _frame(80, dx=110)
    video = _Video([regular, flash, flash, regular, flash, flash, flash, regular, regular, regular])
    samples = list(shuttle._samples(video, 30, Event()))
    assert [s[0] for s in samples] == [(0, 0, 0, 0)] * 4 + [(110, 0, 110, 0)] * 3 + [(0, 0, 0, 0)] * 3
    assert [s[1] for s in samples] == list(range(1, 11))


@pytest.mark.parametrize("axis", ["dx", "dy"])
def test_codec_noise_at_the_black_border_does_not_split_an_exchange(axis):
    widths = [34, 33, 35, 36, 36, 36, 35, 32, 32, 32, 0, 0, 0, 48, 47, 49]
    video = _Video([_frame(110, **{axis: v}) for v in widths])
    samples = list(shuttle._samples(video, 30, Event()))
    slot = int(axis == "dy")
    assert [s[0][slot] for s in samples] == [34] * 10 + [0] * 3 + [48] * 3
    assert [s[1] for s in samples] == list(range(1, len(widths) + 1))


def test_windows_do_not_bridge_rotation_and_points_use_original_coordinates(monkeypatch):
    video = _Video([_frame(80)] * 16 + [_frame(110, dx=110)] * 16 + [_frame(160)] * 16)
    monkeypatch.setattr(shuttle, "open_video", lambda _: video)
    monkeypatch.setattr(shuttle, "install", lambda _: None)
    monkeypatch.setattr(shuttle, "load_model", lambda _: None)
    seen = []

    def heatmaps(model, images, cancelled):
        # The model must receive the entire active area, including its edges.
        value = int(images[0][0, 0, 0])
        assert all(image.min() == value == image.max() for image in images)
        seen.append((value, len(images)))
        return [[(36 + 7 * i, 85, 0.86, True)] for i in range(len(images))]

    monkeypatch.setattr(shuttle, "_heatmap_peaks", heatmaps)
    monkeypatch.setattr(shuttle, "_visible", lambda _, candidates: candidates)
    viewports = []
    result = shuttle.track("in-memory", lambda _: None, viewports=viewports)
    np.testing.assert_allclose(viewports, [[16 / 30, 32 / 30, 100 / 320]], atol=1e-5)
    assert seen == [(80, 16), (110, 16), (160, 16)]
    assert video.released
    assert len(result) >= 40
    for t, x, y, score in result:
        i = round(t * 30)
        local = (36.5 + 7 * (i % 16)) / 512
        if 16 <= i < 32:
            expected = (110 + local * 100) / 320
        else:
            expected = local
        assert x == pytest.approx(expected, abs=1e-6)
        assert y == pytest.approx(85.5 / 288, abs=1e-6)
        assert score == 0.86
        assert i not in (16, 17, 32, 33)


def test_crop_transforms_court_and_player_filters_and_maps_y_back():
    stamps = [i / 30 for i in range(10)]
    frames = [[shuttle.Peak(i, 32 + 6 * i, 60, 0.90, True)] for i in range(10)]
    court = [[0.31, 0.2], [0.52, 0.2], [0.60, 0.8], [0.30, 0.8]]
    players = [[0, 0, 0.33, 0.2], [0.1, 1, 0.36, 0.8]]
    assert shuttle._flights(frames, stamps, court, players) == []
    points = shuttle._flights(frames, stamps, court, players, margins=(0.30, 0.15))
    assert len(points) == len(frames)
    assert points[0][1] == pytest.approx(0.30 + 0.4 * 32.5 / 512, abs=1e-6)
    assert points[0][2] == pytest.approx(0.15 + 0.7 * 60.5 / 288, abs=1e-6)


@pytest.mark.parametrize("pads", [(24, 0, 70, 0), (0, 21, 0, 57), (34, 22, 66, 34)])
def test_tracking_removes_offset_borders_but_exports_original_pixels(pads, monkeypatch):
    left, top, right, bottom = pads
    x = np.arange(320, dtype=np.uint16)
    strip = cv2.cvtColor((45 + x[None, :] % 115).astype(np.uint8), cv2.COLOR_GRAY2BGR)
    active = np.repeat(strip, 180, axis=0)
    frame = cv2.copyMakeBorder(active, top, bottom, left, right, cv2.BORDER_CONSTANT)
    video = _Video([frame] * 16)
    monkeypatch.setattr(shuttle, "open_video", lambda _: video)
    monkeypatch.setattr(shuttle, "install", lambda _: None)
    monkeypatch.setattr(shuttle, "load_model", lambda _: None)

    def heatmaps(model, images, cancelled):
        assert min(im.min() for im in images) >= 45
        return [[(36 + 7 * i, 85, 0.86, True)] for i in range(len(images))]

    monkeypatch.setattr(shuttle, "_heatmap_peaks", heatmaps)
    monkeypatch.setattr(shuttle, "_visible", lambda _, c: c)
    viewports, arcs = [], []
    points = shuttle.track("offset", lambda _: None, viewports=viewports, evidence=arcs)
    assert len(points) == 16 and arcs and not viewports
    for t, x, y, _ in [*points, *(q for leg in arcs for q in leg.points)]:
        u = (36.5 + 7 * round(30 * t)) / 512
        assert x == pytest.approx((left + u * 320) / frame.shape[1], abs=1.1e-6)
        assert y == pytest.approx((top + 85.5 / 288 * 180) / frame.shape[0], abs=1.1e-6)


def test_offset_codec_noise_does_not_hide_a_change_of_bottom_edge():
    active = np.tile(np.arange(32, 152, dtype=np.uint8)[None, :, None], (72, 1, 3))
    sequence = []
    for b in [24, 26, 23, 24, 33, 35, 34]:
        bottom = cv2.resize(active, (120, 108 - b))
        sequence.append(cv2.copyMakeBorder(bottom, 12, b, 0, 0, cv2.BORDER_CONSTANT))
    samples = list(shuttle._samples(_Video(sequence), 30, Event()))
    assert [s[0] for s in samples] == [(0, 12, 0, 24)] * 4 + [(0, 12, 0, 33)] * 3
