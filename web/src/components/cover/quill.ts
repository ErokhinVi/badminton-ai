import { craneCamera, type View, type Point } from "./crane"
import { clamp, ease, mix } from "./direction"

import type { Pen } from "./brush"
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

export function paintTape(ctx: Pen, view: View, t: number, green = false) {
  const mm = (x: number, h: number, y = 0) => view(3.05 + x / 1000, 6.7 + y / 1000, 1.524 - h / 1000)
  // The folded tape and 16.5 mm mesh share the measured perspective.
  const unit = span(mm(0, 0), mm(0, 24)) / 24
  const left = -198 - 170 * ease(.47, .58, t)
  const right = 909
  function wire(a: Point, b: Point, stroke: number, ink: string) {
    if (Math.max(a.x, b.x) < 0 || Math.max(a.y, b.y) < 0 || Math.min(a.x, b.x) > 1 || Math.min(a.y, b.y) > 1) return
    path(ctx, ink, [a, b], stroke)
    if (stroke > .0011) {
      const shine = stroke * .18
      path(ctx, "#96abcd3b", [{ x: a.x - shine, y: a.y - shine }, { x: b.x - shine, y: b.y - shine }], stroke * .31)
    }
  }
  for (let x = -198; x <= right; x += 16.5) {
    const size = span(mm(x, 36), mm(x, 53)) * .95 / 17
    const opacity = .42 + .35 * ease(210, -66, x)
    wire(mm(x, 36), mm(x, 760), clamp(size, .00045, .00555), (green ? "rgba(0,20,10," : "rgba(6,18,37,") + opacity + ")")
    if (size > .0012) {
      ctx.beginPath()
      for (let h = 44; h < 760; h += 16.5) {
        const p = mm(x, h)
        if (p.y > 1) break
        if (p.x < 0 || p.x > 1 || p.y < 0) continue
        const r = Math.min(size, .005) * .77
        ctx.moveTo(p.x + r, p.y)
        ctx.arc(p.x, p.y, r, 0, PI * 2)
      }
      ctx.fillStyle = "#07162de5"
      ctx.fill()
    }
  }
  for (let h = 44; h < 760; h += 16.5) {
    const size = span(mm(56, h), mm(56, h + 14)) * .90 / 14
    wire(mm(left, h), mm(right, h), clamp(size, .0004, .00555), green ? "#011c10bd" : "#061937a6")
  }
  const across = (h: number, y = 0) => [mm(left, h, y), mm(right, h, y)]
  function fold(a: number, y: number, b: number, z: number, ...colors: string[]) {
    const from = mm(-90, a, y)
    const to = mm(260, a, y)
    const light = gradient(ctx, from, to, ...colors)
    path(ctx, light, [...across(a, y), ...across(b, z).reverse()])
  }
  if (green) {
    fold(.82, -2.16, 36.16, .96, "#f7f5eb", "#dedfd5", "#c5cdc6", "#b7c1b6", "#9cad9d", "#8c9f96")
    fold(.82, -2.16, 1.58, -.8, "#deddd2", "#efece5", "#fff", "#fffefa", "#f7ffef", "#ebf1e7")
    fold(1.54, -.96, 2.4, 1.42, "#c7c9c1", "#bcc4bf", "#b1bfaf", "#869e94", "#798879", "#738276")
    fold(2.24, 1.36, 4, 2.63, "#c7cfc2", "#a9b5ad", "#98a89c", "#838e82", "#788777", "#687766")
    fold(3.84, 2.6, 6, .83, "#d5d9cd", "#c3cebe", "#a5b3aa", "#95a899", "#829581", "#758678")
  } else {
    fold(.82, -2.16, 36.16, .96, "#a2afc8", "#8d9fbd", "#7d8ead", "#6d80a4", "#61759a", "#52668b")
    fold(.82, -2.16, 1.58, -.8, "#bbc5d8", "#c6cdd9", "#eaf7ff", "#fcfbff", "#f4faff", "#deebfa")
    fold(1.54, -.96, 2.4, 1.42, "#c5cdd9", "#bdc5d3", "#b2bfd3", "#94a4bd", "#8898b2", "#7c8fae")
    fold(2.24, 1.36, 4, 2.63, "#b2bfd3", "#a3b2cc", "#8b9db9", "#7b8eac", "#7285a5", "#6a7c9c")
    fold(3.84, 2.6, 6, .83, "#a4b5c9", "#95a8c8", "#7d91b4", "#7082a2", "#63749a", "#5c6e8d")
  }
  // Soft return light across the folded edge and the stitched lower hem.
  const a = mm(0, .8, -2.16), b = mm(0, 36.2, .96)
  const axis = mm(right, .8, -2.16), dx = axis.x - a.x, dy = axis.y - a.y
  const proj = ((b.x - a.x) * dx + (b.y - a.y) * dy) / (dx * dx + dy * dy)
  const gloss = ctx.createLinearGradient(a.x, a.y, b.x - proj * dx, b.y - proj * dy)
  for (const [at, color] of [
    [0, "#ffffffd6"], [.055, "#e4f0ff95"], [.15, "#7894b764"], [.24, "#273e690e"],
    [.29, "#ffffff0e"], [.92, "#e1ecff0d"], [1, "#314b7430"],
  ] as const) gloss.addColorStop(at, color)
  path(ctx, gloss, [...across(.8, -2.16), ...across(36.2, .96).reverse()])
  for (const h of [9.5, 33.7]) {
    path(ctx, "#253e6624", across(h, 1), unit * .24)
    path(ctx, "#dbe6ff2e", across(h + .36, 1), unit * .31)
  }
}

