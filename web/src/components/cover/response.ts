import type { View } from "./crane"
import { clamp, ease, inkOpacity } from "./direction"

// Hyruspex / EuroGames 2023 • CC BY-SA 4.0 • see MEDIA.md.
// Illustration for this one rally. Keys and tangents from observation/return.ts.
const keys = [
  [633, 2.37428549, 3.73132347, 1.64041132, -0.45162364, 6.63693575, 3.18607478],
  [637, 2.32001961, 4.52879976, 1.94162227, -0.36878148, 5.41969936, 1.41118943],
  [641, 2.27467772, 5.19513170, 2.03253682, -0.31442537, 4.61995202, -0.00800871],
  [645, 2.23556469, 5.76992581, 1.94825201, -0.27375271, 4.02582872, -1.22998541],
  [648, 2.20949341, 6.15306212, 1.78370753, -0.24821715, 3.63837524, -2.04768504],
  [650, 2.19349421, 6.38818199, 1.63028873, -0.23149751, 3.43131709, -2.54912845],
  [651, 2.18587318, 6.49944402, 1.54136125, -0.22727322, 3.19064102, -2.78416904],
  [652, 2.17811347, 6.59412051, 1.44469700, -0.24367647, 2.34058527, -3.01745110],
  [653, 2.16939744, 6.65048038, 1.34066483, -0.28083750, 1.04029024, -3.20870378],
  [654, 2.15948801, 6.66826689, 1.23556127, -0.30926452, 0.17142823, -2.96995033],
  [655, 2.14903861, 6.66946981, 1.14833642, -0.31439956, -0.01695434, -2.22105246],
  [656, 2.13862656, 6.66946977, 1.08570655, -0.31066736, 0.00464826, -1.63276378],
  [657, 2.12832371, 6.66946972, 1.03285700, -0.30727212, -0.00164651, -1.64104022],
  [659, 2.10813866, 6.66946964, 0.90301598, -0.29787371, 0.00057101, -2.24399744],
  [663, 2.07000511, 6.66946948, 0.53141771, -0.27287240, -0.00014420, -3.30058744],
  [667, 2.03561436, 6.66946934, 0.03143291, -0.24243352, -0.00000101, -4.16427197],
]

const RETURN_START = keys[0][0] / 30
const RETURN_END = keys[keys.length - 1][0] / 30

function sample(seconds: number) {
  const t = 30 * Math.min(RETURN_END, Math.max(RETURN_START, Number.isNaN(seconds) ? RETURN_START : seconds))
  let i = 0
  while (i + 2 < keys.length && t > keys[i + 1][0]) i++
  const a = keys[i]
  const b = keys[i + 1]
  const dt = (b[0] - a[0]) / 30
  const u = (t - a[0]) / (b[0] - a[0])
  const s = u * u * (3 - 2 * u)
  const d = 6 * u * (1 - u) / dt
  const p = (k: number) =>
    a[k] + s * (b[k] - a[k]) +
    dt * u * (1 - u) * ((1 - u) * a[k + 3] - u * b[k + 3])
  const v = (k: number) =>
    d * (b[k] - a[k]) + (1 - u) * (1 - 3 * u) * a[k + 3] + u * (3 * u - 2) * b[k + 3]
  return { x: p(1), y: p(2), z: p(3), vx: v(1), vy: v(2), vz: v(3) }
}

type Pixel = [x: number, y: number]
type Pen = CanvasRenderingContext2D
const tau = 2 * Math.PI

function point(view: View, x: number, y: number, z: number): Pixel {
  const p = view(x, y, z)
  return [848 * p.x, 478 * p.y]
}

// All facets use the same path winding. A single fill preserves the caller's
// opacity even where the front of a feather overlaps its reverse side.
function panel(path: Path2D, row: Pixel[], front = false) {
  let area = 0
  for (let i = 0; i < row.length; i++) {
    const [x, y] = row[i], b = row[(i + 1) % row.length]
    area += x * b[1] - y * b[0]
  }
  if (front && area >= 0) return
  if (area < 0) row.reverse()
  path.moveTo(...row[0])
  for (let i = 1; i < row.length; i++) path.lineTo(...row[i])
  path.closePath()
  return true
}

