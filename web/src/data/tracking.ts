import { lower, slice, zone, type Foot, type Point, type Rally, type ReportData, type XY } from "./game"

export const WIDTH = 6.1
export const LENGTH = 13.4
export type Pair = [number, number]
export type Window = Pick<Rally, "start" | "end">
export type Track = { foot: Foot; opacity: number }
export type PairPoint = [time: number, meters: number, a: Foot, b: Foot]
const formats = new Map<number, Intl.NumberFormat>()
export function number(v: number, precision = 1) {
  if (!formats.has(precision))
    formats.set(
      precision,
      new Intl.NumberFormat("ru-RU", {
        maximumFractionDigits: precision,
        minimumFractionDigits: precision,
      }),
    )
  // The same 1.65 m step can be 1.6499999999999997 after projection onto the court.
  return formats.get(precision)!.format(Math.round(v * 1e8) / 1e8)
}
export const meters = (v: number) => number(v) + " м"
export const valid = (p: Foot): p is Foot & { 4: number; 5: number } =>
  p[4] !== null && p[5] !== null && Number.isFinite(p[4]) && Number.isFinite(p[5]) && zone(p) >= 0
export function distance(a: Foot, b: Foot) {
  if (!valid(a) || !valid(b) || (a[5] - 0.5) * (b[5] - 0.5) < 0) return null
  return Math.hypot((a[4] - b[4]) * WIDTH, (a[5] - b[5]) * LENGTH)
}

export function groupTracks(players: Foot[], count: number) {
  const tracks = Array.from({ length: count }, (): Foot[] => [])
  for (const p of players) tracks[p[1]]?.push(p)
  return tracks
}

// Only simultaneous measured positions enter the numbers, never animated frames.
export function pairSamples(players: Foot[], pair: Pair, r: Window) {
  const samples: PairPoint[] = []
  let a: Foot | undefined, b: Foot | undefined
  for (let i = lower(players, r.start); i < players.length && players[i][0] < r.end; i++) {
    const p = players[i]
    if (p[1] === pair[0]) a = p
    if (p[1] === pair[1]) b = p
    if (!a || !b || a[0] !== b[0]) continue
    const d = distance(a, b)
    if (d !== null) samples.push([a[0], d, a, b])
    a = b = undefined
  }
  return samples
}

// Compare sides across simultaneous observations, never against a single
// frame. Sides can change after a game without the partnership changing.
function partnerOf(data: ReportData, player: number, minVotes: number) {
  const votes = [0, 0, 0, 0]
  for (const r of data.rallies) {
    let time = -1,
      near: number[] = [],
      far: number[] = []
    for (const p of slice(data.players, r.start, r.end)) {
      if (time !== p[0]) {
        time = p[0]
        near = []
        far = []
      }
      if (!valid(p)) continue
      ;(p[5] < 0.5 ? far : near).push(p[1])
      if (near.length === 2 && far.length === 2) {
        const partner = (near.includes(player) ? near : far).find((id) => id !== player)
        if (partner !== undefined) votes[partner]++
      }
    }
    if (Math.max(...votes) >= 64) break
  }
  const best = Math.max(...votes)
  if (best < minVotes || best < votes.reduce((sum, n) => sum + n, 0) * 0.8) return
  return votes.indexOf(best)
}

export function conflictingPartner(data: ReportData, count: number) {
  if (count !== 4 || data.me === null || data.mate === null) return false
  const found = partnerOf(data, data.me, 8)
  return found !== undefined && found !== data.mate
}

// An anonymous match can show both pairs without saving a player identity.
export function teams(data: ReportData, count: number): Pair[] {
  if (count !== 4 || conflictingPartner(data, count)) return []
  const me = data.me ?? 0
  const mate = data.mate ?? partnerOf(data, me, 3)
  if (mate === undefined || mate === me) return []
  const other = [0, 1, 2, 3].filter((id) => id !== me && id !== mate)
  return [
    [me, mate],
    [other[0], other[1]],
  ]
}

