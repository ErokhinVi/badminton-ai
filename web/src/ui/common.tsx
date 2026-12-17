"use client"
import { AnimatedBackground } from "@/components/ui/animated-background"
import Link from "next/link"
import { useLayoutEffect, useRef, ReactNode } from "react"
import { X } from "lucide-react"
import { t } from "@/data/ru"

export function BrandMark({ name = t.brand }: { name?: ReactNode }) {
  return (
    <>
      <svg viewBox="0 0 40 40" width="1.18em" height="1.18em" aria-hidden="true">
        <g transform="rotate(42 20 20)" fill="currentColor">
          <path d="M8 7h6l3 16h-4zm8 0h8l-2 16h-4zm10 0h6l-5 16h-4zM13 25h14a7 7 0 1 1-14 0" />
        </g>
      </svg>
      <span>{name}</span>
    </>
  )
}
export function Brand({ app = false }: { app?: boolean }) {
  return (
    <Link prefetch={false} className="brand" href={app ? "/app/" : "/"}>
      <BrandMark />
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
    <div className="options segmented">
      <AnimatedBackground
        value={String(value)}
        className="selectionThumb"
        transition={{ duration: 0.2, ease: "easeInOut" }}
      >
        {labels.map((v, i) => (
          <button
            data-id={String(i)}
            type="button"
            className="pill"
            aria-pressed={i === value}
            key={v}
            onClick={() => onChange(i)}
          >
            {v}
          </button>
        ))}
      </AnimatedBackground>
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
