"""Живые тексты выводов через Claude: подмена клиента, без сети."""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api_helpers import SETUP_BODY, login, make_settings, upload, wait_for


def _report(insights):
    from bai.schemas import MatchReport

    return MatchReport.model_validate({
        "id": "m", "title": "t", "date": "2026-12-01", "format": "doubles", "status": "ready",
        "names": {"me": "Я"}, "insights": insights,
    })


INS = [
    {"key": "net-errors", "value": "9 из 21", "text": "Вы часто проигрываете очко ошибкой в сетку.",
     "detail": "Считали розыгрыши, где волан после нашего удара остался у сетки.", "drill": {"name": "Сетка", "how": "...", "minutes": 10},
     "rally_ids": [3, 7]},
    {"key": "back-court", "value": "6 из 12", "text": "Задняя линия проседает.", "detail": "Падения в задней трети."},
]


class FakeClient:
    def __init__(self, payload=None, stop_reason="end_turn", error=None):
        self.calls = []
        self.payload, self.stop_reason, self.error = payload, stop_reason, error
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))

    def _create(self, **kw):
        self.calls.append(kw)
        if self.error:
            raise self.error
        text = json.dumps(self.payload, ensure_ascii=False)
        return SimpleNamespace(stop_reason=self.stop_reason, content=[SimpleNamespace(type="text", text=text)])


def test_rewrites_text_and_detail_only():
    from bai.advice_llm import rewrite_insights

    fake = FakeClient({"items": [
        {"key": "net-errors", "text": "9 очков из 21 ушли в сетку: это ваша главная дыра.", "detail": "Смотрели, где волан остался после вашего удара."},
        {"key": "back-court", "text": "Сзади вы не успеваете.", "detail": "Волан падал в задней трети."},
    ]})
    rep = rewrite_insights(_report(INS), client=fake, model="claude-opus-5-5")
    a, b = rep.insights
    assert a.text.startswith("9 очков из 21")
    assert a.value == "9 из 21" and a.key == "net-errors" and a.drill["name"] == "Сетка" and a.rally_ids == [3, 7]
    assert b.text == "Сзади вы не успеваете."
    assert rep.model_info["advice"] == "claude-opus-5-5"
    kw = fake.calls[0]
    assert kw["model"] == "claude-opus-5-5"
    assert kw["output_config"]["format"]["type"] == "json_schema"
    assert kw["fallbacks"] == "default" and "server-side-fallback-2026-07-01" in kw["betas"]
    sent = kw["messages"][0]["content"]
    assert "9 из 21" in sent and "Вы часто проигрываете" in sent


def test_invented_numbers_keep_original_item():
    from bai.advice_llm import rewrite_insights

    fake = FakeClient({"items": [
        {"key": "net-errors", "text": "Целых 15 ошибок в сетку!", "detail": "..."},
        {"key": "back-court", "text": "Сзади тяжело.", "detail": "Волан падал далеко."},
    ]})
    rep = rewrite_insights(_report(INS), client=fake, model="m")
    assert rep.insights[0].text == INS[0]["text"]
    assert rep.insights[1].text == "Сзади тяжело."


def test_refusal_keeps_original():
    from bai.advice_llm import rewrite_insights_safe

    fake = FakeClient({"items": []}, stop_reason="refusal")
    rep = rewrite_insights_safe(_report(INS), model="m", client=fake)
    assert [i.text for i in rep.insights] == [i["text"] for i in INS]


def test_api_error_keeps_original():
    from bai.advice_llm import rewrite_insights_safe

    rep = rewrite_insights_safe(_report(INS), model="m", client=FakeClient(error=RuntimeError("network down")))
    assert [i.text for i in rep.insights] == [i["text"] for i in INS]
    assert "advice" not in rep.model_info


def test_no_insights_no_request():
    from bai.advice_llm import rewrite_insights_safe

    fake = FakeClient({"items": []})
    rewrite_insights_safe(_report([]), model="m", client=fake)
    assert fake.calls == []


@pytest.mark.parametrize("flag,rewritten", [("1", True), ("0", False)])
def test_worker_uses_llm_only_when_enabled(tmp_path, tiny_video, monkeypatch, flag, rewritten):
    from bai import advice_llm
    from bai.api import create_app

    fake = FakeClient({"items": [{"key": "net-errors", "text": "Живой текст про 9 из 21.", "detail": "Подробно."},
                                 {"key": "back-court", "text": "Сзади тяжело.", "detail": "Подробно."}]})
    monkeypatch.setattr(advice_llm, "make_client", lambda: fake)

    def analyze(*a, **k):
        return _report(INS)

    s = make_settings(tmp_path, BAI_LLM_ADVICE=flag)
    app = create_app(s, start_worker=False, analyze=analyze)
    with TestClient(app) as c:
        login(c)
        m = upload(c, tiny_video).json()
        wait_for(c, m["id"], {"needs_setup"})
        c.post(f"/api/matches/{m['id']}/setup", json=SETUP_BODY)
        app.state.worker.run_once()
        got = c.get(f"/api/matches/{m['id']}").json()
    assert got["status"] == "ready"
    assert (got["insights"][0]["text"] == "Живой текст про 9 из 21.") is rewritten
    assert bool(fake.calls) is rewritten
