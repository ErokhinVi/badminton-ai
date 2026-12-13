"""Regenerate the public example using only the licensed doubles clip."""

import json
from pathlib import Path

from .analysis import analyze, calibrate, summarize
from .media import duration

PUBLIC = Path(__file__).resolve().parents[1] / "web/public"


def review_example(report):
    """The public sample is an edit. A serve after a cut cannot score the previous rally."""
    report.pop("advice", None)
    report.pop("scoreTeam", None)
    report.update(me=3, mate=2)
    for row in report["rallies"]:
        row.pop("estimate", None)
        row.update(serve=None, mine=None, win=None, game=1)
    examples = [
        (
            3.8,
            None,
            dict(
                skill="attack",
                mode="shot",
                positive=True,
                title="Удар в свободный угол",
                fact="Соперники встали друг за другом. У дальней боковой открыто место.",
                action="Покажите прямой удар и сыграйте по диагонали в свободную часть корта.",
                drill="Попросите напарника поднять волан в задний угол. Чередуйте прямой удар и диагональ из одной стойки.",
                shuttle=[0.701, 0.153],
                **{"from": [0.701, 0.153]},
                to=[0.339, 0.438],
                via=[0.51, 0.14],
            ),
        ),
        (
            21.2,
            False,
            dict(
                skill="step",
                mode="step",
                title="Первый шаг к сетке",
                fact="После удара сверху вы остались сзади. Короткий ответ упал перед вами.",
                action="На касании соперницы сделайте разножку и сразу оттолкнитесь вперед. Ракетку держите перед собой.",
                drill="Попросите напарника чередовать короткий ответ и подъем. Начинайте первый шаг на выходе волана с ракетки.",
                shuttle=[0.185, 0.366],
                **{"from": [0.61, 0.699]},
                to=[0.491, 0.678],
            ),
        ),
    ]
    for time, won, cue in examples:
        row = next(row for row in report["rallies"] if row["start"] <= time < row["end"])
        row.update(
            win=won,
            serve=True,
            mine=True,
            review={
                "side": [2, 3],
                "outcome": won,
                "player": 3,
                "reason": "winner" if won is False else "unclear",
                "cue": dict(time=time, player=3, **cue),
            },
        )
        row["estimate"] = {"win": won, "serve": True, "server": 3, "game": 1, "source": "review"}
    report["summary"] = summarize(report)


def main():
    source = PUBLIC / "doubles.mp4"
    detected = calibrate(str(source), lambda *_: None)
    if not detected or len(detected["players"]) != 4:
        raise RuntimeError("The public clip must resolve to a doubles match")
    # Use the same calibration as a new upload. The two near players are
    # selected only to demonstrate partner statistics without a sign-in.
    config = {
        **detected,
        "automatic": True,
        "title": "Парная игра",
        "date": "2023-07-30",
        "me": 3,
        "mate": 2,
        "opponents": [],
    }
    report = analyze(str(source), config, lambda *args: None)
    review_example(report)
    example = {
        "id": "sample",
        "duration": duration(source),
        "title": config["title"],
        "date": config["date"],
        "status": "ready",
        "stage": "",
        "progress": 1,
        "config": config,
        "report": report,
        "summary": report["summary"],
    }
    (PUBLIC / "analysis.json").write_text(
        json.dumps(example, allow_nan=False, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    print(report["summary"], report["events"])


if __name__ == "__main__":
    main()
