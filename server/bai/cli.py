"""Командная строка сервера.

    python -m bai.cli serve [--host 127.0.0.1] [--port 8000] [--no-worker]
    python -m bai.cli import-example --id m1 --title "..." --video путь --report отчет.json [--date 2026-11-20]
    python -m bai.cli reset-dev [--all]
    python -m bai.cli export-demo [--out ../web/public/demo] [--id m1 --id m2] [--window 180]
"""
from __future__ import annotations

import argparse
import json
import logging
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Mapping, Sequence

from pydantic import ValidationError

from .config import Settings, load_settings
from .db import Database
from .media import NotAVideo, probe_upload, save_jpeg, transcode
from .schemas import DemoWindow, MatchReport, MatchSummary, VideoMeta
from .views import summary_from_report

log = logging.getLogger("bai.cli")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _db(settings: Settings) -> Database:
    for d in (settings.data_dir, settings.matches_dir, settings.tmp_dir):
        d.mkdir(parents=True, exist_ok=True)
    db = Database(settings.db_path)
    db.migrate()
    return db


def _browser_ready(path: Path) -> bool:
    """Уже H.264 в MP4 и не больше 720p по короткой стороне: хватит перепаковки с faststart."""
    try:
        info = probe_upload(path)
    except NotAVideo:
        return False
    return path.suffix.lower() == ".mp4" and info.codec == "h264" and min(info.width, info.height) <= 720 and info.rotation == 0


def import_example(
    settings: Settings, match_id: str, title: str, video: Path, report_path: Path,
    *, date: str | None = None, fmt: str | None = None,
) -> dict:
    if not ID_RE.match(match_id):
        raise SystemExit(f"плохой id {match_id!r}: только латиница, цифры, - и _")
    try:
        report = MatchReport.model_validate_json(Path(report_path).read_text(encoding="utf-8"))
    except (OSError, ValidationError) as e:
        raise SystemExit(f"отчет {report_path} не подходит под schemas.MatchReport:\n{e}")
    try:
        src = probe_upload(video)
    except NotAVideo as e:
        raise SystemExit(f"{video}: это не видео ({e})")
    db = _db(settings)
    mdir = settings.match_dir(match_id)
    mdir.mkdir(parents=True, exist_ok=True)
    out = mdir / "video.mp4"
    if _browser_ready(Path(video)):
        log.info("видео уже подходит для браузера, перепаковываем с faststart")
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(video), "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
                        "-movflags", "+faststart", str(out)], check=True)
    else:
        log.info("перекодируем %s (%s %dx%d, %.0f с)", video, src.codec, src.width, src.height, src.duration)
        last = [0.0]

        def prog(p: float) -> None:
            if p - last[0] >= 0.05 or p >= 1:
                last[0] = p
                print(f"  перекодирование: {p:.0%}", flush=True)

        transcode(video, out, duration=src.duration, progress=prog, threads=settings.ffmpeg_threads)
    info = probe_upload(out)
    from .pipeline.video import read_frame

    t_poster = report.rallies[0].t0 + 1.0 if report.rallies else info.duration * 0.1
    t_poster = min(max(0.0, t_poster), max(0.0, info.duration - 0.5))
    save_jpeg(read_frame(out, t_poster, (info.width, info.height)), mdir / "poster.jpg", width=640)
    rep = report.model_dump(mode="json")
    rep.update(id=match_id, title=title, example=True, status="ready")
    row = db.replace_match(
        id=match_id, user_id=None, example=True, title=title,
        date=date or report.date, format=fmt or report.format, status="ready",
        video_path=str(out), poster_path=str(mdir / "poster.jpg"),
        video_meta={"width": info.width, "height": info.height, "duration": round(info.duration, 3), "fps": round(info.fps, 3)},
        report=rep, summary=summary_from_report(report),
    )
    return row


def reset_dev(settings: Settings, *, everything: bool = False) -> None:
    if not settings.dev:
        raise SystemExit("reset-dev работает только при BAI_DEV=1")
    if everything:
        for p in (settings.db_path, settings.db_path.with_name(settings.db_path.name + "-wal"),
                  settings.db_path.with_name(settings.db_path.name + "-shm")):
            p.unlink(missing_ok=True)
        shutil.rmtree(settings.matches_dir, ignore_errors=True)
        shutil.rmtree(settings.tmp_dir, ignore_errors=True)
        return
    db = _db(settings)
    with db.tx() as con:
        own = [r[0] for r in con.execute("SELECT id FROM matches WHERE example = 0")]
        con.execute("DELETE FROM matches WHERE example = 0")
        for table in ("sessions", "login_codes", "code_requests", "users"):
            con.execute(f"DELETE FROM {table}")
    for mid in own:
        shutil.rmtree(settings.match_dir(mid), ignore_errors=True)
    shutil.rmtree(settings.tmp_dir, ignore_errors=True)


