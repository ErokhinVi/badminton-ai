"""Помощники тестов сервера: настройки, вход, загрузка, ожидание статуса."""
from __future__ import annotations

import time
from pathlib import Path


def make_settings(tmp_path: Path, **env: str):
    from bai.config import load_settings

    base = {
        "BAI_DATA_DIR": str(tmp_path / "data"),
        "BAI_MODELS_DIR": str(tmp_path / "models"),
        "BAI_WEB_DIR": str(tmp_path / "web-out"),
        "BAI_DEV": "1",
    }
    base.update(env)
    return load_settings(base)


def login(client, email: str = "anna@example.com") -> dict:
    r = client.post("/api/auth/request-code", json={"email": email})
    assert r.status_code == 200, r.text
    code = r.json()["dev_code"]
    r = client.post("/api/auth/verify", json={"email": email, "code": code})
    assert r.status_code == 200, r.text
    return r.json()


def upload(client, path: Path, **fields: str):
    with open(path, "rb") as f:
        return client.post("/api/matches", files={"file": (path.name, f, "video/mp4")}, data=fields)


def wait_for(client, match_id: str, statuses: set[str], timeout: float = 60.0) -> dict:
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        r = client.get(f"/api/matches/{match_id}")
        assert r.status_code == 200, r.text
        last = r.json()
        if last["status"] in statuses:
            return last
        time.sleep(0.1)
    raise AssertionError(f"статус не дошел до {statuses}: {last}")


SETUP_BODY = {
    "format": "doubles",
    "me": [0.7, 0.8],
    "partner": [0.6, 0.7],
    "court": [[0.9, 1.1], [1.3, 0.7], [0.2, 0.45], [-0.1, 0.6]],
    "names": {"me": "Аня", "partner": "Игорь"},
}
