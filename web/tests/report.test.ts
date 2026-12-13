import { test } from "node:test";
import assert from "node:assert/strict";
import { coverageNotes, endLabel, filterRallies, matchFacts, progressPoint, reportNotes, scoreText, winnerLabel, zoneCells, zoneOf, zoneRallies } from "@/lib/report";
import type { MatchReport, Rally, ZoneGrid } from "@/lib/types";

const rally = (id: number, extra: Partial<Rally> = {}): Rally => ({
  id, t0: id * 10, t1: id * 10 + 5, game: 1, score_before: null, server: null, winner: null, end_kind: "unknown", landing: null, shots: [], track: [], confidence: 0.5, ...extra,
});

test("как закончился розыгрыш: кто ошибся, а не просто тип", () => {
  assert.equal(endLabel(rally(1, { winner: "them", end_kind: "net" })), "Мы в сетку");
  assert.equal(endLabel(rally(1, { winner: "us", end_kind: "net" })), "Они в сетку");
  assert.equal(endLabel(rally(1, { winner: "them", end_kind: "out" })), "Наш аут");
  assert.equal(endLabel(rally(1, { winner: "us", end_kind: "out" })), "Их аут");
  assert.equal(endLabel(rally(1, { winner: "us", end_kind: "in" })), "Наш удар в корт");
  assert.equal(endLabel(rally(1, { winner: "them", end_kind: "in" })), "Их удар в корт");
  assert.equal(endLabel(rally(1, { winner: "us", end_kind: "fault" })), "Их нарушение");
  assert.equal(endLabel(rally(1, { winner: "them", end_kind: "unknown" })), "Не видно");
  assert.equal(endLabel(rally(1, { winner: null, end_kind: "net" })), "В сетку");
});

test("кто выиграл", () => {
  assert.equal(winnerLabel(rally(1, { winner: "us" })), "Выиграли");
  assert.equal(winnerLabel(rally(1, { winner: "them" })), "Проиграли");
  assert.equal(winnerLabel(rally(1)), "Не ясно");
});

test("фильтры списка розыгрышей", () => {
  const rs = [
    rally(1, { winner: "us", end_kind: "in" }),
    rally(2, { winner: "them", end_kind: "net" }),
    rally(3, { winner: "us", end_kind: "out" }),
    rally(4, { winner: "them", end_kind: "out" }),
    rally(5),
  ];
  const ids = (f: string) => filterRallies(rs, f).map((r) => r.id);
  assert.deepEqual(ids("all"), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids("won"), [1, 3]);
  assert.deepEqual(ids("lost"), [2, 4]);
  assert.deepEqual(ids("net"), [2]);
  assert.deepEqual(ids("out"), [3, 4]);
  assert.deepEqual(ids("ids:4,1"), [1, 4]);
  assert.deepEqual(ids("что-то не то"), [1, 2, 3, 4, 5]);
});

test("пропуски в покрытии: честная фраза с длительностью и причиной", () => {
  const notes = coverageNotes({ analyzed_s: 1075, total_s: 1155, skipped: [{ t0: 0, t1: 80, reason: "rotated" }, { t0: 600, t1: 645, reason: "camera_moved" }, { t0: 1120, t1: 1155, reason: "blocked" }] });
  assert.deepEqual(notes, [
    "Пропустили 1:20 в начале: камера стояла боком",
    "Пропустили 45 с на 10:00: камеру сдвинули",
    "Пропустили 35 с в конце: кадр загородили",
  ]);
  assert.deepEqual(coverageNotes(null), []);
  assert.deepEqual(coverageNotes({ analyzed_s: 10, total_s: 10, skipped: [] }), []);
});

test("короткие пропуски по одной причине собираем в одну строку", () => {
  const short = [75, 134, 252, 258, 532].map((t) => ({ t0: t, t1: t + 1, reason: "camera_moved" as const }));
  const notes = coverageNotes({ analyzed_s: 1075, total_s: 1155, skipped: [{ t0: 0, t1: 75, reason: "rotated" }, ...short] });
  assert.deepEqual(notes, [
    "Пропустили 1:15 в начале: камера стояла боком",
    "Еще 5 коротких пропусков, всего 5 с: камеру сдвинули",
  ]);
  // один короткий пропуск остается как есть
  assert.deepEqual(coverageNotes({ analyzed_s: 9, total_s: 100, skipped: [{ t0: 50, t1: 51, reason: "blocked" }] }), [
    "Пропустили 1 с на 0:50: кадр загородили",
  ]);
});

