import type { Passage } from "./passage"

/** Keep the same still visible until the matching rally has reached its coaching pause. */
export function carryAdvice(host: HTMLElement, update: () => void, transition: (update: () => void) => Passage) {
  const shot = host.querySelector<HTMLImageElement>(".pc-still")
  if (!shot?.naturalWidth || !CSS.supports("view-transition-name: pc-advice")) return transition(update)
  const from = shot.getBoundingClientRect()
  if (!from.width || from.y < 0 || from.bottom > innerHeight) return transition(update)

  const poster = shot.cloneNode(false) as HTMLImageElement
  poster.className = ""
  poster.setAttribute("aria-hidden", "true")
  Object.assign(poster.style, {
    position: "fixed", objectFit: "cover", pointerEvents: "none", zIndex: "2500", margin: "0",
    left: from.x + "px", top: from.y + "px", width: from.width + "px", height: from.height + "px",
    borderRadius: getComputedStyle(shot).borderRadius, viewTransitionName: "pc-advice", transformOrigin: "0 0",
  })
  document.body.append(poster)
  host.setAttribute("data-advice-transfer", "")
  const stop = new AbortController()
  let tick = 0, curtain = 0
  const hardStop = window.setTimeout(end, 950)
  const tr = transition(update)
  // The report anchors itself on its first frame. Avoid shifting a frozen root snapshot.
  const watch = new MutationObserver(() => {
    if (host.querySelector(".example .movie")) tr.skipTransition()
  })
  watch.observe(host, { subtree: true, childList: true })
  function end() {
    if (stop.signal.aborted) return
    stop.abort()
    watch.disconnect()
    clearTimeout(hardStop)
    clearTimeout(curtain)
    cancelAnimationFrame(tick)
    host.removeAttribute("data-advice-transfer")
    poster.remove()
  }
  for (const event of ["hashchange", "resize", "pagehide", "pointerdown", "keydown", "wheel"])
    window.addEventListener(event, end, { signal: stop.signal, passive: true })

  // The text fallback takes over the failed player's space. Remove the
  // travelling still before it can cover the advice in the next paint.
  host.addEventListener("error", event => {
    if (event.target instanceof HTMLVideoElement) end()
  }, { capture: true, signal: stop.signal })

  function move() {
    if (!poster.isConnected || !host.isConnected || location.hash !== "#episode-2") return end()
    const frame = host.querySelector<HTMLElement>(".example .movie")
    if (!frame?.offsetWidth) {
      if (host.querySelector(".example [role=alert]")) return end()
      tick = requestAnimationFrame(move)
      return
    }
    host.querySelector(".example .tabTarget")?.scrollIntoView({ block: "start", behavior: "instant" })
    const to = frame.getBoundingClientRect()
    const scale = to.width / from.width
    const surface = frame.closest(".screen") ?? frame
    const radius = parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0
    const transform = "translate(" + (to.x - from.x) + "px," + (to.y - from.y) + "px) scale(" + scale + ")"
    const travel = poster.animate([{ transform: "none" }, { transform, borderRadius: radius / scale + "px" }],
      { duration: 320, easing: "cubic-bezier(.25,.68,.22,1)", fill: "forwards" })
    curtain = window.setTimeout(() => host.removeAttribute("data-advice-transfer"), 90)
    function reveal() {
      if (!poster.isConnected || !frame?.isConnected) return end()
      const video = frame.querySelector("video")
      if (!video?.error && (!video || video.seeking || video.readyState < 2 || !video.currentTime)) {
        tick = requestAnimationFrame(reveal)
        return
      }
      const release = poster.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, fill: "forwards" })
      void release.finished.then(end, end)
    }
    void travel.finished.then(reveal, end)
  }
  void tr.finished.then(() => {
    if (stop.signal.aborted) return
    watch.disconnect()
    poster.style.viewTransitionName = "none"
    tick = requestAnimationFrame(move)
  }, end)
  return tr
}
