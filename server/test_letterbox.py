"""TrackNet letterbox regressions. No model download or GPU required."""

from pathlib import Path
from threading import Event

import cv2
import numpy as np
import pytest

from server import shuttle


def _frame(brightness, dx=0, dy=0, width=320, height=180):
    image = np.zeros((height, width, 3), np.uint8)
    image[dy : height - dy, dx : width - dx] = brightness
    return image


@pytest.mark.parametrize("dx,dy", [(0, 0), (110, 0), (0, 36)])
def test_padding_measured_in_source_pixels(dx, dy):
    image = _frame(80, dx, dy)
    assert shuttle._margins(image) == (dx, dy)


def test_dark_arena_black_frames_and_asymmetric_edges_are_not_crops():
    # Contrast in the centre and a gradual falloff into very dark stands.
    y, x = np.mgrid[-1:1:180j, -1:1:320j]
    arena = np.uint8(145 * np.maximum(0, 1 - x * x - y * y) ** 2)
    arena = cv2.cvtColor(arena, cv2.COLOR_GRAY2BGR)
    cv2.circle(arena, (90, 66), 4, (245, 245, 245), -1)
    uneven = _frame(93, dx=90)
    uneven[:, :110] = 0
    for image in [arena, uneven, _frame(0), _frame(18, dx=60), _frame(7)]:
        assert shuttle._margins(image) == (0, 0)


def test_regular_match_stays_full_frame():
    clip = Path(__file__).parents[1] / "web/public/doubles.mp4"
    if not clip.is_file():
        pytest.skip("Optional local demo video")
    video = cv2.VideoCapture(str(clip))
    try:
        for i in np.linspace(0, video.get(cv2.CAP_PROP_FRAME_COUNT), 12, endpoint=False):
            video.set(cv2.CAP_PROP_POS_FRAMES, int(i))
            ok, image = video.read()
            assert ok and shuttle._margins(image) == (0, 0)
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


def test_a_two_frame_flash_does_not_change_the_view():
    regular = _frame(145)
    flash = _frame(80, dx=110)
    video = _Video([regular, flash, flash, regular, flash, flash, flash, regular, regular, regular])
    samples = list(shuttle._samples(video, 30, Event()))
    assert [s[0] for s in samples] == [(0, 0)] * 4 + [(110, 0)] * 3 + [(0, 0)] * 3
    assert [s[1] for s in samples] == list(range(1, 11))


def test_windows_do_not_bridge_rotation_and_points_use_original_coordinates(monkeypatch):
    video = _Video([_frame(80)] * 16 + [_frame(110, dx=110)] * 16 + [_frame(160)] * 16)
    monkeypatch.setattr(shuttle.cv2, "VideoCapture", lambda _: video)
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