function trail(ctx: Pen, view: View, t: number, px: number, accent = 0) {
  const end = t - .065 - .023 * ease(.1, .46, t)
  const start = Math.max(accent ? .04 : .0075, t - .313)
  const weight = ease(.03, .169, t) * (1 - ease(accent ? .55 : .475, .72, t))
  if (end <= start || weight < .001) return
  const path = new Path2D(), left: Pixel[] = [], right: Pixel[] = []
  const line = Array.from({ length: 19 }, (_, i) => {
    const p = sample(RETURN_START + start + (end - start) * i / 18)
    return point(view, p.x, p.y, p.z)
  })
  line.forEach(([x, y], i) => {
    const u = i / 18, a = line[Math.max(0, i - 1)], b = line[Math.min(18, i + 1)]
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const radius = 17 * px * (1 + accent) * weight * (.038 + .94 * u ** 1.3) * (1 - .59 * ease(.78, 1, u))
    const d = radius / Math.max(1e-6, Math.hypot(dx, dy))
    left.push([x - d * dy, y + d * dx])
    right.push([x + d * dy, y - d * dx])
  })
  panel(path, left.concat(right.reverse()))
  ctx.fillStyle = "#ddff9f"
  ctx.fill(path)
}

// Match the studio shot in right-handed court metres. The lens takes Y in
// the opposite direction. At 90 ms the skirt follows the flight tangent.
function pose(view: View, clock: number, optical = 1) {
  const t = clamp(clock - RETURN_START, 0, RETURN_END - RETURN_START)
  const p = sample(clock)
  let x = -p.vx, y = p.vy, z = -p.vz
  const d = Math.hypot(x, y, z)
  x /= d
  y /= d
  z /= d
  const u = clamp(t / .09)
  const turn = 2.1 * (1 - u) ** 3 * (1 + 1.55 * u)
  const a = Math.cos(turn), b = Math.sin(turn) * Math.cos(.38), c = Math.sin(turn) * Math.sin(.38)
  const r = Math.hypot(x, y)
  const ax = x * a + (y * c - z * x * b) / r
  const ay = y * a - (x * c + z * y * b) / r
  const az = z * a + r * b
  const h = Math.hypot(ay, az)
  const scale = (3.5 - 2.5 * ease(.423, .726, t)) * optical
  const spin = 3.55 * tau * (t - .21 * (1 - Math.exp(-t / .21)))
  // Local profile in mm from the centre of the cork, as in the CGI model.
  function at(height: number, radius = 0, angle = 0): Pixel {
    const side = radius * Math.cos(angle), up = radius * Math.sin(angle)
    return point(view,
      p.x + scale * .001 * (height * ax + side * h),
      p.y - scale * .001 * (height * ay + (up * az - side * ax * ay) / h),
      p.z + scale * .001 * (height * az - (up * ay + side * ax * az) / h))
  }
  const nose = at(0)
  const lengths = [at(30), at(0, 30), at(0, 30, tau / 4)]
  const mm = Math.sqrt(lengths.reduce((sum, [x, y]) =>
    sum + (x - nose[0]) ** 2 + (y - nose[1]) ** 2, 0) / 2) / 30
  return { t, nose, at, mm, spin, scale }
}

// Keep the tip on the photographed trajectory. Expand the feathers only
// once they clear the striker, returning to scale as they meet the net.
export function drawWake(ctx: Pen, view: View, clock: number, width: number) {
  const { t, mm, scale } = pose(view, clock)
  const compact = 1 - ease(410, 810, width)
  ctx.save()
  ctx.globalAlpha *= .54 + .34 * compact
  trail(ctx, view, t, mm / scale, .26 + 1.33 * compact)
  ctx.restore()
  const lift = compact * ease(.067, .17, t) * (1 - ease(.56, .684, t))
  // On a narrow portrait court keep the skirt readable through the turn.
  // Leave the cork on the same exposure and release before the mesh holds it.
  const portrait = ease(1, 1.35, ctx.canvas.height / ctx.canvas.width)
  const approach = compact * portrait * ease(.53, .674, t) * (1 - ease(.625, .713, t))
  if (lift + approach > 0) {
    ctx.save()
    ctx.globalAlpha *= ease(0, .66, lift + approach)
    drawResponse(ctx, view, clock, 1 + .42 * lift + .7 * approach)
    ctx.restore()
  }
}