test("клетки зон: число, доля, пустые клетки тоже есть", () => {
  const g: ZoneGrid = { rows: 3, cols: 3, counts: [[0, 2, 0], [1, 0, 0], [3, 0, 2]], total: 8 };
  const cells = zoneCells(g);
  assert.equal(cells.length, 9);
  assert.deepEqual(cells[1], { row: 0, col: 1, count: 2, share: 0.25 });
  assert.deepEqual(cells[0], { row: 0, col: 0, count: 0, share: 0 });
  assert.equal(cells[6].share, 3 / 8);
  assert.deepEqual(zoneCells({ rows: 3, cols: 3, counts: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], total: 0 }).map((c) => c.share), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("зона по месту падения: ряды от сетки, колонки по y", () => {
  assert.deepEqual(zoneOf([6.5, 0.5], "us"), { row: 0, col: 0 });
  assert.deepEqual(zoneOf([0.3, 5.9], "us"), { row: 2, col: 2 });
  assert.deepEqual(zoneOf([3.3, 3.0], "us"), { row: 1, col: 1 });
  assert.deepEqual(zoneOf([7.0, 0.5], "them"), { row: 0, col: 0 });
  assert.deepEqual(zoneOf([13.2, 5.0], "them"), { row: 2, col: 2 });
  assert.equal(zoneOf([7.0, 0.5], "us"), null);
  assert.equal(zoneOf([-0.4, 3], "us"), null);
});

test("розыгрыши клетки: только проигранные в корт на нашей половине", () => {
  const rs = [
    rally(1, { winner: "them", end_kind: "in", landing: [0.5, 1] }),
    rally(2, { winner: "them", end_kind: "out", landing: [0.5, 1] }),
    rally(3, { winner: "us", end_kind: "in", landing: [0.5, 1] }),
    rally(4, { winner: "them", end_kind: "in", landing: [6, 1] }),
  ];
  assert.deepEqual(zoneRallies(rs, "lost", 2, 0), [1]);
  assert.deepEqual(zoneRallies(rs, "lost", 0, 0), [4]);
  assert.deepEqual(zoneRallies(rs, "won", 2, 0), []);
});

const report = (rallies: Rally[], extra: Partial<MatchReport> = {}): MatchReport => ({
  id: "x", title: "Матч", date: "2026-12-06", format: "doubles", status: "ready", example: false, progress: null, stage: null, error: null, poster: null,
  games: [[21, 17]], won: true, minutes: 20, video: null, names: {}, coverage: null, rallies, stats: null, insights: [], model_info: {}, ...extra,
});

test("итог матча: розыгрыши, победы среди известных, минуты анализа", () => {
  const f = matchFacts(report([rally(1, { winner: "us" }), rally(2, { winner: "them" }), rally(3)], { coverage: { analyzed_s: 1075.1, total_s: 1155, skipped: [] } }));
  assert.deepEqual(f, { rallies: 3, known: 2, won: 1, analyzedMin: 18 });
  assert.equal(matchFacts(report([], { minutes: 19.3 })).analyzedMin, 19);
});

test("точка прогресса из отчета", () => {
  const p = progressPoint(report([
    rally(1, { winner: "us", end_kind: "out", t0: 10, t1: 14 }),
    rally(2, { winner: "them", end_kind: "net", t0: 20, t1: 26 }),
    rally(3, { winner: "them", end_kind: "out", t0: 30, t1: 32 }),
    rally(4, { t0: 40, t1: 48 }),
  ]));
  assert.deepEqual(p, { id: "x", title: "Матч", date: "2026-12-06", rallies: 3, won: 1, avg_len_s: 5, net_errors: 1, out_errors: 1 });
});

test("примерный счет помечаем, точный показываем как есть", () => {
  assert.equal(scoreText(rally(1, { score_before: [7, 6] })), "7:6");
  assert.equal(scoreText(rally(1, { score_before: [7, 6], score_approx: true })), "≈7:6");
  assert.equal(scoreText(rally(1)), null);
});

test("заметки отчета: отрывок демо, примерный счет, пропуски камеры", () => {
  const base = { coverage: { analyzed_s: 100, total_s: 120, skipped: [{ t0: 0, t1: 20, reason: "rotated" as const }] }, rallies: [rally(1, { winner: "us" }), rally(2)] };
  const plain = reportNotes({ ...base, games_approx: false, demo_window: null } as unknown as MatchReport);
  assert.equal(plain.length, 1);
  assert.match(plain[0], /камера стояла боком/);
  const demo = reportNotes({
    ...base, games_approx: true,
    demo_window: { start: 300, duration: 180, rallies_total: 35, note: "Видео в демо — отрывок матча" },
  } as unknown as MatchReport);
  assert.equal(demo[0], "Видео в демо — отрывок матча");
  assert.match(demo[1], /Счет примерный/);
  assert.equal(demo.length, 3);
});

test("демо-отрывок: итоги и прогресс по всему матчу, а не по розыгрышам отрывка", () => {
  const stats = {
    points_won: 8, points_lost: 15,
    by_end: { our_winner: 1, their_error_net: 1, their_error_out: 0, their_winner: 0, our_error_net: 5, our_error_out: 1, unknown: 12 },
  } as unknown as MatchReport["stats"];
  const m = report([rally(19, { winner: "us", t0: 3, t1: 6 }), rally(20, { winner: "them", end_kind: "net", t0: 16, t1: 18 }), rally(21)], {
    stats, demo_window: { start: 686, duration: 180, rallies_total: 35, note: "отрывок" },
    coverage: { analyzed_s: 1075, total_s: 1155, skipped: [] },
  });
  assert.deepEqual(matchFacts(m), { rallies: 35, known: 23, won: 8, analyzedMin: 18 });
  assert.ok(reportNotes({ ...m, games_approx: true }).includes("Счет примерный: в 12 розыгрышах не видно, кто выиграл"));
  const p = progressPoint(m);
  assert.deepEqual([p.rallies, p.won, p.net_errors, p.out_errors], [23, 8, 5, 1]);
});
