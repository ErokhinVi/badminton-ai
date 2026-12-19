import { useMemo, useRef, useState } from "react"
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
  preview?: (t: number) => void
}

// Expand a rally to the full seek bar for frame-level scrubbing. In the full
// recording, show the measured intervals and the current position.
export function Timeline({ practice, tipTimes, index, time, from, to, hits, rallies, seek, preview }: Props) {
  // Chapter preview adapted from 21st.dev/@syeddhasnainn/components/video-player.
  const [hover, setHover] = useState<number>()
  const drag = useRef<{ time?: number } | null>(null)
  function finish() {
    const target = drag.current?.time
    drag.current = null
    if (target !== undefined) seek(target)
  }
  const length = Math.max(0.001, to - from)
  const value = Math.max(from, Math.min(time, to))
  const fraction = (value - from) / length
  const at = stamp(value) + "," + (Math.floor(value * 10) % 10)
  const seconds = (n: number) => n.toFixed(1).replace(".", ",")
  const elapsed = to - value <= 1 / 60 + 0.001 ? length : value - from
  const label = rallies
    ? stamp(value) + " из " + stamp(to)
    : seconds(elapsed) + " из " + seconds(length) + " с"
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
      {hover !== undefined && (
        <output className="timelinePreview" aria-hidden="true"
          style={{ left: "clamp(54px, " + (hover - from) / length * 100 + "%, 100% - 54px)" }}>
          {tipTimes?.some(t => Math.abs(t - hover) < Math.min(1, length / 18))
            ? "Совет "
            : rallies && rallies.some(r => r.start <= hover && r.end >= hover)
              ? "№" + (rallies.findIndex(r => r.start <= hover && r.end >= hover) + 1) + " "
              : ""}
          {stamp(hover)}
        </output>
      )}
      <div className="now" key={rallies ? -1 : index} aria-hidden="true">
        <b>{rallies ? (practice ? "Запись" : "Матч") : (practice ? "Повтор " : "Розыгрыш ") + (index + 1)}</b>
        <small>{practice ? label : stamp(rallies ? value : elapsed) + " / " + stamp(rallies ? to : length)}</small>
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
        aria-valuetext={label}
        aria-description={"В записи " + at}
        value={value}
        // "change" may follow "input" with React's previous controlled value
        // before the decoder acknowledges the seek. Handle each gesture once.
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse" || e.buttons) return
          const box = e.currentTarget.getBoundingClientRect()
          setHover(from + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * length)
        }}
        onPointerLeave={() => setHover(undefined)}
        onPointerDown={(e) => {
          setHover(undefined)
          if (preview && e.isPrimary && e.button === 0) drag.current = {}
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onBlur={() => {
          // WebKit can blur a focused range between pointerdown and the first input.
          if (drag.current?.time !== undefined) finish()
        }}
        onInput={(e) => {
          const t = Math.max(from, Math.min(+e.currentTarget.value, to - 1 / 60))
          if (preview && drag.current) {
            drag.current.time = t
            preview(t)
          } else seek(t)
        }}
      />
    </div>
  )
}
