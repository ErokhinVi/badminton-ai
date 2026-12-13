"""Строки базы → модели контракта (schemas.py): MatchSummary, MatchReport, SetupFrame."""
from __future__ import annotations

import datetime as dt
import secrets
from typing import Any

from .config import Settings
from .schemas import MatchReport, MatchSummary, SetupFrame, VideoMeta

ACTIVE = ("uploading", "queued", "processing")

MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"]

DEFAULT_NAMES = {
    "doubles": {"me": "Я", "partner": "Партнер", "opp1": "Соперник 1", "opp2": "Соперник 2"},
    "singles": {"me": "Я", "opp1": "Соперник"},
}


def new_match_id() -> str:
    return secrets.token_urlsafe(9).replace("-", "x").replace("_", "y")


def today() -> str:
    return dt.date.today().isoformat()


def default_title(date: str) -> str:
    d = dt.date.fromisoformat(date)
    return f"Матч {d.day} {MONTHS[d.month - 1]}"


def media_url(s: Settings, match_id: str, name: str) -> str:
    return f"{s.public_url}/media/{match_id}/{name}"


def summary_from_report(report: MatchReport) -> dict[str, Any]:
    return {"games": [list(g) for g in report.games], "won": report.won, "minutes": report.minutes}


def names_of(row: dict) -> dict[str, str]:
    names = dict(DEFAULT_NAMES.get(row.get("format") or "doubles", DEFAULT_NAMES["doubles"]))
    rep = row.get("report") or {}
    if row.get("status") == "ready":
        names.update({k: v for k, v in (rep.get("names") or {}).items() if v})
    names.update({k: v for k, v in (row.get("names") or {}).items() if v})
    return names


def to_summary(s: Settings, row: dict) -> MatchSummary:
    status = row["status"]
    summ = row.get("summary") or {}
    active = status in ACTIVE
    return MatchSummary(
        id=row["id"],
        title=row["title"],
        date=row["date"],
        format=row.get("format") or "doubles",
        status=status,
        example=bool(row.get("example")),
        progress=row.get("progress") if active else None,
        stage=row.get("stage") if active else None,
        error=row.get("error") if status == "failed" else None,
        poster=media_url(s, row["id"], "poster.jpg") if row.get("poster_path") else None,
        games=[tuple(g) for g in summ.get("games") or []],
        won=summ.get("won"),
        minutes=summ.get("minutes"),
    )


def video_of(s: Settings, row: dict) -> VideoMeta | None:
    meta = row.get("video_meta")
    if not meta or not row.get("video_path"):
        return None
    return VideoMeta(
        url=media_url(s, row["id"], "video.mp4"),
        poster=media_url(s, row["id"], "poster.jpg"),
        width=meta["width"], height=meta["height"], duration=meta["duration"], fps=meta["fps"],
    )


def to_report(s: Settings, row: dict) -> MatchReport:
    base = to_summary(s, row).model_dump()
    extra = {"names": names_of(row), "video": video_of(s, row)}
    if row["status"] == "ready" and row.get("report"):
        rep = dict(row["report"])
        rep.update(base)
        rep.update(extra)
        return MatchReport.model_validate(rep)
    return MatchReport.model_validate({**base, **extra})


def setup_frame_of(s: Settings, row: dict) -> SetupFrame:
    sf = dict(row["setup_frame"])
    sf["frame_url"] = media_url(s, row["id"], "setup.jpg")
    return SetupFrame.model_validate(sf)
