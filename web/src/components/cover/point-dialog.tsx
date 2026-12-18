"use client"

import { Dialog } from "@base-ui/react/dialog"
import { ArrowUpRight, Play, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

type Props = { clip: string; poster: string; detailHref: string }

type ClipProps = Omit<Props, "detailHref"> & { open: boolean; retry: () => void }

function Replay({ clip, poster, open, retry }: ClipProps) {
  const player = useRef<HTMLVideoElement>(null)
  const [state, setState] = useState<"waiting" | "ready" | "failed">("waiting")

  useEffect(() => {
    const video = player.current
    if (!open || !video) return
    const controller = new AbortController()
    const { signal } = controller
    let url: string | undefined
    const pause = () => video.pause()
    const visibility = () => { if (document.hidden) pause() }

    const fail = () => {
      if (signal.aborted) return
      controller.abort()
      setState("failed")
    }
    const timeout = window.setTimeout(fail, 24000)
    const ready = () => {
      window.clearTimeout(timeout)
      if (!signal.aborted) setState("ready")
    }
    video.addEventListener("loadeddata", ready)
    video.addEventListener("error", fail)

    // Sites can return the full MP4 for a byte range. Safari can seek inside a local Blob.
    async function start(element: HTMLVideoElement) {
      try {
        const response = await fetch(clip, { signal, mode: "same-origin" })
        if (!response.ok) throw new Error("Clip unavailable")
        const file = await response.blob()
        if (signal.aborted) return
        url = URL.createObjectURL(file.slice(0, file.size, "video/mp4"))
        element.src = url
        // The native play control remains available if autoplay is blocked.
        if (!document.hidden) await element.play().catch(() => {})
      } catch {
        fail()
      }
    }

    void start(video)
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("pagehide", pause)
    return () => {
      window.clearTimeout(timeout)
      video.removeEventListener("loadeddata", ready)
      video.removeEventListener("error", fail)
      controller.abort()
      pause()
      if (url) URL.revokeObjectURL(url)
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("pagehide", pause)
    }
  }, [open, clip])

  return (
    <div className="pc-point-frame" data-clip={state} aria-busy={state === "waiting"}
      style={{ backgroundImage: "url(" + poster + ")" }}>
      <video ref={player} aria-label="Розыгрыш целиком" controls muted playsInline preload="auto" />
      {state === "waiting" && <span className="pc-wait" aria-hidden />}
      {state === "failed" && (
        <div className="pc-video-error">
          <span role="status">Видео не загрузилось</span>
          <button type="button" onClick={event => {
            // Keep focus in the dialog while this retry button is replaced.
            event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true })
            retry()
          }}>Повторить</button>
        </div>
      )}
    </div>
  )
}

export function PointDialog({ clip, poster, detailHref }: Props) {
  const [open, setOpen] = useState(false)
  const navigating = useRef(false)
  const [take, setTake] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)

  // Open the same shot in place. Measure in layout coordinates so that
  // interrupting a transition can't compound the transform on the next one.
  const locate = useCallback((surface: HTMLElement | null) => {
    const source = trigger.current
    if (!source || !surface) return
    let ticket = 0
    const place = () => {
      ticket = 0
      // A retry replaces the video subtree while the dialog stays open.
      const frame = surface.querySelector<HTMLElement>(".pc-point-frame")
      if (!frame) return
      const rect = source.getBoundingClientRect()
      if (!rect.width || !frame.offsetWidth || rect.bottom < 0 || rect.top > innerHeight) {
        surface.style.removeProperty("--from-shot")
        return
      }
      const scale = rect.width / frame.offsetWidth
      const x = rect.left - surface.offsetLeft - frame.offsetLeft * scale
      const y = rect.top - surface.offsetTop - frame.offsetTop * scale
      surface.style.setProperty("--from-shot", `translate(${x}px, ${y}px) scale(${scale})`)
    }
    // The pinned cover recalculates its layout during the next frame.
    const schedule = () => { if (!ticket) ticket = requestAnimationFrame(place) }
    place()
    source.setAttribute("data-projected", "")
    window.addEventListener("resize", schedule)
    window.addEventListener("scroll", schedule, { passive: true })
    return () => {
      source.removeAttribute("data-projected")
      window.removeEventListener("resize", schedule)
      window.removeEventListener("scroll", schedule)
      if (ticket) cancelAnimationFrame(ticket)
    }
  }, [])

  return (
    <Dialog.Root open={open} onOpenChange={next => {
      if (next) {
        navigating.current = false
        setTake(n => n + 1)
      }
      setOpen(next)
    }}>
      <Dialog.Trigger ref={trigger} className="pc-play" aria-label="Смотреть розыгрыш">
        <span><Play aria-hidden size={16} fill="currentColor" /><span>Смотреть розыгрыш</span></span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="pc-point-backdrop" />
        <Dialog.Popup ref={locate} className="pc-point" finalFocus={() => !navigating.current}>
          <Dialog.Title className="pc-point-title">Розыгрыш целиком</Dialog.Title>
          <Dialog.Description className="pc-point-title">
            Видео без звука. Ближняя пара остаётся в глубине корта. Соперница играет коротко, и игрок тянется к сетке.
          </Dialog.Description>
          <div className="pc-point-bar">
            <a href={detailHref} onClick={event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              navigating.current = true
              setOpen(false)
            }}>
              Открыть разбор <ArrowUpRight aria-hidden size={18} />
            </a>
            <Dialog.Close aria-label="Закрыть видео"><X aria-hidden size={22} /></Dialog.Close>
          </div>
          <Replay key={take} clip={clip} poster={poster} open={open} retry={() => setTake(n => n + 1)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
