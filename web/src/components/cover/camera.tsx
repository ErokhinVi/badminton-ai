"use client"

import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { Pause, Play } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { cameraTurn, type Side } from "./camera-turn"
import { views } from "./framing"

type Props = {
  film: string
  blue: boolean
  side: Side
  select: (next: Side) => void
  auto: boolean
  setAuto: (value: boolean) => void
  unavailable: () => void
}

// One radio group and one reading order, whether the viewfinder fits beside
// the questions or follows the answer on a phone.
export function Camera({ film, blue, side, select, auto, setAuto, unavailable }: Props) {
  const prefix = film + (blue ? "/f2/camera-blue-" : "/f2/camera-")
  const posters = blue ? views.blue : views.green
  const aperture = useRef<HTMLDivElement>(null)
  const turn = useRef<ReturnType<typeof cameraTurn> | null>(null)
  const [start] = useState(side)
  const [visible, setVisible] = useState(false)
  const [motion, setMotion] = useState(false)

  function failed() {
    const glass = aperture.current
    if (glass?.parentElement?.contains(document.activeElement))
      glass.closest(".pc-item")?.querySelector<HTMLButtonElement>(".pc-question")?.focus()
    unavailable()
  }

  useLayoutEffect(() => {
    const glass = aperture.current!
    const canvas = glass.querySelector("canvas")!
    const engine = cameraTurn(canvas, prefix, (view, blend) => {
      // Crossfade stills when the first response is late. Full motion already
      // lands on the endpoint, so that hand-off must not expose the background.
      glass.toggleAttribute("data-blend", !!blend && glass.dataset.view !== "turning")
      glass.dataset.view = view === null ? "turning" : view ? "side" : "back"
    }, start)
    turn.current = engine
    // A native lazy image may still be requested several screens ahead.
    // Do not fetch the camera sequence for someone watching the hero.
    let inFrame = false
    const stills = () => {
      // Only a few kilobytes for both angles. Cover a long first request
      // or a turn that finishes before its endpoint has reached the phone.
      for (const [index, image] of glass.querySelectorAll<HTMLImageElement>("img[data-src]").entries()) {
        image.style.backgroundImage = "url(" + posters[index] + ")"
        image.onload = () => { image.style.removeProperty("background-image") }
        const name = image.dataset.src!
        image.sizes = "(max-width: 600px) 90vw, (max-width: 850px) 528px, 448px"
        image.srcset = [prefix + "1x-" + name + " 528w", prefix + "2x-" + name + " 960w",
          prefix + name + " 1440w"].join(", ")
        image.src = prefix + name
        delete image.dataset.src
      }
    }
    function check() {
      if (!document.hidden) setMotion(engine.allowed())
      setVisible(inFrame && !document.hidden)
    }
    function navigate() {
      if (location.hash === "#help") stills()
    }
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) stills()
      else engine.release()
      inFrame = entry.intersectionRatio >= .6
      check()
    }, { threshold: [0, .6] })
    observer?.observe(glass)
    if (location.hash === "#help" || !observer) stills()
    engine.watchMotion(check)
    check()
    window.addEventListener("hashchange", navigate)
    document.addEventListener("visibilitychange", check)
    return () => {
      observer?.disconnect()
      window.removeEventListener("hashchange", navigate)
      document.removeEventListener("visibilitychange", check)
      turn.current = null
      engine.dispose()
    }
  }, [prefix, posters, start])

  // A new dwell starts after each selection and when the court re-enters
  // the viewport. No catching up after a tab has been in the background.
  useEffect(() => {
    if (!motion || !auto || !visible) return
    const engine = turn.current
    const prime = window.setTimeout(() => engine?.prime(), 200)
    const timer = window.setTimeout(() => {
      if (!engine?.allowed() || !aperture.current || aperture.current.closest("[inert]")) return
      const next = side ? 0 : 1
      select(next)
      engine.choose(next)
    }, 4800)
    return () => {
      clearTimeout(timer)
      clearTimeout(prime)
    }
  }, [auto, visible, motion, side, select])

  function change(next: Side) {
    setAuto(false)
    select(next)
    const still = aperture.current?.querySelector("img + img")
    turn.current?.choose(next, !still?.getAnimations?.().length)
  }

  return (
    <div className="pc-plate">
      <div className="pc-glass" ref={aperture} aria-hidden="true" data-view={start ? "side" : "back"}>
        <img data-src="end.webp" alt="" width={1440} height={810}
          onError={failed} decoding="async" />
        <img data-src="side.webp" alt="" width={1440} height={810}
          onError={failed} decoding="async" />
        <canvas width={0} height={0} />
      </div>
      <div className="pc-angles">
        <RadioGroup<Side> aria-label="Положение телефона" className="pc-side" value={side}
          onValueChange={change} onFocus={() => setAuto(false)} onPointerDown={() => setAuto(false)}>
          <Radio.Root value={0}>За задней линией</Radio.Root>
          <Radio.Root value={1}>Сбоку</Radio.Root>
        </RadioGroup>
        {motion && (
          <button type="button" className="pc-cycle"
            aria-label={auto ? "Остановить смену ракурса" : "Включить смену ракурса"}
            title={auto ? "Остановить смену ракурса" : "Включить смену ракурса"}
            onClick={() => setAuto(!auto)}>
            {auto ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
          </button>
        )}
      </div>
    </div>
  )
}
