"use client"
import { SwappingIcon } from "@/components/ui/icon-swap"
import { AnimatedGroup } from "@/components/ui/animated-group"
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react"
import { motion, useReducedMotion } from "motion/react"
import { MapIcon, Eye, EyeOff, Repeat2, Ruler, Play, ChevronUp, ChevronDown } from "lucide-react"
import { stamp, type XY } from "@/data/game"
import { meters, number, valid, type Flight, type Pair, type PairPoint, type Track } from "@/data/tracking"
import type { VideoTip } from "@/data/practice"

const dot = ([x, y]: XY): CSSProperties => ({ left: x * 100 + "%", top: y * 100 + "%" })
const plane = ([x, y]: XY): XY => [y * 536, (1 - x) * 244]
const point = ([x, y]: XY) => x.toFixed(2) + "," + y.toFixed(2)
const view = ([x, y]: XY): XY => [x * 1000, y * 1000]
const clock = (s: number) => stamp(s) + "," + (Math.floor(s * 10) % 10)
export type LinkLine = { a: Track; b: Track; meters: number }

function Guide({ tip, ratio }: { tip: VideoTip; ratio: number }) {
  const reduce = useReducedMotion()
  const a = view(tip.from),
    b = view(tip.to)
  const via = tip.via ? view(tip.via) : ([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY)
  const d = "M" + point(a) + " Q" + point(via) + " " + point(b)
  const ball = view(tip.mode === "wrist" ? tip.from : tip.shuttle)
  const receive = tip.mode === "shot" && Math.hypot((a[0] - ball[0]) * ratio, a[1] - ball[1]) > 25
  const segment = tip.mode === "shot" ? "shotGuide" : "stepGuide"
  return (
    <g className={"coachGuide " + segment}>
      {receive && (
        <motion.path
          className="incomingShot"
          d={"M" + point(ball) + " L" + point(a)}
          stroke="white"
          fill="none"
          strokeLinecap="round"
          strokeWidth={2.25}
          vectorEffect="non-scaling-stroke"
          initial={{ pathLength: reduce ? 1 : 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: reduce ? 0 : 0.26, ease: "linear" }}
        />
      )}
      <path
        d={d}
        stroke="var(--trajectory-underlay)"
        strokeWidth={5}
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
      <motion.path
        d={d}
        stroke="var(--pin)"
        fill="none"
        strokeLinecap="round"
        strokeWidth={2.75}
        vectorEffect="non-scaling-stroke"
        initial={{ pathLength: reduce ? 1 : 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: reduce ? 0 : 0.8, delay: receive && !reduce ? 0.23 : 0, ease: "easeOut" }}
      />
      <g transform={"translate(" + point(b) + ") scale(" + 1 / ratio + " 1)"}>
        <circle
          r={22}
          stroke="var(--pin)"
          fill="var(--pin)"
          fillOpacity=".18"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      </g>
      <g transform={"translate(" + point(ball) + ") scale(" + 1 / ratio + " 1)"}>
        <circle
          r={18}
          fill="none"
          stroke="var(--focus-ring)"
          strokeWidth={5}
          vectorEffect="non-scaling-stroke"
        />
        <circle r={18} fill="none" stroke="white" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </g>
    </g>
  )
}

function FlightLine({ flight }: { flight: Flight }) {
  const id = useId().replaceAll(":", "")
  const pts = flight.path.map(view)
  const [x, y] = pts[0],
    [u, v] = pts.at(-1)!
  if (pts.length < 2 || (Math.hypot(x - u, y - v) < 0.2 && pts.length < 4)) return null
  const path = pts.map(point).join(" ")
  return (
    <g opacity={flight.opacity} className="flightLine">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x} y1={y} x2={u} y2={v}>
          <stop offset="0" stopColor="var(--pin)" stopOpacity="0" />
          <stop offset=".34" stopColor="var(--pin)" stopOpacity=".5" />
          <stop offset=".86" stopColor="var(--pin)" />
          <stop offset="1" stopColor="white" />
        </linearGradient>
      </defs>
      <polyline
        vectorEffect="non-scaling-stroke"
        stroke={"url(#" + id + ")"}
        points={path}
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  )
}

