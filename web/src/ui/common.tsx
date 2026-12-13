"use client"
import Link from "next/link"
import { useLayoutEffect, useRef, ReactNode } from "react"
import { X } from "@phosphor-icons/react/ssr"
import { t } from "@/data/ru"

export function Brand({ app = false }: { app?: boolean }) {
  return (
    <Link className="brand" href={app ? "/app/" : "/"}>
      <svg width="32" height="36" viewBox="0 0 32 36" aria-hidden="true">
        <g transform="rotate(32 16 18)" fill="currentColor">
          <circle cx="16" cy="29" r="4" />
          {Array.from({ length: 5 }, (_, i) =>
            Array.from({ length: 6 }, (_, j) => (
              <circle
                key={j}
                cx={16 + (i - 2) * (5.6 - j * 0.72)}
                cy={4 + j * 3.65 + Math.abs(i - 2) * 0.75}
                r={1.6 - j * 0.12}
              />
            )),
          )}
        </g>
      </svg>
      {t.brand}
    </Link>
  )
}
export function Select({
  labels,
  value,
  onChange,
}: {
  labels: string[]
  value: number
  onChange: (i: number) => void
}) {
  return (
    <div className="options">
      {labels.map((v, i) => (
        <button type="button" className="pill" aria-pressed={i === value} key={v} onClick={() => onChange(i)}>
          {v}
        </button>
      ))}
    </div>
  )
}
export function Modal({ close, children }: { close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const leaving = useRef<Animation | null>(null)
  function dismiss() {
    const el = ref.current
    if (!el || leaving.current) return
    if (!el.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      close()
      return
    }
    const mobile = matchMedia("(max-width: 640px)").matches
    const end = mobile ? "translateY(38px)" : "translateY(8px) scale(.985)"
    el.dataset.dismissing = "true"
    const animation = el.animate([{}, { opacity: 0, transform: end }], {
      duration: 145,
      easing: "cubic-bezier(.36,0,.7,1)",
      fill: "forwards",
    })
    leaving.current = animation
    animation.onfinish = () => {
      if (ref.current === el) close()
    }
  }
  const touch = useRef<{ y: number; t: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const trigger = document.activeElement
    el.showModal()
    return () => {
      leaving.current?.cancel()
      leaving.current = null
      el.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="modal-heading"
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div className="sheet">
        <div
          className="grip"
          aria-hidden="true"
          onPointerDown={(e) => {
            if (leaving.current || !e.isPrimary || e.button !== 0) return
            touch.current = { y: e.clientY, t: e.timeStamp }
            e.currentTarget.setPointerCapture(e.pointerId)
            ref.current!.classList.add("dragging")
          }}
          onPointerMove={(e) => {
            if (!touch.current || !e.isPrimary) return
            ref.current!.style.translate = "0 " + Math.max(0, e.clientY - touch.current.y) + "px"
          }}
          onPointerUp={(e) => {
            if (!touch.current || !e.isPrimary) return
            const dy = e.clientY - touch.current.y
            const dt = e.timeStamp - touch.current.t
            if (dy > Math.min(96, ref.current!.offsetHeight * 0.33) || (dy > 36 && dt < 180)) dismiss()
          }}
          onLostPointerCapture={() => {
            touch.current = null
            if (leaving.current) return
            ref.current?.classList.remove("dragging")
            ref.current?.style.removeProperty("translate")
          }}
        />
        <button type="button" aria-label={t.close} className="icon close" onClick={dismiss}>
          <X size={24} />
        </button>
        {children}
      </div>
    </dialog>
  )
}
export function Credits() {
  return (
    <>
      <p>{t.credit}</p>
      <p>
        <a href="https://commons.wikimedia.org/wiki/File:Zmagovalna_to%C4%8Dka_Kaje_Stankovi%C4%87_za_tretji_naslov_slovenske_prvakinje.webm">
          Badminton klub Ljubljana
        </a>
        , <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a>
      </p>
      <p>
        <a href="https://commons.wikimedia.org/wiki/File:Badmington_Competition_EuroGames_2_2023_in_Wankdork,_Bern.webm">
          Hyruspex
        </a>
        , <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>
      </p>
    </>
  )
}
