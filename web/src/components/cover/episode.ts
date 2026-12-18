// Public EuroGames doubles recording (web/MEDIA.md), second rally only.
// [seconds, ...report.projections[t].slice(1), ...four players' floor UVs in ID order].
// No associated shuttle height, landing point or extrapolated player samples.
const frames = [
  [21.1, 0.3807139, 0.6300095, -0.14777, 0.030301, -0.0459296, 0.6069507, 0.4539773, -0.4121839,
   0.35415, 0.08671, 0.45637, 0.29091, 0.57578, 0.84571, 0.37239, 0.82662],
  [21.2333, 0.3803692, 0.62889, -0.1466903, 0.0291474, -0.045943, 0.6052324, 0.4532202, -0.412637,
   0.36011, 0.09066, 0.4697, 0.26633, 0.6173, 0.85017, 0.38543, 0.81605],
  [21.3667, 0.3802866, 0.6283329, -0.1459652, 0.0280938, -0.0457745, 0.6037062, 0.4527683, -0.4128131,
   0.37237, 0.08973, 0.42039, 0.26281, 0.61613, 0.85378, 0.37539, 0.81376],
  [21.5, 0.3801675, 0.627811, -0.1452652, 0.0270927, -0.0455033, 0.6021796, 0.4523268, -0.4129288,
   0.42913, 0.07676, 0.41512, 0.25929, 0.62165, 0.85216, 0.38641, 0.80411],
  [21.6333, 0.3800375, 0.6272432, -0.1445445, 0.0261099, -0.0453946, 0.6008094, 0.451866, -0.4130589,
   0.45122, 0.07349, 0.40405, 0.25995, 0.61078, 0.85798, 0.37626, 0.77379],
  [21.7667, 0.3798944, 0.6264307, -0.1438343, 0.0252881, -0.0451837, 0.59932, 0.4514328, -0.41343,
   0.45034, 0.0756, 0.40551, 0.25896, 0.61193, 0.85834, 0.34486, 0.75327],
  [21.9, 0.3797785, 0.625925, -0.143302, 0.0244601, -0.0448862, 0.5978801, 0.4511017, -0.4136214,
   0.46103, 0.06934, 0.40833, 0.25751, 0.63191, 0.85831, 0.35124, 0.73109],
  [22.0333, 0.3796679, 0.6254516, -0.1426588, 0.0235876, -0.0445977, 0.5966532, 0.4506797, -0.4136134,
   0.45378, 0.0747, 0.40514, 0.25921, 0.63153, 0.85724, 0.34806, 0.71078],
  [22.1667, 0.3796642, 0.6250233, -0.142215, 0.0229508, -0.0443564, 0.5953527, 0.4505026, -0.4138208,
   0.45628, 0.07371, 0.40917, 0.25793, 0.62599, 0.85872, 0.33153, 0.69199],
  [22.3, 0.3797269, 0.6249304, -0.1419016, 0.0224235, -0.0440056, 0.5944308, 0.4503782, -0.4137498,
   0.4542, 0.07489, 0.40494, 0.26118, 0.6141, 0.86058, 0.32451, 0.67877],
]
export const EPISODE_START = frames[0][0]
export const EPISODE_END = frames[frames.length - 1][0]
const width = 6.1
const length = 13.4
const aspect = 848 / 478
const degrees = Math.PI / 180

// Nearest focal length in server/player_model/net_check.py::vertical for all ten frames.
// It sets the height reconstruction only. The floor is the original homography exactly.
const focal = 0.7908323224349335
const finish = { yaw: 60, elevation: 44, x: 0.495, y: 0.455, scale: 0.057, distance: 42 }

function limit(v: number, lo: number, hi: number) {
  return Number.isNaN(v) ? lo : Math.max(lo, Math.min(hi, v))
}

// Time-aware monotone Hermite interpolation. Slopes vanish at reversals and at
// the two still holds, so both forward playback and reverse scrubbing are C1.
function trace(rows: number[][]) {
  const last = rows.length - 1
  const slopes = rows.map((row, i) => row.map((value, k) => {
    if (!i || i === last || !k) return 0
    const a = rows[i - 1]
    const b = rows[i + 1]
    const left = (value - a[k]) / (row[0] - a[0])
    const right = (b[k] - value) / (b[0] - row[0])
    return left * right > 0 ? 2 * left * right / (left + right) : 0
  }))
  return (time: number) => {
    const t = limit(time, EPISODE_START, EPISODE_END)
    let i = 0
    while (i + 1 < last && t > rows[i + 1][0]) i++
    const a = rows[i]
    const b = rows[i + 1]
    const dt = b[0] - a[0]
    const u = (t - a[0]) / dt
    const blend = u * u * (3 - 2 * u)
    return (k: number) =>
      a[k] + (b[k] - a[k]) * blend +
      dt * u * (1 - u) * ((1 - u) * slopes[i][k] - u * slopes[i + 1][k])
  }
}

