"use client"
// Transport adapted from Preet Suthar’s Video Player.
// https://21st.dev/@preetsuthar17/components/video-player
import { SwappingIcon } from "@/components/ui/icon-swap"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"
import {
  Eye,
  EyeOff,
  Minimize,
  Maximize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react"
import { Rally, ReportData } from "@/data/game"
import { Timeline } from "./timeline"

type Props = {
  display?: ReactNode
  actions?: ReactNode
  practice?: boolean
  video: RefObject<HTMLVideoElement | null>
  children: (toggle: () => void, paused: boolean) => ReactNode
  index: number
  time: number
  from: number
  to: number
  hits: ReportData["events"]
  rallies?: Rally[]
  move: (step: number) => void
  pos: number
  count: number
  silent: boolean
  tipTimes?: number[]
  showCue: boolean
  onSeek: (time: number) => void
  preview?: (time: number) => void
  markers?: boolean
  toggleMarkers: () => void
}

const speeds = [0.25, 0.5, 0.75, 1, 1.5, 2]
const speedLabel = (rate: number) => String(rate).replace(".", ",") + "×"

// Element fullscreen keeps the overlay, film and time ruler together. On phones
// with video-only fullscreen, keep the same DOM nodes in a fixed layer instead.
function useTheater() {
  const box = useRef<HTMLDivElement>(null)
  const expand = useRef<HTMLButtonElement>(null)
  const [big, set] = useState(false)
  function resize() {
    const el = box.current
    if (!el) return
    if (big) {
      if (document.fullscreenElement === el) {
        document.exitFullscreen().catch(() => set(false))
      } else set(false)
      return
    }
    set(true)
    if (el.requestFullscreen && document.fullscreenEnabled) {
      // An embedded browser may reject this request. The in-page layout is
      // already active and stays usable after a denial.
      el.requestFullscreen().catch(() => {})
    }
  }
  useLayoutEffect(() => {
    const root = box.current
    const button = expand.current
    if (!big || !root) return
    const outside: HTMLElement[] = []
    for (let el: HTMLElement | null = root; el && el !== document.body; el = el.parentElement) {
      for (const other of Array.from(el.parentElement?.children ?? [])) {
        if (
          other !== el &&
          other instanceof HTMLElement &&
          !other.inert &&
          !other.matches("script,link,style")
        ) {
          outside.push(other)
          other.inert = true
        }
      }
    }
    const change = () => {
      if (document.fullscreenElement !== root) set(false)
    }
    document.addEventListener("fullscreenchange", change)
    button?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener("fullscreenchange", change)
      outside.forEach((el) => {
        el.inert = false
      })
      if (button?.isConnected) button.focus({ preventScroll: true })
    }
  }, [big])
  return { box, expand, big, resize }
}

