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

// ---------------------------------------------------------------- точки корта для любой камеры

/** Допуски как на сервере (server/bai/pipeline/court.py, court_points_problem). */
export const COLLINEAR_M = 0.2; // три точки корта ближе 20 см к одной прямой считаем лежащими на ней
export const COLLINEAR_IMG = 0.004; // то же на кадре, в долях кадра
export const MAX_REPROJ = 0.15; // точка дальше этого от остальных (доли кадра) поставлена не туда
export const SAME_POINT_M = 0.05;

/** Высота треугольника abc на самую длинную сторону: насколько точки далеки от одной прямой. */
export function triangleHeight(a: Pt, b: Pt, c: Pt): number {
  const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const side = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]), Math.hypot(a[0] - c[0], a[1] - c[1]));
  return side > 0 ? area2 / side : 0;
}

function* combos(n: number, k: number, start = 0, acc: number[] = []): Generator<number[]> {
  if (acc.length === k) {
    yield acc.slice();
    return;
  }
  for (let i = start; i < n; i++) {
    acc.push(i);
    yield* combos(n, k, i + 1, acc);
    acc.pop();
  }
}

/** Четверки индексов, где никакие три точки не на одной прямой (с допуском tol). */
function* generalQuads(pts: Pt[], tol: number): Generator<number[]> {
  for (const q of combos(pts.length, 4)) {
    let ok = true;
    for (const [i, j, k] of combos(4, 3)) {
      if (triangleHeight(pts[q[i]], pts[q[j]], pts[q[k]]) < tol) {
        ok = false;
        break;
      }
    }
    if (ok) yield q;
  }
}

/** Есть ли среди точек четыре, из которых никакие три не на одной прямой. */
export function hasGeneralQuad(pts: Pt[], tol = COLLINEAR_M): boolean {
  return !generalQuads(pts, tol).next().done;
}

function mul(A: Mat3, B: Mat3): Mat3 {
  const out = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) out[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
  return out;
}

/** Перенос в центр масс и масштаб до среднего расстояния √2: без этого метод наименьших квадратов плохо обусловлен. */
function normalizer(pts: Pt[]): Mat3 | null {
  const n = pts.length;
  const cx = pts.reduce((s, p) => s + p[0], 0) / n;
  const cy = pts.reduce((s, p) => s + p[1], 0) / n;
  const d = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / n;
  if (!(d > 1e-12)) return null;
  const k = Math.SQRT2 / d;
  return [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1];
}

/** Несколько шагов Левенберга — Марквардта по ошибке на кадре (алгебраическое решение для вида сбоку грубовато). */
function refine(h: number[], s: Pt[], d: Pt[]): number[] {
  const cost = (k: number[]) => {
    let c = 0;
    for (let i = 0; i < s.length; i++) {
      const [x, y] = s[i];
      const w = k[6] * x + k[7] * y + 1;
      c += ((k[0] * x + k[1] * y + k[2]) / w - d[i][0]) ** 2 + ((k[3] * x + k[4] * y + k[5]) / w - d[i][1]) ** 2;
    }
    return c;
  };
  let cur = h.slice();
  let c0 = cost(cur);
  let lambda = 1e-3;
  for (let it = 0; it < 20; it++) {
    const JtJ = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Jtr = new Array(8).fill(0);
    for (let i = 0; i < s.length; i++) {
      const [x, y] = s[i];
      const w = cur[6] * x + cur[7] * y + 1;
      const u = (cur[0] * x + cur[1] * y + cur[2]) / w;
      const v = (cur[3] * x + cur[4] * y + cur[5]) / w;
      const ju = [x / w, y / w, 1 / w, 0, 0, 0, (-u * x) / w, (-u * y) / w];
      const jv = [0, 0, 0, x / w, y / w, 1 / w, (-v * x) / w, (-v * y) / w];
      const ru = u - d[i][0];
      const rv = v - d[i][1];
      for (let a = 0; a < 8; a++) {
        Jtr[a] += ju[a] * ru + jv[a] * rv;
        for (let b = 0; b < 8; b++) JtJ[a][b] += ju[a] * ju[b] + jv[a] * jv[b];
      }
    }
    const step = solve(JtJ.map((r, i) => r.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v))), Jtr.map((v) => -v));
    if (!step) break;
    const next = cur.map((v, i) => v + step[i]);
    const c1 = cost(next);
    if (Number.isFinite(c1) && c1 < c0) {
      cur = next;
      lambda = Math.max(lambda / 10, 1e-9);
      if (c0 - c1 < 1e-14 * (1 + c0)) break;
      c0 = c1;
    } else {
      lambda *= 10;
      if (lambda > 1e6) break;
    }
  }
  return cur;
}

