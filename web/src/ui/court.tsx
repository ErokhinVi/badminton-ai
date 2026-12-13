import type { XY, Foot } from "@/data/game"
const palette = ["var(--pin)", "var(--mint)", "var(--coral)", "var(--sky)"]
export function playerColors(me: number | null, mate: number | null, count: number) {
  let opponent = 2
  return Array.from(
    { length: count },
    (_, i) => palette[me === null ? i : i === me ? 0 : i === mate ? 1 : opponent++],
  )
}
export function fit(corners: XY[]) {
  const distance = Math.max(...corners.flat().map((n) => Math.abs(n - 0.5)))
  return Math.min(1, 0.41 / Math.max(0.01, distance))
}

import { mapPoint, short, long, singles } from "@/data/geometry"
export function CourtLines({ corners, grid }: { corners: XY[]; grid: boolean }) {
  const at = (x: number, y: number) =>
    mapPoint(corners, [x, y])
      .map((n) => n * 100)
      .join(",")
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polygon
        points={corners.map(([x, y]) => [x * 100, y * 100].join(",")).join(" ")}
        vectorEffect="non-scaling-stroke"
        strokeWidth="2"
        fill={grid ? "var(--fog)" : "none"}
        stroke="var(--pin)"
      />
      {grid && (
        <>
          <path
            d={"M" + at(0, 0.5) + " L" + at(1, 0.5)}
            vectorEffect="non-scaling-stroke"
            strokeWidth={2}
            strokeDasharray="5 3"
            stroke="var(--bright)"
          />
          <path
            d={
              [long, short, 1 - short, 1 - long].map((y) => "M" + at(0, y) + " L" + at(1, y)).join(" ") +
              " M" +
              at(singles, 0) +
              " L" +
              at(singles, 1) +
              " M" +
              at(1 - singles, 0) +
              " L" +
              at(1 - singles, 1) +
              " M" +
              at(0.5, 0) +
              " L" +
              at(0.5, short) +
              " M" +
              at(0.5, 1 - short) +
              " L" +
              at(0.5, 1)
            }
            vectorEffect="non-scaling-stroke"
            strokeWidth={1.5}
            stroke="var(--pin)"
            opacity=".8"
          />
        </>
      )}
    </svg>
  )
}
export function MiniCourt({
  current,
  colors,
  selected,
}: {
  current: Foot[]
  colors: string[]
  selected?: number
}) {
  return (
    <svg
      viewBox="-8 -8 552 260"
      className="mini"
      aria-label="Игроки на корте. Дальняя сторона слева."
      role="img"
    >
      <rect x="-8" y="-8" width="552" height="260" rx="8" fill="var(--wood)" />
      <path
        d="M0 0H536V244H0Z M0 18H536M0 226H536 M30 0V244 M506 0V244 M189 0V244 M347 0V244 M0 122H189 M347 122H536"
        strokeWidth="2"
        stroke="var(--chalk)"
        fill="none"
      />
      <path d="M268 0V244" stroke="var(--bright)" strokeWidth="4" strokeDasharray="8 6" />
      {selected !== undefined && (
        <rect
          x={(Math.floor(selected / 2) * 536) / 6}
          y={selected % 2 === 0 ? 122 : 0}
          width={536 / 6}
          height={122}
          fill="var(--pin)"
          fillOpacity=".22"
          stroke="var(--pin)"
          strokeWidth="4"
        />
      )}
      {current.map(
        ([, id, , , x, y]) =>
          x !== null &&
          y !== null && (
            <circle
              key={id}
              cx={y * 536}
              cy={(1 - x) * 244}
              r="14"
              fill={colors[id]}
              stroke="var(--dark)"
              strokeWidth="3"
            />
          ),
      )}
    </svg>
  )
}
