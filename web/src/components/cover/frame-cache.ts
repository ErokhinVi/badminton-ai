// Independent WebP frames in whole, same-origin files. No video seeks or Range support required.
export type FrameCacheOptions = {
  count: number
  packSize: number
  packUrl: (part: number) => string
  capacity: number
  preview?: { url: string; step: number; capacity?: number }
  prefetch?: boolean
  pinLast?: boolean
  preferDetail?: boolean
  project?: (seconds: number) => number
  accept?: (frame: Pick<CachedFrame, "index" | "preview">) => boolean
  onReady: () => void
}

export type CachedFrame = {
  index: number
  preview: boolean
  image: ImageBitmap | HTMLImageElement
}

type Slot = {
  index: number
  preview: boolean
  part: number
  blob?: Blob
  broken?: boolean
  retried?: boolean
}

type Link = EventTarget & { saveData?: boolean; effectiveType?: string }
type Pack = { slots: Slot[]; failures: number }
const maxBytes = 32 * 1024 * 1024
const vp8 = 0x56503820, vp8l = 0x5650384c, vp8x = 0x56503858

// RIFF lengths exclude the first eight bytes. Accept the pack atomically so a
// missing or broken member cannot shift the rest of the sequence by one frame.
export function unpackWebP(buffer: ArrayBuffer, count: number): Blob[] {
  const view = new DataView(buffer)
  const spans: number[] = []
  let pos = 0
  if (view.byteLength > maxBytes || !Number.isSafeInteger(count) || count < 1) throw Error("Invalid pack")
  for (let i = 0; i < count; i++) {
    if (pos + 20 > view.byteLength || view.getUint32(pos) !== 0x52494646 ||
        view.getUint32(pos + 8) !== 0x57454250) throw Error("WebP header missing")
    const end = pos + 8 + view.getUint32(pos + 4, true)
    if (end % 2 || end > view.byteLength) throw Error("Invalid WebP size")
    let image = false
    for (let cursor = pos + 12; cursor < end;) {
      if (cursor + 8 > end) throw Error("Truncated chunk")
      const type = view.getUint32(cursor)
      const bytes = view.getUint32(cursor + 4, true)
      if (type === vp8 || type === vp8l) {
        if (image || bytes < (type === vp8 ? 10 : 5)) throw Error("Invalid image chunk")
        image = true
      } else if (cursor === pos + 12 && (type !== vp8x || bytes !== 10)) throw Error("Invalid WebP type")
      cursor += 8 + bytes + (bytes % 2)
      if (cursor > end) throw Error("Invalid chunk size")
    }
    if (!image) throw Error("Missing image chunk")
    pos = end
    spans.push(pos)
  }
  if (pos !== view.byteLength) throw Error("Incorrect frame count")
  const pack = new Blob([buffer])
  return spans.map((end, i) => pack.slice(spans[i - 1] ?? 0, end, "image/webp"))
}

function release(image: CachedFrame["image"]) {
  if ("close" in image) image.close()
  else image.removeAttribute("src")
}

class ImageDecodeTimeout extends Error {}

async function decode(blob: Blob, signal: AbortSignal, native: { stalled: boolean }): Promise<CachedFrame["image"]> {
  if (typeof createImageBitmap === "function" && !native.stalled) {
    let watchdog: ReturnType<typeof setTimeout> | undefined
    try {
      // A suspended bitmap decode cannot be aborted, even across a tab
      // switch. Stop dispatching native work if a slot fails to settle.
      const task = createImageBitmap(blob)
      const stalled = new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => {
          native.stalled = true
          void task.then(bitmap => bitmap.close(), () => {})
          reject(Error("Bitmap decoder stalled"))
        }, 1200)
      })
      return await Promise.race([task, stalled])
    } catch (error) {
      // Some Safari versions support the API but reject WebP blobs.
      if (signal.aborted || typeof Image === "undefined") throw error
    } finally {
      clearTimeout(watchdog)
    }
  }
  const image = new Image()
  const url = URL.createObjectURL(blob)
  // Removing src alone can leave a WebKit decode pending indefinitely.
  let cancel!: () => void
  let deadline: ReturnType<typeof setTimeout> | undefined
  const aborted = new Promise<void>((resolve, reject) => {
    cancel = () => reject(Error("Image decode cancelled"))
    // Some mobile engines deliver the pixels but never settle decode().
    // A loading error must also free its slot even without a tab switch.
    deadline = setTimeout(() => {
      if (!image.complete) reject(new ImageDecodeTimeout("Image decoder stalled"))
      else if (image.naturalWidth) resolve()
      else reject(Error("Image unavailable"))
    }, 1500)
  })
  signal.addEventListener("abort", cancel, { once: true })
  try {
    image.src = url
    await Promise.race([image.decode(), aborted])
    return image
  } catch (error) {
    image.removeAttribute("src")
    throw error
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener("abort", cancel)
    URL.revokeObjectURL(url)
  }
}

