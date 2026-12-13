import { test } from "node:test";
import assert from "node:assert/strict";
import { contentRect, rallyAt, showLanding, visibleSegments } from "@/lib/track";
import type { Rally, TrackPoint } from "@/lib/types";

const pts = (...ts: number[]): TrackPoint[] => ts.map((t) => ({ t, u: t / 10, v: 0.5 }));

const rally = (id: number, t0: number, t1: number, extra: Partial<Rally> = {}): Rally => ({
  id, t0, t1, game: 1, score_before: null, server: null, winner: null, end_kind: "unknown", landing: null, shots: [], track: [], confidence: 0.5, ...extra,
});

test("пустой трек: рисовать нечего", () => {
  assert.deepEqual(visibleSegments([], 10), []);
  assert.deepEqual(visibleSegments([[]], 10), []);
});

test("только точки до текущего времени", () => {
  const segs = visibleSegments([pts(1, 1.1, 1.2, 1.3)], 1.15);
  assert.deepEqual(segs.map((s) => s.map((p) => p.t)), [[1, 1.1]]);
});

test("хвост: точки старше 0,6 с не рисуем", () => {
  const segs = visibleSegments([pts(1, 1.2, 1.4, 1.6, 1.8)], 1.8, 0.6);
  assert.deepEqual(segs.map((s) => s.map((p) => p.t)), [[1.2, 1.4, 1.6, 1.8]]);
});

test("отрезки не склеиваются, между ними ничего не добавляется", () => {
  const segs = visibleSegments([pts(1, 1.1), pts(1.2, 1.3)], 1.3, 1);
  assert.equal(segs.length, 2);
  assert.deepEqual(segs.map((s) => s.map((p) => p.t)), [[1, 1.1], [1.2, 1.3]]);
});

test("возраст точки для затухания", () => {
  const [seg] = visibleSegments([pts(1, 1.5)], 1.5, 0.6);
  assert.deepEqual(seg.map((p) => +p.age.toFixed(3)), [0.5, 0]);
});

test("до начала полета не рисуем ничего", () => {
  assert.deepEqual(visibleSegments([pts(5, 5.1)], 4.9), []);
});

test("текущий розыгрыш: по времени, с хвостом после конца", () => {
  const rs = [rally(1, 10, 15), rally(2, 30, 40)];
  assert.equal(rallyAt(rs, 9.5, 0.6), null);
  assert.equal(rallyAt(rs, 12, 0.6)?.id, 1);
  assert.equal(rallyAt(rs, 15.4, 0.6)?.id, 1);
  assert.equal(rallyAt(rs, 16, 0.6), null);
  assert.equal(rallyAt(rs, 35, 0.6)?.id, 2);
});

test("крестик падения только когда розыгрыш закончился и падение известно", () => {
  const r = rally(1, 10, 15, { landing: [3, 2] });
  assert.equal(showLanding(r, 14.9), false);
  assert.equal(showLanding(r, 15), true);
  assert.equal(showLanding(rally(2, 10, 15), 20), false);
});

test("letterbox: видео 16:9 в квадрате, поля сверху и снизу", () => {
  assert.deepEqual(contentRect(400, 400, 1280, 720), { x: 0, y: 87.5, w: 400, h: 225 });
});

test("pillarbox: видео 4:3 в широком окне, поля слева и справа", () => {
  assert.deepEqual(contentRect(1600, 900, 1440, 1080), { x: 200, y: 0, w: 1200, h: 900 });
});

test("размер видео еще не известен: весь прямоугольник", () => {
  assert.deepEqual(contentRect(640, 360, 0, 0), { x: 0, y: 0, w: 640, h: 360 });
});
