import {
  cameraStep, captions, chapter, clamp, ease, flightTime, follow, presentation, readingPoint, shot,
  studioFlight, wideStop, type Spring,
} from "./direction"
import type { Edition } from "./editions"
import { canFade, fade, restoring } from "./passage"
import { projector } from "./projector"
import type { Pen } from "./brush"
import { CourtReel } from "./court-reel"
import { firstView, paint, releaseLayers, type Box, type Stage } from "./paint"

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
export function travel(root: HTMLElement, assets: string, initial?: number, edition: Edition = "blue",
  first = assets + "/f1/" + edition): Travel {
  const studio = edition !== "blue"
  const find = <T extends HTMLElement>(name: string) => root.querySelector<T>(".pc-" + name)!
  const pin = find("pin")
  const guide = location.hash === "#help" ? document.getElementById("help") : null
  const pinGuide = guide && (window.scrollY < 2 && !guide.matches(":target") || Math.abs(guide.getBoundingClientRect().top) < 2)
  const head = find("head")
  const review = head.querySelector("[data-review]")
  const film = find("photo")
  const art = find("art")
  // An alternate first scene reserves the same lens without loading or
  // drawing the default equipment a second time during the handoff.
  const pack = find("start")
  let equipment: HTMLImageElement | undefined
  let pendingGear: HTMLImageElement | undefined
  let gearSize = 0
  const court = find("court")
  const photo = find<HTMLImageElement>("still")
  const surface = find("surface")
  const media = window.matchMedia(policy)
  const info = (navigator as Navigator & { connection?: Signal }).connection
  const allowed = !(info?.saveData || /2g/.test(info?.effectiveType || ""))
  const layers = ["lead", "analysis", "training"].map((key) => find(key))
  const headings = layers.map(layer => layer.querySelector<HTMLElement>("h1,h2")!)
  let ctx: Pen | null = null
  let alive = true
  let leaving = false
  let moving = false
  let mounted = false
  let carrying = false
  let inView = false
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
  let description: Cue | undefined
  let replay: Cue | undefined
  let goal: number | undefined
  let intro = 0
  let photograph = 1
  let atPhoto = initial != null && initial >= .994
  let reel: CourtReel | undefined
  let previous = ""
  // Back can restore the native offset between layout and the first paint.
  let wasVisible = initial == null && restoring()
  let destination: { at: number; anchor: HTMLElement; until: number } | undefined
  let observer: ResizeObserver | undefined

  // Context types are exclusive per canvas. If the driver refuses a
  // surface or loses it mid-flight, keep the same clock on a new 2D layer.
  function openSurface(accelerated: boolean): Pen | null {
    const canvas = document.createElement("canvas")
    canvas.className = "pc-canvas"
    canvas.width = canvas.height = 1
    let pen: Pen | null
    if (accelerated) {
      try {
        pen = projector(canvas, studio)
      } catch {
        pen = null
      }
      if (!pen) return openSurface(false)
      canvas.addEventListener("webglcontextlost", fallback)
    } else {
      pen = canvas.getContext("2d", { alpha: studio })
    }
    surface.replaceChildren(canvas)
    return pen
  }
  function closeSurface() {
    releaseSurfaces()
    ctx?.canvas.removeEventListener("webglcontextlost", fallback)
    ctx?.dispose?.()
    surface.replaceChildren()
    ctx = null
  }
  function fallback() {
    if (!alive || !ctx?.finish) return
    root.removeAttribute("data-painted")
    closeSurface()
    ctx = openSurface(false)
    measure = true
    queue()
  }

  function releaseSurfaces() {
    previous = ""
    releaseLayers(ctx, photo)
  }
  function queue() {
    if (alive && !carrying && !leaving && !document.hidden && !ticket) ticket = requestAnimationFrame(tick)
  }

  // Choose the sheet for the projected size. Keep the decoded one on screen
  // during rotation or a move between displays, until its replacement loads.
  function loadGear(pixels: number) {
    const size = pixels > (edition === "club" ? 1040 : 900) ? 2 : 1
    if (size <= gearSize) return
    gearSize = size
    if (pendingGear) pendingGear.onload = pendingGear.onerror = null
    const sheet = pendingGear = new Image()
    sheet.decoding = "async"
    sheet.onload = sheet.onerror = () => {
      sheet.onload = sheet.onerror = null
      pendingGear = undefined
      if (sheet.naturalWidth) equipment = sheet
      queue()
    }
    sheet.src = first + "-gear" + (size === 1 ? "-phone" : "") + ".webp"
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
      description = replay = undefined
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
    root.parentElement?.style.setProperty("--nav-height", head.offsetHeight + "px")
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
    const supported = !media.matches && allowed && typeof Path2D !== "undefined" &&
      getComputedStyle(root).getPropertyValue("--pc-motion").trim() === "1"
    if (supported && !ctx) ctx = openSurface(true)
    const enabled = supported && !!ctx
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
      root.removeAttribute("data-play")
      root.style.removeProperty("--hint")
      root.style.removeProperty("--studio")
      reading = undefined
      description = replay = undefined
      goal = undefined
      // Turning a phone sideways can briefly replace the camera with
      // the stacked page. Keep only the compressed packs for the return.
      if (media.matches || !allowed) {
        reel?.dispose()
        reel = undefined
      } else reel?.trim()
      releaseSurfaces()
      if (ctx) ctx.canvas.width = ctx.canvas.height = 1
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
    // Sample the projected net and the returning shuttle above CSS resolution
    // even on 1x panels. Cap the backing store at one 4K frame (32 MiB).
    const dpr = Math.min(3, Math.max(2, window.devicePixelRatio || 1),
      Math.sqrt(8294400 / Math.max(1, rect.width * rect.height)), 8192 / Math.max(rect.width, rect.height, 1))
    const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr))
    const canvas = ctx.canvas
    if (canvas.width !== width || canvas.height !== height) {
      // Changing either backing-store dimension clears the alpha:false
      // canvas to black. Leave the HTML poster up until a new draw commits.
      root.removeAttribute("data-painted")
      canvas.width = width
      canvas.height = height
    }
    ctx.setTransform(width / rect.width, 0, 0, height / rect.height, 0, 0)
    ctx.imageSmoothingQuality = "high"
    const field = within(court, rect)
    bounds = { art: within(art, rect), studio: studio ? within(pack, rect) : undefined,
      court: field, film: within(film, rect), edition,
      opening: firstView(field, within(find("copy"), rect), rect) }
    if (bounds.studio && pack instanceof HTMLImageElement) loadGear(bounds.studio.w * dpr)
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
  function retainFocus(phase: number, play: number) {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root.contains(active) || active.closest("[data-review]")) return
    const i = layers.findIndex(layer => layer.contains(active))
    if (i >= 0 && i !== phase || active.matches(".pc-play") && play < .45) {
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
    const p = cursor.value
    const scene = shot(presentation(p))
    if (studio && scene.p < .31) scene.flight = studioFlight(scene.p)
    // A settled review link must open on the same caption from either direction.
    goal = review && p === target
      ? chapter(Math.round(p * 1000) / 1000)
      : chapter(readingPoint(cursor, target), goal)
    reading = reading ? follow(reading, goal / 2, dt, 33, 1.91) : { value: goal / 2, speed: 0 }
    if (reading.value !== goal / 2 || reading.speed) queue()
    const phaseIndex = copy(captions(reading.value), p)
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
    if (studio) {
      // Fade the studio lighting before the first full-bleed net. The static
      // chapter colour also serves as the matte of the projected court.
      root.style.setProperty("--studio", (1 - ease(.066, .235, p)).toFixed(4))
    }
    // The title arrives with the net. Its explanation arrives with the
    // pair. Never leave a paragraph half-readable after a gentle stop.
    description = cue(description, scene.p >= (description?.active ? .402 : .412), dt)
    root.style.setProperty("--hint", description.value.toFixed(4))
    root.style.setProperty("--play", play.toFixed(4))
    root.toggleAttribute("data-play", play >= .45)
    // A cold still may take several frames to reveal a valid replay target.
    retainFocus(phaseIndex, replay.value)
    // A cold return to the last frame starts on the HTML photograph.
    // Do not insert a court diagram while that same image is decoding.
    if (atPhoto) return
    // Keep the responsive poster intact until the parts can replace it.
    // A slow connection must never stall a real scroll down to the court.
    if (studio && !equipment && !p && pack instanceof HTMLImageElement && (pack.naturalWidth || !pack.complete)) {
      root.removeAttribute("data-painted")
      previous = ""
      return
    }
    const gear = equipment
    // Keep the original camera easing, including when a wheel gesture interrupts
    // the entrance. Both the feathers and the net follow this exact instant.
    if (scene.p >= .2) intro = 1
    if (intro < 1) {
      intro = clamp(intro + Math.min(dt, .04) / 1.24)
      if (!studio) scene.flight = flightTime(scene.flight, intro)
      if (intro < 1) queue()
    }
    if (!reel && scene.p > .205 && scene.p < .991) reel = new CourtReel(assets + "/f2", queue)
    const rate = (presentation(p + cursor.speed / 60) - scene.p) * 60
    const take = reel?.sample(scene.p, rate, dt, presentation(target), scene.photo)
    const key = [intro, scene.flight, scene.p, gear?.naturalWidth, photoReady, scene.photo, take?.index, take?.preview, take?.weight].join("-")
    if (key === previous) return
    // The hardware pass clears its entire frame in finish(). Canvas 2D
    // needs a clear in device pixels, including at fractional zoom.
    if (!ctx.finish) {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      if (studio) ctx.clearRect?.(0, 0, ctx.canvas.width, ctx.canvas.height)
      else {
        ctx.fillStyle = "#173dbe"
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      }
      ctx.restore()
    }
    try {
      paint(ctx, bounds, scene, photoReady ? photo : undefined, take, intro, gear)
      ctx.finish?.()
    } catch (error) {
      if (!ctx.finish) throw error
      fallback()
      return
    }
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
    head.toggleAttribute("data-raised", lastScroll > 8)
    if (!moving) return
    const offset = window.scrollY - startY
    const target = progress(window.scrollY)
    // The guide can start less than one CSS pixel below zero after
    // scrollY rounds the fractional track height. Stop decoding there.
    const visible = offset > -pin.clientHeight && offset < span + pin.clientHeight - 1
    if (!visible) {
      if (inView) {
        releaseSurfaces()
        reel?.trim()
      }
      inView = false
      reading = undefined
      description = replay = undefined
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
    if (active.matches("h1,h2") || head.contains(active)) return
    if (!moving) {
      // The focused link can wrap below the fold on a short, stacked cover.
      if (!active.matches(":focus-visible") || active.closest("dialog, [role=dialog]")) return
      const { top, bottom } = active.getBoundingClientRect()
      const delta = Math.min(0, top - head.getBoundingClientRect().bottom - 12) || Math.max(0, bottom - window.innerHeight + 8)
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
    reel?.pause()
  }
  photo.addEventListener("load", queue)
  photo.addEventListener("error", queue)
  pack.addEventListener("error", queue)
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
    for (const node of [pin, film, art, pack, court, head]) observer.observe(node)
  }
  void document.fonts?.ready.then(resize)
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
      closeSurface()
      if (ticket) cancelAnimationFrame(ticket)
      reel?.dispose()
      observer?.disconnect()
      photo.removeEventListener("load", queue)
      photo.removeEventListener("error", queue)
      pack.removeEventListener("error", queue)
      if (pendingGear) pendingGear.onload = pendingGear.onerror = null
      media.removeEventListener("change", resize)
      window.removeEventListener("resize", resize)
      window.removeEventListener("pageshow", shown)
      window.removeEventListener("pagehide", depart)
      window.removeEventListener("beforeunload", depart)
      resume()
      window.removeEventListener("scroll", onScroll)
      document.removeEventListener("visibilitychange", hide)
      root.removeEventListener("focusin", focus)
      root.parentElement?.style.removeProperty("--nav-height")
    },
  }
}
