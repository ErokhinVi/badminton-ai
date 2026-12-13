import { useMemo } from "react"
import { Rally, ReportData, stamp } from "@/data/game"

type Props = {
  practice?: boolean
  tipTimes?: number[]
  index: number
  time: number
  from: number
  to: number
  hits: ReportData["events"]
  rallies?: Rally[]
  seek: (t: number) => void
}

// Expand a rally to the full seek bar for frame-level scrubbing. In the full
// recording, show the measured intervals and the current position.
export function Timeline({ practice, tipTimes, index, time, from, to, hits, rallies, seek }: Props) {
  const length = Math.max(0.001, to - from)
  const value = Math.max(from, Math.min(time, to))
  const fraction = (value - from) / length
  const clock = (n: number) => (rallies ? stamp(n) : stamp(n) + "," + (Math.floor(n * 10) % 10))
  const lines = useMemo(
    () =>
      rallies
        ? rallies.map(({ start, end }, i) => (
            <i
              key={i}
              style={{ left: (start / length) * 100 + "%", width: ((end - start) / length) * 100 + "%" }}
            />
          ))
        : hits.map(([sec], i) => <b key={i} style={{ left: ((sec - from) / length) * 100 + "%" }} />),
    [rallies, hits, from, length],
  )
  const moments = useMemo(
    () =>
      tipTimes?.map((t) => (
        <i
          key={t}
          className={rallies ? "tipTime fullMoment" : "tipTime"}
          style={{ left: ((t - from) / length) * 100 + "%" }}
        />
      )),
    [tipTimes, rallies, from, length],
  )
  return (
    <div className="timeline">
      <div className="now" key={rallies ? -1 : index} aria-hidden="true">
        <b>{rallies ? (practice ? "Запись" : "Матч") : "№ " + (index + 1)}</b>
        <small>
          {clock(value)} / {clock(to)}
        </small>
      </div>
      <div className="timeRail" aria-hidden="true">
        {lines}
        {moments}
        <span style={{ transform: "scaleX(" + fraction + ")" }} />
        <em style={{ left: fraction * 100 + "%" }} />
      </div>
      <input
        type="range"
        min={from}
        max={to}
        step={1 / 30}
        aria-label={
          rallies
            ? practice
              ? "Время в записи"
              : "Время в матче"
            : (practice ? "Время в повторе № " : "Время в розыгрыше № ") + (index + 1)
        }
        aria-valuetext={stamp(value) + "," + (Math.floor(value * 10) % 10)}
        value={value}
        onChange={(e) => seek(Math.max(from, Math.min(+e.target.value, to - 1 / 60)))}
      />
    </div>
  )
}
