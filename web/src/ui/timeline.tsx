import { useMemo } from "react"
import { Rally, ReportData, stamp } from "@/data/game"

type Props = {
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
export function Timeline({ index, time, from, to, hits, rallies, seek }: Props) {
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
  return (
    <div className="timeline">
      <div className="now" key={rallies ? -1 : index} aria-hidden="true">
        <b>{rallies ? "Матч" : "№ " + (index + 1)}</b>
        <small>
          {clock(value)} / {clock(to)}
        </small>
      </div>
      <div className="timeRail" aria-hidden="true">
        {lines}
        <span style={{ transform: "scaleX(" + fraction + ")" }} />
        <em style={{ left: fraction * 100 + "%" }} />
      </div>
      <input
        type="range"
        min={from}
        max={to}
        step={1 / 30}
        aria-label={rallies ? "Время в матче" : "Время в розыгрыше № " + (index + 1)}
        aria-valuetext={stamp(value) + "," + (Math.floor(value * 10) % 10)}
        value={value}
        onChange={(e) => seek(Math.max(from, Math.min(+e.target.value, to - 1 / 60)))}
      />
    </div>
  )
}
