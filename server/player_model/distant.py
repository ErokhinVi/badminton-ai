"""An extra pose crop for the small end of a court seen in perspective."""

from dataclasses import dataclass

import cv2
import numpy as np

from .camera import homography, project
from .pose import _same_player


@dataclass(frozen=True)
class FarEnd:
    left: int
    top: int
    size: int

    def crop(self, frame):
        return frame[self.top : self.top + self.size, self.left : self.left + self.size]

    def merge(self, shape, found, extra):
        """Map people back to source coordinates, keeping each person once."""
        height, width = shape[:2]
        ratio = np.array([width, height])
        scale = self.size / ratio
        offset = np.array([self.left, self.top]) / ratio
        result = list(found)
        for p in extra:
            if p.score < 0.26 or min(*p.box[:2], 1 - p.box[2], 1 - p.box[3]) < 0.01:
                continue
            p.foot = p.foot * scale + offset
            p.box = (p.box.reshape(2, 2) * scale + offset).ravel()
            p.wrists = [(xy * scale + offset).round(5).tolist() for xy in p.wrists]
            duplicates = [i for i, q in enumerate(result) if _same_player(p, q, width / height)]
            if not duplicates:
                result.append(p)
            elif len(duplicates) == 1 and p.score > result[duplicates[0]].score:
                result[duplicates[0]] = p
        return result


def far_end(shape, corners, found):
    """Zoom only when a complete grid has a pair at the larger end
    and fewer than two reliable detections at the smaller one.
    """
    height, width = shape[:2]
    frame = np.array([width, height])
    grid = np.asarray(corners) * frame
    span = np.linalg.norm(grid[::2] - grid[1::2], axis=1)
    small = int(span.argmin())
    if span[small] > 0.8 * span.max() or span[small] > 0.25 * max(frame):
        return
    floor = homography(corners)
    count = [0, 0]
    for p in found:
        if p.score < 0.39:
            continue
        uv = project(floor, p.foot)
        if uv is not None and np.all((uv > 0.01) & (uv < 0.99)):
            count[int(uv[1] > 0.5)] += 1
    if count[1 - small] != 2 or count[small] >= 2:
        return
    return _crop(frame, grid, small, floor)


def smaller_end(shape, corners):
    """Focus a measured distant half even if only one person is visible."""
    frame = np.array(shape[:2][::-1])
    grid = np.asarray(corners) * frame
    span = np.linalg.norm(grid[::2] - grid[1::2], axis=1)
    if span.min() > 0.8 * span.max():
        return
    return _crop(frame, grid, int(span.argmin()), homography(corners))


def _crop(frame, grid, small, floor):
    net = cv2.perspectiveTransform(np.array([[[0.0, 0.5], [1.0, 0.5]]]), np.linalg.inv(floor))[0] * frame
    area = np.vstack([grid[small * 2 : small * 2 + 2], net])
    # Include room for an upright player above the floor projection.
    unit = np.linalg.norm(net[1] - net[0])
    low = area.min(0) - [0.1 * unit, 0.42 * unit]
    high = area.max(0) + 0.1 * unit
    if not np.isfinite([low, high]).all():
        return
    side = int(np.ceil((high - low).max()))
    if side < 96 or side > min(frame) or side > max(frame) * 0.7:
        return
    start = np.clip(np.rint((low + high - side) / 2), 0, frame - side).astype(int)
    return FarEnd(int(start[0]), int(start[1]), side)
