import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

// Run the same pure TypeScript modules on Node 22, independent of the current directory.
function source(name) {
  const path = new URL("../src/components/cover/" + name + ".ts", import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })
  return import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"))
}

const { camera, project, projectNet, samplePlayers, EPISODE_START: start, EPISODE_END: end } = await source(
  "episode",
)
const { posesAt, silhouettes } = await source("athletes")
const { report } = JSON.parse(readFileSync(new URL("../public/analysis.json", import.meta.url), "utf8"))
const frames = report.projections.filter(([t]) => t >= start && t <= end)
const W = 848, H = 478
const corners = [[0, 0], [6.1, 0], [6.1, 13.4], [0, 13.4]]
const tape = [[0, 6.7, 1.55], [3.05, 6.7, 1.524], [6.1, 6.7, 1.55]]
const anchors = [...corners, ...tape]
const pixels = (a, b) => Math.hypot((a.x - b.x) * W, (a.y - b.y) * H)
const separation = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]))
const near = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) < eps, a + " vs " + b)
const sample = (n, lo = 0, hi = 1) => Array.from({ length: n + 1 }, (_, i) => lo + ((hi - lo) * i) / n)
const seconds = (n) => sample(n, start, end)

test("Both editorial targets are on the correct side of the floor, independent of shuttle height", () => {
  for (const [i, row] of report.rallies.slice(0, 2).entries()) {
    const { time, to: [x, y] } = row.review.cue
    const [ts, a, b, c, d, e, f, g, h] = report.projections.reduce((m, n) =>
      Math.abs(m[0] - time) <= Math.abs(n[0] - time) ? m : n)
    assert.ok(Math.abs(ts - time) < .085)
    const r = a - g * x, s = b - h * x, u = d - g * y, v = e - h * y
    const det = r * v - s * u
    const side = ((x - c) * v - (y - f) * s) / det
    const depth = (r * (y - f) - u * (x - c)) / det
    assert.ok(side > 0 && side < 1)
    assert.ok(i === 0 ? depth > 0 && depth < .5 : depth > .5 && depth < 1)
    if (!i) assert.ok(side < .25, "The attack cue points at the near sideline")
  }
})

test("The cover follows the two near players in the second rally of the public doubles recording", () => {
  const rally = report.rallies[1]
  assert.equal(start, 21.1)
  assert.equal(end, 22.3)
  assert.ok(rally.start <= start && end <= rally.end)
  assert.equal(rally.win, true, "The same player served again from the other box")
  assert.equal(rally.review.outcome, rally.win)
  assert.equal(rally.estimate.win, rally.win)
  const { cue } = rally.review
  assert.ok(start <= cue.time && cue.time <= end)
  assert.equal(cue.player, report.me)
  assert.equal(cue.skill, "step")

  const initial = samplePlayers(start)
  const final = samplePlayers(end)
  for (const id of [report.me, report.mate]) {
    assert.ok(initial[id].y > 8.68, "Both partners start behind the short service line")
  }
  assert.ok(final[report.me].y < initial[report.me].y)
  assert.ok(final[report.me].y < final[report.mate].y)
})

test("The source view matches the recorded floor, including the off-screen corner and every player", () => {
  assert.equal(frames.length, 10)
  for (const [t, a, b, c, d, e, f, g, h] of frames) {
    const view = camera(0, t)
    for (const x of [0, 0.46, 3.05, 5.64, 6.1]) {
      for (const y of [0, 0.76, 4.72, 6.7, 8.68, 12.64, 13.4]) {
        const u = x / 6.1, v = y / 13.4
        const w = 1 + u * g + v * h
        const expected = { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w }
        assert.ok(pixels(view(x, y), expected) < 1e-8)
        assert.deepEqual(view(x, y), project(x, y, 0, 0, t))
      }
    }
    const recorded = report.players.filter(([time]) => time === t)
    const sampled = samplePlayers(t)
    assert.equal(recorded.length, 4)
    for (const [, id, x, y, u, v] of recorded) {
      const foot = sampled[id]
      assert.equal(foot.id, id)
      near(foot.x, u * 6.1)
      near(foot.y, v * 13.4)
      // Tolerance reflects rounding in the source file, not measurement accuracy.
      assert.ok(pixels(view(foot.x, foot.y), { x, y }) < 0.007, "Player " + id + " at " + t)
    }
  }
  assert.ok(camera(0)(0, 0).x < 0)
})

