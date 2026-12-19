import { camera } from "@/components/cover/episode"
import { posesAt, silhouettes } from "@/components/cover/athletes"
import { ease, mix, clamp, shot, wideStop } from "@/components/cover/direction"
import { outline } from "@/components/cover/paint"
import type { Pen } from "@/components/cover/brush"

// Illustration of the public EuroGames point (see MEDIA.md). The step and
// racket position are coaching cues, never observations for the tracker.
export function actionAt(seconds: number) {
  const t = seconds % 6
  const lift = 1 - ease(.92, 1.65, t) + ease(3.84, 4.42, t)
  const advance = t < 3.5 ? 1 : ease(3.82, 5.55, t)
  return { lift, advance, clock: mix(21.2, 21.93, advance) }
}

// Same 37 exposures and held contact as the six-second film.
function playhead(t: number) {
  if (t >= 3.6) return 21.1 + .1 * ease(3.63, 3.98, t)
  return 21.2 + 32 / 30 * clamp((t - .97) / 2.21)
}

function drawCourt(pen: CanvasRenderingContext2D, clock: number) {
  const scene = shot(wideStop)
  scene.clock = clock
  const { width, height } = pen.canvas
  pen.clearRect(0, 0, width, height)
  pen.save()
  pen.scale(width / 848, height / 478)
  outline(pen as Pen, 1, scene, width, undefined, "club")
  pen.restore()
}

// Blend registered views instead of running the return back to the start.
const rest = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>()
export function projectStep(canvas: HTMLCanvasElement, seconds: number) {
  const pen = canvas.getContext("2d")
  if (!pen) return
  const { lift, advance, clock } = actionAt(seconds)
  drawCourt(pen, playhead(seconds))
  if (seconds > 3.15 && seconds < 3.6) {
    let first = rest.get(canvas)
    if (!first) {
      first = document.createElement("canvas")
      first.width = canvas.width
      first.height = canvas.height
      const start = first.getContext("2d")
      if (!start) return
      drawCourt(start, 21.1)
      rest.set(canvas, first)
    }
    pen.save()
    pen.globalAlpha = ease(3.15, 3.59, seconds)
    pen.drawImage(first, 0, 0, canvas.width, canvas.height)
    pen.restore()
  }
  if (lift < .001) return
  const view = camera(1, 21.2)
  const actor = silhouettes(view, clock)[3]
  const foot = view(2.025, 9.434, .004)
  const start = view(2.22, 10.94, .004)
  const joints = posesAt(clock)[3]
  const wrist = view(...joints[6])
  const tip = view(joints[6][0] - .15, joints[6][1] - .46, joints[6][2] + .21)
  pen.save()
  pen.scale(canvas.width / 848, canvas.height / 478)
  pen.lineCap = "round"
  pen.lineJoin = "round"
  pen.globalAlpha = lift
  pen.beginPath()
  pen.ellipse(848 * foot.x, 478 * foot.y, 36, 15, .16, 0, Math.PI * 2)
  pen.fillStyle = "#b9ff6a6b"
  pen.fill()
  pen.strokeStyle = "#dfffac"
  pen.lineWidth = 2.2
  pen.stroke()
  pen.beginPath()
  pen.moveTo(848 * start.x, 478 * start.y)
  pen.lineTo(848 * foot.x, 478 * foot.y)
  pen.stroke()
  pen.globalAlpha = .8 * lift * ease(0, .35, advance)
  pen.fillStyle = "#a0efa1"
  pen.fill(new Path2D(actor.rear))
  pen.fillStyle = "#f3ffe5"
  pen.fill(new Path2D(actor.body))
  pen.lineWidth = 2
  pen.strokeStyle = "#f5ffdb"
  pen.beginPath()
  pen.moveTo(848 * wrist.x, 478 * wrist.y)
  pen.lineTo(848 * tip.x, 478 * tip.y)
  pen.stroke()
  pen.beginPath()
  pen.ellipse(848 * tip.x, 478 * tip.y, 6, 4, -.35, 0, 2 * Math.PI)
  pen.stroke()
  pen.restore()
}
