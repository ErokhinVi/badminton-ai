"""Игроки: фильтр по корту, трекинг, команды по половинам, смена сторон, кто я и кто партнер."""
from __future__ import annotations

import numpy as np
import pytest

import court_scene as cs
from bai import schemas
from bai.pipeline import camera, court, tracking

FPS = 5.0


def _cam(Hm, dur):
    return camera.CameraTrack([camera.CameraSegment(0.0, dur, Hm, True, None, 1.0, dur / 2)])


class World:
    """Синтетический матч: траектории игроков на корте, рамки, позы и «цвет одежды»."""

    def __init__(self, dur=60.0, seed=0, Hm=None):
        self.H = cs.view_h() if Hm is None else Hm
        self.dur = dur
        self.times = np.arange(0, dur, 1 / FPS)
        self.rng = np.random.default_rng(seed)
        self.paths = {}  # имя -> функция t -> (x, y) или None (не видно)
        self.look = {}  # имя -> вектор внешности

    def add(self, name, fn, look):
        self.paths[name] = fn
        self.look[name] = np.asarray(look, float)

    def build(self):
        boxes, feats, owners = [], {}, []
        for t in self.times:
            fb = []
            for name, fn in self.paths.items():
                p = fn(t)
                if p is None:
                    continue
                b = cs.person_box(self.H, *p)
                if not (0 < (b[0] + b[2]) / 2 < 1 and 0 < b[3] < 1.2):
                    continue
                fb.append(b)
                owners.append((t, name))
                f = self.look[name] + self.rng.normal(0, 0.03, len(self.look[name]))
                feats[len(owners) - 1] = np.clip(f, 0, None)
            boxes.append(fb)
        self.owners = owners
        return cs.players_raw(self.times, boxes), feats

    def click(self, name, t):
        return tuple(cs.project(self.H, [self.paths[name](t)])[0] - [0, 0.1])

    def setup(self, me="A", partner="B", t=5.0, fmt="doubles"):
        corners = [tuple(p) for p in cs.project(self.H, court.SETUP_CORNERS)]
        return schemas.SetupIn(format=fmt, me=self.click(me, t), partner=self.click(partner, t) if partner else None,
                               court=corners)


def wobble(x0, y0, ax=0.6, ay=0.5, w=0.7, ph=0.0):
    return lambda t: (x0 + ax * np.sin(w * t + ph), y0 + ay * np.cos(0.8 * w * t + ph))


LOOK = {"A": [1, 0, 0, 0], "B": [0, 1, 0, 0], "C": [0, 0, 1, 0], "D": [0, 0, 0, 1]}


def _err(tr, pid, world, name, sel=slice(None), flip=None):
    est = tr.pos[pid][sel]
    truth = np.array([world.paths[name](t) or (np.nan, np.nan) for t in world.times[sel]], float)
    if flip is not None:
        f = flip[sel] < 0
        truth[f] = np.c_[13.4 - truth[f, 0], 6.1 - truth[f, 1]]
    ok = np.isfinite(est).all(1)
    seen = ok & np.isfinite(truth).all(1)
    # видно игрока у нас, а на самом деле его нет: это ошибка, считаем ее бесконечной
    e = np.where(seen, np.hypot(*(est - np.nan_to_num(truth)).T), np.where(ok, np.inf, 0.0))
    return e[ok], ok


def test_foot_point_prefers_ankles():
    box = np.array([0.4, 0.2, 0.5, 0.6])
    k = cs.skeleton(tuple(box))
    k[15:17, 1] = 0.5  # присел: лодыжки заметно выше низа рамки
    u, v = tracking.foot_point(box, k)
    # чуть ниже лодыжек (до пола), но не ниже рамки
    assert u == pytest.approx(0.45, abs=0.01) and 0.5 < v < 0.53
    k[15:17, 1] = 0.59
    assert tracking.foot_point(box, k)[1] == pytest.approx(0.6)
    k[15:17, 2] = 0.1
    u, v = tracking.foot_point(box, k)
    assert v == pytest.approx(0.6)