test("Upright axes match the cross product in server/player_model/net_check.py::vertical", () => {
  const aspect = W / H
  // The chosen lens is sample 14 of the server's 33 logarithmically spaced candidates.
  const focal = 0.37 * (2.1 / 0.37) ** (14 / 32)
  for (const [t, a, b, c, d, e, f, g, h] of frames) {
    const X = [a - 0.5 * g, (d - 0.5 * g) / aspect, focal * g].map((x) => x / 6.1)
    const Y = [b - 0.5 * h, (e - 0.5 * h) / aspect, focal * h].map((x) => x / 13.4)
    const divisor = Math.sqrt(Math.hypot(...X) * Math.hypot(...Y))
    const z0 = (Y[1] * X[2] - Y[2] * X[1]) / divisor
    const z1 = ((Y[2] * X[0] - Y[0] * X[2]) / divisor) * aspect
    const z2 = (Y[0] * X[1] - Y[1] * X[0]) / divisor / focal
    for (const [x, y, z] of tape) {
      const u = x / 6.1, v = y / 13.4
      const w = 1 + g * u + h * v + z2 * z
      const expected = {
        x: (a * u + b * v + c + (z0 + 0.5 * z2) * z) / w,
        y: (d * u + e * v + f + (z1 + 0.5 * z2) * z) / w,
      }
      assert.ok(pixels(camera(0, t)(x, y, z), expected) < 1e-8)
    }
  }
})

test("The orbit keeps the floor facing up, the players distinct and the elevated view steady", () => {
  const terminal = camera(1, start)
  const wide = corners.map((v) => terminal(...v))
  for (const axis of ["x", "y"]) {
    const lo = Math.min(...wide.map((p) => p[axis]))
    const hi = Math.max(...wide.map((p) => p[axis]))
    assert.ok(lo > 0.05 && hi < 0.95 && hi - lo > 0.8)
  }
  for (const t of seconds(72)) {
    const feet = samplePlayers(t, "visual")
    const elevated = camera(1, t)
    for (const v of anchors) assert.ok(pixels(terminal(...v), elevated(...v)) < 1e-9)
    for (const turn of sample(120)) {
      const view = camera(turn, t)
      const floor = corners.map((v) => view(...v))
      const screen = feet.map(({ x, y }) => view(x, y))
      for (let i = 0; i < 4; i++) {
        const a = floor[i], b = floor[(i + 1) % 4], c = floor[(i + 2) % 4]
        const determinant = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
        assert.ok(determinant > 0.06)
        const top = view(...corners[i], 1.55)
        assert.ok(Number.isFinite(top.x) && Number.isFinite(top.y) && top.y < a.y)
        for (let j = i + 1; j < 4; j++) assert.ok(pixels(screen[i], screen[j]) > 44)
      }
    }
  }
})

test("Tape alignment affects only the projected net, never its feet or the elevated view", () => {
  for (const t of seconds(36)) {
    for (const turn of sample(12)) {
      const view = camera(turn, t)
      const net = projectNet(view, turn)
      for (const x of sample(32, 0, 6.1)) {
        assert.deepEqual(net(x, 6.7), view(x, 6.7))
        const z = 1.524 + 0.026 * (x / 3.05 - 1) ** 2
        const a = view(x, 6.7, z), b = net(x, 6.7, z)
        assert.equal(a.x, b.x)
        const lift = (a.y - b.y) * H
        assert.ok(lift >= 0 && lift <= 2.03)
        if (turn === 1) assert.deepEqual(a, b)
        if (turn === 0) assert.ok(lift > 1)
      }
    }
  }
})

