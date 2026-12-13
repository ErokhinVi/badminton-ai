"""Отчеты двух примеров (матчи команды) настоящим пайплайном run.analyze.

Запуск (из server/):
    python scripts/make_examples.py --match m1 [--camera-json /tmp/rl/cam_m1.json]

Настройка как от пользователя (SetupIn): кадр настройки — момент первого эталонного клипа матча,
4 угла корта из эталонной гомографии в этот момент, клики «я» и «партнер» — стопы игроков A и B
(нашли глазами на кадре настройки: A выше, футболка с логотипом; B кудрявый, в белых кроссовках).
Сырые детекции берем готовые из --raw, чтобы не считать часами: кладем их в кэш workdir под
именами, которые ждет run.py. --camera-json: готовый CameraTrack.to_dict() тоже кладем в кэш.

Данные (видео, детекции, эталон) лежат вне репозитория, в /home/user/data. Эталон нужен только для
настройки и сверки в конце (сколько розыгрышей совпало, верен ли победитель).
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from bai import schemas  # noqa: E402
from bai.pipeline import court, run  # noqa: E402
from bai.worker import stage_label  # noqa: E402
from eval_camera import gt_h  # noqa: E402

DATA = Path("/home/user/data")
MATCHES = {
    "m1": dict(video="IMG_6324", title="Матч 1: против двух девушек", date="2026-12-06",
               names={"me": "Игрок A", "partner": "Игрок B", "opp1": "Соперница 1", "opp2": "Соперница 2"},
               # стопы на кадре 110.5 с (первый кадр клипа): A слева у сетки, B правее
               frame=0, me=(0.245, 0.453), partner=(0.326, 0.455)),
    "m2": dict(video="IMG_6325", title="Матч 2: против смешанной пары", date="2026-12-06",
               names={"me": "Игрок A", "partner": "Игрок B", "opp1": "Соперник", "opp2": "Соперница"},
               # кадр клипа 1 (106.17 с): на 106.0 A стоит за B и RTMO видит их одной рамкой, клик по A
               # попал бы в B; через 0.17 с видны оба. B впереди слева, A за ним у сетки
               frame=1, me=(0.195, 0.55), partner=(0.12, 0.625)),
}


def make_setup(match: str, gt: Path) -> tuple[schemas.SetupIn, float]:
    clips = sorted((c for c in json.loads((gt / "clip_homographies.json").read_text())["clips"] if c["match"] == match),
                   key=lambda c: c["t0"])
    clip = clips[0]
    cfg = MATCHES[match]
    H = gt_h(clip, cfg["frame"])
    # наша половина на кадре настройки: та, где стоят клики (у эталона это поле ends ближайшего розыгрыша)
    x_me = court.to_court(H, [cfg["me"]])[0][0]
    pts = court.SETUP_CORNERS if x_me < court.NET else [(court.L - x, court.Wd - y) for x, y in court.SETUP_CORNERS]
    corners = [tuple(round(float(c), 4) for c in p) for p in court.to_image(H, pts)]
    t = clip["t0"] + clip.get("step", 5) * cfg["frame"] / clip["fps"]
    return schemas.SetupIn(format="doubles", me=cfg["me"], partner=cfg["partner"], court=corners,
                           names=cfg["names"]), round(float(t), 3)


def check_side(match: str, gt: Path, setup_t: float, H: np.ndarray, me) -> None:
    """Сверка с эталоном: клики стоят на нашей половине (ends ближайшего розыгрыша)."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from eval_rallies import near_half

    rs = [r for r in json.loads((gt / "razbor.json").read_text())["rallies"] if r["m"] == match]
    r = min(rs, key=lambda r: abs(r["ts"] - setup_t))
    ours = near_half(H) if r["ends"] == "near" else ("high" if near_half(H) == "low" else "low")
    x = court.to_court(H, [me])[0][0]
    mine = "low" if x < court.NET else "high"
    print(f"наша половина по эталону: {ours}, по клику: {mine}")
    if ours != mine:
        raise SystemExit("клик «я» не на нашей половине")


