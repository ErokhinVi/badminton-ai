"""Раздача собранного фронта (Next static export, trailingSlash)."""
from __future__ import annotations

from fastapi.testclient import TestClient

from api_helpers import make_settings


def _site(tmp_path):
    web = tmp_path / "web-out"
    (web / "app" / "match").mkdir(parents=True)
    (web / "_next" / "static").mkdir(parents=True)
    (web / "index.html").write_text("<h1>главная</h1>")
    (web / "404.html").write_text("<h1>нет такой</h1>")
    (web / "app" / "index.html").write_text("<h1>матчи</h1>")
    (web / "app" / "match" / "index.html").write_text("<h1>отчет</h1>")
    (web / "_next" / "static" / "a.js").write_text("console.log(1)")
    return web


def test_serves_static_frontend(tmp_path):
    from bai.api import create_app

    _site(tmp_path)
    with TestClient(create_app(make_settings(tmp_path), start_worker=False)) as c:
        assert "главная" in c.get("/").text
        assert "отчет" in c.get("/app/match/?id=abc").text
        r = c.get("/app/match", follow_redirects=False)
        assert r.status_code in (307, 308) and r.headers["location"].endswith("/app/match/")
        assert c.get("/_next/static/a.js").text == "console.log(1)"
        r = c.get("/nope/")
        assert r.status_code == 404 and "нет такой" in r.text
        # API и медиа не перехватываются фронтом
        r = c.get("/api/nope")
        assert r.status_code == 404 and r.headers["content-type"].startswith("application/json")
        assert c.get("/api/matches").status_code == 200
        assert c.get("/media/zzz/video.mp4").status_code == 404


def test_without_web_dir_root_is_404(tmp_path):
    from bai.api import create_app

    with TestClient(create_app(make_settings(tmp_path), start_worker=False)) as c:
        assert c.get("/").status_code == 404
        assert c.get("/api/matches").status_code == 200
