import { craneCamera, type View, type Point } from "./crane"
import { clamp, ease, mix, timeAt } from "./direction"

type Pen = CanvasRenderingContext2D
const { sin, cos, PI, hypot } = Math
const samples = (n: number, f: (i: number) => Point) => Array.from({ length: n }, (_, i) => f(i))
const span = (a: Point, b: Point) => hypot(a.x - b.x, a.y - b.y)

function gradient(ctx: Pen, a: Point, b: Point, ...colors: string[]) {
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
  colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s))
  return g
}

function path(ctx: Pen, paint: string | CanvasGradient, points: Point[], width = 0) {
  ctx.beginPath()
  points.forEach(({ x, y }, i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))
  if (width > 0) {
    ctx.strokeStyle = paint
    ctx.lineWidth = width
    ctx.stroke()
  } else {
    ctx.fillStyle = paint
    ctx.fill()
  }
}

function band(ctx: Pen, view: View, t: number) {
  const mm = (x: number, h: number, y = 0) => view(3.05 + x / 1000, 6.7 + y / 1000, 1.524 - h / 1000)
  // The folded tape and 16.5 mm mesh share the measured perspective.
  const unit = span(mm(0, 0), mm(0, 24)) / 24
  const left = -198 - 170 * ease(.47, .58, t)
  const right = 909
  function wire(a: Point, b: Point, stroke: number, ink: string) {
    if (Math.max(a.x, b.x) < 0 || Math.max(a.y, b.y) < 0 || Math.min(a.x, b.x) > 1 || Math.min(a.y, b.y) > 1) return
    path(ctx, ink, [a, b], stroke)
  }
  for (let x = -198; x <= right; x += 16.5) {
    const size = span(mm(x, 36), mm(x, 53)) * .95 / 17
    const opacity = .42 + .35 * ease(210, -66, x)
    wire(mm(x, 36), mm(x, 760), clamp(size, .00045, .00555), "rgba(6,25,55," + opacity + ")")
  }
  for (let h = 44; h < 760; h += 16.5) {
    const size = span(mm(56, h), mm(56, h + 14)) * .90 / 14
    wire(mm(left, h), mm(right, h), clamp(size, .0004, .00555), "#061937a6")
  }
  const across = (h: number, y = 0) => [mm(left, h, y), mm(right, h, y)]
  function fold(a: number, y: number, b: number, z: number, ...colors: string[]) {
    const from = mm(-90, a, y)
    const to = mm(260, a, y)
    const light = gradient(ctx, from, to, ...colors)
    path(ctx, light, [...across(a, y), ...across(b, z).reverse()])
  }
  fold(.82, -2.16, 36.16, .96, "#a2afc8", "#8d9fbd", "#7d8ead", "#6d80a4", "#61759a", "#52668b")
  fold(.82, -2.16, 1.58, -.8, "#bbc5d8", "#c6cdd9", "#eaf7ff", "#fcfbff", "#f4faff", "#deebfa")
  fold(1.54, -.96, 2.4, 1.42, "#c5cdd9", "#bdc5d3", "#b2bfd3", "#94a4bd", "#8898b2", "#7c8fae")
  fold(2.24, 1.36, 4, 2.63, "#b2bfd3", "#a3b2cc", "#8b9db9", "#7b8eac", "#7285a5", "#6a7c9c")
  fold(3.84, 2.6, 6, .83, "#a4b5c9", "#95a8c8", "#7d91b4", "#7082a2", "#63749a", "#5c6e8d")
  path(ctx, "#c7d5e924", across(33.7, 1), unit * .42)
}

// Seed 12, sampled from the Blender feather rig. Thousandths of the angle
// (radians), bend, tip radius, length, root, width, trim and vane tilt.
const trim = [
  [0, 3, 50, -120, -78, -117, 8, -1], [1, 3, -153, 5, -54, -229, 8, 19],
  [-2, -2, 119, -172, -70, 5, -6, 19], [-6, -1, -157, -49, 19, 102, -7, -9],
  [-1, -1, 22, 20, -18, 118, 11, -14], [-2, -2, 59, 103, -62, -71, 2, -6],
  [-7, 6, -42, 38, -44, -58, 7, 1], [-5, 4, -196, -64, -25, -233, 1, 9],
  [0, 8, -22, 221, -53, -71, -4, 19], [-7, -4, 91, -36, -41, -239, 4, -15],
  [0, -9, -84, 151, 53, -141, 3, 9], [-4, 8, 139, -112, -33, -115, 11, 17],
  [3, -5, -99, -73, 29, -191, 10, 11], [-1, 9, 8, 82, 67, 135, 0, 21],
  [4, 1, -74, -25, 38, -251, 6, 6], [6, 7, -1, 151, -19, -76, -2, -11],
].map(row => row.map(v => v / 1000))
function tint(light: number, r: number, g: number, b: number) {
  const x = 1 - ease(-.43, .88, light)
  return "rgb(" + Math.round(r - 51 * x) + ", " + Math.round(g - 46 * x) + ", " + Math.round(b - 36 * x) + ")"
}

