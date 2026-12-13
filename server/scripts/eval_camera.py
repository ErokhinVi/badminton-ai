"""Проверка камеры и калибровки корта против эталонных гомографий клипов.

Запуск (из server/):
    python scripts/eval_camera.py --gt /home/user/data/gt/clip_homographies.json \
        --videos /home/user/data/videos --raw /home/user/data/raw [--match m1 m2]

Что делает для каждого матча:
  * опорный кадр = момент первого эталонного клипа матча; 4 угла корта берем из эталона
    и сдвигаем случайно на ±1.5% (как поставил бы их человек), дальше все сами;
  * camera_track по всему видео (люди из <raw>/<video>_players.npz, если есть);
  * для каждого кадра эталона: 4 угла корта и 2 точки сетки на боковых линиях,
    сопоставление как неупорядоченных множеств (венгерский алгоритм), ошибка в долях ширины кадра.
Эталон хранит корт как x поперек (0..6.1), y вдоль (0..13.4); переводим в координаты schemas.py.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bai.pipeline import camera, court  # noqa: E402
from bai.pipeline.players import PlayersRaw  # noqa: E402
from bai.pipeline.video import probe, read_frame  # noqa: E402

# эталон (gx поперек, gy вдоль) -> наш (x вдоль, y поперек): gx = 6.1 - y, gy = x
GT_TO_OURS = np.array([[0.0, -1.0, 6.1], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]])
POINTS = [(0.0, 0.0), (0.0, 6.1), (13.4, 6.1), (13.4, 0.0), (6.7, 0.0), (6.7, 6.1)]
ASPECT = 16 / 9


def gt_h(clip: dict, k: int) -> np.ndarray:
    return court._norm(np.array(clip["H_court_to_img"][k], float) @ GT_TO_OURS)


def point_errors(Ha: np.ndarray, Hb: np.ndarray) -> np.ndarray:
    a, b = court.to_image(Ha, POINTS), court.to_image(Hb, POINTS)
    C = np.hypot(a[:, None, 0] - b[None, :, 0], (a[:, None, 1] - b[None, :, 1]) / ASPECT)
    r, c = linear_sum_assignment(C)
    return C[r, c]


_GX, _GY = np.meshgrid(np.arange(0, 13.41, 0.5), np.arange(0, 6.11, 0.5))
GRID = np.c_[_GX.ravel(), _GY.ravel()]


def in_frame_error(Hg: np.ndarray, Hm: np.ndarray) -> float:
    """Средняя ошибка точек корта (сетка 0.5 м), видимых в кадре по эталону, в долях ширины."""
    a, b = court.to_image(Hg, GRID), court.to_image(Hm, GRID)
    q = np.c_[GRID, np.ones(len(GRID))] @ Hg.T
    ok = (q[:, 2] * court.front_sign(Hg) > 0) & (a >= 0).all(1) & (a <= 1).all(1)
    if ok.sum() == 0:
        return float("nan")
    d = a[ok] - b[ok]
    return float(np.hypot(d[:, 0], d[:, 1] / ASPECT).mean())


def run_match(match: str, clips: list[dict], args) -> dict:
    clips = sorted(clips, key=lambda c: c["t0"])
    vid = clips[0]["video"]
    info = probe(Path(args.videos) / f"{vid}.mov")
    raw_path = Path(args.raw) / f"{vid}_players.npz"
    players = PlayersRaw.load(raw_path) if raw_path.exists() else None
    if players is None:
        print(f"[{match}] нет {raw_path}: без масок людей и без проверки поворота", flush=True)
    first = clips[0]
    ref_t = first["t0"]
    Hg = gt_h(first, 0)
    rng = np.random.default_rng(args.seed)
    corners = court.to_image(Hg, court.SETUP_CORNERS) + rng.uniform(-0.015, 0.015, (4, 2))
    H_user = court.homography_from_points([tuple(p) for p in corners], court.SETUP_CORNERS)
    t_start = time.time()
    cache = Path(args.cache) / f"camera_{vid}.json" if args.cache else None
    if cache and cache.exists() and not args.fresh:
        track = camera.CameraTrack.from_dict(json.loads(cache.read_text()))
        elapsed = float("nan")
    else:
        track = camera.camera_track(info, ref_t, H_user, players,
                                    t_range=tuple(args.range) if args.range else None)
        elapsed = time.time() - t_start
        if cache:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_text(json.dumps(track.to_dict()))
    print(f"\n=== {match} ({vid}), {info.duration:.0f} с, образцов {len(track.segments)}, "
          f"время camera_track {elapsed:.0f} с, пригодно {track.analyzed_s():.0f} с", flush=True)
    print(f"опорный кадр {ref_t:.1f} с; ошибка ручных углов до уточнения: "
          f"{np.median(point_errors(Hg, H_user)):.4f}")
    rows = []
    for c in clips:
        errs, frame_err, inframe, have = [], [], [], 0
        n = len(c["H_court_to_img"])
        for k in range(n):
            t = c["t0"] + k * c["step"] / c["fps"]
            Hm = track.H_at(t)
            if Hm is None:
                continue
            have += 1
            e = point_errors(gt_h(c, k), Hm)
            errs.extend(e)
            frame_err.append(np.median(e))
            inframe.append(in_frame_error(gt_h(c, k), Hm))
        med = float(np.median(errs)) if errs else float("nan")
        p90 = float(np.percentile(frame_err, 90)) if frame_err else float("nan")
        row = dict(clip=c["clip"], t0=c["t0"], frames=n, covered=have, median=med, p90_frame=p90,
                   in_frame=float(np.nanmedian(inframe)) if inframe else float("nan"))
        if args.lines:
            # эталон местами сам не совпадает с линиями: сверяем с ним же, но уточненным по линиям кадра
            qg, qo, eref = [], [], []
            for k in range(0, n, 6):
                t = c["t0"] + k * c["step"] / c["fps"]
                f = read_frame(info.path, t, (court.WORK_W, court.WORK_H))
                Hg = gt_h(c, k)
                qg.append(court.quality(f, Hg))
                Hm = track.H_at(t)
                if Hm is None:
                    continue
                qo.append(court.quality(f, Hm))
                Hr, _ = court.refine_with_lines(f, Hg, exclude_boxes=camera.boxes_at(players, t))
                eref.extend(point_errors(Hr, Hm))
            row["q_gt"] = float(np.median(qg))
            row["q_ours"] = float(np.median(qo)) if qo else float("nan")
            row["median_vs_refined_gt"] = float(np.median(eref)) if eref else float("nan")
        rows.append(row)
    print(f"{'клип':<14}{'t0':>8}{'кадров':>8}{'с H':>6}{'медиана':>9}{'p90 кадра':>11}{'в кадре':>9}"
          + ("  линии: эталон / наши   к уточн. эталону" if args.lines else ""))
    for r in rows:
        flag = "" if r["covered"] == 0 or r["median"] < 0.02 else "  > 2%"
        extra = (f"  {r['q_gt']:13.2f} / {r['q_ours']:.2f} {r['median_vs_refined_gt']:14.4f}" if args.lines else "")
        print(f"{r['clip']:<14}{r['t0']:>8.1f}{r['frames']:>8}{r['covered']:>6}{r['median']:>9.4f}"
              f"{r['p90_frame']:>11.4f}{r['in_frame']:>9.4f}{extra}{flag}")
    print("непригодные участки:")
    for s in track.skipped():
        print(f"  {s.t0:7.1f} – {s.t1:7.1f} с  {s.reason}")
    return dict(match=match, video=vid, elapsed=elapsed, rows=rows,
                skipped=[s.model_dump() for s in track.skipped()], analyzed=track.analyzed_s(), duration=info.duration)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--gt", default="/home/user/data/gt/clip_homographies.json")
    ap.add_argument("--videos", default="/home/user/data/videos")
    ap.add_argument("--raw", default="/home/user/data/raw")
    ap.add_argument("--match", nargs="*", default=["m1", "m2"])
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--cache", default=None, help="папка для кэша трека камеры (json)")
    ap.add_argument("--fresh", action="store_true", help="пересчитать, даже если кэш есть")
    ap.add_argument("--lines", action="store_true", help="сравнить совпадение с белыми линиями: эталон и наш трек")
    ap.add_argument("--json", default=None, help="куда сохранить итог")
    ap.add_argument("--range", nargs=2, type=float, default=None, help="только кусок видео, с (для отладки)")
    args = ap.parse_args()
    import cv2

    cv2.setNumThreads(2)  # общий CPU: не мешаем соседним процессам
    gt = json.loads(Path(args.gt).read_text())
    out = []
    for m in args.match:
        clips = [c for c in gt["clips"] if c["match"] == m]
        if clips:
            out.append(run_match(m, clips, args))
    allrows = [r for o in out for r in o["rows"] if r["covered"]]
    good = sum(r["median"] < 0.02 for r in allrows)
    good_in = sum(r["in_frame"] < 0.02 for r in allrows)
    print(f"\nитого: клипов с H {len(allrows)}, из них медиана < 2%: {good}, ошибка в кадре < 2%: {good_in}")
    if args.lines:
        good_ref = sum(r["median_vs_refined_gt"] < 0.02 for r in allrows)
        better = sum(r["q_ours"] >= r["q_gt"] for r in allrows)
        print(f"медиана к эталону, уточненному по линиям, < 2%: {good_ref}; "
              f"наши линии совпадают с белыми лучше эталона: {better} из {len(allrows)}")
    if args.json:
        Path(args.json).write_text(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
