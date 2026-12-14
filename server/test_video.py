from threading import Event
from types import SimpleNamespace

import cv2
import pytest

from server import video


def test_read_ahead_stays_bounded_and_propagates_decoder_failure():
    second = Event()
    third = Event()

    def groups():
        yield 1
        second.set()
        yield 2
        third.set()
        raise ValueError("decode failure")

    with video.prefetch(groups()) as frames:
        assert next(frames) == 1
        assert second.wait(3) and not third.is_set()
        assert next(frames) == 2
        with pytest.raises(ValueError, match="decode failure"):
            next(frames)


def test_early_exit_finishes_pending_read_before_reader_release():
    started = Event()
    done = Event()

    def groups():
        yield 1
        started.set()
        done.set()
        yield 2
        pytest.fail("A third read after the consumer stopped")

    with video.prefetch(groups()) as frames:
        assert next(frames) == 1
        assert started.wait(3)
    assert done.is_set()


@pytest.mark.parametrize("working", [True, False])
def test_windows_decoder_rewinds_or_falls_back(monkeypatch, working):
    events = []

    def capture(name, backend, params):
        assert backend == cv2.CAP_FFMPEG
        events.append(params)
        return SimpleNamespace(
            isOpened=lambda: True,
            read=lambda: (working, None),
            set=lambda key, value: events.append((key, value)) or True,
            release=lambda: events.append("released"),
        )

    monkeypatch.setattr(video, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(cv2, "VideoCapture", capture)
    assert video.open_video("video.mp4").isOpened()
    assert events[0] == [
        cv2.CAP_PROP_HW_ACCELERATION,
        cv2.VIDEO_ACCELERATION_D3D11,
        cv2.CAP_PROP_N_THREADS,
        1,
    ]
    if working:
        assert events[1:] == [(cv2.CAP_PROP_POS_FRAMES, 0)]
    else:
        assert events[1:] == ["released", [cv2.CAP_PROP_N_THREADS, 2]]
