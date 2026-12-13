// Чистые функции над отчетом: подписи розыгрышей, фильтры, зоны, итоги, точка прогресса.
import { fmt } from "./format";
import { COURT } from "./geometry";
import type { Coverage, MatchReport, Pt, ProgressPoint, Rally, Side, SkipReason, ZoneGrid } from "./types";

export function winnerLabel(r: Rally) {
  return r.winner === "us" ? "Выиграли" : r.winner === "them" ? "Проиграли" : "Не ясно";
}

/** Как закончился розыгрыш, с тем, кто ошибся или забил. */
export function endLabel(r: Rally): string {
  const w = r.winner;
  switch (r.end_kind) {
    case "net":
      return w === "them" ? "Мы в сетку" : w === "us" ? "Они в сетку" : "В сетку";
    case "out":
      return w === "them" ? "Наш аут" : w === "us" ? "Их аут" : "Аут";
    case "in":
      return w === "us" ? "Наш удар в корт" : w === "them" ? "Их удар в корт" : "В корт";
    case "fault":
      return w === "us" ? "Их нарушение" : w === "them" ? "Наше нарушение" : "Нарушение";
    default:
      return "Не видно";
  }
}

export const RALLY_FILTERS = [
  { id: "all", label: "Все" },
  { id: "won", label: "Выиграли" },
  { id: "lost", label: "Проиграли" },
  { id: "net", label: "В сетку" },
  { id: "out", label: "Ауты" },
] as const;

/** Фильтр по ключу из адреса: all, won, lost, net, out или ids:1,5,9 (розыгрыши из вывода). */
export function filterRallies(rallies: Rally[], filter: string): Rally[] {
  if (filter.startsWith("ids:")) {
    const ids = new Set(filter.slice(4).split(",").map(Number));
    return rallies.filter((r) => ids.has(r.id));
  }
  switch (filter) {
    case "won":
      return rallies.filter((r) => r.winner === "us");
    case "lost":
      return rallies.filter((r) => r.winner === "them");
    case "net":
      return rallies.filter((r) => r.end_kind === "net");
    case "out":
      return rallies.filter((r) => r.end_kind === "out");
    default:
      return rallies;
  }
}

const SKIP_REASON: Record<SkipReason, string> = {
  rotated: "камера стояла боком",
  camera_moved: "камеру сдвинули",
  no_court: "корт не попал в кадр",
  blocked: "кадр загородили",
};

const SHORT_SKIP_S = 3;

/**
 * «Пропустили 1:20 в начале: камера стояла боком» для каждого куска, который не разбирали.
 * Короткие пропуски (до 3 с) по одной причине, если их несколько, собираем в одну строку.
 */
export function coverageNotes(cov: Coverage | null): string[] {
  if (!cov) return [];
  const reason = (r: string) => SKIP_REASON[r as SkipReason] ?? "не смогли разобрать";
  const shortBy = new Map<string, number[]>();
  for (const s of cov.skipped)
    if (s.t1 - s.t0 < SHORT_SKIP_S) shortBy.set(s.reason, [...(shortBy.get(s.reason) ?? []), s.t1 - s.t0]);
  const grouped = new Set([...shortBy].filter(([, d]) => d.length > 1).map(([r]) => r));
  const notes = cov.skipped
    .filter((s) => !(grouped.has(s.reason) && s.t1 - s.t0 < SHORT_SKIP_S))
    .map((s) => {
      const where = s.t0 < 5 ? "в начале" : s.t1 > cov.total_s - 5 ? "в конце" : `на ${fmt.clock(s.t0)}`;
      return `Пропустили ${fmt.duration(s.t1 - s.t0)} ${where}: ${reason(s.reason)}`;
    });
  for (const r of grouped) {
    const d = shortBy.get(r)!;
    const total = d.reduce((a, b) => a + b, 0);
    notes.push(`Еще ${fmt.count(d.length, "короткий пропуск", "коротких пропуска", "коротких пропусков")}, всего ${fmt.duration(total)}: ${reason(r)}`);
  }
  return notes;
}

/** Счет перед розыгрышем: «≈7:6», если раньше в гейме были розыгрыши без известного победителя. */
export function scoreText(r: Rally): string | null {
  const s = fmt.score(r.score_before);
  return s && r.score_approx ? `≈${s}` : s;
}