type MarkProps = { current: Track[]; colors: string[]; highlight?: number; link?: LinkLine; tip?: VideoTip }
function FocusLabel({ tip, activeWidth }: { tip: VideoTip; activeWidth: number }) {
  const wrist = tip.mode === "wrist"
  const at = wrist ? tip.from : tip.shuttle
  const x = (at[0] - 0.5) / activeWidth + 0.5
  const left =
    x > 0.78 || (x > 0.22 && (wrist || tip.mode === "shot" ? (tip.via ?? tip.to)[0] > at[0] : x > 0.5))
  return (
    <span
      className="shuttleFocus"
      style={{ ...dot(at), translate: (left ? "-113%" : "13%") + (at[1] < 0.105 ? " 70%" : " -170%") }}
    >
      {wrist ? tip.label : "Волан"}
    </span>
  )
}
export function Observations({
  current,
  colors,
  highlight,
  link,
  tip,
  flight,
  patch,
  ratio,
  activeWidth,
}: MarkProps & {
  activeWidth: number
  flight?: Flight
  patch: XY[]
  ratio: number
}) {
  const a = link?.a.foot,
    b = link?.b.foot
  return (
    <>
      <svg
        aria-label="Наблюдения на текущем кадре"
        className="overlay"
        viewBox="0 0 1000 1000"
        preserveAspectRatio="none"
      >
        {patch.length > 0 && (
          <polygon
            className="floorZone"
            vectorEffect="non-scaling-stroke"
            fill="var(--pin)"
            fillOpacity=".18"
            stroke="var(--pin)"
            strokeWidth="1.8"
            points={patch.map(view).map(point).join(" ")}
          />
        )}
        {link && a && b && (
          <line
            className="measureLine"
            vectorEffect="non-scaling-stroke"
            x1={a[2] * 1000}
            y1={a[3] * 1000}
            x2={b[2] * 1000}
            y2={b[3] * 1000}
          />
        )}
        {tip && <Guide key={tip.time} tip={tip} ratio={ratio} />}
        {flight && !tip && <FlightLine flight={flight} />}
      </svg>
      {current.map(({ foot: p, opacity }) => (
        <span
          key={p[1]}
          className={"foot" + (highlight === p[1] ? " focused" : "")}
          style={{
            ...dot([p[2], p[3]]),
            color: colors[p[1]],
            opacity: opacity * (highlight !== undefined && highlight !== p[1] ? 0.35 : 1),
          }}
        >
          <i>{p[1] + 1}</i>
        </span>
      ))}
      {link && a && b && (
        <span className="metricTag" style={dot([(a[2] + b[2]) / 2, (a[3] + b[3]) / 2])}>
          {meters(link.meters)}
        </span>
      )}
      {flight?.head && !tip && (
        <span className={"ball" + (flight.estimated ? " estimated" : "")} style={dot(flight.path.at(-1)!)} />
      )}
      {tip && <FocusLabel tip={tip} activeWidth={activeWidth} />}
    </>
  )
}

