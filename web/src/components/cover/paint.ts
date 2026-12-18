import { paintFlight } from "./quill"
import type { CachedFrame } from "./frame-cache"
import type { Exposure } from "./court-reel"
import { craneCamera, lens, type View } from "./crane"
import { camera, projectNet } from "./episode"
import { silhouettes } from "./athletes"
import { drawResponse, drawWake } from "./response"
import { courtScroll } from "./exposures"
import { clamp, ease, frameAt, inkEnd, inkOpacity, inkStart, JOIN, mix, photoMask, shot, timeAt, wideStop, type Shot } from "./direction"

type Pen = CanvasRenderingContext2D
type Point3 = [number, number, number?]
export type Box = { x: number; y: number; w: number; h: number }
export type Stage = { art: Box; court: Box; film: Box; opening?: Box }
const W = 848, H = 478
const tape = (x: number) => 1.524 + .026 * (x / 3.05 - 1) ** 2

function between(a: Box, b: Box, t: number) {
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), w: mix(a.w, b.w, t), h: mix(a.h, b.h, t) }
}

// Frame the first view of play in the free space beside or below
// the title. Ease into the full court as the shorter caption arrives.
export function firstView(court: Box, lead: Box, pin: { width: number; height: number }): Box {
  if (court.x > pin.width / 4) {
    const inset = clamp((lead.x + lead.w - court.x) / court.w + .04, 0, .3)
    const scale = 1 - inset
    return { x: court.x + court.w * inset, y: court.y + court.h * (1 - scale) / 2,
      w: court.w * scale, h: court.h * scale }
  }
  const y = Math.max(court.y, lead.y + lead.h + 27)
  const h = Math.min(court.h, Math.max(pin.height - y - 8, court.h * .53))
  const w = court.w * h / court.h
  return { x: (pin.width - w) * .57, y, w, h }
}

function addPath(target: Path2D, view: View, vertices: Point3[]) {
  for (let i = 0; i < vertices.length; i++) {
    const { x, y } = view(...vertices[i])
    if (i) target.lineTo(x * W, y * H)
    else target.moveTo(x * W, y * H)
  }
}

function line(view: View, vertices: Point3[]) {
  const shape = new Path2D()
  addPath(shape, view, vertices)
  return shape
}

function chalk(ctx: Pen, shape: Path2D, color: string, width: number) {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke(shape)
}

function fill(ctx: Pen, shape: Path2D, color: string) {
  ctx.fillStyle = color
  ctx.fill(shape)
}

// Render only the soft light on a small surface. Court edges, lines
// and posts stay at native resolution throughout the camera move.
const lightLayers = new WeakMap<Pen, Pen | null>()
function lightLayer(pen: Pen) {
  if (!lightLayers.has(pen) && typeof document !== "undefined") {
    const layer = document.createElement("canvas")
    layer.width = layer.height = 160
    lightLayers.set(pen, layer.getContext("2d", { alpha: false }))
  }
  return lightLayers.get(pen)
}

