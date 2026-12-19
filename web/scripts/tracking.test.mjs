import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"

// Run the same pure TypeScript modules as the browser, without an extra test runtime.
const urls = new Map()
function source(name) {
  if (urls.has(name)) return urls.get(name)
  const js = ts
    .transpileModule(readFileSync("src/data/" + name + ".ts", "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    .outputText.replace(/from ["']\.\/(\w+)["']/g, (_, dependency) => 'from "' + source(dependency) + '"')
  const url = "data:text/javascript;base64," + Buffer.from(js).toString("base64")
  urls.set(name, url)
  return url
}
const {
  distance,
  distanceAt,
  flightAt,
  playbackPath,
  presentationClock,
  playerAt,
  groupTracks,
  visibleFeet,
  meters,
  teams,
  conflictingPartner,
  pairSamples,
} = await import(source("tracking"))
const { analyze, spatial, incident, pointLabel, shotBreakdown, onlyShots, lessonCourt } = await import(
  source("insights")
)
const { tactics } = await import(source("coaching"))
const { bindShortWords } = await import(source("ru"))
test("coaching typography keeps short words on the right line without changing the report", () => {
  const cue = "В момент удара шагните к сетке и в центр. За 2 шага."
  const text = bindShortWords(cue)
  assert.equal(text, "В\u00a0момент удара шагните к\u00a0сетке и\u00a0в\u00a0центр. За\u00a02 шага.")
  assert.equal(bindShortWords(text), text)
  assert.equal(bindShortWords("На 0,7 м за 2 минуты."), "На\u00a00,7\u00a0м за\u00a02 минуты.")
  assert.equal(text.replaceAll("\u00a0", " "), cue)
  assert.equal(bindShortWords("Счёт 2 : 1\nна\nкорте"), "Счёт 2 : 1\nна\nкорте")
})
const report = JSON.parse(readFileSync("public/analysis.json", "utf8")).report
const pair = [report.me, report.mate]
const window = { start: 0, end: 1 }
const pt = (n, x, y = 0.35) => [+(n / 30).toFixed(5), x, y, 0.9]
const foot = (t, x, y = 0.7, id = 0) => [t, id, x, y, x, y, 0.95]
const close = (actual, expected, tol = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < tol, actual + " vs " + expected)

test("A coarse video clock moves on display frames and cannot drift on a frozen timestamp", () => {
  const clock = presentationClock()
  let prev = -1
  for (let i = 0; i < 100; i++) {
    const t = 0.4 + Math.floor(i / 10) * 0.06
    const next = clock.sample(t, i * 6, 1, t)
    assert.ok(next > prev && next - t <= 2 / 30)
    prev = next
  }
  for (let i = 100; i < 160; i++) assert.ok(clock.sample(0.94, i * 6, 1, 0.94) <= 0.94 + 2 / 30)
  close(clock.sample(5, 960, 0.5), 5)
  clock.reset()
  close(clock.sample(0, 970, 1), 0)
})

test("Fly through an isolated dropout and keep a continuous trail over display frames", () => {
  const points = [pt(0, 0.2), pt(1, 0.23), pt(3, 0.25), pt(4, 0.91), pt(5, 0.92)]
  const at = (t) => flightAt(points, t, window)
  assert.equal(flightAt([], 0, window), undefined)
  assert.equal(at(-1), undefined)
  assert.equal(at(1), undefined)
  const missing = at(2 / 30)
  assert.ok(missing.head && missing.estimated)
  assert.ok(missing.path.at(-1)[0] > 0.23 && missing.path.at(-1)[0] < 0.25)
  let previous = 0.2
  for (let i = 0; i <= 12; i++) {
    const f = at(i / 120)
    assert.ok(f.head)
    const [x, y] = f.path.at(-1)
    assert.ok(x >= previous && x <= 0.25)
    close(y, 0.35)
    previous = x
  }
  assert.ok(at(3 / 30).path.length >= 4)
  assert.ok(
    at(4 / 30).path.every(([x]) => x >= 0.91),
    "Cannot link two courts",
  )
  assert.equal(flightAt(points, 5 / 30, { start: 0, end: 5 / 30 }), undefined)
  assert.deepEqual(flightAt(points, 5 / 30, { start: 5 / 30, end: 1 }).path, [[0.92, 0.35]])
})

test("Only a consistent fast return bridges a large step across one frame", () => {
  const shot = [pt(0, 0.801, 0.214), pt(1, 0.672, 0.231), pt(2, 0.561, 0.237), pt(3, 0.498, 0.245)]
  assert.ok(flightAt(shot, 1.5 / 30, window).path[0][0] > 0.79)
  assert.ok(flightAt(shot, 0.5 / 30, window).path.at(-1)[0] < 0.8)
  const otherCourt = [shot[0], shot[1], pt(2, 0.675, 0.25), pt(3, 0.679, 0.3)]
  assert.ok(flightAt(otherCourt, 1 / 30, window).path.every(([x]) => x < 0.7))
  assert.ok(flightAt(shot, 1 / 30, { start: 0, end: 2 / 30 }).path.every(([x]) => x < 0.7))
  const clear = [pt(0, 0.46, 0.075), pt(1, 0.45, 0.012), pt(6, 0.4, 0.011), pt(7, 0.39, 0.07)]
  assert.equal(flightAt(clear, 4 / 30, window).head, false)
})

test("A decelerating return stays visible only between matching observed velocities", () => {
  const shot = [
    pt(0, 0.664, 0.47),
    pt(1, 0.572, 0.41),
    pt(2, 0.522, 0.365),
    pt(9, 0.37, 0.284),
    pt(10, 0.359, 0.284),
    pt(11, 0.349, 0.285),
  ]
  const tracked = flightAt(shot, 5 / 30, window)
  assert.ok(tracked.head && tracked.estimated)
  assert.ok(tracked.path.at(-1)[0] > 0.408 && tracked.path.at(-1)[0] < 0.448)
  const cut = [shot[0], shot[1], shot[2], pt(9, 0.37, 0.284), pt(10, 0.41, 0.284), pt(11, 0.45, 0.285)]
  assert.ok(!flightAt(cut, 5 / 30, window)?.head)
  const hidden = [...shot.slice(0, 3), pt(9, 0.37, 0.51), pt(10, 0.359, 0.514), pt(11, 0.349, 0.519)]
  assert.ok(!flightAt(hidden, 5 / 30, window)?.head)
  assert.ok(!flightAt(shot, 5 / 30, { start: 1.75 / 30, end: 1 })?.head)
})

