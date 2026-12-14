"""Identify the active image without importing either inference model."""

import numpy as np


def _bands(rows, *, centered):
    """Measure paired black bands. Ignore shadows and isolated dark edges."""
    width = rows.shape[1]
    if width < 32 or rows[:, 0].max() > 7 or rows[:, -1].max() > 7:
        return 0, 0
    active = np.flatnonzero(rows.max(axis=0).max(axis=1) > 11)
    if not len(active):
        return 0, 0
    left, right = int(active[0]), int(width - 1 - active[-1])
    if abs(left - right) <= 2:
        if not 0.05 * width <= left <= 0.43 * width:
            return 0, 0
        left = right = (left + right + 1) // 2
    elif centered or min(left, right) < 0.03 * width or left + right > 0.75 * width:
        return 0, 0
    elif np.ptp(rows[:, left : width - right : 5].max(axis=2)) < 25:
        # A constant fill or a fade is not a useful off-centre view.
        return 0, 0
    if min(left, right) <= 2 or rows[:, : left - 2].max() > 8 or rows[:, width - right + 2 :].max() > 8:
        return 0, 0
    # The first lit pixels must form a sharp step over most scanlines.
    near = rows[:, left : left + 5].max(axis=(1, 2))
    far = rows[:, width - right - 5 : width - right].max(axis=(1, 2))
    return (left, right) if min(np.median(near), np.median(far)) >= 25 else (0, 0)


def padding(image, *, centered=False):
    """Black bands in pixels from the left, top, right and bottom."""
    h, w = image.shape[:2]
    left, right = _bands(image[h // 32 :: max(1, h // 16)], centered=centered)
    top, bottom = _bands(image[:, w // 32 :: max(1, w // 16)].transpose(1, 0, 2), centered=centered)
    return left, top, right, bottom


def margins(image):
    """Symmetric source padding for centred playback and tracking viewports."""
    left, top, _, _ = padding(image, centered=True)
    return left, top


def active_bounds(image):
    """Bounds for court fitting, including videos offset within a larger canvas."""
    h, w = image.shape[:2]
    left, top, right, bottom = padding(image)
    return left, top, w - right, h - bottom


def transform(margins):
    """Normalized origin and scale from a pair or four independent insets."""
    left, top = margins[:2]
    right, bottom = margins[-2:]
    return left, top, 1 - (left + right), 1 - (top + bottom)
