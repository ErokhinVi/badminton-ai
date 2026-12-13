import { test } from "node:test";
import assert from "node:assert/strict";
import { applyH, COURT, COURT_CORNERS, hasGeneralQuad, homographyN, type Mat3 } from "@/lib/geometry";
import { cameraModeOf, flipForMe, fromGuess, KEY_POINTS, keyLabel, keyTip, nextKey, ORDER, SUGGESTED, type KeyId } from "@/lib/courtPoints";
import type { Pt } from "@/lib/types";

const near = (a: Pt | null, b: Pt, eps = 1e-6) => {
  assert.ok(a, "точка не посчитана");
  assert.ok(Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps, `${a} != ${b}`);
};

// настоящий вид «сбоку у стойки сетки» (матч 2): угол (13.4, 6.1) за камерой
const SIDE: Mat3 = [
  0.004648598437721409, -0.05121293402270988, 0.31980672647123437,
  -0.017339795485132033, -0.029636663331490887, 0.511656564287947,
  -0.04967797608956821, -0.05988244559387718, 1.0,
];
const BEHIND: [Pt, Pt, Pt, Pt] = [[0.1, 0.9], [0.9, 0.9], [0.7, 0.2], [0.3, 0.2]];
const FLIP = (H: Mat3): Mat3 => {
  // та же картинка, половины поменяны: (x, y) -> (13.4 - x, 6.1 - y)
  const [a, b, c, d, e, f, g, h, i] = H;
  const L = COURT.length;
  const W = COURT.width;
  return [-a, -b, a * L + b * W + c, -d, -e, d * L + e * W + f, -g, -h, g * L + h * W + i];
};

test("у каждого вида свои 4 точки по умолчанию, никакие три не на одной прямой", () => {
  for (const mode of ["side", "behind"] as const) {
    const first = ORDER[mode].slice(0, SUGGESTED).map((k) => KEY_POINTS[k]);
    assert.equal(first.length, 4);
    assert.ok(hasGeneralQuad(first), mode);
    assert.equal(new Set(ORDER[mode]).size, ORDER[mode].length);
    assert.equal(ORDER[mode].length, Object.keys(KEY_POINTS).length);
    const labels = ORDER[mode].map((k) => keyLabel(mode, k));
    assert.equal(new Set(labels).size, labels.length, "подписи разные");
  }
  // сбоку: дальний левый угол, задняя линия подачи справа у дальней боковой (угол за ней обычно за краем кадра),
  // ближняя стойка, конец передней линии подачи у ближней боковой
  assert.deepEqual(ORDER.side.slice(0, 4).map((k) => KEY_POINTS[k]), [[0, 0], [12.64, 0], [6.7, 6.1], [8.68, 6.1]]);
  assert.deepEqual(ORDER.behind.slice(0, 4).map((k) => KEY_POINTS[k]), COURT_CORNERS);
  assert.equal(keyLabel("side", ORDER.side[2]), "Ближняя стойка сетки");
});

test("следующая точка: по порядку, пропуская поставленные и «не видно»", () => {
  const o = ORDER.side;
  assert.equal(nextKey("side", new Set(), new Set()), o[0]);
  assert.equal(nextKey("side", new Set([o[0]]), new Set()), o[1]);
  assert.equal(nextKey("side", new Set([o[0]]), new Set([o[1]])), o[2]);
  // не видно одной из первых четырех: предлагаем запасную
  assert.equal(nextKey("side", new Set([o[0], o[2], o[3]]), new Set([o[1]])), o[4]);
  // все пропущено
  assert.equal(nextKey("side", new Set(), new Set(o)), null);
  // уже есть две точки на дальней боковой: третью с той же линии не предлагаем
  assert.deepEqual(KEY_POINTS[o[1]], [12.64, 0]);
  assert.equal(nextKey("side", new Set<KeyId>(["c00", "p0"]), new Set()), "pW");
});

