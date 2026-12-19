"use client"

import { useMotionValueEvent, useReducedMotion, useSpring } from "motion/react"
import { useRef, type PointerEvent } from "react"
import { editions, type Studio } from "@/components/cover/editions"
import { clamp, studioFlight } from "@/components/cover/direction"
import { opening } from "@/components/cover/opening"

type Props = { edition: Studio; film: string }

// One short section of the real scroll track. Only the hovered or focused
// cover needs its part sheet. Touch and reduced motion keep native links.
export function CoverSample({ edition, film }: Props) {
  const preview = useRef<HTMLCanvasElement>(null)
  const sheet = useRef<HTMLImageElement | null>(null)
  const target = useRef(0)
  const reduced = useReducedMotion()
  const position = useSpring(0, { stiffness: 162, damping: 26, restDelta: .0001, restSpeed: .0005 })
  const { href, title } = editions[edition]
  const prefix = film + "/f1/" + edition

  useMotionValueEvent(position, "change", p => {
    const canvas = preview.current
    if (!canvas) return
    if (reduced || p <= .0001) {
      canvas.hidden = true
      canvas.width = canvas.height = 1
      return
    }
    const parts = sheet.current
    if (!parts?.complete || !parts.naturalWidth) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    if (canvas.hidden) {
      const width = canvas.parentElement!.clientWidth
      canvas.width = canvas.height = Math.min(1152, Math.ceil(width * 2))
      ctx.imageSmoothingQuality = "high"
    }
    const side = canvas.width
    ctx.setTransform(side, 0, 0, side, 0, 0)
    ctx.clearRect(0, 0, 1, 1)
    opening(ctx, edition, p, studioFlight(p), 1, parts, true)
    canvas.hidden = false
  })

  function move(p: number) {
    target.current = p
    if (reduced || !p) {
      position.set(0)
      return
    }
    if (!sheet.current) {
      const parts = new Image()
      sheet.current = parts
      parts.onload = () => { if (preview.current) position.set(target.current) }
      parts.src = prefix + "-gear-phone.webp"
    } else if (sheet.current.naturalWidth) position.set(p)
  }

  function hover(event: PointerEvent<HTMLAnchorElement>) {
    if (event.pointerType === "touch") return
    const rect = event.currentTarget.getBoundingClientRect()
    move(.008 + .022 * clamp((event.clientX - rect.x) / rect.width))
  }

  return (
    <a className="pc-sample" href={href} data-edition={edition} tabIndex={0}
      onFocus={event => { if (event.currentTarget.matches(":focus-visible")) move(.018) }}
      onBlur={() => move(0)}
      onPointerEnter={hover} onPointerMove={hover} onPointerLeave={() => move(0)}>
      <h2>{title}</h2>
      <span className="pc-sample-stage" aria-hidden="true">
        <canvas width="1" height="1" ref={preview} hidden />
        <img src={prefix + "-phone.webp"} width="960" height="960" alt="" />
      </span>
    </a>
  )
}
