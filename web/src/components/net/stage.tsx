"use client"
import { useMemo, useRef, useState, type ReactNode } from "react"
import { Slider } from "@base-ui/react/slider"
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react"
import { Figure, describe } from "./figure"
import { crossing, shotAt, type Rally } from "./geometry"

export type Demo = {
  r: Rally
  rally: number
  cursor: number
  moving: boolean
  speed: number
  initialAngle?: number
  onAngle?: (court: boolean) => void
  play: () => void
  seek: (time: number) => void
  setRally: (next: number) => void
  changeSpeed: () => void
}

const games = ["Первый гейм", "Второй гейм", "Третий гейм"]
const seconds = (t: number) => (t / 10).toFixed(1).replace(".", ",")

function Playbar({ demo, hit }: { demo: Demo; hit: number }) {
  const { moving, play, r, cursor, speed, changeSpeed, seek } = demo
  const ended = cursor >= r.end
  const label = moving ? "Пауза" : ended ? "Сначала" : "Воспроизвести"
  return (
    <div className="nm-playbar">
      <div className="nm-steps">
        <button
          type="button"
          className="nm-skip"
          disabled={cursor <= 0}
          title="Предыдущий удар"
          aria-label="Предыдущий удар"
          onClick={() => seek(r.times[cursor - r.times[hit] > 0.9 ? hit : Math.max(0, hit - 1)])}
        >
          <SkipBack size={16} fill="currentColor" />
        </button>
        <button type="button" className="nm-go" title={label} aria-label={label} onClick={play}>
          {moving ? (
            <Pause size={18} fill="currentColor" />
          ) : ended ? (
            <RotateCcw size={19} />
          ) : (
            <Play size={18} fill="currentColor" />
          )}
        </button>
        <button
          type="button"
          className="nm-skip"
          disabled={ended}
          title="Следующий удар"
          aria-label="Следующий удар"
          onClick={() => seek(r.times[hit + 1])}
        >
          <SkipForward size={16} fill="currentColor" />
        </button>
      </div>
      <span className="nm-clock" title={seconds(cursor) + " из " + seconds(r.end) + " с"}>
        {seconds(cursor)}
        <span> из {seconds(r.end)}</span> с
      </span>
      <Slider.Root
        min={0}
        step={1}
        max={r.end}
        value={cursor}
        onValueChange={(v) => seek(v)}
        className="nm-slider"
        aria-label="Время розыгрыша"
        thumbAlignment="edge"
      >
        <Slider.Control className="nm-seek">
          <Slider.Track className="nm-line">
            <Slider.Indicator className="nm-past" />
            {r.times.slice(1, -1).map((t) => (
              <span className="nm-tick" key={t} style={{ left: (t * 100) / r.end + "%" }} />
            ))}
            <Slider.Thumb
              aria-label="Позиция повтора"
              getAriaValueText={(_, v) => seconds(v) + " из " + seconds(r.end) + " с"}
              className="nm-knob"
            />
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>
      <button
        className="nm-rate"
        type="button"
        title="Изменить скорость"
        aria-label={"Скорость примера " + String(speed).replace(".", ",")}
        onClick={changeSpeed}
      >
        {String(speed).replace(".", ",")}×
      </button>
    </div>
  )
}

export function NetStage({
  demo,
  header,
  studio = false,
}: {
  demo: Demo
  header: ReactNode
  studio?: boolean
}) {
  const { r, cursor, seek, setRally, rally } = demo
  const track = useRef<HTMLElement>(null)
  const hit = shotAt(r, cursor)
  const events = useMemo(() => r.hits.map((_, i) => crossing(r, i)), [r])
  const height = events[hit].height
  const Value = studio ? "h1" : "div"
  const [hot, hover] = useState<number | null>(null)
  return (
    <section
      ref={track}
      className="nm-track"
      aria-label="Учебный розыгрыш"
      data-demo={studio ? "studio" : "example"}
    >
      <div className="nm-pin">
        {header}
        <div className="nm-desk">
          <div className="nm-readout">
            <div className="nm-stroke">{describe(r, hit)}</div>
            <Value
              role={studio ? undefined : "group"}
              className="nm-value"
              aria-label={height + " см над лентой"}
            >
              <span key={rally + "-" + hit} className="nm-digits">
                {height}
              </span>
              <span className="nm-unit">см</span>
            </Value>
            <div className="nm-caption" aria-hidden="true">
              над лентой
            </div>
            <div className="nm-list" role="group" aria-label="Просвет над лентой">
              {events.map((event, i) => (
                <button
                  key={i}
                  type="button"
                  aria-pressed={i === hit}
                  data-preview={i === hot}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") hover(i)
                  }}
                  onPointerLeave={() => hover(null)}
                  onFocus={(e) => {
                    if (e.currentTarget.matches(":focus-visible")) hover(i)
                  }}
                  onBlur={() => hover(null)}
                  aria-description={describe(r, i) + ", " + seconds(event.time) + " с"}
                  onClick={() => seek(event.time)}
                >
                  <span>{r.labels[i]}</span> <span>{event.height} см</span>
                </button>
              ))}
            </div>
          </div>
          <div className="nm-chart">
            <div className="nm-match">
              <span className="nm-sample">Учебный пример</span>
              <span className="nm-game">{games[r.game]}</span>
              <strong role="img" aria-label={"Счёт после розыгрыша " + r.score}>
                {r.score}
              </strong>
              <div className="nm-switch">
                <button
                  type="button"
                  aria-label={studio ? "Предыдущий розыгрыш" : "Предыдущий пример"}
                  onClick={() => setRally(rally - 1)}
                >
                  <ChevronLeft size={17} />
                </button>
                <button
                  type="button"
                  aria-label={studio ? "Следующий розыгрыш" : "Следующий пример"}
                  onClick={() => setRally(rally + 1)}
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
            <Figure
              hot={hot}
              hover={hover}
              initialAngle={demo.initialAngle}
              onAngle={demo.onAngle}
              track={track}
              r={r}
              events={events}
              hit={hit}
              seek={seek}
              cursor={cursor}
            />
          </div>
          <div className="nm-foot">
            <h2>{r.name}</h2>
            <Playbar demo={demo} hit={hit} />
          </div>
        </div>
      </div>
    </section>
  )
}
