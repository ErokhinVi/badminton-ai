"""Switching the optional pass must not change stored or cached analyses."""

import hashlib
from pathlib import Path

import pytest

from server import analysis, jobs, players, scoring, shuttle, singles, vision
from server.player_model import calibration
from server.screen_scores import ScreenScores
from server.test_rival_flights import choose, hall
from server.test_singles import pair, rally


def test_cache_key_is_separate_but_the_recording_identity_does_not_change(monkeypatch, tmp_path):
    clip = tmp_path / "clip"
    clip.write_bytes(b"identical frames")
    digest = hashlib.sha256(clip.read_bytes())

    def key():
        return jobs.fingerprint(clip, lambda *args: None)

    monkeypatch.delenv("BADMINTON_EXPERIMENTAL_VISION", raising=False)
    baseline = key()
    assert baseline == (digest.hexdigest(), hashlib.sha256(b"court-v19" + digest.digest()).hexdigest())
    monkeypatch.setenv("BADMINTON_EXPERIMENTAL_VISION", "1")
    alt = key()
    assert baseline[0] == alt[0] and baseline[1] != alt[1]
    monkeypatch.setenv("BADMINTON_EXPERIMENTAL_VISION", "0")
    assert key() == baseline


@pytest.mark.parametrize("enabled", [False, True])
def test_only_new_opted_in_analyses_read_the_scoreboard(monkeypatch, enabled):
    monkeypatch.setenv("BADMINTON_EXPERIMENTAL_VISION", str(int(enabled)))
    seen = []

    def track(*args, screen, **kwargs):
        seen.append(screen)
        return []

    monkeypatch.setattr(players, "track", track)
    monkeypatch.setattr(shuttle, "track", lambda *a, **k: [])
    monkeypatch.setattr(analysis, "peaks", lambda path: [])
    source = str(Path(__file__).parents[1] / "web/public/doubles.mp4")
    config = {"players": [[0.4, 0.2], [0.6, 0.7]], "at": 0, "corners": [], "me": None}
    report = analysis.analyze(source, config, lambda *args: None)
    assert len(seen) == 1
    assert isinstance(seen[0], ScreenScores) is enabled
    assert report.get("visionProfile") == (vision.PROFILE if enabled else None)
    assert "displayScores" not in report


def test_old_reports_keep_their_serve_logic_after_an_opt_in(monkeypatch):
    monkeypatch.setenv("BADMINTON_EXPERIMENTAL_VISION", "1")
    calls = []
    monkeypatch.setattr(singles, "stances", lambda people: calls.append(len(people)) or [])
    people = [p for i in range(25) for p in pair(i / 10)]
    report = {"players": people, "me": 0, "rallies": [rally(1)]}
    scoring.infer(report)
    assert calls == []
    monkeypatch.delenv("BADMINTON_EXPERIMENTAL_VISION")
    scoring.infer(dict(report, visionProfile=vision.PROFILE))
    assert calls == [len(people)]


def test_default_does_not_search_empty_frames_or_discard_competing_flights(monkeypatch):
    monkeypatch.delenv("BADMINTON_EXPERIMENTAL_VISION", raising=False)
    samples = []
    assert calibration._view(3, None, [], samples=samples) is None
    assert samples == []
    record = hall()
    assert choose(record)[0] == {p.x for p in record[-1]}
