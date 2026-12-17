"use client"
// Court view within Analytics Bento. Motion and controls use Motion Primitives.
import { useId, useMemo, useState } from "react"
import { motion, useReducedMotion } from "motion/react"
import { ChevronDown, ChevronLeft, ChevronRight, Play } from "lucide-react"
import type { Game, Foot, XY } from "@/data/game"
import { stamp, pct } from "@/data/game"
import { distance, playerAt, valid } from "@/data/tracking"
import { onlyShots, shotBreakdown, spatial, type ErrorFrame } from "@/data/insights"
import { countLabel } from "@/data/ru"
import type { Filter, CourtControls } from "@/ui/stats"
import { Select } from "@/ui/common"
import { Player } from "@/ui/player"

type Grid = ReturnType<typeof spatial>
const loc = (p: Foot): XY => [(p[5]! >= 0.5 ? p[4]! : 1 - p[4]!) * 366, Math.abs(p[5]! - 0.5) * 804]
const asPath = (p: XY) => p.map((n) => n.toFixed(1)).join(",")
function trail(positions: Foot[]) {
  const strokes: string[] = []
  let prev: Foot | undefined
  for (const p of positions) {
    const gap = prev ? p[0] - prev[0] : 0
    const next = prev && gap < 0.24 && (distance(prev, p) ?? Infinity) < gap * 8 + 0.18
    strokes.push((next ? "L" : "M") + asPath(loc(p)))
    prev = p
  }
  return strokes.join(" ")
}
function Floor({
  grid,
  mode,
  region,
  choose,
  view,
  who,
  at,
  start,
  end,
}: {
  grid: Grid
  mode: number
  region: number
  choose: (id: number) => void
  view: number
  who: string
  at: number
  start: number
  end: number
}) {
  const { cells, directions, total, steps, positions } = grid
  const reduced = useReducedMotion()
  const grad = useId().replaceAll(":", "")
  const areas = mode === 0 || mode === 3
  const list = mode === 3 ? grid.faults : mode === 0 ? cells : directions
  const measured = mode === 3 ? grid.errorPositions : positions
  const peak = Math.max(1, ...directions.map((d) => d.n))
  const radar = directions.map((d, i) => {
    const angle = (Math.PI * i) / 4,
      r = (125 * d.n) / peak
    return [183 + r * Math.sin(angle), 201 - r * Math.cos(angle)] as XY
  })
  const trace = positions.get(view) ?? []
  const course = useMemo(() => trail(trace), [trace])
  const here = playerAt(trace, at, { start, end })
  const marker = here && valid(here.foot) ? loc(here.foot) : null
  // Soft occupancy, measured on the player's half. Avoid six independent
  // cards changing places when the active participant or zone changes.
  const bins = useMemo(() => {
    const values = Array<number>(120).fill(0)
    for (const path of measured.values())
      for (const p of path) {
        const [x, y] = loc(p)
        const col = Math.max(0, Math.min(9, Math.floor(x / 36.6)))
        const row = Math.min(11, Math.floor(y / 33.5))
        values[row * 10 + col]++
      }
    const max = Math.max(...values, 1)
    return values.map((v) => v / max)
  }, [measured])
  return (
    <div className="mapShell">
      <small>Сетка</small>
      <div className={mode === 3 ? "mapFrame errorsMap" : "mapFrame"}>
        <svg viewBox="0 0 366 402" role="img" aria-label={who + ". Половина корта, сетка сверху."}>
          <defs>
            <radialGradient id={grad}>
              <stop offset="0" stopColor="var(--pin)" stopOpacity=".78" />
              <stop offset="100%" stopColor="var(--pin)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="366" height="402" fill="var(--wood)" />
          <rect x="27.6" y="118.8" width="310.8" height="237.6" fill="var(--court)" />
          <g className="courtRules" fill="none" stroke="var(--chalk)" strokeWidth="2" opacity=".8">
            <path d="M1 1H365V401H1Z M27.6 0V402 M338.4 0V402 M0 118.8H366 M0 356.4H366 M183 118.8V402" />
            <path d="M0 2H366" strokeWidth="5" />
          </g>
          <g className="heatLayer" opacity={areas ? 0.92 : 0}>
            {bins.map((v, i) => (
              <circle
                key={i}
                cx={((i % 10) + 0.5) * 36.6}
                cy={(Math.floor(i / 10) + 0.5) * 33.5}
                r={62}
                fill={"url(#" + grad + ")"}
                style={{ opacity: Math.sqrt(v) }}
              />
            ))}
          </g>
          {areas && region >= 0 && (
            <rect
              x={(region % 2) * 183 + 3}
              y={Math.floor(region / 2) * 134 + 3}
              width={177}
              height={128}
              fill="var(--pin)"
              fillOpacity=".08"
              stroke="var(--pin)"
              strokeWidth="3"
              rx="5"
            />
          )}
          {mode === 1 && (
            <>
              {radar.map(([x, y], i) => (
                <line
                  key={i}
                  x1={183}
                  y1={201}
                  x2={x}
                  y2={y}
                  stroke="var(--chalk)"
                  strokeWidth={1}
                  strokeOpacity=".52"
                />
              ))}
              <motion.polygon
                points={radar.map(asPath).join(" ")}
                fill="var(--pin)"
                fillOpacity=".28"
                stroke="var(--pin)"
                strokeWidth="3"
                initial={false}
                animate={{ points: radar.map(asPath).join(" ") }}
                transition={{ duration: reduced ? 0 : 0.32 }}
              />
              <text
                x="183"
                y="206"
                fill="var(--bright)"
                stroke="var(--wood)"
                strokeWidth="5"
                paintOrder="stroke"
                fontSize="16"
                fontWeight={650}
                textAnchor="middle"
              >
                {who}
              </text>
            </>
          )}
          {mode === 2 && (
            <>
              <path
                d={course}
                fill="none"
                stroke="var(--pin)"
                opacity=".55"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {marker && (
                <g transform={"translate(" + asPath(marker) + ")"} opacity={here?.opacity}>
                  <circle r="16" fill="var(--pin)" stroke="var(--dark)" strokeWidth={2} />
                  <text y={5} textAnchor="middle" fill="var(--dark)" fontSize="14" fontWeight={720}>
                    {here!.foot[1] + 1}
                  </text>
                </g>
              )}
            </>
          )}
        </svg>
        {mode !== 2 &&
          list.map((v, i) => {
            const n = "n" in v ? v.n : v.v,
              base = mode === 0 ? total : steps,
              percent = n > 0 && n * 200 < base ? "<1%" : pct(n, base)
            const angle = (i * Math.PI) / 4
            const x = areas ? 25 + (i % 2) * 50 : 50 + 38 * Math.sin(angle)
            const y = areas ? ((Math.floor(i / 2) + 0.5) * 100) / 3 : 50 - 39 * Math.cos(angle)
            return (
              <button
                key={i}
                style={{ left: x + "%", top: y + "%" }}
                disabled={!n}
                onClick={() => choose(i)}
                aria-label={
                  who +
                  ", " +
                  v.name.toLowerCase() +
                  ", " +
                  (mode === 3 ? countLabel(n, "ошибка", "ошибки", "ошибок") : percent)
                }
                title={v.name}
                aria-pressed={i === region}
              >
                {mode === 3 ? n : percent}
              </button>
            )
          })}
      </div>
      <small>Задняя линия</small>
    </div>
  )
}