/** Заметки под шапкой отчета: отрывок в демо, примерный счет, куски видео, которые не разбирали. */
export function reportNotes(m: MatchReport): string[] {
  const notes: string[] = [];
  if (m.demo_window?.note) notes.push(m.demo_window.note);
  if (m.games_approx) {
    // в демо розыгрыши только из отрывка: число берем из статистики всего матча, а без нее не показываем
    const f = matchFacts(m);
    const unknown = m.demo_window && !m.stats ? 0 : f.rallies - f.known;
    notes.push(
      unknown > 0
        ? `Счет примерный: в ${fmt.count(unknown, "розыгрыше", "розыгрышах", "розыгрышах")} не видно, кто выиграл`
        : "Счет примерный: не во всех розыгрышах видно, кто выиграл",
    );
  }
  return notes.concat(coverageNotes(m.coverage));
}

export type ZoneCell = { row: number; col: number; count: number; share: number };

export function zoneCells(g: ZoneGrid): ZoneCell[] {
  const cells: ZoneCell[] = [];
  for (let row = 0; row < g.rows; row++)
    for (let col = 0; col < g.cols; col++) {
      const count = g.counts[row]?.[col] ?? 0;
      cells.push({ row, col, count, share: g.total ? count / g.total : 0 });
    }
  return cells;
}

/**
 * Клетка 3x3 по месту падения. Ряды считаем от сетки (0 = у сетки, 2 = у задней линии),
 * колонки по y корта (0 = слева, если смотреть с нашей половины). Вне половины: null.
 */
export function zoneOf([x, y]: Pt, half: Side, rows = 3, cols = 3): { row: number; col: number } | null {
  const depth = half === "us" ? COURT.net - x : x - COURT.net;
  if (depth < 0 || depth > COURT.net || y < 0 || y > COURT.width) return null;
  const row = Math.min(rows - 1, Math.floor((depth / COURT.net) * rows));
  const col = Math.min(cols - 1, Math.floor((y / COURT.width) * cols));
  return { row, col };
}

/** Номера розыгрышей клетки: lost = проиграли, волан упал в корт у нас; won = выиграли, упал у них. */
export function zoneRallies(rallies: Rally[], kind: "lost" | "won", row: number, col: number): number[] {
  const half: Side = kind === "lost" ? "us" : "them";
  const winner: Side = kind === "lost" ? "them" : "us";
  return rallies
    .filter((r) => r.winner === winner && r.end_kind === "in" && r.landing)
    .filter((r) => {
      const z = zoneOf(r.landing!, half);
      return z !== null && z.row === row && z.col === col;
    })
    .map((r) => r.id);
}

/** В демо в отчете только розыгрыши отрывка: итоги берем из статистики всего матча. */
function wholeMatch(m: MatchReport) {
  if (!m.demo_window || !m.stats) return null;
  const s = m.stats;
  return {
    rallies: m.demo_window.rallies_total,
    known: s.points_won + s.points_lost,
    won: s.points_won,
    netErrors: s.by_end?.our_error_net ?? 0,
    outErrors: s.by_end?.our_error_out ?? 0,
  };
}

export function matchFacts(m: MatchReport) {
  const analyzedMin = Math.round(m.coverage ? m.coverage.analyzed_s / 60 : m.minutes ?? 0);
  const w = wholeMatch(m);
  if (w) return { rallies: w.rallies, known: w.known, won: w.won, analyzedMin };
  const known = m.rallies.filter((r) => r.winner !== null);
  return { rallies: m.rallies.length, known: known.length, won: known.filter((r) => r.winner === "us").length, analyzedMin };
}

export function progressPoint(m: MatchReport): ProgressPoint {
  const known = m.rallies.filter((r) => r.winner !== null);
  const lens = m.rallies.map((r) => r.t1 - r.t0).filter((d) => d > 0);
  const lost = known.filter((r) => r.winner === "them");
  const w = wholeMatch(m);
  return {
    id: m.id,
    title: m.title,
    date: m.date,
    rallies: w ? w.known : known.length,
    won: w ? w.won : known.filter((r) => r.winner === "us").length,
    avg_len_s: lens.length ? Math.round((lens.reduce((a, b) => a + b, 0) / lens.length) * 10) / 10 : null,
    net_errors: w ? w.netErrors : lost.filter((r) => r.end_kind === "net").length,
    out_errors: w ? w.outErrors : lost.filter((r) => r.end_kind === "out").length,
  };
}
