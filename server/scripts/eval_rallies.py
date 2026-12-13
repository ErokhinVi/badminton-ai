"""Замер поиска розыгрышей против ручного эталона (razbor.json, вне репозитория).

Пример:
    python scripts/eval_rallies.py --match m1
    python scripts/eval_rallies.py --match m2 --clip /tmp/cut_shuttle.npz,/tmp/cut_players.npz@1255@60

Данные (видео, сырые детекции, эталон) лежат вне репозитория, в /home/user/data.
Камера: по умолчанию заглушка RegCam — гомографии клипов эталона как якоря и перенос на каждый
ключевой кадр по особым точкам (ORB + RANSAC), кэш в --cache-dir; --stub clips — гомография
ближайшего клипа; --camera-json — сохраненный CameraTrack.to_dict() настоящей камеры.
Игроки: по умолчанию настоящие треки tracking.build_tracks по всему видео (нужен --camera-json;
настройка как у пользователя, см. real_tracks; кэш в --cache-dir). --tracks stub: заглушка
StubTracks — люди со стопами на корте, id по половинам без личностей (скорости по ним шумные,
поэтому признак подачи по игрокам хуже), our_end из эталона.
Метрики: полнота и точность розыгрышей (IoU >= 0.5), ошибки начала и конца, точность победителя
(через ends эталона: на какой половине кадра мы), подающая половина, матрица исходов, время работы.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bai.pipeline import rallies as R  # noqa: E402
from bai.pipeline.players import PlayersRaw  # noqa: E402
from bai.pipeline.report import WINNER_MIN_CONF  # noqa: E402
from bai.pipeline.shuttle import ShuttleRaw  # noqa: E402

DATA = Path("/home/user/data")
FILES = {"m1": "IMG_6324", "m2": "IMG_6325"}
ROTATED = {"m1": (0.0, 80.0)}  # первые ~80 с матча 1 сняты боком


# ---------------------------------------------------------------- эталон и заглушки


def load_gt(path: Path, match: str) -> list[dict]:
    return [r for r in json.loads(path.read_text())["rallies"] if r["m"] == match]


def load_clips(path: Path, match: str) -> list[tuple[float, np.ndarray]]:
    """Гомографии клипов эталона во внутренних координатах (у эталона x поперек, y вдоль)."""
    out = []
    for c in json.loads(path.read_text())["clips"]:
        if c["match"] != match:
            continue
        for k, H in enumerate(c["H_court_to_img"]):
            Hi = np.asarray(H, float)[:, [1, 0, 2]]
            out.append((c["t0"] + 5 * k / c["fps"], Hi / Hi[2, 2]))
    out.sort(key=lambda x: x[0])
    return out


class ClipCam:
    """Заглушка CameraTrack: гомография ближайшего по времени кадра из клипов эталона."""

    def __init__(self, clips: list[tuple[float, np.ndarray]], bad: list[tuple[float, float]]):
        self.ts = np.array([c[0] for c in clips])
        self.Hs = [c[1] for c in clips]
        self.bad = bad
        self.segments = []

    def H_at(self, t: float):
        if any(a <= t < b for a, b in self.bad) or not len(self.ts):
            return None
        return self.Hs[int(np.argmin(np.abs(self.ts - t)))]

    def skipped(self):
        return []


def _keyframes(video: Path, size=(960, 540)):
    """Ключевые кадры (раз в ~1 с у телефона): (время, серый кадр)."""
    import re
    import subprocess

    w, h = size
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-loglevel", "info", "-threads", "1", "-skip_frame", "nokey",
           "-i", str(video), "-an", "-vf", f"showinfo,scale={w}:{h}", "-fps_mode", "passthrough",
           "-pix_fmt", "gray", "-f", "rawvideo", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    import threading
    import queue

    q: "queue.Queue[float | None]" = queue.Queue()

    def err():
        for line in proc.stderr:
            m = re.search(rb"pts_time:\s*([-0-9.eE+]+)", line)
            if b"Parsed_showinfo" in line and m:
                q.put(float(m.group(1)))
        q.put(None)

    threading.Thread(target=err, daemon=True).start()
    while True:
        buf = proc.stdout.read(w * h)
        if len(buf) < w * h:
            break
        t = q.get(timeout=60)
        if t is None:
            break
        yield t, np.frombuffer(buf, np.uint8).reshape(h, w)
    proc.kill()
    proc.wait()


class RegCam(ClipCam):
    """Заглушка CameraTrack получше: гомографии клипов эталона как якоря, между ними движение камеры
    по особым точкам (ORB + RANSAC) к ближайшему якорю или к прошлому ключевому кадру.
    Только для замера, пока camera.py не готов."""

    def __init__(self, video: Path, clips, bad, cache: Path):
        import cv2

        self.bad = bad
        self.segments = []
        if cache.exists():
            d = json.loads(cache.read_text())
        else:
            size = (960, 540)
            S = np.diag([size[0], size[1], 1.0])
            Si = np.linalg.inv(S)
            orb = cv2.ORB_create(3000)
            bf = cv2.BFMatcher(cv2.NORM_HAMMING)
            anchors_t = sorted({round(t, 1) for t, _ in clips[::1]})
            # якоря: первый кадр каждого клипа
            first = {}
            for t, H in clips:
                key = min(first, key=lambda k: abs(k - t)) if first else None
                if key is None or abs(key - t) > 3:
                    first[t] = H
            from bai.pipeline.video import read_frame

            anchors = []
            for t, H in first.items():
                g = cv2.cvtColor(read_frame(video, t, size), cv2.COLOR_RGB2GRAY)
                kp, de = orb.detectAndCompute(g, None)
                anchors.append((t, H, kp, de))

            def reg(kpa, dea, kpb, deb):
                if dea is None or deb is None or len(kpa) < 20 or len(kpb) < 20:
                    return None, 0
                m = bf.knnMatch(dea, deb, k=2)
                good = [a for a, *b in m if b and a.distance < 0.75 * b[0].distance]
                if len(good) < 30:
                    return None, len(good)
                pa = np.float32([kpa[g.queryIdx].pt for g in good])
                pb = np.float32([kpb[g.trainIdx].pt for g in good])
                A, inl = cv2.findHomography(pa, pb, cv2.RANSAC, 3.0)
                n = int(inl.sum()) if inl is not None else 0
                return (A if n >= 40 else None), n

            out = []
            prev = None
            for t, g in _keyframes(video, size):
                if any(a <= t < b for a, b in bad):
                    out.append((t, None))
                    prev = None
                    continue
                kp, de = orb.detectAndCompute(g, None)
                Hn = None
                for ta, Ha, kpa, dea in sorted(anchors, key=lambda x: abs(x[0] - t))[:3]:
                    A, n = reg(kpa, dea, kp, de)
                    if A is not None:
                        Hn = Si @ A @ S @ Ha
                        break
                if Hn is None and prev is not None:
                    A, n = reg(prev[1], prev[2], kp, de)
                    if A is not None:
                        Hn = Si @ A @ S @ prev[0]
                if Hn is not None:
                    Hn = Hn / Hn[2, 2]
                    prev = (Hn, kp, de)
                out.append((t, None if Hn is None else Hn.tolist()))
            d = out
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_text(json.dumps(d))
        self.ts = np.array([t for t, _ in d])
        self.Hs = [None if H is None else np.array(H) for _, H in d]

    def H_at(self, t: float):
        if any(a <= t < b for a, b in self.bad) or not len(self.ts):
            return None
        i = int(np.argmin(np.abs(self.ts - t)))
        return self.Hs[i] if abs(self.ts[i] - t) < 1.5 else None


def near_half(H: np.ndarray) -> str:
    """Какая внутренняя половина ближе к камере (ниже в кадре): ее эталон зовет near."""
    q = np.array([[3.35, 3.05, 1.0], [10.05, 3.05, 1.0]]) @ H.T
    v = q[:, 1] / q[:, 2]
    return "low" if v[0] > v[1] else "high"


class StubTracks:
    """Заглушка Tracks: люди со стопами на корте (+-0.8 м), id по половинам, our_end из эталона."""

    def __init__(self, players: PlayersRaw, cam, gt: list[dict], t_offset: float = 0.0):
        self.times = players.times.astype(float) + t_offset
        T = len(self.times)
        ids = ["me", "partner", "opp1", "opp2"]
        self.pos = {p: np.full((T, 2), np.nan) for p in ids}
        self.img = {p: np.full((T, 17, 3), np.nan) for p in ids}
        self.our_end = np.ones(T)
        gts = sorted(gt, key=lambda r: r["ts"])
        for k in range(T):
            t = self.times[k]
            H = cam.H_at(float(t))
            if H is None:
                continue
            Hinv = np.linalg.inv(H)
            box, score, kpt = players.frame(k)
            cand = {"low": [], "high": []}
            for b, s, kp in zip(box, score, kpt):
                feet = kp[[15, 16]]
                feet = feet[feet[:, 2] > 0.2]
                foot = feet[:, :2].mean(0) if len(feet) else np.array([(b[0] + b[2]) / 2, b[3]])
                q = Hinv @ np.array([foot[0], foot[1], 1.0])
                x, y = q[0] / q[2], q[1] / q[2]
                if -0.8 <= x <= R.L + 0.8 and -0.8 <= y <= R.W + 0.8:
                    cand["low" if x < R.NET else "high"].append((s, (x, y), kp))
            prev = [r for r in gts if r["ts"] <= t]
            ref = prev[-1] if prev else gts[0]
            us = near_half(H) if ref["ends"] == "near" else ("high" if near_half(H) == "low" else "low")
            self.our_end[k] = 1.0 if us == "low" else -1.0
            for half, names in (("low", ids[:2]), ("high", ids[2:])):
                c = sorted(cand[half], key=lambda z: -z[0])[:2]
                c.sort(key=lambda z: z[1][1])
                for name, (s, xy, kp) in zip(names, c):
                    self.pos[name][k] = xy
                    self.img[name][k] = kp


def real_tracks(match: str, cam, players_path: Path, cache: Path):
    """Настоящие треки tracking.build_tracks, как в пайплайне: настройка как у пользователя
    (кадр первого клипа эталона, углы корта из эталона со сдвигом +-1.5%, клик по двум людям
    нашей половины, как в eval_tracking.py). Внешность считается по ключевым кадрам видео
    (~1-2 мин) и кэшируется вместе с треками в cache."""
    import pickle

    from bai.pipeline import court, tracking

    if cache.exists():
        d = pickle.loads(cache.read_bytes())
    else:
        from bai.pipeline.video import probe

        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from eval_camera import gt_h
        from eval_tracking import make_setup

        clips = sorted([c for c in json.loads((DATA / "gt" / "clip_homographies.json").read_text())["clips"]
                        if c["match"] == match], key=lambda c: c["t0"])
        gt = load_gt(DATA / "gt" / "razbor.json", match)
        players = PlayersRaw.load(players_path)
        setup_t = clips[0]["t0"]
        corners = court.to_image(gt_h(clips[0], 0), court.SETUP_CORNERS)
        corners = corners + np.random.default_rng(0).uniform(-0.015, 0.015, (4, 2))
        first = min(gt, key=lambda r: abs(r["ts"] - setup_t) if r["ts"] <= setup_t <= r["te"] + 30 else 1e9)
        setup = make_setup(players, cam, setup_t, corners, first["ends"] == "far")
        feats = tracking.appearance_features(probe(DATA / "videos" / f"{clips[0]['video']}.mov"), players)
        tr = tracking.build_tracks(players, cam, setup, setup_t, "doubles", features=feats)
        d = dict(times=tr.times, pos=tr.pos, img=tr.img, our_end=tr.our_end, near_end=tr.near_end)
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(pickle.dumps(d))
    return tracking.Tracks(d["times"], d["pos"], d["img"], d["our_end"], d.get("near_end", 0))


# ---------------------------------------------------------------- метрики


def iou(a0, a1, b0, b1) -> float:
    inter = max(0.0, min(a1, b1) - max(a0, b0))
    union = max(a1, b1) - min(a0, b0)
    return inter / union if union > 0 else 0.0


def match(det: list[R.RallyRaw], gt: list[dict], thr: float = 0.5) -> list[tuple[int, int, float]]:
    pairs = sorted(((iou(d.t0, d.t1, g["ts"], g["te"]), i, j) for i, d in enumerate(det) for j, g in enumerate(gt)),
                   reverse=True)
    used_d, used_g, out = set(), set(), []
    for v, i, j in pairs:
        if v < thr:
            break
        if i in used_d or j in used_g:
            continue
        used_d.add(i)
        used_g.add(j)
        out.append((i, j, v))
    return out


def server_half(d) -> str | None:
    """Подающая половина розыгрыша: поле server_half (None = подачу не видели); у старых версий rallies.py
    его нет, тогда первый удар."""
    if hasattr(d, "server_half"):
        return d.server_half
    return d.shots[0].half if d.shots else None


def gt_winner_frame_half(g: dict) -> str:
    """near/far: на какой половине кадра стоял победитель."""
    if g["win"] == "us":
        return g["ends"]
    return "far" if g["ends"] == "near" else "near"


def evaluate(det, gt, cam, analyzed) -> dict:
    gt_in = [g for g in gt if analyzed(g["ts"])]
    m = match(det, gt_in)
    res = {"gt": len(gt_in), "gt_skipped": len(gt) - len(gt_in), "det": len(det), "matched": len(m)}
    res["recall"] = len(m) / max(1, len(gt_in))
    res["precision"] = len(m) / max(1, len(det))
    res["start_err"] = float(np.mean([abs(det[i].t0 - gt_in[j]["ts"]) for i, j, _ in m])) if m else float("nan")
    res["end_err"] = float(np.mean([abs(det[i].t1 - gt_in[j]["te"]) for i, j, _ in m])) if m else float("nan")
    # верно, ответили, всего; "shown": эталон conf=high, ответ с уверенностью не ниже порога отчета
    win = {"all": [0, 0, 0], "high": [0, 0, 0], "shown": [0, 0, 0]}
    serve = [0, 0, 0, 0, 0]  # подающая половина: верно, ответили; с найденным бьющим: верно, ответили; всего
    by_src = {"падение": [0, 0], "следующая подача": [0, 0], "уверенные (conf>=0.5)": [0, 0]}
    calib = {"conf>=0.6": [0, 0], "0.4..0.6": [0, 0], "<0.4": [0, 0]}  # все совпавшие с ответом
    outcomes = Counter()
    shots = []
    rows = []
    for i, j, _ in m:
        d, g = det[i], gt_in[j]
        outcomes[(g["out"] or "none", d.end_kind)] += 1
        shots.append((g["shots"] or 0, len(d.shots)))
        H = cam.H_at(d.t0) if cam.H_at(d.t0) is not None else cam.H_at(d.t1)
        truth = gt_winner_frame_half(g)
        mine = None
        if d.winner_half is not None and H is not None:
            mine = "near" if d.winner_half == near_half(H) else "far"
        srv_half = server_half(d)
        if g.get("srv") in ("us", "them") and H is not None:
            serve[4] += 1
        if srv_half is not None and H is not None and g.get("srv") in ("us", "them"):
            srv_truth = g["ends"] if g["srv"] == "us" else ("far" if g["ends"] == "near" else "near")
            ok = ("near" if srv_half == near_half(H) else "far") == srv_truth
            serve[1] += 1
            serve[0] += ok
            if d.shots and d.shots[0].hitter is not None:
                serve[3] += 1
                serve[2] += ok
        if mine is not None:
            key = "conf>=0.6" if d.confidence >= 0.6 else "0.4..0.6" if d.confidence >= 0.4 else "<0.4"
            calib[key][1] += 1
            calib[key][0] += mine == truth
        if mine is not None and g["conf"] == "high":
            src = "падение" if d.end_kind != "unknown" else "следующая подача"
            by_src[src][1] += 1
            by_src[src][0] += mine == truth
            if d.confidence >= 0.5:
                by_src["уверенные (conf>=0.5)"][1] += 1
                by_src["уверенные (conf>=0.5)"][0] += mine == truth
        for key in ("all", "high", "shown") if g["conf"] == "high" else ("all",):
            win[key][2] += 1
            if mine is not None and (key != "shown" or d.confidence >= WINNER_MIN_CONF):
                win[key][1] += 1
                win[key][0] += mine == truth
        srv_mine = None
        if srv_half is not None and H is not None:
            srv_mine = ("near" if srv_half == near_half(H) else "far") + ("*" if d.shots and d.shots[0].hitter else "")
        srv_gt = None
        if g.get("srv") in ("us", "them"):
            srv_gt = g["ends"] if g["srv"] == "us" else ("far" if g["ends"] == "near" else "near")
        rows.append((g["id"], g["ts"], g["te"], d.t0, d.t1, g["out"], d.end_kind, truth, mine, round(d.confidence, 2),
                     g["shots"], len(d.shots), g["conf"], srv_gt, srv_mine))
    res["winner"] = win
    res["serve"] = serve
    res["by_src"] = by_src
    res["calib"] = calib
    res["outcomes"] = outcomes
    res["shots"] = shots
    res["rows"] = rows
    matched_g = {j for _, j, _ in m}
    matched_d = {i for i, _, _ in m}
    res["missed"] = [(g["id"], g["ts"], g["te"], g["out"], g["shots"]) for j, g in enumerate(gt_in) if j not in matched_g]
    res["false"] = [(round(d.t0, 2), round(d.t1, 2), len(d.shots), d.end_kind) for i, d in enumerate(det)
                    if i not in matched_d]
    return res


def pct(a, b) -> str:
    return f"{100 * a / b:.0f}% ({a}/{b})" if b else "—"


def report(name: str, res: dict, verbose: bool) -> None:
    w = res["winner"]
    print(f"\n=== {name} ===")
    print(f"эталон: {res['gt']} розыгрышей в разобранном времени (+{res['gt_skipped']} в пропущенных кусках)")
    print(f"найдено: {res['det']}, совпало (IoU>=0.5): {res['matched']}")
    print(f"полнота:  {pct(res['matched'], res['gt'])}")
    print(f"точность: {pct(res['matched'], res['det'])}")
    print(f"ошибка начала: {res['start_err']:.2f} с, конца: {res['end_err']:.2f} с")
    for key, label in (("all", "все совпавшие"), ("high", "эталон conf=high"),
                       ("shown", f"эталон conf=high, в отчете (conf>={WINNER_MIN_CONF})")):
        ok, ans, tot = w[key]
        print(f"победитель, {label}: верно {pct(ok, ans)} из ответов; ответили {pct(ans, tot)}; верно от всех {pct(ok, tot)}")
    kinds = ["in", "out", "net", "fault", "unknown"]
    gts = sorted({k[0] for k in res["outcomes"]})
    print("исходы (строки эталон, столбцы наш end_kind):")
    print(f"{'':>14}" + "".join(f"{k:>9}" for k in kinds))
    for g in gts:
        print(f"{g:>14}" + "".join(f"{res['outcomes'].get((g, k), 0):>9}" for k in kinds))
    sv = res["serve"]
    print(f"подающая половина: верно {pct(sv[0], sv[1])} из ответов; ответили {pct(sv[1], sv[4])}; "
          f"с найденным бьющим {pct(sv[2], sv[3])}")
    print("победитель (conf=high) по источнику: " + "; ".join(f"{k} {pct(*v)}" for k, v in res["by_src"].items()))
    print("победитель по нашей уверенности (все совпавшие): " + "; ".join(f"{k} {pct(*v)}" for k, v in res["calib"].items()))
    if res["shots"]:
        a = np.array(res["shots"], float)
        print(f"ударов: эталон в среднем {a[:, 0].mean():.1f}, у нас {a[:, 1].mean():.1f}, "
              f"средняя ошибка {np.abs(a[:, 0] - a[:, 1]).mean():.1f}")
    if verbose:
        print("пропущены:", res["missed"])
        print("лишние:", res["false"])
        print("совпавшие: id gt_ts gt_te t0 t1 gt_out end_kind gt_win our_win conf gt_shots shots gt_conf gt_srv our_srv(*=с бьющим)")
        for r in res["rows"]:
            print("  ", r)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--match", choices=["m1", "m2"], required=True)
    ap.add_argument("--gt", type=Path, default=DATA / "gt" / "razbor.json")
    ap.add_argument("--homs", type=Path, default=DATA / "gt" / "clip_homographies.json")
    ap.add_argument("--shuttle", type=Path)
    ap.add_argument("--players", type=Path)
    ap.add_argument("--offset", type=float, default=0.0, help="время начала вырезки в полном видео")
    ap.add_argument("--players-offset", type=float, default=None)
    ap.add_argument("--window", type=float, nargs=2, help="считать только эталон в этом окне (для вырезок)")
    ap.add_argument("--clip", action="append", default=[],
                    help="вырезка: shuttle.npz[,players.npz]@начало@длительность; можно несколько, метрики суммируются")
    ap.add_argument("--camera-json", type=Path, help="CameraTrack.to_dict() настоящей камеры вместо заглушки")
    ap.add_argument("--stub", choices=["reg", "clips"], default="reg",
                    help="заглушка камеры: reg = якоря эталона + движение по особым точкам, clips = ближайший клип")
    ap.add_argument("--cache-dir", type=Path, default=Path("/tmp/bai_eval"))
    ap.add_argument("--tracks", choices=["real", "stub"], default="real",
                    help="игроки: real = tracking.build_tracks по всему видео (как в пайплайне, кэш в --cache-dir), "
                         "stub = заглушка StubTracks по детекциям вырезки")
    ap.add_argument("--set", action="append", default=[], metavar="NAME=VALUE",
                    help="переопределить порог rallies.py для опыта, например --set BRIDGE_GAP=2.5")
    ap.add_argument("--shuttle-fps", choices=["npz", "stream"], default="npz",
                    help="время кадров волана: npz = fps из файла (avg_frame_rate, как сейчас в пайплайне); "
                         "stream = r_frame_rate видео. ffmpeg без фильтра fps отдает кадры с постоянной частотой "
                         "r_frame_rate, поэтому при avg != r время волана уплывает (m2: до -1.5 с к концу матча)")
    ap.add_argument("-v", "--verbose", action="store_true")
    ap.add_argument("--dump", type=Path, help="сохранить найденные розыгрыши в json")
    a = ap.parse_args()

    for kv in a.set:
        k, v = kv.split("=", 1)
        if not hasattr(R, k):
            raise SystemExit(f"в rallies.py нет {k}")
        setattr(R, k, type(getattr(R, k))(float(v)) if not isinstance(getattr(R, k), np.ndarray) else np.array(eval(v)))
    f = FILES[a.match]
    gt = load_gt(a.gt, a.match)
    bad = [ROTATED[a.match]] if a.match in ROTATED else []
    if a.camera_json:
        from bai.pipeline.camera import CameraTrack

        cam = CameraTrack.from_dict(json.loads(a.camera_json.read_text()))
    elif a.stub == "clips":
        cam = ClipCam(load_clips(a.homs, a.match), bad)
    else:
        cam = RegCam(DATA / "videos" / f"{f}.mov", load_clips(a.homs, a.match), bad,
                     a.cache_dir / f"regcam_{a.match}.json")
    if a.clip:
        runs = []
        for spec in a.clip:
            paths, start, dur = spec.split("@")
            sp, *pp = paths.split(",")
            runs.append((Path(sp), Path(pp[0]) if pp else None, float(start), (float(start), float(start) + float(dur))))
    else:
        runs = [(a.shuttle or DATA / "raw" / f"{f}_shuttle.npz", a.players or DATA / "raw" / f"{f}_players.npz",
                 a.offset, tuple(a.window) if a.window else None)]

    total = None
    real = None
    dets = []
    t_run = 0.0
    frames = 0
    stream_fps = None
    if a.shuttle_fps == "stream":
        import subprocess
        from fractions import Fraction

        out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate",
                              "-of", "csv=p=0", str(DATA / "videos" / f"{f}.mov")], capture_output=True, text=True)
        stream_fps = float(Fraction(out.stdout.strip()))
    for sh_path, pl_path, offset, window in runs:
        raw = ShuttleRaw.load(sh_path)
        if stream_fps:
            raw = ShuttleRaw(stream_fps, raw.x, raw.y, raw.vis, raw.peak, raw.area)
        if offset:
            pad = int(round(offset * raw.fps))
            z = lambda arr, val=0: np.concatenate([np.full(pad, val, arr.dtype), arr])  # noqa: E731
            raw = ShuttleRaw(raw.fps, z(raw.x), z(raw.y), z(raw.vis, False), z(raw.peak), z(raw.area))
        players = PlayersRaw.load(pl_path) if pl_path is not None and pl_path.exists() else None
        full_players = DATA / "raw" / f"{f}_players.npz"
        if a.tracks == "real" and a.camera_json and full_players.exists():
            if real is None:
                real = real_tracks(a.match, cam, full_players, a.cache_dir / f"tracks_{a.match}_{a.camera_json.stem}.pkl")
            tracks = real
        elif players is not None:
            po = offset if a.players_offset is None else a.players_offset
            tracks = StubTracks(players, cam, gt, po)
        else:
            print(f"нет игроков для {sh_path.name}: проверка участия игроков отключена")
            tracks = StubTracks(PlayersRaw(np.zeros(0), np.zeros(1, np.int32), np.zeros((0, 4)), np.zeros(0),
                                           np.zeros((0, 17, 3))), cam, gt)
            tracks.img = {}
        t_start = time.time()
        sh = R.clean_shuttle(raw, cam, tracks)
        det = R.find_rallies(sh, tracks, cam)
        t_run += time.time() - t_start
        frames += int(round((window[1] - window[0]) * raw.fps)) if window else len(raw.x)
        lo, hi = window if window else (-1e9, 1e9)
        det = [d for d in det if lo + 0.5 <= d.t0 <= hi - 3.0]  # как и эталон: края вырезки не считаем
        dets += det

        def analyzed(t: float, lo=lo, hi=hi) -> bool:
            # эталон берем только целиком внутри окна (края вырезки отрезают розыгрыши)
            return lo + 0.5 <= t <= hi - 3.0 and cam.H_at(t) is not None

        res = evaluate(det, gt, cam, analyzed)
        total = res if total is None else merge(total, res)
    print(f"{a.match}: кадров {frames}, работа {t_run:.1f} с ({1000 * t_run / max(1, frames):.2f} мс на кадр)")
    report(a.match, total, a.verbose)
    if a.dump:
        a.dump.write_text(json.dumps([d.__dict__ for d in dets], ensure_ascii=False, default=list))


def merge(a: dict, b: dict) -> dict:
    out = dict(a)
    for k in ("gt", "gt_skipped", "det", "matched"):
        out[k] = a[k] + b[k]
    out["recall"] = out["matched"] / max(1, out["gt"])
    out["precision"] = out["matched"] / max(1, out["det"])
    na, nb = a["matched"], b["matched"]
    for k in ("start_err", "end_err"):
        va, vb = a[k], b[k]
        out[k] = float(np.nansum([va * na if na else 0, vb * nb if nb else 0]) / max(1, na + nb))
    out["winner"] = {k: [x + y for x, y in zip(a["winner"][k], b["winner"][k])] for k in a["winner"]}
    out["serve"] = [x + y for x, y in zip(a["serve"], b["serve"])]
    for key in ("by_src", "calib"):
        out[key] = {k: [x + y for x, y in zip(a[key][k], b[key][k])] for k in a[key]}
    out["outcomes"] = a["outcomes"] + b["outcomes"]
    for k in ("shots", "rows", "missed", "false"):
        out[k] = a[k] + b[k]
    return out


if __name__ == "__main__":
    main()
