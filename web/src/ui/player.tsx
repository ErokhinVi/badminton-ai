"use client"
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react"
import {
  DownloadSimple,
  Scissors,
  ShareNetwork,
  Check,
  Eye,
  Stack,
  CaretLeft,
  CaretRight,
} from "@phosphor-icons/react/ssr"
import { zonePolygon } from "@/data/geometry"
import { Game, ReportData, Rally, stamp, timeRange, slice, trail, lower } from "@/data/game"
import { Modal } from "./common"
import { clipFailure, clipUrl, makeClip, MAX_BUFFER_SECONDS, saveClip, Share } from "./clip"
import { MiniCourt, playerColors } from "./court"
import { api } from "@/data/api"
import { Playback } from "./playback"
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
type Ticket = { url: string; expires: number }
const mediaTickets = new WeakMap<ReportData["shuttle"], Ticket>()
export function Player({
  m,
  r,
  index,
  pos,
  count,
  go,
  moment,
  continuous,
  chain,
  example,
  edit,
}: {
  m: Game
  r: Rally
  index: number
  pos: number
  count: number
  go: (step: number) => void
  moment?: { t: number; zone?: number }
  continuous: boolean
  chain: (value: boolean) => void
  example: boolean
  edit: () => void
}) {
  const data = m.report!,
    ref = useRef<HTMLVideoElement>(null)
  const [time, tick] = useState(-1),
    [show, overlay] = useState(true),
    [sharing, share] = useState<Rally | null>(null),
    [error, fail] = useState("")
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
    ref.current?.pause()
    if (exportRequest.current) {
      e.preventDefault()
      return
    }
    // Avoid holding long user-defined excerpts in mobile memory.
    if (r.end - r.start > MAX_BUFFER_SECONDS) {
      tell("Готовим длинный клип. Браузер начнет загрузку, когда файл будет готов.")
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
  const [position, moveClock] = useState<number>()
  const [ratio, measure] = useState(16 / 9),
    [full, watch] = useState(false)
  const [visible, load] = useState(!example)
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
  const colors = playerColors(data.me, data.mate, m.config!.players.length)
  const resume = useRef(false)
  const next = useRef<null | (() => void)>(null)
  next.current = !full && continuous && pos >= 0 && pos < count - 1 ? () => go(1) : null
  const only = Number.isInteger(index)
  const from = full || !only ? 0 : r.start,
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
  async function recover(force = false) {
    if (fetching.current) return
    if (example) {
      if (force) {
        fail("")
        ref.current?.load()
      } else fail("Не удалось открыть пример.")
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
      resume.current = wasPlaying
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
    let initialCue: number | null = null
    let retrySeek: number | undefined
    function reset(event?: Event) {
      measure(v.videoWidth / v.videoHeight)
      // A phone can defer metadata until the user's first tap. Keep that
      // explicit play request when the first frame arrives.
      if (!event || resume.current) v.pause()
      const cue =
        restore.current ??
        (moment && moment.t >= from && moment.t < to ? Math.min(moment.t + 0.004, to - 0.0001) : from)
      if ((!full || restore.current !== null) && Math.abs(v.currentTime - cue) > 0.0001) {
        initialCue = cue
        v.currentTime = cue
      }
      restore.current = null
      moveClock(v.currentTime)
      lastPosition.current = v.currentTime
      if (!v.seeking && v.readyState >= 2) tick(v.currentTime)
      if (resume.current) {
        resume.current = false
        v.play().catch(() => {})
      }
    }
    if (v.readyState) reset()
    v.addEventListener("loadedmetadata", reset)
    const play = () => {
      if (v.currentTime >= to - 0.02 || v.currentTime < from - 0.001) v.currentTime = from
    }
    const seeking = () => {
      if (!v.error) lastPosition.current = v.currentTime
      moveClock(v.currentTime)
      tick(-1)
    }
    let frame = 0,
      stale = false
    function update(t: number) {
      if (stale) return
      if (t >= to && !v.paused && !document.hidden) {
        v.pause()
        if (next.current) {
          resume.current = true
          next.current()
        }
      }
      lastPosition.current = t
      tick(t)
    }
    function draw(_: number, meta: VideoFrameCallbackMetadata) {
      if (stale) return
      if (!v.paused && !v.seeking && !v.ended && Math.abs(v.currentTime - meta.mediaTime) < 0.15)
        update(meta.mediaTime)
      frame = v.requestVideoFrameCallback(draw)
    }
    const fallback = () => {
      if (!v.seeking) update(v.currentTime)
    }
    const seeked = () => {
      // The Windows WebKit media backend can acknowledge a metadata-time
      // seek at t=0. Retry once after the first decoded frame, never loop.
      const cue = initialCue
      initialCue = null
      if (cue !== null && cue > 0.08 && v.paused && v.currentTime < 0.05) {
        retrySeek = window.setTimeout(() => {
          if (!stale && v.paused && !v.seeking && v.currentTime < 0.05) v.currentTime = cue
        }, 40)
        return
      }
      fallback()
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
    const animate = () => {
      if (!stale && !v.paused) {
        fallback()
        frame = requestAnimationFrame(animate)
      }
    }
    const start = () => {
      cancelAnimationFrame(frame)
      animate()
    }
    if (can) frame = v.requestVideoFrameCallback(draw)
    else {
      v.addEventListener("play", start)
      v.addEventListener("timeupdate", fallback)
      start()
    }
    v.addEventListener("seeked", seeked)
    v.addEventListener("loadeddata", fallback)
    v.addEventListener("pause", fallback)
    v.addEventListener("seeking", seeking)
    v.addEventListener("play", play)
    v.addEventListener("ended", hide)
    return () => {
      stale = true
      if (can) v.cancelVideoFrameCallback(frame)
      else {
        v.removeEventListener("play", start)
        cancelAnimationFrame(frame)
      }
      v.removeEventListener("loadedmetadata", reset)
      v.removeEventListener("timeupdate", fallback)
      v.removeEventListener("seeked", seeked)
      clearTimeout(retrySeek)
      v.removeEventListener("loadeddata", fallback)
      v.removeEventListener("pause", fallback)
      v.removeEventListener("seeking", seeking)
      v.removeEventListener("play", play)
      v.removeEventListener("ended", hide)
      document.removeEventListener("visibilitychange", leaving)
    }
  }, [from, to, src, full, moment])
  useEffect(() => watch(false), [index])
  const interval = full || !only ? data.rallies.find((row) => time >= row.start && time < row.end) : r
  const pts = show && interval ? trail(data.shuttle, time, interval.start, interval.end) : []
  const feet =
    !show || !interval || time < interval.start || time >= interval.end
      ? []
      : slice(data.players, Math.max(interval.start, time - 0.15), Math.min(interval.end, time + 0.001))
  const current = [...new Map(feet.map((p) => [p[1], p])).values()]
  const frames = data.projections
  const present = current.reduce((latest, p) => Math.max(latest, p[0]), -1)
  const floor = frames && present >= 0 ? frames[lower(frames, present)] : undefined
  const patch =
    !full && show && moment?.zone !== undefined && floor?.[0] === present
      ? zonePolygon(floor, moment.zone)
      : []
  const hits = useMemo(
    () => (only ? slice(data.events, r.start, r.end) : []),
    [only, data.events, r.start, r.end],
  )
  const active = useMemo(() => slice(data.shuttle, r.start, r.end).length, [data.shuttle, r.start, r.end])
  const mapped = useMemo(
    () => full || slice(data.players, r.start, r.end).some((p) => p[4] != null && p[5] != null),
    [full, data.players, r.start, r.end],
  )
  const clock = time < 0 ? (position ?? from) : time
  const viewport = data.viewports?.find(([start, end]) => clock >= start && clock < end)
  const narrow = viewport && viewport[2] < 0.7
  const move = (step: number) => {
    resume.current = !!ref.current && !ref.current.paused
    go(step)
  }
  return (
    <section className="player stack">
      <Playback
        video={ref}
        silent={!!data.silent}
        index={index}
        time={clock}
        markers={show}
        toggleMarkers={() => overlay(!show)}
        from={from}
        to={to}
        hits={hits}
        rallies={full || !only ? data.rallies : undefined}
        move={move}
        pos={pos}
        count={count}
        continuous={continuous}
        chain={chain}
      >
        <div
          className={narrow ? "movie letterbox" : "movie"}
          style={
            {
              width: "min(100%,calc(" + ratio + " * var(--max-film,76dvh)))",
              aspectRatio: ratio,
              "--source-ratio": ratio,
              "--active-ratio": ratio * (viewport?.[2] ?? 1),
            } as React.CSSProperties
          }
        >
          <video
            ref={ref}
            aria-label="Запись матча"
            tabIndex={0}
            playsInline
            src={src}
            preload={visible ? "metadata" : "none"}
            onPlay={() => {
              running.current = true
            }}
            onPause={(e) => {
              if (!e.currentTarget.error) running.current = false
            }}
            onError={() => recover()}
            onCanPlay={() => fail("")}
          />
          <div className="observations" style={{ aspectRatio: ratio }}>
            {show && (
              <svg
                aria-label="Наблюдения на текущем кадре"
                className="overlay"
                viewBox="0 0 1000 1000"
                preserveAspectRatio="none"
              >
                {!!patch.length && (
                  <polygon
                    className="floorZone"
                    vectorEffect="non-scaling-stroke"
                    fill="var(--pin)"
                    fillOpacity=".18"
                    stroke="var(--pin)"
                    strokeWidth="1.8"
                    points={patch.map(([x, y]) => x * 1000 + "," + y * 1000).join(" ")}
                  />
                )}
                {pts.length > 1 && (
                  <polyline
                    vectorEffect="non-scaling-stroke"
                    stroke="var(--pin)"
                    fill="none"
                    strokeWidth="2.5"
                    points={pts.map((p) => p[1] * 1000 + "," + p[2] * 1000).join(" ")}
                  />
                )}
              </svg>
            )}
            {pts.slice(-1).map((p) => (
              <span
                key="shuttle"
                className="ball"
                style={{ left: p[1] * 100 + "%", top: p[2] * 100 + "%" }}
              />
            ))}
            {show &&
              current.map((p) => (
                <span
                  key={p[1]}
                  className="foot"
                  style={{ left: p[2] * 100 + "%", top: p[3] * 100 + "%", background: colors[p[1]] }}
                />
              ))}
          </div>
        </div>
      </Playback>
      {reconnecting && <p role="status">Открываем запись…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button className="inline txt" onClick={() => recover(true)}>
            Повторить
          </button>
        </p>
      )}
      <div className="row spread tools">
        <label className="inline switch">
          <input type="checkbox" checked={show} onChange={(e) => overlay(e.target.checked)} />
          <Eye size={18} />
          Метки{show && <Check size={14} weight="bold" />}
        </label>
        {only && (
          <label className="inline switch">
            <input type="checkbox" checked={full} onChange={(e) => watch(e.target.checked)} />
            <Stack size={18} />
            Весь матч
          </label>
        )}
        {!example && only && (
          <>
            <button className="icon" aria-label="Изменить" title="Изменить розыгрыш" onClick={edit}>
              <Scissors />
            </button>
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
              <DownloadSimple />
            </a>
            <button
              className="icon"
              title="Поделиться"
              aria-label="Поделиться"
              onClick={() => {
                ref.current?.pause()
                share({ ...r })
              }}
            >
              <ShareNetwork />
            </button>
          </>
        )}
      </div>
      {(exporting || message) && (
        <small role="status" className="exportStatus">
          {exporting ? "Готовим клип…" : message}
        </small>
      )}
      {full && only && (
        <small>
          Выбран отрезок № {index + 1} · {timeRange(r.start, r.end)}. Клип и счет относятся к этому отрезку.
        </small>
      )}
      {show && m.config!.players.length > 0 && !mapped && only && (
        <small>На этом отрезке не удалось надежно определить позиции игроков.</small>
      )}
      {show && m.config!.players.length > 0 && mapped && (
        <div className="coordinates">
          <MiniCourt current={current} colors={colors} selected={full ? undefined : moment?.zone} />
          <div className="stack">
            <div className="row legend">
              {[
                data.me,
                data.mate,
                ...m.config!.players.map((_, i) => i).filter((i) => i !== data.me && i !== data.mate),
              ].map(
                (i) =>
                  i !== null && (
                    <span key={i}>
                      <i style={{ background: colors[i] }} />
                      {who(m, i)}
                    </span>
                  ),
              )}
            </div>
            <small>Слева дальняя сторона.{!active && only ? " В этом отрезке волан не виден." : ""}</small>
          </div>
        </div>
      )}
      {hits.length > 0 && !full && (
        <details>
          <summary>Предполагаемые удары · {hits.length}</summary>
          <div className="row wrap">
            {hits.map(([s, id]) => (
              <button
                className="pill"
                key={s}
                onClick={() => {
                  ref.current!.pause()
                  ref.current!.currentTime = s
                }}
              >
                {stamp(s)},{Math.floor(s * 10) % 10} · {who(m, id)}
              </button>
            ))}
          </div>
        </details>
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
  if (failed) return <small>Предпросмотр недоступен. Границы можно задать в секундах.</small>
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
          <CaretLeft size={18} />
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
          <CaretRight size={18} />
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
  src,
  r,
  save,
  remove,
  close,
  duration,
  add,
}: {
  events: ReportData["events"]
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
  const found = slice(events, row.start, row.end).length || null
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
              value={row.mine ? "me" : String(row.serve)}
              onChange={(e) =>
                patch({
                  mine: e.target.value === "me",
                  serve: e.target.value === "null" ? null : e.target.value !== "false",
                })
              }
            >
              <option value="null">Не отмечена</option>
              <option value="me">Я</option>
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
              <p role="status">Удалить розыгрыш из разбора ? Запись останется.</p>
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
