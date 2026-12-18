import {
  cameraStep, captions, chapter, clamp, COUNT, ease, ENTRY, follow, frameAt, inkStart, manualFrame,
  PACK, presentation, readingPoint, scrub, shot, wideStop, type Spring,
} from "./direction"
import { canFade, fade, restoring } from "./passage"
import { FrameCache } from "./frame-cache"
import { CourtReel } from "./court-reel"
import { FlightSketch } from "./quill"
import { firstView, macroMix, paint, releaseLayers, type Box, type Stage } from "./paint"

export type Travel = {
  go: (p: number, anchor?: HTMLElement | null, instant?: boolean) => void
  dispose: () => void
}

type Signal = { saveData?: boolean; effectiveType?: string }
const policy = "(prefers-reduced-motion: reduce), (forced-colors: active), print"

function within(el: Element, parent: DOMRect): Box {
  const box = el.getBoundingClientRect()
  return { x: box.left - parent.left, y: box.top - parent.top, w: box.width, h: box.height }
}

function aim(node?: HTMLElement | null) {
  node?.focus({ preventScroll: true })
}

// Change of direction in a small dead band should not restart a fade.
type Cue = Spring & { active: boolean }
function showPlay(p: number, current?: Cue) {
  return p >= (current?.active ? .93 : .938)
}

function staticJump(el: HTMLElement, p: number, focus?: HTMLElement | null) {
  const id = [".pc-lead", ".pc-analysis", ".pc-training"][chapter(p)]
  el.querySelector(id)?.scrollIntoView({ block: "start", behavior: "instant" })
  aim(focus)
}

/** The sticky stage enhances three ordinary sections. The document remains
 * scrollable by browser controls, keyboard and touch, in both directions. */