// A monotone Hermite segment. The tangent goes to zero at a reversal so the
// interpolated path cannot overshoot either end, even on an irregular clock.
function curve(a: number, b: number, before: number | undefined, after: number | undefined, t: number) {
  const d = b - a
  if (d === 0) return a
  const slope = (v: number) => (v * d <= 0 ? 0 : (2 * v * d) / (d + v))
  const left = before == null ? d : slope(a - before)
  const right = after == null ? d : slope(after - b)
  return a + t * (d + (1 - t) * ((1 - t) * (left - d) + t * (d - right)))
}

function peers(a: Foot | undefined, b: Foot | undefined, r: Window): boolean {
  if (!a || !b || a[0] < r.start || b[0] >= r.end || a[1] !== b[1]) return false
  const dt = b[0] - a[0]
  if (dt <= 0 || dt > 0.41 || Math.hypot(a[2] - b[2], a[3] - b[3]) > Math.min(0.23, dt * 1.15)) return false
  const d = distance(a, b)
  return valid(a) && valid(b) ? d !== null && d < Math.min(2.1, dt * 8.5 + 0.18) : !valid(a) && !valid(b)
}

function soften(track: Foot[], i: number, r: Window): Foot {
  const a = track[i - 1],
    p = track[i],
    b = track[i + 1]
  if (!peers(a, p, r) || !peers(p, b, r) || b[0] - a[0] > 0.35) return p
  const copy: Foot = [...p]
  const u = (p[0] - a[0]) / (b[0] - a[0])
  for (const k of [2, 3, 4, 5] as const) {
    if (p[k] === null || a[k] === null || b[k] === null) continue
    copy[k] = p[k] * 0.54 + 0.46 * (a[k] + (b[k] - a[k]) * u)
  }
  return copy
}

type Sampling = "visual" | "measurement"

export function playerAt(track: Foot[], t: number, r: Window, mode: Sampling = "visual"): Track | undefined {
  if (t < r.start || t >= r.end) return
  const j = lower(track, t)
  const a = track[j - 1],
    b = track[j]
  // Light smoothing stabilises a marker over the video, but must never
  // displace a recorded court measurement. Allow the same 6 ms seek
  // tolerance as distanceAt, limited to this rally.
  if (mode === "measurement") {
    const near = !a || (b && b[0] - t < t - a[0]) ? b : a
    if (near && near[0] >= r.start && near[0] < r.end && Math.abs(near[0] - t) < 0.006)
      return { foot: near, opacity: 1 }
  }
  if (!peers(a, b, r)) {
    const da = a && a[0] >= r.start ? t - a[0] : Infinity
    const db = b && b[0] < r.end ? b[0] - t : Infinity
    const ahead = db < da
    const fade = ahead ? db / 0.125 : da / 0.185
    if (fade >= 1) return
    const i = ahead ? j : j - 1
    return { foot: mode === "measurement" ? track[i] : soften(track, i, r), opacity: 1 - fade ** 2 }
  }
  const first = mode === "measurement" ? a : soften(track, j - 1, r),
    last = mode === "measurement" ? b : soften(track, j, r)
  const left = peers(track[j - 2], a, r) ? track[j - 2] : undefined
  const right = peers(b, track[j + 1], r) ? track[j + 1] : undefined
  const f = (t - a[0]) / (b[0] - a[0])
  const p: Foot = [...first]
  p[0] = t
  for (const k of [2, 3, 4, 5] as const) {
    if (first[k] !== null && last[k] !== null)
      p[k] = curve(first[k], last[k], left?.[k] ?? undefined, right?.[k] ?? undefined, f)
  }
  return { foot: p, opacity: 1 }
}

export function visibleFeet(tracks: Foot[][], t: number, r: Window, mode: Sampling = "visual") {
  return tracks.map((track) => playerAt(track, t, r, mode)).filter((p): p is Track => !!p)
}