function windowFor(slots: Slot[], center: number, dir: number, lead: number, limit: number, refine = false) {
  const result: Slot[] = []
  const add = (i: number) => {
    const slot = slots[i]
    if (slot && result.length < limit && !result.includes(slot)) result.push(slot)
  }
  add(center)
  add(center + dir * lead)
  // Adjacent samples straddle fractional motion when the camera travels
  // several exposures a tick. The existing capacity still bounds residency.
  if (refine && lead >= 3) {
    add(center + dir * (lead - 1))
    add(center + dir * (lead + 1))
  }
  add(center + dir)
  add(center - dir)
  for (let i = 2; i < slots.length && result.length < limit; i++) {
    add(center + dir * i * lead)
    add(center + dir * (2 * i - 2))
    add(center + dir * (2 * i - 1))
    add(center - dir * i)
  }
  return result
}

export class FrameCache {
  private readonly full: Slot[]
  private readonly low: Slot[] = []
  private readonly packs: Pack[] = []
  private readonly images = new Map<Slot, CachedFrame>()
  private readonly fetching = new Map<number, AbortController>()
  private readonly decoding = new Set<Slot>()
  private wanted: Slot[] = []
  private readonly ahead: Slot[] = []
  private detailStep = 0
  private detailMs = 0
  private previewMs = 0
  private active?: AbortController
  private disposed = false
  private target = -1
  private seeking?: boolean
  private landing = -1
  private constrained = false
  private incomplete = false
  private restricted = false
  private disconnected = false
  private readonly reconnect = () => {
    this.disconnected = false
    this.pump()
  }
  private moving = false
  private direction = 1
  private lead = 1
  private decodeMs = 0
  private readonly native = { stalled: false }
  private shown?: { index: number; preview: boolean }

  constructor(private readonly options: FrameCacheOptions) {
    const { count, packSize, capacity, preview } = options
    for (const n of [count, packSize, capacity, preview?.step ?? 1, preview?.capacity ?? 5]) {
      if (!Number.isSafeInteger(n) || n < 1) throw RangeError("Invalid frame cache dimensions")
    }
    this.full = Array.from({ length: count }, (_, index) => {
      const part = Math.floor(index / packSize)
      const slot = { index, part, preview: false }
      if (!this.packs[part]) this.packs[part] = { slots: [], failures: 0 }
      this.packs[part].slots.push(slot)
      return slot
    })
    if (preview) {
      const part = this.packs.length
      this.low = Array.from({ length: Math.ceil(count / preview.step) }, (_, i) =>
        ({ index: i * preview.step, part, preview: true }))
      this.packs.push({ slots: this.low, failures: 0 })
    }
  }

  // Don't pull the entire sequence over the network while the visitor is
  // reading the title. Warm only the intro until there is scroll intent.
  private ceiling = -1

  private waiter?: { through: number; ready: () => void }

  private notifyWarm() {
    const waiter = this.waiter
    if (!waiter) return
    const part = Math.floor(waiter.through / this.options.packSize)
    for (let i = 0; i <= part; i++) if (!this.packs[i]?.slots[0].blob) return
    this.waiter = undefined
    waiter.ready()
  }