function CourtDiagram({ current, colors, highlight, link, selected }: MarkProps & { selected?: number }) {
  const pair = link ? [link.a.foot, link.b.foot] : []
  const line = pair.filter(valid).map((p) => plane([p[4], p[5]]))
  return (
    <svg
      viewBox="-23 -22 582 288"
      className="mini"
      aria-label="Игроки на корте. Дальняя сторона слева."
      role="img"
    >
      <path d="M0 0H536V244H0Z" fill="var(--wood)" />
      <path d="M30 18H189V226H30Z M347 18H506V226H347Z" fill="var(--court)" />
      <path
        d="M0 0H536V244H0Z M0 18H536M0 226H536 M30 0V244 M506 0V244 M189 0V244 M347 0V244 M0 122H189 M347 122H536"
        strokeWidth="1.7"
        stroke="var(--chalk)"
        fill="none"
        opacity=".8"
      />
      <path d="M268 -6V250" stroke="var(--bright)" strokeWidth="3.5" strokeDasharray="7 5" />
      {selected !== undefined && (
        <rect
          x={(Math.floor(selected / 2) * 536) / 6}
          y={selected % 2 === 0 ? 122 : 0}
          width={536 / 6}
          height={122}
          fill="var(--pin)"
          fillOpacity=".22"
          stroke="var(--pin)"
          strokeWidth="4"
        />
      )}
      {line.length === 2 && <path d={"M" + line.map(point).join(" L")} className="diagramMeasure" />}
      {current.map(({ foot: p, opacity }) => {
        if (!valid(p)) return null
        const [x, y] = plane([p[4], p[5]])
        const focus = highlight === p[1]
        return (
          <g
            key={p[1]}
            transform={"translate(" + x + "," + y + ")"}
            opacity={highlight === undefined || focus ? opacity : opacity * 0.32}
          >
            <circle r={focus ? 27 : 22} fill={colors[p[1]]} opacity=".22" />
            <circle r={focus ? 19 : 16} fill={colors[p[1]]} stroke="var(--dark)" strokeWidth="2" />
            <text
              y="1"
              dominantBaseline="central"
              textAnchor="middle"
              fill="var(--dark)"
              fontSize="19"
              fontWeight="760"
            >
              {p[1] + 1}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

type ReplayProps = { samples: PairPoint[]; seek: (time: number) => void }

function PairReplay({ samples, seek }: ReplayProps) {
  const edges = useMemo(() => {
    if (!samples.length) return []
    let near = samples[0],
      far = samples[0]
    for (const sample of samples) {
      if (sample[1] < near[1]) near = sample
      if (sample[1] > far[1]) far = sample
    }
    return [near, far]
  }, [samples])
  if (!edges.length) return null
  return (
    <div className="pairReplay">
      {edges.map(([t, value], i) => (
        <button type="button" key={i} title={clock(t)} onClick={() => seek(t)}>
          <span>{i === 0 ? "Ближе всего" : "Дальше всего"}</span>
          <b>
            <Play size={12} fill="currentColor" />
            {meters(value)}
          </b>
        </button>
      ))}
    </div>
  )
}

// In portrait mode the court can sit below the fold. Keep the readout in
// the picture, with the same measured frames as the full court controls.
export function PortraitDistance({
  label,
  link,
  samples,
  seek,
  paused,
  pause,
}: ReplayProps & {
  label: string
  link?: LinkLine
  paused: boolean
  pause: () => void
}) {
  const [expanded, expand] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const available = !!samples.length
  const open = expanded && available
  useEffect(() => {
    if (!paused || !available) expand(false)
  }, [paused, available])
  useEffect(() => {
    if (!open) return
    const dismiss = (e: Event) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) expand(false)
    }
    document.addEventListener("pointerdown", dismiss)
    document.addEventListener("focusin", dismiss)
    return () => {
      document.removeEventListener("pointerdown", dismiss)
      document.removeEventListener("focusin", dismiss)
    }
  }, [open])
  const close = () => {
    expand(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <div
      className="distanceOverlay"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="portraitDistance"
        disabled={!available}
        title={available ? "Дистанция в розыгрыше" : "Нет замеров в этом розыгрыше"}
        aria-expanded={available ? open : undefined}
        onClick={(event) => {
          if (!open) {
            event.currentTarget.focus({ preventScroll: true })
            pause()
          }
          expand(!open)
        }}
      >
        <Ruler size={16} />
        <span className="distanceLabel">{label}</span>
        <strong aria-label={link ? undefined : "Нет замера на этом кадре"}>
          {link ? meters(link.meters) : "—"}
        </strong>
        {available && (
          <SwappingIcon id={String(open)}>
            {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </SwappingIcon>
        )}
      </button>
      {open && (
        <AnimatedGroup className="distanceActions" preset="fade">
          <PairReplay
            samples={samples}
            seek={(t) => {
              close()
              seek(t)
            }}
          />
        </AnimatedGroup>
      )}
    </div>
  )
}

export function CourtPanel({
  spatial,
  current,
  colors,
  highlight,
  link,
  selected,
  names,
  pairs,
  team,
  switchTeam,
  samples,
  seek,
  focus,
  showLine,
  toggleLine,
}: MarkProps & {
  selected?: number
  spatial: boolean
  names: string[]
  pairs: Pair[]
  team: number
  switchTeam: () => void
  samples: PairPoint[]
  seek: (s: number) => void
  focus: (id?: number) => void
  showLine: boolean
  toggleLine: () => void
}) {
  const pair = pairs[team]
  const name =
    team === 0 && names.includes("Я")
      ? "Моя пара"
      : team === 1 && names.includes("Я")
        ? "Соперники"
        : pair
          ? "Пара " + (pair[0] + 1) + " + " + (pair[1] + 1)
          : ""
  if (spatial && !pair) return null
  return (
    <aside className="coordinates" data-spatial={spatial}>
      <div className="row spread courtTitle">
        <h3>
          <MapIcon size={20} /> {spatial ? "Игроки" : "Корт"}
        </h3>
        {pairs.length > 1 && (
          <button className="swapPair inline" onClick={switchTeam} aria-label={"Сменить пару. " + name}>
            {name}
            <Repeat2 size={16} />
          </button>
        )}
      </div>
      {!spatial && (
        <>
          <div className="courtPlane">
            <CourtDiagram
              current={current}
              colors={colors}
              highlight={highlight}
              selected={selected}
              link={showLine ? link : undefined}
            />
            <div className="row spread">
              <span>Дальняя</span>
              <span>Ближняя</span>
            </div>
          </div>
          <div className="legend" role="group" aria-label="Выделить игрока">
            {[...(pair ?? []), ...names.map((_, i) => i).filter((i) => !pair?.includes(i))].map((i) => (
              <button
                key={i}
                aria-pressed={i === highlight}
                onClick={() => focus(i === highlight ? undefined : i)}
                title={names[i]}
                className={!current.some((p) => p.foot[1] === i) ? "absent" : ""}
              >
                <b style={{ background: colors[i] }}>{i + 1}</b>
                <span>{names[i]}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {pair && (
        <div className="distancePanel">
          <div className="row spread">
            <h4>
              <Ruler size={19} /> {team === 0 && names.includes("Я") ? "Между вами" : "Между игроками"}
            </h4>
            <button
              className="icon"
              aria-label="Линия дистанции"
              aria-pressed={showLine}
              onClick={toggleLine}
              title={showLine ? "Скрыть линию" : "Показать линию"}
            >
              <SwappingIcon id={String(showLine)}>
                {showLine ? <Eye size="1em" /> : <EyeOff size="1em" />}
              </SwappingIcon>
            </button>
          </div>
          <div className="distanceValue" aria-live="off">
            <strong>
              {link ? (
                <>
                  {number(link.meters)}
                  <span> м</span>
                </>
              ) : (
                "–"
              )}
            </strong>
          </div>
          <PairReplay samples={samples} seek={seek} />
        </div>
      )}
    </aside>
  )
}
