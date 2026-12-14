"""Single-process ASGI entrypoint for the API, durable workers and Next static export."""

import asyncio
import errno
import logging
import os
import re
import sqlite3
import traceback
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.staticfiles import StaticFiles

from . import auth, matches, media, passwordless, playback, resumable
from .jobs import Jobs
from .storage import Store, data_dir

WEB = Path(__file__).resolve().parents[1] / "web" / "out"
BODY_IDLE_SECONDS = 90
REPORT = re.compile(r"/api/matches/[^/]+(?:/rallies|/settings)?")
PAGE_POLICY = (
    "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; "
    "script-src 'self' 'unsafe-inline' https://accounts.google.com; "
    "style-src 'self' 'unsafe-inline' https://accounts.google.com; "
    "img-src 'self' blob: data: https://accounts.google.com https://*.googleusercontent.com; "
    "connect-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; "
    "media-src 'self' blob:; font-src 'self' data:"
)
logger = logging.getLogger(__name__)


def error(status: int, detail: str):
    return JSONResponse({"detail": detail}, status_code=status)


class SiteHeaders:
    def __init__(self, app):
        hosts = [h.strip() for h in os.getenv("BADMINTON_ALLOWED_HOSTS", "").split(",") if h.strip()]
        self.app = TrustedHostMiddleware(app, allowed_hosts=hosts or None, www_redirect=False)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        private = path.startswith("/api/")
        started = False

        async def send_headers(event):
            nonlocal started
            if event["type"] == "http.response.start":
                started = True
                headers = event["headers"]
                headers.extend(
                    [
                        (b"x-content-type-options", b"nosniff"),
                        (b"referrer-policy", b"no-referrer"),
                        (b"x-frame-options", b"DENY"),
                    ]
                )
                if private:
                    headers.append((b"cache-control", b"private, no-store"))
                else:
                    headers.append((b"content-security-policy", PAGE_POLICY.encode()))
                    headers.append((b"cross-origin-opener-policy", b"same-origin-allow-popups"))
                    immutable = path.startswith("/_next/static/") and event["status"] == 200
                    policy = b"public, max-age=31536000, immutable" if immutable else b"no-cache"
                    headers.append((b"cache-control", policy))
            await send(event)

        try:
            await self.app(scope, receive, send_headers)
        except Exception as exc:
            if started:
                raise
            # Keep request data, credentials, share URLs and user paths out of tracebacks.
            frame = traceback.extract_tb(exc.__traceback__)[-1]
            logger.error(
                "Request failed (%s) in %s:%d", type(exc).__name__, Path(frame.filename).name, frame.lineno
            )
            if (
                getattr(exc, "errno", None) == errno.ENOSPC
                or getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL
            ):
                response = error(507, media.NO_SPACE)
            elif isinstance(exc, sqlite3.OperationalError):
                response = error(503, "Хранилище временно недоступно. Попробуйте позже.")
            else:
                response = error(500, "Ошибка сервера. Попробуйте еще раз.")
            await response(scope, receive, send_headers)


class APIHeaders:
    def __init__(self, app):
        self.app = app
        self.report = GZipMiddleware(
            app, minimum_size=(32 << 10) + 1, compresslevel=3, thread_minimum_size=32 << 10
        )

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        req = Request(scope)
        path = scope["path"].rstrip("/")
        upload = req.method == "POST" and path == "/api/matches"
        auth_request = path in ("/api/register", "/api/login") or path.startswith("/api/auth/")
        limit = 16 << 10 if auth_request or path == "/api/uploads" else 2 << 20
        message = "Запрос слишком большой."
        if upload:
            limit, message = media.MAX_BODY, media.TOO_LARGE
        elif req.method == "PUT" and re.fullmatch(r"/api/uploads/[^/]+", path):
            limit, message = resumable.CHUNK_SIZE, "Блок больше 8 МиБ."
        reading_body = req.method not in ("GET", "HEAD")
        if reading_body:
            # Uvicorn resolves the scheme for trusted proxy peers. A reverse proxy
            # must preserve Host. Never trust raw X-Forwarded-* headers here.
            origins = req.headers.getlist("origin")
            host = f"{scope['scheme']}://{req.headers.get('host', '')}".lower()
            port = ":443" if scope["scheme"] == "https" else ":80"
            foreign = origins and (
                len(origins) != 1 or origins[0].lower().removesuffix(port) != host.removesuffix(port)
            )
            if foreign or req.headers.get("sec-fetch-site") in ("cross-site", "same-site"):
                return await error(403, "Откройте сайт заново.")(scope, receive, send)
            length = req.headers.get("content-length", "0")
            if not length.isascii() or not length.isdecimal() or len(length) > 16 or int(length) > limit:
                return await error(413, message)(scope, receive, send)

        async def limited_receive():
            nonlocal limit, reading_body
            if not reading_body:
                return await receive()
            try:
                async with asyncio.timeout(BODY_IDLE_SECONDS):
                    event = await receive()
            except TimeoutError:
                raise HTTPException(408, "Загрузка прервалась. Попробуйте еще раз.") from None
            reading_body = event.get("more_body", False)
            limit -= len(event.get("body", b""))
            if limit < 0:
                raise HTTPException(413, message)
            return event

        range_error = None

        async def private_send(event):
            nonlocal range_error
            if event["type"] == "http.response.start":
                # Starlette's FileResponse sends plain text for invalid byte ranges.
                # Keep the 416 Content-Range header and the API's JSON error format.
                if event["status"] in (400, 416) and "range" in req.headers:
                    range_error = error(event["status"], "Запрошенная часть файла недоступна.")
                    event["headers"] = [
                        (key, value)
                        for key, value in event["headers"]
                        if key not in (b"content-length", b"content-type")
                    ] + range_error.raw_headers
            elif range_error is not None and event["type"] == "http.response.body":
                event["body"] = b"" if req.method == "HEAD" else range_error.body
            await send(event)

        app = self.report if REPORT.fullmatch(path) and "range" not in req.headers else self.app
        await app(scope, limited_receive, private_send)