// Pin the readout to measured values at each sample. Smoothing a player's
// silhouette for display must not change the chart's extrema.
export function distanceAt(samples: PairPoint[], t: number, r: Window) {
  if (!samples.length || t < r.start || t >= r.end) return null
  const i = lower(samples, t)
  const a = samples[i - 1],
    b = samples[i]
  if (a && t - a[0] < 0.006) return a[1]
  if (b && b[0] - t < 0.006) return b[1]
  if (a && b && peers(a[2], b[2], r) && peers(a[3], b[3], r)) {
    const u = (t - a[0]) / (b[0] - a[0])
    return curve(a[1], b[1], samples[i - 2]?.[1], samples[i + 1]?.[1], u)
  }
  if (a && t - a[0] < 0.075) return a[1]
  if (b && b[0] - t < 0.045) return b[1]
  return null
}

// Some media backends update currentTime on a coarse (~60 ms) clock.
// Follow the display between updates, correcting on each fresh timestamp.
// Stay within two source frames of the media clock even during a stall.
export function presentationClock() {
  let observed = -1,
    previous = -1,
    painted = -1
  function reset() {
    observed = previous = painted = -1
  }
  function sample(t: number, now: number, rate: number, decoded = -1) {
    const elapsed = (now - previous) / 1000
    const predicted = painted + rate * elapsed
    const seek =
      previous < 0 || elapsed < 0 || elapsed > 0.15 || Math.abs(predicted - t) > 0.12 || t < observed - 0.04
    if (seek) painted = t
    else {
      const correction = t === observed ? 0 : (t - predicted) * 0.32
      const ceiling =
        decoded < 0 || Math.abs(t - decoded) > 0.14 ? t + 2 / 30 : Math.min(t + 2 / 30, decoded + 2 / 30)
      painted = Math.max(painted, Math.min(ceiling, predicted + correction))
    }
    observed = t
    previous = now
    return painted
  }
  return { sample, reset }
}

// Primary and secondary observations are kept separate in the report. Never
// pass playback-only points to the impact counter or change a measured value.
export function playbackPath(data: Pick<ReportData, "shuttle" | "flight">, replay?: readonly Point[]) {
  if (!data.flight?.length && !replay?.length) return data.shuttle
  const points = new Map<number, Point>()
  for (const p of replay ?? []) points.set(p[0], p)
  for (const p of data.flight ?? []) points.set(p[0], p)
  for (const p of data.shuttle) points.set(p[0], p)
  return [...points.values()].sort((a, b) => a[0] - b[0])
}

// A smash in a side view may cross more than a tenth of the image
// between frames. Require a continuation on the same line. A distant
// detection by itself is never enough to join two parts of the picture.
function fastReturn(points: Point[], i: number, r: Window) {
  const a = points[i],
    b = points[i + 1]
  const dt = b[0] - a[0],
    dx = b[1] - a[1],
    dy = b[2] - a[2]
  const step = Math.hypot(dx, dy)
  if (dt <= 0 || dt > 0.085 || step > Math.min(0.29, dt * 4.6) || Math.abs(dx) < 0.075) return false
  for (const side of [-1, 1]) {
    const start = side === 1 ? i + 1 : i
    const next = points[start + side],
      last = points[start + side * 2]
    if (!next || !last || last[0] < r.start || last[0] >= r.end) continue
    const edge = points[start]
    if (Math.abs(last[0] - edge[0]) > 0.115) continue
    const agrees = (p: Point, q: Point) => {
      const gap = (q[0] - p[0]) * side
      if (gap <= 0 || gap > 0.078) return false
      const x = (q[1] - p[1]) * side,
        y = (q[2] - p[2]) * side
      const advance = (dx * x + dy * y) / step
      const ratio = (advance * dt) / (gap * step)
      return ratio > 0.22 && ratio < 1.6 && Math.abs(dx * y - dy * x) / step < 0.012 + advance * 0.23
    }
    if (agrees(edge, next) && agrees(next, last)) return true
  }
  return false
}

