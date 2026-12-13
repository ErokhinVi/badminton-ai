import json
import os
from pathlib import Path

import pytest

from server import coach


def _report():
    return {
        "rallies": [{"start": t, "end": t + n, "win": None} for t, n in [(0, 2), (4, 6), (15, 8.7)]],
        "me": 0,
        "mate": 1,
        "players": sorted(
            [t - offset, *row]
            for offset in (0, 0.12, 0.24)
            for t, *row in [
                [1.9, 0, 0.2, 0.3, 0.2, 0.1, 0.9],
                [1.9, 1, 0.6, 0.4, 0.7, 0.1, 0.9],
                [9.9, 0, 0.3, 0.4, 0.3, 0.38, 0.9],
                [9.9, 1, 0.4, 0.5, 0.3, 0.1, 0.9],
                [23.6, 0, 0.2, 0.3, 0.25, 0.25, 0.9],
                [23.6, 1, 0.6, 0.4, 0.25, 0.05, 0.9],
            ]
        ),
    }


def _demo():
    return json.loads((Path(__file__).parents[1] / "web/public/analysis.json").read_text(encoding="utf-8"))[
        "report"
    ]


def _missing():
    raise FileNotFoundError


def test_missing_local_model_keeps_measured_facts_without_network(monkeypatch):
    monkeypatch.setattr(coach, "_model", _missing)
    monkeypatch.setattr(coach, "urlopen", lambda *a, **k: pytest.fail("unexpected download"))
    report = _report()
    assert all(r["win"] is None for r in report["rallies"])
    result = coach.suggest(report)
    assert result["source"] == "rules"
    assert [item["ids"] for item in result["items"]] == [[0], [1, 2], [2]]
    rear, pair, duration = result["items"]
    assert "1 из 3" in rear["fact"] and "задней трети" in rear["fact"]
    assert "2 из 3" in pair["fact"] and "друг за другом" in pair["fact"]
    assert "8,7 с" in duration["fact"]
    assert "выигр" not in str(result) and "проигр" not in str(result)


def test_no_rallies_no_advice(monkeypatch):
    monkeypatch.setattr(coach, "_model", lambda: pytest.fail("model should not load"))
    assert coach.suggest({"rallies": []}) == {"source": "rules", "items": []}


def test_only_measured_endings_on_both_sides_and_current_boundaries(monkeypatch):
    monkeypatch.setattr(coach, "_model", _missing)
    report = {
        "rallies": [{"start": i, "end": i + 1} for i in range(4)],
        "me": 1,
        "summary": {"ends": [2, 2, 2, 2]},
        "players": [
            [0.8, 1, 0.2, 0.3, 0.3, 0.05, 0.9],
            [1.9, 1, 0.2, 0.3, 0.3, 0.95, 0.9],
            [2.1, 1, 0.2, 0.3, 0.3, 0.95, 0.9],
            [2.9, 1, 0.2, 0.3, None, None, 0.9],
            [3.8, 0, 0.2, 0.3, 0.3, 0.05, 0.9],
        ],
    }
    results = coach.suggest(report)["items"]
    assert [item["ids"] for item in results] == [[0, 1], [0, 1, 2, 3]]
    assert "2 из 2" in results[0]["fact"]
    report["rallies"] = [{"start": 2, "end": 2.2}]
    report["players"][2][5] = 0.45
    result = coach.suggest(report)["items"][0]
    assert "передней трети" in result["fact"] and result["ids"] == [0]


def test_model_only_selects_fixed_drills_and_receives_no_user_text(monkeypatch):
    report = _report()
    report["title"] = "PRIVATE"
    report["rallies"][0]["comment"] = "PRIVATE"
    received = []

    def select(key, fact):
        received.append((key, fact))
        return 1

    monkeypatch.setattr(coach, "_choose", select)
    result = coach.suggest(report)
    assert result["source"] == "Qwen3-0.6B" and "PRIVATE" not in str(received)
    for (key, fact), item in zip(received, result["items"], strict=True):
        assert item["exercise"] == coach.DRILLS[key].options[1]
        assert item["fact"] == fact


@pytest.mark.skipif(os.getenv("BADMINTON_TEST_COACH") != "1", reason="Uses local Qwen3 weights")
def test_local_qwen_offline(monkeypatch):
    monkeypatch.setattr(coach, "urlopen", lambda *a, **k: pytest.fail("unexpected download"))
    report = _demo()
    actual = coach.suggest(report)
    assert actual["source"] == coach.MODEL
    assert len(actual["items"]) == 3
    assert actual["items"][-1]["ids"] == [
        max(
            range(len(report["rallies"])),
            key=lambda i: report["rallies"][i]["end"] - report["rallies"][i]["start"],
        )
    ]
    assert coach._choose("side", "В этом розыгрыше вы чаще стояли бок о бок.") in (0, 1)
    assert coach._choose("net", "Последняя отметка у сетки.") in (0, 1)
