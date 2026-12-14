"""Local RTMO-M inference. Only model weights are fetched over the network."""

import hashlib
import shutil
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from urllib.request import urlopen

import cv2
import numpy as np

MODEL = Path.home() / ".cache" / "badminton-ai" / "rtmo-m.onnx"
URL = (
    "https://huggingface.co/inference4j/rtmo-m-coco/resolve/"
    "8dc945286bbc60a5939df98bfa5242f4b00f6b52/model.onnx"
)
DIGEST = "1546f4d0ec896b437f09ff23456051ab65bb0f55f40132adea47ed05e195a774"
_loader = ThreadPoolExecutor(max_workers=1, thread_name_prefix="rtmo")
_lock = threading.Lock()
_pending = None


def _verified(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == DIGEST


def weights() -> Path:
    if MODEL.exists() and _verified(MODEL):
        return MODEL
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=MODEL.parent) as tmp:
        path = Path(tmp) / MODEL.name
        with urlopen(URL, timeout=60) as response, path.open("wb") as target:
            shutil.copyfileobj(response, target)
        if not _verified(path):
            raise RuntimeError("Не совпала контрольная сумма модели RTMO-M")
        path.replace(MODEL)
    return MODEL


def _load():
    import onnxruntime as ort

    providers = ["CPUExecutionProvider"]
    if "CUDAExecutionProvider" in ort.get_available_providers():
        # PyTorch loads the matching CUDA and cuDNN DLLs on Windows.
        import torch

        if torch.cuda.is_available():
            providers.insert(0, "CUDAExecutionProvider")
    options = ort.SessionOptions()
    options.log_severity_level = 3
    options.intra_op_num_threads = 1 if providers[0] == "CUDAExecutionProvider" else 2
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    session = ort.InferenceSession(str(weights()), sess_options=options, providers=providers)
    session.run(None, {"input": np.full((1, 3, 640, 640), 114, np.float32)})
    return session


def model(progress=None):
    """Keep the caller cancellable while downloading weights or warming up CUDA."""
    global _pending
    with _lock:
        if _pending is None or (_pending.done() and _pending.exception()):
            _pending = _loader.submit(_load)
        pending = _pending
    while not pending.done():
        try:
            return pending.result(timeout=1)
        except TimeoutError:
            if progress:
                progress(0.0)
    return pending.result()


@dataclass(slots=True)
class Person:
    foot: np.ndarray
    box: np.ndarray
    shirt: np.ndarray
    wrists: list
    score: float
    shoes: float | None = None
    sole: float | None = None

    @property
    def height(self):
        return self.box[3] - self.box[1]


def _shirt(frame, joints):
    """Robust BGR color from a small patch inside the shoulder/hip quadrilateral."""
    torso = joints[[5, 6, 11, 12], :2]
    cx, cy = np.rint(torso.mean(axis=0)).astype(int)
    radius = max(2, round(np.ptp(torso[:, 1]) * 0.19))
    patch = frame[max(0, cy - radius) : cy + radius + 1, max(0, cx - radius) : cx + radius + 1]
    return np.median(patch, axis=(0, 1)) / 255 if patch.size else np.zeros(3)


def _shoes(frame, ankles, height):
    """Estimate shoe brightness near each visible ankle, ignoring saturated floor colors."""
    radius = max(1, round(0.044 * height))
    values = []
    for x, y, _ in ankles:
        x, y = round(float(x)), round(float(y) + 0.035 * height)
        patch = frame[max(0, y - radius) : y + radius + 1, max(0, x - radius) : x + radius + 1]
        if patch.size:
            values.append(patch.reshape(-1, 3))
    if not values:
        return None
    pixels = np.concatenate(values)
    # A bright sole on a dark shoe can look just like a white shoe at the far baseline.
    light = pixels.min(axis=1)
    dark = pixels.max(axis=1)
    hi, lo = int(0.85 * len(light)), int(0.20 * len(dark))
    return (0.65 * float(np.partition(light, hi)[hi]) + 0.35 * float(np.partition(dark, lo)[lo])) / 255


def _dark_fraction(image, ankles, height):
    """Fraction of dark shoe pixels at source resolution. Skip incomplete patches."""
    h, w = image.shape[:2]
    radius = max(2, int(0.048 * height))
    total = dark = 0
    for u, v in ankles:
        x, y = int(u), int(v + 0.033 * height)
        if not (radius <= x < w - radius and radius <= y < h - radius):
            continue
        patch = image[y - radius : y + radius + 1, x - radius : x + radius + 1]
        dark += np.count_nonzero(patch.max(axis=2) < 88)
        total += patch.shape[0] * patch.shape[1]
    return dark / total if total else None