test("A short gap preserves the turn when both measured velocities meet", () => {
  const shot = [
    [0, 0.32, 0.3, 0.8],
    [1 / 30, 0.36, 0.3, 0.8],
    [5 / 30, 0.36, 0.3, 0.8],
    [6 / 30, 0.32, 0.3, 0.8],
  ]
  const at = (points, k) => flightAt(points, k / 30, window)
  const hit = at(shot, 3)
  assert.equal(hit.estimated, true)
  close(hit.path.at(-1)[0], 0.44)
  close(at(shot, 2).path.at(-1)[0], 0.4)
  close(at(shot, 4).path.at(-1)[0], 0.4)
  close(at(shot, 5).path.at(-1)[0], 0.36)
  const offset = shot.map(([t, x, y, w], i) => [t, x, i < 2 ? y : y + 0.08, w])
  close(at(offset, 3).path.at(-1)[0], 0.36)
  const weak = shot.map(([t, x, y, w], i) => [t, x, y, i === 1 ? 0.2 : w])
  close(at(weak, 3).path.at(-1)[0], 0.36)
  const outside = shot.map(([t, x, y, w]) => [t, x + 0.61, y, w])
  close(at(outside, 3).path.at(-1)[0], 0.97)
  assert.ok(!flightAt(shot, 3 / 30, { start: 0, end: 4 / 30 })?.head)
})

test("The estimated arc accounts for the time between observations on each side", () => {
  const mark = (k) => [k / 30, 0.3 + k * 0.02, 0.18 + 0.002 * (k - 3.5) ** 2, 0.83]
  for (const frames of [[0, 1, 6, 7], [0, 2, 6, 7], [1, 2, 6, 8]]) {
    const points = frames.map(mark)
    for (let k = frames[1] + 1; k < frames[2]; k++) {
      const current = flightAt(points, k / 30, window)
      assert.equal(current.estimated, true)
      close(current.path.at(-1)[0], mark(k)[1])
      close(current.path.at(-1)[1], mark(k)[2])
    }
  }
})

test("A dropped frame fades the trail without drawing a stale shuttle over the next image", () => {
  for (const [time, next] of [[0, 1 / 30], [0.03333, 2 / 30], [0.06667, 3 / 30]]) {
    const points = [
      [time, 0.45, 0.18, 0.94],
      [time + 0.45, 0.26, 0.42, 0.97],
    ]
    assert.ok(flightAt(points, time + 0.024, window).head)
    const lost = flightAt(points, next, window)
    assert.equal(lost.head, false)
    assert.ok(lost.path.length && lost.opacity > 0)
    assert.equal(flightAt(points, next + 0.2, window), undefined)
    assert.ok(flightAt(points, time + 0.45, window).head)
  }
})

test("Preserve contact reversals and fade after tracking is lost", () => {
  const points = [pt(0, 0.3), pt(1, 0.32), pt(2, 0.3), pt(18, 0.4)]
  const peak = flightAt(points, points[1][0], window)
  close(peak.path.at(-1)[0], 0.32)
  const trail = flightAt(points, 0.16, window)
  assert.equal(trail.head, false)
  assert.ok(trail.opacity > 0 && trail.opacity < 1)
  assert.equal(flightAt(points, 0.35, window), undefined)
  assert.ok(flightAt(points, 0.6, window).path.every(([x]) => x === 0.4))
  assert.equal(flightAt(points, 0.15, { start: 0.12, end: 0.6 }), undefined)
})

test("Foot markers move on subframes, fade during a loss, and never cross a side change", () => {
  const track = [foot(0, 0.2), foot(0.12, 0.25), foot(0.24, 0.29), foot(0.36, 0.34)]
  const raw = structuredClone(track)
  const frames = Array.from({ length: 42 }, (_, i) => playerAt(track, i / 120, window))
  for (let n = 1; n < frames.length; n++) {
    const dx = frames[n].foot[4] - frames[n - 1].foot[4]
    assert.ok(dx > 0 && dx < 0.008)
  }
  assert.deepEqual(track, raw)
  assert.ok(playerAt(track, 0.46, window).opacity < 1)
  assert.equal(playerAt(track, 0.7, window), undefined)
  assert.equal(playerAt(track, 0.25, { start: 0.4, end: 1 }), undefined)
  assert.equal(visibleFeet(groupTracks(track, 2), 0.2, window).length, 1)
  const sides = [foot(0, 0.3, 0.49), foot(0.4, 0.3, 0.51)]
  assert.equal(playerAt(sides, 0.2, window), undefined)
})

test("Distances require simultaneous measured positions on one side of the net", () => {
  const rows = [
    foot(0, 0.2),
    foot(0, 0.7, 0.7, 1),
    foot(0.1, 0.25),
    foot(0.2, 0.35, 0.7, 1),
    foot(0.3, 0.3),
    foot(0.3, 0.6, 0.35, 1),
  ]
  const measured = pairSamples(rows, [0, 1], window)
  assert.equal(measured.length, 1)
  close(measured[0][1], 3.05)
  assert.equal(distance(foot(0, 0), foot(0, 0, 0.2, 1)), null)
  assert.equal(distance(foot(0, 0), [0, 1, 1, 1, null, null, 0.9]), null)
  assert.equal(distanceAt(measured, 0.2, window), null)
  assert.equal(distanceAt(measured, -0.02, window), null)
  assert.equal(meters(1.6499999999999997), meters(1.65))
})

test("The distance readout, clickable extremes and real positions use identical measurements", () => {
  let count = 0
  for (const r of report.rallies) {
    const rows = pairSamples(report.players, pair, r)
    count += rows.length
    for (const [t, value, a, b] of rows) {
      close(distanceAt(rows, t + 0.004, r), value)
      close(distance(a, b), value)
    }
  }
  assert.ok(count > 10)
})

test("Secondary evidence only fills gaps and remains separate from the detector output", () => {
  const shuttle = [pt(0, 0.3), pt(2, 0.45)]
  const path = playbackPath({ shuttle, flight: [pt(0, 0.95), pt(1, 0.39)] })
  assert.deepEqual(path, [shuttle[0], pt(1, 0.39), shuttle[1]])
  assert.equal(shuttle.length, 2)
  assert.equal(playbackPath({ shuttle }), shuttle)
})

