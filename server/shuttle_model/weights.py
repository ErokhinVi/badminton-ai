"""Pinned mirror of TrackNetV3's TrackNet_best.pt. See LICENSE."""

import hashlib
import os
import tempfile
from pathlib import Path
from threading import Event
from urllib.request import urlopen

URL = (
    "https://huggingface.co/rahulanantharama/TrackNetV3-badminton/"
    "resolve/1c3d56b40fdec7f422bdea36352c5645d9b3b034/TrackNet_best.pt"
)
SHA256 = "df867641a02712b021f04548ff4b1208ddfdb47f629ab2094ceb978667e83b1a"
SIZE = 136_190_877
WEIGHTS = Path.home() / ".cache" / "badminton-ai" / "TrackNet_best.pt"


def install(cancelled: Event | None = None) -> Path:
    if WEIGHTS.is_file() and WEIGHTS.stat().st_size == SIZE:
        with WEIGHTS.open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() == SHA256:
                return WEIGHTS

    WEIGHTS.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=WEIGHTS.parent, suffix=".part")
    try:
        digest = hashlib.sha256()
        with os.fdopen(fd, "wb") as target, urlopen(URL, timeout=30) as source:
            while chunk := source.read(1024 * 1024):
                if cancelled is not None and cancelled.is_set():
                    raise InterruptedError("TrackNetV3 download cancelled")
                if target.tell() + len(chunk) > SIZE:
                    raise ValueError("Unexpected TrackNetV3 file size")
                digest.update(chunk)
                target.write(chunk)
        if digest.hexdigest() != SHA256:
            raise ValueError("TrackNetV3 checksum mismatch")
        os.replace(tmp, WEIGHTS)
    finally:
        Path(tmp).unlink(missing_ok=True)
    return WEIGHTS
