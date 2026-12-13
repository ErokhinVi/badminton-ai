"""Матчи: список, загрузка видео, настройка «Кто есть кто», отчет, правка, удаление, прогресс."""
from __future__ import annotations

import datetime as dt
import logging
import math
import re
import secrets
import shutil
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, field_validator
from python_multipart.multipart import MultipartParser, parse_options_header
from starlette.requests import ClientDisconnect

from ..media import NotAVideo, probe_upload
from ..schemas import Format, MatchReport, MatchSummary, PlayerId, SetupFrame, SetupIn
from ..views import default_title, new_match_id, setup_frame_of, to_report, to_summary, today
from .deps import can_view, current_user, db_of, require_user, settings_of

log = logging.getLogger("bai.matches")
router = APIRouter(prefix="/api")

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".3gp", ".mts", ".m2ts", ".ts", ".hevc"}
FIELD_LIMIT = 2000
FORM_OVERHEAD = 1024 * 1024
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _valid_date(v: str) -> str:
    if not DATE_RE.match(v):
        raise ValueError("Дата в формате ГГГГ-ММ-ДД")
    dt.date.fromisoformat(v)
    return v


def _valid_title(v: str) -> str:
    v = v.strip()
    if not v or len(v) > 120:
        raise ValueError("Название от 1 до 120 символов")
    return v


class MatchPatch(BaseModel):
    title: Optional[str] = None
    date: Optional[str] = None
    names: Optional[dict[PlayerId, str]] = None

    @field_validator("title")
    @classmethod
    def _t(cls, v):
        return None if v is None else _valid_title(v)

    @field_validator("date")
    @classmethod
    def _d(cls, v):
        return None if v is None else _valid_date(v)


class ProgressPoint(BaseModel):
    """Точка динамики. Поля id..out_errors как ProgressPoint во web/src/lib/types.ts, остальное — дополнительно."""

    id: str
    title: str
    date: str
    rallies: int = 0  # розыгрыши с известным победителем
    won: int = 0  # из них выиграли
    avg_len_s: Optional[float] = None  # средняя длина розыгрыша, с
    net_errors: Optional[int] = None  # наши ошибки в сетку
    out_errors: Optional[int] = None  # наши ауты
    format: Format = "doubles"
    match_won: Optional[bool] = None
    games: list[tuple[int, int]] = []
    points_won: Optional[int] = None
    points_lost: Optional[int] = None
    won_pct: Optional[int] = None  # доля выигранных очков, %
    avg_shots: Optional[float] = None  # ударов в розыгрыше
    lost_back_pct: Optional[int] = None  # из проигранных: волан упал в нашей задней трети, %


# --- доступ ---


def _visible(request: Request, match_id: str) -> dict:
    row = db_of(request).get_match(match_id)
    if row is None or not can_view(row, current_user(request)):
        raise HTTPException(404, "Матч не найден")
    return row


def _owned(request: Request, match_id: str, user: dict) -> dict:
    row = db_of(request).get_match(match_id)
    if row is not None and row["example"]:
        raise HTTPException(403, "Пример нельзя менять")
    if row is None or row["user_id"] != user["id"]:
        raise HTTPException(404, "Матч не найден")
    return row


# --- список и отчет ---


@router.get("/matches")
def list_matches(request: Request) -> list[MatchSummary]:
    user = current_user(request)
    s = settings_of(request)
    return [to_summary(s, r) for r in db_of(request).list_matches(user["id"] if user else None)]


@router.get("/matches/{match_id}")
def get_match(match_id: str, request: Request) -> MatchReport:
    return to_report(settings_of(request), _visible(request, match_id))


@router.patch("/matches/{match_id}")
def patch_match(match_id: str, body: MatchPatch, request: Request, user: dict = Depends(require_user)) -> MatchReport:
    row = _owned(request, match_id, user)
    db = db_of(request)
    fields: dict = {}
    if body.title is not None:
        fields["title"] = body.title
    if body.date is not None:
        fields["date"] = body.date
    if body.names is not None:
        names = dict(row.get("names") or {})
        for k, v in body.names.items():
            v = v.strip()[:40]
            if v:
                names[k] = v
            else:
                names.pop(k, None)
        fields["names"] = names
    db.update_match(match_id, **fields)
    return to_report(settings_of(request), db.get_match(match_id))  # type: ignore[arg-type]


@router.delete("/matches/{match_id}", status_code=204)
def delete_match(match_id: str, request: Request, user: dict = Depends(require_user)) -> Response:
    _owned(request, match_id, user)
    db_of(request).delete_match(match_id)
    shutil.rmtree(settings_of(request).match_dir(match_id), ignore_errors=True)
    return Response(status_code=204)


# --- настройка ---


@router.get("/matches/{match_id}/setup")
def get_setup(match_id: str, request: Request) -> SetupFrame:
    row = _visible(request, match_id)
    if row["status"] == "uploading":
        raise HTTPException(409, "Видео еще готовится")
    if not row.get("setup_frame"):
        raise HTTPException(409, "Для этого матча нет кадра настройки")
    return setup_frame_of(settings_of(request), row)