// A fast return can slow down sharply against a light wall. Only use
// a drag curve if the measured speeds, displacement and vertical motion
// agree on both sides. The dashed segment remains a playback estimate.
function slowingFlight(p: Point, a: Point, b: Point, q: Point) {
  const dt = b[0] - a[0],
    left = a[0] - p[0],
    right = q[0] - b[0]
  if (
    dt < 0.15 ||
    dt > 0.27 ||
    Math.min(left, right) < 0.025 ||
    Math.max(left, right) > 0.045 ||
    Math.min(a[3], b[3], p[3], q[3]) < 0.37 ||
    Math.min(a[2], b[2]) < 0.09
  )
    return
  const vx = (a[1] - p[1]) / left,
    end = (q[1] - b[1]) / right
  const dx = b[1] - a[1],
    dy = b[2] - a[2]
  const ratio = vx / end
  if (!(ratio > 2 && ratio < 6.4) || Math.abs(vx) < 0.72 || vx * dx <= 0 || Math.abs(dx) < 0.082) return
  const distance = (vx * dt * Math.log(ratio)) / (ratio - 1)
  if (Math.abs(distance - dx) > 0.008 + 0.16 * Math.abs(dx)) return
  const vy = (a[2] - p[2]) / left,
    last = (q[2] - b[2]) / right
  const drop = 0.5 * dt * (last - vy / ratio)
  if (drop < 0 || drop > dt * dt * 1.6 || Math.abs(dy - (vy * dx) / vx - drop) > 0.026) return
  return { ratio, drop }
}

// Longer gaps need continuing motion at *both* ends. A reversing horizontal
// velocity can be a contact. Never draw through it, a camera cut or a new rally.
function span(points: Point[], i: number, r: Window) {
  const a = points[i],
    b = points[i + 1]
  if (!a || !b || a[0] < r.start || b[0] >= r.end) return false
  const dt = b[0] - a[0]
  if (dt > 0.106 && Math.max(a[2], b[2]) < 0.08) {
    const p = points[i - 1],
      q = points[i + 2]
    if (p && q && p[0] >= r.start && q[0] < r.end && connected(p, a) && connected(b, q)) {
      // Do not pin a cropped high clear to the ceiling.
      const rise = (a[2] - p[2]) / (a[0] - p[0])
      const fall = (q[2] - b[2]) / (q[0] - b[0])
      if ((a[2] + b[2]) / 2 + (dt * (rise - fall)) / 8 < 0) return false
    }
  }
  if (connected(a, b) || fastReturn(points, i, r)) return true
  if (dt < 0.125 || dt > 0.55 || Math.min(a[3], b[3]) < 0.31) return false
  const p = points[i - 2],
    q = points[i + 3]
  if (!p || !q || p[0] < r.start || q[0] >= r.end || a[0] - p[0] > 0.145 || q[0] - b[0] > 0.145) return false
  if (slowingFlight(points[i - 1], a, b, points[i + 2])) return true
  const dx = (b[1] - a[1]) / dt,
    dy = (b[2] - a[2]) / dt
  const ux = (a[1] - p[1]) / (a[0] - p[0]),
    uy = (a[2] - p[2]) / (a[0] - p[0])
  const vx = (q[1] - b[1]) / (q[0] - b[0]),
    vy = (q[2] - b[2]) / (q[0] - b[0])
  if (Math.min(dx * ux, dx * vx) < -0.006 || Math.hypot(dx, dy) > 2.35 || uy - vy > 0.36) return false
  if (
    Math.abs(dx - (ux + vx) / 2) > 0.15 + Math.abs(dx) * 0.45 ||
    Math.abs(dy - (uy + vy) / 2) > 0.24 + Math.abs(dy) * 0.38
  )
    return false
  if (Math.abs(dx) < 0.045 && Math.abs(uy - vy) < 0.12 && Math.abs(dy) < 0.15) return false
  return true
}
// On a short occlusion the visible velocities before and after a return
// sometimes meet inside the gap. A straight line would miss the racket.
// This is a playback estimate. It is never a measured hit or a score input.
function returnArc(p: Point, a: Point, b: Point, q: Point, u: number): XY | undefined {
  const dt = b[0] - a[0],
    left = a[0] - p[0],
    right = q[0] - b[0]
  if (dt > 0.205 || Math.min(left, right) < 0.02 || Math.max(left, right) > 0.071) return
  if (Math.min(p[3], a[3], b[3], q[3]) < 0.4) return
  const ax = ((a[1] - p[1]) * dt) / left,
    ay = ((a[2] - p[2]) * dt) / left
  const bx = ((q[1] - b[1]) * dt) / right,
    by = ((q[2] - b[2]) * dt) / right
  const dx = ax - bx,
    dy = ay - by
  if (ax * bx >= -0.035 * dt * dt && dy <= 0.85 * dt) return
  const rx = b[1] - a[1] - bx,
    ry = b[2] - a[2] - by
  const turn = (rx * dx + ry * dy) / (dx * dx + dy * dy)
  if (turn <= 0 || turn >= 1 || Math.hypot(rx - turn * dx, ry - turn * dy) > 0.015) return
  // The change of direction and both ends must all be inside the picture.
  const inside = (axis: 1 | 2, delta: number) => {
    const value = a[axis] + turn * (b[axis] - a[axis] + (1 - turn) * delta)
    return value >= 0 && value <= 1
  }
  if (!inside(1, dx) || !inside(2, dy)) return
  const offset = Math.min((1 - turn) * u, turn * (1 - u))
  return [a[1] + u * (b[1] - a[1]) + offset * dx, a[2] + u * (b[2] - a[2]) + offset * dy]
}