test("Secondary replay peaks stay out of coaching and cannot override stronger measurements", () => {
  const shuttle = [pt(0, 0.3), pt(3, 0.4)]
  const flight = [pt(2, 0.36)]
  const replayTrack = [pt(2, 0.99), pt(1, 0.34), pt(0, 0.9)]
  const report = { shuttle, flight, replayTrack }
  assert.deepEqual(playbackPath(report), [shuttle[0], flight[0], shuttle[1]])
  assert.deepEqual(playbackPath(report, replayTrack), [shuttle[0], replayTrack[1], flight[0], shuttle[1]])
  assert.equal(playbackPath({ shuttle }, []), shuttle)
  assert.equal(playbackPath({ shuttle }, replayTrack).length, 4)
  assert.equal(replayTrack[0][1], 0.99)
})

test("Continue a visible arc through a brief occlusion only when both sides agree", () => {
  const arc = [0, 1, 2, 11, 12, 13].map((i) => pt(i, 0.22 + i * 0.013, 0.27 + (i - 6) ** 2 * 0.0004))
  assert.equal(flightAt(arc, 0.23, window)?.estimated, true)
  const cut = arc.map((p, i) => (i < 3 ? p : [p[0], 0.9 - (i - 3) * 0.03, p[2], 0.85]))
  assert.ok(!flightAt(cut, 0.23, window)?.head)
  assert.ok(!flightAt(arc, 0.23, { start: 0, end: 0.3 })?.head)
})

test("An inferred pair is useful before assignment, a conflicting selection suppresses pair analysis", () => {
  const unassigned = { ...report, me: null, mate: null }
  const picked = teams(unassigned, 4)
  assert.deepEqual(picked, [
    [0, 1],
    [2, 3],
  ])
  assert.deepEqual(teams(report, 4)[0], pair)
  assert.deepEqual(teams(unassigned, 2), [])
  const wrong = { ...report, mate: 0 }
  assert.equal(conflictingPartner(wrong, 4), true)
  assert.deepEqual(teams(wrong, 4), [])
  assert.deepEqual(tactics(wrong, undefined, 4), [])
  assert.equal(teams({ ...unassigned, players: report.players.slice(0, 4) }, 4).length, 0)
})

test("Half-court cells follow just the selected player through changes of ends", () => {
  const players = [foot(0, 0.2, 0.7), foot(0, 0.8, 0.3, 1), foot(0.1, 0.2, 0.68), foot(0.1, 0.8, 0.32, 1)]
  const data = { ...report, rallies: [window], me: null, mate: null, players }
  for (const id of [0, 1]) {
    const result = spatial(data, id)
    assert.equal(result.total, 2)
    assert.equal(result.cells[2].v, 2)
    assert.equal(result.directions[0].n, 1)
    assert.equal(result.steps, 1)
    assert.ok(result.positions.get(0).every((p) => p[1] === id))
  }
  assert.equal(spatial(data, 2).steps, 0)
  assert.ok(spatial(report, report.me).total > 0)
})

test("Each personal cue belongs to one named player, rally, frame and outcome", () => {
  const tips = tactics(report, pair, 4)
  assert.equal(tips.length, 2)
  assert.equal(new Set(tips.map((t) => t.index)).size, tips.length)
  for (const tip of tips) {
    const r = report.rallies[tip.index]
    assert.equal(tip.player, report.me)
    assert.ok(tip.time > r.start && tip.time < r.end)
    assert.ok([...tip.shuttle, ...tip.from, ...tip.to].every((v) => v >= 0 && v <= 1))
    assert.ok(tip.action && tip.fact && tip.drill && tip.reviewed)
    assert.equal(r.review.outcome, r.win)
  }
  const corrected = { ...report, rallies: report.rallies.map((r) => ({ ...r, win: !r.win })) }
  assert.deepEqual(tactics(corrected, pair, 4), [])
  const other = { ...report, me: report.mate, mate: report.me }
  assert.deepEqual(tactics(other, [other.me, other.mate], 4), [])
  const shifted = { ...report, rallies: report.rallies.map((r) => ({ ...r, start: r.end - 0.02 })) }
  assert.deepEqual(tactics(shifted, pair, 4), [])
})

test("The reviewed first step survives the near pair keeping serve, without a made-up fault", () => {
  const tips = tactics(report, pair, 4)
  const boxes = report.rallies.map(row => {
    const serve = report.events.find(([time]) => time >= row.start && time < row.end)
    assert.equal(serve[1], report.me)
    assert.equal(row.serve && row.mine, true)
    assert.equal(row.estimate.server, report.me)
    assert.equal(row.estimate.win, row.win)
    const feet = report.players.filter(p => p[1] === report.me && Math.abs(p[0] - serve[0]) < .066)
    assert.ok(feet.length)
    return Math.sign(feet[0][4] - .5)
  })
  assert.deepEqual(boxes, [-1, 1, -1])
  assert.deepEqual(report.rallies.map(r => r.win), [true, true, null])
  assert.equal(report.summary.won, 2)
  assert.equal(report.summary.labelled, 2)
  const result = analyze(report, tips)
  assert.deepEqual(result.losses, [])
  assert.equal(result.errors.size, 0)
  assert.deepEqual(result.problems.map(p => [p.skill, p.ids]), [["step", [1]]])
  assert.deepEqual(analyze(report, tips.map(t => ({ ...t, reviewed: false }))).problems, [])
  assert.deepEqual(analyze(report, tips.map(t => ({ ...t, positive: true }))).problems, [])
})

test("Proximity by itself is never evidence for a defensive instruction", () => {
  const players = Array.from({ length: 9 }, (_, i) => [
    foot(0.1 * i, 0.48, 0.69),
    foot(0.1 * i, 0.52, 0.7, 1),
  ]).flat()
  const pairData = {
    me: 0,
    mate: 1,
    players,
    events: [],
    rallies: [{ ...window, win: false }],
    shuttle: [pt(15, 0.5)],
  }
  assert.deepEqual(tactics(pairData, [0, 1], 4), [])
  assert.deepEqual(tactics({ ...pairData, mate: null }, undefined, 2), [])
  assert.deepEqual(tactics({ ...pairData, me: null }, [0, 1], 4), [])
})

test("A service correction removes a stale cue, its attribution and its drill together", () => {
  const cue = { ...report.rallies[0].review.cue, skill: "serve", time: 0.3, positive: false }
  const r = {
    ...window,
    win: false,
    mine: true,
    serve: true,
    review: { player: report.me, reason: "serve", outcome: false, side: pair, cue },
  }
  const data = { ...report, rallies: [r] }
  const tips = tactics(data, pair, 4)
  assert.equal(incident(r, report.me), "serve")
  assert.deepEqual(analyze(data, tips).problems[0].ids, [0])
  const changed = { ...r, win: true }
  assert.equal(incident(changed, report.me), undefined)
  assert.deepEqual(analyze({ ...data, rallies: [changed] }).problems, [])
  assert.doesNotMatch(pointLabel(changed, report.me), /Ошибка/)
})

