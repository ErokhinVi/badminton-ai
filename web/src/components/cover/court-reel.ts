import { FrameCache } from "./frame-cache"
import { courtCount, courtFrame, courtPack, courtStep, courtStart, onPlate } from "./exposures"
import { clamp, ease, follow } from "./direction"

export type Exposure = {
  index: number
  source: CanvasImageSource
  plate?: HTMLImageElement
  preview: boolean
  weight: number
}

/** The match and the macro lens have disjoint working sets. Each can
 * independently fall back to the geometric court without blocking input. */
export class CourtReel {
  private cache: FrameCache
  private active = false
  private progress = 0
  private through = -1
  private composite?: CanvasRenderingContext2D | null
  private plateReady = false
  private goal = -1
  private stable = 0
  private last = -1
  private lastAt = -1
  private position = 0
  private speed = 0
  private fading = false
  private turning = false
  private refining = false
  private notify: () => void

  constructor(folder: string, notify: () => void) {
    this.notify = notify
    this.cache = new FrameCache({
      count: courtCount, packSize: courtPack, capacity: 8, pinLast: true,
      packUrl: part => folder + "/m" + part + ".bin",
      preview: { url: folder + "/low.bin", step: courtStep, capacity: 7 },
      // Patches contain only the moving parts. Until the background is
      // usable, a complete lower-resolution view is the better frame.
      accept: frame => (frame.preview || this.plateReady || !onPlate(frame.index)) &&
        (!(this.fading || this.turning) || frame.index === this.last),
      project: seconds => {
        // A settled destination follows the same spring as the camera.
        // During a drag, project its velocity only as far as the finger.
        const remaining = this.goal - this.position
        if (this.stable > .04 && Math.abs(remaining) < .04) {
          let cursor = { value: this.position, speed: this.speed }
          for (let t = seconds; t > 0; t -= .05) cursor = follow(cursor, this.goal, t)
          return courtFrame(cursor.value)
        }
        return courtFrame(clamp(this.position + this.speed * seconds,
          Math.min(this.position, this.goal), Math.max(this.position, this.goal)))
      },
      onReady: notify,
    })
  }