test("Foot and camera tracks hold their endpoints and join without velocity jumps", () => {
  const eps = 1e-6
  const slopeChange = (prev, mid, next) => Math.abs(prev - 2 * mid + next) / eps
  for (const [t] of frames) {
    for (const turn of [0, 0.2, 0.6, 1]) {
      for (const pos of anchors) {
        const left = camera(turn, t - eps)(...pos)
        const mid = camera(turn, t)(...pos)
        const right = camera(turn, t + eps)(...pos)
        for (const k of ["x", "y"]) assert.ok(slopeChange(left[k], mid[k], right[k]) < 0.0001)
      }
    }
  }
  for (const mode of ["measured", "visual"]) {
    for (const [t] of frames) {
      const before = samplePlayers(t - eps, mode)
      const now = samplePlayers(t, mode)
      const after = samplePlayers(t + eps, mode)
      const measured = samplePlayers(t)
      for (const { id, x, y } of now) {
        for (const k of ["x", "y"]) {
          assert.ok(slopeChange(before[id][k], now[id][k], after[id][k]) < 0.00015)
        }
        assert.ok(Math.hypot(x - measured[id].x, y - measured[id].y) < 0.11)
      }
    }
    // Check both axes over every irregular interval, including turns and rests.
    for (let i = 1; i < frames.length; i++) {
      const a = frames[i - 1][0], b = frames[i][0]
      const left = samplePlayers(a, mode), right = samplePlayers(b, mode)
      for (const t of sample(64, a, b)) {
        for (const p of samplePlayers(t, mode)) {
          for (const k of ["x", "y"]) {
            const lo = Math.min(left[p.id][k], right[p.id][k])
            const hi = Math.max(left[p.id][k], right[p.id][k])
            assert.ok(p[k] >= lo - 1e-9 && p[k] <= hi + 1e-9)
          }
        }
      }
    }
    for (const t of [-1, 0, 21, start, NaN]) assert.deepEqual(samplePlayers(t, mode), samplePlayers(start, mode))
    for (const t of [end, 27, Infinity]) assert.deepEqual(samplePlayers(t, mode), samplePlayers(end, mode))
  }
  for (const t of [start, end]) assert.deepEqual(samplePlayers(t, "visual"), samplePlayers(t, "measured"))
  for (const pos of anchors) {
    assert.deepEqual(camera(-2, NaN)(...pos), camera(0, start)(...pos))
    assert.deepEqual(camera(2, Infinity)(...pos), camera(1, end)(...pos))
  }
})

function path(turn, time) {
  const view = camera(turn, time)
  return [...anchors.map((v) => view(...v)), ...samplePlayers(time, "visual").map((p) => view(p.x, p.y))]
}

test("A reference move played at 30–144 Hz scrubs backwards along the same path", () => {
  const clamp = (x) => Math.max(0, Math.min(1, x))
  for (const hz of [30, 60, 90, 120, 144]) {
    // Lift for 1.65 s, then play the excerpt at 0.3x. Limits are in source pixels.
    const sequence = []
    for (let f = 0; f <= Math.ceil(hz * 6.45); f++) {
      const t = f / hz
      const u = clamp((t - 0.35) / 1.65)
      const turn = u ** 3 * (10 - 15 * u + 6 * u * u)
      const time = start + (end - start) * clamp((t - 2.1) / 4)
      const points = path(turn, time)
      sequence.push({ turn, time, points })
      if (!f) continue
      for (const [i, p] of points.entries()) {
        const prev = sequence[f - 1].points[i]
        const speed = pixels(p, prev) * hz
        assert.ok(speed < 275, "Camera speed at " + t)
        if (t > 2.1) assert.ok(speed < 100, "Foot speed at " + t)
        if (t <= 0.475) assert.ok(pixels(p, sequence[0].points[i]) < 1.2)
        if (f > 1) {
          const earlier = sequence[f - 2].points[i]
          const prediction = { x: 2 * prev.x - earlier.x, y: 2 * prev.y - earlier.y }
          assert.ok(pixels(prediction, p) * hz * hz < 560, "Acceleration at " + t)
        }
      }
    }
    for (const { turn, time, points } of sequence.reverse()) assert.deepEqual(path(turn, time), points)
  }
})

test("The four illustrated players are clamped to the excerpt and do not depend on visit order", () => {
  for (const t of [NaN, -Infinity, 0, 20.1]) assert.deepEqual(posesAt(t), posesAt(start))
  for (const t of [Infinity, 99, 23.1]) assert.deepEqual(posesAt(t), posesAt(end))
  const times = seconds(90)
  const snapshots = times.map(posesAt)
  for (let i = times.length - 1; i >= 0; i--) {
    const current = posesAt(times[i])
    assert.equal(current.length, 4)
    assert.deepEqual(current, snapshots[i])
    current[0][0][0] = -1234
    assert.deepEqual(posesAt(times[i]), snapshots[i])
  }
})

