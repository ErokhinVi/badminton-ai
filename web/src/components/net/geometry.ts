import { Matrix4 } from "three/src/math/Matrix4.js"
import { Vector3 } from "three/src/math/Vector3.js"

export type Contact = [depth: number, x: number, height: number, arc: number]
export type Rally = {
  name: string
  score: string
  game: number
  labels: string[]
  hits: number[]
  times: number[]
  path: Contact[]
  end: number
}
export type Point3 = [x: number, depth: number, height: number]
export type XY = [number, number]
export const WIDTH = 6.1
export const MID = 6.7
export const W = 720
export const H = 468
export const clamp = (x: number) => Math.min(1, Math.max(0, x))
export const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x))
export const round = (x: number) => Math.round(x * 100) / 100

// BWF 1.10 fixes the endpoints and centre. A shallow parabola models the sag.
export function tape(x: number) {
  return 1.524 + 0.026 * (x / (WIDTH / 2) - 1) ** 2
}

// Demonstration only. Real footage reports camera-space shuttle points, not altitude.
export function sample(r: Rally, hit: number, t: number): Point3 {
  const [d, x, z, arc] = r.path[hit]
  const [to, tx, tz] = r.path[hit + 1]
  return [x + t * (tx - x), d + t * (to - d), z + t * (tz - z) + 4 * arc * t * (1 - t)]
}
export function shotAt(r: Rally, t: number) {
  const next = r.times.findIndex((v) => v > t)
  return next < 0 ? r.hits.length - 1 : Math.max(0, next - 1)
}
export function crossing(r: Rally, i: number) {
  const start = r.path[i][0]
  const u = (MID - start) / (r.path[i + 1][0] - start)
  const point = sample(r, i, u)
  const height = Math.round((point[2] - tape(point[0])) * 100)
  return { point, height, time: r.times[i] + u * r.hits[i] }
}

// The camera starts at an orthographic elevation. Its perspective increases
// as it orbits the net. One matrix projects the mesh, flight and hit targets.
// The fixed frustum is independent of the selected shot, so seeking never pans.
export function camera(progress: number, live = false) {
  // A linear orbit foreshortens the net too abruptly near the front view.
  // Distribute that change across the gesture without delaying its reversal.
  const u = clamp(progress)
  const p = live ? u : u * (0.38 + 0.62 * u)
  const turn = live ? 0.58 + p * 0.88 : 1.05 * p
  const lift = live ? 0.46 + p * 0.77 : 0.26 * p + 0.41 * p ** 2
  const k = live ? (1 - p * 0.8) / 25 : p / 24
  const matrix = new Matrix4()
    .makeRotationX(lift)
    .multiply(new Matrix4().makeRotationY(-turn))
    .multiply(new Matrix4().makeTranslation(-WIDTH / 2, 0, 0))
  const v = new Vector3()
  function world(x: number, depth: number, z: number) {
    v.set(x, z, MID - depth).applyMatrix4(matrix)
    return v.multiplyScalar(1 / (1 - k * v.z))
  }
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity
  function include(x: number, d: number, z: number) {
    const { x: a, y } = world(x, d, z)
    x0 = Math.min(x0, a)
    x1 = Math.max(x1, a)
    y0 = Math.min(y0, y)
    y1 = Math.max(y1, y)
  }
  for (const x of [0, WIDTH]) {
    for (const d of [0, 2 * MID]) {
      include(x, d, 0)
      if (!live) include(x, d, 2.8)
    }
    include(x, MID, live ? 1.55 : 4.32)
  }
  const pad = live ? 38 : 54 - 22 * p
  const scale = Math.min((W - pad * 2) / (x1 - x0), (H - (live ? 70 : 36)) / (y1 - y0))
  const tx = (W - scale * (x0 + x1)) / 2
  // Mobile markers extend 48 px above the foot and only 12 px below.
  const ty = (H + scale * (y0 + y1)) / 2 + (live ? 14 : 0)
  function project(x: number, depth: number, z: number): XY {
    const a = world(x, depth, z)
    return [round(tx + scale * a.x), round(ty - scale * a.y)]
  }
  return { project, scale, turn, lift }
}

export type Project = ReturnType<typeof camera>["project"]
export function line(project: Project, ...points: Point3[]) {
  return "M" + points.map((a) => project(...a).join(",")).join("L")
}
export function curve(project: Project, f: (u: number) => Point3, steps: number, end = 1) {
  let path = ""
  for (let j = 0; j <= steps; j++) {
    const pt = project(...f((j * end) / steps))
    path += (j ? "L" : "M") + pt.join(",")
  }
  return path
}
