"use client"

import { useCallback, useEffect, useState } from "react"
import { plays } from "./net-sample"

const speeds = [1, 0.5, 0.25, 1.5]
const initial = { rally: 2, cursor: 39, moving: false, speed: 1 }

function pause(state: typeof initial) {
  return { ...state, moving: false, cursor: Math.round(state.cursor) }
}

export function useNetDemo() {
  const [state, update] = useState(initial)

  useEffect(() => {
    if (!state.moving) return
    if (document.hidden) {
      update(pause)
      return
    }
    let stamp = performance.now()
    const frame = (ms: number) => {
      // Cap long frames to keep the shuttle visible after a rendering stall.
      const elapsed = Math.max(0, Math.min(120, ms - stamp))
      stamp = ms
      update((s) => {
        if (!s.moving) return s
        const end = plays[s.rally].end
        const cursor = Math.min(end, s.cursor + (elapsed * s.speed) / 100)
        return { ...s, cursor, moving: cursor < end }
      })
      id = requestAnimationFrame(frame)
    }
    let id = requestAnimationFrame(frame)
    const hide = () => {
      if (document.hidden) update(pause)
    }
    document.addEventListener("visibilitychange", hide)
    return () => {
      cancelAnimationFrame(id)
      document.removeEventListener("visibilitychange", hide)
    }
  }, [state.moving])

  const play = useCallback(() => {
    if (document.hidden) return
    update((s) => {
      if (s.moving) return pause(s)
      return { ...s, cursor: s.cursor >= plays[s.rally].end ? 0 : s.cursor, moving: true }
    })
  }, [])

  const seek = useCallback((t: number) => {
    if (!Number.isFinite(t)) return
    update((s) => ({ ...s, moving: false, cursor: Math.max(0, Math.min(plays[s.rally].end, t)) }))
  }, [])

  const setRally = useCallback((next: number) => {
    if (!Number.isInteger(next)) return
    const rally = ((next % plays.length) + plays.length) % plays.length
    update((s) => ({ ...s, rally, cursor: 0, moving: false }))
  }, [])

  const changeSpeed = useCallback(() => {
    update((s) => ({ ...s, speed: speeds[(speeds.indexOf(s.speed) + 1) % speeds.length] }))
  }, [])

  return { r: plays[state.rally], ...state, play, seek, setRally, changeSpeed }
}