# --- статический демо-набор (GitHub Pages, артефакт) ---

DEMO_DIR = Path(__file__).resolve().parents[2] / "web" / "public" / "demo"


def _plural(n: int, one: str, few: str, many: str) -> str:
    if n % 10 == 1 and n % 100 != 11:
        return one
    return few if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14 else many


def pick_window(rallies, window: float, min_rallies: int, max_rallies: int, video_s: float,
                prefer: set[int] | frozenset[int] = frozenset()) -> tuple[float, float, list]:
    """Отрывок видео не длиннее window с max_rallies розыгрышами целиком: (начало, длина, розыгрыши).

    Из окон с наибольшим числом розыгрышей (не больше max_rallies) берем то, где больше розыгрышей
    из prefer (номера из выводов), потом с известным победителем и полетом волана; при равенстве более раннее.
    """
    rs = sorted(rallies, key=lambda r: r.t0)
    if not rs:
        dur = min(window, video_s)
        return 0.0, dur, []
    lead = tail = min(3.0, 0.1 * window)
    best = None
    for i, first in enumerate(rs):
        start = max(0.0, first.t0 - lead)
        inside = []
        for r in rs[i:]:
            if min(r.t1 + tail, video_s) > start + window or len(inside) >= max_rallies:
                break
            inside.append(r)
        if not inside:
            continue
        key = (min(len(inside), max_rallies), sum(getattr(r, "id", None) in prefer for r in inside),
               sum(r.winner is not None for r in inside),
               sum(bool(r.track) for r in inside), -start)
        if best is None or key > best[0]:
            best = (key, start, inside)
    _, start, inside = best
    dur = min(window, inside[-1].t1 + tail - start, video_s - start)
    if len(inside) < min_rallies:
        log.warning("в отрывке только %d розыгрышей (хотели от %d)", len(inside), min_rallies)
    return round(start, 3), round(dur, 3), inside


def _shift(r, dt: float):
    d = r.model_dump()
    d["t0"] = round(d["t0"] - dt, 3)
    d["t1"] = round(d["t1"] - dt, 3)
    for sh in d["shots"]:
        sh["t"] = round(sh["t"] - dt, 3)
    for seg in d["track"]:
        for p in seg:
            p["t"] = round(p["t"] - dt, 3)
    return d


def _cut_video(src: Path, dst: Path, start: float, dur: float, max_bytes: int) -> None:
    part = dst.with_name(dst.name + ".part.mp4")
    for crf in (28, 31, 34):
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(src), "-t", f"{dur:.3f}",
                        "-map", "0:v:0", "-an", "-vf", "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "medium",
                        "-crf", str(crf), "-pix_fmt", "yuv420p", "-profile:v", "high", "-movflags", "+faststart",
                        str(part)], check=True)
        if part.stat().st_size <= max_bytes:
            break
        log.info("%s: %.1f МБ при crf %d, сжимаем сильнее", dst.name, part.stat().st_size / 1e6, crf)
    part.replace(dst)


