"""Regenerate the public example using only the licensed doubles clip."""

import json
from pathlib import Path

from .analysis import analyze, calibrate
from .coach import suggest
from .media import duration

PUBLIC = Path(__file__).resolve().parents[1] / "web/public"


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
        "me": 2,
        "mate": 3,
        "opponents": [],
    }
    report = analyze(str(source), config, lambda *args: None)
    report["advice"] = suggest(report)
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
    print(report["summary"], report["events"], report["advice"])


if __name__ == "__main__":
    main()
