"""HTTP API: create_app() собирает роуты, очередь разбора и раздачу фронта."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Callable

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from ..config import Settings, load_settings
from ..db import Database

log = logging.getLogger("bai")

DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"]


def create_app(
    settings: Settings | None = None,
    *,
    start_worker: bool = True,
    analyze: Callable | None = None,
) -> FastAPI:
    """start_worker=False: очередь не запускается (тесты); analyze подменяет bai.pipeline.run.analyze."""
    from ..prepare import Preparer
    from ..worker import Worker
    from . import auth, files, matches, web

    s = settings or load_settings()
    for d in (s.data_dir, s.matches_dir, s.tmp_dir):
        d.mkdir(parents=True, exist_ok=True)
    db = Database(s.db_path)
    db.migrate()
    db.purge_expired()
    preparer = Preparer(s, db)
    worker = Worker(s, db, analyze=analyze)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        preparer.start()
        n = worker.recover()
        if n:
            log.info("вернули в очередь прерванных разборов: %d", n)
        if start_worker:
            worker.start()
        try:
            yield
        finally:
            worker.stop()
            preparer.stop()

    app = FastAPI(title="Badminton AI", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url=None)
    app.state.settings = s
    app.state.db = db
    app.state.preparer = preparer
    app.state.worker = worker

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        """Как у FastAPI, но без префикса «Value error, »: наши тексты ошибок фронт показывает как есть."""
        errors = []
        for e in exc.errors():
            e = {k: v for k, v in e.items() if k != "ctx"}
            msg = str(e.get("msg", ""))
            e["msg"] = msg.removeprefix("Value error, ")
            errors.append(e)
        return JSONResponse(status_code=422, content={"detail": jsonable_encoder(errors)})

    if s.dev:
        app.add_middleware(
            CORSMiddleware, allow_origins=DEV_ORIGINS, allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
        )
    app.include_router(auth.router)
    app.include_router(matches.router)
    app.include_router(files.router)
    web.mount(app, s)
    return app
