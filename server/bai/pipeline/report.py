"""Отчет матча: из розыгрышей (rallies.py), треков игроков (tracking.py) и камеры — schemas.MatchReport.

Что делает:
1. Половины корта камеры (low: x < 6.7, high: x > 6.7) переводит в «мы/они» по tracks.our_end
   и разворачивает координаты (x, y) -> (13.4 - x, 6.1 - y), когда мы на high: в отчете мы всегда на x < 6.7.
2. Геймы: новый гейм, когда команды поменялись сторонами (our_end другой, чем в прошлом розыгрыше),
   кроме смены сторон в середине третьего гейма (на 11 очках). Второй признак — счет: гейм уже
   закончился по правилам (21 и отрыв 2 или 30) и перед следующим розыгрышем длинная пауза.
3. Счет перед розыгрышем считаем по победителям прошлых розыгрышей гейма. Победителя с уверенностью
   ниже WINNER_MIN_CONF не берем. Если где-то победитель не известен, дальше счет помечен как примерный
   (score_approx), ничего не досчитываем.
4. Статистика по контракту Stats и выводы: каждое правило срабатывает только при n >= MIN_N,
   с цифрой-доказательством, номерами розыгрышей и упражнением.

Главное правило проекта: не выдумывать. Нет данных — пустое поле или нет вывода.
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Sequence

import numpy as np

from .. import schemas
from .rallies import RallyRaw

L, W, NET = 13.4, 6.1, 6.7
PLAYER_IDS = {"doubles": ("me", "partner", "opp1", "opp2"), "singles": ("me", "opp1")}
TEAM = {"me": "us", "partner": "us", "opp1": "them", "opp2": "them"}
DEFAULT_NAMES = {"me": "Я", "partner": "Партнер", "opp1": "Соперник 1", "opp2": "Соперник 2"}

MIN_N = 5  # меньше случаев — вывода нет
ZONE_MIN_N = 8  # места падения шумнее исхода: для выводов по зонам нужно больше
SHOT_GROUPS = [("1–3", 1, 3), ("4–6", 4, 6), ("7–10", 7, 10), ("11+", 11, 10**6)]
GAME_PAUSE = 45.0  # с: пауза между геймами (в наших матчах 45–75 с); по счету без смены сторон режем только после нее
MID_SWITCH = (8, 14)  # в третьем гейме стороны меняются на 11 очках: смену при таком счете новым геймом не считаем
MAX_SPEED = 7.0  # м/с: быстрее игрок не бегает, такие скачки позиции в пробег не берем
# Победителя с уверенностью ниже этой считаем неизвестным: на матчах команды такие ответы
# (исход по падению спорит со следующей подачей, волан у линии) чаще ошибочны, чем верны.
WINNER_MIN_CONF = 0.4
LONG_RALLY = 6  # ударов: с такого розыгрыш длинный
FORMATION_MIN_FRAMES = 50  # 10 с при 5 кадрах/с


@dataclass
class ReportMeta:
    duration: float  # длина видео, с
    id: str = ""
    title: str = ""
    date: str = field(default_factory=lambda: dt.date.today().isoformat())
    format: Optional[str] = None  # по умолчанию из setup
    names: Optional[dict[str, str]] = None
    model_info: dict[str, str] = field(default_factory=dict)
    video: Optional[schemas.VideoMeta] = None


# ---------------------------------------------------------------- стороны


def _our_end(tracks: Any, t0: float, t1: float) -> int:
    """+1: мы на половине low корта камеры, -1: на high. Большинство кадров треков внутри [t0, t1]."""
    times = np.asarray(getattr(tracks, "times", []), float)
    oe = getattr(tracks, "our_end", None)
    if oe is None or len(times) == 0:
        return 1
    oe = np.asarray(oe)
    sel = (times >= t0) & (times <= t1)
    if sel.any():
        s = float(np.sum(oe[sel]))
        if s != 0:
            return 1 if s > 0 else -1
    k = int(np.argmin(np.abs(times - (t0 + t1) / 2)))
    return 1 if oe[k] >= 0 else -1


def _flip(pt, us_low: bool) -> Optional[tuple[float, float]]:
    if pt is None:
        return None
    x, y = float(pt[0]), float(pt[1])
    if not (np.isfinite(x) and np.isfinite(y)):
        return None
    if not us_low:
        x, y = L - x, W - y
    return (round(x, 2), round(y, 2))


def _side(half: Optional[str], us_low: bool) -> Optional[str]:
    if half not in ("low", "high"):
        return None
    return "us" if (half == "low") == us_low else "them"


# ---------------------------------------------------------------- геймы и счет


def _game_over(a: int, b: int) -> bool:
    hi, lo = max(a, b), min(a, b)
    return hi >= 30 or (hi >= 21 and hi - lo >= 2)


def split_games(rallies: Sequence[schemas.Rally], ends: Sequence[int]) -> list[int]:
    """Номер гейма для каждого розыгрыша (розыгрыши по времени, winner уже us/them)."""
    games: list[int] = []
    g, us, them, mid_done = 1, 0, 0, False
    for i, r in enumerate(rallies):
        if i > 0:
            prev = rallies[i - 1]
            pause = r.t0 - prev.t1
            new = False
            if ends[i] != ends[i - 1]:
                mid = g == 3 and not mid_done and MID_SWITCH[0] <= max(us, them) <= MID_SWITCH[1]
                if mid:
                    mid_done = True
                else:
                    new = True
            elif _game_over(us, them) and pause >= GAME_PAUSE:
                new = True
            if new:
                g, us, them, mid_done = g + 1, 0, 0, False
        games.append(g)
        if r.winner == "us":
            us += 1
        elif r.winner == "them":
            them += 1
    return games


def _scores(rallies: list[schemas.Rally]) -> tuple[list[tuple[int, int]], bool, Optional[bool]]:
    """Счет перед каждым розыгрышем (на месте) и итог: геймы, примерный ли счет, выиграли ли матч."""
    games: dict[int, list[int]] = {}
    unknown: dict[int, int] = {}
    for r in rallies:
        sc = games.setdefault(r.game, [0, 0])
        r.score_before = (sc[0], sc[1])
        r.score_approx = unknown.get(r.game, 0) > 0
        if r.winner == "us":
            sc[0] += 1
        elif r.winner == "them":
            sc[1] += 1
        else:
            unknown[r.game] = unknown.get(r.game, 0) + 1
    order = sorted(games)
    final = [(games[g][0], games[g][1]) for g in order]
    approx = any(unknown.values())
    won: Optional[bool] = None
    decided = [abs(a - b) > unknown.get(g, 0) for g, (a, b) in zip(order, final)]
    if final and all(decided):
        ours = sum(a > b for a, b in final)
        theirs = sum(b > a for a, b in final)
        if ours != theirs:
            won = ours > theirs
    return final, approx, won


# ---------------------------------------------------------------- розыгрыши


def _rally(i: int, raw: RallyRaw, us_low: bool, ids: Iterable[str]) -> schemas.Rally:
    valid = set(ids)
    shots = []
    for s in raw.shots:
        side = _side(s.half, us_low)
        if side is None:
            continue
        hitter = s.hitter if s.hitter in valid else None
        if hitter is not None and TEAM[hitter] != side:
            hitter = None  # бьющий не с той половины: не уверены
        shots.append(schemas.Shot(t=round(float(s.t), 3), hitter=hitter, side=side, at=_flip(s.at, us_low)))
    track = []
    for seg in raw.track or []:
        pts = [schemas.TrackPoint(t=round(float(t), 3), u=round(float(u), 4), v=round(float(v), 4))
               for t, u, v in seg if np.isfinite(u) and np.isfinite(v)]
        if len(pts) >= 2:
            track.append(pts)
    end = raw.end_kind if raw.end_kind in ("in", "out", "net", "fault", "unknown") else "unknown"
    return schemas.Rally(
        id=i, t0=round(float(raw.t0), 3), t1=round(float(raw.t1), 3), game=1,
        server=_side(raw.server_half, us_low) if raw.server_half else None,
        winner=_side(raw.winner_half, us_low) if (raw.confidence or 0.0) >= WINNER_MIN_CONF else None,
        end_kind=end,
        landing=_flip(raw.landing, us_low),
        shots=shots, track=track,
        confidence=float(np.clip(raw.confidence or 0.0, 0.0, 1.0)),
    )


# ---------------------------------------------------------------- зоны


def zone_of(pt, half: str, rows: int = 3, cols: int = 3) -> Optional[tuple[int, int]]:
    """Клетка 3x3 половины: ряды от сетки (0 у сетки, 2 у задней линии), колонки по y. Как zoneOf во фронте."""
    x, y = pt
    depth = NET - x if half == "us" else x - NET
    if depth < 0 or depth > NET or y < 0 or y > W:
        return None
    return min(rows - 1, int(depth / NET * rows)), min(cols - 1, int(y / W * cols))


def _grid(points: Iterable, half: str) -> schemas.ZoneGrid:
    counts = [[0] * 3 for _ in range(3)]
    n = 0
    for p in points:
        z = zone_of(p, half)
        if z is None:
            continue
        counts[z[0]][z[1]] += 1
        n += 1
    return schemas.ZoneGrid(counts=counts, total=n)


def _landing_zone(r: schemas.Rally) -> Optional[tuple[int, int]]:
    """Клетка падения для зон: проиграли — у нас, выиграли — у них; только волан в корт."""
    if r.end_kind != "in" or r.landing is None or r.winner is None:
        return None
    return zone_of(r.landing, "us" if r.winner == "them" else "them")


# ---------------------------------------------------------------- игроки и строй


def _rally_mask(times: np.ndarray, rallies: Sequence[schemas.Rally]) -> np.ndarray:
    m = np.zeros(len(times), bool)
    for r in rallies:
        m |= (times >= r.t0) & (times <= r.t1)
    return m


def _smooth(P: np.ndarray) -> np.ndarray:
    """Скользящее среднее по 3 кадрам внутри видимых кусков: дрожание стоп не превращается в пробег."""
    out = P.copy()
    ok = np.isfinite(P).all(1)
    for k in range(1, len(P) - 1):
        if ok[k - 1] and ok[k] and ok[k + 1]:
            out[k] = (P[k - 1] + P[k] + P[k + 1]) / 3
    return out


def _distance(P: np.ndarray, times: np.ndarray, mask: np.ndarray) -> float:
    if len(P) < 2:
        return 0.0
    S = _smooth(P)
    d = np.hypot(*(S[1:] - S[:-1]).T)
    dt = np.diff(times)
    ok = mask[1:] & mask[:-1] & np.isfinite(d) & (dt > 0) & (dt <= 0.5) & (d <= MAX_SPEED * np.maximum(dt, 1e-3))
    return float(d[ok].sum())


def _formation(tracks: Any, mask: np.ndarray) -> Optional[dict[str, float]]:
    pos = getattr(tracks, "pos", {}) or {}
    if "me" not in pos or "partner" not in pos:
        return None
    a, b = np.asarray(pos["me"], float), np.asarray(pos["partner"], float)
    ok = mask & np.isfinite(a).all(1) & np.isfinite(b).all(1)
    if ok.sum() < FORMATION_MIN_FRAMES:
        return None
    dx = np.abs(a[ok, 0] - b[ok, 0])
    dy = np.abs(a[ok, 1] - b[ok, 1])
    # целые проценты, чтобы на экране две доли давали ровно 100%
    fb = int(np.floor(float(np.mean(dx > dy)) * 100 + 0.5))
    return {"front_back": fb / 100, "side_by_side": (100 - fb) / 100}


def _players(rallies: list[schemas.Rally], tracks: Any, ids: Sequence[str], names: dict[str, str]) -> list[schemas.PlayerStats]:
    times = np.asarray(getattr(tracks, "times", []), float)
    pos = getattr(tracks, "pos", {}) or {}
    mask = _rally_mask(times, rallies)
    out = []
    for pid in ids:
        shots = sum(1 for r in rallies for s in r.shots if s.hitter == pid)
        winners = errors = 0
        for r in rallies:
            if not r.shots or r.winner is None or r.shots[-1].hitter != pid:
                continue
            team = TEAM[pid]
            if r.end_kind == "in" and r.winner == team:
                winners += 1
            elif r.end_kind in ("net", "out", "fault") and r.winner != team:
                errors += 1
        P = np.asarray(pos.get(pid, np.zeros((0, 2))), float)
        if len(P) != len(times):
            P = np.full((len(times), 2), np.nan)
        dist = _distance(P, times, mask)
        sel = mask & np.isfinite(P).all(1)
        half = "us" if TEAM[pid] == "us" else "them"
        pts = [(min(max(x, 0.0), L), min(max(y, 0.0), W)) for x, y in P[sel]]
        out.append(schemas.PlayerStats(id=pid, name=names.get(pid, DEFAULT_NAMES[pid]), shots=shots, winners=winners,
                                       errors=errors, distance_m=round(dist, 1), heat=_grid(pts, half)))
    return out


# ---------------------------------------------------------------- статистика


def _stats(rallies: list[schemas.Rally], tracks: Any, ids: Sequence[str], names: dict[str, str], fmt: str) -> schemas.Stats:
    won = [r for r in rallies if r.winner == "us"]
    lost = [r for r in rallies if r.winner == "them"]
    by_end = {k: 0 for k in ("our_winner", "their_error_net", "their_error_out", "their_fault",
                             "their_winner", "our_error_net", "our_error_out", "our_fault", "unknown")}
    names_us = {"in": "our_winner", "net": "their_error_net", "out": "their_error_out", "fault": "their_fault"}
    names_them = {"in": "their_winner", "net": "our_error_net", "out": "our_error_out", "fault": "our_fault"}
    for r in rallies:
        if r.end_kind == "unknown":
            by_end["unknown"] += 1
        elif r.winner == "us":
            by_end[names_us[r.end_kind]] += 1
        elif r.winner == "them":
            by_end[names_them[r.end_kind]] += 1
    hist = []
    for label, lo, hi in SHOT_GROUPS:
        g = [r for r in won + lost if lo <= len(r.shots) <= hi]
        hist.append((label, sum(r.winner == "us" for r in g), sum(r.winner == "them" for r in g)))
    serve = {"our_serves": 0, "won_on_our_serve": 0, "their_serves": 0, "won_on_their_serve": 0}
    for r in won + lost:
        if r.server == "us":
            serve["our_serves"] += 1
            serve["won_on_our_serve"] += r.winner == "us"
        elif r.server == "them":
            serve["their_serves"] += 1
            serve["won_on_their_serve"] += r.winner == "us"
    times = np.asarray(getattr(tracks, "times", []), float)
    mask = _rally_mask(times, rallies)
    return schemas.Stats(
        points_won=len(won), points_lost=len(lost), by_end=by_end, rally_len_hist=hist, serve=serve,
        lost_zones=_grid([r.landing for r in lost if r.end_kind == "in" and r.landing is not None], "us"),
        won_zones=_grid([r.landing for r in won if r.end_kind == "in" and r.landing is not None], "them"),
        formation=_formation(tracks, mask) if fmt == "doubles" else None,
        players=_players(rallies, tracks, ids, names),
    )


# ---------------------------------------------------------------- выводы


def _pct(a: int, b: int) -> int:
    return round(100 * a / b) if b else 0


def _plural(n: int, one: str, few: str, many: str) -> str:
    if n % 10 == 1 and n % 100 != 11:
        return one
    return few if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14 else many


def _of(a: int, b: int) -> str:
    return f"{a} из {b}"


# после «из 21», «из 31» существительное в единственном числе: «из 21 розыгрыша»
_SINGULAR = {"проигранных очков": "проигранного очка", "коротких розыгрышей": "короткого розыгрыша",
             "длинных розыгрышей": "длинного розыгрыша", "розыгрышей": "розыгрыша"}


def _ins(key, value, text, detail, drill, ids, strength) -> tuple[float, schemas.Insight]:
    m = re.fullmatch(r"\d+ из (\d+)", value)
    if m and int(m[1]) % 10 == 1 and int(m[1]) % 100 != 11:
        for many, one in _SINGULAR.items():
            if text.startswith(many):
                text = one + text[len(many):]
                break
    return strength, schemas.Insight(key=key, value=value, text=text, detail=detail, drill=drill,
                                     rally_ids=sorted(int(i) for i in ids))


def _rule_errors(won, lost, rallies) -> list:
    """Доли ошибок считаем среди проигранных розыгрышей, где виден конец: неизвестный конец мог быть любым."""
    out = []
    lost = [r for r in lost if r.end_kind != "unknown"]
    n = len(lost)
    if n < MIN_N:
        return out
    own = [r.id for r in lost if r.end_kind in ("net", "out", "fault")]
    if len(own) >= 3 and len(own) / n >= 0.5:
        kinds = {k: sum(r.end_kind == k for r in lost) for k in ("net", "out", "fault")}
        parts = [f"{v} {w}" for v, w in ((kinds["net"], "в сетку"), (kinds["out"], "в аут"),
                                          (kinds["fault"], _plural(kinds["fault"], "нарушение", "нарушения", "нарушений")))
                 if v]
        if kinds["fault"]:
            parts[-1] += " (подача мимо или волан не перелетел)"
        out.append(_ins(
            "own-errors", _of(len(own), n), "проигранных очков, где виден конец, — наши ошибки, а не удары соперника",
            f"Считали проигранные розыгрыши, где видно, чем они кончились: таких {n}. В {len(own)} последний "
            f"удар был наш и с ошибкой: {', '.join(parts)}. Меньше риска — больше очков.",
            {"name": "Серия без ошибки",
             "how": "Розыгрыши с партнером, где за ошибку минус два очка, а за победный удар плюс одно. "
                    "Играете до 11. Цель — выиграть, не рискуя: высоко-далеко, в середину, в тело.",
             "minutes": 15},
            own, (len(own) / n - 0.4) * np.sqrt(n)))
    net = [r.id for r in lost if r.end_kind == "net"]
    if len(net) >= 3 and len(net) / n >= 0.25:
        out.append(_ins(
            "net-errors", _of(len(net), n), "проигранных очков, где виден конец, — наш волан в сетке",
            f"Считали проигранные розыгрыши, где видно, чем они кончились: таких {n}. В {len(net)} из них волан "
            "после нашего удара не перелетел сетку. Это очки, которые соперник не заработал.",
            {"name": "Мягкий удар над лентой",
             "how": "Партнер набрасывает волан к сетке. Встречайте его как можно выше, ракетка впереди, "
                    "кисть мягкая: волан должен перевалиться через ленту и упасть у сетки. "
                    "3 серии по 20 ударов, потом то же с выходом от середины корта.",
             "minutes": 10},
            net, (len(net) / n - 0.2) * np.sqrt(n)))
    outs = [r.id for r in lost if r.end_kind == "out"]
    if len(outs) >= 3 and len(outs) / n >= 0.2:
        out.append(_ins(
            "out-errors", _of(len(outs), n), "проигранных очков, где виден конец, — наш аут",
            f"Проигранных розыгрышей, где видно, чем они кончились, — {n}. В {len(outs)} волан после нашего "
            "удара упал за линией: мы сами отдали очко.",
            {"name": "Удары по мишеням",
             "how": "Положите мишени (полотенца, конусы) в полуметре от задней и боковых линий соперника. "
                    "Партнер набрасывает высоко, вы бьете высоко-далеко и в сторону, считая попадания. "
                    "4 серии по 10, цель — 7 из 10 в поле.",
             "minutes": 12},
            outs, (len(outs) / n - 0.15) * np.sqrt(n)))
    return out


def _rule_zones(won, lost, rallies) -> list:
    out = []
    zl = [(r.id, _landing_zone(r)) for r in lost]
    zl = [(i, z) for i, z in zl if z is not None]
    n = len(zl)
    if n >= ZONE_MIN_N:
        back = [i for i, z in zl if z[0] == 2]
        front = [i for i, z in zl if z[0] == 0]
        if len(back) / n >= 0.4 and len(back) >= 3:
            out.append(_ins(
                "back-court", _of(len(back), n), "проигранных очков — волан падает у нашей задней линии",
                f"Смотрели, куда упал волан на нашей половине в проигранных розыгрышах, где он упал в корт: "
                f"таких {n}. В {len(back)} — в задней трети, за спиной. Соперник гонит нас назад, и мы не успеваем.",
                {"name": "Отход назад и возврат в центр",
                 "how": "Стойка в центре. Партнер набрасывает высоко в задние углы по очереди. Отход приставным "
                        "или скрестным шагом, удар высоко-далеко, сразу два шага обратно в центр. 4 серии по 10.",
                 "minutes": 12},
                back, (len(back) / n - 0.33) * np.sqrt(n)))
        if len(front) / n >= 0.4 and len(front) >= 3:
            out.append(_ins(
                "front-court", _of(len(front), n), "проигранных очков — волан падает у сетки на нашей стороне",
                f"Из {n} проигранных розыгрышей, где волан упал в корт у нас, в {len(front)} он упал в передней трети: "
                "короткие удары соперника мы не достаем.",
                {"name": "Выпад к сетке",
                 "how": "Из центра корта выпад в передний угол, касание волана у ленты, возврат в центр. "
                        "Партнер подбрасывает волан рукой то в левый, то в правый угол. 4 серии по 12.",
                 "minutes": 10},
                front, (len(front) / n - 0.33) * np.sqrt(n)))
    return out


def _rule_length(won, lost, rallies) -> list:
    dec = won + lost
    short = [r for r in dec if 1 <= len(r.shots) <= 3]
    long_ = [r for r in dec if len(r.shots) >= LONG_RALLY]
    if len(short) < MIN_N or len(long_) < MIN_N:
        return []
    ws = sum(r.winner == "us" for r in short)
    wl = sum(r.winner == "us" for r in long_)
    ps, pl = ws / len(short), wl / len(long_)
    detail = (f"В розыгрышах до трех ударов выиграли {ws} из {len(short)} ({_pct(ws, len(short))}%), "
              f"в длинных, от {LONG_RALLY} ударов, — {wl} из {len(long_)} ({_pct(wl, len(long_))}%).")
    strength = abs(ps - pl) * np.sqrt(min(len(short), len(long_)))
    if pl - ps >= 0.2:
        ids = [r.id for r in short if r.winner == "them"]
        return [_ins("short-rallies", _of(ws, len(short)), "коротких розыгрышей выигрываем, в длинных дела лучше",
                     detail + " Очки уходят на подаче, приеме и первом ответе.",
                     {"name": "Первые три удара",
                      "how": "Розыгрыш по схеме: короткая подача, прием с атакой к сетке или в тело, третий удар "
                             "вниз. Играете до третьего удара и начинаете снова. 5 серий по 8 розыгрышей, потом "
                             "меняетесь с партнером.",
                      "minutes": 15},
                     ids, strength)]
    if ps - pl >= 0.2:
        ids = [r.id for r in long_ if r.winner == "them"]
        return [_ins("long-rallies", _of(wl, len(long_)), "длинных розыгрышей выигрываем: в затяжном обмене первыми ошибаемся мы",
                     detail + " В длинном обмене нам не хватает терпения или сил.",
                     {"name": "Обмен без ошибки",
                      "how": "Играете с партнером высоко-далеко и в середину без риска. Задача — 20 ударов подряд "
                             "без ошибки, потом 30. 5 серий, между сериями минута отдыха.",
                      "minutes": 10},
                     ids, strength)]
    return []


def _rule_serve(won, lost, rallies) -> list:
    out = []
    dec = won + lost
    ours = [r for r in dec if r.server == "us"]
    theirs = [r for r in dec if r.server == "them"]
    if len(ours) >= MIN_N:
        w = sum(r.winner == "us" for r in ours)
        if w / len(ours) <= 0.35:
            out.append(_ins(
                "serve", _of(w, len(ours)), "розыгрышей на своей подаче выигрываем",
                f"Подавали мы в {len(ours)} розыгрышах с известным победителем, выиграли {w}. "
                "Подача и следующий удар отдают инициативу сопернику.",
                {"name": "Короткая подача",
                 "how": "30 коротких подач в переднюю линию зоны приема: волан идет низко над лентой. Партнер на "
                        "приеме атакует все, что выше ленты. Считайте подачи, которые он не смог атаковать.",
                 "minutes": 10},
                [r.id for r in ours if r.winner == "them"], (0.45 - w / len(ours)) * np.sqrt(len(ours))))
    if len(theirs) >= MIN_N:
        w = sum(r.winner == "us" for r in theirs)
        if w / len(theirs) <= 0.35:
            out.append(_ins(
                "receive", _of(w, len(theirs)), "розыгрышей на подаче соперника выигрываем",
                f"Соперник подавал в {len(theirs)} розыгрышах с известным победителем, мы выиграли {w}. "
                "На приеме мы отдаем первый удар.",
                {"name": "Прием подачи",
                 "how": "Стойка у передней линии приема, ракетка поднята. Партнер подает то коротко, то высоко. "
                        "Короткую подачу атакуйте вниз к сетке, высокую — смэшем или ударом в середину. 5 серий по 10.",
                 "minutes": 10},
                [r.id for r in theirs if r.winner == "them"], (0.45 - w / len(theirs)) * np.sqrt(len(theirs))))
    return out


def _rule_formation(won, lost, rallies, formation, n_frames: int, fmt: str) -> list:
    if fmt != "doubles" or not formation or len(won) + len(lost) < MIN_N:
        return []
    fb, sbs = formation["front_back"], formation["side_by_side"]
    ids = [r.id for r in lost]
    if sbs >= 0.65:
        return [_ins("formation", f"{round(sbs * 100)}%", "времени в розыгрышах стоим рядом, а не один за другим",
                     f"По позициям пары в розыгрышах ({n_frames // 5} с, где видно обоих): «рядом» — когда "
                     "между нами больше поперек корта, чем вдоль. В атаке так никто не закрывает сетку.",
                     {"name": "Смена строя в атаке",
                      "how": "Третий игрок набрасывает: свеча, смэш, подставка. После своего удара сверху бьющий "
                             "остается сзади, партнер сразу выходит к сетке. После подъема волана расходитесь в "
                             "стороны. 5 серий по 8 розыгрышей.",
                      "minutes": 15},
                     ids, (sbs - 0.55) * 3)]
    if fb >= 0.8:
        return [_ins("formation", f"{round(fb * 100)}%", "времени в розыгрышах стоим один за другим",
                     f"По позициям пары в розыгрышах ({n_frames // 5} с, где видно обоих). Когда мы поднимаем волан, "
                     "один за другим открываются боковые зоны: в защите лучше встать рядом.",
                     {"name": "Защита рядом",
                      "how": "После своей свечи сразу встаете рядом, каждый закрывает свою половину. Третий игрок бьет "
                             "смэш в разные стороны, вы защищаетесь вдвоем. 5 серий по 10 ударов.",
                      "minutes": 12},
                     ids, (fb - 0.7) * 3)]
    return []


def build_insights(rallies: list[schemas.Rally], stats: Optional[schemas.Stats], fmt: str,
                   formation_frames: int = 0, limit: int = 5) -> list[schemas.Insight]:
    if not rallies or stats is None:
        return []
    won = [r for r in rallies if r.winner == "us"]
    lost = [r for r in rallies if r.winner == "them"]
    found = []
    for rule in (_rule_errors, _rule_zones, _rule_length, _rule_serve):
        found += rule(won, lost, rallies)
    found += _rule_formation(won, lost, rallies, stats.formation, formation_frames, fmt)
    found.sort(key=lambda x: -x[0])
    seen, out = set(), []
    for _, ins in found:
        if ins.key in seen:
            continue
        seen.add(ins.key)
        out.append(ins)
    return out[:limit]


# ---------------------------------------------------------------- сборка


def _coverage(cam: Any, duration: float) -> schemas.Coverage:
    skipped = list(cam.skipped()) if hasattr(cam, "skipped") else []
    skipped = [schemas.Skipped(t0=round(max(0.0, s.t0), 2), t1=round(min(duration, s.t1), 2), reason=s.reason)
               for s in skipped if min(duration, s.t1) > max(0.0, s.t0)]
    if hasattr(cam, "analyzed_s"):
        analyzed = float(cam.analyzed_s())
    else:
        analyzed = duration - sum(s.t1 - s.t0 for s in skipped)
    return schemas.Coverage(analyzed_s=round(min(max(analyzed, 0.0), duration), 1), total_s=round(duration, 2),
                            skipped=skipped)


def build_report(meta: ReportMeta | dict, rallies: Sequence[RallyRaw], tracks: Any, cam: Any,
                 setup: schemas.SetupIn) -> schemas.MatchReport:
    if isinstance(meta, dict):
        meta = ReportMeta(**meta)
    fmt = meta.format or setup.format
    ids = PLAYER_IDS["singles" if fmt == "singles" else "doubles"]
    names = {k: DEFAULT_NAMES[k] for k in ids}
    for src in (setup.names or {}, meta.names or {}):
        names.update({k: v for k, v in src.items() if k in ids and v})

    raws = sorted(rallies, key=lambda r: r.t0)
    ends = [_our_end(tracks, r.t0, r.t1) for r in raws]
    out = [_rally(i + 1, r, e > 0, ids) for i, (r, e) in enumerate(zip(raws, ends))]
    for r, g in zip(out, split_games(out, ends)):
        r.game = g
    games, approx, won = _scores(out)

    stats = _stats(out, tracks, ids, names, fmt) if out else None
    times = np.asarray(getattr(tracks, "times", []), float)
    n_form = 0
    if stats is not None and stats.formation is not None:
        pos = tracks.pos
        n_form = int((_rally_mask(times, out) & np.isfinite(pos["me"]).all(1) & np.isfinite(pos["partner"]).all(1)).sum())
    insights = build_insights(out, stats, fmt, n_form)

    return schemas.MatchReport(
        id=meta.id, title=meta.title, date=meta.date, format=fmt, status="ready", example=False,
        games=games, won=won, minutes=round(meta.duration / 60, 1) if meta.duration else None,
        video=meta.video, names=names, coverage=_coverage(cam, meta.duration),
        rallies=out, stats=stats, insights=insights, model_info=dict(meta.model_info),
        games_approx=approx,
    )
