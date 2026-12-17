import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

// A data URL has no package root. Resolve Three.js from this web workspace first.
function source(path) {
  const { outputText } = ts.transpileModule(
    readFileSync(new URL("../src/" + path, import.meta.url), "utf8"),
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    },
  )
  const js = outputText.replace(
    /from ["'](three(?:\/[^"']+)?)["']/g,
    (_, specifier) => 'from "' + import.meta.resolve(specifier) + '"',
  )
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"))
}
const { camera, crossing, curve, H, line, MID, sample, shotAt, tape, W, WIDTH } = await source(
  "components/net/geometry.ts",
)
const { plays } = await source("ui/net-sample.ts")

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + " vs " + b)
const poses = Array.from({ length: 101 }, (_, i) => i / 100)
const corners = [
  [0, 0, 0],
  [WIDTH, 0, 0],
  [WIDTH, 2 * MID, 0],
  [0, 2 * MID, 0],
]
const net = poses.flatMap((u) => {
  const x = WIDTH * u
  return [
    [x, MID, tape(x)],
    [x, MID, tape(x) - 0.76],
    [x, MID, 0],
  ]
})

test("The tape meets both posts at 1.55 m and sags symmetrically to 1.524 m", () => {
  close(WIDTH, 6.1)
  close(MID, 6.7)
  close(tape(0), 1.55)
  close(tape(3.05), 1.524)
  close(tape(6.1), 1.55)
  for (const u of poses) {
    const x = u * WIDTH
    close(tape(x), tape(WIDTH - x))
    assert.ok(tape(x) >= 1.524 && tape(x) <= 1.55)
  }
})

test("Each demo contact starts the next shot, except the final landing", () => {
  assert.equal(plays.length, 11)
  for (const r of plays) {
    assert.equal(r.path.length, r.hits.length + 1)
    assert.equal(r.times.length, r.path.length)
    assert.equal(shotAt(r, -1), 0)
    let time = 0
    for (const [i, duration] of r.hits.entries()) {
      assert.equal(r.times[i], time)
      assert.equal(shotAt(r, time), i)
      for (const t of [0, 1]) {
        const [depth, x, z] = r.path[i + t]
        const point = sample(r, i, t)
        close(point[0], x)
        close(point[1], depth)
        close(point[2], z)
      }
      time += duration
      assert.equal(shotAt(r, time - 1e-6), i)
    }
    assert.equal(r.times.at(-1), time)
    assert.equal(r.end, time)
    assert.equal(r.path.at(-1)[2], 0)
    assert.equal(shotAt(r, time), r.hits.length - 1)
    assert.equal(shotAt(r, time + 1), r.hits.length - 1)
  }
})

test("Crossings agree with the flight clock, the local tape height and both SVG trace halves", () => {
  assert.equal(crossing(plays[0], 4).height, 11)
  assert.equal(crossing(plays[2], 3).height, 259)
  for (const r of plays) {
    for (const [i, duration] of r.hits.entries()) {
      const { time, point, height } = crossing(r, i)
      const u = (time - r.times[i]) / duration
      assert.ok(u > 0 && u < 1, r.name)
      assert.equal(shotAt(r, time), i)
      close(point[1], MID)
      assert.ok(height > 0, r.name)
      assert.equal(height, Math.round(100 * (point[2] - tape(point[0]))))
      const flight = (t) => sample(r, i, t)
      flight(u).forEach((value, j) => close(value, point[j]))
      for (const p of [0, 0.5, 1]) {
        const { project } = camera(p)
        const marker = project(...point).join(",")
        assert.ok(curve(project, flight, 30, u).endsWith("L" + marker))
        assert.ok(curve(project, (t) => flight(u + (1 - u) * t), 30).startsWith("M" + marker + "L"))
        assert.equal(
          line(project, point, [point[0], MID, tape(point[0])]),
          "M" + marker + "L" + project(point[0], MID, tape(point[0])).join(","),
        )
      }
    }
  }
})

function inside([x, y], margin, label) {
  if (!(x >= margin && x <= W - margin && y >= margin && y <= H - margin)) {
    assert.fail(label + " at " + [x, y] + " needs a " + margin + " unit margin")
  }
}

test("Court, mesh, hover rings and sampled flights fit the SVG throughout the orbit", () => {
  const marks = plays.flatMap((r) => r.hits.map((_, i) => crossing(r, i).point))
  const paths = plays.flatMap((r) => r.hits.flatMap((_, i) => poses.map((t) => sample(r, i, t))))
  for (const p of poses) {
    const { project } = camera(p)
    for (const point of [...corners, ...net]) inside(project(...point), 4, "court or net")
    for (const point of marks) inside(project(...point), 18, "hover ring")
    for (const point of paths) inside(project(...point), 8, "shuttle")
  }
})

test("The front view hides depth and both camera moves retrace their path without a jump", () => {
  const { project } = camera(0)
  assert.deepEqual(project(0, 0, 0), project(0, 2 * MID, 0))
  assert.ok(project(0, MID, 0)[0] < project(WIDTH, MID, 0)[0])
  assert.ok(project(0, MID, 1.55)[1] < project(0, MID, 0)[1])
  for (const live of [false, true]) {
    const anchors = [...corners, [0, MID, 1.55], [WIDTH, MID, 1.55], [WIDTH / 2, MID, 0]]
    if (!live) anchors.push(crossing(plays[2], 3).point)
    const frame = (p) => {
      const { project } = camera(p, live)
      return anchors.map((a) => project(...a))
    }
    const forward = poses.map(frame)
    assert.notDeepEqual(forward[0], forward.at(-1))
    assert.deepEqual(frame(1.1), forward.at(-1))
    for (let i = poses.length - 1; i > 0; i--) {
      assert.deepEqual(frame(poses[i]), forward[i])
      for (const [j, [x, y]] of forward[i].entries()) {
        const [a, b] = forward[i - 1][j]
        // A 1% step should move even a baseline corner by less than 3% of the view width.
        assert.ok(Math.hypot(x - a, y - b) < 0.03 * W, "jump at pose " + poses[i])
      }
    }
    assert.deepEqual(frame(0), forward[0])
    assert.deepEqual(frame(-0.1), forward[0])
  }
})

test("Live floor positions keep their orientation and leave space for edge markers", () => {
  for (const p of poses) {
    const { project } = camera(p, true)
    for (const point of net) inside(project(...point), 4, "live net")
    for (let j = 0; j <= 10; j++) {
      const x = (WIDTH * j) / 10
      const near = project(x, 0, 0),
        far = project(x, 2 * MID, 0)
      assert.ok(near[0] < far[0] && near[1] > far[1])
      for (let k = 0; k <= 20; k++) {
        const d = (2 * MID * k) / 20
        const foot = project(x, d, 0)
        inside(foot, 20, "live player")
        assert.ok(foot[1] >= 48, "The far player label must fit at the baseline")
        if (j) assert.ok(foot[0] > project((WIDTH * (j - 1)) / 10, d, 0)[0])
      }
    }
  }
})