def _check_points(setup: SetupIn) -> None:
    def inside(p, lo, hi):
        return all(math.isfinite(c) and lo <= c <= hi for c in p)

    if not inside(setup.me, 0, 1) or (setup.partner is not None and not inside(setup.partner, 0, 1)):
        raise HTTPException(422, "Точка игрока должна быть внутри кадра")
    if setup.court_points is not None:
        from ..pipeline.court import court_points_problem  # numpy и OpenCV грузим только здесь

        problem = court_points_problem([p.court for p in setup.court_points], [p.img for p in setup.court_points])
        if problem:
            raise HTTPException(422, problem)
        return
    if setup.court is None:
        raise HTTPException(422, "Отметьте корт: нужно не меньше 4 точек корта на кадре")
    if not all(inside(p, -3, 4) for p in setup.court):
        raise HTTPException(422, "Углы корта слишком далеко за кадром")


@router.post("/matches/{match_id}/setup")
def post_setup(match_id: str, body: SetupIn, request: Request, user: dict = Depends(require_user)) -> MatchSummary:
    row = _owned(request, match_id, user)
    if row["status"] == "uploading":
        raise HTTPException(409, "Видео еще готовится")
    if row["status"] in ("queued", "processing"):
        raise HTTPException(409, "Разбор уже идет")
    if not row.get("setup_frame"):
        raise HTTPException(409, "Для этого матча нет кадра настройки")
    _check_points(body)
    names = dict(row.get("names") or {})
    for k, v in (body.names or {}).items():
        if v and v.strip():
            names[k] = v.strip()[:40]
    db = db_of(request)
    db.update_match(
        match_id,
        setup=body.model_dump(mode="json"), setup_t=row["setup_frame"]["t"], format=body.format, names=names,
        status="queued", progress=0, stage="В очереди", error=None, report=None, summary=None, queued_at=time.time(),
    )
    request.app.state.worker.wake()
    return to_summary(settings_of(request), db.get_match(match_id))  # type: ignore[arg-type]


# --- прогресс ---


def _progress_point(row: dict) -> ProgressPoint:
    rep = row.get("report") or {}
    stats = rep.get("stats") or {}
    by_end = stats.get("by_end") or {}
    rallies = rep.get("rallies") or []
    decided = [r for r in rallies if r.get("winner") in ("us", "them")]
    won = [r for r in decided if r["winner"] == "us"]
    lost = [r for r in decided if r["winner"] == "them"]
    pw = stats.get("points_won", len(won) if decided else None)
    pl = stats.get("points_lost", len(lost) if decided else None)
    deep = [
        r for r in lost
        if r.get("end_kind") == "in" and r.get("landing") is not None and 0 <= r["landing"][0] < 6.7 / 3
    ]

    def our_errors(kind: str) -> int | None:
        if f"our_error_{kind}" in by_end:
            return int(by_end[f"our_error_{kind}"])
        return sum(1 for r in lost if r.get("end_kind") == kind) if decided else None

    summ = row.get("summary") or {}
    return ProgressPoint(
        id=row["id"], title=row["title"], date=row["date"], format=row["format"],
        rallies=len(decided), won=len(won),
        avg_len_s=round(sum(r["t1"] - r["t0"] for r in rallies) / len(rallies), 1) if rallies else None,
        net_errors=our_errors("net"), out_errors=our_errors("out"),
        match_won=summ.get("won"), games=[tuple(g) for g in summ.get("games") or []],
        points_won=pw, points_lost=pl,
        won_pct=round(100 * pw / (pw + pl)) if pw is not None and pl is not None and pw + pl > 0 else None,
        avg_shots=round(sum(len(r.get("shots") or []) for r in rallies) / len(rallies), 1) if rallies else None,
        lost_back_pct=round(100 * len(deep) / len(lost)) if lost else None,
    )


@router.get("/progress")
def progress(request: Request, user: dict = Depends(require_user)) -> list[ProgressPoint]:
    rows = [r for r in db_of(request).list_matches(user["id"]) if not r["example"] and r["status"] == "ready"]
    rows.sort(key=lambda r: (r["date"], r["created_at"]))
    return [_progress_point(r) for r in rows]


# --- загрузка ---