test("Team serves include unidentified servers once and never borrow unknown outcomes", () => {
  const rallies = [
    [true, true, false],
    [true, true, false],
    [true, true, true],
    [true, true, false],
    [true, false, true],
    [true, null, false],
    [true, null, true],
    [true, true, null],
    [false, null, true],
    [null, null, false],
  ].map(([serve, mine, win], i) => ({ start: i * 5, end: i * 5 + 3, game: 1, serve, mine, win }))
  const pair = { ...report, rallies, me: 3, mate: 2 }
  const { phases, servers, weakest } = analyze(pair)
  assert.deepEqual(phases.map(p => p.ids), [[0, 1, 2, 3, 4, 5, 6], [8]])
  assert.deepEqual(phases[0].won, [2, 4, 6])
  assert.equal(pointLabel(rallies[4], 3, 2), "Подача напарника")
  assert.equal(pointLabel(rallies[5], 3, 2), "Подача нашей пары")
  assert.equal(pointLabel(rallies[5], 3, null), "Моя подача")
  assert.deepEqual(servers.map(p => p.ids), [[0, 1, 2, 3], [4], [5, 6]])
  assert.deepEqual(weakest.lost, [0, 1, 3])
  assert.deepEqual(analyze({ ...pair, mate: null }).servers, [])
  assert.deepEqual(analyze({ ...pair, me: null }).servers, [])
  const obscured = analyze({ ...pair, rallies: rallies.map(r => ({ ...r, mine: null })) })
  assert.deepEqual(obscured.phases, phases)
  assert.equal(obscured.weakest, null)
})

test("Missing outcomes never count as losses or change serve/return rates", () => {
  const rallies = Array.from({ length: 7 }, (_, i) => ({
    start: i * 10,
    end: i * 10 + i + 1,
    game: 1,
    win: i === 6 ? null : i % 2 === 0,
    serve: i % 2 === 0,
  }))
  const result = analyze({ ...report, rallies, me: null, mate: null, players: [] })
  assert.equal(result.known.length, 6)
  assert.deepEqual(
    result.phases.map((p) => [p.won.length, p.ids.length]),
    [
      [3, 3],
      [0, 3],
    ],
  )
  assert.deepEqual(result.losses, [1, 3, 5])
  assert.deepEqual(result.unclassified, result.losses)
  assert.deepEqual(result.problems, [])
})
// A side-view, affine court. All trajectories in these tests consist of
// explicit observations; none come from the rendering interpolator.
function sideView(shuttle, events, fields = {}, nearX = 0.72) {
  const projections = Array.from({ length: 42 }, (_, i) => [i / 10, 0, 1, 0, 1, 0, 0, 0, 0])
  const players = projections.flatMap(([t]) => [
    [t, 0, nearX, 0.65, 0.65, 0.72, 0.95],
    [t, 1, 0.91, 0.46, 0.46, 0.91, 0.95],
    [t, 2, 0.22, 0.59, 0.59, 0.22, 0.95],
    [t, 3, 0.14, 0.42, 0.42, 0.14, 0.95],
  ])
  return {
    me: 0,
    mate: 1,
    players,
    shuttle,
    events,
    projections,
    rallies: [{ start: 0.75, end: shuttle.at(-1)[0] + 0.25, mine: true, serve: true, win: false, ...fields }],
  }
}
const coach = (d) => tactics(d, [0, 1], 4)
test("A single measured low serve becomes a cue only for its server and known outcome", () => {
  const shuttle = Array.from({ length: 21 }, (_, i) =>
    pt(30 + i, 0.68 - 0.009 * i, 0.43 - 0.001 * i * (20 - i) + (0.105 * i) / 20),
  )
  const d = sideView(shuttle, [[1, 0]])
  const tips = coach(d)
  assert.equal(tips.length, 1)
  assert.equal(tips[0].skill, "serve")
  const padded = { ...d.rallies[0], start: 0 }
  assert.deepEqual(coach({ ...d, rallies: [padded] }), [])
  const active = { ...padded, estimate: { play: [1, 1.65] } }
  assert.deepEqual(coach({ ...d, rallies: [active] }), tips)
  // Replaying the aftermath must not turn a handback into another live stroke.
  const longer = { ...active, end: 5 }
  assert.deepEqual(
    coach({
      ...d,
      rallies: [longer],
      events: [...d.events, [3, 1]],
      shuttle: [...shuttle, [3, 0.4, 0.45, 0.89]],
    }),
    tips,
  )
  assert.equal(tips[0].reviewed, false)
  assert.equal(tips[0].time, 1)
  assert.deepEqual(tips[0].shuttle, shuttle[0].slice(1, 3))
  assert.deepEqual(analyze(d, tips).mine, [0])
  const win = sideView(
    shuttle.map(([t, x, y, q], i) => [t, 0.68 - 0.0174 * i, y - (0.106 * i) / 20, q]),
    [[1, 0]],
    { win: true },
  )
  assert.ok(coach(win)[0].positive)
  assert.equal(analyze(win, coach(win)).strengths.length, 1)
  for (const change of [
    { events: [[1.33, 2]] },
    { shuttle: shuttle.slice(6) },
    { projections: [] },
    { players: [] },
    { rallies: [{ ...d.rallies[0], mine: false }] },
    { rallies: [{ ...d.rallies[0], win: null }] },
  ]) {
    assert.deepEqual(coach({ ...d, ...change }), [])
  }
})

test("A lost return needs a measured reversal, the correct hitter and a landing near the tape", () => {
  const arrive = Array.from({ length: 19 }, (_, i) =>
    pt(30 + i, 0.27 + 0.02 * i, 0.43 - 0.0013 * i * (18 - i) + (0.09 * i) / 18),
  )
  const reply = Array.from({ length: 23 }, (_, j) => {
    const i = j + 1
    return pt(48 + i, 0.63 - (0.13 * i) / 23, 0.52 - 0.001 * i * (23 - i) + (0.04 * i) / 23)
  })
  const shuttle = [...arrive, ...reply]
  const d = sideView(
    shuttle,
    [
      [1, 2],
      [1.6, 0],
    ],
    { serve: false, mine: false },
  )
  const [tip] = coach(d)
  assert.equal(tip.skill, "return")
  assert.equal(tip.time, 1.5)
  assert.deepEqual(analyze(d, [tip]).personal, [{ label: "В сетку", ids: [0] }])
  assert.deepEqual(coach({ ...d, events: [[1.6, 1]] }), [])
  assert.deepEqual(
    coach({
      ...d,
      events: [
        [1.6, 0],
        [1.73, 2],
      ],
    }),
    [],
  )
  assert.deepEqual(coach({ ...d, shuttle: [...arrive, ...reply.slice(5)] }), [])
  assert.deepEqual(coach({ ...d, rallies: [{ ...d.rallies[0], win: true }] }), [])
})

