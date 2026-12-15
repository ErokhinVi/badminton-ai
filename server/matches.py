import datetime
import logging
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field, FiniteFloat, StrictBool, StrictInt

from . import media
from .auth import digest, session_key, store, user
from .jobs import update_auto_hits
from .resumable import create_match
from .scoring import carry_annotations, select_player
from .storage import META, encode, has_edits, match_data, owned_match, restore_previous

router = APIRouter()
logger = logging.getLogger(__name__)
Owner = Annotated[str, Depends(user)]
Unit = Annotated[float, Field(ge=0, le=1)]
Court = Annotated[float, Field(ge=-7, le=8)]


class Automatic(BaseModel):
    automatic: Literal[True]
    revision: str | None


class Analysis(BaseModel):
    revision: str | None = None
    title: str = Field(min_length=1, max_length=160)
    date: datetime.date
    at: FiniteFloat = Field(ge=0)
    corners: list[tuple[Court, Court]] = Field(min_length=4, max_length=4)
    players: list[tuple[Unit, Unit]] = Field(min_length=2, max_length=4)
    me: StrictInt
    mate: StrictInt | None = None
    opponents: list[Annotated[str, Field(max_length=80)]] = Field(default_factory=list, max_length=2)

    def checked(self, duration):
        size = len(self.players)
        if size not in (2, 4) or self.me not in range(size) or len(set(self.players)) < size:
            raise HTTPException(422, "Отметьте всех игроков и выберите себя.")
        if size == 4 and (self.mate not in range(size) or self.mate == self.me):
            raise HTTPException(422, "Выберите партнера.")
        if size == 2:
            self.mate = None
        # Match the winding and area accepted by the image-to-court homography.
        points = self.corners + self.corners[:2]
        area = 0.0
        for (x, y), (a, b), (u, v) in zip(points, points[1:], points[2:]):
            area += x * b - y * a
            if (a - x) * (v - b) <= (b - y) * (u - a):
                raise HTTPException(422, "Отметьте углы по часовой стрелке с дальнего левого.")
        if area < 0.02:
            raise HTTPException(422, "Проверьте границы корта. Область слишком маленькая.")
        self.title = self.title.strip()
        if not self.title:
            raise HTTPException(422, "Введите название матча.")
        self.at = frame_time(self.at, duration)
        return self.model_dump(mode="json", exclude={"revision"})


class Settings(BaseModel):
    revision: str | None = None
    me: StrictInt | None = None
    mate: StrictInt | None = None
    title: str | None = Field(default=None, max_length=160)
    date: datetime.date | None = None
    opponents: list[Annotated[str, Field(max_length=80)]] | None = Field(default=None, max_length=2)

    def apply(self, config):
        if self.title is not None:
            clean = self.title.strip()
            if not clean:
                raise HTTPException(422, "Введите название матча.")
            config["title"] = clean
        if self.date:
            config["date"] = self.date.isoformat()
        if self.opponents is not None:
            config["opponents"] = [n.strip() for n in self.opponents]
        if "me" not in self.model_fields_set:
            if "mate" in self.model_fields_set:
                raise HTTPException(422, "Сначала выберите себя.")
            return
        if self.me is None:
            # Preserve the pairing without recording which of the four people is the owner.
            if config.get("me") is not None and config.get("mate") is not None:
                previous = {config["me"], config["mate"]}
                config["side"] = sorted(previous if 0 in previous else set(range(4)) - previous)
            config.update(me=None, mate=None)
            return
        size = len(config["players"])
        if self.me not in range(size):
            raise HTTPException(422, "Выберите игрока на кадре.")
        partner = None
        if size == 4:
            if "mate" in self.model_fields_set:
                partner = self.mate
            elif config.get("side") or config.get("mate") is not None:
                # A manual setup can order the markers differently.
                previous = set(config.get("side") or (config["me"], config["mate"]))
                side = previous if self.me in previous else set(range(4)) - previous
                partner = next(iter(side - {self.me}))
            else:
                partner = self.me ^ 1
            if partner not in range(4) or partner == self.me:
                raise HTTPException(422, "Выберите партнера.")
        config.pop("side", None)
        config.update(me=self.me, mate=partner)


class Interval(BaseModel):
    start: FiniteFloat
    end: FiniteFloat

    def check(self, duration: float, previous=0):
        if self.end > duration + 0.05 or not previous <= self.start < min(self.end, duration):
            raise HTTPException(
                422, "Проверьте границы розыгрышей. Они должны идти по порядку без пересечений."
            )
        self.end = min(self.end, duration)


