"""Раздача собранного фронта (Next.js static export с trailingSlash) с корня сайта.

/app/match/ → app/match/index.html, /app/match → редирект на /app/match/, неизвестное → 404.html.
API (/api) и медиа (/media) фронт не перехватывает: неизвестные адреса там отвечают JSON 404.
"""
from __future__ import annotations

import logging

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles

from ..config import Settings

log = logging.getLogger("bai.web")

ALL = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]


def mount(app: FastAPI, settings: Settings) -> None:
    @app.api_route("/api/{rest:path}", methods=ALL, include_in_schema=False)
    def api_not_found(rest: str):
        raise HTTPException(404, "Нет такого адреса API")

    @app.api_route("/media/{rest:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def media_not_found(rest: str):
        raise HTTPException(404, "Файл не найден")

    if settings.web_dir.is_dir():
        app.mount("/", StaticFiles(directory=settings.web_dir, html=True), name="web")
        log.info("фронт: %s", settings.web_dir)
    else:
        log.info("папки фронта %s нет: отдаем только API", settings.web_dir)
