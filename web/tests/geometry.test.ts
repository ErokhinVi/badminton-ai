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

// ---- гомография по N точкам и проверки точек корта (камера сбоку у сетки)
import { clipSegment, courtPointsProblem, frontSign, hasGeneralQuad, homographyN, triangleHeight } from "@/lib/geometry";

// настоящий вид «сбоку у стойки сетки» (матч 2): угол (13.4, 6.1) за камерой, четыре угла на кадре не поставить
const SIDE: [number, number, number, number, number, number, number, number, number] = [
  0.004648598437721409, -0.05121293402270988, 0.31980672647123437,
  -0.017339795485132033, -0.029636663331490887, 0.511656564287947,
  -0.04967797608956821, -0.05988244559387718, 1.0,
];
const proj = (p: Pt) => applyH(SIDE, p)!;
const wOf = (H: number[], [x, y]: Pt) => H[6] * x + H[7] * y + H[8];

test("сцена сбоку: один угол корта за камерой", () => {
  const ws = COURT_CORNERS.map((c) => wOf(SIDE, c));
  assert.ok(ws.some((w) => w < 0) && ws.some((w) => w > 0), String(ws));
});

test("гомография по 4 точкам = точное решение, по 6 точкам проходит через все", () => {
  const keys: Pt[] = [[0, 0], [6.7, 0], [6.7, 6.1], [8.68, 6.1], [4.72, 3.05], [8.68, 3.05]];
  const img = keys.map(proj);
  const H4 = homographyN(keys.slice(0, 4), img.slice(0, 4))!;
  const H6 = homographyN(keys, img)!;
  for (const H of [H4, H6]) keys.forEach((k, i) => near(applyH(H, k), img[i], 1e-7));
  // проверочная точка внутри корта
  near(applyH(H6, [3, 2]), proj([3, 2]), 1e-7);
});

test("по N точкам с шумом получается не хуже, чем по 4", () => {
  const keys: Pt[] = [[0, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1], [6.7, 0], [4.72, 0], [8.68, 0], [4.72, 3.05], [8.68, 3.05], [0, 3.05]];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.008;
  const probe: Pt[] = [[3, 2], [10, 4], [6.7, 3.05], [2, 5], [5, 1], [9, 1]];
  const err = (H: Parameters<typeof applyH>[0]) => probe.reduce((s, p) => s + Math.hypot(applyH(H, p)![0] - proj(p)[0], applyH(H, p)![1] - proj(p)[1]), 0) / probe.length;
  let e4 = 0;
  let eN = 0;
  for (let k = 0; k < 20; k++) {
    const img = keys.map((q) => { const p = proj(q); return [p[0] + rnd(), p[1] + rnd()] as Pt; });
    e4 += err(homographyN(keys.slice(0, 4), img.slice(0, 4))!) / 20;
    eN += err(homographyN(keys, img)!) / 20;
  }
  assert.ok(eN < e4, `${eN} >= ${e4}`);
  assert.ok(eN < 0.005, String(eN));
});

test("гомография по N точкам: точки на одной прямой не дают решения", () => {
  assert.equal(homographyN([[0, 0], [4.72, 0], [6.7, 0], [13.4, 0]], [[0.1, 0.5], [0.3, 0.5], [0.5, 0.5], [0.9, 0.5]]), null);
  assert.equal(homographyN([[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [0, 1]]), null);
});

test("коллинеарность: высота треугольника и поиск четверки без трех на прямой", () => {
  assert.ok(triangleHeight([0, 0], [6.7, 0], [13.4, 0]) < 1e-12);
  assert.ok(Math.abs(triangleHeight([0, 0], [13.4, 0], [6.7, 6.1]) - 6.1) < 1e-9);
  assert.equal(hasGeneralQuad([[0, 0], [6.7, 0], [13.4, 0], [6.7, 6.1]], 0.2), false);
  assert.equal(hasGeneralQuad([[0, 0], [4.72, 0], [6.7, 0], [13.4, 0], [6.7, 6.1]], 0.2), false);
  assert.equal(hasGeneralQuad([[0, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1]], 0.2), true);
  assert.equal(hasGeneralQuad([[0, 0], [6.7, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1]], 0.2), true);
});

test("проблемы точек корта: мало, на одной прямой, вывернуто", () => {
  const keys: Pt[] = [[0, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1]];
  const img = keys.map(proj);
  assert.equal(courtPointsProblem(keys, img), null);
  assert.equal(courtPointsProblem(keys.slice(0, 3), img.slice(0, 3))?.kind, "few");
  const line: Pt[] = [[0, 0], [6.7, 0], [13.4, 0], [6.7, 6.1]];
  const pr = courtPointsProblem(line, [[0.1, 0.5], [0.5, 0.45], [0.9, 0.5], [0.5, 0.9]]);
  assert.equal(pr?.kind, "court-line");
  assert.deepEqual(pr?.points, [0, 1, 2]);
  assert.equal(courtPointsProblem(keys, [[0.2, 0.5], [0.4, 0.5], [0.6, 0.5], [0.5, 0.8]])?.kind, "img-line");
  const sq: Pt[] = [[0, 0], [13.4, 0], [13.4, 6.1], [0, 6.1]];
  const ok: Pt[] = [[0.3, 0.3], [0.7, 0.3], [0.9, 0.9], [0.1, 0.9]];
  assert.equal(courtPointsProblem(sq, ok), null);
  assert.equal(courtPointsProblem(sq, [ok[1], ok[0], ok[2], ok[3]])?.kind, "twisted");
});

test("знак «перед камерой» берем по поставленным точкам", () => {
  const keys: Pt[] = [[0, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1]];
  const H = homographyN(keys, keys.map(proj))!;
  const s = frontSign(H, keys);
  assert.ok(s === 1 || s === -1);
  keys.forEach((k) => assert.ok(s * wOf(H, k) > 0));
});

test("линия, уходящая за камеру, обрезается и не перескакивает через кадр", () => {
  const H = homographyN([[0, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1]], ([[0, 0], [13.4, 0], [6.7, 6.1], [8.68, 6.1]] as Pt[]).map(proj))!;
  const s = frontSign(H, [[0, 0]]);
  // ближняя боковая y = 6.1 проходит мимо камеры: угол (13.4, 6.1) за ней
  const seg = clipSegment(H, s, [0, 6.1], [13.4, 6.1], [-1, -1, 2, 2]);
  assert.ok(seg, "видимая часть есть");
  const [a, b] = seg!;
  // начало видимой части на месте угла (0, 6.1), конец уходит вниз за край, а не в верх кадра
  near(a, proj([0, 6.1]), 1e-6);
  assert.ok(b[1] >= 2 - 1e-9, String(b));
  // отрезок целиком за камерой
  assert.equal(clipSegment(H, s, [13.4, 6.0], [13.4, 6.1], [-1, -1, 2, 2]), null);
  // целиком видимый отрезок не меняется
  const d = clipSegment(H, s, [0, 0], [13.4, 0], [-1, -1, 2, 2])!;
  near(d[0], proj([0, 0]), 1e-6);
});