test("A block is attributed only with the observed incoming shot and a pop-up to the player's own floor", () => {
  const arrive = Array.from({ length: 17 }, (_, i) => pt(59 + i, 0.41 + 0.016 * i, 0.306 + 0.012 * i))
  const rise = Array.from({ length: 30 }, (_, j) => {
    const i = j + 1
    return pt(75 + i, 0.666 - 0.0002 * i, 0.498 - 0.001 * i * (30 - i) + (0.158 * i) / 30)
  })
  const d = sideView(
    [...arrive, ...rise],
    [
      [2.04, 3],
      [2.5, 0],
    ],
  )
  const [cue] = coach(d)
  assert.equal(cue.skill, "block")
  assert.ok(cue.time < 2.5 && cue.time > 2.28)
  assert.deepEqual(cue.shuttle, arrive.at(-5).slice(1, 3))
  assert.deepEqual(cue.from, arrive.at(-3).slice(1, 3))
  assert.ok(cue.to[0] < 0.5)
  const s = analyze(d, [cue])
  assert.deepEqual(s.mine, [0])
  assert.equal(s.problems[0].skill, "block")
  assert.deepEqual(
    coach({ ...d, players: d.players.map((p) => (p[1] === 1 ? [p[0], 1, 0.68, ...p.slice(3)] : p)) }),
    [],
  )
  assert.deepEqual(coach({ ...d, shuttle: [...arrive, ...rise.slice(7)] }), [])
  assert.deepEqual(coach({ ...d, events: [[2.5, 1]] }), [])
  assert.deepEqual(
    coach({
      ...d,
      events: [
        [2.5, 0],
        [3, 2],
      ],
    }),
    [],
  )
  assert.deepEqual(coach({ ...d, rallies: [{ ...d.rallies[0], win: null }] }), [])
  assert.deepEqual(coach({ ...d, projections: [] }), [])
})

