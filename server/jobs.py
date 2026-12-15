import hashlib
import json
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

from fastapi import HTTPException

from . import media, vision
from .scoring import apply_estimates, count_hits, select_player
from .storage import Store, encode, has_edits, restore_previous
from .video import configure_analysis

logger = logging.getLogger(__name__)


class Interrupted(Exception):
    """Keep the durable job for next startup, unless its match has been deleted."""


def lineup_map(before, after, positions=()):
    """Map old to new player numbers only with unique matches on one frame.

    A court rescan can give the same four players different indices. Compare
    image coordinates, never the court coordinates that were recalibrated.
    """
    original = before.get("players", [])
    current = after.get("players", [])
    if not original or len(original) != len(current):
        return None
    if before.get("at") != after.get("at"):
        at = before.get("at")
        if at is None:
            return None
        rows = [p for p in positions if 0 <= p[1] < len(current) and p[6] >= 0.55 and abs(p[0] - at) <= 0.09]
        if not rows:
            return None
        t = min(rows, key=lambda p: abs(p[0] - at))[0]
        frame = {p[1]: p[2:4] for p in rows if p[0] == t}
        if len(frame) != len(current):
            return None
        current = [frame[i] for i in range(len(original))]
    result = {}
    for i, (x, y) in enumerate(original):
        matches = [j for j, (u, v) in enumerate(current) if (x - u) ** 2 + (y - v) ** 2 <= 0.024**2]
        if len(matches) != 1 or matches[0] in result.values():
            return None
        result[i] = matches[0]
    return result


def map_selection(config, ids):
    selection = {key: ids[config[key]] if config.get(key) is not None else None for key in ("me", "mate")}
    if config.get("side"):
        pair = {ids[i] for i in config["side"]}
        selection["side"] = sorted(pair if 0 in pair else set(ids) - pair)
    return selection


def restore_edits(report, prior, selected, score_team):
    """Keep edits on the team they describe, even if the user switches players."""
    ids = lineup_map(prior, selected, report.get("players", ()))
    report.pop("scoreTeam", None)
    report.pop("serviceSequence", None)
    report.pop("warmupOnly", None)
    if ids is None:
        if any(r.get("review") for r in report["rallies"]):
            # Leave the last complete review intact if we cannot establish
            # identity. The normal reanalysis rollback also restores its media.
            raise ValueError("Cannot align reviewed players after recalibration")
        for rally in report["rallies"]:
            rally.pop("servedBy", None)
            if estimate := rally.get("estimate"):
                estimate["server"] = None
                estimate.pop("fault", None)
        report.update(me=selected["me"], mate=selected.get("mate"))
        return
    if score_team:
        report["scoreTeam"] = [ids[i] for i in score_team]
    for rally in report["rallies"]:
        note = rally.get("review")
        fault = (rally.get("estimate") or {}).get("fault")
        for mark in (note, fault):
            if mark:
                mark["side"] = [ids[i] for i in mark["side"]]
        for obj, key in (
            (rally, "servedBy"),
            (rally.get("estimate"), "server"),
            (note, "player"),
            (fault, "player"),
            (note and note.get("cue"), "player"),
        ):
            if obj and obj.get(key) is not None:
                obj[key] = ids[obj[key]]
    identity = map_selection(prior, ids)
    report.update(me=identity["me"], mate=identity["mate"])
    select_player(report, selected["me"], selected.get("mate"))


def update_auto_hits(report):
    times = [event[0] for event in report.get("events", [])]
    for row in report["rallies"]:
        if row.get("autoHits"):
            play = (row.get("estimate") or {}).get("play")
            row["hits"] = count_hits(times, row["start"], row["end"], play)


def fingerprint(path, progress):
    # Only the same owner's identical prepared video and analysis version are reusable.
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(4 << 20):
            digest.update(block)
            progress(0.18, "Проверяем запись")
    version = vision.PROFILE.encode("ascii") if vision.experimental() else b"court-v19"
    return digest.hexdigest(), hashlib.sha256(version + digest.digest()).hexdigest()


def _cover(path, at):
    import cv2
    import numpy as np

    image = cv2.imdecode(np.frombuffer(media.frame(path, at), dtype=np.uint8), cv2.IMREAD_REDUCED_COLOR_2)
    if image is None:
        return
    ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 86])
    if ok:
        tmp = path.with_name("cover.tmp")
        tmp.write_bytes(encoded)
        tmp.replace(path.with_name("cover.jpg"))


def cover(path, at):
    try:
        _cover(path, at)
    except Exception:
        # A preview failure should never invalidate an otherwise usable report.
        logger.warning("Could not save preview", exc_info=True)


