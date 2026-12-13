// Точки корта для шага «Корт»: какие точки знаем, как их назвать при разных камерах,
// с каких начинать и как превратить подсказку сервера (4 угла) в точки, которые видно на кадре.
//
// Координаты корта как в schemas.py: x вдоль 0..13.4 (сетка 6.7), y поперек 0..6.1.
// На схеме и в подписях корт показан так, как его видит камера:
//   «сбоку у сетки»: камера у боковой y = 6.1, левая половина кадра x < 6.7;
//   «за задней линией»: камера за линией x = 0, слева y = 0.
// Какая половина «наша», решает клик «я» перед отправкой (flipForMe).
import { applyH, COLLINEAR_M, COURT, homographyN, invert, triangleHeight, wOf, type Mat3 } from "./geometry";
import type { CourtPoint, Pt } from "./types";

export type CameraMode = "side" | "behind";

const { length: L, width: W, net: N, shortService: S, longServiceDoubles: D } = COURT;
const S1 = +(N - S).toFixed(2); // 4.72
const S2 = +(N + S).toFixed(2); // 8.68
const D1 = D; // 0.76: задняя линия подачи в паре
const D2 = +(L - D).toFixed(2); // 12.64

export const KEY_POINTS = {
  c00: [0, 0],
  cL0: [L, 0],
  c0W: [0, W],
  cLW: [L, W],
  p0: [N, 0],
  pW: [N, W],
  s1_0: [S1, 0],
  s1_W: [S1, W],
  s1_m: [S1, W / 2],
  s2_0: [S2, 0],
  s2_W: [S2, W],
  s2_m: [S2, W / 2],
  l1_0: [D1, 0],
  l1_W: [D1, W],
  l2_0: [D2, 0],
  l2_W: [D2, W],
  b1_m: [0, W / 2],
  b2_m: [L, W / 2],
} satisfies Record<string, Pt>;

export type KeyId = keyof typeof KEY_POINTS;

/** Сколько точек из начала ORDER предлагаем по умолчанию. */
export const SUGGESTED = 4;

/**
 * Порядок точек: первые четыре предлагаем сами, остальные — запасные, если какую-то не видно.
 * Сбоку у сетки (по настоящим кадрам): дальний левый угол, обе стойки и концы линий подачи видны почти всегда.
 * Дальний правый угол обычно за краем кадра, а у края видно, как дальнюю боковую пересекает задняя линия
 * подачи (в 76 см от задней): ее и предлагаем второй, угол — запасной. Ближний правый угол за камерой.
 */
export const ORDER: Record<CameraMode, KeyId[]> = {
  side: ["c00", "l2_0", "pW", "s2_W", "p0", "cL0", "s1_W", "s2_m", "s1_m", "s2_0", "s1_0", "l1_0", "b1_m", "b2_m", "l2_W", "l1_W", "c0W", "cLW"],
  behind: ["c00", "c0W", "cLW", "cL0", "p0", "pW", "s1_0", "s1_W", "s2_0", "s2_W", "l1_0", "l1_W", "l2_0", "l2_W", "s1_m", "s2_m", "b1_m", "b2_m"],
};

const LABELS: Record<CameraMode, Record<KeyId, string>> = {
  side: {
    c00: "Дальний левый угол",
    cL0: "Дальний правый угол",
    c0W: "Ближний левый угол",
    cLW: "Ближний правый угол",
    p0: "Дальняя стойка сетки",
    pW: "Ближняя стойка сетки",
    s1_0: "Передняя линия подачи слева, дальний конец",
    s1_W: "Передняя линия подачи слева, ближний конец",
    s1_m: "Передняя линия подачи слева, середина",
    s2_0: "Передняя линия подачи справа, дальний конец",
    s2_W: "Передняя линия подачи справа, ближний конец",
    s2_m: "Передняя линия подачи справа, середина",
    l1_0: "Задняя линия подачи слева, дальний конец",
    l1_W: "Задняя линия подачи слева, ближний конец",
    l2_0: "Задняя линия подачи справа, дальний конец",
    l2_W: "Задняя линия подачи справа, ближний конец",
    b1_m: "Левая задняя линия, середина",
    b2_m: "Правая задняя линия, середина",
  },
  behind: {
    c00: "Ближний левый угол",
    c0W: "Ближний правый угол",
    cLW: "Дальний правый угол",
    cL0: "Дальний левый угол",
    p0: "Левая стойка сетки",
    pW: "Правая стойка сетки",
    s1_0: "Ближняя передняя линия подачи, левый конец",
    s1_W: "Ближняя передняя линия подачи, правый конец",
    s1_m: "Ближняя передняя линия подачи, середина",
    s2_0: "Дальняя передняя линия подачи, левый конец",
    s2_W: "Дальняя передняя линия подачи, правый конец",
    s2_m: "Дальняя передняя линия подачи, середина",
    l1_0: "Ближняя задняя линия подачи, левый конец",
    l1_W: "Ближняя задняя линия подачи, правый конец",
    l2_0: "Дальняя задняя линия подачи, левый конец",
    l2_W: "Дальняя задняя линия подачи, правый конец",
    b1_m: "Ближняя задняя линия, середина",
    b2_m: "Дальняя задняя линия, середина",
  },
};

export const keyLabel = (mode: CameraMode, k: KeyId) => LABELS[mode][k];

/**
 * Как не перепутать точку на кадре. У задней линии корта параллельно идет задняя линия подачи (76 см),
 * и угол легко принять за ее пересечение с боковой: так ошибся и наш эталон.
 */
export function keyTip(k: KeyId): string | null {
  if (k[0] === "c") return "Угол там, где кончается боковая линия. Если она идет дальше, это задняя линия подачи";
  if (k[0] === "l") return "Вторая поперечная линия от края корта. Боковая линия идет через нее дальше";
  if (k[0] === "p") return "Основание стойки, там, где она стоит на боковой линии";
  return null;
}

