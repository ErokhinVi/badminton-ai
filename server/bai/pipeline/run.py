"""Полный разбор матча: видео -> игроки -> камера и корт -> волан -> розыгрыши -> отчет.

    analyze(video_path, setup, setup_t, workdir, progress, models_dir) -> schemas.MatchReport

Сырые детекции и промежуточные результаты лежат в workdir и при повторном запуске не пересчитываются:

| файл | что | зависит от настройки |
|---|---|---|
| players.npz | люди и скелеты RTMO-m, 5 кадров/с | нет |
| shuttle.npz | волан TrackNetV3 в каждом кадре | нет |
| features.npz | внешность людей (цвет одежды) раз в секунду | нет |
| camera.json | гомография корт -> кадр по времени | да (точки корта, кадр настройки) |
| tracks.npz | треки игроков и стороны команд | да (+ клики «я» и «партнер») |

Шаги и веса прогресса: подготовка 0.1, игроки 0.25, камера и корт 0.1, волан 0.45, розыгрыши и отчет 0.1.
progress(p, stage) получает ключ шага (video, players, camera, tracking, shuttle, rallies, report),
очередь переводит его в человеческое название (worker.STAGES).
Любая ошибка выходит наружу как worker.AnalysisError с текстом для человека.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator

import numpy as np

from .. import schemas
from ..worker import AnalysisError, stage_label
from . import camera, court, players, rallies, report, shuttle, tracking
from .video import VideoInfo, probe

log = logging.getLogger("bai.pipeline.run")

PIPELINE_VERSION = "1"
PLAYERS_FPS = 5.0
STEPS = [  # ключ шага, начало и конец доли прогресса; доли по замеру на CPU (игроки и волан примерно поровну)
    ("video", 0.00, 0.02),
    ("players", 0.02, 0.47),
    ("camera", 0.47, 0.52),
    ("tracking", 0.52, 0.57),
    ("shuttle", 0.57, 0.97),
    ("rallies", 0.97, 0.99),
    ("report", 0.99, 1.00),
]
SPAN = {k: (a, b) for k, a, b in STEPS}

RTMO = "rtmo-m.onnx"
TRACKNET = "tracknetv3.onnx"
TRACKNET_PT = "TrackNet_best.pt"

Progress = Callable[[float, str], None]


# ---------------------------------------------------------------- прогресс и ошибки


class _Progress:
    """Не убывающий прогресс по шагам: внутри шага доля 0..1 переводится в общую."""

    def __init__(self, fn: Progress):
        self.fn = fn
        self.p = 0.0

    def __call__(self, key: str, frac: float = 0.0) -> None:
        a, b = SPAN[key]
        p = max(self.p, a + (b - a) * min(1.0, max(0.0, float(frac))))
        self.p = p
        self.fn(round(p, 4), key)

    def sub(self, key: str) -> Callable[[float], None]:
        return lambda f: self(key, f)


@contextmanager
def _step(key: str) -> Iterator[None]:
    """Ошибка внутри шага -> AnalysisError с названием шага. AnalysisError и отмену пропускаем как есть."""
    try:
        yield
    except AnalysisError:
        raise
    except Exception as e:  # noqa: BLE001
        log.exception("шаг %s упал", key)
        raise AnalysisError(
            f"Разбор остановился на шаге «{stage_label(key)}»: что-то сломалось у нас. "
            "Попробуйте запустить разбор еще раз; если не поможет, напишите нам."
        ) from e


# ---------------------------------------------------------------- модели


_HASHES: dict[tuple[str, int, float], str] = {}


def _sha(path: Path) -> str:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime)
    if key not in _HASHES:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        _HASHES[key] = h.hexdigest()
    return _HASHES[key]


def ensure_models(models_dir: Path, workdir: Path | None = None) -> tuple[Path, Path]:
    """Пути к весам RTMO-m и TrackNetV3 (ONNX). TrackNet переводим из .pt, если ONNX нет, а torch есть."""
    models_dir = Path(models_dir)
    rtmo = models_dir / RTMO
    hint = "Скачайте веса: python scripts/fetch_models.py (папка задается BAI_MODELS_DIR)."
    if not rtmo.is_file():
        raise AnalysisError(f"На сервере нет весов модели игроков ({RTMO} в {models_dir}). {hint}")
    tn = models_dir / TRACKNET
    if tn.is_file():
        return rtmo, tn
    pt = models_dir / TRACKNET_PT
    if not pt.is_file():
        raise AnalysisError(f"На сервере нет весов модели волана ({TRACKNET} или {TRACKNET_PT} в {models_dir}). {hint}")
    for target in (tn, (Path(workdir) / TRACKNET) if workdir else None):
        if target is None:
            continue
        tmp = target.with_name(target.name + ".part")
        try:
            log.info("переводим %s в ONNX: %s", pt, target)
            shuttle.export_onnx(pt, tmp)
            os.replace(tmp, target)
            return rtmo, target
        except ImportError as e:
            raise AnalysisError(f"Чтобы перевести {TRACKNET_PT} в ONNX, на сервере нужен torch "
                                "(pip install -e '.[convert]'), или положите готовый tracknetv3.onnx.") from e
        except PermissionError:
            continue
        finally:
            if tmp.exists():
                tmp.unlink(missing_ok=True)
    raise AnalysisError(f"Не получилось сохранить {TRACKNET}: нет прав на запись в {models_dir}.")


def model_info(rtmo: Path, tn: Path) -> dict[str, str]:
    return {
        "players": f"RTMO-m (ONNX, {rtmo.name}, sha256 {_sha(rtmo)[:12]})",
        "shuttle": f"TrackNetV3 (ONNX, {tn.name}, sha256 {_sha(tn)[:12]})",
        "pipeline": f"bai pipeline v{PIPELINE_VERSION}",
    }


# ---------------------------------------------------------------- кэш


def setup_key(setup: schemas.SetupIn, setup_t: float) -> str:
    """От чего зависят камера и треки: формат, клики и точки корта, момент кадра настройки (не имена)."""
    d = setup.model_dump(mode="json", exclude={"names"})
    d["t"] = round(float(setup_t), 3)
    return hashlib.sha1(json.dumps(d, sort_keys=True).encode()).hexdigest()[:16]


def _write_atomic(path: Path, write: Callable[[object], None], mode: str = "wb") -> None:
    tmp = path.with_name(path.name + ".part")
    with open(tmp, mode) as f:
        write(f)
    os.replace(tmp, path)


def _save_npz(path: Path, **arrays) -> None:
    _write_atomic(path, lambda f: np.savez_compressed(f, **arrays))


def save_features(path: Path, feats: dict[int, np.ndarray]) -> None:
    idx = np.array(sorted(feats), np.int64)
    mat = np.stack([feats[i] for i in idx]).astype(np.float32) if len(idx) else np.zeros((0, 0), np.float32)
    _save_npz(path, idx=idx, feat=mat)


def load_features(path: Path) -> dict[int, np.ndarray]:
    d = np.load(path)
    return {int(i): d["feat"][k] for k, i in enumerate(d["idx"])}


def save_camera(path: Path, cam: camera.CameraTrack, key: str) -> None:
    d = cam.to_dict()
    d["setup_key"] = key
    _write_atomic(path, lambda f: json.dump(d, f), "w")


def load_camera(path: Path, key: str) -> camera.CameraTrack | None:
    try:
        d = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    if d.get("setup_key") != key:
        return None
    return camera.CameraTrack.from_dict(d)


def save_tracks(path: Path, tr: tracking.Tracks, key: str) -> None:
    arrays = {"times": tr.times, "our_end": tr.our_end, "near_end": np.array(tr.near_end), "key": np.array(key)}
    for pid in tr.pos:
        arrays[f"pos_{pid}"] = tr.pos[pid]
        arrays[f"img_{pid}"] = tr.img[pid]
    _save_npz(path, **arrays)


def load_tracks(path: Path, key: str) -> tracking.Tracks | None:
    try:
        d = np.load(path)
    except (OSError, ValueError):
        return None
    if str(d["key"]) != key:
        return None
    ids = [k[4:] for k in d.files if k.startswith("pos_")]
    return tracking.Tracks(d["times"], {p: d[f"pos_{p}"] for p in ids}, {p: d[f"img_{p}"] for p in ids},
                           d["our_end"], int(d["near_end"]))


# ---------------------------------------------------------------- разбор


def _threads() -> int:
    return max(1, min(4, os.cpu_count() or 2))


def analyze(video_path: Path, setup: schemas.SetupIn, setup_t: float, workdir: Path,
            progress: Progress, models_dir: Path) -> schemas.MatchReport:
    """Разбор матча целиком. Кэш в workdir; ошибки — AnalysisError с текстом для человека."""
    video_path, workdir, models_dir = Path(video_path), Path(workdir), Path(models_dir)
    workdir.mkdir(parents=True, exist_ok=True)
    prog = _Progress(progress)
    t_start = time.monotonic()

    # 1. видео и модели
    prog("video", 0.0)
    try:
        info: VideoInfo = probe(video_path)
        if info.duration <= 0:
            raise ValueError("пустое видео")
    except Exception as e:  # noqa: BLE001
        raise AnalysisError("Не получилось прочитать видео. Загрузите матч еще раз или другой файл.") from e
    rtmo, tn = ensure_models(models_dir, workdir)
    info_models = model_info(rtmo, tn)
    key = setup_key(setup, setup_t)
    prog("video", 1.0)

    # 2. игроки
    p_path = workdir / "players.npz"
    with _step("players"):
        if p_path.is_file():
            raw_players = players.PlayersRaw.load(p_path)
        else:
            raw_players = players.detect_video(info, rtmo, fps=PLAYERS_FPS, threads=_threads(),
                                               progress=prog.sub("players"))
            raw_players.save(p_path)
    prog("players", 1.0)

    # 3. камера и корт
    c_path = workdir / "camera.json"
    with _step("camera"):
        cam = load_camera(c_path, key) if c_path.is_file() else None
        if cam is None:
            try:
                H_ref = court.setup_homography_for(setup)
            except ValueError as e:
                if setup.court_points:
                    raise AnalysisError(f"Точки корта стоят неправильно. {e}. "
                                        "Откройте настройку и поставьте точки заново.") from e
                raise AnalysisError("Углы корта стоят неправильно: три из них на одной линии. "
                                    "Откройте настройку и поставьте углы заново.") from e
            cam = camera.camera_track(info, setup_t, H_ref, raw_players, progress=prog.sub("camera"))
            save_camera(c_path, cam, key)
    prog("camera", 1.0)
    if cam.analyzed_s() <= 0:
        raise AnalysisError("Не нашли корт ни на одном кадре. Проверьте, что углы корта на шаге настройки "
                            "стоят на линиях, и запустите разбор еще раз.")

    # 4. игроки на корте: внешность, треки, стороны команд
    f_path, t_path = workdir / "features.npz", workdir / "tracks.npz"
    with _step("tracking"):
        tracks = load_tracks(t_path, key) if t_path.is_file() else None
        if tracks is None:
            if f_path.is_file():
                feats = load_features(f_path)
            else:
                feats = tracking.appearance_features(info, raw_players, progress=lambda f: prog("tracking", 0.9 * f))
                save_features(f_path, feats)
            try:
                tracks = tracking.build_tracks(raw_players, cam, setup, setup_t, setup.format, features=feats)
            except ValueError as e:
                if "нажали" in str(e):
                    raise AnalysisError("На кадре настройки не нашли игрока там, где вы нажали. Откройте настройку "
                                        "и нажмите прямо на себя.") from e
                raise
            save_tracks(t_path, tracks, key)
    prog("tracking", 1.0)

    # 5. волан
    s_path = workdir / "shuttle.npz"
    with _step("shuttle"):
        if s_path.is_file():
            raw_shuttle = shuttle.ShuttleRaw.load(s_path)
        else:
            raw_shuttle = shuttle.detect_video(info, tn, threads=_threads(), progress=prog.sub("shuttle"))
            raw_shuttle.save(s_path)
    prog("shuttle", 1.0)

    # 6. розыгрыши
    with _step("rallies"):
        sh = rallies.clean_shuttle(raw_shuttle, cam, tracks)
        prog("rallies", 0.5)
        found = rallies.find_rallies(sh, tracks, cam)
    prog("rallies", 1.0)

    # 7. отчет
    with _step("report"):
        meta = report.ReportMeta(duration=info.duration, format=setup.format, names=setup.names,
                                 model_info=info_models)
        rep = report.build_report(meta, found, tracks, cam, setup)
    prog("report", 1.0)
    log.info("разбор %s: %d розыгрышей, %.0f с", video_path.name, len(rep.rallies), time.monotonic() - t_start)
    return rep


def main() -> None:
    """Разбор из командной строки: python -m bai.pipeline.run видео setup.json --t 110.5 --work папка --out отчет.json"""
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("video", type=Path)
    ap.add_argument("setup", type=Path, help="SetupIn в JSON")
    ap.add_argument("--t", type=float, required=True, help="момент кадра настройки, с")
    ap.add_argument("--work", type=Path, required=True)
    ap.add_argument("--models", type=Path, default=Path(os.environ.get("BAI_MODELS_DIR", "~/.cache/badminton-ai")).expanduser())
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    setup = schemas.SetupIn.model_validate_json(a.setup.read_text())
    last = {"stage": None, "p": -1.0}

    def show(p: float, stage: str) -> None:
        if stage != last["stage"] or p - last["p"] >= 0.02:
            print(f"{p:6.1%}  {stage_label(stage)}", flush=True)
            last.update(stage=stage, p=p)

    rep = analyze(a.video, setup, a.t, a.work, show, a.models)
    a.out.write_text(rep.model_dump_json(indent=1), encoding="utf-8")
    print(f"готово: {len(rep.rallies)} розыгрышей -> {a.out}")


if __name__ == "__main__":
    main()