function arc(a: Point, b: Point, prev: Point | undefined, next: Point | undefined, u: number): XY {
  const dt = b[0] - a[0]
  if (prev && next && dt > 0.05) {
    const turn = returnArc(prev, a, b, next, u)
    if (turn) return turn
    const slow = slowingFlight(prev, a, b, next)
    if (slow) {
      const f = Math.log1p(u * (slow.ratio - 1)) / Math.log(slow.ratio)
      return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f + slow.drop * (u * u - f)]
    }
    // Time-scaled cubic Hermite keeps launch, apex and descent continuous
    // even when one observation is separated by several video frames.
    const coord = (axis: 1 | 2) => {
      const change = b[axis] - a[axis]
      // Center each slope on the boundary of the gap, even if the adjacent
      // samples are farther apart on one side of the arc than on the other.
      const leftDt = a[0] - prev[0]
      const rightDt = next[0] - b[0]
      const begin = ((a[axis] - prev[axis]) * dt) / leftDt
      const end = ((next[axis] - b[axis]) * dt) / rightDt
      const left = change + ((begin - change) * dt) / (dt + leftDt)
      const right = change + ((end - change) * dt) / (dt + rightDt)
      // A lob can have its apex between the two observations. A horizontal
      // return beyond the endpoints needs the measured turn above.
      const cap = axis === 1 ? 0 : Math.min(0.11, dt * dt * 0.8)
      const estimate = a[axis] + u * (change + (1 - u) * ((1 - u) * (left - change) + u * (change - right)))
      return Math.max(
        0.002,
        Math.min(
          0.998,
          Math.max(Math.min(a[axis], b[axis]) - cap, Math.min(Math.max(a[axis], b[axis]) + cap, estimate)),
        ),
      )
    }
    return [coord(1), coord(2)]
  }
  return [curve(a[1], b[1], prev?.[1], next?.[1], u), curve(a[2], b[2], prev?.[2], next?.[2], u)]
}