def test_tracks_four_players_and_ignores_people_off_court():
    w = World()
    w.add("A", wobble(2.0, 1.5), LOOK["A"])
    w.add("B", wobble(4.5, 4.5, ph=1.0), LOOK["B"])
    w.add("C", wobble(9.0, 1.8, ph=2.0), LOOK["C"])
    w.add("D", wobble(11.5, 4.2, ph=3.0), LOOK["D"])
    w.add("next_court", wobble(6.0, 9.5), [0.5, 0.5, 0, 0])  # соседний корт
    w.add("walker", lambda t: (-2.5, 1.0 + 0.1 * t), [0, 0, 0.5, 0.5])  # идет за задней линией
    raw, feats = w.build()
    tr = tracking.build_tracks(raw, _cam(w.H, w.dur), w.setup(), 5.0, "doubles", features=feats)
    assert set(tr.pos) == {"me", "partner", "opp1", "opp2"}
    assert tr.pos["me"].shape == (len(w.times), 2) and tr.img["me"].shape == (len(w.times), 17, 3)
    for pid, name in (("me", "A"), ("partner", "B")):
        e, ok = _err(tr, pid, w, name)
        assert ok.mean() > 0.95 and e.max() < 0.3, (pid, e.max())
    opp = sorted(tuple(np.nanmean(tr.pos[pid], 0)) for pid in ("opp1", "opp2"))
    assert np.allclose(opp, [(9.0, 1.8), (11.5, 4.2)], atol=0.3), opp
    assert np.all(tr.our_end == 1)
    for pid in tr.pos:
        y = tr.pos[pid][:, 1]
        assert np.nanmax(y) < 6.1 + 0.9 and np.nanmin(tr.pos[pid][:, 0]) > -0.9


def test_me_is_who_was_clicked():
    w = World()
    w.add("A", wobble(2.0, 1.5), LOOK["A"])
    w.add("B", wobble(4.5, 4.5, ph=1.0), LOOK["B"])
    w.add("C", wobble(9.0, 1.8, ph=2.0), LOOK["C"])
    w.add("D", wobble(11.5, 4.2, ph=3.0), LOOK["D"])
    raw, feats = w.build()
    tr = tracking.build_tracks(raw, _cam(w.H, w.dur), w.setup(me="B", partner=None), 5.0, "doubles", features=feats)
    e, ok = _err(tr, "me", w, "B")
    assert ok.mean() > 0.9 and e.max() < 0.3
    e, ok = _err(tr, "partner", w, "A")
    assert ok.mean() > 0.9 and e.max() < 0.3


def _switching_world(look=LOOK, seed=0):
    """0-30 с гейм 1, 30-40 с все переходят через сетку, 40-70 с гейм 2."""
    w = World(dur=70.0, seed=seed)

    def player(a, b):
        def fn(t):
            if t < 30:
                return wobble(*a)(t)
            if t < 40:
                return None  # уходят с корта и обходят сетку за кадром
            return wobble(*b)(t)
        return fn

    w.add("A", player((2.0, 1.5), (11.0, 4.5)), look["A"])
    w.add("B", player((4.5, 4.5, 0.6, 0.5, 0.7, 1.0), (8.5, 1.5, 0.6, 0.5, 0.7, 1.0)), look["B"])
    w.add("C", player((9.0, 1.8, 0.6, 0.5, 0.7, 2.0), (4.0, 4.4, 0.6, 0.5, 0.7, 2.0)), look["C"])
    w.add("D", player((11.5, 4.2, 0.6, 0.5, 0.7, 3.0), (2.0, 1.6, 0.6, 0.5, 0.7, 3.0)), look["D"])
    return w


