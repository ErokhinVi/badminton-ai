"""Regenerate the public example using only the licensed doubles clip."""

import json
from pathlib import Path

from .analysis import analyze, calibrate, summarize
from .media import duration

PUBLIC = Path(__file__).resolve().parents[1] / "web/public"


def review_example(report):
    """Editorial decisions for this licensed sample only, not a general scoring rule.

    The same player serves from alternating boxes at 0.43, 17.90 and
    34.73 s. Both intervals between rallies are continuous. We know the
    serving pair won those two points, but not the score before the clip.
    """
    report.pop("advice", None)
    report.pop("scoreTeam", None)
    report.update(me=3, mate=2)
    for row in report["rallies"]:
        row.pop("estimate", None)
        row.pop("review", None)
        row.update(serve=None, mine=None, win=None, game=1)
    examples = [
        (
            3.8,
            True,
            dict(
                skill="attack",
                mode="shot",
                positive=True,
                title="Подготовка к удару сверху",
                fact="Вы отошли в глубину и подняли ракетку. У ближней боковой линии есть место.",
                action="Из этой стойки попробуйте сыграть по диагонали в отмеченную зону.",
                drill="Попросите напарника поднять волан в задний угол. Чередуйте прямой удар и диагональ из одной стойки.",
                shuttle=[0.701, 0.153],
                **{"from": [0.701, 0.153]},
                # A suggested destination, not an observed landing. Project
                # (0.14, 0.28) on the far side through the 3.8 s floor map.
                to=[0.142, 0.662],
                via=[0.43, 0.14],
            ),
        ),
        (
            # A step drill is useful even though the pair won the rally.
            21.2,
            True,
            dict(
                skill="step",
                mode="step",
                title="Первый шаг к сетке",
                fact="Вы с напарником остались в глубине корта.",
                action="В момент удара соперницы сделайте разножку. На короткий ответ шагните к сетке, держа ракетку перед собой.",
                drill="Пусть напарник чередует короткие удары и подъёмы к задней линии. Сделайте первый шаг, как только увидите, куда летит волан.",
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
                "reason": "unclear",
                "cue": dict(time=time, player=3, **cue),
            },
        )
        row["estimate"] = {"win": won, "serve": True, "server": 3, "game": 1, "source": "review"}
    # There is no subsequent serve to confirm the third outcome.
    # Keep this rally in the server filter and out of the score.
    last = next((r for r in report["rallies"] if r["start"] <= 34.733 < r["end"]), None)
    if last is not None and "review" not in last:
        last.update(serve=True, mine=True)
        last["estimate"] = {"win": None, "serve": True, "server": 3, "game": 1, "source": "review"}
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
