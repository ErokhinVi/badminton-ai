"""Decoding for the prepared H.264 recording shared by the tracking passes."""

import logging
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import cv2

logger = logging.getLogger(__name__)


@contextmanager
def prefetch(groups):
    """Decode at most one group ahead. Stop the worker before closing its reader."""

    def iterate(pool):
        pending = pool.submit(next, groups, None)
        while (group := pending.result()) is not None:
            pending = pool.submit(next, groups, None)
            yield group

    with ThreadPoolExecutor(1, thread_name_prefix="decode") as pool:
        yield iterate(pool)


def configure_analysis():
    # Keep CPU work (optical flow, line detection and resampling) bounded
    # on Windows desktops sharing the machine with a foreground app.
    if sys.platform == "win32":
        cv2.setNumThreads(2)
        _background_priority()


def _background_priority():
    """Let foreground applications go first without capping idle GPU throughput."""
    import ctypes

    # All video jobs run in this service process. Never adjust other apps,
    # elevate an already idle process or change system-wide GPU preferences.
    kernel = ctypes.windll.kernel32
    process = ctypes.c_void_p(-1)  # GetCurrentProcess pseudo-handle
    normal, below_normal = 0x20, 0x4000
    if kernel.GetPriorityClass(process) == normal and not kernel.SetPriorityClass(process, below_normal):
        logger.debug("Could not lower CPU scheduling priority")
    try:
        gdi = ctypes.windll.gdi32
        priority = ctypes.c_int()
        status = gdi.D3DKMTGetProcessSchedulingPriorityClass(process, ctypes.byref(priority))
        # D3DKMT_SCHEDULINGPRIORITYCLASS_NORMAL -> BELOW_NORMAL
        if status == 0 and priority.value == 2:
            status = gdi.D3DKMTSetProcessSchedulingPriorityClass(process, 1)
        if status:
            logger.debug("GPU scheduling priority unavailable (%s)", status)
    except (AttributeError, OSError):
        logger.debug("No Windows GPU scheduler available", exc_info=True)


def open_video(path):
    """Prefer the Windows video decode engine, retaining OpenCV frame timestamps."""
    name = str(path)
    if sys.platform != "win32" or not name.lower().endswith(".mp4"):
        return cv2.VideoCapture(name)

    # A backend may accept the device but fail to decode the first packet.
    # Check that seeking also works before handing it to a tracking pass.
    reader = None
    try:
        reader = cv2.VideoCapture(
            name,
            cv2.CAP_FFMPEG,
            [cv2.CAP_PROP_HW_ACCELERATION, cv2.VIDEO_ACCELERATION_D3D11, cv2.CAP_PROP_N_THREADS, 1],
        )
        if reader.isOpened() and reader.read()[0] and reader.set(cv2.CAP_PROP_POS_FRAMES, 0):
            return reader
    except cv2.error:
        logger.debug("D3D11 decoder unavailable", exc_info=True)
    if reader is not None:
        reader.release()
    logger.info("Using software video decoding with two threads")
    reader = cv2.VideoCapture(name, cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 2])
    if reader.isOpened():
        return reader
    reader.release()
    return cv2.VideoCapture(name)
