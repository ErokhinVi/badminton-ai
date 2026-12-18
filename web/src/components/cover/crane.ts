import { clamp, ease, mix } from "./direction"

// Reconstruct the physical camera of the macro shot at the overlap, then
// continue out to the full-size court. Subject and lens values are in metres.
// World X points across the net. Flight Y and game Y have opposite signs.
export function lens(t: number) {
  const entry = ease(.03, -.33, t)
  const turn = ease(-.04, .655, t)
  const settle = ease(.486, 1, t)
  const push = ease(.04, .39, t)
  const pan = ease(.265, .87, t)
  const crane = ease(.335, 1, t)
  const tilt = ease(.39, .89, t)
  const down = ease(.656, 1, t)
  const rad = Math.PI / 180
  const lift = ease(.58, .626, t) * (1 - ease(.67, .854, t))
  const depth = (f: number, final: number) => f * (final / f) ** crane
  const x = mix(.505 - .052 * t + .019 * entry, .425, push)
  const y = mix(.475 + .044 * t - .011 * entry, .498, push)
  const s = .047 * t * (1 - .055 * t)
  return {
    yaw: rad * (mix(mix(54 + 8 * t - .86 * entry, 69, turn), 60, settle) + 4.3 * lift),
    pitch: rad * mix(mix(mix(23 + 4 * t - .33 * entry, 30, turn), 44, settle), 41.5 + (t - .66) * 9, lift),
    roll: rad * (-2.6 * push * (1 - settle) - .95 * entry + 8.2 * lift),
    cx: mix(x, .495, pan) + .201 * ease(.277, .571, t) * (1 - ease(.571, .94, t)),
    cy: mix(y, .4746875, pan),
    width: depth(.157 * mix(1 - .065 * t + .094 * entry, .801, push), 1 / .057),
    distance: depth(.287 * mix(1 - .111 * t + .127 * entry, .771, push), 42),
    x: -.819657862 * s * (1 - tilt),
    y: (.016 + .244657159 * s) * (1 - tilt),
    z: (.028 - .517980516 * s - .052 * s * s) * (1 - tilt) - 1.524 * down,
  }
}

export type Point = { x: number; y: number }
export type View = (x: number, y: number, z?: number) => Point

// Unit square. Only points in front of the camera have a finite projection.
export function craneCamera(position: number): View {
  const c = lens(clamp(position, -.24, 1))
  // The tracking camera in the report stores its centre before perspective
  // division. Move the lens shift inside the divide once the bake is gone.
  const shift = ease(.60, .98, position)
  const ca = Math.cos(c.yaw), sa = Math.sin(c.yaw)
  const cb = Math.cos(c.pitch), sb = Math.sin(c.pitch)
  const cr = Math.cos(c.roll), sr = Math.sin(c.roll)
  return (x, y, z = 0) => {
    const dx = x - 3.05 - c.x
    const dy = y - 6.7 + c.y
    const dz = z - 1.524 - c.z
    const right = dx * ca + dy * sa
    const along = dy * ca - dx * sa
    const down = along * sb - dz * cb
    const depth = c.width * Math.max(.02, 1 - (along * cb + dz * sb) / c.distance)
    const shiftScale = (c.width / depth - 1) * shift
    return {
      x: c.cx + (c.cx - .5) * shiftScale + (right * cr - down * sr) / depth,
      y: c.cy + (c.cy - .5) * shiftScale + (down * cr + right * sr) / depth,
    }
  }
}
