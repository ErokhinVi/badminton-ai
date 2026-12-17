"use client"
import { useMemo, useRef, type MouseEvent, type RefObject } from "react"
import { Rotate3D } from "lucide-react"
import { camera, line, MID, W, H } from "./geometry"
import { MotionPlayer } from "./marker"
import { useCamera } from "./motion"
import { Court, Mesh } from "./court"

type Dot = {
  id: number
  x: number
  depth: number
  distance: number
  opacity: number
  color: string
  name: string
}
type Props = {
  initialPose?: number
  poseMemory?: RefObject<number | undefined>
  players: Dot[]
  names: string[]
  colors: string[]
  selected: number
  onSelect: (id: number) => void
  onToggle?: () => void
  connection?: [number, number]
}
const formatter = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const metres = (v: number) => formatter.format(Math.round(v * 1e8) / 1e8)

export function LiveCourt({
  players,
  names,
  colors,
  selected,
  onSelect,
  onToggle,
  connection,
  initialPose,
  poseMemory,
}: Props) {
  const box = useRef<HTMLDivElement>(null)
  const { pose, move } = useCamera(box, true, initialPose, poseMemory)
  const { project } = useMemo(() => camera(pose, true), [pose])
  const player = players.find((p) => p.id === selected && p.opacity > 0.85)
  const mate = connection?.map((id) => players.find((p) => p.id === id && p.opacity > 0.85))
  const depth = player ? project(player.x, MID, 0) : undefined
  const heading = player ? metres(player.distance) + " м до сетки" : "Позиция не определена"
  function respond(e: MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const scale = Math.min(rect.width / W, rect.height / H)
    const mx = e.clientX - rect.x - rect.width / 2
    const my = e.clientY - rect.y - rect.height / 2
    let best = Math.max(19, scale * 29)
    let target: number | undefined
    for (const p of players) {
      const [x, y] = project(p.x, p.depth, 0)
      const dist = Math.hypot((x - W / 2) * scale - mx, (y - H / 2 - 24) * scale - my)
      if (dist < best && p.opacity > 0.25) {
        target = p.id
        best = dist
      }
    }
    if (target !== undefined) onSelect(target)
    else onToggle?.()
  }
  const dots = (far: boolean) =>
    players
      .filter((p) => p.depth >= MID === far)
      .map((p) => (
        <MotionPlayer
          key={p.id}
          position={project(p.x, p.depth, 0)}
          id={p.id}
          color={p.color}
          opacity={p.opacity}
          active={p.id === selected}
        />
      ))
  return (
    <div ref={box} className="nm-live" role="group" aria-label="Позиции игроков на корте">
      <div className="nm-live-body">
        <div className="nm-live-data">
          <div className="nm-live-person" title={names[selected]}>
            {names[selected]}
          </div>
          <div className="nm-live-number" aria-live="off">
            {player ? (
              <>
                {metres(player.distance)}
                <span> м</span>
              </>
            ) : (
              "—"
            )}
          </div>
          <div className="nm-live-label">{player ? "до сетки" : "нет замера"}</div>
          <div className="nm-live-choice" role="group" aria-label="Чья дистанция до сетки">
            {names.map((name, i) => (
              <button
                type="button"
                aria-label={i + 1 + " " + name + ", расстояние до сетки"}
                title={name}
                key={i}
                aria-pressed={i === selected}
                onClick={() => onSelect(i)}
              >
                <span style={{ backgroundColor: colors[i] }}>{i + 1}</span> <span>{name}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="nm-live-plot">
          <svg
            viewBox={"0 0 " + W + " " + H}
            role="img"
            aria-label={names[selected] + ". " + heading}
            data-pose={pose.toFixed(3)}
            onClick={respond}
          >
            <Court project={project} pose={pose} live />
            {mate && mate[0] && mate[1] && (
              <path
                className="nm-pair-line"
                d={line(project, [mate[0].x, mate[0].depth, 0], [mate[1].x, mate[1].depth, 0])}
              />
            )}
            {player && depth && (
              <g className="nm-on-ground">
                <path d={line(project, [player.x, player.depth, 0], [player.x, MID, 0])} />
                <circle cx={depth[0]} cy={depth[1]} r="5" />
              </g>
            )}
            {dots(true)}
            <Mesh project={project} pose={pose} live />
            {dots(false)}
          </svg>
          <button
            type="button"
            className="nm-view-btn"
            aria-label="Повернуть корт"
            title="Повернуть корт"
            onClick={() => move.current(pose > 0.5 ? 0 : 1)}
          >
            <Rotate3D size={18} />
          </button>
        </div>
      </div>
    </div>
  )
}