def compare(match: str, gt: Path, rep: schemas.MatchReport) -> None:
    from eval_rallies import iou

    rs = [r for r in json.loads((gt / "razbor.json").read_text())["rallies"] if r["m"] == match]
    pairs = sorted(((iou(d.t0, d.t1, g["ts"], g["te"]), i, j) for i, d in enumerate(rep.rallies)
                    for j, g in enumerate(rs)), reverse=True)
    ud, ug, m = set(), set(), []
    for v, i, j in pairs:
        if v < 0.5:
            break
        if i in ud or j in ug:
            continue
        ud.add(i), ug.add(j), m.append((i, j))
    ok = sum(rep.rallies[i].winner == rs[j]["win"] for i, j in m if rep.rallies[i].winner)
    ans = sum(1 for i, _ in m if rep.rallies[i].winner)
    games = sum(rep.rallies[i].game == rs[j]["g"] for i, j in m)
    print(f"сверка с эталоном: эталон {len(rs)}, найдено {len(rep.rallies)}, совпало {len(m)}; "
          f"победитель верно {ok} из {ans} ответов; гейм верно {games} из {len(m)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--match", choices=sorted(MATCHES), required=True)
    ap.add_argument("--gt", type=Path, default=DATA / "gt")
    ap.add_argument("--raw", type=Path, default=DATA / "raw")
    ap.add_argument("--videos", type=Path, default=DATA / "videos")
    ap.add_argument("--models", type=Path, default=DATA / "models")
    ap.add_argument("--work", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--camera-json", type=Path)
    a = ap.parse_args()
    cfg = MATCHES[a.match]
    work = a.work or DATA / "work" / a.match
    out = a.out or DATA / "reports" / f"{a.match}.json"
    work.mkdir(parents=True, exist_ok=True)
    out.parent.mkdir(parents=True, exist_ok=True)

    setup, setup_t = make_setup(a.match, a.gt)
    clip = sorted((c for c in json.loads((a.gt / "clip_homographies.json").read_text())["clips"]
                   if c["match"] == a.match), key=lambda c: c["t0"])[0]
    check_side(a.match, a.gt, setup_t, gt_h(clip, cfg["frame"]), setup.me)
    (work / "setup.json").write_text(setup.model_dump_json(indent=1))
    print(f"настройка: t={setup_t} me={setup.me} partner={setup.partner} углы={setup.court}")

    for kind in ("players", "shuttle"):
        src, dst = a.raw / f"{cfg['video']}_{kind}.npz", work / f"{kind}.npz"
        if not dst.exists():
            if not src.exists():
                raise SystemExit(f"нет {src}: детекции еще считаются?")
            shutil.copy2(src, dst)
    if a.camera_json and not (work / "camera.json").exists():
        d = json.loads(a.camera_json.read_text())
        d["setup_key"] = run.setup_key(setup, setup_t)
        (work / "camera.json").write_text(json.dumps(d))

    t0 = time.time()
    last = {"s": None, "p": -1.0}

    def show(p: float, stage: str) -> None:
        if stage != last["s"] or p - last["p"] >= 0.05:
            print(f"{time.time() - t0:6.0f} с  {p:5.1%}  {stage_label(stage)}", flush=True)
            last.update(s=stage, p=p)

    rep = run.analyze(a.videos / f"{cfg['video']}.mov", setup, setup_t, work, show, a.models)
    rep = rep.model_copy(update=dict(id=a.match, title=cfg["title"], date=cfg["date"]))
    out.write_text(rep.model_dump_json(indent=1), encoding="utf-8")
    schemas.MatchReport.model_validate_json(out.read_text(encoding="utf-8"))

    known = [r for r in rep.rallies if r.winner]
    print(f"\n{out}: {len(rep.rallies)} розыгрышей, победитель известен в {len(known)} "
          f"({100 * len(known) / max(1, len(rep.rallies)):.0f}%), геймы {rep.games}"
          f"{' (примерно)' if rep.games_approx else ''}, победа: {rep.won}")
    print(f"разобрано {rep.coverage.analyzed_s:.0f} с из {rep.coverage.total_s:.0f}")
    for i in rep.insights:
        print(f"  [{i.key}] {i.value} {i.text} (розыгрыши {i.rally_ids[:8]}{'...' if len(i.rally_ids) > 8 else ''})")
    compare(a.match, a.gt, rep)


if __name__ == "__main__":
    main()
