import { Vector3 } from "three/src/math/Vector3.js"
import {
  clamp,
  curve,
  line,
  MID,
  sample,
  smooth,
  tape,
  type Point3,
  type Project,
  type Rally,
} from "./geometry"

// The cork leads the flight. Its skirt is drawn in the same 3D space as the
// arc, so even a shot straight towards the lens has a visible change of pose.
function Shuttle({ project, r, hit, t }: { project: Project; r: Rally; hit: number; t: number }) {
  const pos = sample(r, hit, t)
  const [x, y] = project(...pos)
  const normal = new Vector3(...sample(r, hit, t + 0.001))
    .sub(new Vector3(...sample(r, hit, t - 0.001)))
    .normalize()
  const across = new Vector3(-normal.y, normal.x, 0).normalize()
  const up = new Vector3().crossVectors(normal, across)
  const tail = new Vector3()
  function ring(radius: number, length: number, u: number): Point3 {
    const theta = (u + t * 0.7) * Math.PI * 2
    tail
      .set(...pos)
      .addScaledVector(normal, -length)
      .addScaledVector(across, Math.cos(theta) * radius)
      .addScaledVector(up, Math.sin(theta) * radius)
    return [tail.x, tail.y, tail.z]
  }
  let feathers = ""
  for (let i = 0; i < 16; i++) {
    feathers += line(project, ring(0.04, 0.055, i / 16), ring(0.091, 0.218, (i + 0.4) / 16))
  }
  return (
    <g className="nm-shuttle" aria-hidden="true">
      <path d={feathers} strokeWidth="1.15" />
      <path d={curve(project, (u) => ring(0.09, 0.216, u), 24) + "Z"} strokeWidth="1.6" />
      <circle cx={x} cy={y} r={5.8} strokeWidth="1.8" />
    </g>
  )
}

type Event = { point: Point3; height: number; time: number }
export function Flight({
  project,
  pose,
  r,
  hit,
  cursor,
  events,
  hot,
  far,
}: {
  project: Project
  pose: number
  r: Rally
  hit: number
  cursor: number
  events: Event[]
  hot: number | null
  far: boolean
}) {
  const t = clamp((cursor - r.times[hit]) / r.hits[hit])
  const point = (u: number) => sample(r, hit, u)
  const focus = events[hit].point
  const [fx, fy] = project(...focus)
  const base: Point3 = [focus[0], MID, tape(focus[0])]
  const [bx, by] = project(...base)
  const [x, d] = point(t)
  const [sx, sy] = project(x, d, 0)
  const cross = (events[hit].time - r.times[hit]) / r.hits[hit]
  const before = r.path[hit][0] > MID === far
  const from = before ? 0 : cross
  const to = before ? cross : 1
  const trace = (p: number) => curve(project, (u) => point(from + (to - from) * u), 30, p)
  return (
    <>
      {far && (
        <g opacity={smooth(pose * 3)}>
          <path
            className="nm-footprint"
            d={curve(
              project,
              (u) => {
                const [x, d] = point(u)
                return [x, d, 0]
              },
              4,
            )}
          />
          {[0, 1].map((u) => {
            const [x, d, z] = point(u)
            const [mx, my] = project(x, d, 0)
            return (
              <g key={u}>
                <path className="nm-axis" d={line(project, [x, d, 0], [x, d, z])} />
                <ellipse cx={mx} cy={my} rx="4" ry="2.4" fill="currentColor" />
              </g>
            )
          })}
          <ellipse cx={sx} cy={sy} rx="7" ry="3" className="nm-cast" />
        </g>
      )}
      <path className="nm-unplayed" d={trace(1)} />
      {t > from && <path className="nm-played" d={trace(clamp((t - from) / (to - from)))} />}
      {!far && (
        <>
          {events.map(({ point: p }, i) => {
            const [x, y] = project(...p)
            return i === hit ? null : (
              <circle key={i} className="nm-ghost" cx={x} cy={y} r={i === hot ? 9 : 5.7} />
            )
          })}
          <g className="nm-measure">
            <path d={"M" + fx + "," + fy + "L" + bx + "," + by + "m-7,0h14"} />
            <circle cx={fx} cy={fy} r="13" className="nm-cross" />
            <circle r="5.6" cx={fx} cy={fy} fill="currentColor" stroke="none" />
          </g>
        </>
      )}
      {d > MID === far && <Shuttle project={project} r={r} hit={hit} t={t} />}
    </>
  )
}