class Rally(Interval):
    autoHits: StrictBool = False
    win: StrictBool | None = None
    serve: StrictBool | None = None
    mine: StrictBool | None = None
    hits: StrictInt | None = Field(default=None, ge=0, le=999)
    game: StrictInt = Field(ge=1, le=999)


class Edits(BaseModel):
    revision: str | None = None
    rallies: list[Rally] = Field(max_length=5000)


def frame_time(at: float, duration: float) -> float:
    if not 0 <= at <= duration + 0.05:
        raise HTTPException(422, "Выберите кадр в пределах видео.")
    # All prepared videos are 30 fps. Use one frame index for ffmpeg and OpenCV.
    return min(round(at * 30), max(0, round(duration * 30) - 1)) / 30


@router.get("/matches")
def matches(request: Request, owner: Owner):
    with store(request).connect() as db:
        rows = db.execute(
            f"SELECT {META} FROM matches WHERE owner=? ORDER BY date DESC,rowid DESC",
            (owner,),
        )
        return [match_data(row) for row in rows]


@router.post("/matches")
async def upload(request: Request, owner: Owner):
    storage = store(request)
    mid = uuid4().hex
    folder = storage.media / mid
    folder.mkdir()
    try:
        seconds = await media.upload(request, folder / "original")
        with storage.connect(write=True) as db:
            result = create_match(db, owner, mid, seconds)
    except sqlite3.IntegrityError as exc:
        storage.discard(mid)
        raise HTTPException(401, "Войдите в аккаунт.") from exc
    except BaseException:
        storage.discard(mid)
        raise
    request.app.state.jobs.submit(mid, "preparing")
    return result


@router.get("/matches/{mid}")
def detail(request: Request, mid: str, owner: Owner):
    with store(request).connect() as db:
        match = owned_match(db, owner, mid, detail=True)
    # Encode large tracks in the request thread, outside the ASGI event loop.
    return JSONResponse(match)


@router.get("/matches/{mid}/advice")
def advice(request: Request, mid: str, owner: Owner):
    from .coach import suggest

    with store(request).connect() as db:
        match = owned_match(db, owner, mid, detail=True)
    if match["status"] != "ready" or not match["report"]:
        raise HTTPException(409, "Дождитесь окончания разбора.")
    return suggest(match["report"])


@router.delete("/matches/{mid}")
def remove(request: Request, mid: str, owner: Owner):
    storage = store(request)
    with storage.connect(write=True) as db:
        if not db.execute("DELETE FROM matches WHERE id=? AND owner=?", (mid, owner)).rowcount:
            raise HTTPException(404, "Матч не найден.")
    storage.discard(mid)
    return {"ok": True}


@router.post("/matches/{mid}/analyze")
def queue(request: Request, mid: str, owner: Owner, body: Analysis | Automatic):
    storage = store(request)
    with storage.connect(write=True) as db:
        match = owned_match(db, owner, mid, detail=True)
        if match["status"] not in ("draft", "ready", "error"):
            raise HTTPException(409, "Матч уже в обработке.")
        report = match["report"]
        edited = report is not None and has_edits(report)
        if (body.revision is not None and body.revision != match["revision"]) or (
            edited and not body.revision
        ):
            raise HTTPException(409, "Матч уже изменен. Обновите страницу перед повторным разбором.")
        if not (storage.media / mid / "video.mp4").is_file():
            raise HTTPException(409, "Видео недоступно. Загрузите файл заново.")
        if isinstance(body, Automatic):
            if match["revision"] != body.revision:
                raise HTTPException(409, "Матч обновился. Откройте его заново.")
            config = None
        else:
            config = body.checked(match["duration"])
        if report is not None:
            # Keep large reports off the row updated on every progress tick.
            # Only edited windows are needed on success, the full snapshot on failure.
            db.execute(
                "INSERT INTO reanalysis(match_id,title,date,config,summary,revision,auto_key,rallies,report) "
                "SELECT id,title,date,config,summary,?,CASE WHEN ? THEN NULL ELSE auto_key END,?,report "
                "FROM matches WHERE id=?",
                (match["revision"], edited, encode(report["rallies"]) if edited else None, mid),
            )
        db.execute(
            "UPDATE matches SET title=?, date=?, config=?, status='queued', progress=0, "
            "stage='В очереди', error=NULL, report=NULL, summary=NULL, revision=NULL, auto_key=NULL WHERE id=?",
            ((config or match)["title"], (config or match)["date"], encode(config) if config else None, mid),
        )
        result = owned_match(db, owner, mid)
    try:
        request.app.state.jobs.submit(mid, "queued")
    except RuntimeError as exc:
        with storage.connect(write=True) as db:
            if not restore_previous(db, mid):
                db.execute(
                    "UPDATE matches SET status='error', stage='Ошибка обработки', error=? WHERE id=?",
                    ("Не удалось начать разбор. Попробуйте еще раз.", mid),
                )
        raise HTTPException(503, "Не удалось начать разбор. Попробуйте еще раз.") from exc
    return result


