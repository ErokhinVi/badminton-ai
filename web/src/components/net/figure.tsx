"use client"
import { useEffect, useMemo, type MouseEvent, type RefObject } from "react"
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import { Box, ScanLine } from "lucide-react"
import { camera, crossing, H, MID, W, type Rally } from "./geometry"
import { useCamera } from "./motion"
import { keyboardNavigation } from "./focus"
import { Court, Mesh } from "./court"
import { Flight } from "./flight"

const names: Record<string, [string, string]> = {
  Диагональ: ["Вы бьете по диагонали", "Соперник бьет по диагонали"],
  "К сетке": ["Вы играете к сетке", "Соперник играет к сетке"],
  Высокий: ["Ваш высокий удар", "Высокий удар соперника"],
  Плоский: ["Ваш плоский удар", "Плоский удар соперника"],
  Укороченный: ["Ваш укороченный удар", "Соперник укорачивает"],
  Глубокий: ["Вы играете под заднюю линию", "Соперник играет под заднюю линию"],
  Подача: ["Ваша подача", "Подача соперника"],
  Добивание: ["Вы добиваете волан", "Соперник добивает волан"],
}

export function describe(r: Rally, i: number) {
  const local = r.path[i][0] < MID
  const label = r.labels[i]
  return (
    names[label]?.[local ? 0 : 1] ?? (local ? "Ваш " + label.toLocaleLowerCase("ru") : label + " соперника")
  )
}

export function Figure({
  hot,
  hover,
  track,
  r,
  events,
  hit,
  seek,
  cursor,
  initialAngle,
  onAngle,
}: {
  hot: number | null
  hover: (value: number | null) => void
  initialAngle?: number
  onAngle?: (court: boolean) => void
  track: RefObject<HTMLElement | null>
  r: Rally
  events: ReturnType<typeof crossing>[]
  hit: number
  seek: (time: number) => void
  cursor: number
}) {
  const { pose, move } = useCamera(track, false, initialAngle)
  const court = pose >= 0.5
  useEffect(() => {
    onAngle?.(court)
  }, [court, onAngle])
  const { project } = useMemo(() => camera(pose), [pose])
  useEffect(() => {
    hover(null)
  }, [hover, r, pose])
  function closest(event: MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const scale = Math.min(rect.width / W, rect.height / H)
    const mx = event.clientX - rect.x - rect.width / 2
    const my = event.clientY - rect.y - rect.height / 2
    let best = 28,
      which: number | null = null
    for (let i = 0; i < events.length; ++i) {
      const [x, y] = project(...events[i].point)
      const distance = Math.hypot((x - W / 2) * scale - mx, (y - H / 2) * scale - my)
      if (distance < best) {
        best = distance
        which = i
      }
    }
    return which
  }
  const picked = hot !== null ? events[hot] : null
  const flight = { pose, project, hit, cursor, r, events, hot }
  return (
    <div className="nm-figure">
      <svg
        className="nm-plot"
        viewBox={"0 0 " + W + " " + H}
        role="slider"
        tabIndex={0}
        data-pose={pose.toFixed(3)}
        data-hot={!!picked}
        aria-label="Удар на схеме"
        aria-valuemin={1}
        aria-valuemax={r.hits.length}
        aria-valuenow={hit + 1}
        aria-valuetext={describe(r, hit) + ", " + events[hit].height + " см над сеткой"}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse") hover(closest(e))
        }}
        onPointerLeave={() => hover(null)}
        onClick={(e) => {
          const i = closest(e)
          if (i !== null) seek(events[i].time)
          hover(null)
        }}
        onKeyDown={(e) => {
          const next: Record<string, number> = {
            ArrowRight: hit + 1,
            ArrowUp: hit + 1,
            ArrowDown: hit - 1,
            ArrowLeft: hit - 1,
            Home: 0,
            End: events.length - 1,
          }
          if (next[e.key] === undefined || e.altKey || e.ctrlKey || e.metaKey) return
          e.preventDefault()
          hover(null)
          seek(events[Math.max(0, Math.min(next[e.key], events.length - 1))].time)
        }}
      >
        <g aria-hidden="true">
          <Court project={project} pose={pose} />
          <Flight {...flight} far />
          <Mesh project={project} pose={pose} />
          <Flight {...flight} far={false} />
          {picked && (
            <circle
              className="nm-hover"
              cx={project(...picked.point)[0]}
              cy={project(...picked.point)[1]}
              r="18"
            />
          )}
        </g>
      </svg>
      <div className="nm-legend">
        <ToggleGroup
          {...keyboardNavigation}
          className="nm-camera"
          aria-label="Ракурс"
          value={[pose < 0.5 ? "front" : "court"]}
        >
          <Toggle value="front" onClick={() => move.current(0)}>
            <ScanLine size={16} />
            Сетка
          </Toggle>
          <Toggle value="court" onClick={() => move.current(1)}>
            <Box size={16} />
            Корт в 3D
          </Toggle>
        </ToggleGroup>
        <span className="nm-hint">
          {picked ? (
            r.labels[hot!] + ", " + picked.height + " см"
          ) : (
            <>
              <span className="nm-scroll">
                <span>
                  {court ? "Прокрутите вверх, чтобы вернуться к сетке" : "Прокрутите вниз, чтобы увидеть корт"}
                </span>
                <span>{court ? "Листайте вверх" : "Листайте вниз"}</span>
              </span>
              <span className="nm-static">{court ? "Вид сбоку" : "Вид спереди"}</span>
            </>
          )}
        </span>
      </div>
    </div>
  )
}
