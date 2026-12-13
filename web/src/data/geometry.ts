import type { XY } from "./game"

// Always keep the physical corners, including those outside the image. A separate
// set of four visible line intersections can be used as control points.
export const unit: XY[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
]
export const singles = 0.46 / 6.1,
  short = 0.5 - 1.98 / 13.4,
  long = 0.76 / 13.4
const turn = ([x, y]: XY, [u, v]: XY, [a, b]: XY) => (u - x) * (b - v) - (v - y) * (a - u)
export function validCourt(points: XY[]) {
  return (
    points.length === 4 &&
    points.every(
      ([x, y], i) =>
        x >= -7 &&
        x <= 8 &&
        y >= -7 &&
        y <= 8 &&
        turn(points[i], points[(i + 1) % 4], points[(i + 2) % 4]) > 1e-6,
    ) &&
    turn(points[0], points[1], points[2]) + turn(points[0], points[2], points[3]) >= 0.02
  )
}
function matrix([[a, b], [c, d], [e, f], [g, h]]: XY[]) {
  const dx = c - e,
    ex = g - e,
    dy = d - f,
    ey = h - f,
    rx = a - c + e - g,
    ry = b - d + f - h,
    det = dx * ey - ex * dy
  const u = (rx * ey - ex * ry) / det,
    v = (dx * ry - rx * dy) / det
  return [c - a + u * c, g - a + v * g, a, d - b + u * d, h - b + v * h, b, u, v]
}
function project(coefficients: number[], [x, y]: XY): XY {
  const [a, b, c, d, e, f, u, v] = coefficients
  const z = 1 + u * x + v * y
  return [(a * x + b * y + c) / z, (d * x + e * y + f) / z]
}
export function mapPoint(quad: XY[], point: XY): XY {
  return project(matrix(quad), point)
}

// The camera matrix belongs to one measured frame. A missing, inverted or
// off-screen patch is safer left blank than projected onto a different view.
export function zonePolygon(frame: number[] | undefined, cell: number): XY[] {
  if (
    !frame ||
    frame.length !== 9 ||
    !frame.every(Number.isFinite) ||
    !Number.isInteger(cell) ||
    cell < 0 ||
    cell >= 12
  )
    return []
  const x = (cell % 2) / 2,
    row = Math.floor(cell / 2)
  const patch: XY[] = [
    [x, row / 6],
    [x + 0.5, row / 6],
    [x + 0.5, (row + 1) / 6],
    [x, (row + 1) / 6],
  ]
  // Clip in the court plane, before dividing by depth. A phone at the
  // sideline can see most of a zone while one corner is behind the camera.
  // Sutherland–Hodgman clipping keeps the visible half-planes finite.
  const coefficients = frame.slice(1)
  const [a, b, c, d, e, f, g, h] = coefficients
  const depth = (u: number, v: number) => 1 + g * u + h * v
  const px = (u: number, v: number) => a * u + b * v + c
  const py = (u: number, v: number) => d * u + e * v + f
  const boundaries: ((u: number, v: number) => number)[] = [
    (u, v) => depth(u, v) - 1e-6,
    px,
    (u, v) => depth(u, v) - px(u, v),
    py,
    (u, v) => depth(u, v) - py(u, v),
  ]
  let clipped = patch
  for (const distance of boundaries) {
    const next: XY[] = []
    let previous = clipped[clipped.length - 1]
    let start = distance(...previous)
    for (const point of clipped) {
      const end = distance(...point)
      if ((start < 0 && end > 0) || (start > 0 && end < 0)) {
        const t = start / (start - end)
        next.push([previous[0] + t * (point[0] - previous[0]), previous[1] + t * (point[1] - previous[1])])
      }
      if (end >= 0) next.push(point)
      previous = point
      start = end
    }
    if (next.length < 3) return []
    clipped = next
  }
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  const points = clipped.map((p): XY => {
    const [u, v] = project(coefficients, p)
    return [clamp(u), clamp(v)]
  })
  // Projective maps preserve convexity at positive depth. Signed area
  // also rejects flipped and degenerate matrices after clipping.
  let area = 0
  for (let i = 2; i < points.length; i++) area += turn(points[0], points[i - 1], points[i])
  return area > 1e-8 ? points : []
}
export function adjustCourt(anchors: XY[], marks: XY[]): XY[] {
  const [a, b, c, d, e, f, u, v] = matrix(anchors)
  return unit.map(([x, y]) => {
    const dx = x - c,
      dy = y - f,
      p = a - u * x,
      q = b - v * x,
      s = d - u * y,
      t = e - v * y
    const det = p * t - s * q
    return mapPoint(marks, [(dx * t - dy * q) / det, (dy * p - dx * s) / det])
  })
}
export function visibleKnots(quad: XY[]) {
  if (!validCourt(quad)) return []
  const inFrame = ([x, y]: XY) => x > 0.065 && x < 0.935 && y > 0.09 && y < 0.91
  if (quad.every(inFrame)) return unit
  const grid: XY[] = []
  for (const x of [0, singles, 0.5, 1 - singles, 1])
    for (const y of [0, long, short, 1 - short, 1 - long, 1])
      if (inFrame(mapPoint(quad, [x, y]))) grid.push([x, y])
  // Maximize both the covered area and the smallest triangle. This avoids
  // selecting three almost-collinear handles at the far end of a tilted court.
  const pts = grid.map((g) => mapPoint(quad, g))
  let best = 0.001,
    chosen: XY[] = []
  for (let a = 0; a < pts.length; a++)
    for (let b = a + 1; b < pts.length; b++)
      for (let c = b + 1; c < pts.length; c++)
        for (let d = c + 1; d < pts.length; d++) {
          const indices = [a, b, c, d]
          const x = (pts[a][0] + pts[b][0] + pts[c][0] + pts[d][0]) / 4
          const y = (pts[a][1] + pts[b][1] + pts[c][1] + pts[d][1]) / 4
          const angle = (i: number) => Math.atan2(pts[i][1] - y, pts[i][0] - x)
          indices.sort((i, j) => angle(i) - angle(j))
          const poly = indices.map((i) => pts[i])
          const turns = poly.map((p, i) => turn(p, poly[(i + 1) % 4], poly[(i + 2) % 4]))
          const score = Math.min(...turns) * (turns[0] + turns[2])
          if (score > best) {
            best = score
            chosen = indices.map((i) => grid[i])
          }
        }
  return chosen
}
