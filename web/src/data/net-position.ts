import { LENGTH, WIDTH, valid, type Track } from "./tracking"

export type FloorPosition = {
  id: number
  name: string
  color: string
  x: number
  depth: number
  opacity: number
  selected: boolean
  distance: number
}

export function netPositions(
  current: Track[],
  names: string[],
  colors: string[],
  selected?: number,
): FloorPosition[] {
  const positions: FloorPosition[] = []
  for (const { foot, opacity } of current) {
    if (!valid(foot) || !Number.isFinite(opacity) || opacity <= 0 || opacity > 1) continue
    const id = foot[1]
    if (!Number.isInteger(id) || !names[id] || !colors[id]) continue
    // Court coordinates start at the far left. Measure depth from the near baseline.
    const depth = (1 - foot[5]) * LENGTH
    positions.push({
      id,
      name: names[id],
      color: colors[id],
      x: foot[4] * WIDTH,
      depth,
      opacity,
      selected: selected === id,
      distance: Math.abs(depth - LENGTH / 2),
    })
  }
  return positions
}
