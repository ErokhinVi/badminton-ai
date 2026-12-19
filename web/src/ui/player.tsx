"use client"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type MouseEvent } from "react"
import {
  Box,
  Video,
  Download,
  Scissors,
  Share2,
  Check,
  Eye,
  Ellipsis,
  Map as MapIcon,
  Layers,
  Minus,
  Plus,
  Lightbulb,
  Play,
  Dumbbell,
  RotateCcw,
  Route,
} from "lucide-react"
import { Popover } from "@base-ui/react/popover"
import { Collapsible } from "@base-ui/react/collapsible"
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import { LiveCourt } from "@/components/net/live-court"
import { keyboardNavigation } from "@/components/net/focus"
import { netPositions } from "@/data/net-position"
import { UnderlineLink } from "@/components/ui/underline-link"
import { bindShortWords } from "@/data/ru"
import { zonePolygon } from "@/data/geometry"
import { Game, ReportData, Rally, stamp, timeRange, slice, lower, hitCount } from "@/data/game"
import { Modal } from "./common"
import { clipFailure, clipUrl, makeClip, MAX_BUFFER_SECONDS, saveClip, Share } from "./clip"
import { playerColors } from "./court"
import { CourtPanel, Observations, PortraitDistance } from "./traces"
import {
  distanceAt,
  flightAt,
  groupTracks,
  playbackPath,
  pairSamples,
  presentationClock,
  teams,
  valid,
  visibleFeet,
} from "@/data/tracking"
import { wristAt, type VideoTip } from "@/data/practice"
import { WristLevels, WristCheckpoints, WristTrace } from "./wrists"
import { api } from "@/data/api"
import { Playback } from "./playback"

// Base UI mounts the exercise on demand. With motion disabled there is
// no height transition, so the first layout is already the final one.
function showExercise(panel: HTMLDivElement) {
  if (!panel.isConnected || !panel.hasAttribute("data-open")) return
  panel.scrollIntoView({
    block: "nearest",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  })
}

function exerciseMount(panel: HTMLDivElement | null) {
  if (!panel || !matchMedia("(prefers-reduced-motion: reduce)").matches) return
  const frame = requestAnimationFrame(() => showExercise(panel))
  return () => cancelAnimationFrame(frame)
}

