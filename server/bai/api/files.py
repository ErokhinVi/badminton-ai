"""Файлы матча: /media/{id}/video.mp4 (с Range, чтобы видео перематывалось), poster.jpg, setup.jpg.

Отдаем только владельцу или всем, если матч — пример.
"""
from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

from .deps import can_view, current_user, db_of, settings_of

router = APIRouter()

FILES = {"video.mp4": "video/mp4", "poster.jpg": "image/jpeg", "setup.jpg": "image/jpeg"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@router.get("/media/{match_id}/{name}")
@router.head("/media/{match_id}/{name}", include_in_schema=False)
def media(match_id: str, name: str, request: Request) -> FileResponse:
    if name not in FILES or not ID_RE.match(match_id):
        raise HTTPException(404, "Файл не найден")
    row = db_of(request).get_match(match_id)
    if row is None or not can_view(row, current_user(request)):
        raise HTTPException(404, "Файл не найден")
    path = settings_of(request).match_dir(match_id) / name
    if not path.is_file():
        raise HTTPException(404, "Файл не найден")
    cache = "public, max-age=86400" if row["example"] else "private, max-age=3600"
    return FileResponse(path, media_type=FILES[name], headers={"Cache-Control": cache})
