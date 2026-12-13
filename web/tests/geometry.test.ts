import { test } from "node:test";
import assert from "node:assert/strict";
import { applyH, COURT, COURT_CORNERS, courtLines, courtToFrame, homography } from "@/lib/geometry";
import type { Pt } from "@/lib/types";

const near = (a: Pt | null, b: Pt, eps = 1e-6) => {
  assert.ok(a, "точка не посчитана");
  assert.ok(Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps, `${a} != ${b}`);
};

test("гомография переводит 4 точки в 4 точки", () => {
  const src: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const dst: Pt[] = [[0.2, 0.7], [0.8, 0.75], [0.65, 0.3], [0.35, 0.28]];
  const H = homography(src, dst);
  assert.ok(H);
  src.forEach((p, i) => near(applyH(H, p), dst[i]));
});

test("центр квадрата уходит в пересечение диагоналей четырехугольника", () => {
  const dst: Pt[] = [[0, 0], [4, 0], [3, 2], [1, 2]];
  const H = homography([[0, 0], [1, 0], [1, 1], [0, 1]], dst)!;
  // диагонали (0,0)-(3,2) и (4,0)-(1,2) пересекаются в (2, 4/3)
  near(applyH(H, [0.5, 0.5]), [2, 4 / 3]);
});

test("три точки на одной прямой: гомографии нет", () => {
  assert.equal(homography([[0, 0], [1, 0], [2, 0], [0, 1]], [[0, 0], [1, 0], [1, 1], [0, 1]]), null);
});

test("углы корта идут в порядке SetupIn", () => {
  assert.deepEqual(COURT_CORNERS, [[0, 0], [0, COURT.width], [COURT.length, COURT.width], [COURT.length, 0]]);
});

test("корт в кадр: углы попадают в отмеченные точки, сетка между ними", () => {
  const marks: [Pt, Pt, Pt, Pt] = [[0.1, 0.9], [0.9, 0.9], [0.7, 0.2], [0.3, 0.2]];
  const H = courtToFrame(marks)!;
  COURT_CORNERS.forEach((c, i) => near(applyH(H, c), marks[i]));
  const netLeft = applyH(H, [COURT.net, 0])!;
  // сетка ближе к дальней линии в кадре из-за перспективы, но между ними
  assert.ok(netLeft[1] < 0.9 && netLeft[1] > 0.2);
});

test("линии корта: сетка, обе задние, центральные до линии подачи", () => {
  const lines = courtLines();
  const has = (a: Pt, b: Pt) => lines.some(([p, q]) => (p[0] === a[0] && p[1] === a[1] && q[0] === b[0] && q[1] === b[1]) || (p[0] === b[0] && p[1] === b[1] && q[0] === a[0] && q[1] === a[1]));
  assert.ok(has([0, 0], [0, COURT.width]), "наша задняя линия");
  assert.ok(has([COURT.length, 0], [COURT.length, COURT.width]), "их задняя линия");
  assert.ok(has([COURT.net, 0], [COURT.net, COURT.width]), "сетка");
  assert.ok(has([0, COURT.width / 2], [COURT.net - COURT.shortService, COURT.width / 2]), "наша центральная");
});

import { invert, normalizeCorners, rotateCorners, signedArea } from "@/lib/geometry";

// камера за нашей задней линией: наш левый угол внизу слева, дальше против часовой стрелки на экране
const BEHIND: [Pt, Pt, Pt, Pt] = [[0.1, 0.9], [0.9, 0.9], [0.7, 0.2], [0.3, 0.2]];

test("правильный порядок углов на экране дает отрицательную площадь", () => {
  assert.ok(signedArea(BEHIND) < 0);
});

test("зеркальный порядок исправляется: левый и правый меняются местами", () => {
  const mirrored: [Pt, Pt, Pt, Pt] = [BEHIND[1], BEHIND[0], BEHIND[3], BEHIND[2]];
  assert.deepEqual(normalizeCorners(mirrored, null), BEHIND);
  assert.deepEqual(normalizeCorners(BEHIND, null), BEHIND);
});

test("если я стою на дальней половине, половины меняются местами", () => {
  // я у дальней линии кадра: значит «наша» половина та, что вверху
  const fixed = normalizeCorners(BEHIND, [0.5, 0.25]);
  assert.deepEqual(fixed, rotateCorners(BEHIND, 2));
  assert.deepEqual(normalizeCorners(BEHIND, [0.5, 0.8]), BEHIND);
});

test("поворот на один угол сохраняет направление обхода", () => {
  assert.ok(signedArea(rotateCorners(BEHIND, 1)) < 0);
});

test("обратная гомография возвращает точку на корт", () => {
  const H = courtToFrame(BEHIND)!;
  const Hi = invert(H)!;
  near(applyH(Hi, applyH(H, [3, 2])!), [3, 2], 1e-9);
});

test("угол дальше поля рисуется у края поля, на луче из центра", async () => {
  const { pinToBox } = await import("@/lib/geometry");
  const pinToField = (c: Pt) => pinToBox(c, 0.25);
  assert.deepEqual(pinToField([0.3, 0.4]), [0.3, 0.4]);
  const p = pinToField([4.825, 5.863]);
  assert.ok(Math.abs(Math.max(p[0], p[1]) - 1.25) < 1e-9, String(p));
  // направление сохраняется
  const k = (p[0] - 0.5) / (p[1] - 0.5);
  assert.ok(Math.abs(k - (4.325 / 5.363)) < 1e-9);
  const q = pinToField([-2, 0.5]);
  assert.deepEqual(q, [-0.25, 0.5]);
});
