"use client"

import { useLayoutEffect, useRef } from "react"
import { ease } from "@/components/cover/direction"
import { projectStep } from "./projection"

type View = "step" | "strike" | "court" | "twin"

const src = "/concepts/coach/"
const film = process.env.NEXT_PUBLIC_COVER_FILM || "/cover"

function Gear({ part }: { part: "tube" | "feather" }) {
  return <div className={"coach-" + part} style={{ backgroundImage: "url(" + film + "/f1/club-gear.webp)" }} />
}

function Twin() {
  return <div className="coach-twin">
    <img alt="" src={src + "twin.webp"} width="1536" height="1024" fetchPriority="high" />
    <svg viewBox="0 0 1536 1024" fill="none" strokeLinecap="round">
      <path d="M1023 734Q740 799 456 773" className="coach-footwork" stroke="#fffed1"
        strokeWidth="9" pathLength="1" />
      <ellipse cx="405" cy="774" rx="114" ry="33" stroke="#efffc0" strokeWidth="4"
        className="coach-landing" transform="rotate(-3 405 774)" />
    </svg>
  </div>
}

function Strike() {
  return <div className="coach-strike">
    <Gear part="tube" />
    <div className="coach-floor" />
    <img alt="" src={src + "racket.webp"} width="1536" height="1024" fetchPriority="high" />
    <svg viewBox="0 0 1536 1024" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <linearGradient id="shotInk" x2="1" y2="1">
          <stop stopColor="#0d7739" stopOpacity="0" />
          <stop offset="1" stopColor="#21872d" />
        </linearGradient>
        <linearGradient id="legInk" x2="0" y2="1">
          <stop stopColor="#e9ffad" />
          <stop offset="1" stopColor="#e7ff95" />
        </linearGradient>
      </defs>
      <path d="M-455 -60Q-65 -74 40 212" stroke="url(#shotInk)" strokeWidth="5" className="coach-draw" pathLength="1" />
      <g transform="rotate(13 61 227)" stroke="#1b6c33" strokeWidth="4.3">
        <path d="M3 204v-7q0-12 12-12h11m66 0h9q12 0 12 12v8m0 43v6q0 12-12 12H91m-65 0H15q-12 0-12-12v-8" />
      </g>
      <g className="coach-joint" strokeWidth="5.8">
        <path d="M807 603 650 585 538 859" stroke="#113c23" opacity=".22" strokeWidth="9" />
        <path d="M807 603 650 585 538 859" stroke="url(#legInk)" />
        <path d="M731 597 A82 82 0 0 1 619 661" stroke="#edffb9" />
        <path d="M731 597 A82 82 0 0 1 619 661L650 585Z" fill="#dbff88" opacity=".35" />
      </g>
    </svg>
  </div>
}

function Point({ court }: { court: boolean }) {
  return <div className="coach-scene">
    {!court && <Gear part="tube" />}
    {court && <>
      <div className="coach-court">
        <img src={film + "/f2/green.webp"}
          width="2120" height="1195" alt="" />
        <canvas aria-hidden width="1696" height="956" />
      </div>
      <div className="coach-light" />
    </>}
    <div className="coach-replay">
      <video muted playsInline loop disablePictureInPicture preload="none" width="1152" height="720"
        poster={src + "step.webp"} src={src + "step.mp4"} />
    </div>
    {!court && <Gear part="feather" />}
  </div>
}

// The studies share the cover's scroll clock. Offscreen films and effects rest.
export function Study({ view }: { view: View }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    const track = node.closest<HTMLElement>(".pc-track")!
    const video = node.querySelector("video")
    const map = node.querySelector("canvas")
    const reduce = matchMedia("(prefers-reduced-motion: reduce)")
    let inView = true, playing = false, frame = 0
    let last = -1
    const draw = () => {
      if (!video || !map) return
      const t = video.currentTime
      const sample = t < .92 || t > 5.55 ? 0 : Math.round(t * 60)
      if (sample !== last) {
        projectStep(map, t)
        map.toggleAttribute("data-painted", true)
        last = sample
      }
      if (!video.paused && playing) frame = requestAnimationFrame(draw)
    }
    const onPlay = () => {
      cancelAnimationFrame(frame)
      draw()
    }
    const apply = () => {
      const t = ease(0, 94, Number(track.dataset.pose ?? 0))
      track.style.setProperty("--coach-out", String(t))
      const animate = !document.hidden && inView && !reduce.matches && t < 1
      node.toggleAttribute("data-running", animate)
      if (!video || playing === animate) return
      playing = animate
      if (animate) {
        video.play().catch(() => { /* Keep the same advice on the poster. */ })
      } else {
        video.pause()
        cancelAnimationFrame(frame)
        if (reduce.matches && video.currentTime) {
          video.currentTime = 0
          draw()
        }
      }
    }
    const pose = new MutationObserver(apply)
    pose.observe(track, { attributes: true, attributeFilter: ["data-pose"] })
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      apply()
    })
    observer.observe(node)
    video?.addEventListener("playing", onPlay)
    document.addEventListener("visibilitychange", apply)
    reduce.addEventListener("change", apply)
    draw()
    apply()
    return () => {
      playing = false
      cancelAnimationFrame(frame)
      video?.removeEventListener("playing", onPlay)
      video?.pause()
      observer.disconnect()
      pose.disconnect()
      document.removeEventListener("visibilitychange", apply)
      reduce.removeEventListener("change", apply)
      track.style.removeProperty("--coach-out")
    }
  }, [])

  return <div className="coach-study" data-view={view} ref={ref} aria-hidden="true">
    {view === "twin" ? <Twin /> : view === "strike" ? <Strike /> : <Point court={view === "court"} />}
  </div>
}