  warm(through: number, whenBuffered?: () => void) {
    this.ceiling = Math.max(this.ceiling, Math.min(this.options.count - 1, Math.floor(through)))
    this.waiter = whenBuffered ? { through: Math.min(this.ceiling, through), ready: whenBuffered } : undefined
    this.notifyWarm()
    this.pump()
  }

  endWarm() {
    this.ceiling = -1
    this.waiter = undefined
  }

  // A slow opening still benefits from finishing the small scroll timeline.
  // Leave this transfer in flight without dispatching more work at rest.
  hold() {
    this.endWarm()
    this.ahead.length = 0
    this.seeking = undefined
    this.releaseImages()
  }

  start() {
    if (this.active || this.disposed) return
    this.active = new AbortController()
    // A mobile data switch can arrive halfway through a rally. Keep the
    // current pose, cached exposures and local drawing. Stop only downloads.
    const link = (globalThis.navigator as Navigator & { connection?: Link })?.connection
    const limited = () => !!link?.saveData || /2g/.test(link?.effectiveType || "")
    this.restricted = limited()
    link?.addEventListener?.("change", () => {
      const next = limited()
      if (this.restricted === next) return
      this.restricted = next
      if (this.restricted) this.abortTransfers()
      else this.pump()
    }, { signal: this.active.signal })
    this.pump()
  }

  private abortTransfers() {
    for (const job of this.fetching.values()) job.abort()
    this.fetching.clear()
  }

  pause() {
    this.active?.abort()
    this.active = undefined
    this.abortTransfers()
    this.ahead.length = 0
    // Keep only the painted exposure while hidden. Rebuild the window on
    // the next read, even when the camera resumes at the same position.
    const visible = this.displayed
    for (const [slot, frame] of this.images) {
      if (frame === visible) continue
      release(frame.image)
      this.images.delete(slot)
    }
    this.wanted = []
    this.seeking = undefined
    this.target = -1
    // createImageBitmap is not cancellable. Keep those slots counted until
    // settlement, even if a rapid pause/start creates a new generation.
  }

  // The next camera needs memory for its own decoded frames. Retain the
  // downloaded bytes for the reverse gesture without keeping both surfaces.
  trim() {
    this.pause()
    this.releaseImages()
  }

  private releaseImages() {
    for (const { image } of this.images.values()) release(image)
    this.images.clear()
    this.wanted = []
    this.unpin()
  }

  reset() {
    this.trim()
    if (this.disconnected) window.removeEventListener("online", this.reconnect)
    this.disconnected = false
    this.incomplete = false
    for (const pack of this.packs) {
      pack.failures = 0
      for (const slot of pack.slots) {
        slot.blob = undefined
        slot.broken = false
        slot.retried = false
      }
    }
    this.ceiling = -1
    this.waiter = undefined
    this.direction = 1
  }

  dispose() {
    this.disposed = true
    this.reset()
  }

  // Leaving the film for the vector court also ends our directional constraint.
  // Never re-use a frame held on the other side of a jump when scrubbing back.
  unpin() {
    this.shown = undefined
    this.target = -1
  }

  prime(index?: number) {
    // When the other lens is still visible, only compressed bytes are
    // needed. Do not retain both sets of decoded surfaces to prepare a turn.
    if (index != null && this.fetching.size >= 3) return
    const slot = index == null ? this.low[0] : this.full[index]
    if (!this.active || !slot || slot.blob || this.fetching.has(slot.part)) return
    const pack = this.packs[slot.part]
    if (pack.failures < 2) return this.fetchPack(slot.part, pack)
  }

  // A complete, coarse timeline can arrive earlier than the second
  // detailed frame on a constrained link. Give it the connection while
  // moving, then request the sharp endpoint as soon as the gesture rests.
  prioritizeMotion(active: boolean, landing?: number, detailStep = 0) {
    this.detailStep = detailStep
    this.landing = landing == null ? -1 : Math.floor(Math.round(landing) / this.options.packSize)
    if (active === this.moving) return
    this.moving = active
    if (!active) this.ahead.length = 0
    if (!active && (!this.hasTimeline || this.incomplete)) this.pump()
  }