@router.post("/matches/{mid}/retry")
def retry(request: Request, mid: str, owner: Owner):
    storage = store(request)
    with storage.connect(write=True) as db:
        match = owned_match(db, owner, mid)
        if match["status"] not in ("error", "draft"):
            raise HTTPException(409, "Этот матч уже разобран или в обработке.")
        if not (storage.media / mid / "video.mp4").is_file():
            raise HTTPException(409, "Видео недоступно. Загрузите файл заново.")
        db.execute(
            "UPDATE matches SET status='queued',progress=0,stage='В очереди',error=NULL WHERE id=?", (mid,)
        )
        result = owned_match(db, owner, mid)
    request.app.state.jobs.submit(mid, "queued")
    return result


def view(match, compact):
    # The browser already has the immutable frame-by-frame observations.
    if compact and match.get("report"):
        for key in ("players", "shuttle", "flight", "replayTrack", "events", "projections", "displayScores"):
            match["report"].pop(key, None)
    return JSONResponse(match)


@router.patch("/matches/{mid}/settings")
def settings(request: Request, mid: str, owner: Owner, body: Settings, compact: bool = False):
    from .analysis import summarize

    with store(request).connect(write=True) as db:
        match = owned_match(db, owner, mid, detail=True)
        config, report = match["config"], match["report"]
        if not config or match["status"] not in ("processing", "ready", "queued"):
            raise HTTPException(409, "Дождитесь, пока найдем корт.")
        if match["revision"] != body.revision:
            raise HTTPException(409, "Разбор обновился. Откройте матч заново.")
        body.apply(config)
        match.update(title=config["title"], date=config["date"])
        if report is not None:
            select_player(report, config["me"], config.get("mate"))
            report["revision"] = match["revision"] = uuid4().hex
            match["summary"] = report["summary"] = summarize(report)
            db.execute(
                "UPDATE matches SET report=?,summary=?,revision=? WHERE id=?",
                (encode(report), encode(match["summary"]), match["revision"], mid),
            )
        db.execute(
            "UPDATE matches SET config=?, title=?, date=? WHERE id=?",
            (encode(config), match["title"], match["date"], mid),
        )
    return view(match, compact)


@router.patch("/matches/{mid}/rallies")
def correct(request: Request, mid: str, owner: Owner, body: Edits, compact: bool = False):
    from .analysis import summarize

    with store(request).connect(write=True) as db:
        match = owned_match(db, owner, mid, detail=True)
        report = match["report"]
        if match["status"] != "ready" or report is None:
            raise HTTPException(409, "Дождитесь окончания разбора.")
        if body.revision != report.get("revision"):
            raise HTTPException(409, "Матч уже изменен. Обновите страницу перед новой правкой.")
        match["revision"] = report["revision"] = uuid4().hex
        report["edited"] = True
        report.pop("serviceSequence", None)
        report.pop("displayScores", None)
        report.pop("warmupOnly", None)
        previous = 0
        for rally in body.rallies:
            rally.check(match["duration"], previous)
            previous = rally.end
        revised = [r.model_dump() for r in body.rallies]
        carry_annotations(report["rallies"], revised)
        report["rallies"] = revised
        update_auto_hits(report)
        match["summary"] = report["summary"] = summarize(report)
        db.execute(
            "UPDATE matches SET report=?, summary=?, revision=?, auto_key=NULL WHERE id=?",
            (encode(report), encode(match["summary"]), match["revision"], mid),
        )
    return view(match, compact)


def prepared(request: Request, mid: str, owner: Owner):
    storage = store(request)
    with storage.connect() as db:
        match = owned_match(db, owner, mid)
    path = storage.media / mid / "video.mp4"
    if match["status"] == "preparing" or not path.is_file():
        raise HTTPException(409, "Видео пока недоступно.")
    try:
        yield path, match["duration"]
    finally:
        # Runs after ffmpeg, OpenCV or the file response releases its Windows handle,
        # including a disconnected client or an invalid Range request.
        storage.discard_if_deleted(mid, getattr(request.state, "private_clip", None))


Source = Annotated[tuple[Path, float], Depends(prepared)]


@router.api_route("/matches/{mid}/video", methods=["GET", "HEAD"])
def video(source: Source):
    return FileResponse(source[0], media_type="video/mp4")


@router.get("/matches/{mid}/cover")
def cover(source: Source):
    picture = source[0].with_name("cover.jpg")
    return FileResponse(
        picture if picture.exists() else picture.with_name("poster.jpg"), media_type="image/jpeg"
    )