  sample(p: number, speed: number, elapsed: number, target: number, plate: HTMLImageElement, photo: number): Exposure | undefined {
    // At rest on the hero or at the original video nothing is requested.
    const forward = p > .205 && p < courtStart && (speed > .005 || target >= .32)
    const reverse = p > .93 && target < .93
    const inside = p >= courtStart && (p < .994 || this.active && photo < 1)
    if (!inside && !forward && !reverse) {
      if (p <= .205 || p < .36 && target < .201 || p >= .994) this.trim()
      else if (p < .38 && this.last >= 0) this.seek()
      return
    }
    const sweeping = Math.abs(target - p) > .012 || Math.abs(speed) > .05
    this.stable = Math.abs(this.goal - target) < .0005 ? this.stable + elapsed : 0
    this.goal = target
    const landing = target >= .445 && target <= .855 && (!sweeping ||
      this.stable > 0.09 && Math.abs(p - target) < 0.2)
    const at = courtFrame(p)
    const rate = courtFrame(p + speed / 60) - at
    const delta = this.lastAt < 0 ? 0 : at - this.lastAt
    const step = Math.abs(delta)
    // A late decode can point away from the reversing camera even
    // when it is closer to its target. Hold the exposed pose until
    // the camera crosses it, or release it on the next resting tick.
    this.turning = this.last >= 0 && delta * (at - this.last) < 0
    if (this.turning) this.notify()
    this.lastAt = at
    // A delayed network response must not cut between two different
    // views. Fade the held shot out while the tracked geometry moves on.
    if (this.progress && this.last >= 0 && Math.abs(at - this.last) > step + courtStep * 3)
      this.fading = true
    this.plateReady = !!(plate.complete && plate.naturalWidth)
    if (this.plateReady && this.progress < 1 && onPlate(Math.round(at))) {
      // If this device cannot allocate the temporary surface, dissolve
      // onto the self-contained preview and upgrade once fully opaque.
      this.plateReady = !!this.surface(plate.naturalWidth, plate.naturalHeight)
    }
    // A detail pack can catch the camera between sparse preview samples.
    // Close only this small gap at the pace of the camera or one frame at rest.
    const gap = Math.abs(Math.round(at) - this.last)
    const preview = !!this.cache.displayed?.preview
    // After that first sharp sample, allow one extra exposure to catch
    // the moving playhead. Otherwise a 1:1 stride can lag for a full shot.
    const stride = preview ? Math.max(1, Math.ceil(step)) : Math.round(step) + 1
    this.refining = (this.refining || preview) && this.progress === 1 &&
      !this.fading && !this.turning && stride <= 2 && gap > stride && gap < courtStep + stride
    this.cache.prioritizeMotion(sweeping, landing ? courtFrame(target) : undefined, this.refining ? stride : 0)
    this.active = true
    this.cache.start()
    this.position = p
    this.speed = speed
    const frame = this.cache.read(at, rate * 60)
    // Visiting the middle via a direct link should request its own frame
    // and neighbours only. Longer sequential reads follow actual motion.
    if (speed > .012 && p < .8) {
      const through = courtFrame(Math.min(1, Math.max(p, .4) + .065))
      if (through > this.through + (this.through < 0 ? 0 : courtPack / 2)) {
        this.through = through
        this.cache.warm(through)
      }
    }
    if (!inside) return
    if (!frame) {
      if (this.fading) {
        // The last surface may have been discarded by a memory-limited
        // decoder. A held frame can never block the next valid exposure.
        this.seek()
        this.notify()
      }
      return
    }
    const patch = !frame.preview && onPlate(frame.index)
    const warming = sweeping && !this.cache.hasTimeline
    if (!this.progress && (warming || Math.abs(frame.index - at) > courtStep + 1)) return

    if (this.fading) {
      this.progress = clamp(this.progress - Math.min(elapsed, .04) / .145)
      this.notify()
      if (!this.progress) {
        this.last = -1
        this.fading = false
        this.cache.unpin()
        return
      }
    } else if (this.progress < 1) {
      this.progress = clamp(this.progress + Math.min(elapsed, .04) / .16)
      if (this.progress < 1 || !this.plateReady) this.notify()
    }
    this.last = frame.index
    const weight = ease(.4, .442, p) * ease(0, 1, this.progress)
    const exposure: Exposure = {
      index: frame.index,
      source: frame.image,
      plate: patch ? plate : undefined,
      preview: frame.preview,
      weight,
    }
    // Mix with the moving outline exactly once. Applying opacity separately
    // to the blue background and a transparent WebP darkens white lines.
    if (weight > 0 && weight < 1) {
      const w = patch ? plate.naturalWidth : frame.image.width
      const h = patch ? plate.naturalHeight : frame.image.height
      const ctx = this.surface(w, h)
      if (ctx) {
        ctx.fillStyle = "#173dbe"
        ctx.fillRect(0, 0, w, h)
        if (patch) ctx.drawImage(plate, 0, 0)
        ctx.drawImage(frame.image, 0, 0)
        exposure.plate = undefined
        exposure.source = ctx.canvas
      } else if (patch) return
    } else this.releaseComposite()
    return exposure
  }

  private surface(width: number, height: number) {
    if (this.composite === undefined) {
      const surface = document.createElement("canvas")
      this.composite = surface.getContext("2d", { alpha: false })
    }
    const canvas = this.composite?.canvas
    if (canvas && (canvas.width !== width || canvas.height !== height)) {
      canvas.width = width
      canvas.height = height
    }
    return this.composite
  }

  private releaseComposite() {
    if (!this.composite) return
    this.composite.canvas.width = this.composite.canvas.height = 1
    this.composite = undefined
  }

  pause() {
    // A held frame can be composited again on the first visible tick.
    this.releaseComposite()
    this.cache.pause()
  }

  seek() {
    this.cache.unpin()
    this.progress = 0
    this.goal = -1
    this.stable = 0
    this.last = this.lastAt = -1
    this.fading = this.turning = this.refining = false
  }

  trim() {
    if (!this.active) return
    this.releaseComposite()
    this.cache.trim()
    this.active = false
    this.seek()
  }

  dispose() {
    this.releaseComposite()
    this.cache.dispose()
  }
}