def export_demo(settings: Settings, out: Path, ids: Sequence[str] | None = None, *, window: float = 180.0,
                min_rallies: int = 8, max_rallies: int = 15, max_mb: float = 25.0) -> list[dict]:
    """Примеры из базы -> out/{id}.json, {id}.mp4 (отрывок 720p), {id}.jpg и out/index.json."""
    from .pipeline.video import read_frame

    db = _db(settings)
    rows = [r for r in db.list_matches(None) if r["example"] and r["status"] == "ready" and r.get("report")]
    if ids:
        rows = [r for r in rows if r["id"] in ids]
        missing = set(ids) - {r["id"] for r in rows}
        if missing:
            raise SystemExit(f"нет готовых примеров: {', '.join(sorted(missing))}")
    if not rows:
        raise SystemExit("нет готовых примеров: сначала import-example")
    order = list(ids) if ids else sorted(r["id"] for r in rows)  # порядок в index.json: как просили или по id
    rows.sort(key=lambda r: order.index(r["id"]))
    out.mkdir(parents=True, exist_ok=True)
    index = []
    for row in rows:
        mid = row["id"]
        rep = MatchReport.model_validate(row["report"])
        src = Path(row["video_path"])
        info = probe_upload(src)
        prefer = {i for ins in rep.insights for i in ins.rally_ids}
        start, dur, inside = pick_window(rep.rallies, window, min_rallies, max_rallies, info.duration, prefer)
        _cut_video(src, out / f"{mid}.mp4", start, dur, int(max_mb * 1e6))
        cut = probe_upload(out / f"{mid}.mp4")
        t_poster = min(max(0.0, (inside[0].t0 - start + 1.0) if inside else 1.0), max(0.0, cut.duration - 0.5))
        save_jpeg(read_frame(out / f"{mid}.mp4", t_poster, (cut.width, cut.height)), out / f"{mid}.jpg", width=1280)
        keep = {r.id for r in inside}
        d = rep.model_dump(mode="json")
        d.update(id=mid, title=row["title"], date=row["date"], format=row["format"], status="ready", example=True,
                 progress=None, stage=None, error=None, poster=f"{mid}.jpg")
        d["rallies"] = [_shift(r, start) for r in inside]
        for ins in d["insights"]:
            ins["rally_ids"] = [i for i in ins["rally_ids"] if i in keep]
        if d.get("coverage"):  # цифры покрытия по всему матчу, а пропуски только из отрывка и в его времени
            end = start + cut.duration
            d["coverage"]["skipped"] = [
                {**x, "t0": round(max(x["t0"], start) - start, 3), "t1": round(min(x["t1"], end) - start, 3)}
                for x in d["coverage"]["skipped"] if min(x["t1"], end) > max(x["t0"], start)]
        d["video"] = VideoMeta(url=f"{mid}.mp4", poster=f"{mid}.jpg", width=cut.width, height=cut.height,
                               duration=round(cut.duration, 3), fps=round(cut.fps, 3)).model_dump()
        n, total = len(inside), len(rep.rallies)
        whole = round(info.duration / 60)
        d["demo_window"] = DemoWindow(
            start=start, duration=round(cut.duration, 3), rallies_total=total,
            note=(f"Видео в демо — отрывок матча: {max(1, round(cut.duration / 60))} мин из {whole}, "
                  f"{n} {_plural(n, 'розыгрыш', 'розыгрыша', 'розыгрышей')} из {total}. "
                  "Счет, статистика и выводы посчитаны по всему матчу."),
        ).model_dump()
        full = MatchReport.model_validate(d)
        (out / f"{mid}.json").write_text(full.model_dump_json(indent=1), encoding="utf-8")
        summ = MatchSummary.model_validate({k: v for k, v in d.items() if k in MatchSummary.model_fields})
        index.append(summ.model_dump(mode="json"))
        log.info("демо %s: %.0f–%.0f с, %d из %d розыгрышей, видео %.1f МБ", mid, start, start + cut.duration, n, total,
                 (out / f"{mid}.mp4").stat().st_size / 1e6)
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    return index


def serve(settings: Settings, host: str, port: int, worker: bool) -> None:
    import uvicorn

    from .api import create_app

    uvicorn.run(create_app(settings, start_worker=worker), host=host, port=port, log_level="info", proxy_headers=True)


def main(argv: Sequence[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    ap = argparse.ArgumentParser(prog="python -m bai.cli", description="Badminton AI: сервер")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("serve", help="запустить сервер")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--no-worker", action="store_true", help="не запускать очередь разбора")
    p = sub.add_parser("import-example", help="положить пример матча (виден всем)")
    p.add_argument("--id", required=True)
    p.add_argument("--title", required=True)
    p.add_argument("--video", required=True, type=Path)
    p.add_argument("--report", required=True, type=Path)
    p.add_argument("--date")
    p.add_argument("--format", choices=["doubles", "singles"])
    p = sub.add_parser("reset-dev", help="стереть пользователей и их матчи (примеры остаются)")
    p.add_argument("--all", action="store_true", help="стереть и примеры")
    p = sub.add_parser("export-demo", help="статический демо-набор примеров: отчеты, отрывки видео, index.json")
    p.add_argument("--out", type=Path, default=DEMO_DIR)
    p.add_argument("--id", action="append", dest="ids", help="только этот пример (можно несколько)")
    p.add_argument("--window", type=float, default=180.0, help="длина отрывка видео, с")
    p.add_argument("--min-rallies", type=int, default=8)
    p.add_argument("--max-rallies", type=int, default=15)
    p.add_argument("--max-mb", type=float, default=25.0)
    a = ap.parse_args(list(argv) if argv is not None else None)
    settings = load_settings(env)
    if a.cmd == "serve":
        serve(settings, a.host, a.port, not a.no_worker)
    elif a.cmd == "import-example":
        row = import_example(settings, a.id, a.title, a.video, a.report, date=a.date, fmt=a.format)
        print(f"пример {row['id']} готов: {row['title']}, {row['date']}")
    elif a.cmd == "reset-dev":
        reset_dev(settings, everything=a.all)
        print("база разработки очищена" + (" полностью" if a.all else ", примеры остались"))
    elif a.cmd == "export-demo":
        index = export_demo(settings, a.out, a.ids, window=a.window, min_rallies=a.min_rallies,
                            max_rallies=a.max_rallies, max_mb=a.max_mb)
        print(f"демо-набор в {a.out}: {', '.join(m['id'] for m in index)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
