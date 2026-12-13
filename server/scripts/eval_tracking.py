"""Проверка треков игроков: на какой половине кадра мы стоим (our_end) против разбора.

Запуск (из server/):
    python scripts/eval_tracking.py --match m2 [--players /path/to/players.npz] [--camera camera.json]

* настройка как у пользователя: кадр первого эталонного клипа матча, 4 угла корта из эталона
  со сдвигом ±1.5%, клик «я» и «партнер» по рамкам людей на нашей половине (поле ends разбора);
* камера: из кэша eval_camera.py (--camera) или считается заново;
* для каждого розыгрыша разбора, где есть детекции: большинство our_end внутри [ts, te],
  переведенное в near/far (какая половина корта ближе к камере), против поля ends.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bai import schemas  # noqa: E402
from bai.pipeline import camera, court, tracking  # noqa: E402
from bai.pipeline.players import PlayersRaw  # noqa: E402
from bai.pipeline.video import probe  # noqa: E402
from eval_camera import gt_h  # noqa: E402


def make_setup(players: PlayersRaw, cam: camera.CameraTrack, setup_t: float, corners, our_far: bool,
               fmt: str = "doubles") -> schemas.SetupIn:
    """Клики «я» и «партнер»: двое людей на нашей половине на кадре настройки (как нажал бы человек)."""
    Hm = cam.H_at(setup_t)
    near = tracking._near_end(cam, setup_t)
    our_side = -near if our_far else near  # +1: наша половина x < 6.7 корта камеры
    k = int(np.argmin(np.abs(players.times - setup_t)))
    b, s, kp = players.frame(k)
    people = []
    for i in range(len(b)):
        if s[i] < 0.4:
            continue
        x, y = court.to_court(Hm, [tracking.foot_point(b[i], kp[i])])[0]
        if -0.5 <= y <= 6.6 and -0.5 <= x <= 13.9 and ((x < court.NET) == (our_side > 0)):
            people.append(((b[i][0] + b[i][2]) / 2, (b[i][1] + b[i][3]) / 2, x))
    if not people:
        raise SystemExit("на кадре настройки нет людей на нашей половине")
    people.sort(key=lambda p: p[0])
    me = people[0][:2]
    partner = people[1][:2] if len(people) > 1 and fmt == "doubles" else None
    return schemas.SetupIn(format=fmt, me=me, partner=partner, court=[tuple(map(float, c)) for c in corners])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--match", default="m2")
    ap.add_argument("--gt", default="/home/user/data/gt")
    ap.add_argument("--videos", default="/home/user/data/videos")
    ap.add_argument("--players", default=None, help="npz детекций (по умолчанию /home/user/data/raw/<video>_players.npz)")
    ap.add_argument("--camera", default=None, help="json трека камеры из eval_camera.py --cache")
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()
    import cv2

    cv2.setNumThreads(2)
    clips = json.loads((Path(args.gt) / "clip_homographies.json").read_text())["clips"]
    razbor = json.loads((Path(args.gt) / "razbor.json").read_text())
    clips = sorted([c for c in clips if c["match"] == args.match], key=lambda c: c["t0"])
    rallies = [r for r in razbor["rallies"] if r["m"] == args.match]
    vid = clips[0]["video"]
    info = probe(Path(args.videos) / f"{vid}.mov")
    players = PlayersRaw.load(args.players or f"/home/user/data/raw/{vid}_players.npz")
    setup_t = clips[0]["t0"]
    rng = np.random.default_rng(args.seed)
    corners = court.to_image(gt_h(clips[0], 0), court.SETUP_CORNERS) + rng.uniform(-0.015, 0.015, (4, 2))
    H_user = court.homography_from_points([tuple(p) for p in corners], court.SETUP_CORNERS)
    t0 = time.time()
    if args.camera and Path(args.camera).exists():
        cam = camera.CameraTrack.from_dict(json.loads(Path(args.camera).read_text()))
        print(f"камера из {args.camera}")
    else:
        cam = camera.camera_track(info, setup_t, H_user, players)
        print(f"камера: {time.time() - t0:.0f} с")
    first = min(rallies, key=lambda r: abs(r["ts"] - setup_t) if r["ts"] <= setup_t <= r["te"] + 30 else 1e9)
    our_far = first["ends"] == "far"
    setup = make_setup(players, cam, setup_t, corners, our_far)
    t1 = time.time()
    import pickle, os
    fp = os.environ.get("FEATS_CACHE")
    if fp and os.path.exists(fp):
        feats = pickle.load(open(fp, "rb"))
    else:
        feats = tracking.appearance_features(info, players)
        if fp:
            pickle.dump(feats, open(fp, "wb"))
    t2 = time.time()
    tr = tracking.build_tracks(players, cam, setup, setup_t, "doubles", features=feats)
    t3 = time.time()
    print(f"внешность: {t2 - t1:.0f} с ({len(feats)} детекций), треки: {t3 - t2:.1f} с; "
          f"кадров {len(tr.times)}, ближняя половина корта камеры: {tr.near_end:+d}")
    ends = tr.ends()
    rows = []
    for r in rallies:
        sel = (tr.times >= r["ts"]) & (tr.times <= r["te"])
        if sel.sum() == 0:
            continue
        vals, cnt = np.unique(ends[sel], return_counts=True)
        pred = vals[np.argmax(cnt)]
        seen = {pid: float(np.isfinite(tr.pos[pid][sel, 0]).mean()) for pid in tr.pos}
        rows.append((r["id"], r["ts"], r["te"], r["g"], r["ends"], pred, seen))
    ok = sum(a == b for *_, a, b, _ in rows)
    print(f"\n{'розыгрыш':<14}{'ts':>8}{'te':>8}{'гейм':>6}  эталон  наш    видно: me partner opp1 opp2")
    for rid, ts, te, g, gt_end, pred, seen in rows:
        flag = "" if gt_end == pred else "  ОШИБКА"
        vis = " ".join(f"{seen[p]:.0%}".rjust(4) for p in ("me", "partner", "opp1", "opp2"))
        print(f"{rid:<14}{ts:>8.1f}{te:>8.1f}{g:>6}  {gt_end:<6}  {pred:<6} {vis}{flag}")
    print(f"\nour_end совпал с эталоном: {ok} из {len(rows)}")
    sw = np.where(np.diff(tr.our_end) != 0)[0]
    print("смены сторон (с):", [round(float(tr.times[i + 1]), 1) for i in sw])


if __name__ == "__main__":
    main()
