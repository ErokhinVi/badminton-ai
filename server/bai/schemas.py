"""Контракт данных между пайплайном, API и фронтом.

Единственный источник правды. Типы фронта (web/src/lib/types.ts) повторяют этот файл.

Координаты корта, метры: [x, y].
  x вдоль корта: 0 = наша задняя линия, 6.7 = сетка, 13.4 = задняя линия соперников.
  y поперек: 0 = левая боковая линия, если стоять на нашей половине лицом к сетке, 6.1 = правая.
  Пайплайн сам переворачивает координаты, когда команды меняются сторонами,
  поэтому «мы» в отчете всегда на половине x < 6.7.
Координаты кадра: [u, v] в долях ширины и высоты видео (0..1), начало в левом верхнем углу.
Время: секунды от начала исходного видео.
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

PlayerId = Literal["me", "partner", "opp1", "opp2"]
Side = Literal["us", "them"]
Format = Literal["doubles", "singles"]
Status = Literal["uploading", "needs_setup", "queued", "processing", "ready", "failed"]
EndKind = Literal["in", "out", "net", "fault", "unknown"]
Pt = tuple[float, float]


class VideoMeta(BaseModel):
    url: str  # H.264 mp4 для браузера
    poster: str
    width: int
    height: int
    duration: float
    fps: float


class Skipped(BaseModel):
    t0: float
    t1: float
    reason: Literal["rotated", "camera_moved", "no_court", "blocked"]


class Coverage(BaseModel):
    analyzed_s: float
    total_s: float
    skipped: list[Skipped] = []


class Shot(BaseModel):
    t: float
    hitter: Optional[PlayerId] = None  # None, если не уверены, кто бил
    side: Side
    at: Optional[Pt] = None  # где игрок встретил волан, координаты корта


class TrackPoint(BaseModel):
    t: float
    u: float
    v: float


class Rally(BaseModel):
    id: int  # номер в матче, с 1
    t0: float  # начало (подача)
    t1: float  # волан упал или розыгрыш остановлен
    game: int  # 1, 2, 3
    score_before: Optional[tuple[int, int]] = None  # [мы, они], примерный
    # True: раньше в этом гейме были розыгрыши, где не видно, кто выиграл, поэтому счет приблизительный
    score_approx: bool = False
    server: Optional[Side] = None
    winner: Optional[Side] = None
    end_kind: EndKind = "unknown"
    landing: Optional[Pt] = None  # где волан упал, координаты корта; только если видели падение
    shots: list[Shot] = []
    # Полет волана в кадре: только надежные точки. Разрыв > 2 кадров = новый отрезок.
    # Фронт рисует каждый отрезок отдельно и никогда не соединяет отрезки.
    track: list[list[TrackPoint]] = []
    confidence: float = Field(ge=0, le=1)  # насколько уверены в победителе и концовке


class ZoneGrid(BaseModel):
    """Сетка зон половины корта: rows по глубине (0 = у сетки, 2 = у задней линии), cols слева направо."""

    rows: int = 3
    cols: int = 3
    counts: list[list[int]]
    total: int


class PlayerStats(BaseModel):
    id: PlayerId
    name: str
    shots: int
    winners: int
    errors: int
    distance_m: float
    heat: ZoneGrid  # где игрок стоял, по своей половине


class Stats(BaseModel):
    points_won: int
    points_lost: int
    by_end: dict[str, int]  # our_winner, their_error_net, their_error_out, their_fault, their_winner,
    #                         our_error_net, our_error_out, our_fault, unknown (fault: подача мимо или волан не перелетел)
    rally_len_hist: list[tuple[str, int, int]]  # [подпись группы, выиграли, проиграли], группы по числу ударов
    serve: dict[str, int]  # our_serves, won_on_our_serve, their_serves, won_on_their_serve
    lost_zones: ZoneGrid  # куда падал волан на нашей половине в проигранных розыгрышах (только end_kind == in)
    won_zones: ZoneGrid  # куда падал волан на их половине в выигранных
    formation: Optional[dict[str, float]] = None  # пара: front_back, side_by_side в долях 0..1
    players: list[PlayerStats] = []


class Insight(BaseModel):
    key: str  # стабильный ключ правила, например back-court, net-errors
    value: str  # цифра-доказательство, например «9 из 21»
    text: str  # вывод одной фразой
    detail: str  # почему так считаем
    drill: Optional[dict] = None  # {"name", "how", "minutes"}
    rally_ids: list[int] = []


class MatchSummary(BaseModel):
    id: str
    title: str
    date: str  # ISO дата игры
    format: Format
    status: Status
    example: bool = False
    progress: Optional[float] = None  # 0..1 при processing
    stage: Optional[str] = None  # человеческое название текущего шага
    error: Optional[str] = None
    poster: Optional[str] = None
    games: list[tuple[int, int]] = []
    won: Optional[bool] = None
    minutes: Optional[float] = None


class DemoWindow(BaseModel):
    """Отчет примера для статического демо: видео в нем только отрывок матча.

    Времена розыгрышей в таком отчете считаются от начала отрывка, розыгрыши вне отрывка убраны;
    статистика, счет и выводы посчитаны по всему матчу.
    """

    start: float  # где отрывок начинается в полном видео, с
    duration: float  # длина отрывка, с
    rallies_total: int  # розыгрышей во всем матче
    note: str  # подпись для людей


class MatchReport(MatchSummary):
    video: Optional[VideoMeta] = None
    names: dict[PlayerId, str]
    coverage: Optional[Coverage] = None
    rallies: list[Rally] = []
    stats: Optional[Stats] = None
    insights: list[Insight] = []  # первые 3 показываются наверху отчета
    model_info: dict[str, str] = {}
    games_approx: bool = False  # счет геймов приблизительный: не во всех розыгрышах видно, кто выиграл
    demo_window: Optional[DemoWindow] = None  # только в статическом демо: видео — отрывок матча


class SetupPerson(BaseModel):
    box: tuple[float, float, float, float]  # u1 v1 u2 v2
    foot: Pt  # точка между стоп, координаты кадра


class SetupFrame(BaseModel):
    """Что фронт показывает на шаге «Кто есть кто»."""

    frame_url: str
    t: float
    width: int
    height: int
    people: list[SetupPerson]
    # 4 угла корта в кадре (порядок как SetupIn.court), если нашли сами. Могут быть далеко за кадром и даже
    # «за камерой»: тогда это проекция через бесконечность, но гомография по этим 4 точкам все равно та же.
    court_guess: Optional[list[Pt]] = None


class CourtPoint(BaseModel):
    """Известная точка корта и где она на кадре настройки."""

    court: Pt  # метры в координатах корта (см. начало файла); «наша» половина та, где стоит me на этом кадре
    img: Pt  # доли кадра; может быть немного за краем (-0.5..1.5)


class SetupIn(BaseModel):
    format: Format
    me: Pt  # куда пользователь нажал на себя, координаты кадра
    partner: Optional[Pt] = None
    # Корт задается одним из двух способов; если есть court_points, court не используется.
    # court_points: 4 и больше известных точек корта (углы, стойки сетки, концы линий подачи...); среди них
    # должны быть 4 точки, из которых никакие три не на одной прямой. Подходит для любой камеры, в том числе сбоку у сетки,
    # когда угол корта за камерой и 4 угла на кадре не поставить. Сервер проверяет точки и пишет понятную ошибку.
    court_points: Optional[list[CourtPoint]] = Field(default=None, max_length=40)
    # court (старый способ): 4 угла корта в кадре в порядке: наш левый задний угол, наш правый задний,
    # их правый задний, их левый задний (считая «наш» ту половину, где стоит me на этом кадре).
    # Точки могут быть за пределами кадра.
    court: Optional[list[Pt]] = Field(default=None, min_length=4, max_length=4)
    names: Optional[dict[PlayerId, str]] = None
