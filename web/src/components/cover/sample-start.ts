import { useCallback, useLayoutEffect, useRef } from "react"

type Work = () => () => void

/** Keep this on the navigation shell. A lazy report can finish mounting
 * during WebKit's gap between beforeunload and pagehide. Starting even a
 * same-origin fetch there can raise a page error before the promise rejects.
 * If this page comes back from the browser cache, run the pending work once. */
export function useSampleStart() {
  const away = useRef(false)
  useLayoutEffect(() => {
    if (!navigator.vendor?.startsWith("Apple")) return
    const leave = () => { away.current = true }
    const resume = () => { away.current = false }
    window.addEventListener("beforeunload", leave, { passive: true })
    window.addEventListener("pageshow", resume)
    return () => {
      window.removeEventListener("beforeunload", leave)
      window.removeEventListener("pageshow", resume)
    }
  }, [])

  return useCallback((start: Work) => {
    if (!away.current) return start()
    let stop: ReturnType<Work> | undefined
    const resume = () => { stop = start() }
    window.addEventListener("pageshow", resume, { once: true })
    return () => {
      window.removeEventListener("pageshow", resume)
      stop?.()
    }
  }, [])
}

export type SampleStart = ReturnType<typeof useSampleStart>