test("The illustrations keep their stance, body proportions, racket grip and player identities", () => {
  // Indices follow the 14 joints in athletes.ts. These checks cover illustration continuity only.
  const segments = [[1, 2], [1, 3], [3, 5], [2, 4], [4, 6], [7, 8], [7, 9], [9, 11], [8, 10], [10, 12]]
  const limits = Array.from({ length: 4 }, () => segments.map(() => [Infinity, -Infinity]))
  for (const time of seconds(1440)) {
    const feet = samplePlayers(time)
    for (const [id, pose] of posesAt(time).entries()) {
      assert.equal(pose.length, 14)
      for (const joint of pose) {
        assert.equal(joint.length, 3)
        assert.ok(joint.every(Number.isFinite))
        assert.ok(joint[2] > 0.061)
      }
      const ankles = pose[11].slice(0, 2).map((value, k) => (value + pose[12][k]) / 2)
      assert.ok(separation(ankles, [feet[id].x, feet[id].y]) < 0.14)
      assert.ok(separation(pose[11], pose[12]) > 0.245)
      for (const [i, [a, b]] of segments.entries()) {
        const d = separation(pose[a], pose[b])
        const range = limits[id][i]
        range[0] = Math.min(range[0], d)
        range[1] = Math.max(range[1], d)
      }
      near(separation(pose[6], pose[13]), 0.53, 1e-10)
      const [x, y, z] = pose[13].map((value, k) => value - pose[6][k])
      const [a, b, c] = id >= 2 ? [-0.47, 0.88, 0.1] : [-1, 0, 0]
      // The racket-face basis becomes singular if the handle and reference are parallel.
      assert.ok(Math.hypot(b * z - c * y, c * x - a * z, a * y - b * x) > 0.36)
    }
  }
  for (const [lo, hi] of limits.flat()) assert.ok(hi - lo < 0.027, "Limb length drift")
})

test("All joints and rackets change velocity continuously at key frames and both holds", () => {
  const dt = 1e-6
  for (const time of seconds(360)) {
    const before = posesAt(time - dt), now = posesAt(time), after = posesAt(time + dt)
    for (const [id, pose] of now.entries()) {
      for (const [i, joint] of pose.entries()) {
        const slopeChange = joint.map((v, k) => (before[id][i][k] + after[id][i][k] - 2 * v) / dt)
        const tolerance = i === 13 ? 0.0011 : 0.0005
        assert.ok(Math.hypot(...slopeChange) < tolerance, "Player " + id + ", joint " + i + " at " + time)
      }
    }
  }
})

test("Silhouette paths are finite, deterministic and remain in view at the elevated angle", () => {
  const allowed = /^[MLCAQaZ\d.\- ]+$/
  const fields = ["body", "rear", "sleeve", "racket", "strings", "shadow"]
  for (const time of seconds(72)) {
    const pose = posesAt(time)
    for (const angle of sample(24)) {
      const view = camera(angle, time)
      const figures = silhouettes(view, time)
      assert.deepEqual(figures.map((f) => f.id), [0, 1, 2, 3])
      for (const f of figures) {
        assert.ok(f.racket.endsWith(f.strings))
        for (const field of fields) {
          assert.match(f[field], allowed)
          assert.ok(f[field].startsWith("M") && f[field].endsWith("Z"))
        }
        const joints = pose[f.id].map((p) => view(...p))
        assert.ok(pixels(joints[0], joints[13]) > 12, "Head and racket overlap")
        if (angle === 1) {
          for (const { x, y } of joints) assert.ok(x * W > 25 && x * W < W - 25 && y * H > 25 && y * H < H - 25)
        }
      }
    }
  }
  const time = 21.8625
  for (const [w, h] of [[320, 180], [848, 478], [1280, 720], [1920, 1080]]) {
    const expected = silhouettes(camera(1, time), time, w, h)
    silhouettes(camera(0.74), start, w, h)
    assert.deepEqual(silhouettes(camera(1, time), time, w, h), expected)
  }
})
