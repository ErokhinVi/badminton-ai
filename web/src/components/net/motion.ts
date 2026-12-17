"use client"
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { damp } from "three/src/math/MathUtils.js"
import { clamp } from "./geometry"

// Only the figure consumes scroll updates. Native scrolling, focus, history
// and the player's clock keep their usual semantics. No wheel/touch capture.
export function useCamera(
  track: RefObject<HTMLElement | null>,
  live: boolean,
  initialAngle?: number,
  poseMemory?: RefObject<number | undefined>,
) {
  const [pose, render] = useState(initialAngle ?? 0)
  const move = useRef((_: number) => {})
  // Paint a previously chosen angle on the first frame back from video,
  // before the passive effect attaches scroll observers.
  useLayoutEffect(() => {
    if (initialAngle === undefined && poseMemory?.current !== undefined) render(poseMemory.current)
  }, [initialAngle, poseMemory])
  // Figure receives its track ref from NetStage. Read it after the parent has committed.
  useEffect(() => {
    const node = track.current
    if (!node) return
    const restored = initialAngle ?? poseMemory?.current
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")
    let frame = 0,
      last = 0,
      dirty = true,
      active = true
    let pos = 0,
      goal = 0,
      manual: number | null = null
    let start = 0,
      travel = 1,
      pinned = false
    let anchorY = window.scrollY,
      anchorPose = restored ?? 0
    function measure() {
      const box = node!.getBoundingClientRect()
      const pin = node!.firstElementChild
      const top = window.scrollY + box.top
      pinned = !live && !!pin && box.height - pin.clientHeight > 8
      if (pinned) {
        start = top
        travel = Math.max(1, box.height - pin!.clientHeight)
      } else {
        const h = window.innerHeight
        start = live ? top - h * 0.73 : top
        travel = live
          ? h * 0.6 + box.height * 0.25
          : Math.max(180, Math.min(340, (node!.querySelector(".nm-plot")?.clientWidth ?? box.width) * 0.8))
      }
      dirty = false
    }
    function tick(now: number) {
      frame = 0
      if (dirty) measure()
      goal = manual ?? (reduce.matches ? 0 : clamp((window.scrollY - start) / travel))
      const dt = last ? Math.min(0.06, (now - last) / 1000) : 1 / 60
      const next = reduce.matches ? goal : damp(pos, goal, 22, dt)
      pos = Math.abs(next - goal) < 0.0004 ? goal : next
      render(pos)
      last = now
      if (pos !== goal) request()
      else last = 0
    }
    function request() {
      if (!frame && active && !document.hidden) frame = requestAnimationFrame(tick)
    }
    let y = window.scrollY
    function scroll() {
      if (reduce.matches || y === window.scrollY) return
      if (manual !== null) {
        if (dirty) measure()
        // A button can place an unpinned figure at a different angle. Start
        // the next gesture there, and rejoin natural scroll at an endpoint.
        manual = clamp(anchorPose + (window.scrollY - anchorY) / travel)
        const auto = clamp((window.scrollY - start) / travel)
        if ((auto === 0 || auto === 1) && auto === manual) manual = null
      }
      y = window.scrollY
      request()
    }
    function resize() {
      dirty = true
      request()
    }
    function preference() {
      manual = null
      resize()
    }
    move.current = (value) => {
      if (dirty) measure()
      if (pinned && !reduce.matches) {
        manual = null
        window.scrollTo({ top: start + travel * value, behavior: "smooth" })
        request()
      } else {
        y = window.scrollY
        anchorY = y
        anchorPose = clamp(value)
        manual = anchorPose
        request()
      }
    }
    const size = new ResizeObserver(resize)
    size.observe(node)
    if (node.firstElementChild) size.observe(node.firstElementChild)
    const visibility = new IntersectionObserver(
      ([entry]) => {
        active = entry.isIntersecting
        if (active) resize()
        else {
          cancelAnimationFrame(frame)
          frame = last = 0
        }
      },
      { rootMargin: "60px" },
    )
    visibility.observe(node)
    window.addEventListener("scroll", scroll, { passive: true })
    window.addEventListener("resize", resize)
    window.addEventListener("pageshow", resize)
    document.addEventListener("visibilitychange", resize)
    reduce.addEventListener("change", preference)
    measure()
    if (restored !== undefined) {
      if (pinned && !reduce.matches) {
        window.scrollTo({ top: start + travel * restored, behavior: "instant" })
        y = window.scrollY
      } else manual = restored
    }
    pos = restored ?? (reduce.matches ? 0 : clamp((window.scrollY - start) / travel))
    render(pos)
    return () => {
      // Preserve a manual orbit when switching from court to video and back.
      // Automatic angles still follow the current scroll position on return.
      if (poseMemory) poseMemory.current = manual ?? undefined
      active = false
      cancelAnimationFrame(frame)
      size.disconnect()
      visibility.disconnect()
      document.removeEventListener("visibilitychange", resize)
      window.removeEventListener("scroll", scroll)
      window.removeEventListener("resize", resize)
      window.removeEventListener("pageshow", resize)
      reduce.removeEventListener("change", preference)
      move.current = () => {}
    }
  }, [track, live, initialAngle, poseMemory])
  return { pose, move }
}