  // A 40 ms decode can miss two ticks of the automatic opening.
  get delayed() { return this.detailMs > 40 }

  get limited() { return this.constrained || this.decodeMs > 10 }

  // A full frame can arrive well before the lower resolution sequence.
  // A lone keyframe is not enough to begin a continuous camera movement.
  get hasTimeline() {
    return !this.low.length || !!this.low[0].blob
  }

  // Borrow the pinned exposure in this rAF only. The next decode can
  // release it as soon as the playhead advances out of the window.
  get displayed() {
    if (!this.shown) return
    const { index, preview } = this.shown
    return this.images.get(preview ? this.low[index / this.options.preview!.step] : this.full[index])
  }

  // Predict the two exposures needed when the decoders return. A slow
  // detail layer may cross several preview steps in one decode. Use the
  // cheaper layer then, or when the detailed frame lacks its background.
  private forecast(speed: number) {
    this.ahead.length = 0
    const { project, preview, accept } = this.options
    if (!project || !preview || !this.moving) return
    const delay = (this.detailMs || this.previewMs) / 1000
    const travel = speed * delay
    if (delay <= 1 / 80 || travel <= 1.5) return
    const previewDelay = this.previewMs / 1000 || delay
    const preferPreview = travel > 3 * preview.step && previewDelay < delay * 2 / 3
    for (let i = 0; i < 2; i++) {
      // Allow part of a paint interval for presentation, then leave
      // at least one nominal animation tick between the two samples.
      const at = (lag: number) => project(lag + .012 + i * Math.max(1 / 60, lag / 2))
      const next = this.full[Math.round(at(delay))]
      // Keep the pack in demand even while a preview covers the gap.
      if (next && !next.blob) this.ahead.push(next)
      const low = preferPreview || !next?.blob || next.broken || accept && !accept(next)
      const fallback = low ? this.low[Math.round(at(previewDelay) / preview.step)] : undefined
      const slot = fallback?.blob && !fallback.broken ? fallback : next
      if (!slot || this.ahead.includes(slot)) continue
      // Two near-identical decodes leave a longer hole after a fast turn.
      const margin = speed * (slot.preview ? previewDelay : delay) * .3
      if (!i && [...this.decoding].some(s => Math.abs(s.index - slot.index) < margin)) continue
      this.ahead.push(slot)
    }
  }

  private reserve(layer: Slot[]) {
    if (!this.ahead.length) return layer
    // Keep in-flight frames eligible until they arrive. Both layer caps
    // and the slot for the last painted frame still apply.
    const active = [...this.ahead, ...this.decoding].filter(s => s.preview === layer[0].preview)
    return [...new Set([layer[0], ...active, ...layer])].slice(0, layer.length)
  }