test("Personal loss counts don't absorb partner errors, opponent winners or corrections", () => {
  const cue = { ...report.rallies[0].review.cue, skill: "block", time: 0.84, player: 0, positive: false }
  const all = ["miss", "wide", "miss", "winner", "net", "unclear", "miss"].map((reason, i) => ({
    start: i * 2,
    end: i * 2 + 1,
    game: 1,
    serve: true,
    mine: false,
    win: i === 6,
    review: {
      player: i === 4 ? 1 : 0,
      outcome: false,
      side: [0, 1],
      shot: "block",
      reason,
      ...(i === 0 ? { cue } : {}),
    },
  }))
  const d = { ...report, me: 0, mate: 1, rallies: all }
  const s = analyze(d, coach(d))
  assert.deepEqual(s.mine, [0, 1, 2])
  assert.deepEqual(s.partner, [4])
  assert.deepEqual(s.winners, [3])
  assert.deepEqual(s.unclassified, [5])
  assert.deepEqual(s.problems[0].ids, [0, 1, 2])
  assert.match(s.problems[0].pattern, /2.*1/)
  assert.deepEqual(s.personal.flatMap((p) => p.ids).sort(), [0, 1, 2])
  assert.deepEqual(s.reasons.flatMap((p) => p.ids).sort(), [0, 1, 2, 4])
})
test("Only a reviewed action or a matching measured contact can place a fault on the court", () => {
  const rally = {
    start: 1,
    end: 3,
    game: 1,
    win: false,
    serve: false,
    review: { outcome: false, player: 0, side: [0, 1], time: 1.04, reason: "net" },
  }
  const d = {
    me: 0,
    mate: 1,
    players: [foot(1, 0.2, 0.79), foot(1, 0.9, 0.82, 1), foot(2.93, 0.89, 0.92)],
    events: [],
    rallies: [rally],
  }
  const get = (data, id = 0) => spatial(data, id, analyze(data).errors)
  const g = get(d)
  assert.equal(g.errorPositions.size, 1)
  assert.equal(g.faults[2].v, 1)
  assert.equal(g.faults[2].visits.get(0), 1)
  assert.equal(g.faults[5].v, 0)
  assert.equal(get(d, 1).errorPositions.size, 0)
  assert.equal(get({ ...d, players: d.players.slice(1) }).errorPositions.size, 0)
  assert.equal(get({ ...d, rallies: [{ ...rally, win: true }] }).errorPositions.size, 0)
  const unknown = { ...d, rallies: [{ ...rally, review: { ...rally.review, time: undefined } }] }
  assert.equal(get(unknown).errorPositions.size, 0)
  assert.equal(get({ ...unknown, events: [[2.9, 1]] }).errorPositions.size, 0)
  assert.equal(get({ ...unknown, events: [[2.9, 0]] }).faults[5].v, 1)
})
test("A shot filter only counts located contacts by the selected player and preserves the full court", () => {
  const rallies = ["block", "return", "block", "block", "return"].map((shot, i) => ({
    start: 2 * i,
    end: 2 * i + 1.5,
    game: 1,
    win: false,
    serve: false,
    review: { outcome: false, player: i === 4 ? 1 : 0, side: [0, 1], time: 2 * i + 1, shot, reason: "net" },
  }))
  const data = {
    me: 0,
    mate: 1,
    events: [],
    rallies,
    players: [
      foot(1, 0.2, 0.79),
      foot(3, 0.78, 0.8),
      foot(5.06, 0.88, 0.92),
      foot(7.32, 0.42, 0.67),
      foot(9, 0.51, 0.73, 1),
    ],
  }
  const { errors } = analyze(data)
  const grid = spatial(data, 0, errors)
  const groups = shotBreakdown(grid, errors)
  assert.deepEqual(groups, [
    { label: "Блок", ids: [0, 2] },
    { label: "Приём", ids: [1] },
  ])
  assert.deepEqual(lessonCourt(grid, errors, [0, 2, 3]), {
    selection: { role: 0, mode: 3, shot: "Блок", area: 2, index: 0 },
    count: 2,
  })
  // Don't mix shots, include a different outcome for the same shot or
  // jump to a player's position when the camera lost them.
  assert.equal(lessonCourt(grid, errors, [0, 1]), undefined)
  assert.equal(lessonCourt(grid, errors, [0, 3]), undefined)
  assert.equal(lessonCourt(grid, errors, [3, 4]), undefined)
  const blocks = onlyShots(grid, groups[0].ids)
  assert.deepEqual([...blocks.errorPositions.keys()], [0, 2])
  assert.deepEqual(
    blocks.faults.map((c) => c.v),
    [0, 0, 1, 0, 0, 1],
  )
  assert.deepEqual([...blocks.faults[5].zones.keys()], [2])
  assert.equal(blocks.faults[5].visits.get(2), 5.06)
  assert.deepEqual([...onlyShots(grid).errorPositions.keys()], [0, 1, 2])
  assert.deepEqual(shotBreakdown(spatial(data, 1, errors), errors), [{ label: "Приём", ids: [4] }])
})
test("An opponent's outright service winner is not the selected player's service error", () => {
  const row = {
    ...window,
    win: false,
    serve: false,
    mine: false,
    review: { outcome: false, side: [0, 1], reason: "winner", shot: "serve" },
  }
  const game = { me: 0, mate: 1, rallies: [row] }
  assert.deepEqual(analyze(game).winners, [0])
  assert.deepEqual(analyze(game).mine, [])
  assert.deepEqual(analyze({ ...game, rallies: [{ ...row, serve: true }] }).winners, [])
})
const { matchSelection, personalErrors, winCount } = await import(source("progress"))
test("Progress replays contain only confirmed errors by the selected player", () => {
  const net = {
    win: false,
    serve: false,
    mine: false,
    review: { outcome: false, side: [0, 1], player: 1, shot: "return", reason: "net" },
  }
  const data = {
    me: 1,
    rallies: [
      net,
      { ...net, win: true },
      { ...net, review: { ...net.review, player: 0 } },
      { ...net, win: null },
      { ...net, serve: true },
      net,
    ],
  }
  assert.deepEqual(matchSelection("#loss-net", data)?.ids, [0, 5])
  assert.equal(matchSelection("#loss-net-6", data)?.first, 5)
  assert.equal(matchSelection("#loss-net-3", data)?.first, undefined)
  assert.equal(matchSelection("#loss-net-2", { ...data, me: null }), undefined)
  assert.deepEqual(matchSelection("#loss-net", { ...data, me: 0 })?.ids, [2])
  assert.equal(matchSelection("#loss-net", { ...data, me: 3 }), undefined)
  assert.equal(matchSelection("#loss-miss", data), undefined)
  assert.equal(matchSelection("#loss-constructor", data), undefined)
  assert.equal(matchSelection("#loss-winner", data), undefined)
  assert.equal(matchSelection("#phase-net", data), undefined)
  assert.deepEqual(matchSelection("#phase-return", data)?.ids, [0, 1, 2, 5])
  assert.deepEqual(matchSelection("#phase-serve", data)?.ids, [4])
  assert.equal(matchSelection("#phase-mine", data), undefined)
})
test("Progress uses absolute player counts and ratio of totals, not average of rates", () => {
  const games = [
    { id: "first", summary: { mine: [1, 1], errors: { net: 1, wide: 2 } } },
    { id: "second", summary: { mine: [0, 7], errors: { net: 2, winner: 1 } } },
    { id: "absent", summary: {} },
  ]
  const errors = personalErrors(games)
  assert.deepEqual(
    errors.map((x) => [x.reason, x.total]),
    [
      ["net", 3],
      ["wide", 2],
    ],
  )
  assert.deepEqual(
    errors[0].matches.map((x) => x.game.id),
    ["second", "first"],
  )
  assert.deepEqual(winCount(games, "mine"), [1, 8])
  assert.deepEqual(winCount(games, "return"), [0, 0])
})
test("The turn of the shuttle sets the return pause even when the audio is one frame late", () => {
  const arrive = Array.from({ length: 19 }, (_, i) =>
    pt(30 + i, 0.27 + 0.02 * i, 0.43 - 0.0013 * i * (18 - i) + (0.09 * i) / 18),
  )
  const reply = Array.from({ length: 23 }, (_, j) => {
    const i = j + 1
    return pt(48 + i, 0.63 - (0.13 * i) / 23, 0.52 - 0.001 * i * (23 - i) + (0.04 * i) / 23)
  })
  const d = sideView(
    [...arrive, ...reply],
    [
      [1, 2],
      [1.633, 0],
    ],
    { serve: false, mine: false },
  )
  const [cue] = coach(d)
  assert.equal(cue.skill, "return")
  assert.equal(cue.time, 1.5)
})
test("A measured overhead is shown once, stays with its hitter and disappears on a correction", () => {
  const incoming = Array.from({ length: 15 }, (_, i) => pt(46 + i, 0.52 + 0.012 * i, 0.08 + 0.012 * i))
  const reply = Array.from({ length: 19 }, (_, j) => {
    const i = j + 1
    return pt(60 + i, i <= 4 ? 0.688 - 0.03 * i : 0.568 - 0.004 * i, 0.248 + 0.018 * i)
  })
  const evidence = { outcome: false, side: [0, 1], player: 0, time: 2, shot: "overhead", reason: "net" }
  const data = sideView([...incoming, ...reply], [[2, 0]], { estimate: { fault: evidence } }, 0.76)
  const row = data.rallies[0]
  const tips = coach(data)
  assert.equal(tips.length, 1)
  assert.equal(tips[0].skill, "smash")
  assert.equal(tips[0].reviewed, false)
  assert.equal(tips[0].time, 1.9)
  assert.deepEqual(tips[0].shuttle, incoming.at(-4).slice(1, 3))
  assert.deepEqual(matchSelection("#loss-net", data).ids, [0])
  const other = { ...data, me: 1, mate: 0 }
  assert.equal(matchSelection("#loss-net", other), undefined)
  assert.deepEqual(tactics(other, [1, 0], 4), [])
  const changed = { ...data, rallies: [{ ...row, win: true }] }
  assert.equal(matchSelection("#loss-net", changed), undefined)
  assert.deepEqual(coach(changed), [])
  assert.deepEqual(coach({ ...data, projections: [] }), [])
  const override = {
    ...data,
    rallies: [{ ...row, review: { outcome: false, side: [0, 1], reason: "unclear" } }],
  }
  assert.deepEqual(coach(override), [])
  assert.equal(matchSelection("#loss-net", override), undefined)
})

