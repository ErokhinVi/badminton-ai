import { FrameCache } from "./frame-cache"

export type Side = 0 | 1
type Link = EventTarget & { saveData?: boolean; effectiveType?: string }

// show(null) exposes the canvas. show(side) exposes the corresponding still.
// Only decode when a visible change is requested, never from mount.
export function cameraTurn(canvas: HTMLCanvasElement, prefix: string,
  show: (side: Side | null, blend?: boolean) => void, initial: Side) {
  // 49 poses include both endpoint images. The 47 in between are
  // independently decodable, with 16, 16 and 15 frames per request.
  const last = 48, size = 16
  const reduced = matchMedia("(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce), (forced-colors: active), print")
  const link = (navigator as Navigator & { connection?: Link }).connection
  const events = new AbortController()
  const ctx = canvas.getContext("2d")
  let cache: FrameCache | undefined
  let fade: Animation | undefined
  let first: { ms: number } | undefined
  let frame = initial * last, target = frame, ticket = 0
  let position = frame, velocity = 0, clock = 0, stamp = 0

  function settle(release = false) {
    cancelAnimationFrame(ticket)
    ticket = 0
    first = undefined
    if (release) { cache?.dispose(); cache = undefined }
    else if (!clock) {
      cache?.hold()
      cache?.prime(target ? last - 2 : 0)
    } else cache?.trim()
    const interrupted = !release && !fade && canvas.width > 0 && clock > 0 && Math.abs(frame - target) > 2
    frame = target
    show(target ? 1 : 0, !clock && !document.hidden)
    // If a later pack disappears, dissolve the last painted canvas into
    // the still. Hiding or removing the guide always frees it immediately.
    const clear = () => { canvas.width = canvas.height = 0; fade = undefined }
    if (interrupted && !reduced.matches && canvas.animate) {
      const field = "var(--field, #173dbe)"
      const exit = fade = canvas.animate({
        opacity: [1, 0], visibility: ["visible", "visible"], backgroundColor: [field, field],
      }, { duration: 140, easing: "ease-out" })
      exit.onfinish = () => { if (fade === exit) clear() }
    } else {
      fade?.cancel()
      clear()
    }
  }

  function tick(now: number) {
    const dir = Math.sign(target - frame)
    // Ease a change of side through zero in about 67 ms. The poses already
    // ease at both ends, so a first turn starts at the authored speed.
    if (clock) {
      const dt = Math.min(3, (now - clock) * .06)
      const speed = velocity + dir * Math.min(dt / 2, Math.abs(dir - velocity))
      position += (velocity + speed) * .5 * dt
      // Bound the lead while a frame is still decoding.
      position = Math.max(frame - 2, Math.min(frame + 2, position))
      velocity = speed
      clock = now
    }
    const goal = clock ? Math.round(position) : frame + dir
    // A third of the turn lasts 267 ms. Allow for the slightly larger
    // middle pack and its first decode before committing to the move.
    if (!clock && first && first.ms > 245) return settle()
    if (!dir || (target - goal) * dir <= 0 || now - stamp > (clock ? 150 : 84)) return settle()
    const step = Math.sign(goal - frame)
    if (step) {
      const next = cache!.read(goal - 1, step * 60)
      if (next && (next.index + 1 - frame) * step > 0) {
        const image = next.image
        if (canvas.width !== image.width || canvas.height !== image.height) {
          canvas.width = image.width
          canvas.height = image.height
        }
        ctx!.clearRect(0, 0, canvas.width, canvas.height)
        ctx!.drawImage(image, 0, 0)
        frame = next.index + 1
        cache!.prime(next.index + dir * size)
        stamp = now
        if (!clock) {
          clock = now
          // Give each exposure two ticks at 120 Hz and four at 240 Hz.
          // Six ms of phase keeps the first one clear of rounding ties.
          position = frame - dir * .36
          velocity = dir
          show(null)
        }
      }
    }
    ticket = requestAnimationFrame(tick)
  }

  function allowed() {
    return !events.signal.aborted && !!ctx && !reduced.matches && !link?.saveData &&
      !/2g/.test(link?.effectiveType || "") && navigator.onLine !== false && !document.hidden
  }

  function open() {
    if (!cache) {
      // Match the projected size once per turn. All three packets must
      // use the same resolution, even if the device rotates mid-gesture.
      const pixels = canvas.clientWidth * window.devicePixelRatio
      const lens = pixels > 0 && pixels <= 528 ? prefix + "1x-" : prefix
      cache = new FrameCache({ count: last - 1, packSize: size, capacity: 3,
        packUrl: part => `${lens}${part}.bin`, onReady() {} })
    }
    cache.start()
    return cache
  }

  // Fetch compressed bytes once. No decode until the visitor chooses a view.
  function prime() {
    if (cache || !allowed() || link?.effectiveType === "3g") return
    const probe = first = { ms: 0 }
    const before = performance.now()
    void open().prime(frame ? last - 2 : 0)?.then(() => {
      probe.ms = performance.now() - before
    })
  }

  function choose(side: Side, animate = true) {
    if (events.signal.aborted || target === side * last) return
    target = side * last
    if (!allowed()) return settle(true)
    if (fade || !animate || Math.abs(target - frame) <= 1) return settle()
    const frames = open()
    // Brake from the displayed pose. Keep its two neighbours until the
    // first tick, since momentum can still carry us one exposure further.
    if (!ticket) clock = 0
    else position = frame
    stamp = performance.now()
    const dir = Math.sign(target - frame)
    if (!clock) frames.read(frame + dir - 1, dir * 60)
    frames.prime(frame + dir - 1 + dir * size)
    if (!ticket) ticket = requestAnimationFrame(tick)
  }

  const release = () => settle(true)
  const options = { signal: events.signal }
  document.addEventListener("visibilitychange", release, options)
  window.addEventListener("pagehide", release, options)
  reduced.addEventListener("change", release, options)
  link?.addEventListener?.("change", () => {
    if (link.saveData || /2g/.test(link.effectiveType || "")) release()
  }, options)
  function watchMotion(change: () => void) {
    reduced.addEventListener("change", change, options)
    link?.addEventListener?.("change", change, options)
    window.addEventListener("offline", change, options)
    window.addEventListener("online", change, options)
  }
  return { choose, prime, release, allowed, watchMotion, dispose() { events.abort(); release() } }
}
