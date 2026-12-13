"use client"
import { useEffect, useMemo, useRef, useState } from "react"
import { Plus, X, FunnelSimple } from "@phosphor-icons/react/ssr"
import { Game, emptyRally, suggestInterval, stamp, timeRange, matchInfo, pct, Rally } from "@/data/game"
import { points } from "@/data/ru"
import { api } from "@/data/api"
import { Stats, Coaching, type ZoneVisits } from "./stats"
import { Edit, Player } from "./player"
import { Select } from "./common"
export function Report({
  m,
  example = false,
  saved,
}: {
  m: Game
  example?: boolean
  saved?: (g: Game) => void
}) {
  const data = m.report!,
    s = data.summary,
    rows = data.rallies
  const [tab, set] = useState(0),
    [role, showRole] = useState(0),
    [filter, narrow] = useState(0),
    [id, pick] = useState(0)
  const [selection, select] = useState<{ ids: number[]; label: string; visits?: ZoneVisits } | null>(null)
  const [editing, edit] = useState<{ add: boolean; r: Rally; src: string } | null>(null),
    [pending, wait] = useState(false),
    [error, fail] = useState("")
  const target = useRef<HTMLDivElement>(null)
  const playlist = useRef<HTMLDivElement>(null)
  const [moment, seek] = useState<{ t: number; zone?: number } | undefined>()
  const [continuous, chain] = useState(true)
  useEffect(() => {
    // Old zone filters refer to the previously selected player or pair.
    showRole(0)
    select(null)
    seek(undefined)
    narrow(0)
  }, [data.me, data.mate])
  function open(ids: number[], label: string, visits?: ZoneVisits) {
    seek(undefined)
    select({ ids, label, visits })
    narrow(0)
    pick(ids[0] ?? 0)
    set(0)
    requestAnimationFrame(() => target.current?.scrollIntoView({ block: "start" }))
  }
  const ids = selection?.ids || rows.map((_, i) => i)
  const visible = ids.filter((i) => {
    const r = rows[i]
    return r && [true, r.win === true, r.win === false, (r.hits ?? 0) >= 15, r.mine, r.win === null][filter]
  })
  const current = visible.includes(id) ? id : visible[0]
  const pos = visible.indexOf(current)
  const cue = useMemo(() => {
    const t = selection?.visits?.times.get(current)
    return t === undefined ? moment : { t, zone: selection?.visits?.zone }
  }, [current, selection, moment])
  useEffect(() => {
    const list = playlist.current
    const active = list?.querySelector<HTMLElement>("[aria-pressed=true]")
    if (!list || !active) return
    const top = list.getBoundingClientRect().top
    const off = active.getBoundingClientRect().top - top
    const desktop = matchMedia("(min-width:891px)").matches
    const usable =
      desktop && top > 0 && top < innerHeight - active.offsetHeight
        ? Math.min(list.clientHeight, innerHeight - top)
        : list.clientHeight
    if (off < 0 || off + active.offsetHeight > usable) {
      // Keep the first visible row whole when advancing through the playlist.
      let first = active
      while (first.previousElementSibling instanceof HTMLElement) {
        const previous = first.previousElementSibling
        if (active.offsetTop - previous.offsetTop > (usable - active.offsetHeight) / 2) break
        first = previous
      }
      list.scrollTop += first.getBoundingClientRect().top - top
    }
  }, [current, filter, selection, tab])
  function choose(i: number) {
    seek(undefined)
    pick(i)
  }
  const row = rows[current],
    playing = row || emptyRally(0, m.duration)
  const labels = ["Все", "Выиграли", "Проиграли", "15+ ударов", "Моя подача", "Без исхода"]
  function beginEdit(add: boolean) {
    const movie = target.current?.querySelector("video")
    movie?.pause()
    const candidate = add ? suggestInterval(rows, m.duration, movie?.currentTime ?? 0) : row
    if (!candidate) {
      fail("В записи нет свободного места. Сократите один из розыгрышей.")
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
      // Marking an outcome does not move clips or change zone membership.
      // Keep the drill-down and let the active filter advance through unmarked rallies.
      if (outcomeOnly && (!selection || selection.visits)) return
      select(null)
      narrow(0)
      choose(Math.max(0, at))
    } finally {
      wait(false)
    }
  }
  async function save(r: Rally) {
    const next = editing?.add ? [...rows, r] : rows.map((v, i) => (i === current ? r : v))
    next.sort((a, b) => a.start - b.start)
    if (next.some((row, i) => i > 0 && row.start < next[i - 1].end))
      throw new Error("Этот отрезок пересекается с другим розыгрышем. Сдвиньте начало или конец.")
    await replace(next, next.indexOf(r), editing === null)
  }
  const completed = rows.flatMap((r, i) => (r.win !== null ? [i] : []))
  const manual = rows.length > 0 && rows.every((r) => r.autoHits === false && r.hits !== null)
  const inPlay = rows.reduce((total, row) => total + row.end - row.start, 0)
  const average = rows.length ? inPlay / rows.length : 0
  const longer = rows.flatMap((r, i) => (r.end - r.start >= average - 0.00001 ? [i] : []))
  const before: string[] = []
  const games = new Map<number, [number, number]>()
  for (const r of rows) {
    const pair = games.get(r.game) || [0, 0]
    before.push(pair.join(" : "))
    if (r.win !== null) pair[r.win ? 0 : 1]++
    games.set(r.game, pair)
  }
  return (
    <div className="report stack">
      <div className="scoreboard">
        <div className="overview">
          <div>
            {example ? <h3>{m.title}</h3> : <h1>{m.title}</h1>}
            <p>{[!example && matchInfo(m), stamp(m.duration)].filter(Boolean).join(" / ")}</p>
          </div>
          {s.labelled > 0 && (
            <div className="row wrap">
              {s.scores.map((g) => (
                <button
                  key={g.game}
                  className="score"
                  title={"Гейм " + g.game}
                  onClick={() =>
                    open(
                      completed.filter((i) => rows[i].game === g.game),
                      "Гейм " + g.game,
                    )
                  }
                >
                  {g.score.join(" : ")}
                </button>
              ))}
              {s.labelled !== rows.length && <small>Неполный счет</small>}
            </div>
          )}
        </div>
        <div className="totals">
          <button
            onClick={() => {
              set(0)
              seek(undefined)
              narrow(0)
              select(null)
            }}
          >
            <strong>{rows.length}</strong>
            {points(rows.length).split(" ").slice(1).join(" ")}
          </button>
          <button
            disabled={!rows.length}
            title={s.labelled ? s.won + " из " + s.labelled : "Длительность игровых отрезков"}
            onClick={() =>
              open(
                s.labelled ? completed : rows.map((_, i) => i),
                s.labelled ? "Отмеченные исходы" : "Игровые отрезки",
              )
            }
          >
            <strong>{s.labelled ? pct(s.won, s.labelled) : stamp(inPlay)}</strong>
            {s.labelled ? "выиграно " + s.won + " из " + s.labelled : "в игре"}
          </button>
          <button
            disabled={!rows.length}
            title={manual ? "Удары по вашей разметке" : "Показать розыгрыши от средней длительности"}
            onClick={() => (manual ? set(1) : open(longer, "Не короче среднего · " + points(longer.length)))}
          >
            <strong>
              {manual
                ? s.avg?.toLocaleString("ru-RU")
                : rows.length
                  ? average.toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + " с"
                  : "–"}
            </strong>
            <span>{manual ? "ударов в среднем" : "в среднем"}</span>
          </button>
        </div>
      </div>
      <div className="tabTarget" ref={target}>
        <div className="tabs" role="group" aria-label="Раздел разбора">
          {["Розыгрыши", "Статистика", "Советы"].map((l, i) => (
            <button
              aria-pressed={i === tab}
              key={i}
              onClick={() => {
                set(i)
                if (matchMedia("(max-width:890px)").matches)
                  target.current?.scrollIntoView({ block: "start" })
              }}
            >
              {l}
            </button>
          ))}
        </div>
        {tab === 0 ? (
          <div className="stack enter" key="video">
            {selection && (
              <div className="notice row spread">
                {selection.visits ? (
                  <span className="zoneTitle">
                    <b>{selection.label}</b> {selection.visits.description}
                  </span>
                ) : (
                  selection.label
                )}
                <button
                  className="icon"
                  aria-label="Сбросить выбор"
                  onClick={() => {
                    select(null)
                    seek(undefined)
                    narrow(0)
                  }}
                >
                  <X />
                </button>
              </div>
            )}
            <div className="replay">
              <div className="stack">
                <Player
                  m={m}
                  r={playing}
                  index={current}
                  go={(offset) => choose(visible[pos + offset])}
                  count={visible.length}
                  pos={pos}
                  moment={cue}
                  continuous={continuous}
                  chain={chain}
                  example={example}
                  edit={() => beginEdit(!row)}
                />
                {!example && row && (
                  <div className="outcome" aria-busy={pending}>
                    <b>
                      № {current + 1} · {pending ? "Сохраняем…" : "Исход"}
                    </b>
                    <Select
                      labels={["Выиграли", "Проиграли", "Не знаю"]}
                      value={row.win === null ? 2 : row.win ? 0 : 1}
                      onChange={(i) => {
                        const win = [true, false, null][i]
                        if (!pending && row.win !== win) save({ ...row, win }).catch((e) => fail(e.message))
                      }}
                    />
                  </div>
                )}
                {error && <p role="alert">{error}</p>}
              </div>
              <div className="stack playlist">
                <div className="row spread">
                  <h3>{points(visible.length)}</h3>
                  {!example && (
                    <label className="filter" title="Фильтр розыгрышей">
                      <FunnelSimple aria-hidden size={18} />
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
                  )}
                  {!example && (
                    <button
                      className="icon"
                      title="Добавить розыгрыш"
                      aria-label="Добавить розыгрыш"
                      onClick={() => beginEdit(true)}
                      disabled={pending}
                    >
                      <Plus />
                    </button>
                  )}
                </div>
                <div ref={playlist} className="rallies">
                  {visible.map((i) => {
                    const r = rows[i]
                    return (
                      <button
                        key={i}
                        aria-pressed={i === current}
                        onClick={() => {
                          if (i === current) seek({ t: rows[i].start })
                          else choose(i)
                          if (matchMedia("(max-width:890px)").matches) target.current?.scrollIntoView()
                        }}
                      >
                        <span>
                          № {i + 1}
                          {s.labelled > 0 && <small>{before[i]}</small>}
                        </span>
                        <span>
                          {timeRange(r.start, r.end)}
                          <small>
                            {r.hits === null ? "" : (r.autoHits ? "≈ " : "") + r.hits + " уд. · "}
                            {(r.end - r.start).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} с
                          </small>
                        </span>
                        <span className={r.win ? "accent" : "muted"}>
                          {r.win === null
                            ? i === current
                              ? "Выбран"
                              : ""
                            : r.win
                              ? "Выиграли"
                              : "Проиграли"}
                        </span>
                      </button>
                    )
                  })}
                </div>
                {!visible.length &&
                  (rows.length ? (
                    <div className="row spread wrap">
                      <p>Нет подходящих розыгрышей</p>
                      <button
                        className="inline txt"
                        onClick={() => {
                          narrow(0)
                          select(null)
                          seek(undefined)
                        }}
                      >
                        Показать все
                      </button>
                    </div>
                  ) : (
                    <p>Не удалось выделить розыгрыши. Можно добавить их вручную.</p>
                  ))}
                <small>
                  {rows.some((r) => r.autoHits && r.hits !== null) && "≈ Учтены только замеченные удары."}
                  {!example && !s.labelled && " Отметьте исходы, чтобы увидеть счет."}
                </small>
              </div>
            </div>
          </div>
        ) : tab === 1 ? (
          <Stats
            data={data}
            open={open}
            role={role}
            set={(next) => {
              if (next === role) return
              showRole(next)
              if (selection?.visits) {
                select(null)
                seek(undefined)
                narrow(0)
              }
            }}
          />
        ) : (
          <Coaching key={data.revision} data={data} id={m.id} open={open} />
        )}
      </div>
      {editing && (
        <Edit
          events={data.events}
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
export function Example() {
  const [game, set] = useState<Game>(),
    [error, fail] = useState(false)
  useEffect(() => {
    fetch("/analysis.json")
      .then((r) => r.json())
      .then(set)
      .catch(() => fail(true))
  }, [])
  return game ? (
    <Report m={game} example />
  ) : (
    <p role="status" className={error ? "" : "exampleLoading"}>
      {error ? "Не удалось открыть пример" : "Загружаем разбор…"}
    </p>
  )
}
