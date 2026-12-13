// Типы фронта. Повторяют server/bai/schemas.py один в один: при изменении контракта
// правим оба файла вместе.
//
// Координаты корта, метры: [x, y].
//   x вдоль корта: 0 = наша задняя линия, 6.7 = сетка, 13.4 = задняя линия соперников.
//   y поперек: 0 = левая боковая линия, если стоять на нашей половине лицом к сетке, 6.1 = правая.
//   «Мы» в отчете всегда на половине x < 6.7.
// Координаты кадра: [u, v] в долях ширины и высоты видео (0..1), начало в левом верхнем углу.
// Время: секунды от начала исходного видео.

export type PlayerId = "me" | "partner" | "opp1" | "opp2";
export type Side = "us" | "them";
export type Format = "doubles" | "singles";
export type Status = "uploading" | "needs_setup" | "queued" | "processing" | "ready" | "failed";
export type EndKind = "in" | "out" | "net" | "fault" | "unknown";
export type Pt = [number, number];

export type VideoMeta = {
  url: string; // H.264 mp4 для браузера
  poster: string;
  width: number;
  height: number;
  duration: number;
  fps: number;
};

export type SkipReason = "rotated" | "camera_moved" | "no_court" | "blocked";

export type Skipped = {
  t0: number;
  t1: number;
  reason: SkipReason;
};

export type Coverage = {
  analyzed_s: number;
  total_s: number;
  skipped: Skipped[];
};

export type Shot = {
  t: number;
  hitter: PlayerId | null; // null, если не уверены, кто бил
  side: Side;
  at: Pt | null; // где игрок встретил волан, координаты корта
};

export type TrackPoint = {
  t: number;
  u: number;
  v: number;
};

export type Rally = {
  id: number; // номер в матче, с 1
  t0: number; // начало (подача)
  t1: number; // волан упал или розыгрыш остановлен
  game: number;
  score_before: [number, number] | null; // [мы, они], примерный
  // true: раньше в этом гейме были розыгрыши, где не видно, кто выиграл, поэтому счет приблизительный
  score_approx?: boolean;
  server: Side | null;
  winner: Side | null;
  end_kind: EndKind;
  landing: Pt | null; // где волан упал, координаты корта; только если видели падение
  shots: Shot[];
  // Полет волана в кадре: только надежные точки. Разрыв > 2 кадров = новый отрезок.
  // Рисуем каждый отрезок отдельно и никогда не соединяем отрезки.
  track: TrackPoint[][];
  confidence: number; // 0..1, насколько уверены в победителе и концовке
};

/** Сетка зон половины корта: rows по глубине (0 = у сетки, 2 = у задней линии), cols слева направо. */
export type ZoneGrid = {
  rows: number;
  cols: number;
  counts: number[][];
  total: number;
};

export type PlayerStats = {
  id: PlayerId;
  name: string;
  shots: number;
  winners: number;
  errors: number;
  distance_m: number;
  heat: ZoneGrid; // где игрок стоял, по своей половине
};

export type ByEndKey =
  | "our_winner" | "their_error_net" | "their_error_out" | "their_fault"
  | "their_winner" | "our_error_net" | "our_error_out" | "our_fault" | "unknown";
export type ServeKey = "our_serves" | "won_on_our_serve" | "their_serves" | "won_on_their_serve";

export type Stats = {
  points_won: number;
  points_lost: number;
  by_end: Partial<Record<ByEndKey, number>> & Record<string, number>;
  rally_len_hist: [string, number, number][]; // [подпись группы, выиграли, проиграли], группы по числу ударов
  serve: Partial<Record<ServeKey, number>> & Record<string, number>;
  lost_zones: ZoneGrid; // куда падал волан на нашей половине в проигранных розыгрышах (только end_kind == in)
  won_zones: ZoneGrid; // куда падал волан на их половине в выигранных
  formation: { front_back?: number; side_by_side?: number } | null; // пара, доли 0..1
  players: PlayerStats[];
};

export type Drill = { name: string; how: string; minutes: number };