class _Upload:
    """Потоковый разбор multipart: файл сразу пишется на диск, в памяти только маленькие поля."""

    def __init__(self, tmp: Path, limit: int):
        self.tmp = tmp
        self.limit = limit
        self.fields: dict[str, str] = {}
        self.filename: str | None = None
        self.size = 0
        self._fh = None
        self._hname = b""
        self._hval = b""
        self._headers: dict[bytes, bytes] = {}
        self._name: str | None = None
        self._buf: bytearray | None = None
        self._in_file = False
        self.too_big = False

    def callbacks(self) -> dict:
        return {
            "on_part_begin": self._begin,
            "on_header_field": lambda d, s, e: setattr(self, "_hname", self._hname + d[s:e]),
            "on_header_value": lambda d, s, e: setattr(self, "_hval", self._hval + d[s:e]),
            "on_header_end": self._header_end,
            "on_headers_finished": self._headers_done,
            "on_part_data": self._data,
            "on_part_end": self._end,
        }

    def _begin(self) -> None:
        self._headers = {}
        self._name = None
        self._buf = None

    def _header_end(self) -> None:
        self._headers[self._hname.strip().lower()] = self._hval.strip()
        self._hname = b""
        self._hval = b""

    def _headers_done(self) -> None:
        _, opts = parse_options_header(self._headers.get(b"content-disposition", b""))
        name = opts.get(b"name", b"").decode("utf-8", "replace")
        filename = opts.get(b"filename")
        self._name = name
        self._in_file = False
        if name == "file" and filename is not None and self._fh is None:
            self.filename = filename.decode("utf-8", "replace")
            self._fh = open(self.tmp, "wb")
            self._in_file = True
        elif filename is None:
            self._buf = bytearray()

    def _data(self, data: bytes, start: int, end: int) -> None:
        n = end - start
        if self._in_file:
            self.size += n
            if self.size > self.limit:
                self.too_big = True
                return
            self._fh.write(data[start:end])  # type: ignore[union-attr]
        elif self._buf is not None and len(self._buf) + n <= FIELD_LIMIT:
            self._buf += data[start:end]

    def _end(self) -> None:
        if self._buf is not None and self._name:
            self.fields[self._name] = self._buf.decode("utf-8", "replace")
        self._buf = None
        self._in_file = False

    def close(self) -> None:
        if self._fh is not None:
            self._fh.close()


async def _receive(request: Request, tmp: Path, limit: int) -> _Upload:
    ctype, opts = parse_options_header(request.headers.get("content-type", ""))
    if ctype != b"multipart/form-data" or b"boundary" not in opts:
        raise HTTPException(400, "Нужна форма multipart/form-data с полем file")
    gb = limit / 1024**3
    too_big = HTTPException(413, f"Файл больше {gb:g} ГБ. Обрежьте видео до одного матча")
    clen = request.headers.get("content-length")
    if clen and clen.isdigit() and int(clen) > limit + FORM_OVERHEAD:
        raise too_big
    up = _Upload(tmp, limit)
    parser = MultipartParser(opts[b"boundary"], up.callbacks())
    try:
        async for chunk in request.stream():
            parser.write(chunk)
            if up.too_big:
                raise too_big
        parser.finalize()
    finally:
        up.close()
    if up.filename is None:
        raise HTTPException(400, "В форме нет файла (поле file)")
    return up


def _form_fields(fields: dict[str, str]) -> dict:
    out: dict = {}
    try:
        date = fields.get("date", "").strip()
        out["date"] = _valid_date(date) if date else today()
        title = fields.get("title", "").strip()
        out["title"] = _valid_title(title) if title else default_title(out["date"])
    except ValueError as e:
        raise HTTPException(422, str(e))
    fmt = fields.get("format", "").strip() or "doubles"
    if fmt not in ("doubles", "singles"):
        raise HTTPException(422, "format: doubles или singles")
    out["format"] = fmt
    return out


@router.post("/matches", status_code=201)
async def create_match(request: Request, user: dict = Depends(require_user)) -> MatchSummary:
    s, db = settings_of(request), db_of(request)
    s.tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp = s.tmp_dir / f"{secrets.token_hex(8)}.part"
    mdir: Path | None = None
    try:
        try:
            up = await _receive(request, tmp, s.max_upload_bytes)
        except ClientDisconnect:
            log.info("загрузка прервана клиентом")
            raise
        meta = _form_fields(up.fields)
        try:
            info = await run_in_threadpool(probe_upload, tmp)
        except NotAVideo as e:
            raise HTTPException(400, f"Это не похоже на видео ({e}). Загрузите файл с телефона: MP4 или MOV")
        ext = Path(up.filename or "").suffix.lower()
        ext = ext if ext in VIDEO_EXTS else ".video"
        mid = new_match_id()
        mdir = s.match_dir(mid)
        mdir.mkdir(parents=True)
        src = mdir / f"source{ext}"
        tmp.replace(src)
        row = db.insert_match(
            id=mid, user_id=user["id"], title=meta["title"], date=meta["date"], format=meta["format"],
            status="uploading", progress=0, stage="Готовим видео", source_path=str(src),
        )
        log.info("загружено %s: %s, %.1f МБ, %dx%d, %.0f с", mid, up.filename, up.size / 1e6, info.width, info.height, info.duration)
        request.app.state.preparer.submit(mid)
        return to_summary(s, row)
    except BaseException:
        if mdir is not None:
            shutil.rmtree(mdir, ignore_errors=True)
        raise
    finally:
        tmp.unlink(missing_ok=True)