  // Draw before returning from this rAF. Never retain or close a borrowed frame.
  read(frame: number, velocity = 0, seeking?: boolean): CachedFrame | null {
    if (this.disposed || !Number.isFinite(frame)) return null
    const { count, packSize, capacity, preview } = this.options
    const index = Math.max(0, Math.min(count - 1, Math.round(frame)))
    const speed = Number.isFinite(velocity) ? velocity : 0
    const dir = (this.target >= 0 && Math.sign(index - this.target)) || Math.sign(speed) || this.direction
    const expected = Math.min(packSize, Math.max(1, Math.round(Math.abs(speed) / 60)))
    // During a fast macro pass the measured stride accounts for refresh
    // rate and the nonlinear lens. Under decode pressure, keep the old
    // velocity estimate so the preview stream retains priority.
    const stride = Math.abs(index - this.target)
    const observe = this.options.preferDetail && this.target >= 0 && this.shown && this.decodeMs < 10
    const lead = observe && stride > 0 && stride <= packSize ? stride : expected
    if (index !== this.target || dir !== this.direction || lead !== this.lead || this.seeking !== seeking) {
      this.seeking = seeking
      this.target = index
      this.direction = dir
      this.lead = lead
      // Keep one live slot for the last painted frame inside the existing
      // memory limit. A missed decode during the dissolve mustn't flash the poster.
      const pin = (layer: Slot[], slots: Slot[], step: number, low: boolean) => {
        if (!this.options.pinLast || !this.shown || this.shown.preview !== low || layer.length < 2) return
        const held = slots[this.shown.index / step]
        if (held && this.images.has(held) && !layer.includes(held)) layer[layer.length - 1] = held
      }
      if (this.options.project) this.forecast(speed * dir)
      const full = this.reserve(windowFor(this.full, index, dir, lead, capacity, this.options.preferDetail))
      pin(full, this.full, 1, false)
      if (preview) {
        const pos = index / preview.step
        const base = Math.min(this.low.length - 1, dir > 0 ? Math.floor(pos) : Math.ceil(pos))
        const low = this.reserve(windowFor(this.low, base, dir, Math.ceil(lead / preview.step), preview.capacity ?? 5))
        pin(low, this.low, preview.step, true)
        this.wanted = [full[0], low[0], ...full.slice(1, 3), ...low.slice(1, 2), ...full.slice(3), ...low.slice(2)]
      } else this.wanted = full
      this.pump()
    }
    let frameToDraw = this.best()
    const slot = frameToDraw && this.intermediate(frameToDraw.index)
    const next = slot && this.images.get(slot)
    if (next && (!this.options.accept || this.options.accept(next))) {
      // Do not blend different poses. Only an already decoded frame can
      // defer the destination, and it must advance towards that destination.
      frameToDraw = next
      this.options.onReady()
    }
    if (frameToDraw) {
      this.shown = { index: frameToDraw.index, preview: frameToDraw.preview }
      // A useful intermediate decode can come from just outside the new
      // window. Reserve it immediately, before the next decode can evict it.
      if (this.options.pinLast) {
        const chosen = frameToDraw.preview ? this.low[frameToDraw.index / preview!.step] : this.full[frameToDraw.index]
        if (!this.wanted.includes(chosen)) {
          for (let i = this.wanted.length - 1; i > 0; i--) {
            if (this.wanted[i].preview !== frameToDraw.preview) continue
            this.wanted[i] = chosen
            break
          }
        }
      }
    }
    return frameToDraw
  }

  private intermediate(to: number, step = 1) {
    if (!this.detailStep || !this.shown) return
    const gap = to - this.shown.index
    const distance = this.detailStep * step
    if (Math.abs(gap) > distance) return this.full[this.shown.index + Math.sign(gap) * distance]
  }

  private best(): CachedFrame | null {
    let best: CachedFrame | null = null
    let gap = Infinity
    // A fling advances the window by up to a dozen frames per tick.
    // A just-finished decode in the gap still carries motion information.
    const candidates = this.options.pinLast ? this.images.keys() : this.wanted
    for (const slot of candidates) {
      const frame = this.images.get(slot)
      if (!frame || this.options.accept && !this.options.accept(frame)) continue
      // Late results must never rewind a stroke or replace a sharp image with its preview.
      if (this.shown) {
        const from = slot.index - this.shown.index
        if (from * (slot.index - this.target) > 0) continue
        // While the lens is reversing, do not catch up on exposures from
        // the previous direction. The final stop still takes priority.
        if (this.options.preferDetail && this.moving && from * this.direction < 0) continue
        if (!from && !this.shown.preview && frame.preview) continue
      } else if ((this.target - slot.index) * this.direction < 0 && !(slot.preview && slot === this.wanted[1])) continue
      // Avoid changing resolution for a marginal gain during a sweep.
      // Never bias the first frame or a stationary endpoint.
      const sharp = this.moving && this.shown && !this.shown.preview && frame.preview
      const bias = this.options.preferDetail ? 1 : this.ahead.length && !this.ahead[0].preview ? 2 : 0
      const lag = Math.abs(this.target - slot.index) + (sharp ? bias : 0)
      if (lag < gap || (lag === gap && !frame.preview)) {
        best = frame
        gap = lag
      }
    }
    return best
  }