class Jobs:
    def __init__(self, store: Store):
        self.store = store
        self.stopping = Event()
        # A long analysis should not prevent a new upload from getting a preview.
        self.conversions = ThreadPoolExecutor(1, thread_name_prefix="video")
        self.analyses = ThreadPoolExecutor(1, thread_name_prefix="analysis", initializer=configure_analysis)

    def recover(self):
        with self.store.connect(write=True) as db:
            db.execute(
                "UPDATE matches SET status='queued', progress=0, stage='В очереди' WHERE status='processing'"
            )
            # Older versions stopped at an empty manual draft after every upload.
            db.execute(
                "UPDATE matches SET status='queued', progress=0.18, stage='В очереди' "
                "WHERE status='draft' AND report IS NULL AND config IS NULL"
            )
            rows = db.execute("SELECT id,status,share_key FROM matches ORDER BY rowid").fetchall()
        known = {row["id"]: row for row in rows}
        for folder in self.store.media.iterdir():
            if (
                not re.fullmatch("[a-f0-9]{32}", folder.name)
                or not folder.is_dir()
                or folder.is_symlink()
                or folder.is_junction()
            ):
                continue
            row = known.get(folder.name)
            if not row:
                # A partial restore can leave valid media outside the current index.
                if any(folder.iterdir()):
                    logger.warning("Unindexed media left untouched. Check the storage backup.")
                continue
            if row["status"] != "preparing":
                (folder / "original").unlink(missing_ok=True)
            for path in folder.glob("clip-*.mp4"):
                if path.name != f"clip-{row['share_key']}.mp4":
                    path.unlink(missing_ok=True)
        for row in rows:
            if row["status"] in ("queued", "preparing"):
                self.submit(row["id"], row["status"])

    def submit(self, mid: str, status: str):
        pool = self.conversions if status == "preparing" else self.analyses
        pool.submit(self.run, mid, status)

    def stop(self):
        self.stopping.set()
        self.conversions.shutdown(cancel_futures=True)
        self.analyses.shutdown(cancel_futures=True)

    def analyze(self, path, row, progress):
        from .analysis import analyze, calibrate, summarize

        mid = row["id"]
        config = json.loads(row["config"]) if row["config"] else None
        key = row["auto_key"]
        report = None
        if config is None:
            recording, key = fingerprint(path, progress)
            with self.store.connect() as db:
                cached = db.execute(
                    "SELECT config,report FROM matches WHERE owner=? AND auto_key=? AND id<>? "
                    "AND status='ready' AND report IS NOT NULL LIMIT 1",
                    (row["owner"], key, mid),
                ).fetchone()
            if cached and not row["reprocessing"]:
                candidate = json.loads(cached["report"])
                if not has_edits(candidate):
                    report = candidate
            if report is not None:
                previous = json.loads(cached["config"])
                location = {k: previous[k] for k in ("at", "corners", "players", "boxes") if k in previous}
            else:
                progress(0.19, "Ищем корт и игроков")
                location = calibrate(str(path), lambda f: progress(0.19 + 0.06 * f, "Ищем корт и игроков"))
            if not location and row["reprocessing"]:
                # An optional rescan cannot take away a previously working court.
                raise ValueError("Court not found during reanalysis")
            previous_config = json.loads(row["previous_config"] or "{}")
            config = {
                "title": row["title"],
                "date": row["date"],
                "automatic": True,
                "me": None,
                "mate": None,
                "opponents": previous_config.get("opponents", []),
                **(location or {"at": 0, "corners": [], "players": []}),
            }
            ids = lineup_map(previous_config, config)
            if not ids and row["reprocessing"] and previous_config.get("me") is not None:
                # The new calibration may use a different instant. Compare
                # every marker against the original tracks at that instant,
                # before the player can change the selection in the UI.
                with self.store.connect() as db:
                    track = db.execute(
                        "SELECT json_extract(report, '$.players') FROM reanalysis WHERE match_id=?",
                        (mid,),
                    ).fetchone()
                old_positions = json.loads(track[0]) if track and track[0] else []
                reverse = lineup_map(config, previous_config, old_positions)
                if reverse:
                    ids = {old: new for new, old in reverse.items()}
            if ids:
                config.update(map_selection(previous_config, ids))
            with self.store.connect(write=True) as db:
                if not db.execute(
                    "UPDATE matches SET config=?,auto_key=?,recording_key=? WHERE id=?",
                    (encode(config), key, recording, mid),
                ).rowcount:
                    raise Interrupted
        if not row["reprocessing"]:
            cover(path, config["at"])
        if report is None:
            notify = progress
            if config.get("automatic"):

                def notify(f, stage):
                    progress(0.25 + 0.75 * f, stage)

            report = analyze(str(path), config, notify)

        # Identity can change while inference runs. Commit the latest selection and
        # its summary atomically, without discarding the user's changes or refitting.
        progress(0.998, "Собираем отчет")
        with self.store.connect(write=True) as db:
            current = db.execute(
                "SELECT m.config, r.rallies, json_extract(r.report, '$.scoreTeam') AS score_team "
                "FROM matches m LEFT JOIN reanalysis r ON r.match_id=m.id "
                "WHERE m.id=?",
                (mid,),
            ).fetchone()
            if not current:
                raise Interrupted
            selected = json.loads(current["config"])
            if current["rallies"] is not None:
                # Even an empty list is intentional when the user removed every rally.
                report.update(edited=True, rallies=json.loads(current["rallies"]))
                update_auto_hits(report)
                prior = json.loads(row["previous_config"] or "{}")
                score_team = json.loads(current["score_team"] or "null")
                restore_edits(report, prior, selected, score_team)
            else:
                report.update(me=selected["me"], mate=selected.get("mate"))
                apply_estimates(report)
            report["revision"] = uuid4().hex
            report["summary"] = summarize(report)
            db.execute(
                "UPDATE matches SET status='ready', progress=1, stage='Разбор готов', "
                "report=?, summary=?,revision=?,error=NULL WHERE id=?",
                (encode(report), encode(report["summary"]), report["revision"], mid),
            )
            db.execute("DELETE FROM reanalysis WHERE match_id=?", (mid,))
        if row["reprocessing"]:
            cover(path, selected["at"])

    def run(self, mid: str, status: str):
        folder = self.store.media / mid
        preparing = status == "preparing"
        last_write = 0
        last_stage = None

        def progress(fraction, stage):
            nonlocal last_write, last_stage
            if self.stopping.is_set():
                raise Interrupted
            now = time.monotonic()
            if now - last_write < 0.4 and stage == last_stage:
                return
            last_write, last_stage = now, stage
            with self.store.connect(write=True) as db:
                updated = db.execute(
                    "UPDATE matches SET progress=?, stage=? WHERE id=?",
                    (max(0, min(0.999, float(fraction))), str(stage), mid),
                )
                if not updated.rowcount:
                    raise Interrupted

        try:
            with self.store.connect(write=True) as db:
                row = db.execute(
                    "SELECT m.id,m.owner,m.title,m.date,m.duration,m.config,m.auto_key,"
                    "r.match_id IS NOT NULL AS reprocessing,r.config AS previous_config "
                    "FROM matches m LEFT JOIN reanalysis r ON m.id=r.match_id WHERE m.id=? AND m.status=?",
                    (mid, status),
                ).fetchone()
                if not row:
                    return
                if not preparing:
                    db.execute("UPDATE matches SET status='processing' WHERE id=?", (mid,))
            if preparing:
                progress(0, "Готовим видео для просмотра")
                recorded = media.recorded_at(folder / "original")
                seconds = media.prepare(folder, row["duration"], lambda p, s: progress(p * 0.18, s))
                cover(folder / "video.mp4", min(105, seconds * 0.35))
                with self.store.connect(write=True) as db:
                    if not db.execute(
                        "UPDATE matches SET duration=?, date=?, title=?, status='queued', progress=0.18, "
                        "stage='В очереди' WHERE id=?",
                        (
                            seconds,
                            recorded.date().isoformat() if recorded else row["date"],
                            f"Матч в {recorded:%H:%M}" if recorded else row["title"],
                            mid,
                        ),
                    ).rowcount:
                        raise Interrupted
                if not self.stopping.is_set():
                    self.submit(mid, "queued")
            else:
                self.analyze(folder / "video.mp4", row, progress)
        except Interrupted:
            return
        except Exception as exc:
            if isinstance(exc, HTTPException):
                message = exc.detail
            elif preparing:
                message = "Не удалось подготовить запись. Проверьте FFmpeg и загрузите видео еще раз."
            else:
                message = "Не удалось закончить разбор. Видео сохранено, можно повторить."
            with self.store.connect(write=True) as db:
                # A delete can race a file read before the next progress()
                # checkpoint. This is cancellation, not a failed analysis.
                if not db.execute("SELECT 1 FROM matches WHERE id=?", (mid,)).fetchone():
                    return
                logger.exception("Job failed for match %s", mid)
                if not preparing and restore_previous(db, mid):
                    return
                db.execute(
                    "UPDATE matches SET status='error', stage=?, error=? WHERE id=?",
                    ("Ошибка подготовки" if preparing else "Ошибка обработки", message, mid),
                )
            if preparing:
                self.store.discard(mid)
        else:
            if preparing:
                (folder / "original").unlink(missing_ok=True)
        finally:
            self.store.discard_if_deleted(mid)