const vaneSlope = .29
const vaneTilt = Math.atan(vaneSlope)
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

// The last letter of public/brand/potok.svg, including the negative space
// around the cork. Sample the four cubic segments just once. Both renderers
// then wrap the same outline around the rotating 13 mm binding.
function curve(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) {
  return Array.from({ length: 8 }, (_, i) => {
    const t = (i + 1) / 8, u = 1 - t
    const at = (a: number, b: number, c: number, d: number) =>
      u * u * u * a + 3 * t * u * u * b + 3 * t * t * u * c + t * t * t * d
    return [at(x0, x1, x2, x3), at(y0, y1, y2, y3)]
  })
}

const bindingPrint = [
  [[508, 1], [554, 1], [554, 39], ...curve(554, 39, 535, 39, 523, 50, 523, 66),
    ...curve(523, 66, 523, 82, 535, 93, 554, 93), [554, 131], [508, 131]],
  [[557, 47], [557, 85], [551, 85], ...curve(551, 85, 539, 85, 531, 77, 531, 66),
    ...curve(531, 66, 531, 55, 539, 47, 551, 47)],
  [[563, 48], [599, 1], [651, 1], [642, 25], [563, 58]],
  [[563, 62], [634, 47], [641, 79], [563, 70]],
  [[563, 74], [630, 99], [669, 131], [610, 131], [563, 84]],
].map(shape => shape.map(([x, y]) => ({
  angle: (x - .36 * y - 556) * .032 / 13,
  height: 21.64 + (66 - y) * .032,
})))

// Millimetres in the shuttle's own coordinate system. Sixteen quills
// weave around both ties and rotate around +Z as the cork crosses the tape.
export function lightShuttle(ctx: Pen, size: number, t: number) {
  ctx.save()
  ctx.setTransform(size, 0, 0, size, 0, 0)
  ctx.fillStyle = "#173dbe"
  ctx.fillRect(0, 0, 1, 1)
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  const view = craneCamera(t)
  paintTape(ctx, view, t)
  paintFlight(ctx, view, t)
  ctx.restore()
}

export function featherCentre(view: View, t: number) {
  const s = .047 * t * (1 - .055 * t)
  return view(3.05 - s * .819658, 6.684 - s * .244657, 1.552 - s * (.51798 + .052 * s))
}