export function CourtMap({
  m,
  errors,
  totals,
  ownGrid,
  open,
  court,
  setCourt,
  example,
  pair,
}: CourtControls & {
  m: Game
  errors: Map<number, ErrorFrame>
  totals: [number, number]
  ownGrid?: ReturnType<typeof spatial>
  open: Filter
  example: boolean
  pair?: number[]
}) {
  const data = m.report!,
    players = m.config?.players ?? []
  const ids = data.me === null ? players.map((_, i) => i) : (pair ?? [data.me])
  const { role, mode: requested, shot, index, area } = court
  const selected = ids[role] ?? ids[0]
  const labels = ids.map((i) => (data.me === null ? "Игрок " + (i + 1) : i === data.me ? "Я" : "Напарник"))
  const who = labels[role] ?? labels[0]
  const [at, time] = useState(-1)
  const all = useMemo(
    () => (selected === data.me && ownGrid ? ownGrid : spatial(data, selected, errors)),
    [data, selected, errors, ownGrid],
  )
  const mode = requested === 3 && !all.errorPositions.size ? 0 : requested
  const groups = useMemo(() => shotBreakdown(all, errors), [all, errors])
  const filter = mode === 3 ? groups.find((g) => g.label === shot) : undefined
  const grid = useMemo(() => onlyShots(all, filter?.ids), [all, filter])
  const actions = grid.errorPositions.size
  const list = mode === 3 ? grid.faults : mode === 0 ? grid.cells : grid.directions
  const amounts = list.map((item) => ("v" in item ? item.v : item.n))
  const largest = amounts.indexOf(Math.max(...amounts))
  const region = mode === 2 ? -1 : area < 0 || !list[area]?.visits.size ? largest : area
  const cell = list[region]
  const visits = cell?.visits
  const choices = useMemo(() => {
    const ids = Array.from(visits?.keys() ?? grid.positions.keys())
    // Start the collection with an actionable example when one exists.
    if (mode === 3 && filter)
      ids.sort((a, b) => Number(!!errors.get(b)?.coached) - Number(!!errors.get(a)?.coached))
    return ids
  }, [visits, grid, mode, filter, errors])
  const view = choices.includes(index) ? index : choices[0],
    pos = choices.indexOf(view)
  const r = data.rallies[view]
  const error = mode === 3 ? errors.get(view) : undefined
  const moment = useMemo(() => {
    const t = error?.time ?? visits?.get(view)
    return t == null
      ? undefined
      : {
          t,
          zone:
            mode === 3
              ? grid.faults[region].zones.get(view)
              : mode === 0
                ? grid.cells[region].zones.get(view)
                : undefined,
        }
  }, [view, mode, region, grid, visits, error])
  if (!ids.length || !data.players.length) return null
  const title = mode === 2 ? "Путь в розыгрыше" : cell?.name
  const pickRegion = (area: number) => setCourt({ ...court, area, index: -1 })
  const pick = (index: number) => setCourt({ ...court, index })
  return (
    <section className="abCard courtExplore" tabIndex={-1} aria-label="Игра на корте">
      <header className="courtExploreHead">
        <h3>Игра на корте</h3>
        {mode === 3 && groups.length > 1 && (
          <label className="shotPicker">
            <span>{filter?.label ?? "Все удары"}</span>
            <strong>{actions}</strong>
            <ChevronDown size={16} />
            <select
              aria-label="Удар на карте ошибок"
              value={filter?.label ?? ""}
              onChange={(e) => {
                setCourt({ ...court, shot: e.target.value, area: -1, index: -1 })
              }}
            >
              <option value="">Все удары ({all.errorPositions.size})</option>
              {groups.map((g) => (
                <option key={g.label} value={g.label}>
                  {g.label} ({g.ids.length})
                </option>
              ))}
            </select>
          </label>
        )}
        {labels.length > 1 && (
          <Select
            labels={labels}
            value={role}
            onChange={(v) => {
              if (role !== v) {
                setCourt({ ...court, role: v, shot: "", area: -1, index: -1 })
              }
            }}
          />
        )}
        <Select
          labels={["Зоны", "Направления", "Путь", ...(actions ? ["Ошибки"] : [])]}
          value={mode}
          onChange={(v) => {
            if (mode !== v) {
              setCourt({ ...court, mode: v, shot: "", area: -1, index: view })
            }
          }}
        />
      </header>
      {r ? (
        <div className="mapBody">
          <Floor
            grid={grid}
            who={who}
            view={view}
            at={at}
            start={r.start}
            end={r.end}
            mode={mode}
            region={region}
            choose={pickRegion}
          />
          <div className="zoneReplay">
            <header>
              <div>
                <h4>{title}</h4>
                <small>
                  {filter
                    ? filter.label +
                      " · " +
                      countLabel(choices.length, "ошибка", "ошибки", "ошибок") +
                      " " +
                      (role === 0 ? "у вас" : "у напарника")
                    : mode === 3
                      ? "На карте " +
                        actions +
                        " из " +
                        totals[role] +
                        (role === 0 ? " ваших ошибок" : " ошибок напарника")
                      : mode === 0
                        ? "Доля игрового времени в зоне"
                        : mode === 1
                          ? "Доля движений в эту сторону"
                          : "Перемещения в этом розыгрыше"}
                </small>
              </div>
              <div className="pointNav">
                <button
                  className="icon"
                  aria-label="Предыдущий эпизод"
                  disabled={pos < 1}
                  onClick={() => pick(choices[pos - 1])}
                >
                  <ChevronLeft />
                </button>
                <span>
                  {pos + 1} из {choices.length}
                </span>
                <button
                  className="icon"
                  aria-label="Следующий эпизод"
                  disabled={pos >= choices.length - 1}
                  onClick={() => pick(choices[pos + 1])}
                >
                  <ChevronRight />
                </button>
              </div>
            </header>
            <Player
              m={m}
              compact
              onFrame={time}
              example={example}
              edit={() => {}}
              moment={moment}
              r={r}
              index={view}
              pos={pos}
              count={1}
              go={() => {}}
            />
            <div className="row spread wrap">
              <small>
                № {view + 1} <time>{stamp(moment?.t ?? r.start)}</time>
                {error && <span>{error.label}</span>}
              </small>
              <button
                className="inline"
                onClick={() =>
                  open(
                    choices,
                    filter ? filter.label + " · " + title.toLocaleLowerCase() : title,
                    view,
                    error?.coached ? undefined : moment,
                    "court",
                  )
                }
              >
                <Play size={15} />
                {error?.coached ? "Смотреть совет" : "Открыть розыгрыш"}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <p>
          {mode === 1
            ? "Не хватило кадров подряд для расчета направлений."
            : "На видео не удалось надежно определить позиции игрока."}
        </p>
      )}
    </section>
  )
}