function driftReport(sideView = false, far = false) {
  const view = (x, y) => (sideView ? [y, 1 - x] : [x, y])
  const projection = sideView ? [0, 1, 0, -1, 0, 1, 0, 0] : [1, 0, 0, 0, 1, 0, 0, 0]
  const players = [],
    projections = [],
    shuttle = []
  for (let k = -4; k <= 6; k++) {
    const t = 1 + k / 10
    const u = 0.3 - k * 0.035
    const x = far ? 1 - u : u,
      y = far ? 0.18 : 0.82
    players.push([t, 0, ...view(x, y), x, y, 0.9])
    players.push([t, 1, ...view(0.5, far ? 0.32 : 0.68), 0.5, far ? 0.32 : 0.68, 0.9])
    projections.push([t, ...projection])
  }
  const impact = players.find((p) => p[0] === 1 && p[1] === 0)
  for (let k = -4; k <= 5; k++) shuttle.push([1 + k / 30, impact[2] + k * 0.02, impact[3] - 0.12, 0.9])
  return {
    me: 0,
    mate: 1,
    players,
    projections,
    shuttle,
    events: [[1, 0]],
    rallies: [{ start: 0, end: 2, win: null, mine: null, serve: null }],
  }
}

test("A measured recovery step survives a camera turn and change of ends without inventing a loss", () => {
  for (const lateral of [false, true])
    for (const far of [false, true]) {
      const d = driftReport(lateral, far)
      const tips = tactics(d, [0, 1], 4)
      assert.equal(tips.length, 1)
      const tip = tips[0]
      assert.equal(tip.skill, "sideRecovery")
      assert.equal(tip.flank, "left")
      assert.equal(tip.index, 0)
      assert.equal(tip.time, 1.1)
      assert.deepEqual(tip.shuttle, d.shuttle.find((p) => p[0] === tip.time).slice(1, 3))
      const axis = lateral ? 1 : 0
      assert.ok(Math.abs(tip.to[axis] - 0.5) < Math.abs(tip.from[axis] - 0.5))
      const a = analyze(d, tips)
      assert.deepEqual(a.problems[0].ids, [0])
      assert.equal(a.errors.size, 0)
      assert.deepEqual(a.known, [])
      d.rallies[0].win = false
      const lost = analyze(d, tactics(d, [0, 1], 4))
      assert.deepEqual(lost.problems[0].ids, [0])
      assert.deepEqual(lost.unclassified, [0])
    }
})

test("No footwork cue on a missing contact, predicted flight, track gap or an ambiguous partner", () => {
  const d = driftReport()
  for (const change of [
    { events: [] },
    { events: [[1, 1]] },
    {
      events: [
        [1, 0],
        [1.32, 2],
      ],
    },
    { shuttle: [], flight: d.shuttle },
    { projections: [] },
    { players: d.players.filter((p) => p[0] < 1.15 || p[0] > 1.45) },
    { players: d.players.filter((p) => p[1] !== 1) },
    { rallies: [{ ...d.rallies[0], end: 1.2 }] },
    { rallies: [{ ...d.rallies[0], review: { side: [0, 1], outcome: null } }] },
  ])
    assert.deepEqual(tactics({ ...d, ...change }, [0, 1], 4), [])
})

test("The reply can cancel a premature criticism of drift", () => {
  const d = driftReport()
  const more = []
  for (let k = 1; k <= 4; k++) {
    const t = 1.6 + k / 10
    more.push(foot(t, 0.09 + 0.05 * k, 0.82), foot(t, 0.5, 0.68, 1), foot(t, 0.45, 0.22, 2))
  }
  d.players.push(...more)
  d.events.push([1.95, 2])
  assert.equal(
    coach(d).some((t) => !t.positive),
    false,
  )
  const pinned = {
    ...d,
    players: d.players.map((p) => (p[0] > 1.6 && p[1] === 0 ? foot(p[0], 0.09, 0.82) : p)),
  }
  assert.match(coach(pinned)[0].fact, /К ответу соперника/)
  const covered = {
    ...pinned,
    events: [
      [1, 0],
      [1.92, 1],
    ],
  }
  assert.equal(
    coach(covered).some((t) => !t.positive),
    false,
  )
})

test("Pair rotation needs a real flight, both movements and a covering partner after the turn", () => {
  const d = driftReport()
  d.players = []
  d.projections = []
  d.events = []
  d.shuttle = []
  for (let k = 0; k <= 20; k++) {
    const t = k / 10
    const u = Math.min(1, k / 11)
    d.players.push(foot(t, 0.48, 0.87 - 0.13 * u), foot(t, 0.82, 0.78 + 0.16 * u, 1))
    d.projections.push([t, 1, 0, 0, 0, 1, 0, 0, 0])
    d.shuttle.push([t, 0.3 + 0.2 * t, 0.23, 0.95], [t + 0.05, 0.31 + 0.2 * t, 0.24, 0.89])
  }
  const cue = coach(d)[0]
  assert.equal(cue.positive, true)
  assert.equal(cue.skill, "netFollow")
  assert.ok(cue.to[1] < cue.from[1])
  assert.deepEqual(coach({ ...d, shuttle: [] }), [])
  assert.deepEqual(coach({ ...d, players: d.players.filter((p) => p[1] === 0 || p[0] < 0.7) }), [])
  assert.deepEqual(coach({ ...d, rallies: [{ ...d.rallies[0], end: 0.9 }] }), [])
})
test("The back player can cover a forward rotation without a false contact or a future rally", () => {
  const d = driftReport()
  d.rallies[0].end = 2.5
  d.events = []
  d.players = []
  d.shuttle = []
  d.projections = []
  for (let k = 0; k <= 25; k++) {
    const t = k / 10
    const u = Math.min(1, Math.max(0, (k - 8) / 10))
    d.players.push(foot(t, 0.32, 0.685 + 0.028 * t), foot(t, 0.74, 0.85 - 0.21 * u, 1))
    d.projections.push([t, 1, 0, 0, 0, 1, 0, 0, 0])
    if (t >= 0.7 && t < 1.6)
      d.shuttle.push([t, 0.3 + 0.2 * t, 0.23, 0.95], [t + 0.05, 0.31 + 0.2 * t, 0.24, 0.89])
  }
  const [tip] = coach(d)
  assert.ok(tip.positive && tip.skill === "moveBack")
  assert.ok(tip.to[1] > tip.from[1])
  assert.deepEqual(coach({ ...d, rallies: [{ ...d.rallies[0], end: 1.55 }] }), [])
})