  private pump() {
    if (!this.active || !this.wanted.length) return
    const primary = this.wanted[0].part
    const ceiling = this.options.prefetch ? this.packs.length - 1 : Math.floor(this.ceiling / this.options.packSize)
    // While playing the entrance, ignore speculative neighbours past its
    // last pack. The target slot and preview always remain reachable.
    const order = new Set(this.wanted.filter(slot =>
      !this.options.pinLast || primary > ceiling || slot.preview || slot.part <= ceiling
    ).map(slot => slot.part))
    if (ceiling >= 0) {
      for (let i = 1; i < this.packs.length; i++) {
        const a = primary + this.direction * i
        const b = primary - this.direction * i
        if (a >= 0 && a <= ceiling) order.add(a)
        if (b >= 0 && b <= ceiling) order.add(b)
      }
    }
    if (this.moving && !this.hasTimeline && !this.packs[this.low[0].part].failures) {
      order.clear()
      order.add(this.low[0].part)
    }
    const landing = this.packs[this.landing]
    if (landing && (!this.hasTimeline || this.constrained) && (!this.moving || this.hasTimeline) && !landing.slots[0].blob && landing.failures < 2) {
      // Keep the preview on the wire, and give the single sharp target
      // priority over speculative neighbours until its pack arrives.
      order.clear()
      order.add(this.landing)
      if (!this.hasTimeline) order.add(this.low[0].part)
    }
    // A cold drag moves past each pack faster than a slow link can
    // deliver it. Keep decoding the timeline, then sharpen the exact stop.
    if (this.seeking != null && this.hasTimeline) {
      order.clear()
      if (!this.seeking) order.add(primary)
    }
    // A previous edition may have been retired while this tab was open.
    // Keep its preview and downloaded frames. Only probe a new stop at rest.
    if (this.incomplete) {
      order.clear()
      order.add(this.low[0].part)
      if (!this.moving) order.add(primary)
    }
    const head = this.packs[primary]
    if (order.has(primary) && !head.slots[0].blob && head.failures < 2 && !this.fetching.has(primary) && this.fetching.size >= 3) {
      const priorities = [...order].reverse()
      let victim = -1
      for (const part of this.fetching.keys()) {
        if (this.packs[part].slots === this.low) continue
        if (victim < 0 || priorities.indexOf(part) < priorities.indexOf(victim)) victim = part
      }
      this.fetching.get(victim)?.abort()
      this.fetching.delete(victim)
    }
    for (const part of order) {
      if (this.fetching.size >= 3) break
      const pack = this.packs[part]
      if (!pack || pack.slots[0].blob || pack.failures >= 2 || this.fetching.has(part)) continue
      void this.fetchPack(part, pack)
    }
    // On slow decoders, favour the preview during a fling. The court can
    // reserve work ahead of this queue once its timings are known.
    const previewFirst = this.options.pinLast && this.low[0]?.blob &&
      (this.lead >= 4 && this.decodeMs > 6 || this.lead >= 2 && this.decodeMs > 15)
    let orderToDecode = previewFirst
      ? [...this.wanted.filter(slot => slot.preview), ...this.wanted.filter(slot => !slot.preview)] : this.wanted
    if (this.ahead.length) orderToDecode = [...this.ahead.filter(s => this.wanted.includes(s)), ...orderToDecode]
    // Keep the forecast and both memory caps. Reorder only neighbours
    // already in this window. A moving target keeps its first decoder.
    // Do not steal a decoder when the next preview is already due.
    const crossing = this.moving && this.limited && this.shown && this.options.preview &&
      Math.abs(this.target - this.shown.index) + this.lead >= this.options.preview.step
    const first = !crossing && !this.ahead.length && this.intermediate(this.target)
    if (first) {
      const pair = this.moving ? [this.full[this.target], first] : [first, this.intermediate(this.target, 2)]
      const ready = pair.filter((s): s is Slot => !!s && this.wanted.includes(s))
      orderToDecode = [...ready, ...orderToDecode]
    }
    for (const slot of orderToDecode) {
      if (this.decoding.size >= 2) break
      if (slot.blob && !slot.broken && !this.images.has(slot) && !this.decoding.has(slot)) {
        void this.decodeSlot(slot, slot.blob, this.active.signal)
      }
    }
  }

