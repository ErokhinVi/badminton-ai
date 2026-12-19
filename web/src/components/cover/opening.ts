import type { Frame, Pen } from "./brush"
import type { Studio } from "./editions"
import { craneCamera } from "./crane"
import { ease, mix, scrub } from "./direction"
import { equipment } from "./equipment"
import { featherCentre, paintFlight, paintTape } from "./quill"
import { place, pool, rad } from "./studio-light"

export const handoff = .163

// All three scenes use separate, optically lit pieces of equipment.
// The replay and the tracked shuttle never sample a picture of the logo,
// an entire scene or an earlier step of the scroll.
const barrel: Frame = [-1.28, -.64, 7.2, 1.28]
const feather: Frame = [-.724, -.544, 1.56, 1.088]
const hoop: Frame = [-1.68, -2.096, 3.36, 5.6]

function stillLife(ctx: Pen, variant: Studio, sheet: HTMLImageElement, p: number, drift: number, stacked: boolean) {
  const film = equipment[variant]
  const u = scrub(p / .112, .109, .21)
  const travel = scrub(p / .117, .067, .263)
  const back = scrub(travel, .11, .26)
  // The lens moves in depth as the near equipment passes. Each object
  // has its own distance from the lens and its own angular velocity.
  function part(cut: Frame, size: Frame, x: number, y: number, scale: number, angle: number, depth: number,
    pitch = 0, tilt = 0) {
    const [sx, sy, sw, sh] = cut
    const uv: Frame = [sx / film.width, sy / film.height, sw / film.width, sh / film.height]
    ctx.save()
    place(ctx, x, y, scale / (1 - depth * travel), angle)
    if (ctx.equipment) ctx.equipment(sheet, uv, size, pitch * rad, tilt * rad)
    else {
      if (pitch) ctx.scale(Math.cos((pitch + tilt) * rad) / Math.cos(pitch * rad), 1)
      ctx.drawImage(sheet, uv[0] * sheet.naturalWidth, uv[1] * sheet.naturalHeight,
        uv[2] * sheet.naturalWidth, uv[3] * sheet.naturalHeight, ...size)
    }
    ctx.restore()
  }

  ctx.save()
  ctx.globalAlpha *= 1 - ease(.076, .114, p)
  if (variant === "club") {
    const { sealed, wild, open, flight, loft } = equipment.club
    // On a phone, the rear tube leaves through the side below the copy.
    const bx = .26 + (stacked ? -1.32 : .582) * back - .006 * drift
    const by = .158 + (stacked ? .17 : -.962) * back + .004 * drift
    const frontX = .429 + .956 * u
    const frontY = .572 - (stacked ? .325 : .705) * u + .003 * drift
    if (back < .9) {
      pool(ctx, bx + .31, by + .294, .436, .078, 41, "#2a431520")
      part(sealed, barrel, bx, by, .121, 41 - 26 * back + .46 * drift, -.21, 10, 22 * back)
    }
    part(wild, barrel, .254 + .637 * u, 1.19 + .728 * u + .008 * drift, .139, -38 + 19 * u, .24, 16, 8 * u)
    pool(ctx, frontX + .262, frontY - .126, .475, .113, -35, "#07251641")
    part(open, barrel, frontX, frontY, .162, -35 + (stacked ? 19 : 8) * u - .6 * drift,
      .16, 22.8, 14 * u + 1.35 * drift)
    part(flight, feather, .622 + (stacked ? .66 : .115) * travel, .198 - (stacked ? .017 : .497) * travel - .009 * drift,
      .145, -83 + 59 * travel + 3 * drift, -.255)
    part(loft, feather, .867 + .587 * travel, .694 + .057 * travel + .009 * drift,
      .152, 59 - 39 * travel - 4 * drift, .27)
  } else if (variant === "forest") {
    const x = .487 + .81 * u, y = .479 + .968 * u
    pool(ctx, x + .126, y + .24, .668, .34, 46, "#00130c5c")
    part(equipment.forest.hero, barrel, x, y, .204, 44 - u * 18 + drift, .24, 31, 14 * u + 2.45 * drift)
  } else {
    const x = .59 + .92 * u, y = .476 + .54 * u + .004 * drift
    const angle = 26 + 37 * u - 1.52 * drift
    pool(ctx, x + .043, y + .062, .36, .465, angle, "#00190361")
    part(equipment.grass.racket, hoop, x, y, .225, angle, -.184)
    pool(ctx, .483 + u, .60 + .416 * u, .192, .105, -39, "#04160680")
    part(equipment.grass.loft, feather, .815 + .577 * travel, .828 - .485 * travel - .008 * drift,
      .155, 122 - 74 * travel + drift * 3, .176)
  }
  ctx.restore()
}

// The live subject uses the exact lens, spin, dimensions and 16 articulated
// feathers of the net shot. Only the entrance is time-based. At the join
// the local scale and orientation resolve to identity with zero velocity.
export function opening(ctx: Pen, variant: Studio, p: number, t: number, entry: number,
  sheet?: HTMLImageElement, stacked = false) {
  const drift = Math.sin(Math.PI * scrub(entry, .23, .42)) * (1 - ease(0, .052, p))
  const inFlight = ease(0, handoff, p)
  ctx.save()
  ctx.lineJoin = "round"
  ctx.lineCap = "round"
  if (sheet && p < .114) stillLife(ctx, variant, sheet, p, drift, stacked)
  const view = craneCamera(t)
  if (p > .12) {
    const distance = 1 - ease(.12, handoff, p)
    ctx.save()
    ctx.translate(.72 * distance, .55 * distance)
    paintTape(ctx, view, t, true)
    ctx.restore()
  }
  const along = 1 - inFlight
  const point = featherCentre(view, t)
  const [x, y, scale, turn] = variant === "club" ? [.333, .807, .354, 36] :
    variant === "forest" ? [.31, .245, .628, 91] : [.483, .55, .578, 3]
  const arc = Math.sin(inFlight * Math.PI)
  place(ctx, mix(x, point.x, inFlight) + (variant === "club" ? .019 : .054) * arc - .007 * drift,
    mix(y, point.y, inFlight) - .072 * arc - .006 * drift, mix(scale, 1, inFlight),
    turn * along - arc * (variant === "forest" ? 9 : 15) - 2 * drift)
  ctx.translate(-point.x, -point.y)
  paintFlight(ctx, view, t, 0, true, along * -.96 + .24 * drift)
  ctx.restore()
}

export function studioStill(ctx: Pen, side: number, variant: Studio, sheet?: HTMLImageElement) {
  ctx.save()
  ctx.imageSmoothingQuality = "high"
  ctx.scale(side, side)
  opening(ctx, variant, 0, 0, 1, sheet)
  ctx.restore()
}
