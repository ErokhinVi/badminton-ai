/** The second take is sampled more densely on the dolly out, the
 * shuttle's turn and the orbit into the original broadcast camera.
 * Keep these knots in sync with the camera bake in the scene source. */
const knots = [
  [.4, 0], [.437, 36], [.463, 45], [.513, 54], [.545, 61],
  [.595, 94], [.606, 100], [.682, 148], [.728, 167], [.83, 234],
  [.872, 252], [.896, 256],
] as const

export const courtStart = knots[0][0]
export const courtCount = knots[knots.length - 1][1] + 1
export const courtPack = 16
export const courtStep = 4

/** This part of the flight holds the lens still. One high-quality still
 * carries the lines and the posts, the WebPs update the moving areas. */
export function onPlate(index: number) {
  return index >= 54 && index <= 137
}

function interpolate(x: number, axis: 0 | 1) {
  const other = axis === 0 ? 1 : 0
  if (x <= knots[0][axis]) return knots[0][other]
  for (let i = 1; i < knots.length; i++) {
    const b = knots[i], a = knots[i - 1]
    if (x <= b[axis]) return a[other] + (b[other] - a[other]) * (x - a[axis]) / (b[axis] - a[axis])
  }
  return knots[knots.length - 1][other]
}

export function courtFrame(scroll: number) {
  return interpolate(scroll, 0)
}
export function courtScroll(frame: number) {
  return interpolate(frame, 1)
}