// Millimetres in the shuttle's own coordinate system. Sixteen quills
// weave around both ties and rotate around +Z as the cork crosses the tape.
function lightShuttle(ctx: Pen, size: number, t: number) {
  ctx.save()
  ctx.setTransform(size, 0, 0, size, 0, 0)
  ctx.fillStyle = "#173dbe"
  ctx.fillRect(0, 0, 1, 1)
  ctx.lineJoin = "round"
  const view = craneCamera(t)
  band(ctx, view, t)
  paintFlight(ctx, view, t)
  ctx.restore()
}

// Continue the same spin, skew and gravity after the macro lens pulls
// away. Distance along the flight tangent is in metres.
export function paintFlight(ctx: Pen, view: View, t: number, extra = 0) {
  const spin = (8 + 151 * t + 72 * extra) * PI / 180
  const s = 47 * t * (1 - .055 * t) + 1000 * extra
  const pitch = Math.atan((.51798 + .104 * extra) / .85539) - Math.atan(.51798 / .85539)
  const c = cos(pitch), d = sin(pitch)
  const point = (angle: number, radius: number, height: number) => {
    const x = cos(angle + spin) * radius, y = sin(angle + spin) * radius, z = height - 46
    const a = .4692 * x - .3286 * y + .819658 * z
    const b = .8054 * x + .5398 * y - .244657 * z
    const h = -.3621 * x + .775 * y + .51798 * z
    const along = .95822 * a - .28604 * b
    const side = along * (c - 1) - h * d
    return view(3.05 + (a + .95822 * side - s * .819658) / 1000,
      6.684 - (b - .28604 * side + s * .244657) / 1000,
      1.552 + (h * c + along * d - s * (.51798 + .000052 * s)) / 1000)
  }
  const front = 2.873 - spin - .412 * t - .116 * ease(.08, .51, t)
  const scale = span(point(0, 0, 0), point(0, 0, 38)) / 36
  const arc = (h: number, r: number, start: number, end: number) =>
    samples(32, i => point(front + mix(start, end, i / 31), r, h))
  function tie(h: number, back: boolean) {
    const side = back ? PI : 0
    const pts = arc(25.5 + h, 10.65 + 20.61 * h / 63 - .68 * sin(h / 63 * PI), side - PI / 2, side + PI / 2)
    path(ctx, back ? "#a4a4b0" : "#b9b29f", pts, 1.05 * scale)
    path(ctx, back ? "#c3c4c7" : "#eee9d9", pts, .56 * scale)
  }
  const quills = trim.map((row, i) => ({ a: i * PI / 8 + row[0], row })).sort((u, v) => cos(u.a - front) - cos(v.a - front))
  for (const [i, { a, row }] of quills.entries()) {
    if (i === 8) {
      tie(11.3, true)
      tie(22.25, true)
    }
    const [, curve, rim, h, base, width, root, pitch] = row
    const facing = cos(a - front)
    const light = cos(a - front + .76) - .42 * (1 - facing * facing)
    const blade = (k: number, x = 0) => {
      const r = 10.65 + base + (20.61 + rim - base) * k - .68 * sin(k * PI)
      return point(a + (.047 + curve) * (k - .05) + .007 * k * k + x / r,
        r + (.29 + pitch) * x - .03 * x * x - (x ? .19 : 0), 25.5 + (63.05 + h) * k + .045 * x)
    }
    const vane = (f: number, u: number) => blade(
      mix(.372 + root + (u > 0 ? .091 : .126) * Math.abs(u) ** 1.64, 1 - (u > 0 ? .072 : .086) * Math.abs(u) ** 1.095, f),
      (7.02 + width) * u * (u > 0 ? 1 : 1.045) * (.86 + .175 * f))
    const lightFace = gradient(ctx, blade(.38), blade(.87), tint(light, 201, 202, 205), tint(light, 227, 229, 232))
    const rootPoint = vane(0, 0), tip = vane(1, 0)
    // An edge-on feather folds in projection. Draw its two halves
    // separately so their opposite winding cannot cut a hole at the tip.
    function half(side: number) {
      const rail = [vane(0, side / 2), ...samples(7, k => vane(k / 6, side)), vane(1, side / 2)]
      path(ctx, lightFace, [rootPoint, ...rail, tip])
      path(ctx, lightFace, [rootPoint, rail[0], rail[rail.length - 1], tip])
      return rail
    }
    const outline = [...half(-1), tip, ...half(1).reverse(), rootPoint]
    path(ctx, gradient(ctx, vane(.67, -1), vane(.67, 1), "#aab4c27a", "#f7f6f238", "#a9b2c574"), outline)
    path(ctx, "#51628a33", outline, .15 * scale)
    // Circular cross section, gently tapering. Keep the two edge quills
    // continuous even when their vanes turn edge-on to the camera.
    const from = blade(0), to = blade(1), length = span(from, to)
    const nx = (from.y - to.y) * scale / length
    const ny = (to.x - from.x) * scale / length
    function edge(w: number) {
      return samples(12, k => {
        const f = k / 11, p = blade(f)
        const r = w * (.092 + .858 * (1 - f) ** .81)
        return { x: p.x + nx * r, y: p.y + ny * r }
      })
    }
    path(ctx, tint(light, 183, 181, 163), [...edge(1), ...edge(-1).reverse()])
    path(ctx, tint(light, 224, 221, 211), [...edge(.58), ...edge(-.41).reverse()])
    for (const height of [11.3, 22.25]) {
      const p = blade(height / (63.05 + h))
      ctx.beginPath()
      ctx.arc(p.x, p.y, scale * 1.11, 0, PI * 2)
      ctx.fillStyle = tint(light, 213, 209, 196)
      ctx.fill()
    }
  }
  tie(11.3, false)
  tie(22.25, false)
  const rim = (h: number, r: number) => arc(h, r, -1.54, 1.54)
  const dome = samples(21, i => point(front + (i < 10 ? -1.57 : 1.57), 13 * Math.abs(cos(i * PI / 20)), 12.8 * (1 - sin(i * PI / 20))))
  const light = point(front - .46, 9, 10)
  const skin = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, scale * 20)
  const reflections = ["#eae8e6", "#d7dbe4", "#b5bfdc", "#96a6d4"]
  reflections.forEach((color, i) => skin.addColorStop(i / 3, color))
  path(ctx, skin, [...dome, ...arc(19, 13, -1.51, 1.51).reverse()])
  function wrap(h0: number, h1: number, ...colors: string[]) {
    const strip = gradient(ctx, point(front - 1.42, 13, h0), point(front + 1.42, 13, h0), ...colors)
    path(ctx, strip, [...rim(h0, 13), ...rim(h1, 12.77).reverse()])
  }
  wrap(18, 25.44, "#455778", "#081537", "#20263e")
  wrap(19, 24, "#8fcb84", "#bcf788", "#86b775")
  for (const a of [2.72, 2.72 - PI]) if (cos(a - front) > .01) {
    const logo = (u: number, z: number) => point(a + clamp(u * .01058, -1.55 + front - a, 1.55 + front - a), 13, 21.52 + .137 * z)
    for (const shift of [-8, 0, 8]) {
      path(ctx, "#142447", [logo(shift - 3.1, 13), logo(shift + 3.1, 13), logo(shift * .64 + 2, -3), logo(shift * .64 - 2, -3)])
    }
    path(ctx, "#142447", samples(14, k => logo(7 * cos(k * PI / 13), -5 - 7 * sin(k * PI / 13))))
  }
}

/** A cold wheel gesture must not wait for the travel film. Paint the same
 * geometry until the decoder can supply a still at exactly this position.
 * No download, no independent time source and at most one small surface. */
export class FlightSketch {
  private ctx?: Pen
  private index = -1

  get active() { return !!this.ctx }

  sample(at: number, distance: number, busy: boolean, narrow: boolean) {
    // Let a hot cache serve nearby frames. Once the procedural shot has
    // started, avoid cycling between the two finishes during a single fling.
    if (!this.ctx && distance <= 7.5) return
    if (this.ctx && !busy && distance <= .65) return
    if (!this.ctx) {
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = narrow ? 432 : 576
      this.ctx = canvas.getContext("2d", { alpha: false }) ?? undefined
      if (!this.ctx) return
    }
    const index = Math.round(at * 2) / 2
    if (index !== this.index) {
      lightShuttle(this.ctx, this.ctx.canvas.width, timeAt(index))
      this.index = index
    }
    return { image: this.ctx.canvas, index, preview: true }
  }

  take() {
    const canvas = this.ctx?.canvas
    this.ctx = undefined
    this.index = -1
    return canvas
  }

  discard() {
    const canvas = this.take()
    if (canvas) canvas.width = canvas.height = 1
  }
}
