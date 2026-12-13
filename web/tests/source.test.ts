import { test } from "node:test";
import assert from "node:assert/strict";
import { errorText, normalizeReport } from "@/lib/api";
import { createDemoSource, demoMediaUrl } from "@/lib/demo";
import type { MatchReport, MatchSummary } from "@/lib/types";

test("ошибки сервера по-русски", () => {
  assert.equal(errorText(0), "Нет связи с сервером. Проверьте интернет и попробуйте еще раз");
  assert.equal(errorText(401), "Нужно войти заново");
  assert.equal(errorText(404), "Не нашли. Возможно, матч удалили");
  assert.equal(errorText(413), "Файл слишком большой");
  assert.equal(errorText(429), "Слишком много попыток. Подождите минуту");
  assert.equal(errorText(500), "Сервер ответил ошибкой. Попробуйте чуть позже");
  // русский текст от сервера показываем как есть, английский заменяем своим
  assert.equal(errorText(400, "Код не подошел"), "Код не подошел");
  assert.equal(errorText(400, "Invalid code"), "Что-то не так с запросом. Проверьте данные");
});

test("отчет без части полей (матч еще в обработке) дополняется пустыми значениями", () => {
  const r = normalizeReport({ id: "a", title: "Матч", date: "2026-12-12", format: "doubles", status: "processing", progress: 0.4, stage: "Ищем волан" } as unknown as MatchReport);
  assert.deepEqual(r.rallies, []);
  assert.deepEqual(r.insights, []);
  assert.equal(r.stats, null);
  assert.equal(r.video, null);
  assert.equal(r.example, false);
  assert.deepEqual(r.games, []);
  assert.equal(r.progress, 0.4);
});

test("адреса медиа в демо: относительные от папки demo, с учетом basePath", () => {
  assert.equal(demoMediaUrl("m2.mp4", ""), "/demo/m2.mp4");
  assert.equal(demoMediaUrl("m2.mp4", "/badminton-ai"), "/badminton-ai/demo/m2.mp4");
  assert.equal(demoMediaUrl("/media/m1/video.mp4", "/badminton-ai"), "/badminton-ai/media/m1/video.mp4");
  assert.equal(demoMediaUrl("https://cdn.example.org/x.mp4", ""), "https://cdn.example.org/x.mp4");
});

const summary: MatchSummary = { id: "m1", title: "Матч 1", date: "2026-12-06", format: "doubles", status: "ready", example: true, progress: null, stage: null, error: null, poster: null, games: [[10, 24]], won: false, minutes: 19 };

test("демо: список и отчет из встроенных данных, только чтение", async () => {
  const report = { ...summary, video: null, names: {}, coverage: null, rallies: [], stats: null, insights: [], model_info: {} } as MatchReport;
  const src = createDemoSource({ basePath: "", data: { index: [summary], reports: { m1: report } } });
  assert.equal(src.mode, "static");
  assert.deepEqual((await src.listMatches()).map((m) => m.id), ["m1"]);
  assert.equal((await src.getMatch("m1")).title, "Матч 1");
  await assert.rejects(src.getMatch("nope"), /Не нашли/);
  assert.equal(await src.getMe(), null);
  assert.throws(() => src.upload(null as unknown as File, { title: "x", date: "2026-12-12" }, () => {}), /демо/);
});