export function travel(root: HTMLElement, assets: string, initial?: number): Travel {
  const find = <T extends HTMLElement>(name: string) => root.querySelector<T>(".pc-" + name)!
  const pin = find("pin")
  const guide = location.hash === "#help" ? document.getElementById("help") : null
  const pinGuide = guide && (window.scrollY < 2 && !guide.matches(":target") || Math.abs(guide.getBoundingClientRect().top) < 2)
  const head = find("head")
  const review = head.querySelector("[data-review]")
  const film = find("photo")
  const art = find("art")
  const court = find("court")
  const start = find<HTMLImageElement>("start")
  const photo = find<HTMLImageElement>("still")
  const plate = find<HTMLImageElement>("still-court")
  const canvas = find<HTMLCanvasElement>("canvas")
  const media = window.matchMedia(policy)
  const info = (navigator as Navigator & { connection?: Signal }).connection
  const allowed = !(info?.saveData || /2g/.test(info?.effectiveType || ""))
  const layers = ["lead", "analysis", "training"].map((key) => find(key))
  const headings = layers.map(layer => layer.querySelector<HTMLElement>("h1,h2")!)
  const ctx = canvas.getContext("2d", { alpha: false })
  const settled = new Image()
  let alive = true
  let leaving = false
  let moving = false
  let mounted = false
  let carrying = false
  let inView = false
  const sketch = new FlightSketch()
  let scratch: CanvasRenderingContext2D | undefined
  let departure: HTMLCanvasElement | undefined
  let fromFrame: number | undefined
  let previousMix = 1
  let clock = 0
  let ticket = 0
  let measure = true
  let confirmFragment: AbortController | undefined
  let anchorPose: { top: number; value: number } | undefined
  let bounds: Stage
  let span = 1, startY = 0, lastHeight = 0
  let rest: { pose: number; scrollY: number } | undefined
  let viewportWidth = window.innerWidth, viewportHeight = window.innerHeight
  let lastScroll = window.scrollY, stackEnd = Infinity
  let stackStarts: number[] = []
  let cursor: Spring = { value: 0, speed: 0 }
  let reading: Spring | undefined
  let header: Cue | undefined
  let description: Cue | undefined
  let replay: Cue | undefined
  let goal: number | undefined
  let intro = 0
  let waiting = 0
  let entryBegan = false
  let buffering = false
  let deadline = Infinity
  let deferred = false
  let still = ""
  let rescue: ReturnType<typeof setTimeout> | undefined
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  let buffered = false
  let held = false
  let coarse = 0
  let stale = 0
  let prior = 0
  let cold = false
  let underlay: HTMLImageElement | null = null
  let reveal = 1
  let photograph = 1
  let atPhoto = initial != null && initial >= .994
  let atEntry = false
  let loaded = false
  let intent = false
  let requested = 0
  let sweeping = false
  let tier = ""
  let cache: FrameCache | undefined
  let reel: CourtReel | undefined
  let macroActive = false
  let previous = ""
  // Back can restore the native offset between layout and the first paint.
  let wasVisible = initial == null && restoring()
  let destination: { at: number; anchor: HTMLElement; until: number } | undefined
  let observer: ResizeObserver | undefined

  // A transparent incoming WebP would otherwise leave bright fragments
  // of the departing feathers until the last dissolve frame.
  function opaque(image: HTMLImageElement | ImageBitmap | HTMLCanvasElement) {
    const side = "naturalWidth" in image ? image.naturalWidth : image.width
    if (!side) return image
    scratch ??= document.createElement("canvas").getContext("2d", { alpha: false }) ?? undefined
    if (!scratch) return image
    const plate = scratch.canvas
    if (plate.width !== side || plate.height !== side) plate.width = plate.height = side
    scratch.fillStyle = "#173dbe"
    scratch.fillRect(0, 0, side, side)
    scratch.drawImage(image, 0, 0)
    return plate
  }

  function releasePlate() {
    if (departure) {
      departure.width = departure.height = 1
      departure = undefined
      fromFrame = undefined
      reveal = 1
    }
    if (!scratch) return
    scratch.canvas.width = scratch.canvas.height = 1
    scratch = undefined
  }

  function releaseSurfaces() {
    sketch.discard()
    releasePlate()
    releaseLayers(ctx, photo)
  }

  function loadStill() {
    clearTimeout(rescue)
    if (!alive || !still) return
    settled.src = still
    still = ""
  }

  function deferEntry() {
    if (entryBegan || intent || intro === 1 || deferred || !start.naturalWidth) return
    deferred = true
    cache?.hold()
    held = false
  }

  function queue() {
    if (alive && !carrying && !leaving && !document.hidden && !ticket) ticket = requestAnimationFrame(tick)
  }

  // Pixel rounding must not move a bookmark to an adjacent exposure.
  // Keep the exact frame for programmatic returns until scrollY changes.
  function align(p: number) {
    const value = clamp(p)
    const top = Math.round(startY + span * value)
    window.scrollTo({ top, behavior: "instant" })
    const actual = window.scrollY
    anchorPose = Math.abs(actual - top) <= 1 ? { top: actual, value } : undefined
  }

  function progress(top: number) {
    if (anchorPose?.top === top) return anchorPose.value
    anchorPose = undefined
    return clamp((top - startY) / span)
  }

  function go(p: number, anchor?: HTMLElement | null, instant = false) {
    confirmFragment?.abort()
    if (!moving) return staticJump(root, p, anchor)
    if (instant) {
      if (Math.abs(cursor.value - p) > .005) reel?.seek()
      intro = 1
      cursor = { value: clamp(p), speed: 0 }
      reading = undefined
      header = description = replay = undefined
      goal = undefined
      previous = ""
    }
    destination = anchor ? { at: p, anchor, until: performance.now() + 3400 } : undefined
    // The pinned camera already eases towards the target. Stacking a browser
    // smooth scroll on top can lose a chapter on resize or after a reversal.
    align(p)
    lastScroll = window.scrollY
    queue()
  }

  // A slow first visit can arrive between two chapters. Bring the incoming
  // title from the exact position it occupied in the ordinary document.
  function initialShift() {
    if (initial != null || window.scrollY < 2 || root.hasAttribute("data-ready") ||
        !root.closest(".landing") || !canFade() || media.matches || !allowed || !ctx ||
        window.innerHeight <= 520 || getComputedStyle(root).getPropertyValue("--pc-motion").trim() !== "1") return 0
    if (restoring()) return 0
    const box = root.getBoundingClientRect()
    const rail = box.height - layers[2].getBoundingClientRect().height
    if (box.top >= 0 || -box.top >= rail) return 0
    return layers[chapter(-box.top / rail)].getBoundingClientRect().top
  }

  function size() {
    measure = false
    const wasMoving = moving
    const oldSpan = span
    const widthChanged = viewportWidth !== window.innerWidth
    const resize = widthChanged || viewportHeight !== window.innerHeight
    // Rotation can clamp scrollY to the temporary (shorter) document before
    // resize is dispatched. The previous top cannot be clamped any lower,
    // so take a scroll that arrived with resize instead of treating it as 0.
    const before = resize && lastScroll > startY ? lastScroll : window.scrollY
    const offset = before - startY
    // CSS lengths can end between pixels. scrollY rounds the last stop in
    // some engines, so compare the distance before normalizing it.
    const fraction = moving && offset > 0 && offset <= oldSpan + 1 ? progress(before) : -1
    // The old viewport's pixel rounding must not move a shared frame on resize.
    const saved = review ? Math.round(fraction * 1000) / 1000 : fraction
    const enabled = !media.matches && allowed && !!ctx && typeof Path2D !== "undefined" &&
      getComputedStyle(root).getPropertyValue("--pc-motion").trim() === "1"
    const parked = rest && Math.abs(rest.scrollY - before) <= 1 ? rest : undefined
    let resume: number | undefined
    let tail: number | undefined
    if (mounted && !moving && (enabled || resize)) {
      // Read the ordinary stacked document before the three sections overlap.
      const readingLine = before + viewportHeight * .3
      if (stackEnd <= readingLine) tail = stackEnd - before
      else if (parked) resume = parked.pose
      else {
        const i = stackStarts.filter(top => top <= readingLine).length - 1
        if (i >= 0) resume = [0, wideStop, 1][i]
      }
    } else if (mounted && moving && offset > oldSpan + 1) tail = oldSpan + lastHeight - offset
    if (resize && tail != null && tail > 0) tail *= window.innerHeight / viewportHeight
    viewportWidth = window.innerWidth
    viewportHeight = window.innerHeight
    // A native link or a wheel gesture can precede hydration. If we stay
    // stacked, only the space reserved above the second chapter disappears.
    const readingTop = !mounted && initial == null && before > 1 && !restoring()
      ? layers[1].getBoundingClientRect().top : undefined
    // Remove the initial grid in the same layout as the pin. Reading a
    // shorter intermediate page can silently clamp an early scroll.
    if (!mounted) root.toggleAttribute("data-ready", true)
    root.toggleAttribute("data-motion", enabled)
    // Test the resting layout, not the incoming text offset.
    for (const layer of layers) layer.style.removeProperty("--lift")
    const rect = pin.getBoundingClientRect()
    // Text zoom and short viewports must never strand a clipped call to action.
    moving = enabled && rect.height > 520 && layers.every(layer => layer.clientHeight >= layer.scrollHeight - 2)
    root.toggleAttribute("data-motion", moving)
    if (!ctx || !moving) {
      anchorPose = undefined
      stackEnd = root.getBoundingClientRect().bottom + window.scrollY
      stackStarts = layers.map(layer => layer.getBoundingClientRect().top + window.scrollY)
      // Mobile browser controls can change innerHeight mid-swipe. Do not
      // snap a stacked page back to a section unless still parked there.
      if (readingTop != null) {
        // A short early wheel may still be inside the sticky opening.
        const top = Math.max(0, stackStarts[1] - readingTop)
        const lift = Math.min(before, head.offsetTop + head.offsetHeight) - top
        if (lift > 1 && !media.matches && !head.contains(document.activeElement))
          head.animate?.([{ transform: "translateY(-" + lift + "px)" }, { transform: "none" }],
            { duration: 240, easing: "cubic-bezier(.22,.76,.23,1)" })
        window.scrollTo({ top, behavior: "instant" })
      } else if (mounted && tail != null && (wasMoving || widthChanged)) {
        window.scrollTo({ top: window.scrollY + root.getBoundingClientRect().bottom - tail, behavior: "instant" })
      } else {
        const realign = resize && (widthChanged || parked)
        const at = mounted ? (wasMoving ? saved : realign ? resume : undefined) : initial
        if (at != null && at > 0) {
          staticJump(root, at)
          rest = { pose: at, scrollY: window.scrollY }
        }
      }
      if (destination) {
        if (saved > 0 && Math.abs(saved - destination.at) < .003) aim(destination.anchor)
        destination = undefined
      }
      for (const layer of layers) {
        layer.removeAttribute("data-visible")
        layer.style.removeProperty("--shown")
        layer.style.removeProperty("--lift")
      }
      root.removeAttribute("data-painted")
      root.removeAttribute("data-phase")
      root.removeAttribute("data-pose")
      root.removeAttribute("data-nav-hidden")
      root.removeAttribute("data-play")
      root.style.removeProperty("--hint")
      reading = undefined
      header = description = replay = undefined
      goal = undefined
      // Turning a phone sideways can briefly replace the camera with
      // the stacked page. Keep only the compressed packs for the return.
      clearTimeout(previewTimer)
      macroActive = held = sweeping = buffering = false
      if (media.matches || !allowed) {
        cache?.dispose()
        reel?.dispose()
        cache = reel = undefined
        tier = ""
      } else {
        cache?.endWarm()
        cache?.trim()
        reel?.trim()
      }
      releaseSurfaces()
      canvas.width = canvas.height = 1
      intro = 1
      inView = false
      mounted = true
      return
    }
    const track = root.getBoundingClientRect()
    span = Math.max(1, track.height - rect.height)
    startY = track.top + window.scrollY
    lastHeight = rect.height
    if (resume != null) {
      align(resume)
      cursor = { value: resume, speed: 0 }
      rest = undefined
    } else if (tail != null && (!wasMoving || Math.abs(span - oldSpan) > 1))
      window.scrollTo({ top: startY + track.height - tail, behavior: "instant" })
    else if (mounted && saved > 0 && Math.abs(span - oldSpan) > 1)
      align(saved)
    const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(4200000 / Math.max(1, rect.width * rect.height)))
    const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr))
    if (canvas.width !== width || canvas.height !== height) {
      // Changing either backing-store dimension clears the alpha:false
      // canvas to black. Leave the HTML poster up until a new draw commits.
      root.removeAttribute("data-painted")
      canvas.width = width
      canvas.height = height
    }
    ctx.setTransform(width / rect.width, 0, 0, height / rect.height, 0, 0)
    ctx.imageSmoothingQuality = "medium"
    const field = within(court, rect)
    bounds = { art: within(art, rect), court: field, film: within(film, rect),
      opening: firstView(field, within(find("copy"), rect), rect) }
    // A rotation half way through the dolly keeps its warm image cache.
    // Re-fetching a second tier would flash the opening poster.
    const reuse = tier && (held || entryBegan && intro < 1)
    const next = reuse ? tier : rect.width <= 720 || bounds.art.w * dpr < 735 ? "s" : "w"
    if (tier !== next) {
      const narrow = next === "s"
      cache?.dispose()
      tier = next
      clearTimeout(previewTimer)
      held = buffering = buffered = false
      macroActive = false
      cache = new FrameCache({
        count: COUNT, packSize: PACK, pinLast: true, preferDetail: true, capacity: narrow ? 9 : 10,
        packUrl: part => assets + "/f1/" + next + part + ".bin",
        preview: { url: assets + "/f1/low.bin", step: 6, capacity: 8 },
        accept: frame => intro < 1 || frame.index >= ENTRY,
        project: lag => intro < 1 ? NaN : shot(clamp(cursor.value + cursor.speed * lag,
          Math.min(cursor.value, requested), Math.max(cursor.value, requested))).frame,
        onReady: queue,
      })
      // Keep the large second angle off the wire until the first is visible.
      // An anchor or a stalled first poster still needs its fallback.
      still = assets + "/f1/still" + (narrow ? "-phone" : "") + ".webp"
      if (mounted || initial != null || window.scrollY > 0 || location.hash) loadStill()
      else if (!start.complete) rescue = setTimeout(loadStill, 1400)
      sweeping = false
    }
    if (!mounted) {
      // Firefox may have resolved this fragment on the unenhanced document.
      // Re-anchor the guide once the sticky track has its final height.
      if (initial != null)
        align(initial)
      else if (pinGuide)
        guide.scrollIntoView({ block: "start", behavior: "instant" })
      const p = progress(window.scrollY)
      cursor = { value: p, speed: 0 }
      if (initial != null || p > 0 || /^#(positions|point|help|example|episode-2|stats|analysis|advice)$/.test(location.hash)) intro = 1
      mounted = true
    }
    previous = ""
  }

  function copy(levels: number[], p: number) {
    const active = levels[0] >= levels[1] && levels[0] >= levels[2] ? 0 : levels[1] >= levels[2] ? 1 : 2
    const phase = String(active)
    if (root.dataset.phase !== phase) root.dataset.phase = phase
    const pose = String(Math.round(p * 1000))
    if (root.dataset.pose !== pose) root.dataset.pose = pose
    for (let i = 0; i < 3; i++) {
      const element = layers[i]
      const alpha = levels[i].toFixed(4)
      if (element.style.getPropertyValue("--shown") === alpha && element.style.getPropertyValue("--lift")) continue
      element.toggleAttribute("data-visible", +alpha > 0)
      element.style.setProperty("--shown", alpha)
      const direction = p > [0, wideStop, 1][i] ? -1 : 1
      element.style.setProperty("--lift", ((1 - levels[i]) * direction * .875).toFixed(3) + "rem")
    }
    return active
  }

  // Native keyboard focus survives an opacity change. If a user wheels or
  // pages away, hidden links must not keep accepting Enter. A visible
  // keyboard focus continues in the new chapter without moving the rail.
  function retainFocus(phase: number, header: number, play: number) {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root.contains(active) || active.closest("[data-review]")) return
    const i = layers.findIndex(layer => layer.contains(active))
    if (i >= 0 && i !== phase || head.contains(active) && header < .45 || active.matches(".pc-play") && play < .45) {
      if (active.matches(":focus-visible")) aim(headings[phase])
      else active.blur()
    }
  }

  // A paused wheel can stop at any sub-frame. Finish each affordance so an
  // action never hangs indefinitely as a translucent, inactive label.
  function cue(state: Cue | undefined, active: boolean, dt: number) {
    const goal = Number(active)
    const next = state ? follow(state, goal, dt, 28, 5.3) : { value: goal, speed: 0 }
    if (next.speed || next.value !== goal) queue()
    return { ...next, active }
  }

  function draw(dt: number, target: number) {
    if (!ctx || !moving) return
    requested = target
    const p = cursor.value
    const scene = shot(presentation(p))
    // A settled review link must open on the same caption from either direction.
    goal = review && p === target
      ? chapter(Math.round(p * 1000) / 1000)
      : chapter(readingPoint(cursor, target), goal)
    reading = reading ? follow(reading, goal / 2, dt, 33, 1.91) : { value: goal / 2, speed: 0 }
    if (reading.value !== goal / 2 || reading.speed) queue()
    const phaseIndex = copy(captions(reading.value), p)
    header = cue(header, scene.p < (header?.active ? .036 : .029), dt)
    const photoReady = photo.complete && photo.naturalWidth > 0
    // A cold deep link can meet the final angle before the still has
    // decoded. Bring up the recording on the same axis as the miniature.
    if (scene.p < .994 || photo.complete) atPhoto = false
    if (!photoReady && !atPhoto) photograph = 0
    else if (!scene.photo) photograph = 1
    else if (photograph < 1) {
      photograph = clamp(photograph + Math.min(dt, .04) / .28)
      if (photograph < 1) queue()
    }
    const dissolve = ease(0, 1, photograph)
    scene.photo *= dissolve
    replay = cue(replay, showPlay(scene.p, replay), dt)
    const play = replay.value * (photoReady ? dissolve : 1)
    root.style.setProperty("--header", header.value.toFixed(4))
    // The title arrives with the net. Its explanation arrives with the
    // pair. Never leave a paragraph half-readable after a gentle stop.
    description = cue(description, scene.p >= (description?.active ? .402 : .412), dt)
    root.style.setProperty("--hint", description.value.toFixed(4))
    root.style.setProperty("--play", play.toFixed(4))
    root.toggleAttribute("data-nav-hidden", header.value < .45)
    root.toggleAttribute("data-play", play >= .45)
    // A cold still may take several frames to reveal a valid replay target.
    retainFocus(phaseIndex, header.value, replay.value)
    // A cold return to the last frame starts on the HTML photograph.
    // Do not insert a court diagram while that same image is decoding.
    if (!cache || atPhoto) return

    if (!deferred && !intent && !entryBegan && performance.now() > deadline) deferEntry()
    if (!intent && scene.p > .005) {
      intent = true
      clearTimeout(previewTimer)
      cache.endWarm()
    }
    // A nudge inside the first preview interval only needs its own
    // neighbours. Keep the rail warm once a real sweep is under way.
    const crossing = Math.max(scene.p, target) > .012
    if (intent && !sweeping && crossing && (buffered || cache.hasTimeline) && Math.abs(cursor.speed) > .005) {
      sweeping = true
      cache.warm(COUNT - 1)
    } else if (sweeping && !crossing) {
      sweeping = false
      cache.endWarm()
    }
    const needsStill = intent && (!deferred || target > .065) || intro === 1 ||
      start.complete && !start.naturalWidth || !deferred && (cache.hasTimeline || buffered)
    if (still && needsStill) loadStill()
    const startReady = settled.complete && settled.naturalWidth > 0
    const was = intro
    // After a slow load, leave the original sharp pose alone. A first
    // small gesture should move the lens only as far as the user moves it.
    if (deferred && intro < 1) intro = clamp(scene.p / .109)
    else if (entryBegan && intro < 1) intro = waiting && !intent ? waiting : clamp(intro + Math.min(dt, .04) / 1.24)
    if (scene.p >= .2) intro = 1
    if (intro === 1) deferred = false
    const phase = scene.flight - .24 * (1 - scrub(intro, .095, .364)) * (1 - ease(0, .34, scene.flight))
    const index = deferred ? manualFrame(scene.p, scene.frame) : frameAt(phase)
    const running = intro < 1 && !deferred
    const fps = cursor.speed * 1300 + (running ? 48 : 0)
    // The full-resolution still already owns exposure 48.
    if (!intent && startReady && Math.round(index) === ENTRY) intro = 1
    const fullStop = Math.round(index) === ENTRY && intro === 1 && startReady
    const macro = scene.flight < .58
    const firstStop = deferred && index < .5 && start.complete && start.naturalWidth > 0
    const film = macro && !fullStop && !firstStop
    if (held && !film) {
      cache.unpin()
      held = false
    }
    // A cold return to the start may already have exposed the high-res
    // still. A late in-between must not move away from that destination.
    if (fullStop && target > .006 && target > scene.p && cache.hasTimeline) cache.warm(ENTRY + PACK - 1)
    const last = cache.displayed

    // The automatic opening can use the same projected shuttle on
    // hardware that cannot keep up with bitmap decoding.
    const planned = entryBegan && !intent && intro < 1 && !deferred
    const seeking = deferred ? Math.abs(cursor.speed) > .005 || Math.abs(target - p) > .0005 : undefined
    const decoded = film && loaded && (!deferred || intent) && !(planned && sketch.active)
      ? cache.read(index, fps, seeking) : null
    if (cursor.speed > 0 || target > .005 || !film) atEntry = false
    const available = atEntry ? null : decoded
    if (film && !available && intro === 1 && startReady && target <= .005 && cursor.speed < 0 && scene.flight < .53)
      atEntry = true
    if (available) held = true
    if (intro < 1 && !entryBegan) {
      // The first pack contains only the first third of the entrance.
      // Start on adequate transport, or give scroll the lead immediately.
      if (loaded && !buffering && !intent && !deferred) {
        buffering = true
        // The small scroll track is about 1/4 or 1/5 of the entire opening.
        // Measure the actual transfer. Never start animating a late delivery.
        const first = performance.getEntriesByName?.(start.currentSrc, "resource").at(-1)
        deadline = (first ? first.startTime + first.duration : performance.now()) + 1900
        const share = Math.max(0, deadline - performance.now()) / (tier === "s" ? 4 : 5)
        previewTimer = setTimeout(() => {
          // A fast preview can still be followed by a stalled detail pack.
          if (cache?.hasTimeline) previewTimer = setTimeout(deferEntry, Math.max(0, deadline - performance.now()))
          else deferEntry()
        }, share)
        cache.warm(ENTRY - 1, () => {
          buffered = true
          queue()
        })
      }
      entryBegan = !!(intent || !deferred && buffered && available && !available.preview)
      if (entryBegan) clearTimeout(previewTimer)
    }
    const late = planned && (!available || index - available.index > 2.5)
    // Decoded frames round to whole exposures. The procedural fallback
    // uses half steps, so keep its first sample at least as far forward.
    const entrance = planned && (late || cache.delayed || sketch.active)
      ? sketch.sample(Math.max(index, last?.index ?? 0), Infinity, true, tier === "s") : undefined
    // If even the small canvas is unavailable, wait at this exact
    // exposure. A smaller rAF delta on wake must not reverse the lens.
    if (late && !entrance) {
      waiting = intro
      intro = was
      return
    }
    waiting = 0
    if (entryBegan && running) queue()
    if (available?.preview && !entryBegan && intro < 1 && !intent) return
    const poster = start.complete && start.naturalWidth > 0 ? start : startReady ? settled : null
    // Hold the poster actually exposed at the start of a cold seek. A
    // slow network can outlast the automatic entrance by several seconds.
    // Swapping frame 0 for 48 before the first decode would jump the lens.
    if (!macro || !underlay?.naturalWidth || !cold && reveal >= 1)
      underlay = intro === 1 && startReady ? settled : poster
    const base = underlay
    // The fallback follows the lens even while all packets are missing. A
    // held image may be arbitrarily far behind after a connection loss.
    const distance = available ? Math.abs(index - available.index) :
      cache.hasTimeline ? Math.abs(index - (base === settled ? ENTRY : 0)) : Infinity
    // Only fill a sustained gap. When the gesture reverses, a delayed
    // match from the previous sweep should not pull the quill backwards.
    coarse = intent && film && available?.preview ? coarse + dt : 0
    stale = intent && available?.preview && last?.index === available.index ? stale + dt : 0
    const sparse = (!available && cache.limited && distance > 1.6
      || cache.limited && coarse > .064 && distance > 2.3
      || scene.flight < .486 && stale > .04 && distance > 3.2)
      && (!available || (index - available.index) * (index - prior) > 0)
    prior = index
    // A reversal passes through zero for an instant. Keep the procedural
    // shuttle until the lens has actually reached the requested pose.
    const drawing = entrance ?? (intent && film ? sketch.sample(index, sparse ? Infinity : distance,
      running || cursor.speed !== 0 || cursor.value !== target, tier === "s") : undefined)
    if (entrance && index < 3) reveal = Math.min(reveal, index / 3)
    const frame = drawing ?? available
    const ready = frame?.index ?? (fullStop ? ENTRY : firstStop ? 0 : undefined)
    const departing = drawing ? undefined : sketch.take()
    // Use the higher-resolution poster at matching exposures. This avoids
    // a soft frame when a fling lands on the preview of the same image.
    const source = firstStop ? start : ready === ENTRY && startReady && !drawing ? settled :
      frame?.index === 0 && poster === start && !drawing ? start : frame?.image || base
    // A cold seek can meet the still image long before the first pack.
    // Ease in the actual frame instead of replacing that still in one tick.
    if (!macro) {
      if (departing) departing.width = departing.height = 1
      reveal = 1
    } else if (departing) {
      releasePlate()
      departure = departing
      reveal = 0
    } else if (!drawing && ready != null && cold && !deferred && scene.flight < .56 && Math.abs(ready - (base === settled ? ENTRY : 0)) > 10)
      reveal = 0
    // If the preview is missing or decoding stalls, the lens can cross
    // several packets between paints. Copy the pinned frame synchronously
    // so a late decode cannot cut straight to a distant camera position.
    else if (!drawing && frame && last && scene.flight < .53 && (
      Math.abs(frame.index - last.index) > PACK * 2 ||
      last.preview && !frame.preview && Math.abs(cursor.speed) < .008 && Math.abs(frame.index - last.index) > 1
    )) {
      const plate = departure?.getContext("2d")
      if (plate && scratch) {
        const registered = macroMix(fromFrame, last.index, 1 - previousMix)
        if (registered) {
          // Reuse the wider canvas. Its self-copy is the first draw, so
          // neither source is overwritten before it has been sampled.
          const out = registered.swap ? scratch : plate
          const w = out.canvas.width
          out.save()
          registered.draw(out, plate.canvas, scratch.canvas, { x: 0, y: 0, w, h: w })
          out.restore()
          departure = out.canvas
          if (registered.swap) scratch = plate
        } else {
          plate.globalAlpha = previousMix
          plate.drawImage(scratch.canvas, 0, 0, plate.canvas.width, plate.canvas.height)
          plate.globalAlpha = 1
        }
        fromFrame = registered?.index
        reveal = 0
      } else if (reveal >= 1) {
        const copy = opaque(last.image)
        if (scratch && copy === scratch.canvas) {
          fromFrame = last.preview && !frame.preview && Math.abs(frame.index - last.index) <= 6 ? last.index : undefined
          departure = scratch.canvas
          scratch = undefined
          reveal = 0
        }
      }
    }
    cold = macro && ready == null
    const back = departure ?? base
    const mixing = back && ready != null && reveal < 1
    const cover = mixing ? { image: back, amount: 1 - ease(0, 1, reveal), fromFrame } :
      drawing && base === start && index < 7 ? { image: start, amount: 1 - ease(0, 7, index) } : undefined
    if (mixing) {
      // The seam between the drawn and photographed feathers is easier
      // to notice when the user rests on the same exposure.
      reveal = clamp(reveal + Math.min(dt, .04) / (cursor.speed ? .16 : .21))
      queue()
    }
    if (scene.flight < inkStart && !source) {
      root.removeAttribute("data-painted")
      previous = ""
      return
    }
    if (!reel && scene.p > .205 && scene.p < .991) reel = new CourtReel(assets + "/f2", queue)
    const rate = (presentation(p + cursor.speed / 60) - scene.p) * 60
    const take = reel?.sample(scene.p, rate, dt, presentation(target), plate, scene.photo)
    const key = [frame?.index, frame?.preview, !!drawing, fullStop, source === settled, cover?.amount,
      take?.index, take?.preview, take?.weight,
      scene.flight >= inkStart ? scene.p : 0, photoReady, scene.photo].join("-")
    if (key === previous) return
    // The pixel budget can make the backing store smaller than the CSS box.
    // Clear in device space at every DPR, including fractional zoom.
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = "#173dbe"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.restore()
    previousMix = 1 - (cover?.amount ?? 0)
    const incoming = cover && source && !drawing ? opaque(source) : source
    if (!cover) releasePlate()
    paint(ctx, bounds, scene, incoming, frame || undefined, photoReady ? photo : undefined, cover, take)
    previous = key
    root.toggleAttribute("data-painted", true)
  }

  function tick(now: number) {
    ticket = 0
    if (!alive || leaving || document.hidden) return
    const dt = clock ? Math.min((now - clock) / 1000, .05) : 1 / 60
    clock = now
    if (measure || viewportWidth !== window.innerWidth || viewportHeight !== window.innerHeight) size()
    if (confirmFragment) {
      const interrupted = confirmFragment.signal.aborted
      confirmFragment.abort()
      confirmFragment = undefined
      // Chromium can reinstate the previous review position on reload,
      // whereas WebKit may return a fragment to the pin origin.
      if (!interrupted && moving && initial != null &&
          (review ? Math.abs(window.scrollY - startY - span * initial) >= 1 : Math.abs(window.scrollY - startY) < 1))
        align(initial)
    }
    lastScroll = window.scrollY
    if (!moving) return
    const offset = window.scrollY - startY
    const target = progress(window.scrollY)
    // The guide can start less than one CSS pixel below zero after
    // scrollY rounds the fractional track height. Stop decoding there.
    const visible = offset > -pin.clientHeight && offset < span + pin.clientHeight - 1
    if (!visible) {
      if (inView) {
        releaseSurfaces()
        cache?.trim()
        reel?.trim()
        macroActive = false
      }
      inView = false
      reading = undefined
      header = description = replay = undefined
      goal = undefined
      cursor = { value: target, speed: 0 }
      intro = 1
      clock = 0
      return
    }
    if (!inView) {
      inView = true
      if (wasVisible) cursor = { value: target, speed: 0 }
      wasVisible = true
    }
    cursor = cameraStep(cursor, target, dt, ease(1, 1.22, offset / span))
    // Keep only one set of decoded frames resident. On the way back,
    // start transferring the macro sequence without decoding it until
    // the court has left the screen.
    if (loaded && (target < .201 || cursor.value < .205)) {
      cache?.prioritizeMotion(!deferred && intro < 1 && start.naturalWidth > 0 ||
        Math.abs(cursor.value - target) > .012 || Math.abs(cursor.speed) > .055)
      cache?.start()
      macroActive = true
      if (target < .201 && cursor.value >= .2) {
        if (cursor.value > .343) cache?.prime()
        else cache?.read(COUNT - 1, -700)
      }
    } else if (macroActive) {
      cache?.trim()
      macroActive = false
    }
    draw(dt, target)
    if (destination) {
      if (Math.abs(target - destination.at) > .003) destination = undefined
      else if (Math.abs(cursor.value - destination.at) < .003) {
        aim(destination.anchor)
        destination = undefined
      } else if (now > destination.until) destination = undefined
    }
    if (cursor.value !== target || cursor.speed !== 0) queue()
    else if (!ticket) clock = 0
  }

  // A new interaction always wins over browser scroll restoration.
  function untilInput() {
    const guard = new AbortController()
    const stop = () => guard.abort()
    for (const event of ["pointerdown", "touchstart", "keydown", "wheel"])
      window.addEventListener(event, stop, { passive: true, signal: guard.signal })
    return guard
  }

  function shown(event: PageTransitionEvent) {
    resume()
    // After early hydration WebKit may reset a linked frame to the pin
    // origin once more. Only repair a fresh document that was on its
    // exact frame at pageshow. The next paint retires this guard.
    confirmFragment?.abort()
    if (!event.persisted && moving && initial != null && (review || initial > 0) &&
        Math.abs(window.scrollY - startY - span * initial) < 1)
      confirmFragment = untilInput()
    resize()
  }
  function onScroll() {
    // A scroll can land after the last paint and before rotation. Once the
    // viewport changes the browser may already have clamped the offset.
    if (viewportWidth === window.innerWidth && viewportHeight === window.innerHeight)
      lastScroll = window.scrollY
    queue()
  }
  function resize() {
    measure = true
    queue()
  }
  function focus(event: FocusEvent) {
    const active = event.target as HTMLElement
    if (active.matches("h1,h2")) return
    if (!moving) {
      // The focused link can wrap below the fold on a short, stacked cover.
      if (!active.matches(":focus-visible") || active.closest("dialog, [role=dialog]")) return
      const { top, bottom } = active.getBoundingClientRect()
      const delta = Math.min(0, top - 8) || Math.max(0, bottom - window.innerHeight + 8)
      if (!delta) return
      const reveal = () => window.scrollBy({ top: delta, behavior: "instant" })
      // A quick return may resolve #top twice. Stop on any new input.
      if (initial === 0 && location.hash === "#top" && window.scrollY === 0 && delta > 0) {
        const guard = untilInput()
        const options = { passive: true, signal: guard.signal }
        const stop = () => guard.abort()
        window.addEventListener("scroll", () => {
          if (window.scrollY !== 0 || !alive || moving || document.activeElement !== active) return
          stop()
          reveal()
        }, options)
        requestAnimationFrame(() => requestAnimationFrame(stop))
      }
      reveal()
      return
    }
    destination = undefined
    const i = layers.findIndex((layer) => layer.contains(active))
    // The parent restores focus in a layout effect, before the first
    // animation frame sets data-phase. Both adjacent titles are possible
    // near a cut; the initiating control tells us which title was showing.
    if (i >= 0 && root.dataset.phase == null && chapter(cursor.value, i) === i &&
        (!active.matches(".pc-play") || showPlay(cursor.value, replay))) {
      goal = i
      return
    }
    if (!active.matches(":focus-visible")) return
    const rect = active.getBoundingClientRect()
    if (i >= 0 && (rect.top < -1 || rect.bottom > window.innerHeight + 1 || root.dataset.phase !== String(i) ||
        Number(layers[i].style.getPropertyValue("--shown")) < .96 ||
        active.matches(".pc-play") && cursor.value < .97)) go([0, wideStop, 1][i], null, true)
    // Back can restore a header link while the camera is still leaving it.
    if (head.contains(active) && !active.closest("[data-review]") && (cursor.value > .035 || cursor.speed > 0))
      go(0, null, true)
  }
  // WebKit can reject new WebP decodes while the previous document is
  // still visible during navigation. Stop its work as that navigation
  // starts. No confirmation prompt. Resume on history restoration or
  // further input in a document that stayed open.
  function depart(event: Event) {
    // When leaving via Back, WebKit can already have changed the active
    // history entry by pagehide. Use the first departure signal only.
    if (!leaving && !("persisted" in event && event.persisted) &&
        /^#(point|positions|top)$/.test(location.hash) && root.closest(".landing")) {
      const potokScroll = { hash: location.hash, y: window.scrollY }
      try {
        history.replaceState({ ...history.state, potokScroll }, "")
      } catch { /* Leave restoration to the browser. */ }
    }
    leaving = true
    pause()
    window.addEventListener("pointerdown", resume, { passive: true })
    window.addEventListener("wheel", resume, { passive: true })
    window.addEventListener("keydown", resume)
  }
  function resume() {
    if (!leaving) return
    leaving = false
    window.removeEventListener("pointerdown", resume)
    window.removeEventListener("wheel", resume)
    window.removeEventListener("keydown", resume)
    resize()
  }
  function hide() {
    if (document.hidden) pause()
    else resize()
  }
  function pause() {
    confirmFragment?.abort()
    if (ticket) cancelAnimationFrame(ticket)
    ticket = 0
    clock = 0
    releaseSurfaces()
    // A resumed tick can cross the camera boundary before the macro
    // starts again. Keep its ownership flag so that tick can trim it.
    cache?.pause()
    reel?.pause()
  }
  function poster() {
    if (start.complete) clearTimeout(rescue)
    // If the second angle rescued a failed first poster, stay there.
    // Replaying the entrance now would jump from exposure 48 back to 0.
    if (!start.naturalWidth && settled.naturalWidth && !entryBegan && !intent) intro = 1
    loaded = start.complete && start.naturalWidth > 0 ||
      settled.complete && (settled.naturalWidth > 0 || start.complete && !!settled.src)
    queue()
  }
  start.addEventListener("load", poster)
  start.addEventListener("error", poster)
  photo.addEventListener("load", queue)
  photo.addEventListener("error", queue)
  plate.addEventListener("load", queue)
  settled.addEventListener("load", poster)
  settled.addEventListener("error", poster)
  media.addEventListener("change", resize)
  window.addEventListener("resize", resize)
  window.addEventListener("pageshow", shown)
  window.addEventListener("pagehide", depart)
  if (navigator.vendor?.startsWith("Apple")) window.addEventListener("beforeunload", depart, { passive: true })
  window.addEventListener("scroll", onScroll, { passive: true })
  document.addEventListener("visibilitychange", hide)
  root.addEventListener("focusin", focus)
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(resize)
    for (const node of [pin, film, art, court]) observer.observe(node)
  }
  void document.fonts?.ready.then(resize)
  loaded = start.complete && start.naturalWidth > 0
  const shift = initialShift()
  if (Math.abs(shift) > 2) {
    const page = document.documentElement
    page.toggleAttribute("data-pc-carry", true)
    page.style.setProperty("--pc-carry", shift + "px")
    carrying = true
    const transition = fade(() => {
      carrying = false
      if (!alive) return
      size()
      tick(performance.now())
    })
    const clear = () => {
      page.removeAttribute("data-pc-carry")
      page.style.removeProperty("--pc-carry")
    }
    void transition.finished.then(clear, clear)
  } else {
    size()
    queue()
  }
  return {
    go,
    dispose: () => {
      alive = false
      confirmFragment?.abort()
      clearTimeout(rescue)
      clearTimeout(previewTimer)
      releaseSurfaces()
      if (ticket) cancelAnimationFrame(ticket)
      cache?.dispose()
      reel?.dispose()
      observer?.disconnect()
      start.removeEventListener("load", poster)
      start.removeEventListener("error", poster)
      photo.removeEventListener("load", queue)
      photo.removeEventListener("error", queue)
      plate.removeEventListener("load", queue)
      settled.removeEventListener("load", poster)
      settled.removeEventListener("error", poster)
      if (!settled.complete) settled.removeAttribute("src")
      media.removeEventListener("change", resize)
      window.removeEventListener("resize", resize)
      window.removeEventListener("pageshow", shown)
      window.removeEventListener("pagehide", depart)
      window.removeEventListener("beforeunload", depart)
      resume()
      window.removeEventListener("scroll", onScroll)
      document.removeEventListener("visibilitychange", hide)
      root.removeEventListener("focusin", focus)
    },
  }
}
