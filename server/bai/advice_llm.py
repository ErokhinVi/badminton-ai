"""Необязательный шаг: переписать тексты выводов отчета живым языком через Claude.

Включается BAI_LLM_ADVICE=1 (по умолчанию выключено). Ключ: ANTHROPIC_API_KEY или профиль `ant auth login`.
Один запрос на матч, ответ — короткий JSON по схеме. Цифры и факты не меняются: если модель добавила число,
которого не было в исходном выводе, этот вывод остается как был. Любая ошибка = исходные тексты.
"""
from __future__ import annotations

import json
import logging
import re

from .schemas import MatchReport

log = logging.getLogger("bai.advice_llm")

SYSTEM = """Ты помогаешь любителям бадминтона понять разбор их матча.
Тебе дают выводы, которые программа посчитала по видео: key, value (цифра-доказательство), text (вывод), detail (как считали).
Перепиши text и detail живым разговорным русским языком, на «вы», коротко и по делу, без канцелярита и без восклицаний.
text: одна фраза до 120 знаков. detail: одна-две фразы до 220 знаков.
Нельзя менять смысл, придумывать новые факты, причины или цифры. Можно использовать только числа из исходного вывода.
Верни каждый вывод с тем же key."""

SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "key": {"type": "string"},
                    "text": {"type": "string"},
                    "detail": {"type": "string"},
                },
                "required": ["key", "text", "detail"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["items"],
    "additionalProperties": False,
}

NUM_RE = re.compile(r"\d+(?:[.,]\d+)?")


def make_client():
    import anthropic

    return anthropic.Anthropic(timeout=120.0)


def _numbers(*texts: str) -> set[str]:
    return {n.replace(",", ".") for t in texts for n in NUM_RE.findall(t or "")}


def rewrite_insights(report: MatchReport, *, client, model: str) -> MatchReport:
    if not report.insights:
        return report
    payload = [{"key": i.key, "value": i.value, "text": i.text, "detail": i.detail} for i in report.insights]
    resp = client.beta.messages.create(
        model=model,
        max_tokens=8000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}},
        system=SYSTEM,
        messages=[{"role": "user", "content": json.dumps(payload, ensure_ascii=False)}],
    )
    if resp.stop_reason != "end_turn":
        raise RuntimeError(f"модель не дописала ответ: stop_reason={resp.stop_reason}")
    text = next(b.text for b in resp.content if b.type == "text")
    by_key = {it["key"]: it for it in json.loads(text)["items"]}
    out = []
    changed = 0
    for ins in report.insights:
        it = by_key.get(ins.key)
        new_text = (it or {}).get("text", "").strip()
        new_detail = (it or {}).get("detail", "").strip()
        allowed = _numbers(ins.value, ins.text, ins.detail)
        if it and new_text and new_detail and _numbers(new_text, new_detail) <= allowed:
            out.append(ins.model_copy(update={"text": new_text, "detail": new_detail}))
            changed += 1
        else:
            out.append(ins)
    log.info("переписали выводов: %d из %d", changed, len(out))
    return report.model_copy(update={"insights": out, "model_info": {**report.model_info, "advice": model}})


def rewrite_insights_safe(report: MatchReport, *, model: str, client=None) -> MatchReport:
    if not report.insights:
        return report
    try:
        return rewrite_insights(report, client=client or make_client(), model=model)
    except Exception as e:  # noqa: BLE001
        log.warning("выводы оставили как есть: %s", e)
        return report
