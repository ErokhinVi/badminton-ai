"use client"

import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { useLayoutEffect, useRef, useState } from "react"
import { cameraTurn, type Side } from "./camera-turn"
import { views } from "./framing"

type Props = {
  film: string
  side: Side
  select: (next: Side) => void
  unavailable: () => void
}

// One radio group and one reading order, whether the viewfinder fits beside
// the questions or follows the answer on a phone.
export function Camera({ film, side, select, unavailable }: Props) {
  const aperture = useRef<HTMLDivElement>(null)
  const turn = useRef<ReturnType<typeof cameraTurn> | null>(null)
  const [start] = useState(side)

  function failed() {
    const glass = aperture.current
    if (glass?.parentElement?.contains(document.activeElement))
      glass.closest(".pc-item")?.querySelector<HTMLButtonElement>(".pc-question")?.focus()
    unavailable()
  }

  useLayoutEffect(() => {
    const glass = aperture.current!
    const canvas = glass.querySelector("canvas")!
    const engine = cameraTurn(canvas, film + "/f2", (view, blend) => {
      // Crossfade stills when the first response is late. Full motion already
      // lands on the endpoint, so that hand-off must not fade through blue.
      glass.toggleAttribute("data-blend", !!blend && glass.dataset.view !== "turning")
      glass.dataset.view = view === null ? "turning" : view ? "side" : "back"
    }, start)
    turn.current = engine
    // A native lazy image may still be requested several screens ahead.
    // Wait until the court is visible, and only prepare the move for
    // visitors who followed the link to the shooting guide.
    let timer = 0, visible = false, requested = location.hash === "#help"
    const stills = () => {
      // Only a few kilobytes for both angles. Cover a long first request
      // or a turn that finishes before its endpoint has reached the phone.
      for (const [index, image] of glass.querySelectorAll<HTMLImageElement>("img[data-src]").entries()) {
        image.style.backgroundImage = "url(" + views[index] + ")"
        image.onload = () => { image.style.removeProperty("background-image") }
        image.src = image.dataset.src!
        delete image.dataset.src
      }
    }
    function check() {
      clearTimeout(timer)
      if (!requested || !visible || document.hidden) return
      timer = window.setTimeout(() => {
        requested = false
        if (location.hash === "#help") engine.prime()
      }, 120)
    }
    function navigate() {
      requested = location.hash === "#help"
      if (requested) stills()
      check()
    }
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) stills()
      else engine.release()
      visible = entry.intersectionRatio >= .6
      check()
    }, { threshold: [0, .6] })
    observer?.observe(glass)
    if (requested || !observer) stills()
    window.addEventListener("hashchange", navigate)
    document.addEventListener("visibilitychange", check)
    return () => {
      clearTimeout(timer)
      observer?.disconnect()
      window.removeEventListener("hashchange", navigate)
      document.removeEventListener("visibilitychange", check)
      turn.current = null
      engine.dispose()
    }
  }, [film, start])

  function change(next: Side) {
    select(next)
    const still = aperture.current?.querySelector("img + img")
    turn.current?.choose(next, !still?.getAnimations?.().length)
  }

  return (
    <div className="pc-plate">
      <div className="pc-glass" ref={aperture} aria-hidden="true" data-view={start ? "side" : "back"}>
        <img data-src={film + "/f2/camera-end.webp"} alt="" width={1344} height={756}
          onError={failed} decoding="async" />
        <img data-src={film + "/f2/camera-side.webp"} alt="" width={1344} height={756}
          onError={failed} decoding="async" />
        <canvas width={0} height={0} />
      </div>
      <RadioGroup<Side> aria-label="Положение телефона" className="pc-side" value={side} onValueChange={change}>
        <Radio.Root value={0}>За задней линией</Radio.Root>
        <Radio.Root value={1}>Сбоку</Radio.Root>
      </RadioGroup>
    </div>
  )
}