/** Где точка корта на схеме: камера всегда снизу и смотрит вверх, как на кадре. */
export function schemeXY(mode: CameraMode, [x, y]: Pt): Pt {
  return mode === "side" ? [x, y] : [y, L - x];
}

/** Не на одной ли прямой точка c с какими-нибудь двумя из pts. */
const onLineWith = (pts: Pt[], c: Pt) => pts.some((a, i) => pts.slice(i + 1).some((b) => triangleHeight(a, b, c) < COLLINEAR_M));

/**
 * Следующая точка, которую предложить: первая по порядку, еще не поставленная и не помеченная «не видно».
 * Точку, которая легла бы на одну прямую с двумя уже поставленными, предлагаем только если других нет.
 */
export function nextKey(mode: CameraMode, placed: Set<KeyId>, skipped: Set<KeyId>): KeyId | null {
  const free = ORDER[mode].filter((k) => !placed.has(k) && !skipped.has(k));
  const have = [...placed].map((k) => KEY_POINTS[k]);
  return free.find((k) => !onLineWith(have, KEY_POINTS[k])) ?? free[0] ?? null;
}

/** Знак w у пола перед камерой: низ кадра посередине всегда пол. */
function frameFront(H: Mat3): 1 | -1 {
  const Hi = invert(H);
  if (!Hi) return 1;
  return Hi[6] * 0.5 + Hi[7] * 1 + Hi[8] >= 0 ? 1 : -1;
}

/** Камера сбоку или за задней линией: как на кадре лежит длинная ось корта. */
export function cameraModeOf(H: Mat3): CameraMode {
  const s = frameFront(H);
  const a: Pt = [N / 2, W / 2];
  const b: Pt = [N * 1.5, W / 2];
  if (s * wOf(H, a) <= 0 || s * wOf(H, b) <= 0) return "side";
  const pa = applyH(H, a);
  const pb = applyH(H, b);
  if (!pa || !pb) return "side";
  return Math.abs(pb[1] - pa[1]) > Math.abs(pb[0] - pa[0]) ? "behind" : "side";
}

/** (x, y) -> (13.4 - x, 6.1 - y) справа: та же картинка, половины поменяны. */
function flipH(H: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = H;
  return [-a, -b, a * L + b * W + c, -d, -e, d * L + e * W + f, -g, -h, g * L + h * W + i];
}

const inFrame = (p: Pt | null, m = 0.02): p is Pt => !!p && p[0] >= m && p[0] <= 1 - m && p[1] >= m && p[1] <= 1 - m;

/**
 * Подсказка сервера (4 угла в порядке SetupIn.court; угол может быть «за камерой») → вид камеры и точки,
 * которые видно на кадре. Половины разворачиваем так, чтобы схема совпала с кадром. null, если не вышло.
 */
export function fromGuess(guess: Pt[] | null | undefined): { mode: CameraMode; points: Partial<Record<KeyId, Pt>> } | null {
  if (!guess || guess.length !== 4 || guess.some((p) => !p.every(Number.isFinite))) return null;
  const corners = ORDER.behind.slice(0, 4).map((k) => KEY_POINTS[k]);
  // 4 точки задают гомографию точно, поэтому годится обычное решение (оно же для точек «через бесконечность»)
  let H = solve4(corners, guess);
  if (!H) return null;
  const mode = cameraModeOf(H);
  const s = frameFront(H);
  // ближнее к камере (меньше глубина w) должно быть на схеме снизу
  const [nearK, farK]: [KeyId, KeyId] = mode === "side" ? ["pW", "p0"] : ["b1_m", "b2_m"];
  if (s * wOf(H, KEY_POINTS[nearK]) > s * wOf(H, KEY_POINTS[farK])) H = flipH(H);
  const front = frameFront(H);
  const chosen: KeyId[] = [];
  const points: Partial<Record<KeyId, Pt>> = {};
  for (const k of ORDER[mode]) {
    if (chosen.length === SUGGESTED) break;
    const c = KEY_POINTS[k];
    if (front * wOf(H, c) <= 0) continue;
    const p = applyH(H, c);
    if (!inFrame(p)) continue;
    // берем точку, только если она не на одной прямой ни с какими двумя уже выбранными
    if (onLineWith(chosen.map((q) => KEY_POINTS[q]), c)) continue;
    chosen.push(k);
    points[k] = p;
  }
  return chosen.length === SUGGESTED ? { mode, points } : null;
}

/** Гомография по ровно 4 точкам с h33 = 1 (из geometry.homography, но без проверки «перед камерой»). */
function solve4(src: Pt[], dst: Pt[]): Mat3 | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const h = M.map((row, i) => row[n] / row[i]);
  return h.every(Number.isFinite) ? ([...h, 1] as Mat3) : null;
}

/**
 * Точки для отправки: если «я» стою на половине x > 6.7, разворачиваем координаты корта на 180 градусов,
 * чтобы «наша» половина была x < 6.7, как в контракте. Кадр не меняется.
 */
export function flipForMe(points: CourtPoint[], me: Pt | null): CourtPoint[] {
  if (!me || points.length < 4) return points;
  const Hi = invertPoints(points);
  const c = Hi && applyH(Hi, me);
  if (!c || c[0] <= N) return points;
  return points.map((p) => ({ court: [+(L - p.court[0]).toFixed(4), +(W - p.court[1]).toFixed(4)] as Pt, img: p.img }));
}

function invertPoints(points: CourtPoint[]): Mat3 | null {
  // кадр -> корт той же гомографией в обратную сторону
  return homographyN(points.map((p) => p.img), points.map((p) => p.court));
}