test("Only a measured wide step after the server's own delivery is a drill, never an assigned fault", () => {
  for (const turn of [1, -1]) {
    const row = { start: 0, end: 5, serve: true, mine: true, win: false, estimate: { play: [1, 3] } }
    const d = { ...driftReport(), players: [], projections: [], events: [], shuttle: [], rallies: [row] }
    for (let k = 0; k < 50; k++) {
      const t = k / 10
      const x = 0.5 - turn * 0.28 * Math.min(1, Math.max(0, t - 1.3))
      d.players.push(foot(t, x, 0.5 + turn * 0.17), foot(t, 0.5, 0.5 + turn * 0.36, 1))
      d.projections.push([t, 1, 0, 0, 0, 1, 0, 0, 0])
      if (t >= 1.3 && t < 2)
        d.shuttle.push([t, 0.8 - t * 0.2, 0.35, 0.8], [t + 0.05, 0.79 - t * 0.2, 0.36, 0.9])
    }
    const tips = coach(d)
    assert.equal(tips.length, 1)
    assert.equal(tips[0].skill, "serveBase")
    assert.equal(tips[0].flank, "left")
    assert.equal(tips[0].time, 1.3)
    const stats = analyze(d, tips)
    assert.deepEqual(stats.mine, [])
    assert.deepEqual(stats.unclassified, [0])
    assert.match(stats.problems[0].pattern, /вдоль сетки/)
    const map = spatial(d, 0)
    assert.equal(map.total, 20)
    assert.equal(map.positions.get(0)[0][0], 1)
    for (const change of [{ mine: false }, { serve: false }, { win: null }, { estimate: { play: [0, 4] } }])
      assert.deepEqual(coach({ ...d, rallies: [{ ...row, ...change }] }), [])
    assert.deepEqual(coach({ ...d, shuttle: [] }), [])
    assert.deepEqual(coach({ ...d, players: d.players.filter((p) => p[1] === 0) }), [])
  }
})

function highReceive(turn = 1, mirror = 1) {
  const d = {
    ...driftReport(),
    players: [],
    projections: [],
    events: [],
    shuttle: [],
    flight: [],
    rallies: [],
  }
  for (const [j, win] of [false, true].entries()) {
    const start = 2 + j * 8,
      stop = start + 2.55
    const estimate = { server: 2, serve: false, win, play: [start, stop] }
    d.rallies.push({ start: start - 1.6, end: stop + 2.5, win, serve: false, mine: false, estimate })
    const receiver = 0.5 + mirror * 0.175,
      server = 0.5 - mirror * 0.072
    const other = 0.5 - turn * 0.19
    for (let k = -10; k <= 28; k++) {
      const t = start + k / 10
      const u = Math.max(0, k / 10 - (win ? 0.1 : 0.64))
      const z = 0.5 + turn * (0.23 + Math.min(0.13, u * 0.12))
      d.players.push(
        foot(t, receiver, z),
        foot(t, 0.5 - mirror * 0.18, 0.5 + turn * 0.35, 1),
        foot(t, server, other, 2),
      )
      d.projections.push([t, 1, 0, 0, 0, 1, 0, 0, 0])
    }
    for (let k = 0; k < 12; k++)
      d.shuttle.push([start + k / 30, server + mirror * k * 0.009, other - 0.095 - k * 0.015, 0.88])
  }
  return d
}

test("A high receive compares the player's first movement on both ends without inventing a fault", () => {
  for (const turn of [-1, 1])
    for (const mirror of [-1, 1]) {
      const d = highReceive(turn, mirror)
      const tips = coach(d)
      assert.equal(tips.length, 2)
      assert.deepEqual(
        tips.map((t) => [t.index, t.time, t.player, t.skill, t.positive]),
        [
          [0, 2, 0, "receiveStep", false],
          [1, 10, 0, "receiveStep", true],
        ],
      )
      assert.ok(tips.every((t) => (t.to[1] - t.from[1]) * turn > 0))
      assert.deepEqual(tips[0].shuttle, d.shuttle[0].slice(1, 3))
      assert.equal(tips[0].earlierReceive, tips[1].index)
      assert.equal(tips[1].earlierReceive, undefined)
      const stats = analyze(d, tips)
      assert.deepEqual(stats.mine, [])
      assert.deepEqual(stats.unclassified, [0])
      assert.equal(stats.problems[0].skill, "receiveStep")
      assert.equal(stats.strengths.length, 1)
      assert.match(stats.problems[0].pattern, /На высокой подаче/)
      // A changed result also removes the comparison from the other point.
      d.rallies[1].win = false
      const plain = coach(d)
      assert.equal(plain.length, 1)
      assert.equal(plain[0].earlierReceive, undefined)
      assert.doesNotMatch(plain[0].fact, /№/)
    }
})

test("Service order, a low flight or a retreat alone cannot select a receiver", () => {
  function noAdvice(change) {
    const d = highReceive()
    d.rallies = d.rallies.slice(0, 1)
    change(d, d.rallies[0])
    assert.ok(!coach(d).some((t) => t.skill === "receiveStep"))
  }
  noAdvice((d, row) => {
    row.serve = true
  })
  noAdvice((d, row) => {
    row.estimate.server = 1
  })
  noAdvice((d, row) => {
    row.estimate.server = null
  })
  noAdvice((d, row) => {
    row.win = null
  })
  noAdvice((d, row) => {
    row.end = 8
    row.estimate.play[1] = 7.5
  })
  noAdvice((d) => {
    d.shuttle.splice(3, 5)
  })
  noAdvice((d) => {
    d.shuttle.forEach((p) => {
      p[2] = 0.2
    })
  })
  noAdvice((d) => {
    d.shuttle.forEach((p) => {
      p[1] += 0.3
    })
  })
  noAdvice((d) => {
    d.players = d.players.filter((p) => p[1] !== 1)
  })
  noAdvice((d) => {
    d.players = d.players.filter((p) => p[1] !== 0 || Math.abs(p[0] - 2.8) > 0.25)
  })
  noAdvice((d) => {
    d.players.forEach((p) => {
      if (p[1] === 2) p[2] = p[4] = 0.57
    })
  })
  noAdvice((d) => {
    d.events = [[2.45, 1]]
  })
  noAdvice((d) => {
    d.projections = []
  })
})
