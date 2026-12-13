"""Очередь разбора: один фоновый поток, задачи и их статус живут в SQLite.

queued → processing → ready / failed. После перезапуска прерванные processing снова становятся queued.
Разбор делает bai.pipeline.run.analyze(video_path, setup, setup_t, workdir, progress, models_dir):
progress(p, stage) получает ключ шага из STAGES, ошибки для человека приходят как AnalysisError.
Если модуля пайплайна нет (урезанная установка), стоит честная заглушка: матч получает failed
«Анализ еще не подключен», отчет не выдумываем.
"""
from __future__ import annotations

import logging
import threading
import time
from pathlib import Path
from typing import Callable

from .config import Settings
from .db import Database
from .schemas import MatchReport, SetupIn
from .views import summary_from_report

log = logging.getLogger("bai.worker")

STAGES = {
    "video": "Готовим видео",
    "prepare": "Готовим видео",
    "players": "Ищем игроков",
    "camera": "Находим корт",
    "court": "Находим корт",
    "tracking": "Следим за игроками",
    "shuttle": "Ищем волан",
    "rallies": "Считаем розыгрыши",
    "report": "Собираем отчет",
    "advice": "Пишем советы",
}

GENERIC_ERROR = "Не получилось разобрать видео: что-то сломалось у нас. Попробуйте запустить разбор еще раз."
STUB_ERROR = (
    "Анализ еще не подключен: видео сохранено, но модуль разбора на сервере пока не установлен. "
    "Запустите разбор еще раз, когда он появится."
)

Analyze = Callable[..., MatchReport]


class AnalysisError(Exception):
    """Ошибка разбора с текстом для человека: он попадет в карточку матча как есть."""


class Cancelled(BaseException):
    """Матч удалили или сервер останавливается. BaseException, чтобы `except Exception` в пайплайне ее не глотал."""


def stage_label(stage: str) -> str:
    return STAGES.get(stage, stage)


def analysis_stub(video_path, setup, setup_t, workdir, progress, models_dir) -> MatchReport:
    raise AnalysisError(STUB_ERROR)


def load_analyze() -> Analyze:
    try:
        from .pipeline.run import analyze  # type: ignore[import-not-found]
    except ModuleNotFoundError as e:
        if e.name == "bai.pipeline.run":
            return analysis_stub
        raise
    return analyze


class Worker:
    def __init__(self, settings: Settings, db: Database, analyze: Analyze | None = None):
        self.settings = settings
        self.db = db
        self.analyze = analyze
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # --- жизненный цикл ---

    def recover(self) -> int:
        return self.db.requeue_processing()

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="bai-worker", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread:
            self._thread.join(timeout)
            self._thread = None

    def wake(self) -> None:
        self._wake.set()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                busy = self.run_once()
            except Exception:  # noqa: BLE001
                log.exception("сбой очереди")
                busy = False
            if not busy:
                self._wake.wait(5.0)
                self._wake.clear()

    # --- задача ---

    def run_once(self) -> bool:
        """Берет одну задачу из очереди и выполняет ее в этом потоке. False, если очередь пуста."""
        job = self.db.claim_next_queued()
        if job is None:
            return False
        self._run(job)
        return True

    def _progress_fn(self, match_id: str) -> Callable[[float, str], None]:
        last = {"t": 0.0, "p": -1.0, "stage": None}

        def progress(p: float, stage: str = "") -> None:
            if self._stop.is_set():
                raise Cancelled()
            label = stage_label(stage) if stage else last["stage"]
            p = min(1.0, max(0.0, float(p)))
            now = time.monotonic()
            if label != last["stage"] or p - last["p"] >= 0.01 or now - last["t"] >= 2.0:
                if not self.db.update_match(match_id, progress=round(p, 4), stage=label):
                    raise Cancelled()
                last.update(t=now, p=p, stage=label)

        return progress

    def _run(self, job: dict) -> None:
        mid = job["id"]
        mdir = self.settings.match_dir(mid)
        workdir = mdir / "work"
        try:
            workdir.mkdir(parents=True, exist_ok=True)
            setup = SetupIn.model_validate(job["setup"])
            video = Path(job.get("source_path") or "")
            if not video.is_file():
                video = Path(job.get("video_path") or "")
            if not video.is_file():
                raise AnalysisError("Не нашли файл видео. Загрузите матч еще раз.")
            self.db.update_match(mid, stage="Начинаем разбор", progress=0)
            analyze = self.analyze or load_analyze()
            log.info("разбор %s: %s", mid, video)
            t0 = time.monotonic()
            report = analyze(video, setup, float(job.get("setup_t") or 0.0), workdir,
                             self._progress_fn(mid), self.settings.models_dir)
            report = MatchReport.model_validate(report.model_dump() if isinstance(report, MatchReport) else report)
            if self.settings.llm_advice:
                from .advice_llm import rewrite_insights_safe

                report = rewrite_insights_safe(report, model=self.settings.llm_model)
            done = self.db.update_match(
                mid, status="ready", progress=None, stage=None, error=None,
                report=report.model_dump(mode="json"), summary=summary_from_report(report),
            )
            log.info("разбор %s готов за %.0f с%s", mid, time.monotonic() - t0, "" if done else " (матч уже удален)")
        except Cancelled:
            if self._stop.is_set():
                log.info("разбор %s прерван остановкой сервера, вернется в очередь при старте", mid)
            else:
                log.info("разбор %s отменен: матч удален", mid)
        except AnalysisError as e:
            log.warning("разбор %s не удался: %s", mid, e)
            self.db.update_match(mid, status="failed", progress=None, stage=None, error=str(e))
        except Exception:  # noqa: BLE001
            log.exception("разбор %s упал", mid)
            self.db.update_match(mid, status="failed", progress=None, stage=None, error=GENERIC_ERROR)
