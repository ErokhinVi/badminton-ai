import type { XY } from "./geometry"

export function MotionPlayer({
  position: [x, y],
  color,
  id,
  active,
  opacity,
}: {
  position: XY
  color: string
  id: number
  active: boolean
  opacity: number
}) {
  return (
    <g transform={"translate(" + x + " " + y + ")"} opacity={opacity} className="nm-player" data-player={id}>
      <ellipse cx="0" cy="2" rx="19" ry="7" className="nm-cast" />
      {active && <ellipse rx="25" ry="11" stroke={color} fill="none" strokeWidth="2.5" />}
      <path d="M0 -16 V0" stroke={color} strokeWidth="4" />
      <circle cy="-24" r="18" fill={color} />
      <text x="0" y="-24" textAnchor="middle" dominantBaseline="central">
        {id + 1}
      </text>
    </g>
  )
}