@router.get("/matches/{mid}/frame")
def frame(source: Source, at: FiniteFloat = 0):
    path, duration = source
    at = frame_time(at, duration)
    if not at:
        return FileResponse(path.with_name("poster.jpg"), media_type="image/jpeg")
    return Response(media.frame(path, at), media_type="image/jpeg")


@router.get("/matches/{mid}/detect")
def detect(source: Source, at: FiniteFloat = 0):
    path, duration = source
    at = frame_time(at, duration)
    try:
        from .analysis import detect as locate

        return locate(str(path), at)
    except Exception as exc:
        logger.exception("Could not run player detection")
        raise HTTPException(503, "Не удалось найти игроков. Отметьте их на кадре вручную.") from exc


@router.get("/matches/{mid}/clip")
def clip(request: Request, source: Source, start: FiniteFloat, end: FiniteFloat):
    path, duration = source
    bounds = Interval(start=start, end=end)
    bounds.check(duration)
    request.state.private_clip = dest = path.with_name(f"clip-{uuid4().hex}.mp4")
    media.clip(path, dest, bounds.start, bounds.end)
    return FileResponse(dest, filename="potok.mp4", media_type="video/mp4")


def _share_state(db, request: Request, mid: str, owner: str):
    # Check the original browser session inside the write transaction. The
    # request may have spent minutes in FFmpeg since FastAPI authenticated it.
    if not db.execute(
        "SELECT 1 FROM sessions WHERE digest=? AND owner=? AND expires>?",
        (session_key(request), owner, int(time.time())),
    ).fetchone():
        raise HTTPException(401, "Войдите в аккаунт.")
    row = db.execute(
        "SELECT share_key,share_revision FROM matches WHERE id=? AND owner=?", (mid, owner)
    ).fetchone()
    if not row:
        raise HTTPException(404, "Матч не найден.")
    return row


def _remove_clip(path: Path):
    try:
        path.unlink(missing_ok=True)
    except OSError as exc:
        # A Windows reader may still hold the old file. The response and
        # startup cleanup retry it. Never roll back a new link after commit.
        logger.warning("Clip cleanup deferred (%s)", type(exc).__name__)


def set_share(request: Request, mid: str, owner: str, key: str | None, revision: int | None = None):
    storage = store(request)
    with storage.connect(write=True) as db:
        old = _share_state(db, request, mid, owner)
        if key is None:
            # Revoke any in-flight first publication, even without an existing link.
            db.execute(
                "UPDATE matches SET share_key=NULL,share_revision=share_revision+1 WHERE id=? AND owner=?",
                (mid, owner),
            )
        elif not db.execute(
            "UPDATE matches SET share_key=? WHERE id=? AND owner=? AND share_revision=?",
            (key, mid, owner, revision),
        ).rowcount:
            raise HTTPException(409, "Доступ к клипу уже изменен. Новая ссылка не создана.")
    if old["share_key"]:
        _remove_clip(storage.media / mid / f"clip-{old['share_key']}.mp4")


@router.post("/matches/{mid}/share")
def share(request: Request, mid: str, owner: Owner, source: Source, body: Interval):
    path, duration = source
    body.check(duration)
    # Reserve the latest intent, leaving the current link valid while encoding.
    with store(request).connect(write=True) as db:
        revision = _share_state(db, request, mid, owner)["share_revision"] + 1
        db.execute("UPDATE matches SET share_revision=? WHERE id=? AND owner=?", (revision, mid, owner))
    token = secrets.token_urlsafe(32)
    key = digest(token)
    dest = path.with_name(f"clip-{key}.mp4")
    try:
        media.clip(path, dest, body.start, body.end)
        set_share(request, mid, owner, key, revision)
    except Exception:
        _remove_clip(dest)
        raise
    return {"url": f"/api/share/{token}"}


@router.delete("/matches/{mid}/share")
def revoke(request: Request, mid: str, owner: Owner):
    set_share(request, mid, owner, None)
    return {"ok": True}


def shared_source(request: Request, token: str):
    storage = store(request)
    key = digest(token)
    with storage.connect() as db:
        row = db.execute("SELECT id FROM matches WHERE share_key=?", (key,)).fetchone()
    if not row or not (path := storage.media / row["id"] / f"clip-{key}.mp4").is_file():
        raise HTTPException(404, "Ссылка недействительна.")
    try:
        yield path
    finally:
        storage.discard_if_deleted(row["id"], path)


@router.api_route("/share/{token}", methods=["GET", "HEAD"])
def shared(path: Annotated[Path, Depends(shared_source)]):
    return FileResponse(path, filename="potok.mp4", media_type="video/mp4")