export type Insight = {
  key: string; // стабильный ключ правила, например back-court, net-errors
  value: string; // цифра-доказательство, например «9 из 21»
  text: string; // вывод одной фразой
  detail: string; // почему так считаем
  drill: Drill | null;
  rally_ids: number[];
};

export type MatchSummary = {
  id: string;
  title: string;
  date: string; // ISO дата игры
  format: Format;
  status: Status;
  example: boolean;
  progress: number | null; // 0..1 при processing
  stage: string | null; // человеческое название текущего шага
  error: string | null;
  poster: string | null;
  games: [number, number][];
  won: boolean | null;
  minutes: number | null;
};

/**
 * Отчет примера для статического демо: видео в нем только отрывок матча.
 * Времена розыгрышей считаются от начала отрывка, розыгрыши вне отрывка убраны;
 * статистика, счет и выводы посчитаны по всему матчу.
 */
export type DemoWindow = {
  start: number; // где отрывок начинается в полном видео, с
  duration: number; // длина отрывка, с
  rallies_total: number; // розыгрышей во всем матче
  note: string; // подпись для людей
};

export type MatchReport = MatchSummary & {
  video: VideoMeta | null;
  names: Partial<Record<PlayerId, string>>;
  coverage: Coverage | null;
  rallies: Rally[];
  stats: Stats | null;
  insights: Insight[]; // первые 3 показываются наверху отчета
  model_info: Record<string, string>;
  games_approx?: boolean; // счет геймов приблизительный: не во всех розыгрышах видно, кто выиграл
  demo_window?: DemoWindow | null; // только в статическом демо: видео — отрывок матча
};

export type SetupPerson = {
  box: [number, number, number, number]; // u1 v1 u2 v2
  foot: Pt; // точка между стоп, координаты кадра
};

/** Что фронт показывает на шаге «Кто есть кто». */
export type SetupFrame = {
  frame_url: string;
  t: number;
  width: number;
  height: number;
  people: SetupPerson[];
  // 4 угла корта в кадре (порядок как SetupIn.court), если нашли сами. Могут быть далеко за кадром и даже
  // «за камерой»: тогда это проекция через бесконечность, но гомография по этим 4 точкам все равно та же.
  court_guess: Pt[] | null;
};

/** Известная точка корта и где она на кадре настройки. */
export type CourtPoint = {
  court: Pt; // метры в координатах корта; «наша» половина та, где стоит me на этом кадре
  img: Pt; // доли кадра; может быть немного за краем (-0.5..1.5)
};

export type SetupIn = {
  format: Format;
  me: Pt; // куда пользователь нажал на себя, координаты кадра
  partner: Pt | null;
  // Корт задается одним из двух способов; если есть court_points, court не используется.
  // court_points: 4 и больше известных точек корта (углы, стойки сетки, концы линий подачи...); среди них
  // должны быть 4 точки, из которых никакие три не на одной прямой. Подходит для любой камеры, в том числе сбоку у сетки.
  court_points?: CourtPoint[] | null;
  // court (старый способ): 4 угла корта в кадре в порядке: наш левый задний угол, наш правый задний,
  // их правый задний, их левый задний (считая «наш» ту половину, где стоит me на этом кадре). Могут быть за кадром.
  court?: [Pt, Pt, Pt, Pt] | null;
  names: Partial<Record<PlayerId, string>> | null;
};

// ---- API вне schemas.py (таблица API в плане docs/superpowers/plans/2026-12-12-real-app.md) ----

export type User = { id: string; email: string; name: string };

/** Ответ POST /api/auth/request-code. dev_code приходит, только если на сервере не настроена почта. */
export type CodeRequested = { dev_code?: string | null };

/**
 * Точка динамики для экрана «Прогресс». Формат ответа GET /api/progress в контракте не описан,
 * поэтому фронт ждет такой список (или считает его сам из отчетов, если ручки нет).
 */
export type ProgressPoint = {
  id: string;
  title: string;
  date: string;
  rallies: number; // розыгрышей с известным победителем
  won: number; // из них выиграли
  avg_len_s: number | null; // средняя длина розыгрыша, секунды
  net_errors: number | null; // наши ошибки в сетку
  out_errors: number | null; // наши ауты
};
