import { memo } from "react"
import { curve, line, MID, round, smooth, tape, WIDTH, type Point3, type Project } from "./geometry"

type Space = { project: Project; pose: number; live?: boolean }
const base: Point3[] = [
  [0, 0, 0],
  [WIDTH, 0, 0],
  [WIDTH, 2 * MID, 0],
  [0, 2 * MID, 0],
]

export const Court = memo(function Court({ project, pose, live }: Space) {
  const appear = live ? 1 : smooth(pose * 4)
  const ground = line(project, ...base) + "Z"
  let markings = ""
  for (const x of [0.46, WIDTH - 0.46]) markings += line(project, [x, 0, 0], [x, 2 * MID, 0])
  for (const d of [0.76, MID - 1.98, MID + 1.98, 2 * MID - 0.76]) {
    markings += line(project, [0, d, 0], [WIDTH, d, 0])
  }
  for (const d of [0, 2 * MID]) {
    markings += line(project, [WIDTH / 2, d, 0], [WIDTH / 2, d ? MID + 1.98 : MID - 1.98, 0])
  }
  return (
    <g className="nm-ground">
      {!live && (
        <g className="nm-grid" opacity={1 - smooth(pose * 2.8)}>
          {[1, 2, 3, 4].map((n) => {
            const [x, y] = project(0, MID, n)
            return (
              <g key={n}>
                <text x={x - 12} y={y + 5} textAnchor="end">
                  {n} м
                </text>
                <path d={line(project, [0, MID, n], [WIDTH, MID, n])} />
              </g>
            )
          })}
          {[0, WIDTH / 2, WIDTH].map((x) => (
            <path key={x} d={line(project, [x, MID, 0], [x, MID, 4.3])} />
          ))}
        </g>
      )}
      <g opacity={appear}>
        <path d={ground} className="nm-floor" />
        <path
          d={line(project, [0, MID, 0], [WIDTH, MID, 0], [WIDTH, 2 * MID, 0], [0, 2 * MID, 0]) + "Z"}
          className="nm-far"
        />
        <path d={markings} fill="none" stroke="currentColor" opacity=".56" strokeWidth="1.6" />
        <path d={ground} fill="none" stroke="currentColor" strokeWidth="2.25" />
        <path
          className="nm-cast"
          d={
            line(
              project,
              [0, MID + 0.02, 0],
              [WIDTH, MID + 0.02, 0],
              [WIDTH - 0.48, MID + 0.66, 0],
              [-0.48, MID + 0.66, 0],
            ) + "Z"
          }
        />
      </g>
      {!live && (
        <path
          d={line(project, [-0.23, MID, 0], [WIDTH + 0.23, MID, 0])}
          stroke="currentColor"
          strokeWidth="1.4"
          opacity={1 - appear * 0.78}
        />
      )}
    </g>
  )
})

export const Mesh = memo(function Mesh({ project, pose, live }: Space) {
  const strand = (drop: number) => curve(project, (u) => [WIDTH * u, MID, tape(WIDTH * u) - drop], 18)
  let strings = ""
  for (let i = 1; i < 61; i++) {
    const x = (WIDTH * i) / 61,
      z = tape(x)
    strings += line(project, [x, MID, z], [x, MID, z - 0.76])
  }
  for (let i = 1; i <= 7; i++) strings += strand(i * 0.095)
  const size = live ? 0.65 : 1 - 0.34 * pose
  return (
    <g className="nm-fabric" stroke="currentColor" fill="none" strokeLinejoin="round">
      <path
        d={
          strand(0) +
          curve(project, (t) => [WIDTH * (1 - t), MID, tape(WIDTH * (1 - t)) - 0.76], 18).replace("M", "L") +
          "Z"
        }
        className="nm-weave"
      />
      <path d={strings} opacity={live ? 0.39 : 0.66} strokeWidth={size} />
      <path d={strand(0.76)} strokeWidth={1.6 * size} />
      {[0, WIDTH].map((x) => (
        <g key={x}>
          <path
            d={
              line(
                project,
                [x - 0.1, MID - 0.08, 0],
                [x + 0.1, MID - 0.08, 0],
                [x + 0.1, MID + 0.08, 0],
                [x - 0.1, MID + 0.08, 0],
              ) + "Z"
            }
            strokeWidth={2 * size}
            fill="currentColor"
          />
          <path d={line(project, [x, MID, 0], [x, MID, 1.55])} strokeWidth={4.5 * size} />
        </g>
      ))}
      <path d={strand(0.023)} strokeLinecap="square" strokeWidth={round(6.6 * size)} />
    </g>
  )
})