export function drawResponse(ctx: Pen, view: View, clock: number, optical = 1) {
  if (!Number.isFinite(clock) || !inkOpacity(ctx.globalAlpha)) return
  const { t, nose, at, mm, spin, scale } = pose(view, clock, optical)
  const ring = (z: number, r: number, offset = 0) =>
    Array.from({ length: 16 }, (_, i) => at(z, r, spin + tau * (i + offset) / 16))
  function shade([x, y]: Pixel, radius: number) {
    const d = mm * radius
    const light = ctx.createLinearGradient(x - .5 * d, y - d, x + .5 * d, y + d)
    light.addColorStop(.26, "#fff")
    light.addColorStop(.58, "#fbfdff")
    light.addColorStop(1, "#bdccee")
    return light
  }
  ctx.save()
  if (optical === 1) trail(ctx, view, t, mm / scale)
  // Draw just above the vector net. Its blue underlay is almost solid.
  // Fade into the fine weave as the shuttle arrives at the tape.
  ctx.globalAlpha = inkOpacity(ctx.globalAlpha * (1 - .39 * ease(.585, .67, t)))
  const quills = new Path2D(), skirt = new Path2D(), band = new Path2D()
  const stems = new Path2D(), cork = new Path2D(), ends = new Path2D(), piping = new Path2D()
  const base = ring(12.7, 10.7), neck = ring(36.2, 17.6, .04)
  // Each vane wraps around its quill with a wider, tucked trailing edge.
  const tips = ring(75.75, 31.3, .13)
  const leading = ring(71.4, 29.8, .74), trailing = ring(70, 25.9, -.51)
  const upper = ring(42, 20.6, .84), lower = ring(43.8, 17.2, -.69)
  const a = ring(5.85, 13), b = ring(11.8, 12.8)
  for (let i = 0; i < 16; i++) {
    const j = (i + 1) % 16
    quills.moveTo(...base[i])
    quills.lineTo(...neck[i])
    stems.moveTo(...neck[i])
    stems.lineTo(...tips[i])
    panel(skirt, [neck[i], upper[i], leading[i], tips[i]])
    panel(skirt, [neck[i], lower[i], trailing[i], tips[i]])
    if (panel(band, [a[i], a[j], b[j], b[i]], true)) {
      piping.moveTo(...a[i])
      piping.lineTo(...a[j])
      piping.moveTo(...b[i])
      piping.lineTo(...b[j])
    }
  }
  for (const [z, r] of [[24, 14.2], [35, 17.4]]) panel(quills, ring(z, r))
  panel(ends, b, true)
  panel(cork, a)
  cork.moveTo(nose[0] + 13 * mm, nose[1])
  cork.arc(...nose, 13 * mm, 0, tau)
  ctx.fillStyle = shade(nose, 13)
  ctx.fill(cork)
  ctx.fillStyle = "#536184"
  ctx.fill(ends)
  ctx.strokeStyle = "#f4f3ef"
  ctx.lineWidth = mm * 1.69
  ctx.stroke(quills)
  ctx.fillStyle = "#c9ff8c"
  ctx.fill(band)
  ctx.lineWidth = mm * .73
  ctx.strokeStyle = "#596284"
  ctx.stroke(piping)
  ctx.fillStyle = shade(at(56), 30)
  ctx.fill(skirt)
  const sheen = ctx.createLinearGradient(...at(36), ...at(72))
  sheen.addColorStop(0, "rgba(147,154,199,.23)")
  sheen.addColorStop(.85, "rgba(255,255,255,0)")
  ctx.fillStyle = sheen
  ctx.fill(skirt)
  ctx.strokeStyle = "rgba(135,154,186,.18)"
  ctx.lineWidth = mm * 1.1
  ctx.stroke(stems)
  ctx.restore()
}
