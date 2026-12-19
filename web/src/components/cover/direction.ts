/** One reversible playhead. All input is native scroll distance, including touch and keyboard. */
export const ENTRY = 48
export const CRANE = 192
export const COUNT = ENTRY + CRANE + 1
export const JOIN = .58
export const inkStart = .459
export const inkEnd = .542
// Pause after the shuttle clears the racket, when both pairs and its path are readable.
export const wideStop = .606
export const contact = 21.1
export const reach = 21.9

export function clamp(n: number, lo = 0, hi = 1) {
  return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo))
}
export function mix(from: number, to: number, t: number) {
  return from + (to - from) * t
}
export function ease(a: number, b: number, n: number) {
  const x = clamp((n - a) / (b - a))
  return Math.min(1, x ** 3 * (10 + x * (-15 + 6 * x)))
}

// On accelerated WebKit canvases a near-zero globalAlpha can paint a linear
// gradient at full strength. Drop less than 1/8 of one 8-bit channel step.
export function inkOpacity(value: number) {
  return value >= 1 / 2048 ? Math.min(value, 1) : 0
}

// Quintic ramps joined by a constant-velocity segment. Integrating rather
// than easing each shot separately preserves velocity over the edits.
export function scrub(t: number, entry = .14, exit = .24) {
  const x = clamp(t)
  const ramp = (u: number) => u ** 4 * (2.5 + u * (-3 + u))
  const distance = 1 - (entry + exit) / 2
  if (x < entry) return entry * ramp(x / entry) / distance
  if (x > 1 - exit) return 1 - exit * ramp((1 - x) / exit) / distance
  return (x - entry / 2) / distance
}

// A frame covers less physical time during the rapid pull-back. This mapping
// and its inverse are shared with the camera bake in the Blender source.
export function timeAt(frame: number) {
  const x = clamp(frame, 0, COUNT - 1) - ENTRY
  if (x < 0) return .24 * x / ENTRY
  const u = x / CRANE
  return JOIN * u * (1.4 - .4 * u)
}
export function frameAt(time: number) {
  const t = clamp(time, -.24, JOIN)
  if (t <= 0) return ENTRY + ENTRY * t / .24
  return ENTRY + CRANE * (1.4 - Math.sqrt(1.96 - 1.6 * t / JOIN)) / .8
}

// The first 1.24 s and a simultaneous scroll share the same camera.
// Retire the entry offset before the net comes into view.
export function flightTime(t: number, entry: number) {
  return t - .24 * (1 - scrub(entry, .095, .364)) * (1 - ease(0, .34, t))
}

// Space the frames by a combination of rail distance and the logarithm of
// the field width. The latter grows by two orders of magnitude in the reveal.
export function progressAt(t: number) {
  return .55 * t + .45 * ease(.335, 1, t)
}
export function craneTime(progress: number) {
  if (progress <= 0) return 0
  if (progress >= 1) return 1
  if (progress < .335 * .55) return progress / .55
  let a = .335
  let b = 1
  for (let i = 0; i < 22; i++) {
    const t = (a + b) * .5
    if (progressAt(t) < progress) a = t
    else b = t
  }
  return (a + b) * .5
}

// Match the lens to scroll distance. Both terms are constant outside
// the pull-back, so camera, chapter links and replay have the same stops.
// The small advance spends less scroll on the unoccupied strip of net.
export function presentation(p: number) {
  const opening = scrub((p - .21) / .1, .29, .33)
  // The glide ends before the strike clock starts at .52.
  const players = scrub((p - .31) / .206, .17, .22)
  return p + .086 * (opening - players)
}

export function shot(position: number) {
  const p = clamp(position)
  const flight = craneTime(scrub(p / .51, .025, .24))
  return {
    p,
    flight,
    frame: frameAt(flight),
    angle: 1 - ease(.666, .896, p),
    clock: mix(contact, reach, scrub((p - .52) / .252, .21, .29)),
    light: ease(.436, .553, p) * (1 - ease(.677, .835, p)),
    photo: scrub((p - .858) / .136, .335, .335),
    ink: 1 - ease(.890, .986, p),
    title: chapter(p),
  }
}

