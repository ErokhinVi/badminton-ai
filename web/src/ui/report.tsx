"use client"
import { AnimatedBackground } from "@/components/ui/animated-background"
import { TransitionPanel } from "@/components/ui/transition-panel"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Plus,
  X,
  Funnel,
  Trophy,
  Info,
  PencilLine,
  Play,
  Expand,
  Shrink,
  Lightbulb,
  MapPinned,
} from "lucide-react"
import { Game, emptyRally, inPlay, suggestInterval, stamp, matchInfo, playingTime, Rally } from "@/data/game"
import { Modal } from "./common"
import { points } from "@/data/ru"
import { tactics } from "@/data/coaching"
import { teams, conflictingPartner } from "@/data/tracking"
import { api } from "@/data/api"
import { PracticeReport } from "./practice"
import { Stats, initialCourt } from "./stats"
import { Edit, Player, type Position } from "./player"
import { pointLabel } from "@/data/insights"
import { matchSelection } from "@/data/progress"
const sections = ["#example", "#stats"]
const exampleLinks = [...sections, "#analysis", "#advice", "#episode-2"]
type Selection = { ids: number[]; label: string; slug?: string; source?: "court" }

function ScoreEditor({
  row,
  disabled,
  team,
  save,
}: {
  row: Rally
  disabled: boolean
  team?: string
  save: (win: boolean | null) => void
}) {
  const point = team ? team : "Наше очко"
  const lost = team ? "Вторая сторона" : "Очко соперников"
  const estimate = row.estimate
  const corrected = estimate && estimate.win !== row.win
  const reasons = {
    repeat: ["Переигровка?", "Возможно, подачу повторили. Очко не засчитано."],
    gap: ["Без счёта", "В паузе могла быть еще одна подача. Счет не изменился."],
    server: ["Без счёта", "Неясно, кто подавал следующим. Счет не изменился."],
    cut: ["Обрыв записи", "В конце записи не видно, кому досталось очко."],
    last: ["Без счёта", "Не видно, кто взял очко и подавал следующим."],
  }
  const reason = !corrected && estimate?.withheld ? reasons[estimate.withheld] : undefined
  const verdict = row.win === null ? (reason?.[0] ?? "Без счёта") : row.win ? point : lost
  const sources = {
    service: "По следующей подаче",
    landing: "По приземлению волана",
    out: "Волан отскочил за боковой линией",
    board: "По смене счёта на табло",
    handoff: "По тому, кто взял волан перед подачей",
    formation: "По расстановке перед следующей подачей",
    finish: "По счету перед последним очком и концовке матча",
    review: "По разбору видео",
  }
  const detail = corrected
    ? "Исправлено вручную"
    : estimate?.source
      ? sources[estimate.source]
      : (reason?.[1] ?? "Исправить очко")
  return (
    <label className="pointEdit" aria-busy={disabled} title={detail}>
      <span>{disabled ? "Сохраняем" : verdict}</span>
      <PencilLine size={15} />
      <select
        aria-label="Исправить очко"
        aria-description={detail}
        disabled={disabled}
        value={String(row.win)}
        onChange={(e) => {
          const v = e.target.value
          save(v === "reset" ? (estimate?.win ?? null) : v === "null" ? null : v === "true")
        }}
      >
        <option value="true">{point}</option>
        <option value="false">{lost}</option>
        <option value="null">Не учитывать</option>
        {corrected && <option value="reset">Вернуть оценку</option>}
      </select>
    </label>
  )
}

type ReportProps = {
  m: Game
  example?: boolean
  pairSettings?: ReactNode
  actions?: ReactNode
  saved?: (g: Game) => void
}

export function Report(props: ReportProps) {
  const report = props.m.report!
  if (report.practice && !report.rallies.length)
    return <PracticeReport m={props.m} practice={report.practice} />
  return <RallyReport {...props} />
}

