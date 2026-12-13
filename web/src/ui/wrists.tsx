"use client"
import { useReducedMotion } from "motion/react"
import { ScanLine, Video } from "lucide-react"
import { lower, stamp, type Practice, type WristFrame, type XY } from "@/data/game"
import { wristHeight } from "@/data/practice"

export function WristTrace({ frame, practice }: { frame: WristFrame; practice: Practice }) {
  const reduced = useReducedMotion()
  const { frames } = practice
  const time = frame[0],
    end = lower(frames, time)
  const trail = (hand: 1 | 2) => {
    const at = frame[hand]
    if (!at) return null
    const color = hand === 1 ? "var(--pin)" : "var(--mint)"
    const path: XY[] = [at]
    for (let i = end - 1; i >= 0 && !reduced && time - frames[i][0] <= 0.18; i--) {
      const prev = frames[i][hand]
      if (!prev || (frames[i + 1]?.[0] ?? time) - frames[i][0] > 0.09) break
      path.push(prev)
    }
    return (
      <g key={hand}>
        {path.slice(1).map(([x, y], i) => (
          <line
            key={i}
            x1={x}
            y1={y}
            x2={path[i][0]}
            y2={path[i][1]}
            stroke={color}
            vectorEffect="non-scaling-stroke"
            strokeWidth="2.5"
            strokeOpacity={1 - (i + 1) / path.length}
            strokeLinecap="round"
          />
        ))}
      </g>
    )
  }
  return (
    <div className="wristTrace" aria-hidden="true">
      <svg className="overlay" viewBox="0 0 1 1" preserveAspectRatio="none">
        {trail(1)}
        {trail(2)}
      </svg>
      {([1, 2] as const).map((hand) => {
        const mark = frame[hand]
        return (
          mark && (
            <i
              key={hand}
              style={{
                left: mark[0] * 100 + "%",
                top: mark[1] * 100 + "%",
                borderColor: hand === 1 ? "var(--pin)" : "var(--mint)",
              }}
            />
          )
        )
      })}
    </div>
  )
}

export function WristLevels({ frame, arm }: { frame: WristFrame; arm: Practice["arm"] }) {
  return (
    <div className="wristLevels" aria-label="Положение кистей">
      <div>
        <small>{arm === "r" ? "Правая" : "Левая"} кисть</small>
        <b>{wristHeight(frame, 1)}</b>
      </div>
      <div>
        <small>{arm === "r" ? "Левая" : "Правая"} кисть</small>
        <b>{wristHeight(frame, 2)}</b>
      </div>
    </div>
  )
}

export function WristCheckpoints({
  practice,
  index,
  time,
  seek,
  full,
}: {
  practice: Practice
  index: number
  time: number
  seek: (t: number) => void
  full: boolean
}) {
  const rep = full
    ? (practice.repeats.find((r) => time >= r.start && time < r.end) ?? practice.repeats[index])
    : practice.repeats[index]
  const checkpoints: [string, number | null][] = [
    ["Замах", rep.prep],
    ["Кисть вверху", rep.peak],
    ["Конец проводки", rep.bottom],
    ["Кисть у груди", rep.reset],
  ]
  return (
    <section className="wristChecks">
      <h3>
        <ScanLine size={20} /> По кадрам
      </h3>
      {checkpoints.map(([label, t]) =>
        t === null ? null : (
          <button key={label} aria-pressed={Math.abs(time - t) < 0.022} onClick={() => seek(t)}>
            <Video size={16} />
            {label}
            <time>
              {stamp(t)},{String(Math.floor(100 * t) % 100).padStart(2, "0")}
            </time>
          </button>
        ),
      )}
    </section>
  )
}