def test_side_switch_between_games_flips_our_end():
    w = _switching_world()
    raw, feats = w.build()
    tr = tracking.build_tracks(raw, _cam(w.H, w.dur), w.setup(), 5.0, "doubles", features=feats)
    t = w.times
    assert np.all(tr.our_end[t < 29] == 1)
    assert np.all(tr.our_end[t > 41] == -1)
    # «мы» всегда на половине x < 6.7, координаты развернуты
    for pid in ("me", "partner"):
        assert np.nanmax(tr.pos[pid][:, 0]) < 6.7
    for pid in ("opp1", "opp2"):
        assert np.nanmin(tr.pos[pid][:, 0]) > 6.7
    e, ok = _err(tr, "me", w, "A", sel=t > 41, flip=tr.our_end)
    assert ok.mean() > 0.9 and e.max() < 0.3


def test_identity_is_nan_rather_than_wrong_when_looks_are_the_same():
    same = {"A": [1, 1, 0, 0], "B": [1, 1, 0, 0], "C": [0, 0, 1, 0], "D": [0, 0, 0, 1]}
    w = World(dur=40.0)
    # A и B пропадают на 3 с и возвращаются, поменявшись местами
    w.add("A", lambda t: (2.0, 1.5) if t < 20 else (None if t < 23 else (4.5, 4.5)), same["A"])
    w.add("B", lambda t: (4.5, 4.5) if t < 20 else (None if t < 23 else (2.0, 1.5)), same["B"])
    w.add("C", wobble(9.0, 1.8, ph=2.0), same["C"])
    w.add("D", wobble(11.5, 4.2, ph=3.0), same["D"])
    raw, feats = w.build()
    tr = tracking.build_tracks(raw, _cam(w.H, w.dur), w.setup(), 5.0, "doubles", features=feats)
    t = w.times
    e, ok = _err(tr, "me", w, "A")
    assert np.all(e < 0.3), "me ни разу не должен попасть на партнера"
    assert ok[t < 19].mean() > 0.95
    e, ok = _err(tr, "partner", w, "B")
    assert np.all(e < 0.3)


def test_singles_one_player_per_half():
    w = World()
    w.add("A", wobble(2.5, 3.0), LOOK["A"])
    w.add("C", wobble(10.5, 3.0, ph=2.0), LOOK["C"])
    raw, feats = w.build()
    tr = tracking.build_tracks(raw, _cam(w.H, w.dur), w.setup(partner=None, fmt="singles"), 5.0, "singles",
                               features=feats)
    assert set(tr.pos) == {"me", "opp1"}
    e, ok = _err(tr, "me", w, "A")
    assert ok.mean() > 0.95 and e.max() < 0.3


def test_no_camera_means_nan():
    w = World(dur=20.0)
    w.add("A", wobble(2.0, 1.5), LOOK["A"])
    w.add("C", wobble(9.0, 1.8, ph=2.0), LOOK["C"])
    raw, feats = w.build()
    cam = camera.CameraTrack([camera.CameraSegment(0.0, 10.0, w.H, True, None, 1.0, 5.0),
                              camera.CameraSegment(10.0, 20.0, None, False, "camera_moved", 0.0, 15.0)])
    tr = tracking.build_tracks(raw, cam, w.setup(partner=None, fmt="singles"), 5.0, "singles", features=feats)
    t = w.times
    assert np.isnan(tr.pos["me"][t > 10.5]).all()
    assert np.isfinite(tr.pos["me"][t < 9.5]).all()


def test_torso_feature_sees_shirt_colour():
    img = np.zeros((540, 960, 3), np.uint8)
    img[:] = (150, 40, 45)
    box = (0.40, 0.30, 0.46, 0.80)
    k = cs.skeleton(box)
    x1, y1 = int(0.40 * 960), int(0.30 * 540)
    x2, y2 = int(0.46 * 960), int(0.80 * 540)
    red = img.copy()
    red[y1:y2, x1:x2] = (200, 30, 30)
    white = img.copy()
    white[y1:y2, x1:x2] = (230, 230, 230)
    fr, fw = tracking.torso_feature(red, k), tracking.torso_feature(white, k)
    fr2 = tracking.torso_feature(red, k)
    assert fr is not None and fw is not None
    assert np.linalg.norm(fr - fr2) < 1e-6
    assert np.linalg.norm(fr - fw) > 0.5
