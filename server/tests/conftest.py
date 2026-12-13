"""Общие фикстуры тестов сервера (API, очередь, медиа). Помощники: api_helpers.py."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from api_helpers import make_settings


@pytest.fixture(scope="session")
def tiny_video(tmp_path_factory) -> Path:
    """3 секунды тестовой картинки 640x360, 30 к/с, H.264."""
    out = tmp_path_factory.mktemp("video") / "tiny.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30", "-t", "3",
         "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(out)],
        check=True,
    )
    return out


@pytest.fixture
def app_settings(tmp_path):
    return make_settings(tmp_path)


@pytest.fixture
def api_app(app_settings):
    from bai.api import create_app

    return create_app(app_settings, start_worker=False)


@pytest.fixture
def api(api_app):
    from fastapi.testclient import TestClient

    with TestClient(api_app) as c:
        yield c
