// Геометрия корта: размеры, линии и гомография корт → кадр по четырем углам.
import type { Pt } from "./types";

export const COURT = { length: 13.4, width: 6.1, net: 6.7, shortService: 1.98, longServiceDoubles: 0.76, sideSingles: 0.46 } as const;

/** Углы корта в порядке SetupIn.court: наш левый задний, наш правый задний, их правый задний, их левый задний. */
export const COURT_CORNERS: [Pt, Pt, Pt, Pt] = [
  [0, 0],
  [0, COURT.width],
  [COURT.length, COURT.width],
  [COURT.length, 0],
];

export type Mat3 = [number, number, number, number, number, number, number, number, number];

/** Все линии корта отрезками в координатах корта (метры). */
export function courtLines(): [Pt, Pt][] {
  const { length: L, width: W, net: N, shortService: S, longServiceDoubles: D, sideSingles: SS } = COURT;
  return [
    [[0, 0], [L, 0]],
    [[0, W], [L, W]],
    [[0, SS], [L, SS]],
    [[0, W - SS], [L, W - SS]],
    [[0, 0], [0, W]],
    [[L, 0], [L, W]],
    [[D, 0], [D, W]],
    [[L - D, 0], [L - D, W]],
    [[N - S, 0], [N - S, W]],
    [[N + S, 0], [N + S, W]],
    [[0, W / 2], [N - S, W / 2]],
    [[N + S, W / 2], [L, W / 2]],
    [[N, 0], [N, W]],
  ];
}

/** Решение 8x8 методом Гаусса с выбором главного элемента. null, если система вырождена. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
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
  return M.map((row, i) => row[n] / row[i]);
}

/** Гомография H (3x3, h33 = 1), которая переводит src[i] в dst[i]. null для вырожденных точек. */
export function homography(src: Pt[], dst: Pt[]): Mat3 | null {
  if (src.length !== 4 || dst.length !== 4) return null;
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
  const h = solve(A, b);
  if (!h || h.some((k) => !Number.isFinite(k))) return null;
  // три точки на одной прямой дают формально решаемую, но вырожденную матрицу
  const H = [...h, 1] as Mat3;
  const det = H[0] * (H[4] * H[8] - H[5] * H[7]) - H[1] * (H[3] * H[8] - H[5] * H[6]) + H[2] * (H[3] * H[7] - H[4] * H[6]);
  return Math.abs(det) < 1e-12 ? null : H;
}

export function applyH(H: Mat3, [x, y]: Pt): Pt | null {
  const w = H[6] * x + H[7] * y + H[8];
  if (Math.abs(w) < 1e-12) return null;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** Корт → кадр по четырем отмеченным углам (порядок как в SetupIn.court). */
export function courtToFrame(marks: Pt[]): Mat3 | null {
  return homography(COURT_CORNERS, marks);
}

/**
 * Знак w для точки: если у точек корта он разный, часть корта ушла «за камеру»
 * и рисовать линии через такую гомографию нельзя (точки перепутаны или четырехугольник вывернут).
 */
export function isSane(H: Mat3): boolean {
  const ws = [...COURT_CORNERS, [COURT.net, COURT.width / 2] as Pt].map(([x, y]) => H[6] * x + H[7] * y + H[8]);
  return ws.every((w) => w > 0) || ws.every((w) => w < 0);
}

export function invert(H: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) return null;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}

/** Площадь со знаком в координатах кадра (v вниз). У правильного порядка углов она отрицательная. */
export function signedArea(q: Pt[]): number {
  let s = 0;
  for (let i = 0; i < q.length; i++) {
    const [x1, y1] = q[i];
    const [x2, y2] = q[(i + 1) % q.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

export function rotateCorners(q: [Pt, Pt, Pt, Pt], k: number): [Pt, Pt, Pt, Pt] {
  return [0, 1, 2, 3].map((i) => q[(i + k) % 4]) as [Pt, Pt, Pt, Pt];
}

/** Выпуклый ли четырехугольник (все повороты в одну сторону): иначе точки перепутаны. */
export function isConvex(q: Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i];
    const [bx, by] = q[(i + 1) % 4];
    const [cx, cy] = q[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-12) return false;
    if (sign === 0) sign = Math.sign(z);
    else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

/**
 * Приводит углы к порядку SetupIn: наш левый задний, наш правый задний, их правый, их левый.
 * Пол камера видит сверху, поэтому зеркальный обход (положительная площадь) исправляем,
 * а если отмеченный игрок «я» оказался на дальней половине, меняем половины местами.
 */
export function normalizeCorners(q: [Pt, Pt, Pt, Pt], me: Pt | null): [Pt, Pt, Pt, Pt] {
  let out: [Pt, Pt, Pt, Pt] = signedArea(q) > 0 ? [q[1], q[0], q[3], q[2]] : q;
  if (me) {
    const H = courtToFrame(out);
    const Hi = H && invert(H);
    const p = Hi && applyH(Hi, me);
    if (p && p[0] > COURT.net) out = rotateCorners(out, 2);
  }
  return out;
}

/** Точку за полем вокруг кадра (поле pad с каждой стороны) переносим на край поля по лучу из центра кадра. */
export function pinToBox(c: Pt, pad: number): Pt {
  const lo = -pad;
  const hi = 1 + pad;
  if (c[0] >= lo && c[0] <= hi && c[1] >= lo && c[1] <= hi) return c;
  const dx = c[0] - 0.5;
  const dy = c[1] - 0.5;
  const lim = 0.5 + pad;
  const k = Math.min(dx ? lim / Math.abs(dx) : Infinity, dy ? lim / Math.abs(dy) : Infinity);
  return [0.5 + dx * k, 0.5 + dy * k];
}