function RallyReport({ m, example = false, saved, pairSettings, actions }: ReportProps) {
  const data = m.report!,
    s = data.summary,
    rows = data.rallies
  const count = m.config?.players.length ?? 0
  const pair = useMemo(() => teams(data, count)[0], [data, count])
  const conflict = useMemo(() => !pair && conflictingPartner(data, count), [pair, data, count])
  const tips = useMemo(() => tactics(data, pair, count), [data, pair, count])
  const byIndex = useMemo(() => new Map(tips.map((t) => [t.index, t])), [tips])
  const [showScore, scoreVisible] = useState(false)
  const [visit, restart] = useState(0)
  const [adviceEntry, setAdviceEntry] = useState(false)
  const [tab, setTab] = useState(() =>
    typeof location !== "undefined" && location.hash === "#stats" ? 1 : 0,
  )
  const [filter, narrow] = useState(0),
    [id, pick] = useState(-1)
  const [selection, select] = useState<Selection | null>(null)
  const [editing, edit] = useState<{ add: boolean; r: Rally; src: string } | null>(null)
  const [pending, wait] = useState(false),
    [error, fail] = useState("")
  const [moment, seek] = useState<Position>()
  // A direct link to Stats only needs the map preview, not a second decoder.
  const [hasReplay, mountReplay] = useState(tab === 0)
  function show(index: number) {
    if (index === 0) mountReplay(true)
    setTab(index)
  }
  const [expanded, expand] = useState(false)
  const target = useRef<HTMLDivElement>(null),
    playlist = useRef<HTMLDivElement>(null)
  const [coached, limit] = useState(true)
  const [court, setCourt] = useState(initialCourt)
  const hasTips = !!tips.length
  const focused = coached && hasTips && !selection
  function set(i: number) {
    show(i)
    if (example) {
      if (location.hash !== sections[i]) history.replaceState(history.state, "", sections[i])
    } else if (i === 1 || location.hash === "#stats") {
      history.replaceState(history.state, "", i === 1 ? "#stats" : location.pathname + location.search)
    }
  }
  function reveal(film = false) {
    requestAnimationFrame(() => {
      const box = target.current
      if (!box) return
      const heading = example ? box.querySelector<HTMLElement>(".textOnly .coachHead h3") : null
      const screen = film && matchMedia("(max-width: 890px)").matches
        ? box.querySelector<HTMLElement>(".player:not(.textOnly) .screen") : null
      if (playlist.current?.contains(document.activeElement)) heading?.focus({ preventScroll: true })
      const destination = screen ?? box
      const rect = destination.getBoundingClientRect()
      const top = screen ? parseFloat(getComputedStyle(screen).scrollMarginBlockStart) : 0
      if (heading || rect.top < top - 1 || rect.top > window.innerHeight * .28 || (screen && rect.bottom > innerHeight - 80))
        destination.scrollIntoView({
          block: "start",
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        })
    })
  }
  useLayoutEffect(() => {
    if (!example) return
    let frame = 0
    const handle = (event?: HashChangeEvent) => {
      const hash = location.hash
      cancelAnimationFrame(frame)
      if (!exampleLinks.includes(hash)) return
      if (hash === "#stats") {
        show(1)
      } else {
        // A public link starts a fresh replay, even after switching to the whole match or 3D.
        // In-report selections use replaceState, so they keep their current playback and filters.
        if (event) restart((n) => n + 1)
        // Land on the existing coaching pause so Play continues through the end.
        const second = hash === "#episode-2" && rows[1]
        const cue = second ? byIndex.get(1) : undefined
        show(0)
        limit(!second || !!cue)
        select(null)
        narrow(0)
        pick(second ? 1 : -1)
        seek(cue ? { t: cue.time, play: false } : undefined)
      }
      setAdviceEntry(hash === "#episode-2")
      if (hash !== "#example")
        frame = requestAnimationFrame(() => target.current?.scrollIntoView({ block: "start" }))
    }
    handle()
    window.addEventListener("hashchange", handle)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("hashchange", handle)
    }
  }, [example, rows, byIndex])
  useEffect(() => {
    if (example) return
    select(null)
    seek(undefined)
    pick(-1)
    setCourt(initialCourt)
    narrow(0)
    limit(true)
  }, [example, data.me, data.mate])
  useEffect(() => {
    if (!example) return
    const panel = target.current
    return () => {
      // Player pauses on unmount. Release any outstanding media requests as well.
      if (!panel || panel.isConnected) return
      panel.querySelectorAll("video").forEach((video) => {
        video.removeAttribute("src")
        video.load()
      })
    }
  }, [example])
  useEffect(() => {
    if (example) return
    const handle = () => {
      if (location.hash === "#stats") {
        show(1)
        return
      }
      const selected = matchSelection(location.hash, data)
      if (selected) {
        select(selected)
        narrow(0)
        pick(selected.first ?? selected.ids.find((i) => byIndex.has(i)) ?? selected.ids[0])
        seek(undefined)
        show(0)
        return
      }
      const number = /^#rally-([1-9]\d{0,3})$/.exec(location.hash)
      if (!number) return
      const index = Number(number[1]) - 1
      if (!rows[index]) return
      show(0)
      limit(byIndex.has(index))
      select(null)
      narrow(0)
      pick(index)
      seek(undefined)
    }
    handle()
    window.addEventListener("hashchange", handle)
    return () => window.removeEventListener("hashchange", handle)
  }, [example, m.id, data.me, data.mate])
  const ids = selection?.ids ?? (focused ? tips.map((t) => t.index) : rows.map((_, i) => i))
  const visible = ids.filter((i) => {
    const r = rows[i]
    return (
      r &&
      [true, r.win === false, r.win === true, r.mine && r.serve, r.serve === false, r.win === null][filter]
    )
  })
  const current = visible.includes(id) ? id : visible[0]
  const tip = byIndex.get(current)
  const pos = visible.indexOf(current)
  const row = rows[current],
    playing = row || emptyRally(0, m.duration)
  const labels = ["Все исходы", "Проиграли", "Выиграли", "Моя подача", "На приёме", "Без счёта"]

  useEffect(() => {
    if (example || tab || current === undefined) return
    if (id === -1) return
    const hash = "#" + (selection?.slug ?? "rally") + "-" + (current + 1)
    if (location.hash !== hash) history.replaceState(history.state, "", hash)
  }, [example, tab, current, id, selection?.slug])
  function choose(i: number, lead = false) {
    if (!rows[i]) return
    const t = byIndex.get(i)
    const start = t
      ? Math.max(rows[i - 1]?.end ?? 0, 0, lead ? t.time - 2.2 : Math.min(rows[i].start, t.time - 1.85))
      : rows[i].start
    pick(i)
    seek({ t: start, play: true })
  }
  function reset(coach: boolean) {
    limit(coach)
    select(null)
    narrow(0)
    // Changing only the list must not restart the paused example.
    if (!adviceEntry || current !== id || (coach && !tip)) seek(undefined)
  }
  function backToCourt() {
    set(1)
    requestAnimationFrame(() => {
      const map = target.current?.querySelector<HTMLElement>(".courtExplore")
      if (!map) return
      map.focus({ preventScroll: true })
      map.scrollIntoView({
        block: "start",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      })
    })
  }
  function open(ids: number[], label: string, first?: number, at?: Position, source?: "court") {
    if (!ids.length) return
    if (tab === 1) restart(n => n + 1)
    select({ ids, label, source })
    narrow(0)
    const i = first !== undefined && ids.includes(first) ? first : ids[0]
    if (at) {
      pick(i)
      seek(at)
    } else choose(i, true)
    set(0)
    reveal(true)
  }
  function compareReceive(other: number) {
    if (!row || tip?.earlierReceive !== other || !byIndex.get(other)?.positive) return
    // Keep the original URL for Back, including a selection from the stats tab.
    if (!example) {
      if (!location.hash) history.replaceState(history.state, "", "#rally-" + (current + 1))
      history.pushState(history.state, "", "#rally-" + (other + 1))
    }
    open([current, other], "Сравнение приёма", other)
  }
  useLayoutEffect(() => {
    if (tab !== 0) return
    const list = playlist.current
    const active = list?.querySelector<HTMLElement>("[aria-pressed=true]")
    if (!list || !active) return
    const recenter = (smooth: boolean) => {
      const x = active.offsetLeft - list.scrollLeft,
        y = active.offsetTop - list.scrollTop
      const vertical = expanded || list.scrollHeight > list.clientHeight + 10
      const behavior =
        smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant"
      if (vertical && (y < 0 || y + active.offsetHeight > list.clientHeight))
        list.scrollTo({ top: active.offsetTop - (list.clientHeight - active.offsetHeight) / 2, behavior })
      if (!vertical && (x < 0 || x + active.offsetWidth > list.clientWidth))
        list.scrollTo({ left: active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2, behavior })
    }
    recenter(!!moment?.play)
    // The playlist changes from a vertical rail to a horizontal strip.
    // Re-evaluate the selected row even if the rally did not change.
    const size = () => list.clientWidth + "/" + list.clientHeight
    let previous = size()
    const observer = new ResizeObserver(() => {
      if (size() === previous) return
      previous = size()
      recenter(false)
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [current, filter, selection, tab, expanded, focused, moment?.play])
  function beginEdit(add: boolean) {
    const movie = target.current?.querySelector("video")
    movie?.pause()
    const candidate = add ? suggestInterval(rows, m.duration, movie?.currentTime ?? 0) : row
    if (!candidate) {
      fail("Между розыгрышами нет паузы. Сначала сократите соседний розыгрыш.")
      return
    }
    fail("")
    edit({ add, r: candidate, src: movie?.currentSrc || movie?.src || "/api/matches/" + m.id + "/video" })
  }
  async function replace(next: Rally[], at: number, outcomeOnly = false) {
    wait(true)
    fail("")
    try {
      const result = await api<Game>("/matches/" + m.id + "/rallies?compact=true", "PATCH", {
        rallies: next,
        revision: data.revision,
      })
      result.report = { ...data, ...result.report }
      saved?.(result)
      if (outcomeOnly) {
        pick(current)
        if (focused || filter || selection) reset(false)
        return
      }
      reset(false)
      pick(Math.max(0, at))
    } finally {
      wait(false)
    }
  }
  async function save(r: Rally) {
    const next = editing?.add ? [...rows, r] : rows.map((v, i) => (i === current ? r : v))
    next.sort((a, b) => a.start - b.start)
    if (next.some((row, i) => i > 0 && row.start < next[i - 1].end))
      throw new Error("Отрезок заходит на соседний розыгрыш. Сдвиньте начало или конец.")
    await replace(next, next.indexOf(r), editing === null)
  }
  const scores: string[] = []
  const games = new Map<number, [number, number]>()
  for (const r of rows) {
    const value = games.get(r.game) ?? [0, 0]
    if (r.win !== null) value[r.win ? 0 : 1]++
    scores.push(value.join(":"))
    games.set(r.game, value)
  }
  const seconds = s.seconds ?? rows.map(inPlay).reduce((total, row) => total + row.end - row.start, 0)
  const estimated =
    !!s.estimated || rows.some((r) => r.estimate && r.win !== null && r.estimate.win === r.win)
  const team =
    data.me !== null
      ? "Мы"
      : data.scoreTeam?.length
        ? (data.scoreTeam.length === 1 ? "Игрок " : "Игроки ") +
          data.scoreTeam.map((id) => id + 1).join(" и ")
        : "Первая сторона"
  const outcome = s.result === "won" ? "Победа" : s.result === "lost" ? "Поражение" : null
  return (
    <div className="report review matchReview stack">
      <div className="tabTarget" ref={target} id={example ? "analysis" : undefined} data-advice-entry={adviceEntry || undefined}>
        {example && (
          <>
            <span className="jumpAnchor" id="stats" />
            <span className="jumpAnchor" id="advice" />
          </>
        )}
        <header className="reviewHead">
          {example ? <h2>{m.title} <span className="demoLabel">Пример</span></h2> : <h1>{m.title}</h1>}
          <div className="tabs" role="group" aria-label="Раздел разбора">
            <AnimatedBackground value={String(tab)} className="tabThumb">
              {["Розыгрыши", "Статистика"].map((label, i) => (
                <button data-id={String(i)} aria-pressed={i === tab} key={i} onClick={() => {
                  set(i)
                  if (matchMedia("(max-width:890px)").matches) reveal()
                }}>
                  {label}
                </button>
              ))}
            </AnimatedBackground>
          </div>
          <div className="reviewActions">
            <button type="button" className="inline scoreOpen" aria-haspopup="dialog" onClick={() => {
              target.current?.querySelectorAll("video").forEach((video) => video.pause())
              scoreVisible(true)
            }}>
              {s.labelled ? <Trophy size={17} /> : <Info size={17} />}
              {s.labelled ? "Счет" : "О матче"}
            </button>
            {actions}
          </div>
        </header>
        {showScore && (
          <Modal close={() => scoreVisible(false)}>
            <h2 id="modal-heading">{example ? "Очки в отрывке" : s.labelled ? "Счет матча" : "О матче"}</h2>
            <div className="scoreSheet stack">
              <small>{example ? "EuroGames в Берне, 2023" : matchInfo(m)}</small>
              {s.labelled > 0 && (
                <section className="gameScore" aria-label={example ? "Очки в отрывке" : "Счет матча"}>
                  {outcome && data.me !== null && (
                    <h3>{outcome}{s.games && <span> {s.games.join(":")}</span>}</h3>
                  )}
                  <div className="scoreGames">
                    {s.scores.map((g) => (
                      <button key={g.game} className="score" onClick={() => {
                        scoreVisible(false)
                        open(rows.flatMap((r, i) => (r.game === g.game ? [i] : [])),
                          example ? "Розыгрыши в отрывке" : "Гейм " + g.game)
                      }}>
                        <span><Play size={15} fill="currentColor" />{example ? "Отрывок" : "Гейм " + g.game}</span>
                        <strong>{g.score.join(":")}</strong>
                      </button>
                    ))}
                  </div>
                  <small>
                    {data.me === null ? team + " слева." : "Ваши очки слева."}{" "}
                    {s.labelled !== rows.length
                      ? "Учтено " + s.labelled + " из " + rows.length + " розыгрышей."
                      : estimated ? "Счет по видео может быть неточным." : ""}
                  </small>
                </section>
              )}
              {rows.length > 0 && <p>Игровое время {playingTime(seconds)}</p>}
            </div>
          </Modal>
        )}
        {conflict && (
          <div className="pairWarning" role="status">
            <span>
              Игроки № {data.me! + 1} и № {data.mate! + 1} по разные стороны сетки. Проверьте пару.
            </span>
            {pairSettings}
          </div>
        )}
        {hasReplay && (
          <TransitionPanel activeIndex={0} className="reportPane" hidden={tab !== 0}>
            <div className="stack" key="video">
              <div className="replay">
                <div className="stack">
                  <Player
                    key={visit}
                    m={m}
                    r={playing}
                    index={current}
                    go={(offset) => choose(visible[pos + offset])}
                    count={visible.length}
                    pos={pos}
                    moment={moment}
                    active={tab === 0}
                    tip={tip}
                    compareReceive={compareReceive}
                    tips={tips}
                    example={example}
                    edit={() => beginEdit(!row)}
                    scoreEditor={
                      !example &&
                      row && (
                        <ScoreEditor
                          row={row}
                          team={data.me === null ? team : undefined}
                          disabled={pending}
                          save={(win) => {
                            if (!pending && win !== row.win)
                              save({ ...row, win }).catch((e) => fail(e.message))
                          }}
                        />
                      )
                    }
                  />
                  {error && <p role="alert">{error}</p>}
                </div>
                <aside className="stack playlist" aria-label="Выбор розыгрыша">
                  <div className="queueHead">
                    {selection ? (
                      <div className="pickedList">
                        {selection.source === "court" ? (
                          <button
                            className="mapReturn"
                            aria-label="Вернуться на карту"
                            title="Вернуться на карту"
                            onClick={backToCourt}
                          >
                            <MapPinned size={17} aria-hidden="true" />
                            <b>{selection.label}</b>
                          </button>
                        ) : (
                          <b>{selection.label}</b>
                        )}
                        <button className="icon" aria-label="Сбросить выбор" onClick={() => reset(coached)}>
                          <X size={18} />
                        </button>
                      </div>
                    ) : hasTips ? (
                      <div className="queueMode" role="group" aria-label="Показывать розыгрыши">
                        <AnimatedBackground value={focused ? "tips" : "all"} className="queueThumb">
                          <button data-id="tips" aria-pressed={focused} onClick={() => reset(true)}>
                            С советами
                          </button>
                          <button data-id="all" aria-pressed={!focused} onClick={() => reset(false)}>
                            Все розыгрыши
                          </button>
                        </AnimatedBackground>
                      </div>
                    ) : (
                      <h3>{points(rows.length)}</h3>
                    )}
                    {visible.length > 6 && (
                      <button
                        className="icon expandList"
                        aria-pressed={expanded}
                        onClick={() => expand(!expanded)}
                        aria-label={expanded ? "Свернуть список" : "Развернуть список"}
                      >
                        {expanded ? <Shrink size="1em" /> : <Expand size="1em" />}
                      </button>
                    )}
                    <label className={"filter" + (filter ? " on" : "")} title={labels[filter]}>
                      <Funnel aria-hidden size={17} />
                      <select
                        aria-label="Фильтр розыгрышей"
                        value={filter}
                        onChange={(e) => {
                          narrow(+e.target.value)
                          seek(undefined)
                        }}
                      >
                        {labels.map((v, i) => (
                          <option value={i} key={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!example && !focused && (
                      <button
                        className="icon"
                        title="Добавить розыгрыш"
                        aria-label="Добавить розыгрыш"
                        onClick={() => beginEdit(true)}
                        disabled={pending}
                      >
                        <Plus size={19} />
                      </button>
                    )}
                  </div>
                  {filter !== 0 && (
                    <button className="inline filterTag" onClick={() => narrow(0)}>
                      {labels[filter]} <X size={14} />
                    </button>
                  )}
                  <div ref={playlist} className={"rallies" + (expanded ? " allRallies" : "")} data-coached={focused || undefined}>
                    {visible.map((i) => {
                      const r = rows[i],
                        advice = byIndex.get(i),
                        title = advice?.title ?? pointLabel(r, data.me, data.mate)
                      return (
                        <button
                          key={i}
                          aria-pressed={i === current}
                          onClick={(event) => {
                            choose(i)
                            const fromAdvice = event.detail > 0 && adviceEntry
                            if (fromAdvice || matchMedia("(max-width:890px)").matches) reveal(true)
                          }}
                        >
                          {!focused && <span className="rallyNumber">{i + 1}</span>}
                          <span className="rallyTimes">
                            <b>{title}</b>
                            <small className="metaRow">
                              {!focused && advice && <Lightbulb size={14} />}
                              <time>{stamp(r.start)}</time>
                              {!focused && s.scores.length > 1 && <span>Гейм {r.game}</span>}
                            </small>
                          </span>
                          {!focused && r.win !== null && (
                            <span className="rallyResult">
                              <b className={r.win ? "won" : "lost"}>{scores[i]}</b>
                              <small>
                                {r.win
                                  ? data.me === null
                                    ? "Слева"
                                    : "Наше очко"
                                  : data.me === null
                                    ? "Справа"
                                    : "Их очко"}
                              </small>
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                  {!visible.length &&
                    (rows.length ? (
                      <div className="row spread wrap">
                        <p>Нет подходящих розыгрышей</p>
                        <button className="inline txt" onClick={() => reset(false)}>
                          Показать все
                        </button>
                      </div>
                    ) : (
                      <p>
                        {data.warmupOnly
                          ? "Похоже на разминку. Счёт не ведём."
                          : "В этом видео не удалось выделить розыгрыши."}
                      </p>
                    ))}
                </aside>
              </div>
            </div>
          </TransitionPanel>
        )}
        {tab === 1 && (
          <TransitionPanel activeIndex={1} className="reportPane">
            <Stats
              m={m}
              pair={pair}
              tips={tips}
              open={open}
              court={court}
              setCourt={setCourt}
              goToCourt={(value) => {
                setCourt(value)
                backToCourt()
              }}
              example={example}
            />
          </TransitionPanel>
        )}
      </div>
      {editing && (
        <Edit
          events={data.events}
          identified={data.me !== null}
          doubles={count === 4}
          r={editing.r}
          src={editing.src}
          add={editing.add}
          duration={m.duration}
          save={save}
          remove={() =>
            replace(
              rows.filter((_, i) => i !== current),
              current - 1,
            )
          }
          close={() => edit(null)}
        />
      )}
    </div>
  )
}