export function who(g: Game, id: number | null) {
  const c = g.config!
  if (id === null) return "Не определено"
  if (c.me === null) return "Игрок " + (id + 1)
  if (c.me === id) return "Я"
  if (c.mate === id) return "Партнер"
  const n = c.players
    .map((_, i) => i)
    .filter((i) => i !== c.me && i !== c.mate)
    .indexOf(id)
  return c.opponents[n] || "Соперник " + (n + 1)
}
export type Position = { t: number; zone?: number; play?: boolean }
type Ticket = { url: string; expires: number }
const mediaTickets = new WeakMap<ReportData["shuttle"], Ticket>()
export function Player({
  m,
  r,
  index,
  pos,
  count,
  go,
  compareReceive,
  moment,
  active = true,
  example,
  edit,
  tip,
  tips,
  compact = false,
  scoreEditor,
  onFrame,
}: {
  tip?: VideoTip
  tips?: VideoTip[]
  compact?: boolean
  scoreEditor?: ReactNode
  onFrame?: (t: number) => void
  m: Game
  r: Rally
  index: number
  pos: number
  count: number
  go: (step: number) => void
  compareReceive?: (index: number) => void
  moment?: Position
  active?: boolean
  example: boolean
  edit?: () => void
}) {
  const data = m.report!,
    ref = useRef<HTMLVideoElement>(null)
  const courtPose = useRef<number | undefined>(undefined)
  const [time, tick] = useState(-1),
    [show, overlay] = useState(true),
    [spatial, setSpatial] = useState(false),
    [sharing, share] = useState<Rally | null>(null),
    [error, fail] = useState("")
  const [menuOpen, setMenuOpen] = useState(false)
  const [exporting, exportClip] = useState(false)
  const [message, tell] = useState("")
  const exportRequest = useRef<AbortController | null>(null)
  useEffect(() => () => exportRequest.current?.abort(), [])
  useEffect(() => {
    if (!message) return
    const id = window.setTimeout(() => tell(""), 6000)
    return () => clearTimeout(id)
  }, [message])
  async function download(e: MouseEvent<HTMLAnchorElement>) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
    setMenuOpen(false)
    ref.current?.pause()
    if (exportRequest.current) {
      e.preventDefault()
      return
    }
    // Avoid holding long user-defined excerpts in mobile memory.
    if (r.end - r.start > MAX_BUFFER_SECONDS) {
      tell("Готовим клип. Скачивание начнется автоматически.")
      return
    }
    e.preventDefault()
    const ac = new AbortController()
    exportRequest.current = ac
    exportClip(true)
    tell("")
    try {
      const file = await makeClip(e.currentTarget.href, index, r.start, ac.signal)
      if (!ac.signal.aborted) saveClip(file)
    } catch (e) {
      if (!ac.signal.aborted) tell(clipFailure(e))
    } finally {
      exportRequest.current = null
      exportClip(false)
    }
  }
  // A paused decoder can settle more than half a frame past the requested time.
  // Show the play affordance until a real play or seek gesture, never on a selected moment.
  const [untouched, setUntouched] = useState(true)
  const [position, moveClock] = useState<number>()
  const [ratio, measure] = useState(data.practice ? 9 / 16 : 16 / 9),
    [full, watch] = useState(false)
  const [visible, load] = useState(!example)
  // Only the two public entry points have matching stills. Never carry
  // a sample frame into a personal match or a user-initiated seek.
  const [poster] = useState(() => {
    if (!example || compact || typeof location === "undefined" || location.hash === "#stats") return
    return location.hash === "#episode-2" ? "/cover/reply.webp" : "/cover/serve.webp"
  })
  useEffect(() => {
    if (visible) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          load(true)
          observer.disconnect()
        }
      },
      { rootMargin: "100px" },
    )
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [visible])
  const size = m.config!.players.length
  const practice = data.rallies.length === 0 ? data.practice : undefined
  // Permissions and footage differ for the sample. The replay UI stays the same.
  const review = !practice && !compact
  const coaching = !!tip && !full && !compact
  const path = useMemo(
    () => playbackPath(data, data.replayTrack),
    [data.shuttle, data.flight, data.replayTrack],
  )
  const stopAt = coaching ? tip.time + 0.005 : undefined
  const [stopped, stop] = useState(false)
  const colors = useMemo(() => playerColors(data.me, data.mate, size), [data.me, data.mate, size])
  const names = useMemo(() => colors.map((_, i) => who(m, i)), [m, colors])
  const tracks = useMemo(() => groupTracks(data.players, size), [data.players, size])
  const pairs = useMemo(() => teams(data, size), [data, size])
  const [pickedTeam, setTeam] = useState(0)
  const [highlight, focus] = useState<number>()
  const [showLine, drawLine] = useState(true)
  const [suggest, guide] = useState(true)
  const repeatTo = useRef<number | null>(null)
  const seekFrame = useRef<(target: number, playUntil?: number, preview?: boolean) => void>(() => {})
  useEffect(() => {
    setTeam(0)
    focus(undefined)
  }, [m.id, data.me, data.mate])
  useEffect(() => {
    repeatTo.current = null
    stop(false)
    guide(true)
    if (coaching) overlay(true)
  }, [tip?.time, coaching, moment])
  const team = pairs[pickedTeam] ? pickedTeam : 0
  const pair = pairs[team]
  const resume = useRef(false)
  const pendingRepeat = useRef<number | undefined>(undefined)
  const onScreen = useRef(active)
  // Statistics can cover an in-flight seek. Stop both the current video and
  // any pending automatic replay, without losing the paused frame or settings.
  useLayoutEffect(() => {
    onScreen.current = active
    if (active) return
    resume.current = false
    pendingRepeat.current = undefined
    repeatTo.current = null
    ref.current?.pause()
  }, [active])
  const only = Number.isInteger(index)
  const from =
      full || !only
        ? 0
        : coaching && !practice
          ? Math.max(0, data.rallies[index - 1]?.end ?? 0, Math.min(r.start, tip.time - 1.85))
          : r.start,
    to = full || !only ? m.duration : r.end
  const base = "/matches/" + m.id
  const [backup, access] = useState<Ticket | undefined>(() => {
    const t = mediaTickets.get(data.shuttle)
    return t && t.expires > Date.now() / 1000 + 10 ? t : undefined
  })
  const src = example ? "/doubles.mp4" : (backup?.url ?? "/api" + base + "/video")
  const restore = useRef<number | null>(null),
    fetching = useRef(false),
    lastPosition = useRef(-1),
    running = useRef(false)
  const [reconnecting, connecting] = useState(false)
  const retry = useRef<HTMLButtonElement>(null)
  const focusPlay = useRef(false)
  useLayoutEffect(() => {
    if (error || !focusPlay.current) return
    focusPlay.current = false
    ref.current?.closest(".playback")?.querySelector<HTMLButtonElement>(".startPlay")?.focus()
  }, [error])
  function playable() {
    if (example && error) {
      connecting(false)
      focusPlay.current = retry.current === document.activeElement
    }
    fail("")
  }
  async function recover(force = false) {
    if (fetching.current) return
    if (example) {
      // Keep the readable advice and the focused retry button until the
      // decoder can actually play. A second failure should change neither.
      connecting(force)
      resume.current = false
      if (force) ref.current?.load()
      else fail("Видео не загрузилось.")
      return
    }
    // Some native media stacks fetch byte ranges without the browser's cookie.
    // Obtain a scoped capability on failure only. Never persist it in storage.
    if (!force && backup && Date.now() / 1000 < backup.expires - 10) {
      fail("Не удалось воспроизвести запись.")
      return
    }
    fetching.current = true
    connecting(true)
    fail("")
    const v = ref.current
    const savedTime = v?.currentTime || lastPosition.current
    const wasPlaying = running.current
    try {
      const grant = await api<Ticket>(base + "/playback", "POST")
      if (!ref.current) return
      mediaTickets.set(data.shuttle, grant)
      restore.current = savedTime >= from && savedTime < to ? savedTime : null
      resume.current = wasPlaying && onScreen.current
      if (grant.url === src) ref.current.load()
      else access(grant)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      fetching.current = false
      connecting(false)
    }
  }
  useEffect(() => {
    const v = ref.current!
    tick(-1)
    setUntouched(!moment?.play)
    if (moment?.play && !full && onScreen.current) resume.current = true
    let slowed = false
    const natural = () => {
      if (slowed) {
        slowed = false
        v.playbackRate = v.defaultPlaybackRate || 1
      }
    }
    let initialCue: number | null = null
    let seekOrigin = -1
    let retrySeek: number | undefined
    let retries = 0
    function reset(event?: Event) {
      measure(v.videoWidth / v.videoHeight)
      // A phone can defer metadata until the user's first tap. Keep that
      // explicit play request when the first frame arrives.
      if (!event || resume.current) v.pause()
      const at = moment?.t
      const cue =
        restore.current ??
        (at !== undefined && at >= from && at < to
          ? Math.min(at + 0.004, to - 0.0001)
          : from)
      if ((!full || restore.current !== null) && Math.abs(v.currentTime - cue) > 0.0001) {
        seekOrigin = v.currentTime
        initialCue = cue
        v.currentTime = cue
      }
      restore.current = null
      moveClock(v.currentTime)
      lastPosition.current = v.currentTime
      if (!v.seeking && v.readyState >= 2) tick(v.currentTime)
      if (resume.current && onScreen.current) {
        resume.current = false
        v.play().catch(() => {})
      }
    }
    if (v.readyState) reset()
    v.addEventListener("loadedmetadata", reset)
    let previewing = false
    const play = () => {
      if (!onScreen.current) return v.pause()
      previewing = false
      if (v.currentTime >= to - 0.02 || v.currentTime < from - 0.001) v.currentTime = from
      stop(false)
      if (stopAt !== undefined && v.currentTime < stopAt - 0.026) {
        repeatTo.current = stopAt
        guide(true)
      }
    }
    const display = presentationClock()
    const seeking = () => {
      if (previewing) return
      display.reset()
      const near = Math.abs(lastPosition.current - v.currentTime) < 0.2
      if (!v.error) lastPosition.current = v.currentTime
      moveClock(v.currentTime)
      // Keep the previous markings on the still-visible paused frame during
      // fine scrubbing. A long seek must not carry them into a different rally.
      if (!near || !v.paused || v.currentTime < from || v.currentTime >= to) tick(-1)
    }
    let frame = 0,
      stale = false
    function update(t: number) {
      if (stale || previewing) return
      if (
        repeatTo.current !== null &&
        !v.paused &&
        v.currentTime >= repeatTo.current - 0.58 &&
        !slowed &&
        v.playbackRate > 0.5
      ) {
        slowed = true
        v.playbackRate = practice ? 0.25 : 0.5
      }
      if (repeatTo.current !== null && v.currentTime >= repeatTo.current && !v.paused) {
        const stop = repeatTo.current
        repeatTo.current = null
        natural()
        seekFrame.current(stop)
        return
      }
      if (v.currentTime >= to && !v.paused && !document.hidden) {
        v.pause()
        natural()
        if (!full && only) {
          seekFrame.current(Math.max(from, to - 1 / 60))
          return
        }
      }
      lastPosition.current = t
      if (v.paused) {
        natural()
        stop(stopAt !== undefined && Math.abs(v.currentTime - stopAt) < 0.023)
      }
      tick(t)
    }
    // Sample the media clock on display frames. Bound it to the most recently
    // decoded frame so buffered/stalled playback cannot run away from the film.
    let decoded = -1,
      videoFrame = 0
    function draw(_: number, meta: VideoFrameCallbackMetadata) {
      if (stale) return
      if (!v.seeking && Math.abs(v.currentTime - meta.mediaTime) < 0.15) decoded = meta.mediaTime
      videoFrame = v.requestVideoFrameCallback(draw)
    }
    const fallback = () => {
      if (!v.seeking) update(v.currentTime)
    }
    // WebKit can acknowledge a penultimate seek, then advance the paused
    // media clock with only timeupdate. Keep the rail and the court on
    // that final clock without changing a pending cue or resuming playback.
    const pausedFrame = () => {
      if (!v.paused || v.seeking || v.ended || v.error || v.readyState < 2) return
      if (initialCue === null || Math.abs(v.currentTime - initialCue) < 0.001) update(v.currentTime)
    }
    const seeked = () => {
      if (v.seeking || stale) return
      const cue = initialCue
      // WebKit can acknowledge a seek at the old timestamp. Confirm the
      // destination before starting a repeat. Only retry a stale acknowledgement
      // at the original position. A different timestamp is a newer seek.
      const missed = cue !== null && Math.abs(v.currentTime - cue) > 0.045
      if (missed && Math.abs(v.currentTime - seekOrigin) > 0.045) pendingRepeat.current = undefined
      if (
        missed &&
        cue !== null &&
        v.paused &&
        Math.abs(v.currentTime - seekOrigin) <= 0.045 &&
        retries < 1
      ) {
        retries++
        clearTimeout(retrySeek)
        retrySeek = window.setTimeout(() => {
          if (stale || !v.paused || v.seeking || initialCue !== cue) return
          // During a fast drag WebKit can acknowledge the previous seek and
          // then report the requested time without another seeked event.
          // Reconcile the paused frame even when no retry is needed.
          if (Math.abs(v.currentTime - seekOrigin) <= 0.045) v.currentTime = cue
          else seeked()
        }, 40)
        return
      }
      initialCue = null
      decoded = -1
      fallback()
      if (pendingRepeat.current !== undefined) {
        const stop = pendingRepeat.current
        pendingRepeat.current = undefined
        repeatTo.current = stop
        v.play().catch(() => {
          if (!stale && repeatTo.current === stop) seekFrame.current(stop)
        })
      }
    }
    seekFrame.current = (target, until, preview = false) => {
      clearTimeout(retrySeek)
      v.pause()
      natural()
      repeatTo.current = null
      retries = 0
      pendingRepeat.current = until
      // The court covers the movie while dragging. Preview each observation
      // directly and seek the decoder only once when the pointer is released.
      // Rapid overlapping seeks can leave WebKit displaying an older frame.
      previewing = preview
      if (preview) {
        initialCue = null
        lastPosition.current = target
        tick(target)
        return
      }
      seekOrigin = v.currentTime
      initialCue = Math.max(from, Math.min(to - 0.001, target))
      if (!v.seeking && Math.abs(v.currentTime - initialCue) < 0.001) seeked()
      else v.currentTime = initialCue
    }
    const hide = () => {
      moveClock(v.currentTime)
      tick(-1)
    }
    const leaving = () => {
      if (document.hidden && !full && !v.paused) v.pause()
    }
    document.addEventListener("visibilitychange", leaving)
    const can = typeof v.requestVideoFrameCallback === "function"
    const animate = (now: number) => {
      if (stale || v.paused) return
      if (!v.seeking && v.readyState >= 3) {
        const observed = v.currentTime
        const smooth = display.sample(observed, now, v.playbackRate, decoded)
        update(observed < to ? Math.min(to - 0.0001, smooth) : observed)
      } else display.reset()
      if (!v.paused) frame = requestAnimationFrame(animate)
    }
    const start = () => {
      display.reset()
      decoded = -1
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(animate)
    }
    if (can) videoFrame = v.requestVideoFrameCallback(draw)
    v.addEventListener("play", start)
    start()
    v.addEventListener("seeked", seeked)
    v.addEventListener("timeupdate", pausedFrame)
    v.addEventListener("loadeddata", fallback)
    v.addEventListener("pause", fallback)
    v.addEventListener("seeking", seeking)
    v.addEventListener("play", play)
    v.addEventListener("ended", hide)
    return () => {
      stale = true
      pendingRepeat.current = undefined
      natural()
      v.pause()
      seekFrame.current = () => {}
      if (can) v.cancelVideoFrameCallback(videoFrame)
      v.removeEventListener("play", start)
      cancelAnimationFrame(frame)
      v.removeEventListener("loadedmetadata", reset)
      v.removeEventListener("seeked", seeked)
      v.removeEventListener("timeupdate", pausedFrame)
      clearTimeout(retrySeek)
      v.removeEventListener("loadeddata", fallback)
      v.removeEventListener("pause", fallback)
      v.removeEventListener("seeking", seeking)
      v.removeEventListener("play", play)
      v.removeEventListener("ended", hide)
      document.removeEventListener("visibilitychange", leaving)
    }
  }, [from, to, src, full, only, moment, stopAt, practice])
  useEffect(() => watch(false), [index])
  const clock = time < 0 ? (position ?? from) : time
  useEffect(() => onFrame?.(time), [time, onFrame])
  const interval = full || !only ? data.rallies.find((row) => clock >= row.start && clock < row.end) : r
  const flight = show && interval ? flightAt(path, time, interval) : undefined
  // A coached replay can start before the serve. Keep the live players in
  // view without letting waiting time contribute to rally extrema or zones.
  const live = useMemo(() => {
    if (!interval || full || !only || practice) return interval
    const start = Math.max(0, data.rallies[index - 1]?.end ?? 0, from - 0.16)
    return start < interval.start ? { start, end: interval.end } : interval
  }, [interval, full, only, practice, data.rallies, index, from])
  // A camera sample can straddle the last video frame. Permit the
  // adjacent observation for display only, never for pair statistics.
  // A warm-up or a manually emptied report can still contain tracked feet.
  // Show observations there without inventing a rally or any pair statistics.
  const displayWindow =
    !only && !data.rallies.length && !practice
      ? r
      : live && only && !full && !practice
        ? { start: live.start, end: Math.min(live.end + 0.16, data.rallies[index + 1]?.start ?? Infinity) }
        : live
  const current = displayWindow ? visibleFeet(tracks, time, displayWindow) : []
  const a = pair && current.find(({ foot }) => foot[1] === pair[0])
  const b = pair && current.find(({ foot }) => foot[1] === pair[1])
  const liveSamples = useMemo(
    () => (live && pair ? pairSamples(data.players, pair, live) : []),
    [data.players, pair, live],
  )
  const samples = useMemo(
    () => (interval && interval !== live ? liveSamples.filter(([t]) => t >= interval.start) : liveSamples),
    [liveSamples, interval, live],
  )
  const gap =
    live && a && b && a.opacity > 0.85 && b.opacity > 0.85 ? distanceAt(liveSamples, time, live) : null
  const link = a && b && gap !== null ? { a, b, meters: gap } : undefined
  const frames = data.projections
  const present = frames && time >= 0 ? frames[lower(frames, time + 0.00005) - 1] : undefined
  const patch =
    !full &&
    show &&
    moment?.zone !== undefined &&
    present &&
    present[0] >= from &&
    time - present[0] < 0.16 &&
    time < to
      ? zonePolygon(present, moment.zone)
      : []
  const tipTimes = useMemo(
    () => (full ? tips?.map((t) => t.time) : tip ? [tip.time] : undefined),
    [tip, tips, full],
  )
  const shownTip =
    show && coaching && suggest && stopped && Math.abs(time - tip.time) < 0.035 ? tip : undefined
  function seekTo(t: number) {
    setUntouched(false)
    seekFrame.current(t)
  }
  const jump = (t: number) => seekTo(t + 0.004)
  function revealFilm() {
    if (!review) return
    const screen = ref.current?.closest(".screen")
    if (!screen) return
    const rect = screen.getBoundingClientRect()
    // The sample has a sticky masthead. A private match has a bottom
    // navigation bar on phones. Neither should obscure the replay.
    const top = parseFloat(getComputedStyle(screen).scrollMarginBlockStart)
    const bottom = !example && matchMedia("(max-width: 900px)").matches ? 70 : 0
    if (rect.top >= top - 1 && rect.bottom < window.innerHeight - bottom) return
    screen.scrollIntoView({
      block: "start",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  }
  const repeat = () => {
    if (!tip) return
    revealFilm()
    setSpatial(false)
    guide(true)
    overlay(true)
    setUntouched(false)
    seekFrame.current(Math.max(from, tip.time - 2.2), tip.time + 0.005)
  }
  const hits = useMemo(
    () => (only ? slice(data.events, r.start, r.end) : []),
    [only, data.events, r.start, r.end],
  )
  const mapped = useMemo(
    () => (full ? data.players : slice(data.players, r.start, r.end)).some(valid),
    [full, data.players, r.start, r.end],
  )
  const hasCourt = !compact && !practice && size > 0 && mapped && data.players.length > 0
  const scene = hasCourt && spatial
  const selected = highlight ?? pair?.[0] ?? data.me ?? 0
  const sampled = scene && displayWindow ? visibleFeet(tracks, time, displayWindow, "measurement") : []
  function selectPlayer(id: number) {
    focus(id)
    const group = pairs.findIndex((ids) => ids.includes(id))
    if (group !== -1) setTeam(group)
  }
  const viewport = data.viewports?.find(([start, end]) => clock >= start && clock < end)
  const wrists = practice && show && time >= 0 ? wristAt(practice, time) : undefined
  const activeRatio = ratio * (viewport?.[2] ?? 1)
  const portrait = activeRatio < 0.92
  const move = (step: number) => {
    resume.current = false
    go(step)
  }
  const showCue = !scene && untouched && !full && !moment && clock <= from + 0.12
  const setMarkers = (active: boolean) => {
    overlay(active)
    if (active && review) setUntouched(false)
  }
  function shareRally() {
    ref.current?.pause()
    share({ ...r })
  }
  const tools = !compact && (
    <div className="row tools">
      {scoreEditor}
      {!scene && (
        <label className="inline switch">
          <input type="checkbox" checked={show} onChange={(e) => setMarkers(e.target.checked)} />
          <Eye size={18} />
          <span>Метки</span>{show && !review && <Check size={14} strokeWidth={2.5} />}
        </label>
      )}
      {only && (
        <label className="inline switch">
          <input type="checkbox" checked={full} onChange={(e) => watch(e.target.checked)} />
          <Layers size={18} />
          <span>{practice ? "Вся запись" : "Весь матч"}</span>
        </label>
      )}
      {!example && only && (review ? (
        <Popover.Root key={index} open={menuOpen} onOpenChange={setMenuOpen}>
          <Popover.Trigger
            className="icon clipActions"
            aria-label="Действия с розыгрышем"
            title="Действия с розыгрышем"
            onClick={() => ref.current?.pause()}
          >
            <Ellipsis size={21} />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner align="end" sideOffset={6} collisionPadding={14} className="clipPosition">
              <Popover.Popup className="clipMenu" aria-label="Действия с розыгрышем">
                {edit && (
                  <Popover.Close onClick={edit} aria-label="Изменить">
                    <Scissors size={17} /> Изменить розыгрыш
                  </Popover.Close>
                )}
                <a aria-disabled={exporting} aria-busy={exporting} onClick={download} href={clipUrl(base, r)} download>
                  <Download size={17} /> {exporting ? "Готовим клип…" : "Скачать клип"}
                </a>
                <Popover.Close onClick={shareRally}>
                  <Share2 size={17} /> Поделиться
                </Popover.Close>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      ) : (
        <>
          {edit && (
            <button className="icon" aria-label="Изменить" title="Изменить розыгрыш" onClick={edit}>
              <Scissors size="1em" />
            </button>
          )}
          <a
            className="icon"
            title="Скачать клип"
            aria-label="Скачать клип"
            aria-busy={exporting}
            aria-disabled={exporting}
            onClick={download}
            href={clipUrl(base, r)}
            download
          >
            <Download size="1em" />
          </a>
          <button
            className="icon"
            title="Поделиться"
            aria-label="Поделиться"
            onClick={shareRally}
          >
            <Share2 size="1em" />
          </button>
        </>
      ))}
    </div>
  )
  const positions = !compact && size > 0 && mapped && (
    <CourtPanel
      spatial={scene}
      current={current}
      colors={colors}
      highlight={highlight}
      link={link}
      selected={full ? undefined : moment?.zone}
      names={names}
      pairs={pairs}
      team={team}
      samples={samples}
      seek={jump}
      switchTeam={() => {
        setTeam((team + 1) % pairs.length)
        focus(undefined)
      }}
      focus={focus}
      showLine={showLine}
      toggleLine={() => drawLine(!showLine)}
    />
  )
  const earlier = tip && "earlierReceive" in tip ? tip.earlierReceive : undefined
  const evidence = tip && (
    <>
      {bindShortWords(tip.fact)}
      {earlier !== undefined && compareReceive && (
        <>
          {" В "}
          <UnderlineLink
            className="accent"
            href={`#rally-${earlier + 1}`}
            aria-label={`Сравнить с розыгрышем №${earlier + 1}`}
            onClick={(event) => {
              if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              compareReceive(earlier)
            }}
          >
            розыгрыше №{earlier + 1}
          </UnderlineLink>{" "}
          вы шагнули назад раньше и выиграли очко.
        </>
      )}
    </>
  )
  const coachCard = coaching && tip && (
    <section className="coachAction" aria-label={practice ? "Совет к повтору" : "Совет к розыгрышу"}>
      <div className="coachHead">
        <small>
          <Lightbulb size={17} />
          {tip.positive ? "Что сработало" : "Что изменить"}
          {!review && <time>{stamp(tip.time)},{Math.floor(tip.time * 10) % 10}</time>}
        </small>
        <h3 tabIndex={example && error ? -1 : undefined}>{tip.title}</h3>
      </div>
      {review && <p>{bindShortWords(tip.action)}</p>}
      <div className="coachBtns">
        {stopped && (
          <button className="inline" onClick={repeat} aria-label="Повтор с подводкой">
            <RotateCcw size={17} />
            Повтор
          </button>
        )}
        {stopped ? (
          <button className="btn gold" onClick={() => {
            revealFilm()
            ref.current?.play().catch(() => {})
          }}>
            <Play size={16} fill="currentColor" />
            Досмотреть
          </button>
        ) : (
          <button className="btn gold" onClick={repeat}>
            <Play size={16} fill="currentColor" />
            {review ? "Показать момент" : "Смотреть совет"}
          </button>
        )}
      </div>
      {!review && <p><span>{evidence}</span> {bindShortWords(tip.action)}</p>}
      <div className="row spread">
        {review ? (
          <Collapsible.Root key={index} className="tipDetails">
            <Collapsible.Trigger className="inline">
              Упражнение <Plus aria-hidden size={16} />
            </Collapsible.Trigger>
            <Collapsible.Panel className="tipBody" ref={exerciseMount}
              onTransitionEnd={({ propertyName, currentTarget, target }) => {
                if (target === currentTarget && propertyName === "height") showExercise(currentTarget)
              }}>
              <p>{evidence}</p>
              <b><Dumbbell size={16} /> Как отработать</b>
              <p>{bindShortWords(tip.drill)}</p>
            </Collapsible.Panel>
          </Collapsible.Root>
        ) : (
          <details>
            <summary><Dumbbell size={16} /> На тренировке <Plus size={16} aria-hidden /></summary>
            <p>{bindShortWords(tip.drill)}</p>
          </details>
        )}
        {stopped && !scene && (
          <button
            className="inline guideToggle"
            aria-pressed={!!shownTip}
            onClick={() => {
              overlay(true)
              if (!shownTip) revealFilm()
              guide(!shownTip)
            }}
          >
            {shownTip ? "Скрыть подсказку" : "Показать подсказку"}
          </button>
        )}
      </div>
    </section>
  )
  return (
    <section
      className={
        "player" +
        (example && error ? " textOnly" : "") +
        (mapped && size > 0 && !compact ? " withCourt" : "") +
        (coaching ? " coaching" : "") +
        (compact ? " compactPlayer" : "")
      }
    >
      <div className="videoMain">
        <Playback
          actions={review ? tools : undefined}
          display={
            hasCourt && (
              <ToggleGroup
                {...keyboardNavigation}
                className="viewSwitch"
                aria-label="Вид повтора"
                value={[scene ? "court" : "video"]}
                onValueChange={([v]) => {
                  if (!v) return
                  if (v === "court") {
                    selectPlayer(selected)
                    setUntouched(false)
                  }
                  setSpatial(v === "court")
                }}
              >
                <Toggle value="video">
                  <Video size={16} /> Видео
                </Toggle>
                <Toggle value="court">
                  <Box size={16} /> 3D-корт
                </Toggle>
              </ToggleGroup>
            )
          }
          practice={!!practice}
          video={ref}
          silent={!!data.silent}
          index={index}
          time={clock}
          markers={scene ? undefined : show}
          toggleMarkers={() => setMarkers(!show)}
          from={from}
          to={to}
          hits={hits}
          rallies={full || !only ? data.rallies : undefined}
          move={move}
          pos={pos}
          count={count}
          tipTimes={tipTimes}
          showCue={showCue}
          onSeek={seekTo}
          preview={scene ? (t) => seekFrame.current(t, undefined, true) : undefined}
        >
          {(toggle, paused) => (
            <div
              className={"movie" + (viewport ? " letterbox" : "") + (portrait ? " portrait" : "")}
              style={
                {
                  width: "min(100%,calc(" + activeRatio + " * var(--max-film,76dvh)))",
                  aspectRatio: activeRatio,
                  "--active-ratio": activeRatio,
                } as React.CSSProperties
              }
            >
              <button
                type="button"
                className="screenAction"
                tabIndex={scene ? -1 : undefined}
                aria-hidden={scene || undefined}
                aria-label={paused ? "Воспроизвести запись" : "Приостановить запись"}
                onClick={toggle}
              >
                <video
                  ref={ref}
                  aria-label={practice ? "Запись тренировки" : "Запись матча"}
                  playsInline
                  poster={poster}
                  src={src}
                  preload={visible ? "metadata" : "none"}
                  onPlay={() => {
                    setUntouched(false)
                    running.current = true
                  }}
                  onPause={(e) => {
                    if (!e.currentTarget.error) running.current = false
                  }}
                  onError={() => recover()}
                  onCanPlay={playable}
                />
              </button>
              <div className="observations" style={{ aspectRatio: ratio }}>
                {show && !scene && (!review || !showCue) && (
                  <Observations
                    current={current}
                    colors={colors}
                    highlight={shownTip?.mode === "wrist" ? undefined : (shownTip?.player ?? highlight)}
                    link={showLine && !shownTip ? link : undefined}
                    tip={shownTip}
                    flight={flight}
                    patch={patch}
                    ratio={ratio}
                    activeWidth={viewport?.[2] ?? 1}
                  />
                )}
                {wrists && practice && !shownTip && <WristTrace frame={wrists} practice={practice} />}
              </div>
              {wrists && practice && <WristLevels frame={wrists} arm={practice.arm} />}
              {!scene && show && showLine && portrait && pair && !practice && interval && (
                <PortraitDistance
                  key={index + "-" + team + "-" + interval.start}
                  label={
                    team === 0 && data.me !== null
                      ? "Между вами"
                      : team === 1 && data.me !== null
                        ? "Соперники"
                        : "В паре"
                  }
                  link={link}
                  samples={samples}
                  paused={paused}
                  pause={() => ref.current?.pause()}
                  seek={jump}
                />
              )}
              {scene && (
                <LiveCourt
                  poseMemory={courtPose}
                  players={netPositions(sampled, names, colors, selected)}
                  selected={selected}
                  names={names}
                  colors={colors}
                  onSelect={selectPlayer}
                  onToggle={toggle}
                  connection={link && showLine ? [link.a.foot[1], link.b.foot[1]] : undefined}
                />
              )}
              {review && showCue && coaching && (
                <button type="button" className="lessonPeek" onClick={repeat}
                  aria-label={"Посмотреть момент. " + tip.title}>
                  <Lightbulb size={17} /> {tip.title}
                </button>
              )}
              {!scene && shownTip && (
                <div className="guideTag">
                  <Route size="1em" />
                  <span>{shownTip.title}</span>
                  {portrait && <small>{bindShortWords(shownTip.action)}</small>}
                </div>
              )}
            </div>
          )}
        </Playback>
        {!review && !portrait && coachCard}
        <div className="movieOptions">
          {reconnecting && <p role="status">Открываем запись…</p>}
          {error && (
            <p role="alert">
              {error}{" "}
              <button
                ref={retry}
                className="inline txt"
                aria-busy={example && reconnecting || undefined}
                onClick={() => recover(true)}
              >
                {example && reconnecting ? "Открываем запись…" : "Повторить"}
              </button>
            </p>
          )}
          {!review && tools}
          {(exporting || message) && (
            <small role="status" className="exportStatus">
              {exporting ? "Готовим клип…" : message}
            </small>
          )}
          {full && only && (
            <small>
              {practice ? "Клип для повтора" : "Клип и счет для отрезка"} № {index + 1} (
              {timeRange(r.start, r.end)}).
            </small>
          )}
          {!compact && show && size > 0 && !mapped && only && <small>Позиции игроков не видны</small>}
          {!compact && hits.length > 0 && !full && !coaching && (
            <details>
              <summary>
                Возможные удары <span className="metaCount">{hits.length}</span><Plus size={16} aria-hidden />
              </summary>
              <div className="row wrap">
                {hits.map(([s, id]) => (
                  <button className="pill" key={s} onClick={() => seekTo(s)}>
                    <time>
                      {stamp(s)},{Math.floor(s * 10) % 10}
                    </time>{" "}
                    {who(m, id)}
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
        {review && positions && (
          <details className="courtDetails" key={scene ? "spatial" : "video"}>
            <summary><MapIcon size={17} /> {pair ? "Позиции и дистанция" : "Позиции игроков"}<Plus size={16} aria-hidden /></summary>
            {positions}
          </details>
        )}
      </div>
      {review && coachCard}
      {!review && !compact && (
        <div className="studyPanel">
          {portrait && coachCard}
          {practice && (
            <WristCheckpoints practice={practice} index={index} time={clock} seek={jump} full={full} />
          )}
          {positions}
        </div>
      )}
      {sharing && (
        <Share base={base} r={sharing} index={index} shared={!!m.shared} close={() => share(null)} />
      )}
    </section>
  )
}
function TrimPreview({
  src,
  initial,
  duration,
  mark,
}: {
  src: string
  initial: number
  duration: number
  mark: (field: "start" | "end", time: number) => void
}) {
  const film = useRef<HTMLVideoElement>(null)
  const [time, tick] = useState(initial)
  const [available, set] = useState(false)
  const [failed, fail] = useState(false)
  const jump = useRef(initial)
  const observe = () => {
    const v = film.current!
    if (!v.seeking && v.readyState >= 2) {
      tick(v.currentTime)
      set(true)
    }
  }
  const cue = (s: number) => {
    const v = film.current!
    v.pause()
    v.currentTime = Math.max(0, Math.min(s, duration))
  }
  const place = (field: "start" | "end") => {
    const v = film.current!
    v.pause()
    mark(field, Math.min(duration, +v.currentTime.toFixed(3)))
  }
  if (failed) return <small>Видео не открылось. Укажите начало и конец в секундах.</small>
  return (
    <div className="trimPreview">
      <video
        src={src}
        ref={film}
        aria-label="Предпросмотр розыгрыша"
        controls
        playsInline
        muted
        preload="metadata"
        onLoadedMetadata={() => cue(initial)}
        onSeeking={() => set(false)}
        onSeeked={() => {
          const target = jump.current
          jump.current = 0
          if (target > 0.08 && film.current!.currentTime < 0.05) {
            cue(target)
            return
          }
          observe()
        }}
        onTimeUpdate={observe}
        onLoadedData={observe}
        onError={() => fail(true)}
      />
      <div className="trimActions">
        <button type="button" className="pill" disabled={!available} onClick={() => place("start")}>
          Отсюда
        </button>
        <button
          type="button"
          aria-label="Назад на 0,1 секунды"
          disabled={!available || time <= 0}
          onClick={() => cue(time - 0.1)}
        >
          <Minus size={17} />
        </button>
        <output aria-live="off">
          {stamp(time)},{Math.floor(time * 10) % 10}
        </output>
        <button
          type="button"
          aria-label="Вперед на 0,1 секунды"
          disabled={!available || time >= duration}
          onClick={() => cue(time + 0.1)}
        >
          <Plus size={17} />
        </button>
        <button type="button" className="pill" disabled={!available} onClick={() => place("end")}>
          Досюда
        </button>
      </div>
    </div>
  )
}
export function Edit({
  events,
  identified,
  doubles,
  src,
  r,
  save,
  remove,
  close,
  duration,
  add,
}: {
  events: ReportData["events"]
  identified: boolean
  doubles: boolean
  src: string
  r: Rally
  save: (r: Rally) => Promise<void>
  remove: () => Promise<void>
  close: () => void
  duration: number
  add: boolean
}) {
  const [confirmRemoval, ask] = useState(false)
  const [row, change] = useState(r),
    [error, fail] = useState(""),
    [busy, wait] = useState(false)
  const patch = (p: Partial<Rally>) => change({ ...row, ...p, ...("hits" in p ? { autoHits: false } : {}) })
  const found = hitCount(events, row, r)
  async function run(del = false) {
    if (
      !del &&
      (!(Number.isFinite(row.start) && Number.isFinite(row.end) && row.start >= 0 && row.end > row.start) ||
        row.end > duration + 0.001)
    ) {
      fail("Укажите начало и конец внутри записи.")
      return
    }
    if (del && !confirmRemoval) {
      ask(true)
      return
    }
    wait(true)
    try {
      await (del ? remove() : save(row))
      close()
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <Modal close={close}>
      <h2 id="modal-heading">{add ? "Добавить розыгрыш" : "Изменить розыгрыш"}</h2>
      <TrimPreview
        src={src}
        initial={r.start}
        duration={duration}
        mark={(field, value) => {
          fail("")
          patch({ [field]: value })
        }}
      />
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          run()
        }}
      >
        <div className="cols trimFields">
          {(["start", "end", "hits", "game"] as const).map((field, i) => (
            <label key={field}>
              {["Начало, с", "Конец, с", "Ударов", "Гейм"][i]}
              <input
                type="number"
                step={i < 2 ? "any" : 1}
                min={i === 3 ? 1 : 0}
                max={i < 2 ? duration + 0.001 : 999}
                required={field !== "hits"}
                value={(field === "hits" && row.autoHits ? found : row[field]) ?? ""}
                onChange={(e) => patch({ [field]: e.target.value === "" ? null : +e.target.value })}
              />
            </label>
          ))}
        </div>
        <label className="inline">
          <input
            type="checkbox"
            checked={!!row.autoHits}
            onChange={(e) => change({ ...row, autoHits: e.target.checked, hits: found })}
          />
          Считать удары по границам отрезка
        </label>
        <div className="cols">
          <label>
            Исход
            <select
              value={String(row.win)}
              onChange={(e) => patch({ win: e.target.value === "null" ? null : e.target.value === "true" })}
            >
              <option value="null">Не отмечен</option>
              <option value="true">Выиграли</option>
              <option value="false">Проиграли</option>
            </select>
          </label>
          <label>
            Подача
            <select
              value={
                row.serve && identified && row.mine
                  ? "me"
                  : row.serve && identified && doubles && row.mine === false
                    ? "mate"
                    : String(row.serve)
              }
              onChange={(e) =>
                patch({
                  mine:
                    e.target.value === "me"
                      ? true
                      : e.target.value === "mate" || e.target.value === "false"
                        ? false
                        : null,
                  serve: e.target.value === "null" ? null : e.target.value !== "false",
                })
              }
            >
              <option value="null">Не отмечена</option>
              {identified && <option value="me">Я</option>}
              {identified && doubles && <option value="mate">Напарник</option>}
              <option value="true">Наша сторона</option>
              <option value="false">Соперник</option>
            </select>
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className="btn gold">
          Сохранить
        </button>
        {!add &&
          (confirmRemoval ? (
            <div className="stack enter">
              <p role="status">Удалить розыгрыш из разбора? Запись останется.</p>
              <div className="row spread">
                <button type="button" className="btn" onClick={() => ask(false)}>
                  Оставить
                </button>
                <button type="button" className="btn danger" disabled={busy} onClick={() => run(true)}>
                  Удалить розыгрыш
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="danger" disabled={busy} onClick={() => run(true)}>
              Удалить отрезок
            </button>
          ))}
      </form>
    </Modal>
  )
}