/**
 * Гомография src → dst по 4 и больше парам точек (метод наименьших квадратов, как cv2.findHomography на сервере).
 * Масштаб такой, что у центра масс src третья координата равна 1: центр поставленных точек всегда перед камерой.
 * null, если точки вырождены (три из четырех на одной прямой и т. п.).
 */
export function homographyN(src: Pt[], dst: Pt[]): Mat3 | null {
  const n = src.length;
  if (n < 4 || dst.length !== n) return null;
  const T1 = normalizer(src);
  const T2 = normalizer(dst);
  if (!T1 || !T2) return null;
  const s = src.map((p) => applyH(T1, p)!);
  const d = dst.map((p) => applyH(T2, p)!);
  // нормальные уравнения AᵀA h = Aᵀb для h33 = 1 (в нормированных координатах центр src = начало координат)
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
  const Atb = new Array(8).fill(0);
  const add = (row: number[], b: number) => {
    for (let i = 0; i < 8; i++) {
      Atb[i] += row[i] * b;
      for (let j = 0; j < 8; j++) AtA[i][j] += row[i] * row[j];
    }
  };
  for (let i = 0; i < n; i++) {
    const [x, y] = s[i];
    const [u, v] = d[i];
    add([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    add([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }
  // вырожденную систему видно по маленькому главному элементу: масштабируем порог по размеру матрицы
  const scale = Math.max(...AtA.map((r, i) => Math.abs(r[i])));
  const h0 = solve(AtA.map((r) => r.map((v) => v / scale)), Atb.map((v) => v / scale));
  if (!h0 || h0.some((k) => !Number.isFinite(k))) return null;
  const Hn = [...(n > 4 ? refine(h0, s, d) : h0), 1] as Mat3;
  const T2i = invert(T2);
  if (!T2i) return null;
  const H = mul(mul(T2i, Hn), T1);
  const det = H[0] * (H[4] * H[8] - H[5] * H[7]) - H[1] * (H[3] * H[8] - H[5] * H[6]) + H[2] * (H[3] * H[7] - H[4] * H[6]);
  const norm = Math.hypot(...H);
  if (!(norm > 0) || Math.abs(det) / norm ** 3 < 1e-10) return null;
  // три точки на одной прямой у src при n = 4 дают решаемую, но бессмысленную систему
  if (!hasGeneralQuad(src, 1e-9)) return null;
  const cx = src.reduce((a, p) => a + p[0], 0) / n;
  const cy = src.reduce((a, p) => a + p[1], 0) / n;
  const w = H[6] * cx + H[7] * cy + H[8];
  if (Math.abs(w) < 1e-12) return null;
  return H.map((v) => v / w) as Mat3;
}

/** Третья однородная координата точки корта: знак говорит, перед камерой точка или за ней. */
export const wOf = (H: Mat3, [x, y]: Pt) => H[6] * x + H[7] * y + H[8];

/** Знак w у точек перед камерой: берем по поставленным точкам, они все на кадре. */
export function frontSign(H: Mat3, pts: Pt[]): 1 | -1 {
  return pts.reduce((s, p) => s + Math.sign(wOf(H, p)), 0) >= 0 ? 1 : -1;
}

export type PointsProblem = { kind: "few" | "same" | "court-line" | "img-line" | "twisted" | "outlier"; points: number[] };

/** Что не так с поставленными точками (индексы точек в points), или null. Правила как на сервере. */
export function courtPointsProblem(court: Pt[], img: Pt[]): PointsProblem | null {
  const n = court.length;
  if (n < 4) return { kind: "few", points: [] };
  for (const [i, j] of combos(n, 2)) {
    if (Math.hypot(court[i][0] - court[j][0], court[i][1] - court[j][1]) < SAME_POINT_M) return { kind: "same", points: [i, j] };
  }
  const quads = [...generalQuads(court, COLLINEAR_M)];
  if (!quads.length) {
    for (const t of combos(n, 3)) if (triangleHeight(court[t[0]], court[t[1]], court[t[2]]) < COLLINEAR_M) return { kind: "court-line", points: t };
    return { kind: "court-line", points: [] };
  }
  for (const q of quads) {
    for (const [i, j, k] of combos(4, 3)) {
      const t = [q[i], q[j], q[k]];
      if (triangleHeight(img[t[0]], img[t[1]], img[t[2]]) < COLLINEAR_IMG) return { kind: "img-line", points: t };
    }
  }
  const H = homographyN(court, img);
  if (!H) return { kind: "img-line", points: [] };
  const ws = court.map((p) => wOf(H, p));
  const pos = ws.filter((w) => w > 0).length;
  if (pos !== 0 && pos !== n) {
    const minority = pos * 2 < n ? 1 : -1;
    return { kind: "twisted", points: ws.map((w, i) => (Math.sign(w) === minority ? i : -1)).filter((i) => i >= 0) };
  }
  if (n > 4) {
    const errs = court.map((p, i) => {
      const q = applyH(H, p);
      return q ? Math.hypot(q[0] - img[i][0], q[1] - img[i][1]) : Infinity;
    });
    const worst = errs.indexOf(Math.max(...errs));
    if (errs[worst] > MAX_REPROJ) return { kind: "outlier", points: [worst] };
  }
  return null;
}

type Box = [number, number, number, number]; // x0 y0 x1 y1

/** Отрезок кадра, обрезанный прямоугольником (Лян — Барски). */
function clipToBox(a: Pt, b: Pt, [x0, y0, x1, y1]: Box): [Pt, Pt] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const edges: [number, number][] = [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return null;
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]];
}

/**
 * Отрезок корта a–b на кадре: часть за камерой (знак w не как у front) отбрасываем,
 * остальное проецируем и обрезаем прямоугольником box. null, если ничего не видно.
 */
export function clipSegment(H: Mat3, front: 1 | -1, a: Pt, b: Pt, box: Box): [Pt, Pt] | null {
  const wa = front * wOf(H, a);
  const wb = front * wOf(H, b);
  const eps = 1e-6 * (Math.abs(wa) + Math.abs(wb));
  if (wa < eps && wb < eps) return null;
  const at = (t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  let p = a;
  let q = b;
  if (wa < eps) p = at((eps - wa) / (wb - wa));
  if (wb < eps) q = at((eps - wa) / (wb - wa));
  const pa = applyH(H, p);
  const pb = applyH(H, q);
  return pa && pb ? clipToBox(pa, pb, box) : null;
}

/** Многоугольник корта на кадре: без части за камерой, обрезанный прямоугольником box. */
export function clipPolygon(H: Mat3, front: 1 | -1, poly: Pt[], box: Box): Pt[] {
  // 1) в координатах корта по полуплоскости w > eps
  const ws = poly.map((p) => front * wOf(H, p));
  const eps = 1e-6 * Math.max(...ws.map(Math.abs));
  const inFront: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const [a, b, wa, wb] = [poly[i], poly[j], ws[i], ws[j]];
    if (wa >= eps) inFront.push(a);
    if ((wa >= eps) !== (wb >= eps)) {
      const t = (eps - wa) / (wb - wa);
      inFront.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  let out = inFront.map((p) => applyH(H, p)).filter(Boolean) as Pt[];
  // 2) на кадре по четырем сторонам прямоугольника (Сазерленд — Ходжмен)
  const [x0, y0, x1, y1] = box;
  const sides: [(p: Pt) => number][] = [[(p) => p[0] - x0], [(p) => x1 - p[0]], [(p) => p[1] - y0], [(p) => y1 - p[1]]];
  for (const [f] of sides) {
    if (!out.length) break;
    const next: Pt[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      const b = out[(i + 1) % out.length];
      const fa = f(a);
      const fb = f(b);
      if (fa >= 0) next.push(a);
      if ((fa >= 0) !== (fb >= 0)) {
        const t = fa / (fa - fb);
        next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    out = next;
  }
  return out;
}