async def invalid(request: Request, exc: RequestValidationError):
    location = exc.errors()[0].get("loc", ())
    hints = {
        "password": "Пароль должен содержать от 8 до 256 символов.",
        "email": "Введите адрес электронной почты.",
        "name": "Укажите имя до 80 символов.",
        "photo": "Выберите фотографию меньшего размера в формате JPEG.",
        "corners": "Проверьте углы корта.",
        "players": "Отметьте игроков в пределах кадра.",
        "rallies": "Проверьте данные розыгрышей.",
    }
    return error(422, next((hints[k] for k in location if k in hints), "Проверьте введенные данные."))


@asynccontextmanager
async def lifespan(app: FastAPI):
    storage = Store(data_dir())
    if any(storage.path.is_relative_to(folder.resolve()) for folder in (WEB, WEB.parent / "public")):
        raise RuntimeError("The data directory must be outside published files.")
    with storage.exclusive():
        async with services(app, storage):
            yield


@asynccontextmanager
async def services(app: FastAPI, storage: Store):
    storage.initialize()
    resumable.initialize(storage)
    playback.initialize(storage)
    app.state.store = storage
    app.state.jobs = Jobs(storage)
    reaper = asyncio.create_task(resumable.sweeper(storage))
    access_log = logging.getLogger("uvicorn.access")
    access_log.addFilter(playback.safe_access_log)
    try:
        app.state.jobs.recover()
        yield
    finally:
        access_log.removeFilter(playback.safe_access_log)
        reaper.cancel()
        with suppress(asyncio.CancelledError):
            await reaper
        app.state.jobs.stop()


app = FastAPI(title="Поток", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(APIHeaders)
app.add_middleware(SiteHeaders)
app.add_exception_handler(RequestValidationError, invalid)
app.include_router(auth.router, prefix="/api")
app.include_router(passwordless.router, prefix="/api")
app.include_router(matches.router, prefix="/api")
app.include_router(playback.router, prefix="/api")
app.include_router(resumable.router, prefix="/api")


@app.get("/api/health")
def health(request: Request):
    storage = request.app.state.store
    try:
        if storage.media.is_dir() and (storage.path / "uploads").is_dir():
            with storage.connect() as db:
                db.execute("SELECT id FROM matches LIMIT 1").fetchone()
                db.execute("SELECT id FROM uploads LIMIT 1").fetchone()
            return {"ok": True}
    except (OSError, sqlite3.Error):
        pass
    return JSONResponse({"ok": False}, status_code=503)


@app.api_route("/api/{path:path}", methods=["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"])
def missing(path: str):
    raise HTTPException(404, "Страница не найдена.")


class Frontend(StaticFiles):
    async def __call__(self, scope, receive, send):
        if not WEB.is_dir():
            return await error(503, "Соберите сайт командой npm run build в папке web.")(scope, receive, send)
        if any(c in scope["path"] for c in ("\\", ":", "\x00")) or ".." in scope["path"].split("/"):
            raise HTTPException(404, "Страница не найдена.")
        serve = super().__call__
        if (
            scope["path"].endswith(("/", ".js", ".css", ".txt", ".json", ".html"))
            and "range" not in Request(scope).headers
        ):
            return await GZipMiddleware(serve, minimum_size=900, compresslevel=5)(scope, receive, send)
        return await serve(scope, receive, send)


app.mount("/", Frontend(directory=WEB, html=True, check_dir=False))