// Reserve the start of the existing scroll rail for the equipment. Rejoin
// the normal lens with identical position and velocity before chapter two.
export function studioFlight(p: number) {
  return craneTime(scrub(p * ease(.08, .31, p) / .51, .025, .24))
}

// The camera can rest between any two frames. Reading copy always comes to
// rest on a single title, even when the scroll gesture ends inside a cut.
export function chapter(p: number, last?: number) {
  // Clear the long title before the far court reaches the left column.
  if (p < (last === 0 ? .35 : last === 1 ? .336 : .344)) return 0
  if (p > (last === 1 ? .772 : last === 2 ? .752 : .762)) return 2
  return 1
}

// Lead the title into the open space without crossing the visitor's
// intended stop. A shared pose always lands on the same caption.
export function readingPoint(cursor: Spring, target: number) {
  const { value, speed } = cursor
  const lead = speed * .174
  return value + (value < .5
    ? clamp(target - value, 0, Math.max(0, lead))
    : clamp(target - value, Math.min(0, lead), 0))
}

export function captions(progress: number) {
  return [0, 1, 2].map(i => 1 - ease(.04, .634, Math.abs(progress * 2 - i)))
}

// The lunging player appears first. Source-over gives 2a − edge at the
// player, so the two ends of the mask average to the intended opacity a.
export function photoMask(a: number) {
  const edge = a <= .25 ? 0 : a >= .75 ? 2 * a - 1 : 2 * (a - .25) ** 2
  const focus = a >= .75 ? 1 : 2 * (a - edge) / (1 - edge)
  return { edge, focus }
}

export type Shot = ReturnType<typeof shot>
export type Spring = { value: number; speed: number }

// Closed-form critically damped unit-mass spring. Carry velocity through
// direction changes. A moving rest point limits speed after a jump (End,
// trackpad fling) without intercepting scrolling or queuing an animation.
export function follow(state: Spring, goal: number, seconds: number, omega = 15, topSpeed = 1.22): Spring {
  const t = clamp(seconds, 0, .05)
  const target = clamp(goal)
  if (t <= 0) return state
  const rest = clamp(target, state.value - 2 * topSpeed / omega, state.value + 2 * topSpeed / omega)
  const delta = state.value - rest
  const tangent = state.speed + omega * delta
  const decay = Math.exp(-omega * t)
  const value = rest + (delta + tangent * t) * decay
  const speed = (state.speed - omega * tangent * t) * decay
  if (value < 0 || value > 1) return { value: clamp(value), speed: 0 }
  if (Math.abs(value - target) < .00004 && Math.abs(speed) < .0008) return { value: target, speed: 0 }
  return { value, speed }
}

/** A small gesture follows the user's wheel. For large jumps, leave
 * enough time to see the player move before revealing the recording. */
function cameraSpeed(at: number) {
  // Distance along the track per second. Decelerate at the tape and the
  // contact, release in the empty space between, then land on the film.
  let speed = mix(.36, .179, ease(.119, .196, at))
  speed = mix(speed, .542, ease(.289, .425, at))
  speed = mix(speed, .216, ease(.435, .55, at))
  speed = mix(speed, .342, ease(.695, .837, at))
  return mix(speed, .25, ease(.82, .92, at))
}

export function cameraStep(cursor: Spring, target: number, elapsed: number, beyond = 0): Spring {
  // The speed limit moves with the lens. Bound the integration step
  // so a busy phone covers the same distance. Only paint once per rAF.
  const dt = clamp(elapsed, 0, .05)
  const steps = Math.max(1, Math.ceil(dt * 240))
  for (let i = 0; i < steps; i++) {
    const gap = Math.abs(target - cursor.value)
    // Even a jump back to the top should hold the photographic dissolve.
    const gain = mix(.415, .083, ease(.806, .88, cursor.value))
    const catchUp = 1 + gain * ease(.2, .6, gap)
    const speed = cameraSpeed(cursor.value + cursor.speed * .025) * catchUp + beyond * .94
    cursor = follow(cursor, target, dt / steps, 21, speed)
  }
  return cursor
}