const floor = frames.map(([time, ...data]) => [time, ...data.slice(8)])
const measured = trace(floor)
// A spatial overlay may use the same light denoising weights as tracking.ts::soften.
// The first and last poses remain exact. Never use these softened positions for stats.
const visual = trace(floor.map((row, i) => row.map((value, k) =>
  k && i && i < floor.length - 1
    ? 0.54 * value + 0.23 * (floor[i - 1][k] + floor[i + 1][k])
    : value
)))

/** Player IDs are zero-based. Coordinates in metres, starting at the far left corner. */
export function samplePlayers(time: number, mode: "measured" | "visual" = "measured") {
  const value = (mode === "visual" ? visual : measured)(time)
  return [0, 1, 2, 3].map(id => ({
    id,
    x: width * value(1 + 2 * id),
    y: length * value(2 + 2 * id),
  }))
}

// Resolve one calibrated frame into screen centre, metric lens correction and a
// continuously rotatable camera. Gram–Schmidt retains the small measured shear
// instead of forcing the video to match a geometrically perfect court.
const pose = trace(frames.map(([time, a, b, c, d, e, f, g, h]) => {
  const w = 1 + (g + h) * 0.5
  const cx = (c + (a + b) * 0.5) / w
  const cy = (f + (d + e) * 0.5) / w
  const X = [a - 0.5 * g, (d - 0.5 * g) / aspect, focal * g].map(v => v / (w * width))
  const Y = [b - 0.5 * h, (e - 0.5 * h) / aspect, focal * h].map(v => v / (w * length))
  const sx = Math.hypot(...X)
  const x = X.map(v => v / sx)
  const skew = x[0] * Y[0] + x[1] * Y[1] + x[2] * Y[2]
  const perpendicular = Y.map((v, i) => v - x[i] * skew)
  const sy = Math.hypot(...perpendicular)
  const y = perpendicular.map(v => v / sy)
  const sz = sy * Math.sqrt(sx / Math.hypot(...Y))
  // Screen Y points down, so the positive height axis is y cross x.
  const roll = Math.atan2(y[1] * x[2] - y[2] * x[1], y[0] * x[2] - y[2] * x[0])
  const yaw = Math.atan2(x[2], -y[2])
  const elevation = Math.asin(x[0] * y[1] - x[1] * y[0])
  return [time, cx, cy, sx, sy, sz, skew, roll, yaw, elevation]
}))

/**
 * Make one projector per frame. turn is already eased by the motion clock.
 * At 0 match the whole source image. At 1 all ten views share a stable lens.
 * Never clamp the result — the far left corner starts outside the recording.
 */
export function camera(turn: number, time = EPISODE_START) {
  const frame = pose(time)
  const angle = limit(turn, 0, 1)
  const mix = (start: number, end: number) => start + (end - start) * angle
  const cx = mix(frame(1), finish.x) - 0.5
  const cy = mix(frame(2), finish.y) - 0.5
  const sx = mix(frame(3), finish.scale)
  const sy = mix(frame(4), finish.scale)
  const sz = mix(frame(5), finish.scale)
  const skew = mix(frame(6), 0)
  const roll = mix(frame(7), 0)
  const yaw = mix(frame(8), finish.yaw * degrees)
  const elevation = mix(frame(9), finish.elevation * degrees)
  const perspective = mix(1 / focal, 1 / (finish.distance * finish.scale))
  const ca = Math.cos(yaw), sa = Math.sin(yaw)
  const cb = Math.cos(elevation), sb = Math.sin(elevation)
  const cr = Math.cos(roll), sr = Math.sin(roll)
  const ratio = mix(aspect, 16 / 9)
  return (x: number, y: number, z = 0) => {
    const dx = (x - width / 2) * sx + (y - length / 2) * skew
    const dy = (y - length / 2) * sy
    const dz = z * sz
    const right = dx * ca + dy * sa
    const along = dy * ca - dx * sa
    const down = along * sb - dz * cb
    const w = 1 - (along * cb + dz * sb) * perspective
    return {
      x: 0.5 + (cx + right * cr - down * sr) / w,
      y: 0.5 + (cy + (down * cr + right * sr) * ratio) / w,
    }
  }
}

export function project(x: number, y: number, z: number, turn: number, time = EPISODE_START) {
  return camera(turn, time)(x, y, z)
}

/**
 * Make one net-only projector from the current view. At the source angle
 * align the tape with the visible white ridge in the decoded 848 × 478 frame.
 * Floor contact, player tracking and the elevated court stay unchanged.
 * The subpixel correction is specific to this excerpt, never a metric height.
 */
export function projectNet(view: ReturnType<typeof camera>, turn: number) {
  const match = 1 - limit(turn, 0, 1)
  return (x: number, y: number, z = 0) => {
    const p = view(x, y, z)
    if (!match || !z) return p
    const u = limit(x / width, 0, 1)
    // The correction includes the half-pixel origin of the raster image.
    const liftPx = 2 - (1 - u) ** 4
    return { x: p.x, y: p.y - match * liftPx * (z / 1.53) / 478 }
  }
}