// Continue the same spin, skew and gravity after the macro lens pulls
// away. Distance along the flight tangent is in metres.
export function paintFlight(ctx: Pen, view: View, t: number, extra = 0, green = false, rotation = 0) {
  const axis = ctx.getTransform?.()
  const pixels = axis ? hypot(axis.a, axis.b) : 0
  const spin = (8 + 151 * t + 72 * extra) * PI / 180 + rotation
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
    samples(64, i => point(front + mix(start, end, i / 63), r, h))
  function tie(h: number, back: boolean) {
    const side = back ? PI : 0
    const pts = arc(25.5 + h, 10.65 + 20.61 * h / 63 - .68 * sin(h / 63 * PI), side - PI / 2, side + PI / 2)
    path(ctx, back ? "#9fa2b1" : "#81775f91", pts, .96 * scale)
    path(ctx, back ? "#c3c4c7" : "#e4ddcb", pts, .68 * scale)
    path(ctx, back ? "#d4d7df" : "#fffbed", pts, .23 * scale)
  }
  // The leading edge of each feather lies over its neighbour. Sorting
  // whole feathers by the distance to their shafts flips that overlap
  // whenever two shafts pass the centre. Walk the two arcs of the skirt
  // in opposite directions, changing layers only at its silhouettes.
  const quills = trim.map((row, i) => {
    const a = i * PI / 8 + row[0]
    // The local normal is turned by the slope across the vane.
    const angle = (a - front - vaneTilt + 2.5 * PI) % (2 * PI)
    return { a, row, order: angle >= PI ? angle - 2 * PI : PI - angle }
  }).sort((u, v) => u.order - v.order)
  // Both loops wrap the outside of the cage, independent of the tilt
  // of the vanes. The far arcs stay behind the shafts at every angle.
  tie(11.3, true)
  tie(22.25, true)
  for (const { a, row } of quills) {
    const [, curve, rim, h, base, width, root, pitch] = row
    const facing = cos(a - front)
    const light = cos(a - front + .76) - .42 * (1 - facing * facing)
    const blade = (k: number, x = 0) => {
      const r = 10.65 + base + (20.61 + rim - base) * k - .68 * sin(k * PI)
      return point(a + (.047 + curve) * (k - .05) + .007 * k * k + x / r,
        r + (vaneSlope + pitch) * x - .03 * x * x - (x ? .19 : 0), 25.5 + (63.05 + h) * k + .045 * x)
    }
    const vane = (f: number, u: number) => blade(
      mix(.372 + root + (u > 0 ? .091 : .126) * Math.abs(u) ** 1.64, 1 - (u > 0 ? .072 : .086) * Math.abs(u) ** 1.095, f),
      (7.02 + width) * u * (u > 0 ? 1 : 1.045) * (.86 + .175 * f))
    // Warm key from the print studio and a cool bounce in the overlapping
    // vanes. Shading follows each shaft through the change of camera.
    const soft = .09 + .77 * light
    const lightFace = green ? gradient(ctx, blade(.38), blade(1),
      tint(soft, 219, 209, 195), tint(soft, 250, 244, 236), tint(soft, 255, 251, 247)) : gradient(ctx, blade(.38), blade(1),
      tint(light, 212, 213, 214), tint(light, 242, 242, 240), tint(light, 255, 254, 250))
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
    // Project the width onto the normal to the shaft. Using the raw
    // screen-space chord here lets perspective drag a dark stripe across
    // the whole vane. Let its sheen fade as the vane turns edge-on.
    const left = vane(.67, -1), right = vane(.67, 1)
    const lengthFace = span(rootPoint, tip)
    const vx = (rootPoint.y - tip.y) / lengthFace, vy = (tip.x - rootPoint.x) / lengthFace
    const widthFace = (right.x - left.x) * vx + (right.y - left.y) * vy
    const sheen = ease(1, 6, Math.abs(widthFace) / scale)
    if (sheen > 0) {
      const end = { x: left.x + widthFace * vx, y: left.y + widthFace * vy }
      const alpha = ctx.globalAlpha
      ctx.globalAlpha *= sheen
      path(ctx, gradient(ctx, left, end, green ? "#54372264" : "#3549664a",
        green ? "#6d504037" : "#5367972d", green ? "#976e640e" : "#fffdf513",
        "#fffefa20", "#ffffff4d", "#ffffff65"), outline)
      ctx.globalAlpha = alpha
    }
    path(ctx, green ? "#62382926" : "#52647b1a", outline, .12 * scale)
    // Keep the 72 barbs attached to the vane. Fade the alternating threads
    // below sampling resolution instead of letting them shimmer in the intro.
    const spacing = pixels * lengthFace / 72
    const texture = ease(1.7, 4, spacing) * ease(-.09, .27, facing) * sheen
    if (texture > .01) {
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath()
        for (const side of [-1, 1]) {
          for (let k = 1; k < 72; k++) {
            const f = (k + .35 * sin(k * 3.78 + a) + layer * .42) / 72
            const u = side * Math.min(1, (1 - f) * 5.4) * (.926 + .049 * cos(k * 7.12))
            const q = f + (.166 + .014 * sin(7 * f + a)) * f
            const from = vane(f, 0), to = vane(Math.min(.989, q), u)
            const bend = vane(Math.min(.984, .5 * (q + f) + .012 + .008 * sin(37 * f)), u * .53)
            ctx.moveTo(from.x, from.y)
            ctx.quadraticCurveTo(bend.x, bend.y, to.x, to.y)
          }
        }
        ctx.lineWidth = scale * (layer ? .113 : .106)
        ctx.strokeStyle = layer ? "rgba(255,255,255," + .26 * texture + ")" : "rgba(94,103,128," + .09 * texture + ")"
        ctx.stroke()
      }
    }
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
    const bone = green
      ? gradient(ctx, from, to, tint(soft, 211, 191, 157), tint(soft, 235, 220, 196), "#d8c6ad")
      : gradient(ctx, from, to, tint(light, 187, 176, 154), tint(light, 210, 206, 191), "#c4c0af")
    path(ctx, bone, [...edge(1), ...edge(-1).reverse()])
    path(ctx, tint(light, 229, 222, 203), [...edge(.78), ...edge(-.62).reverse()])
    path(ctx, tint(light, 244, 241, 230), [...edge(.48), ...edge(.07).reverse()])
    for (const height of [11.3, 22.25]) {
      const p = blade(height / (63.05 + h))
      const thread = scale * (.73 + .24 * ease(-.25, .48, facing))
      const knot = ctx.createRadialGradient(p.x - nx * .29, p.y - ny * .29, 0, p.x, p.y, thread)
      knot.addColorStop(0, tint(light, 255, 252, 243))
      knot.addColorStop(.71, tint(light, 234, 227, 210))
      knot.addColorStop(1, tint(light, 201, 188, 171))
      ctx.beginPath()
      ctx.arc(p.x, p.y, thread, 0, PI * 2)
      ctx.fillStyle = knot
      ctx.fill()
    }
  }
  tie(11.3, false)
  tie(22.25, false)
  const rim = (h: number, r: number) => arc(h, r, -1.54, 1.54)
  const dome = samples(81, i => point(front + (i < 40 ? -1.57 : 1.57),
    13 * Math.abs(cos(i * PI / 80)), 12.8 * (1 - sin(i * PI / 80))))
  const center = point(front, 0, 13.5)
  const light = point(front - .57, 11, 12.5)
  // The key stays in the studio as the cork rolls into the macro shot.
  if (axis && pixels && axis.b) {
    const x = light.x - center.x, y = light.y - center.y
    light.x = center.x + (axis.a * x + axis.b * y) / pixels
    light.y = center.y + (axis.a * y - axis.b * x) / pixels
  }
  const skin = ctx.createRadialGradient(light.x, light.y, 0, center.x, center.y, scale * 15)
  const reflections = green ? ["#fff9ec", "#fbf3e8", "#f4ede7", "#ded4d2", "#ac9ea2"] :
    ["#f5f2ee", "#eeecec", "#e0e1e6", "#c5cee3", "#94a6da"]
  reflections.forEach((color, i) => skin.addColorStop(i / 4, color))
  const leather = [...dome, ...arc(19, 13, -1.51, 1.51).reverse()]
  path(ctx, skin, leather)
  path(ctx, gradient(ctx, point(front - 1.57, 13, 11), point(front + 1.57, 13, 11),
    "#fdffff73", "#fffdf343", "#ffffff00", "#414d680a", green ? "#46213421" : "#26428a24"), leather)
  function wrap(h0: number, h1: number, ...colors: string[]) {
    const strip = gradient(ctx, point(front - 1.42, 13, h0), point(front + 1.42, 13, h0), ...colors)
    path(ctx, strip, [...rim(h0, 13), ...rim(h1, 12.77).reverse()])
  }
  if (green) {
    wrap(17.56, 25.61, "#435b4051", "#183c243f", "#1a312065")
    wrap(18, 25.44, "#226434", "#2f823e", "#174221", "#0c3018")
    wrap(18.39, 25.03, "#22672c", "#56b750", "#43b644", "#2d9837", "#217335", "#195527")
  } else {
    wrap(17.56, 25.61, "#4e608151", "#1322393f", "#22263e65")
    wrap(18, 25.44, "#56678a", "#25263a", "#101632", "#23283f")
    wrap(18.86, 24.36, "#97bc7b", "#ceffa1", "#c1f684", "#a7e37c", "#78ae69")
  }
  for (const a of [2.72, 2.72 - PI]) if (cos(a - front) > .01) {
    for (const shape of bindingPrint) {
      const print = shape.map(({ angle, height }) =>
        point(clamp(a + angle, front - 1.55, front + 1.55), 13, height))
      path(ctx, green ? "#f8f6e8" : "#142447", print)
    }
  }
}
