import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

const urls = new Map()
function source(name) {
  if (urls.has(name)) return urls.get(name)
  const js = ts
    .transpileModule(readFileSync("src/data/" + name + ".ts", "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    .outputText.replace(/from ["']\.\/([\w-]+)["']/g, (_, dependency) => 'from "' + source(dependency) + '"')
  const url = "data:text/javascript;base64," + Buffer.from(js).toString("base64")
  urls.set(name, url)
  return url
}
const { netPositions } = await import(source("net-position"))
const { groupTracks, visibleFeet, valid } = await import(source("tracking"))
const names = ["Соперник 1", "Соперник 2", "Партнер", "Я"]
const colors = ["var(--coral)", "var(--sky)", "var(--mint)", "var(--pin)"]
const track = (id, x, y, opacity = 1) => ({ foot: [0, id, 0.43, 0.65, x, y, 0.91], opacity })
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + " vs " + expected)

test("Fixed court axes use floor coordinates, including both sidelines, baselines and the net", () => {
  const frame = [track(2, 0, 1), track(0, 1, 0), track(3, 0.5, 0.5)]
  const positions = netPositions(frame, names, colors)
  assert.deepEqual(
    positions.map((p) => [p.x, p.depth, p.distance, p.selected]),
    [
      [0, 0, 6.7, false],
      [6.1, 13.4, 6.7, false],
      [3.05, 6.7, 0, false],
    ],
  )
})

test("Selection and roles follow player IDs through missing teammates and a change of ends", () => {
  for (const y of [0.25, 0.75]) {
    const frame = [track(3, 0.8, y, 0.62), track(0, 0.2, 1 - y)]
    const raw = structuredClone(frame)
    const [me, opponent] = netPositions(frame, names, colors, 0)
    assert.deepEqual([me.id, me.name, me.color, me.opacity, me.selected], [3, "Я", colors[3], 0.62, false])
    assert.deepEqual(
      [opponent.id, opponent.name, opponent.color, opponent.selected],
      [0, names[0], colors[0], true],
    )
    close(me.x, 4.88)
    close(opponent.x, 1.22)
    close(me.distance, 3.35)
    close(opponent.distance, 3.35)
    assert.deepEqual(frame, raw)
    assert.ok(netPositions(frame, names, colors, 2).every((p) => !p.selected))
  }
})

test("Unmapped or off-court feet are never pinned to a line or replaced with camera coordinates", () => {
  const invalid = [
    [null, 0.4],
    [0.5, null],
    [NaN, 0],
    [1, Infinity],
    [-0.01, 0.6],
    [1.01, 0.5],
    [0, -0.01],
    [1, 1.01],
  ]
  for (const [x, y] of invalid) {
    assert.deepEqual(netPositions([track(0, x, y)], names, colors), [])
  }
  for (const opacity of [0, -0.1, 1.1, NaN]) {
    assert.deepEqual(netPositions([track(0, 0.5, 0.5, opacity)], names, colors), [])
  }
  assert.deepEqual(netPositions([track(4, 0.5, 0.5)], names, colors), [])
  assert.deepEqual(netPositions([], names, colors), [])
})

test("A fading track disappears with the player and cannot leak into a later rally", () => {
  const tracks = groupTracks([track(2, 0.45, 0.7).foot], 4)
  const at = (time, start = 0) => netPositions(visibleFeet(tracks, time, { start, end: 1 }), names, colors, 2)
  const [partner] = at(0.1)
  assert.ok(partner.selected && partner.opacity > 0 && partner.opacity < 1)
  assert.equal(partner.name, "Партнер")
  assert.deepEqual(at(0.3), [])
  assert.deepEqual(at(0.1, 0.08), [])
})

test("Sample match positions follow the player clock on both halves of the court", () => {
  const { config, report } = JSON.parse(readFileSync("public/analysis.json", "utf8"))
  const tracks = groupTracks(report.players, config.players.length)
  const seen = new Set()
  for (const rally of report.rallies) {
    for (let t = rally.start; t < rally.end; t += 1 / 30) {
      const current = visibleFeet(tracks, t, rally)
      const positions = netPositions(current, names, colors, report.me)
      const mapped = current.filter(({ foot }) => valid(foot))
      assert.equal(positions.length, mapped.length)
      for (const [i, p] of positions.entries()) {
        const { foot, opacity } = mapped[i]
        assert.equal(p.id, foot[1])
        assert.equal(p.selected, foot[1] === report.me)
        assert.equal(p.opacity, opacity)
        close(p.x, foot[4] * 6.1)
        close(p.depth, 13.4 - foot[5] * 13.4)
        close(p.distance, Math.abs(foot[5] - 0.5) * 13.4)
        seen.add(p.id)
      }
    }
  }
  assert.equal(seen.size, config.players.length)
})

test("Exact samples and short seeks keep the recorded depth, independent of marker smoothing", () => {
  const feet = [0.2, 0.26, 0.21].map((y, i) => [1 + i * 0.1, 0, 0.5, 0.4, 0.35, y, 0.91])
  const interval = { start: 1, end: 1.3 }
  const sample = (t) => netPositions(visibleFeet([feet], t, interval, "measurement"), names, colors)
  const [visual] = netPositions(visibleFeet([feet], 1.1, interval), names, colors)
  assert.notEqual(sample(1.1)[0].distance, visual.distance)
  for (const t of [1.096, 1.1, 1.104]) close(sample(t)[0].distance, 13.4 * (0.5 - 0.26))
  assert.ok(sample(1.15)[0].distance > sample(1.1)[0].distance)
  assert.ok(sample(1.15)[0].distance < sample(1.2)[0].distance)
  assert.equal(sample(1.3).length, 0)
  assert.equal(sample(0.999).length, 0)
  assert.equal(visibleFeet([[]], 1.1, interval, "measurement").length, 0)
})