test("на схеме есть концы задних линий подачи, у углов подсказка, как не спутать", () => {
  // задняя линия подачи в паре: 76 см от задней линии
  assert.deepEqual(KEY_POINTS.l1_0, [0.76, 0]);
  assert.deepEqual(KEY_POINTS.l2_W, [12.64, 6.1]);
  for (const mode of ["side", "behind"] as const) {
    for (const k of ["l1_0", "l1_W", "l2_0", "l2_W"] as const) assert.ok(ORDER[mode].includes(k), `${mode} ${k}`);
  }
  assert.match(keyLabel("side", "l2_0"), /Задняя линия подачи/);
  assert.match(keyTip("cL0") ?? "", /кончается боковая/);
  assert.match(keyTip("l2_0") ?? "", /идет через нее дальше/);
  assert.equal(keyTip("s2_W"), null);
});

test("вид определяем по тому, как лежит длинная ось корта", () => {
  const sideGuess = COURT_CORNERS.map((c) => applyH(SIDE, c)!);
  assert.equal(cameraModeOf(homographyN(COURT_CORNERS, sideGuess)!), "side");
  assert.equal(cameraModeOf(homographyN(COURT_CORNERS, BEHIND)!), "behind");
});

test("подсказка сервера для камеры сбоку превращается в видимые точки", () => {
  // сервер присылает 4 угла, один из них «за камерой»: проекция через бесконечность
  for (const H of [SIDE, FLIP(SIDE)]) {
    const guess = COURT_CORNERS.map((c) => applyH(H, c)!);
    const got = fromGuess(guess)!;
    assert.ok(got, "точки нашлись");
    assert.equal(got.mode, "side");
    const keys = Object.keys(got.points) as KeyId[];
    assert.ok(keys.length >= 4);
    for (const k of keys) {
      const p = got.points[k]!;
      assert.ok(p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1, `${k} ${p}`);
      // точки на своих местах: ближняя боковая y = 6.1 ниже на кадре, чем дальняя
      near(p, applyH(SIDE, KEY_POINTS[k])!, 1e-6);
    }
  }
});

test("подсказка для камеры за задней линией: 4 угла, ближняя задняя линия снизу", () => {
  const got = fromGuess(BEHIND)!;
  assert.equal(got.mode, "behind");
  assert.deepEqual(Object.keys(got.points).sort(), ORDER.behind.slice(0, 4).sort());
  near(got.points[ORDER.behind[0]]!, BEHIND[0]);
  // половины перепутаны: разворачиваем, чтобы ближняя задняя линия была внизу
  const turned = [BEHIND[2], BEHIND[3], BEHIND[0], BEHIND[1]];
  const again = fromGuess(turned)!;
  near(again.points[ORDER.behind[0]]!, BEHIND[0]);
});

test("перед отправкой наша половина та, где стою я", () => {
  const keys = ORDER.side.slice(0, 4);
  const pts = keys.map((k) => ({ court: KEY_POINTS[k], img: applyH(SIDE, KEY_POINTS[k])! }));
  // я на левой половине (x < 6.7): ничего не меняем
  const meLeft = applyH(SIDE, [3, 2])!;
  assert.deepEqual(flipForMe(pts, meLeft), pts);
  // я на правой: координаты корта разворачиваем на 180 градусов, кадр тот же
  const meRight = applyH(SIDE, [10.5, 2.5])!;
  const out = flipForMe(pts, meRight);
  out.forEach((p, i) => {
    near(p.court, [COURT.length - pts[i].court[0], COURT.width - pts[i].court[1]], 1e-9);
    assert.deepEqual(p.img, pts[i].img);
  });
  const H = homographyN(out.map((p) => p.court), out.map((p) => p.img))!;
  const Hi = homographyN(out.map((p) => p.img), out.map((p) => p.court))!;
  assert.ok(H);
  assert.ok(applyH(Hi, meRight)![0] < COURT.net);
});