  private async fetchPack(part: number, pack: Pack) {
    // Give the HTTP cache a chance even offline. After a network failure
    // keep the decoded frames and wait for the connection to return.
    if (this.disconnected || this.restricted) return
    const opened = performance.now()
    const task = new AbortController()
    this.fetching.set(part, task)
    try {
      const url = pack.slots === this.low ? this.options.preview!.url : this.options.packUrl(part)
      const src = new URL(url, location.href)
      if (src.origin !== location.origin || !/^https?:$/.test(src.protocol)) throw Error("Invalid pack URL")
      const response = await fetch(src.href, { signal: task.signal, mode: "same-origin", redirect: "error" })
      if (task.signal.aborted) return
      if (this.low.length && (response.status === 404 || response.status === 410)) {
        pack.failures = 2
        if (pack.slots !== this.low) this.incomplete = true
        return
      }
      if (response.status !== 200 || Number(response.headers.get("content-length")) > maxBytes) throw Error("Pack unavailable")
      const data = await response.arrayBuffer()
      if (task.signal.aborted) return
      const blobs = unpackWebP(data, pack.slots.length)
      if (pack.slots === this.low) this.constrained = performance.now() - opened > 630
      else this.incomplete = false
      pack.slots.forEach((s, i) => { s.blob = blobs[i] })
      this.notifyWarm()
    } catch (error) {
      if (!task.signal.aborted) {
        if (error instanceof TypeError && globalThis.navigator?.onLine === false) {
          this.disconnected = true
          window.addEventListener("online", this.reconnect, { once: true })
        } else pack.failures++
      }
      await Promise.resolve() // Avoid recursive retries when packUrl throws synchronously.
    } finally {
      if (this.fetching.get(part) === task) {
        this.fetching.delete(part)
        this.pump()
      }
    }
  }

  private async decodeSlot(slot: Slot, blob: Blob, signal: AbortSignal) {
    this.decoding.add(slot)
    try {
      const start = performance.now()
      const image = await decode(blob, signal, this.native)
      const elapsed = performance.now() - start
      this.decodeMs = .67 * this.decodeMs + .33 * Math.min(60, elapsed)
      if (this.options.project && !signal.aborted) {
        const old = slot.preview ? this.previewMs : this.detailMs
        const sample = Math.min(100, elapsed)
        const delay = old ? old + (sample - old) * .15 : sample
        if (slot.preview) this.previewMs = delay
        else this.detailMs = delay
      }
      const demand = this.wanted.includes(slot)
      const inTransit = this.options.pinLast && this.shown &&
        (slot.index - this.shown.index) * (slot.index - this.target) < 0
      if (signal.aborted || !demand && !inTransit) {
        release(image)
        return
      }
      const limit = slot.preview ? this.options.preview?.capacity ?? 5 : this.options.capacity
      const layer = [...this.images.keys()].filter((item) => item.preview === slot.preview)
      if (layer.length >= limit) {
        const victim = layer.find(item => !this.wanted.includes(item))
        if (!victim) {
          release(image)
          return
        }
        release(this.images.get(victim)!.image)
        this.images.delete(victim)
      }
      this.images.set(slot, { image, index: slot.index, preview: slot.preview })
    } catch (error) {
      // Only a still-loading image gets a second turn. The pump reuses
      // its blob if wanted now, or when the camera returns to this frame.
      if (!signal.aborted) {
        if (error instanceof ImageDecodeTimeout && !slot.retried) slot.retried = true
        else slot.broken = true
      }
    } finally {
      this.decoding.delete(slot)
      this.pump()
    }
    if (!signal.aborted && this.images.get(slot) === this.best()) this.options.onReady()
  }
}