def _same_player(p: Person, q: Person, aspect: float) -> bool:
    """Only compare detections from different crops of the same instant."""
    a, b = p.box, q.box
    overlap = np.minimum(a[2:], b[2:]) - np.maximum(a[:2], b[:2])
    if (overlap <= 0).any():
        return False
    intersection = overlap.prod()
    union = np.prod(a[2:] - a[:2]) + np.prod(b[2:] - b[:2]) - intersection
    distance = np.linalg.norm((p.foot - q.foot) * [aspect, 1])
    return intersection > 0.53 * union or (
        intersection > 0.30 * union and distance < 0.135 * min(p.height, q.height)
    )


def people(session, image) -> list[Person]:
    """Zoom in on the far players in compressed, small landscape recordings."""
    height, width = image.shape[:2]
    if width > 768 or width < height * 1.45:
        return _detect(session, image)
    # Overlap by one fifth of the frame. Reject a body cut by an inner edge,
    # then map every joint back to the original image, including wrist events.
    span = round(width * 0.60)
    scale = np.array([span / width, 1.0])
    candidates = []
    clipped = set()
    for start in (0, width - span):
        offset = np.array([start / width, 0.0])
        for p in _detect(session, image[:, start : start + span]):
            if (start and p.box[0] < 0.012) or (not start and p.box[2] > 0.988):
                clipped.add(start)
                continue
            p.foot = p.foot * scale + offset
            p.box = (p.box.reshape(2, 2) * scale + offset).ravel()
            p.wrists = [(xy * scale + offset).round(5).tolist() for xy in p.wrists]
            candidates.append((start, p))
    if len(clipped) == 2:
        # A player near the camera can span both inner edges.
        candidates.extend((-1, p) for p in _detect(session, image))
    kept = []
    for source, person in sorted(candidates, key=lambda x: -x[1].score):
        if not any(
            other != source and _same_player(person, previous, width / height) for other, previous in kept
        ):
            kept.append((source, person))
    return [p for _, p in kept]


def _letterbox(image):
    h, w = image.shape[:2]
    scale = 640 / max(w, h)
    size = np.maximum(1, np.rint([w * scale, h * scale]).astype(int))
    x, y = (640 - size) // 2
    canvas = np.full((640, 640, 3), 114, np.uint8)
    canvas[y : y + size[1], x : x + size[0]] = cv2.resize(image, tuple(size))
    return canvas, x, y, size


def infer_pose(session, image):
    """RTMO detections with their letterbox transform for both views."""
    canvas, x, y, size = _letterbox(image)
    boxes, poses = session.run(None, {"input": cv2.dnn.blobFromImage(canvas)})
    return boxes, poses, canvas, x, y, size


def people_batch(session, images):
    """Use one RTMO dispatch per group, preserving frame order and separate NMS results."""
    h, w = images[0].shape[:2]
    if len(images) == 1 or (w <= 768 and w >= h * 1.45):
        return [people(session, image) for image in images]
    prepared = [_letterbox(image) for image in images]
    blob = cv2.dnn.blobFromImages([item[0] for item in prepared])
    boxes, poses = session.run(None, {"input": blob})
    return [
        _persons(image, dets, joints, *transform)
        for image, dets, joints, transform in zip(images, boxes, poses, prepared, strict=True)
    ]


def _detect(session, image) -> list[Person]:
    boxes, poses, canvas, x, y, size = infer_pose(session, image)
    return _persons(image, boxes[0], poses[0], canvas, x, y, size)


def _persons(image, boxes, poses, canvas, x, y, size):
    h, w = image.shape[:2]
    found = []
    for box, joints in zip(boxes, poses):
        if box[4] < 0.16:
            continue
        rect = (box[:4] - [x, y, x, y]) / np.tile(size, 2)
        height = rect[3] - rect[1]
        if height < 0.055:
            continue
        # COCO joints 15,16 are ankles. Move down to the shoe, bounded by the box.
        ankles = joints[15:17]
        visible = ankles[ankles[:, 2] >= 0.45]
        if not len(visible):
            continue
        foot = (visible[:, :2].mean(axis=0) - [x, y]) / size
        foot[1] = min(foot[1] + 0.065 * height, rect[3])
        if not np.all((0 <= foot) & (foot <= 1)):
            continue
        wrists = []
        for joint in joints[9:11]:
            xy = (joint[:2] - [x, y]) / size
            if joint[2] >= 0.55 and np.all((0 <= xy) & (xy <= 1)):
                wrists.append(xy.round(5).tolist())
        score = float(box[4] * visible[:, 2].mean())
        shoes = _shoes(canvas, visible, box[3] - box[1])
        sole = None
        if score >= 0.45:
            shoe_xy = (visible[:, :2] - [x, y]) / size * [w, h]
            sole = _dark_fraction(image, shoe_xy, height * h)
        found.append(Person(foot, rect, _shirt(canvas, joints), wrists, score, shoes, sole))
    return found


if __name__ == "__main__":
    print(weights())
