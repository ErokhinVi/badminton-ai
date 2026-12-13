"""Подготовка загруженного видео в фоне: перекодирование для браузера, постер, кадр «Кто есть кто».

Отдельный поток, чтобы новая загрузка не ждала, пока закончится чужой долгий разбор.
Статус uploading → needs_setup (или failed). После перезапуска незаконченные подготовки начинаются заново.
"""
from __future__ import annotations

import logging
import queue
import shutil
import threading
from pathlib import Path

from .config import Settings
from .db import Database
from .media import guess_court, pick_setup_frame, probe_upload, save_jpeg, transcode
from .worker import Cancelled

log = logging.getLogger("bai.prepare")

PREP_ERROR = "Не получилось подготовить видео. Попробуйте загрузить его еще раз или другой файл."
TRANSCODE_SHARE = 0.85


class Preparer:
    def __init__(self, settings: Settings, db: Database):
        self.settings = settings
        self.db = db
        self._q: queue.Queue[str | None] = queue.Queue()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        for row in self.db.list_by_status("uploading"):
            if row.get("source_path") and Path(row["source_path"]).is_file():
                self._q.put(row["id"])
            else:
                self.db.update_match(row["id"], status="failed", progress=None, stage=None,
                                     error="Загрузка прервалась. Загрузите видео еще раз.")
        self._thread = threading.Thread(target=self._loop, name="bai-prepare", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        self._q.put(None)
        if self._thread:
            self._thread.join(timeout)
            self._thread = None

    def submit(self, match_id: str) -> None:
        self._q.put(match_id)

    def _loop(self) -> None:
        while not self._stop.is_set():
            mid = self._q.get()
            if mid is None:
                break
            try:
                self.prepare(mid)
            except Exception:  # noqa: BLE001
                log.exception("подготовка %s упала", mid)

    def prepare(self, match_id: str) -> None:
        row = self.db.get_match(match_id)
        if row is None or row["status"] != "uploading":
            return
        mdir = self.settings.match_dir(match_id)
        src = Path(row["source_path"])
        video = mdir / "video.mp4"
        last = [-1.0]

        def on_progress(p: float) -> None:
            if self._stop.is_set():
                raise Cancelled()
            if p - last[0] >= 0.02 or p >= 1.0:
                last[0] = p
                if not self.db.update_match(match_id, progress=round(p * TRANSCODE_SHARE, 3)):
                    raise Cancelled()

        try:
            info = probe_upload(src)
            self.db.update_match(match_id, stage="Готовим видео", progress=0)
            transcode(src, video, duration=info.duration, progress=on_progress, threads=self.settings.ffmpeg_threads)
            out = probe_upload(video)
            self.db.update_match(match_id, stage="Ищем игроков на кадре", progress=0.9)
            t, frame, people = pick_setup_frame(video, out.width, out.height, out.duration, self.settings.models_dir)
            save_jpeg(frame, mdir / "setup.jpg")
            save_jpeg(frame, mdir / "poster.jpg", width=640)
            court = guess_court(frame)
            ok = self.db.update_match(
                match_id,
                status="needs_setup", progress=None, stage=None, error=None,
                video_path=str(video), poster_path=str(mdir / "poster.jpg"), setup_frame_path=str(mdir / "setup.jpg"),
                video_meta={"width": out.width, "height": out.height, "duration": round(out.duration, 3), "fps": round(out.fps, 3)},
                setup_frame={"t": t, "width": out.width, "height": out.height,
                             "people": [p.model_dump(mode="json") for p in people], "court_guess": court},
            )
            if not ok:
                shutil.rmtree(mdir, ignore_errors=True)
            log.info("видео %s готово: %dx%d, %.0f с, людей на кадре настройки: %d",
                     match_id, out.width, out.height, out.duration, len(people))
        except Cancelled:
            if self.db.get_match(match_id) is None:
                shutil.rmtree(mdir, ignore_errors=True)
        except Exception:  # noqa: BLE001
            log.exception("не удалось подготовить %s", match_id)
            self.db.update_match(match_id, status="failed", progress=None, stage=None, error=PREP_ERROR)