// The floor catches light under the tape before the court lines open out.
function landing(pen: Pen, view: View, t: number, alpha: number, span: number, orbit: number) {
  // Keep the soft edges inside the moving aperture as the camera rises.
  const half = 1 + 5.9 * span
  const far = 6.7 - half, near = 6.7 + half
  const side = -.205, end = 6.305
  const mat = line(view, [[side, far], [end, far], [end, near], [side, near]])
  const lightInk = lightLayer(pen)
  if (!lightInk) {
    pen.globalAlpha = alpha
    fill(pen, mat, "#254ecb")
    return
  }
  const ctx = lightInk
  // The lens stays on this side of the net during the pull-back.
  const x = view(side, far).x * W, y = view(end, far).y * H
  const width = Math.max(view(end, near).x, view(side, near).x) * W - x, height = view(side, near).y * H - y
  const layer = ctx.canvas
  const sx = layer.width / width, sy = layer.height / height
  ctx.save()
  ctx.fillStyle = "#173dbe"
  ctx.fillRect(0, 0, layer.width, layer.height)
  ctx.setTransform(sx, 0, 0, sy, -x * sx, -y * sy)
  const a = view(side, 6.7), b = view(end, 6.7)
  const dx = (b.x - a.x) * W, dy = (b.y - a.y) * H
  const inv = 1 / Math.max(1, Math.hypot(dx, dy))
  const nx = -dy * inv, ny = dx * inv
  // Project the shortest span perpendicular to the net. At the near post
  // the longer ends then stay soft even as the lens changes perspective.
  function stripe(from: number, to: number) {
    const p = view(end, 6.7 + from), q = view(end, 6.7 + to)
    const v = (p.x - b.x) * W * nx + (p.y - b.y) * H * ny
    const w = (q.x - b.x) * W * nx + (q.y - b.y) * H * ny
    return ctx.createLinearGradient(b.x * W + v * nx, b.y * H + v * ny, b.x * W + w * nx, b.y * H + w * ny)
  }
  const cover = ease(.844, .938, t)
  const light = stripe(-half, half)
  light.addColorStop(0, "rgba(35,72,200," + cover + ")")
  light.addColorStop(.24, "#2848ca")
  light.addColorStop(.47, "#4e65d8")
  light.addColorStop(.61, "#3b56ce")
  light.addColorStop(.75, "#2c49c2")
  light.addColorStop(1, "rgba(37,76,205," + cover + ")")
  ctx.globalAlpha = alpha
  ctx.fillStyle = light
  ctx.fillRect(x, y, width, height)
  // The highlight and contact shadows lie on the same plane as the lines.
  function pool(x: number, y: number, across: number, along: number, color: string, lean = 0, rim = "transparent") {
    const p = view(x, y), u = view(x + across, y - across * lean), v = view(x, y + along)
    ctx.save()
    ctx.transform((u.x - p.x) * W, (u.y - p.y) * H, (v.x - p.x) * W, (v.y - p.y) * H, p.x * W, p.y * H)
    const spot = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    spot.addColorStop(0, color)
    spot.addColorStop(1, rim)
    ctx.fillStyle = spot
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  ctx.globalAlpha = inkOpacity(alpha * ease(.716, .846, t))
  // The key light sweeps diagonally across the floor as the camera turns.
  pool(5.25 - .81 * orbit, 6.37 + .41 * orbit, 2.85 + 3.55 * orbit, Math.min(half - .36, 2.5),
    "rgba(196,215,255," + (.20 + .28 * orbit) + ")", .69 * orbit, "rgba(172,191,240,0)")
  const shadow = stripe(-.24, 1.03 - .42 * orbit)
  shadow.addColorStop(0, "rgba(2,20,80,0)")
  shadow.addColorStop(.47, "rgba(2,20,80,.18)")
  shadow.addColorStop(1, "rgba(2,20,80,0)")
  ctx.globalAlpha = inkOpacity(alpha * ease(.699, .769, t))
  ctx.fillStyle = shadow
  ctx.fillRect(x, y, width, height)
  for (const x of [0, 6.1]) pool(x, 6.79, .2, .37, "rgba(2,14,62,.49)")
  ctx.restore()
  pen.save()
  pen.globalAlpha = 1
  pen.clip(mat)
  pen.imageSmoothingEnabled = true
  pen.drawImage(layer, x, y, width, height)
  pen.restore()
  const skirt = line(view, [[side, far], [side, near], [side, near, -.21], [side, far, -.21]])
  const edge = stripe(-half, half)
  edge.addColorStop(0, "rgba(5,29,101," + cover + ")")
  edge.addColorStop(.25, "#173388")
  edge.addColorStop(.74, "#132e79")
  edge.addColorStop(1, "rgba(5,29,101," + cover + ")")
  pen.globalAlpha = inkOpacity(alpha * ease(.786, .854, t))
  pen.fillStyle = edge
  pen.fill(skirt)
}

// Match the chamfered feet and sleeves in the rendered court.
function post(ctx: Pen, view: View, x: number, alpha: number) {
  function block(cx: number, w: number, h: number, low: number, high: number, colors: [string, string, string]) {
    const l = cx - w, r = cx + w, f = 6.7 - h, n = 6.7 + h, d = w * .36
    fill(ctx, line(view, [[l, f + d, low], [l, n - d, low], [l + d, n, low], [r - d, n, low],
      [r, n - d, low], [r, n - d, high], [r - d, n, high], [l + d, n, high], [l, n - d, high], [l, f + d, high]]), colors[0])
    fill(ctx, line(view, [[l + d, n, low], [r - d, n, low], [r, n - d, low], [r, n - d, high],
      [r - d, n, high], [l + d, n, high]]), colors[1])
    fill(ctx, line(view, [[l, f + d, high], [l + d, f, high], [r - d, f, high], [r, f + d, high],
      [r, n - d, high], [r - d, n, high], [l + d, n, high], [l, n - d, high]]), colors[2])
  }
  ctx.globalAlpha = alpha
  block(x + (x ? .042 : -.042), .103, .177, 0, .107, ["#152957", "#091d48", "#29457e"])
  block(x, .064, .066, .107, .218, ["#8dabdf", "#6787bc", "#eef5ff"])
  block(x, .031, .031, .218, 1.55, ["#d7e5ff", "#9eb9eb", "#fff"])
}

function surface(ctx: Pen, view: View, t: number, light: number, alpha: number, orbit: number) {
  // Expand from the posts. Drawing the full perimeter before it fits
  // would reveal a hard vertical crop while the camera is still moving.
  const span = ease(.723, .944, t)
  const length = 6.7 * span
  const far = 6.7 - length, near = 6.7 + length
  // Keep the side light and posts on the wide fallback, so the first
  // decoded frame reveals texture rather than replacing a flat diagram.
  const relief = inkOpacity(ease(.676, .78, t))
  if (relief) landing(ctx, view, t, relief, span, orbit)
  if (light) {
    ctx.globalAlpha = alpha * light * .51
    fill(ctx, line(view, [[0, 6.7], [6.1, 6.7], [6.1, 8.68], [0, 8.68]]), "#94ebf2")
  }
  const sides = new Path2D()
  for (const x of [0, 6.1]) addPath(sides, view, [[x, far], [x, near]])
  ctx.globalAlpha = alpha
  chalk(ctx, sides, "#f5faff", 2.08)
  const inset = 3.05 * (1 - ease(.905, .955, t))
  const back = new Path2D()
  for (const y of [far, near]) {
    addPath(back, view, [[0, y], [3.05 - inset, y]])
    addPath(back, view, [[6.1, y], [3.05 + inset, y]])
  }
  if (inset < 3.05) chalk(ctx, back, "#f5faff", 2.08)
  ctx.globalAlpha = alpha * .79 * ease(.843, .929, t)
  const lines = new Path2D()
  for (const x of [.46, 5.64]) addPath(lines, view, [[x, far], [x, near]])
  if (length > 1.98) {
    for (const y of [4.72, 8.68]) addPath(lines, view, [[0, y], [6.1, y]])
    addPath(lines, view, [[3.05, far], [3.05, 4.72]])
    addPath(lines, view, [[3.05, 8.68], [3.05, near]])
  }
  if (length > 5.94) {
    const cap = 3.05 * ease(5.94, 6.7, length)
    for (const y of [.76, 12.64]) addPath(lines, view, [[3.05 - cap, y], [3.05 + cap, y]])
  }
  chalk(ctx, lines, "#deebff", 1.86)
}

function net(ctx: Pen, view: View, t: number, alpha: number) {
  // At macro distance only part of the tape is in front of the lens.
  // Gradually trade the fine cotton weave for a readable tactical mesh.
  const fine = 1 - ease(.553, .689, t)
  const span = mix(.87, 3.05, ease(.54, .714, t))
  const depth = mix(.53, 3.05, ease(.55, .696, t))
  const left = 3.05 - depth
  const right = 3.05 + span
  function strip(z: number, across = 0): Point3[] {
    return Array.from({ length: 33 }, (_, i) => {
      const x = mix(left, right, i / 32)
      return [x, 6.7 + across, tape(x) - z]
    })
  }
  // At macro distance the folded binding has two visible edges. Follow
  // the cable and hem in weave.py until the tactical mesh takes over.
  const ridge = strip(.00152 * fine, -.0022 * fine)
  const hem = strip(.0365 - .0004 * fine, .00096 * fine)
  const bottom = strip(.76)
  if (fine < 1) {
    ctx.globalAlpha = alpha * (1 - fine) * .79
    fill(ctx, line(view, [...ridge, ...bottom.slice().reverse()]), "#0b2a84")
  }
  if (fine > 0) {
    const mesh = new Path2D()
    for (let i = -Math.floor(depth / .0165); i <= Math.floor(span / .0165); i++) {
      const x = 3.05 + i * .0165
      const top = tape(x)
      addPath(mesh, view, [[x, 6.7, top - .0365], [x, 6.7, top - .76]])
    }
    for (let z = .044; z <= .76; z += .0165) {
      // The measured sag is negligible near centre, visible at the posts.
      const band: Point3[] = []
      for (let i = 0; i <= 8; i++) {
        const x = mix(left, right, i / 8)
        band.push([x, 6.7, tape(x) - z])
      }
      addPath(mesh, view, band)
    }
    const a = view(3.05, 6.7, 1.524)
    const b = view(3.05, 6.7, 1.5)
    const width = Math.hypot((b.x - a.x) * W, (b.y - a.y) * H) * .00094 / .024
    ctx.globalAlpha = alpha * fine * .75
    chalk(ctx, mesh, "#06153f", clamp(width * .94, .4, 4))
  }
  if (fine < 1) {
    const weave = new Path2D()
    for (let i = 1; i < 45; i++) {
      const x = i * 6.1 / 45
      if (x < left || x > right) continue
      addPath(weave, view, [[x, 6.7, tape(x)], [x, 6.7, tape(x) - .76]])
    }
    for (let i = 1; i <= 5; i++) addPath(weave, view, strip(.76 * i / 5))
    ctx.globalAlpha = alpha * (1 - fine) * .30
    chalk(ctx, weave, "#b8ceff", .66)
    for (const x of [0, 6.1]) {
      const support = alpha * (x ? ease(.681, .742, t) : ease(.727, .777, t))
      if (support) post(ctx, view, x, support)
      ctx.globalAlpha = support * .38
      chalk(ctx, line(view, [[x, 6.7, .218], [x, 6.7, 1.55]]), "#f6fbff", 2.35)
    }
  }
  ctx.globalAlpha = alpha
  const face = line(view, [...ridge, ...hem.reverse()])
  fill(ctx, face, "#d2e0fa")
  // Let the angled binding keep its sidelight until the weave
  // is too fine to resolve. Heights are those of the folded tape.
  const cloth = 1 - ease(.488, .715, t)
  if (inkOpacity(alpha * cloth)) {
    const near = view(2.96, 6.7, 1.524)
    const far = view(3.38, 6.7, 1.524)
    const clothLight = ctx.createLinearGradient(near.x * W, near.y * H, far.x * W, far.y * H)
    const colors = ["#a9b5cd", "#8d9fbd", "#7c8cab", "#6b7ea2", "#5c7093", "#4c6082"]
    colors.forEach((color, i) => clothLight.addColorStop(i / 5, color))
    ctx.globalAlpha = alpha * cloth
    ctx.fillStyle = clothLight
    ctx.fill(face)
    ctx.globalAlpha = alpha * cloth * .75
    fill(ctx, line(view, [...ridge, ...strip(.004, .0026).reverse()]), "#b5c7e4")
    ctx.globalAlpha = alpha * cloth * .5325
    fill(ctx, line(view, [...strip(.004, .0026), ...strip(.006, .0008).reverse()]), "#93aace")
    ctx.globalAlpha = alpha * cloth * .23
    chalk(ctx, line(view, strip(.0337, .001)), "#c7d5e9", .63)
  }
  ctx.globalAlpha = alpha * (1 - cloth * .13)
  chalk(ctx, line(view, ridge), "#fff", 2.2 * (1 - cloth * .08))
}

const kit = [
  ["#9cbdff", "#799ee4"], ["#b0cfff", "#81a4e7"],
  ["#e2eeff", "#a4c2fb"], ["#b7f484", "#7dcd94"],
]

function figure(ctx: Pen, player: ReturnType<typeof silhouettes>[number], opacity: number) {
  const { id, rear, strings, racket, body, sleeve } = player
  const [main, dim] = kit[id]
  ctx.globalAlpha = opacity
  fill(ctx, new Path2D(rear), dim)
  ctx.globalAlpha = opacity * .12
  fill(ctx, new Path2D(strings), main)
  ctx.globalAlpha = opacity
  chalk(ctx, new Path2D(racket), main, id === 3 ? 1.42 : 1.19)
  fill(ctx, new Path2D(body), main)
  ctx.globalAlpha = opacity * .63
  fill(ctx, new Path2D(sleeve), dim)
}

function viewfinder(t: number, scene: Shot) {
  if (t >= 1) return camera(scene.angle, scene.clock)
  const gate = craneCamera(t)
  return (x: number, y: number, z = 0) => {
    const p = gate(x, y, z)
    return { x: p.x, y: .5 + (p.y - .5) * 16 / 9 }
  }
}

function outline(ctx: Pen, t: number, scene: Shot) {
  const view = viewfinder(t, scene)
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  const floor = ease(.676, .837, t)
  const ink = ease(.83, .909, t)
  if (floor) surface(ctx, view, t, scene.light, floor, 1 - scene.angle)
  const players = ink > 0 ? silhouettes(view, scene.clock, W, H) : []
  if (ink) {
    ctx.globalAlpha = .26 * ink
    for (const player of players) fill(ctx, new Path2D(player.shadow), "#00134b")
    figure(ctx, players[0], ink)
    figure(ctx, players[1], ink)
  }
  net(ctx, projectNet(view, scene.angle), t, 1)
  const flightInk = inkOpacity(1 - ease(.684, .712, t))
  if (flightInk) {
    // At this distance the mesh continues in projection. The cork leaves
    // through the near edge of the frame while still recognisably feathered.
    ctx.save()
    ctx.translate(0, -H * 7 / 18)
    ctx.scale(W, H * 16 / 9)
    ctx.globalAlpha = flightInk
    const advance = 638 * Math.max(0, t - .51) ** 3.48
    paintFlight(ctx, craneCamera(t), t, advance)
    ctx.restore()
  }
  if (ink) {
    ctx.globalAlpha = ink
    drawResponse(ctx, view, scene.clock)
    figure(ctx, players[2], ink)
    figure(ctx, players[3], ink)
  }
}

// The player making the lunge is registered in both views. Keep one
// soft copy of that part of the frame so the player resolves first.
const focusPlates = new WeakMap<HTMLImageElement, HTMLCanvasElement | null>()
export function releaseLayers(pen: Pen | null, photo: HTMLImageElement) {
  if (pen) {
    const light = lightLayers.get(pen)?.canvas
    if (light) light.width = light.height = 0
    lightLayers.delete(pen)
  }
  const mask = focusPlates.get(photo)
  if (mask) mask.width = mask.height = 0
  focusPlates.delete(photo)
}

function focusPlate(photo: HTMLImageElement) {
  if (focusPlates.has(photo)) return focusPlates.get(photo)
  if (typeof document === "undefined") return null
  const mask = document.createElement("canvas")
  mask.width = W
  mask.height = H
  const ink = mask.getContext("2d")
  if (ink) {
    const field = ink.createRadialGradient(438, 268, 108, 438, 268, 342)
    field.addColorStop(0, "#fff")
    field.addColorStop(.24, "rgba(255,255,255,.86)")
    field.addColorStop(.76, "rgba(255,255,255,.14)")
    field.addColorStop(1, "rgba(255,255,255,0)")
    ink.fillStyle = field
    ink.fillRect(0, 0, W, H)
    ink.globalCompositeOperation = "source-in"
    ink.drawImage(photo, 0, 0, W, H)
    // The real post stands outside the playing lines. Fade the model
    // into the field colour before both posts can linger side by side.
    ink.globalCompositeOperation = "destination-over"
    ink.fillStyle = "#173dbe"
    ink.fillRect(0, 0, W, H)
  }
  focusPlates.set(photo, ink ? mask : null)
  return ink ? mask : null
}

function game(ctx: Pen, t: number, scene: Shot, width: number, photograph?: HTMLImageElement, take?: Exposure) {
  const photo = photograph && photograph.complete && photograph.naturalWidth ? scene.photo : 0
  if (photo < 1) {
    if (!take || take.weight < 1) outline(ctx, t, scene)
    if (take && take.weight > 0) {
      // A partial take is already composited on the field colour.
      // Applying its opacity twice would dim the net at the midpoint.
      ctx.globalAlpha = take.weight
      if (take.plate) ctx.drawImage(take.plate, 0, 0, W, H)
      ctx.drawImage(take.source, 0, 0, W, H)
      // Use the exposed frame even after a reverse scrub or a decode delay.
      const at = courtScroll(take.index)
      if (at > .52 && at < .74) {
        const exposed = shot(at)
        drawWake(ctx, camera(exposed.angle, exposed.clock), exposed.clock, width)
      }
    }
    const featherInk = inkOpacity(ease(.72, .758, scene.p))
    if (featherInk) {
      // The departing corner leaves the broadcast aperture ahead of the
      // photo. Feather only its edge, clear of the leftmost player.
      const feather = ctx.createLinearGradient(0, 0, 39, 0)
      feather.addColorStop(0, "#173dbe")
      feather.addColorStop(.24, "rgba(23,61,190,.84)")
      feather.addColorStop(.76, "rgba(23,61,190,.16)")
      feather.addColorStop(1, "rgba(23,61,190,0)")
      ctx.globalAlpha = featherInk
      ctx.fillStyle = feather
      ctx.fillRect(0, 0, 39, H)
    }
  }
  if (photo && photograph) {
    const player = photo < 1 ? focusPlate(photograph) : null
    const { edge, focus } = photoMask(photo)
    // Draw the blue-backed plate first. The model's remaining weight is
    // (1 - focus) * (1 - edge) across the entire frame.
    if (player) {
      ctx.globalAlpha = focus
      ctx.drawImage(player, 0, 0, W, H)
    }
    ctx.globalAlpha = player ? edge : photo
    ctx.drawImage(photograph, 0, 0, W, H)
  }
}

function clipFrame(ctx: Pen, frame: Box, t: number, radius: number) {
  const aspect = frame.w / W
  const vertical = frame.h / H
  // Clip to the poster during the first dissolve. Keep the net full bleed
  // during the pull-back until both posts fit in the moving court frame.
  if (t < JOIN || t >= .79) {
    const pad = Math.max(0, (frame.w - frame.h) / 2) * (1 - ease(.79, .955, t))
    ctx.beginPath()
    if (radius > 0 && ctx.roundRect) ctx.roundRect(frame.x, frame.y - pad, frame.w, frame.h + pad * 2, radius)
    else ctx.rect(frame.x, frame.y - pad, frame.w, frame.h + pad * 2)
    ctx.clip()
  }
  ctx.translate(frame.x, frame.y)
  ctx.scale(aspect, vertical)
}

// The intermediate aperture belongs to the displayed image. A second
// packet can interrupt the blend and must use that exact aperture again.
export function macroMix(from: number | undefined, to: number, amount: number) {
  if (from == null || amount <= 0 || amount >= 1 || timeAt(from) < .335) return
  // Bound the correction to one preview interval if a new gesture begins.
  const a = timeAt(from), b = timeAt(clamp(to, from - 6, from + 6))
  const t = mix(b, a, amount)
  const old = lens(a), next = lens(b), now = lens(t)
  const swap = next.width > old.width
  return {
    index: frameAt(t), swap,
    draw(ctx: Pen, back: CanvasImageSource, image: CanvasImageSource, art: Box, weight = 1) {
      // Draw the wider exposure first so the tape still reaches the edge.
      ctx.beginPath()
      ctx.rect(art.x, art.y, art.w, art.w)
      ctx.clip()
      const draw = (source: CanvasImageSource, c: typeof now) => {
        const width = art.w * c.width / now.width
        ctx.drawImage(source, art.x + art.w * now.cx - width * c.cx, art.y + art.w * now.cy - width * c.cy, width, width)
      }
      const top = weight * (swap ? amount : 1 - amount)
      ctx.globalAlpha = clamp((weight - top) / (1 - top))
      draw(swap ? image : back, swap ? next : old)
      ctx.globalAlpha = top
      draw(swap ? back : image, swap ? old : next)
    },
  }
}

export function paint(ctx: Pen, box: Stage, scene: Shot, image: CanvasImageSource | null,
                      frame?: Pick<CachedFrame, "index">, photograph?: HTMLImageElement,
                      cover?: { image: CanvasImageSource; amount: number; fromFrame?: number }, take?: Exposure) {
  const { art, court, film } = box
  const { flight, angle } = scene
  const blend = ease(inkStart, inkEnd, flight)
  if (blend) {
    // Match to the frame actually decoded, not an unready target. A slow
    // connection still reaches the vector surface without blocking the page.
    const committed = frame ? timeAt(frame.index) : flight
    const t = flight < .58 ? mix(clamp(committed, .45, .58), flight, blend) : flight
    const macro = { x: art.x, y: art.y + art.w * 7 / 32, w: art.w, h: art.w * 9 / 16 }
    const room = ease(.582, .755, t) * (1 - ease(.414, .51, scene.p))
    const field = box.opening && room ? between(court, box.opening, room) : court
    // In a single column, clear the actions as they enter from above.
    // On wide screens the frame stays beside the copy through the turn.
    const pin = court.x < court.w / 3 ? ease(wideStop, .795, scene.p) : 1 - angle
    const target = between(field, film, pin)
    const rect = between(macro, target, ease(.574, .977, t))
    ctx.save()
    clipFrame(ctx, rect, t, (1 - angle) * Math.min(20, rect.w * .028))
    game(ctx, t, scene, rect.w, photograph, take)
    ctx.restore()
  }
  if (blend < 1 && image) {
    ctx.save()
    // Preserve the court's exact contribution while a slow first frame fades up.
    const front = (1 - blend) * (1 - (cover?.amount || 0))
    const registered = cover && frame && macroMix(cover.fromFrame, frame.index, cover.amount)
    if (registered && cover) {
      registered.draw(ctx, cover.image, image, art, 1 - blend)
      ctx.restore()
      return
    }
    if (cover && front < 1) {
      ctx.globalAlpha = clamp((1 - blend) * cover.amount / (1 - front))
      ctx.drawImage(cover.image, art.x, art.y, art.w, art.w)
    }
    ctx.globalAlpha = front
    ctx.drawImage(image, art.x, art.y, art.w, art.w)
    ctx.restore()
  }
}
