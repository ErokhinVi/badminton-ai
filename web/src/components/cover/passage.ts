/** Fade between distant sections after an explicit click. The reading
 * position and the browser history still belong to ordinary links. */
export function canFade() {
  return typeof document.startViewTransition === "function" && !document.hidden &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
}

export type Passage = Pick<ViewTransition, "finished" | "skipTransition">

export function fade(update: () => void): Passage {
  // Capturing the whole document while swapping the pinned canvas for
  // a video can terminate the WebKit renderer. Fade the live content
  // instead, keeping the travelling still and scroll restoration intact.
  if (navigator.vendor?.startsWith("Apple")) {
    update()
    const reveal = document.querySelector<HTMLElement>(".landing")?.animate(
      [{ opacity: .35 }, { opacity: 1 }],
      { duration: 185, easing: "cubic-bezier(.22,.76,.23,1)" },
    )
    return {
      finished: reveal?.finished.then(() => undefined, () => undefined) ?? Promise.resolve(),
      skipTransition: () => reveal?.finish(),
    }
  }
  // A second navigation can supersede an unfinished capture. The update
  // still runs, but a skipped animation rejects the ready promise.
  const transition = document.startViewTransition(update)
  void transition.ready.catch(() => {})
  return transition
}

export function restoring() {
  const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined
  return entry?.type === "back_forward"
}
