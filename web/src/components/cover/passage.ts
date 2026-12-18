/** Fade between distant sections after an explicit click. The reading
 * position and the browser history still belong to ordinary links. */
export function canFade() {
  return typeof document.startViewTransition === "function" && !document.hidden &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
}

export function fade(update: () => void) {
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