export function Playback({
  display,
  actions,
  practice,
  video,
  children,
  index,
  time,
  from,
  to,
  hits,
  tipTimes,
  showCue,
  onSeek,
  preview,
  rallies,
  move,
  pos,
  count,
  silent,
  markers,
  toggleMarkers,
}: Props) {
  const { box, expand, big, resize } = useTheater()
  const [paused, pause] = useState(true)
  const [muted, mute] = useState(false)
  const [speed, rate] = useState(1)
  const [buffering, wait] = useState(false)
  const only = Number.isInteger(index)
  const prev = only && pos > 0
  const next = only && pos >= 0 && pos < count - 1
  useEffect(() => {
    const v = video.current!
    const sync = () => {
      pause(v.paused)
      mute(v.muted)
      rate(v.playbackRate)
    }
    let timer: number | undefined
    const ready = () => {
      clearTimeout(timer)
      wait(false)
      sync()
    }
    const waiting = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!v.error && (v.seeking || v.readyState < 2 || (!v.paused && v.readyState < 3))) wait(true)
      }, 250)
    }
    const events = {
      playing: ready,
      play: sync,
      pause: ready,
      ended: ready,
      error: ready,
      waiting,
      seeking: waiting,
      seeked: ready,
      canplay: ready,
      loadeddata: ready,
      volumechange: sync,
      ratechange: sync,
    }
    for (const [name, fn] of Object.entries(events)) v.addEventListener(name, fn)
    sync()
    return () => {
      clearTimeout(timer)
      for (const [name, fn] of Object.entries(events)) v.removeEventListener(name, fn)
    }
  }, [video])
  function toggle() {
    const v = video.current!
    if (v.paused) v.play().catch(() => pause(v.paused))
    else v.pause()
  }
  function sound() {
    const v = video.current!
    v.muted = !v.muted
  }
  function seek(t: number) {
    onSeek(Math.max(from, Math.min(t, to - 1 / 60)))
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && big) {
      e.preventDefault()
      resize()
      return
    }
    if (e.altKey || e.ctrlKey || e.metaKey || !(e.target instanceof HTMLElement)) return
    if (e.target.closest("input,select")) return
    if (e.target.closest(".viewSwitch") && e.key.startsWith("Arrow")) return
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const step = e.key === "ArrowRight" ? 1 : -1
      if (e.shiftKey) {
        if (step === 1 ? next : prev) move(step)
      } else seek(video.current!.currentTime + (rallies ? 5 : 1 / 30) * step)
    } else if (e.code === "KeyF") resize()
    else if (!silent && e.code === "KeyM") sound()
    else if (e.code === "KeyO" && markers !== undefined) toggleMarkers()
    else if (e.code === "KeyK") toggle()
    else return
    e.preventDefault()
  }
  const action = paused ? "Воспроизвести" : "Пауза"
  const audio = muted ? "Включить звук" : "Выключить звук"
  const view = big ? "Свернуть видео" : "На весь экран"
  return (
    <div
      ref={box}
      className={"playback" + (big ? " expanded" : "")}
      onKeyDown={key}
      role={big ? "dialog" : "group"}
      aria-modal={big || undefined}
      aria-label={practice ? "Просмотр тренировки" : "Просмотр матча"}
    >
      {(!actions || big) && display}
      <div className="screen">
        {children(toggle, paused)}
        {showCue && !big && (
          <span className="playCue" aria-hidden="true">
            <Play size={25} fill="currentColor" />
          </span>
        )}
        {buffering && !showCue && (
          <span className="buffering" role="status">
            Загружаем видео…
          </span>
        )}
      </div>
      <div className="transport row">
        <div className="row steps">
          {count > 1 && (
            <button
              aria-label={practice ? "Предыдущий повтор" : "Предыдущий розыгрыш"}
              title={practice ? "Предыдущий повтор" : "Предыдущий розыгрыш"}
              className="icon"
              disabled={!prev}
              onClick={() => move(-1)}
            >
              <SkipBack fill="currentColor" size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon startPlay"
            aria-label={action}
            title={action + " (K)"}
            onClick={toggle}
          >
            <SwappingIcon id={String(paused)}>
              {paused ? <Play size="1em" fill="currentColor" /> : <Pause size="1em" fill="currentColor" />}
            </SwappingIcon>
          </button>
          {count > 1 && (
            <button
              aria-label={practice ? "Следующий повтор" : "Следующий розыгрыш"}
              title={practice ? "Следующий повтор" : "Следующий розыгрыш"}
              className="icon"
              disabled={!next}
              onClick={() => move(1)}
            >
              <SkipForward fill="currentColor" size={18} />
            </button>
          )}
        </div>
        <div className="row scale">
          <Timeline
            practice={practice}
            tipTimes={tipTimes}
            index={index}
            time={time}
            from={from}
            to={to}
            hits={hits}
            rallies={rallies}
            seek={seek}
            preview={preview}
          />
          {big && markers !== undefined && (
            <button
              className="icon markerToggle"
              title="Метки (O)"
              aria-label="Метки на видео"
              aria-pressed={markers}
              onClick={toggleMarkers}
            >
              <SwappingIcon id={String(markers)}>
                {markers ? <Eye size="1em" /> : <EyeOff size="1em" />}
              </SwappingIcon>
            </button>
          )}
        </div>
        <div className="row settings">
          <label className="inline pace" title="Скорость воспроизведения">
            <span aria-hidden="true">{speedLabel(speed)}</span>
            <select
              aria-label="Скорость воспроизведения"
              value={speed}
              onChange={(e) => {
                const v = video.current!
                v.defaultPlaybackRate = v.playbackRate = Number(e.target.value)
              }}
            >
              {speeds.map((s) => (
                <option key={s} value={s}>
                  {speedLabel(s)}
                </option>
              ))}
            </select>
          </label>
          {!silent && (
            <button className="icon" aria-label={audio} title={audio + " (M)"} onClick={sound}>
              <SwappingIcon id={String(muted)}>
                {muted ? <VolumeX size="1em" /> : <Volume2 size="1em" />}
              </SwappingIcon>
            </button>
          )}
          <button className="icon" aria-label={view} title={view + " (F)"} onClick={resize} ref={expand}>
            <SwappingIcon id={String(big)}>
              {big ? <Minimize size="1em" /> : <Maximize size="1em" />}
            </SwappingIcon>
          </button>
        </div>
      </div>
      {!!actions && !big && <div className="reviewBar">{display}{actions}</div>}
    </div>
  )
}