const lifetime = 0.52
const frame = 1 / 30
function connected(a: Point, b: Point) {
  const dt = b[0] - a[0]
  const step = Math.hypot(b[1] - a[1], b[2] - a[2])
  // A missed frame is common. A discontinuity, even over a short gap, is
  // usually a different flight or a second court in the background.
  return dt > 0 && dt < 0.205 && step <= Math.min(0.235, dt * (dt < 0.05 ? 3.1 : 2.25))
}

// Reduce detector jitter without rounding off a contact. Use both sides of
// a sample, so the trail doesn't lag the footage or slide as it shortens.
function smoothPoint(points: Point[], i: number, r: Window): Point {
  const a = points[i - 1],
    p = points[i],
    b = points[i + 1]
  if (
    !a ||
    !b ||
    a[0] < r.start ||
    b[0] >= r.end ||
    b[0] - a[0] > 0.109 ||
    !connected(a, p) ||
    !connected(p, b)
  )
    return p
  const u = (p[0] - a[0]) / (b[0] - a[0])
  const dx = a[1] + u * (b[1] - a[1]) - p[1],
    dy = a[2] + u * (b[2] - a[2]) - p[2]
  const residual = Math.hypot(dx, dy)
  if (residual > 0.013 || (p[1] - a[1]) * (b[1] - p[1]) + (p[2] - a[2]) * (b[2] - p[2]) < 0) return p
  const blend = 0.56 * (1 - (residual / 0.013) ** 2)
  return [p[0], p[1] + dx * blend, p[2] + dy * blend, p[3]]
}

export type Flight = { path: XY[]; opacity: number; head: boolean; estimated: boolean }
export function flightAt(points: Point[], t: number, r: Window): Flight | undefined {
  if (t < r.start || t >= r.end) return
  // Video timestamps are stored to five decimals. Resolve frame boundaries
  // with the same tolerance when looking up and retiring a measurement.
  const tolerance = 0.00005
  const end = lower(points, t + tolerance) - 1
  const last = points[end]
  if (!last || last[0] < r.start || last[0] >= r.end || t - last[0] > 0.55) return
  const next = points[end + 1]
  const bridge = next && span(points, end, r)
  const age = bridge ? 0 : Math.max(0, t - last[0] - frame)
  const opacity = 1 - Math.min(1, age / 0.18)
  if (!opacity) return
  let start = end
  while (
    start > 0 &&
    points[start][0] > t - lifetime &&
    points[start - 1][0] >= r.start &&
    span(points, start - 1, r)
  )
    start--
  const path: XY[] = []
  const finish = bridge ? end + 1 : end
  const samples = []
  for (let i = start; i <= finish; i++) samples.push(smoothPoint(points, i, r))
  const before =
    points[start - 1]?.[0] >= r.start && connected(points[start - 1], points[start])
      ? smoothPoint(points, start - 1, r)
      : undefined
  const after =
    points[finish + 1]?.[0] < r.end && connected(points[finish], points[finish + 1])
      ? smoothPoint(points, finish + 1, r)
      : undefined
  for (let i = start; i < finish; i++) {
    const n = i - start,
      a = samples[n],
      b = samples[n + 1]
    const left = samples[n - 1] ?? before,
      right = samples[n + 2] ?? after
    const duration = b[0] - a[0]
    const lo = Math.max(0, (t - lifetime - a[0]) / duration)
    const hi = Math.min(1, (t - a[0]) / duration)
    const steps = Math.max(1, Math.ceil((hi - lo) * duration * 65))
    for (let k = path.length ? 1 : 0; k <= steps; k++) {
      const u = Math.max(0, lo + ((hi - lo) * k) / steps)
      path.push(arc(a, b, left, right, u))
    }
  }
  if (!path.length) path.push([last[1], last[2]])
  return {
    path,
    opacity,
    // Keep a fading trail, but never pin the head to the previous video frame.
    head: !!bridge || t - last[0] < frame - tolerance,
    estimated: !!bridge && next[0] - last[0] > 0.05 && t - last[0] >= frame - 0.001,
  }
}
