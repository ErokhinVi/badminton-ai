import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"
const code = ts.transpileModule(readFileSync("src/data/game.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const { timeRange, slice, zone, emptyRally, inPlay, hitCount, suggestInterval } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
)
assert.equal(timeRange(59.3, 73.47), "00:59–01:13")
assert.equal(timeRange(0.125, 0.875), "00:00,1–00:00,8")
assert.equal(timeRange(6.033, 6.067), "00:06,03–00:06,06")
assert.equal(timeRange(59.96, 60.04), "00:59,9–01:00,0")
const replay = { ...emptyRally(1, 5), estimate: { play: [2, 4.25] } }
assert.deepEqual(inPlay(replay), { ...replay, start: 2, end: 4.25 })
assert.equal(replay.start, 1)
const contacts = [1.12, 1.97, 3.18, 4.28, 4.85].map((t) => [t, null])
assert.equal(hitCount(contacts, replay, replay), 3)
assert.equal(hitCount(contacts, { ...replay, win: true }, replay), 3)
assert.equal(hitCount(contacts, { ...replay, start: 0.9 }, replay), 5)
assert.equal(hitCount([], replay, replay), null)
for (const play of [undefined, [0.9, 3], [4, 3], [2, 5.1]]) {
  const invalid = { ...replay, estimate: { play } }
  assert.equal(inPlay(invalid), invalid)
}
const gaps = [emptyRally(4, 8), emptyRally(19, 22, 2)]
assert.deepEqual(suggestInterval(gaps, 40, 9.3327), emptyRally(9.333, 17.333))
assert.deepEqual(suggestInterval(gaps, 40, 7), emptyRally(8, 16))
assert.deepEqual(suggestInterval(gaps, 40, 20), emptyRally(22, 30, 2))
assert.deepEqual(suggestInterval(gaps, 22, 22), emptyRally(11, 19))
assert.deepEqual(suggestInterval([], 4, 0), emptyRally(0, 4))
assert.equal(suggestInterval([emptyRally(0, 12)], 12, 4), null)
const pt = (n, x = 0.2) => [+(n / 30).toFixed(5), x, 0.35, 0.9]
const points = [pt(0), pt(1, 0.23), pt(3, 0.25), pt(4, 0.91), pt(5, 0.92)]
assert.deepEqual(slice(points, 0.1, 0.13), [points[2]])
for (let n = 0; n < 12; n++)
  assert.equal(zone([0, 1, 0, 0, (n % 2) / 2 + 0.25, (Math.floor(n / 2) + 0.5) / 6, 1]), n)
assert.equal(zone([0, 1, 0, 0, 1, 1, 1]), 11)
for (const v of [null, -0.02, 1.001]) assert.equal(zone([0, 1, 0, 0, 0.5, v, 1]), -1)
const report = JSON.parse(readFileSync("public/analysis.json", "utf8")).report
const cells = Array(12).fill(0)
for (const r of report.rallies)
  for (const p of slice(report.players, r.start, r.end)) {
    if (p[1] === report.me && zone(p) >= 0) cells[zone(p)]++
  }
assert.deepEqual(cells, report.summary.visits)
console.log("Intervals, seeks, 12 zones and API aggregates OK")

const geometry = ts.transpileModule(readFileSync("src/data/geometry.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const { mapPoint, visibleKnots, adjustCourt, validCourt, zonePolygon } = await import(
  "data:text/javascript;base64," + Buffer.from(geometry).toString("base64")
)
const views = [
  [
    [-0.15, 0.6],
    [0.26, 0.51],
    [0.92, 0.67],
    [3.3, 4.2],
  ],
  [
    [-0.04, 0.57],
    [0.33, 0.49],
    [0.99, 0.65],
    [5.01, 7.99],
  ],
  [
    [0.25, 0.25],
    [0.75, 0.25],
    [0.9, 0.85],
    [0.1, 0.85],
  ],
]
for (const view of views) {
  const source = visibleKnots(view)
  assert.equal(source.length, 4)
  const marks = source.map((p) => mapPoint(view, p))
  for (const m of marks) assert.ok(m.every((v) => v >= 0.04 && v <= 0.96))
  const shifted = marks.map(([x, y]) => [x - 0.002, y - 0.002])
  const moved = adjustCourt(source, shifted)
  assert.ok(validCourt(moved))
  for (let i = 0; i < 4; i++)
    for (let d = 0; d < 2; d++) assert.ok(Math.abs(moved[i][d] - view[i][d] + 0.002) < 1e-5)
}
assert.equal(
  validCourt([
    [0, 0],
    [1, 1],
    [0, 1],
    [1, 0],
  ]),
  false,
)
console.log("Visible court intersections, off-screen projection and invalid winding OK")

const projection = [1.5, 1, 0, 0, 0, 1, 0, 0, 0]
const fourth = zonePolygon(projection, 3)
assert.deepEqual(fourth, [
  [0.5, 1 / 6],
  [1, 1 / 6],
  [1, 2 / 6],
  [0.5, 2 / 6],
])
assert.deepEqual(zonePolygon(projection, 0)[0], [0, 0])
assert.deepEqual(zonePolygon(projection, 11)[2], [1, 1])
const panned = [4, 1, 0, 0.1, 0, 1, -0.15, 0, 0]
assert.deepEqual(zonePolygon(panned, 7)[0], [0.6, 0.35])
for (const missing of [undefined, [], [1, 0], [1, 1, 0, 0, 0, 1, 0, -1.5, 0], [1, 0, 0, 0, 0, 0, 0, 0, 0]]) {
  assert.deepEqual(zonePolygon(missing, 1), [])
}
assert.deepEqual(zonePolygon(projection, 12), [])
assert.deepEqual(zonePolygon(projection, -1), [])
assert.deepEqual(zonePolygon(projection, 1.5), [])
assert.deepEqual(zonePolygon([1, 1, 0, 2, 0, 1, 0, 0, 0], 3), [])
console.log("Selected zones follow the camera, with no projection across a missing or invalid plane")

// From a steep sideline view the near corner can be beyond the
// projection's horizon. A visible foot still has a visible zone.
for (const h of [-0.995, -1, -1.01]) {
  const view = [10, 0.54, 0.15, -0.02, 0.28, -0.4, 0.57, 0.64, h]
  const poly = zonePolygon(view, 10)
  assert.ok(poly.length >= 3, "The near service box crosses the edge of the frame")
  assert.ok(poly.every((p) => p.every((v) => v >= 0 && v <= 1)))
  for (let i = 1; i < 20; i++)
    for (let j = 1; j < 20; j++) {
      const u = i / 40,
        v = 5 / 6 + j / 120
      const z = 1 + view[7] * u + view[8] * v
      const x = (view[1] * u + view[2] * v + view[3]) / z,
        y = (view[4] * u + view[5] * v + view[6]) / z
      if (z <= 0 || x < 0 || y < 0 || x > 1 || y > 1) continue
      for (let k = 0; k < poly.length; k++) {
        const [a, b] = poly[k],
          [c, d] = poly[(k + 1) % poly.length]
        assert.ok(
          (c - a) * (y - b) - (d - b) * (x - a) >= -1e-8,
          "Visible point fell outside the clipped zone",
        )
      }
    }
}
assert.deepEqual(zonePolygon([1, -1, 0, 1, 0, 1, 0, 0, 0], 2), [])
assert.deepEqual(zonePolygon([1, 1, 0, 0, 0, 1, 0, 0, -2], 11), [])
console.log("Visible portion of each floor patch survives a corner behind the camera")
