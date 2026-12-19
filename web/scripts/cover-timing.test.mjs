import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import ts from "typescript"

function moduleURL(name, dependencies = {}) {
  const path = new URL("../src/components/cover/" + name + ".ts", import.meta.url)
  let { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })
  for (const [key, url] of Object.entries(dependencies))
    outputText = outputText.replaceAll('"./' + key + '"', '"' + url + '"')
  return "data:text/javascript;base64," + Buffer.from(outputText).toString("base64")
}
const direction = moduleURL("direction")
const {
  ease, inkOpacity, follow, scrub, shot, chapter, captions, progressAt, craneTime, timeAt, frameAt, flightTime, COUNT,
  JOIN, ENTRY, reach, contact, wideStop, cameraStep, presentation, readingPoint, photoMask, studioFlight,
} = await import(direction)
const { craneCamera } = await import(moduleURL("crane", { direction }))
const { camera } = await import(moduleURL("episode"))
const almost = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) < eps, a + " vs " + b)

test("The green camera starts still, reverses exactly and reaches the existing lens without a cut", () => {
  const values = Array.from({ length: 1001 }, (_, i) => studioFlight(i / 1000))
  assert.equal(values[0], 0)
  assert.equal(values.at(-1), 1)
  for (let i = 1000; i > 0; i--) {
    const p = i / 1000
    assert.ok(values[i] >= values[i - 1])
    assert.equal(studioFlight(p), values[i])
    if (p >= .31) almost(values[i], shot(p).flight)
  }
  const slope = fn => (fn(.31) - fn(.3099)) / .0001
  almost(slope(studioFlight), slope(p => shot(p).flight), .00001)
})

test("near-invisible ink never flashes at the start or end of a fade", () => {
  for (const n of [0, Number.EPSILON, 2.648e-7, 1e-5, .00048, -1, NaN]) assert.equal(inkOpacity(n), 0)
  for (const n of [.0005, .1, .7, 1]) assert.equal(inkOpacity(n), n)
  for (let i = 0; i < 80; i++) {
    const nearEnd = 1 - 2 ** -i
    // A globalAlpha outside [0,1] would silently inherit the last draw.
    assert.ok(ease(0, 1, nearEnd) <= 1)
    if (i > 6) assert.equal(inkOpacity(1 - ease(0, 1, nearEnd)), 0)
  }
})

test("the return maps every pose both ways and keeps the original fixed-camera interval", async () => {
  const { courtCount, courtFrame, courtScroll, courtStep } = await import(moduleURL("exposures"))
  const poster = courtFrame(wideStop)
  assert.equal(poster, 100)
  assert.equal(shot(wideStop).angle, 1)
  assert.ok(shot(wideStop).clock > contact && shot(wideStop).clock < reach)
  assert.equal((courtCount - 1) % courtStep, 0)
  for (let i = 0; i < courtCount; i++) {
    const p = courtScroll(i)
    almost(courtFrame(p), i)
    if (i) assert.ok(p > courtScroll(i - 1))
    if (i >= 54 && i <= 137) {
      const row = shot(p)
      assert.equal(row.flight, 1)
      assert.equal(row.angle, 1)
      assert.equal(row.photo, 0)
    }
  }
  almost(courtFrame(0), 0)
  almost(courtFrame(1), courtCount - 1)
})

test("All scrub frames are individually addressable, including the entry and the join", () => {
  for (let k = 0; k < COUNT; k++) {
    almost(frameAt(timeAt(k)), k)
    if (k) assert.ok(timeAt(k) > timeAt(k - 1))
  }
  almost(timeAt(0), -.24)
  almost(timeAt(ENTRY), 0)
  almost(timeAt(COUNT - 1), JOIN)
  for (let i = 0; i <= 1000; i++) almost(craneTime(progressAt(i / 1000)), i / 1000, 1e-6)
})

test("The entrance and an early scroll share one reversible camera without frame rounding", () => {
  almost(flightTime(0, 0), -.24)
  almost(flightTime(0, 1), 0)
  for (const rate of [20, 24, 30, 60, 90, 120, 144]) {
    for (const delay of [0, .1, .6, 1.3]) {
      let c = { value: 0, speed: 0 }, prior = -.24
      for (let i = 1; i < rate * 2.7; i++) {
        const sec = i / rate
        c = cameraStep(c, sec >= delay ? 1 : 0, 1 / rate)
        const normal = shot(presentation(c.value)).flight
        const local = flightTime(normal, sec / 1.24)
        assert.ok(local >= prior - 1e-8 && local <= normal + 1e-8)
        if (normal >= .34 || sec >= 1.24) almost(local, normal)
        prior = local
      }
      almost(prior, 1)
    }
  }
})

// Normalised pinhole coordinates from Blender's world_to_camera_view. These
// are independent of viewport, shipping frame resolution and device scale.
const landmarks = [[2.95, 6.7, 1.524], [3.15, 6.7, 1.524], [3.05, 6.7, 1.4875],
  [3.09, 6.7, 1.426], [3.05, 6.67, 1.545]]
const bake = [
  [0.37,[[0.289894998,1.157947183],[0.828751087,0.325327277],[0.648188055,0.817280024],[0.71690464,0.958820846],[0.439642906,0.427152514]]],
  [0.44,[[0.455511332,1.017315391],[0.871943772,0.315134823],[0.72333324,0.752881676],[0.780569971,0.88367065],[0.539148629,0.415875852]]],
  [0.4875,[[0.55220294,0.854917139],[0.867968202,0.330479264],[0.746470809,0.684230357],[0.79627192,0.799200177],[0.599764228,0.41931802]]],
  [0.525,[[0.599647284,0.734251827],[0.837037325,0.354609728],[0.73990041,0.627303243],[0.782132804,0.722637087],[0.628683567,0.428250194]]],
  [0.55,[[0.617758632,0.668667197],[0.807510257,0.373825312],[0.726899505,0.592902571],[0.763054192,0.672481954],[0.638863862,0.435905874]]],
  [0.577,[[0.630347908,0.613067746],[0.775077701,0.39481771],[0.711386204,0.561338603],[0.740573108,0.623426467],[0.64575392,0.444402695]]],
  [0.58,[[0.631581426,0.607820302],[0.771779537,0.397071838],[0.709863484,0.558235735],[0.738281488,0.6184358],[0.646491528,0.445315301]]]
]

test("Web and physical lenses register to a tenth of a screen pixel", () => {
  for (const [phase, positions] of bake) {
    const view = craneCamera(phase)
    landmarks.forEach((point, i) => {
      const { x, y } = view(...point)
      const [a, b] = positions[i]
      assert.ok(Math.hypot(x - a, y - b) * 2160 < .1, [phase, i, x, a, y, b].join(" "))
    })
  }
})
test("No seam between the square film gate and the calibrated replay", () => {
  const view = camera(1, contact)
  const crane = craneCamera(1)
  for (const x of [0, .46, 3.05, 5.64, 6.1]) for (const y of [0, 4.72, 6.7, 8.68, 13.4]) {
    for (const z of [0, .79, 1.524, 1.55]) {
      const one = view(x, y, z)
      const two = crane(x, y, z)
      almost(two.x, one.x)
      almost(two.y, .5 + (one.y - .5) * 9 / 16)
    }
  }
})

test("The cut is the same in both directions. The original photograph is held at the posed frame", () => {
  const track = Array.from({ length: 2001 }, (_, i) => shot(i / 2000))
  for (let i = 2000; i >= 0; i--) {
    const m = track[i]
    assert.deepEqual(shot(i / 2000), m)
    assert.ok(Object.values(m).every(Number.isFinite))
    if (m.photo > 0) almost(m.clock, reach)
    if (m.flight < 1) almost(m.clock, contact)
    if (i) {
      assert.ok(m.flight >= track[i - 1].flight && m.clock >= track[i - 1].clock)
      assert.ok(m.angle <= track[i - 1].angle)
    }
  }
  almost(track[0].title, 0)
  almost(track[1000].title, 1)
  almost(track[2000].title, 2)
  almost(track[2000].photo, 1)
  almost(track[2000].angle, 0)
})

test("Every scroll position resolves to one readable title after a gesture", () => {
  for (const hz of [30, 60, 120]) {
    for (let i = 0; i <= 1000; i++) {
      const current = i / 1000, end = chapter(current)
      let cursor = { value: (end === 0 ? 1 : end - 1) / 2, speed: 0 }
      let dim = 0
      for (let j = 0; j < hz / 2; j++) {
        cursor = follow(cursor, end * .5, 1 / hz, 33, 1.91)
        if (Math.max(...captions(cursor.value)) < .4) dim++
      }
      assert.equal(captions(cursor.value)[end], 1)
      assert.ok(dim / hz < .15)
    }
  }
  assert.equal(chapter(.33), 0)
  assert.equal(chapter(.345, 0), 0)
  assert.equal(chapter(.345, 1), 1)
  assert.equal(chapter(.37), 1, "the long title leaves before the outer rail reaches the copy")
  assert.equal(chapter(.76, 2), 2)
  assert.equal(chapter(.78, 1), 2)
})

test("the dolly removes idle travel without changing a replay cue or poster", () => {
  let prev = -1
  for (let i = 0; i <= 8000; i++) {
    const p = i / 8000
    const lens = presentation(p)
    assert.ok(lens > prev, "camera reversed at " + p)
    if (p <= .205 || p >= .52) almost(lens, p)
    if (i > 0) assert.ok((lens - prev) * 8000 < 2.3, "lens jump at " + p)
    prev = lens
  }
  for (const p of [.21, .31, .516]) {
    const d = 1e-5
    almost((presentation(p + d) - presentation(p - d)) / (2 * d), 1, .001)
  }
  almost(presentation(wideStop), wideStop)
})

test("direct jumps preserve the shot, title order and hold at all display rates", () => {
  for (const [from, to] of [[0, 1], [1, 0], [0, wideStop], [wideStop, 1]]) {
    const times = []
    const direction = Math.sign(to - from)
    for (const hz of [20, 24, 30, 50, 60, 90, 120, 144]) {
      let cursor = { value: from, speed: 0 }
      let last = shot(from)
      const titles = new Set([chapter(from)])
      let frames = 0, actors = 0
      while (cursor.value !== to && frames++ < 5 * hz) {
        const next = cameraStep(cursor, to, 1 / hz)
        const point = readingPoint(next, to)
        assert.ok((point - next.value) * direction >= -1e-9)
        assert.ok((to - point) * direction >= -1e-9)
        titles.add(chapter(point))
        const now = shot(presentation(next.value))
        assert.ok((now.p - last.p) * direction >= 0)
        if (now.p > .3875 && now.p < .4225) actors++
        assert.ok(Math.abs(now.clock - last.clock) * hz < 1.33, "rushed strike")
        assert.ok(Math.abs(now.angle - last.angle) * hz < 3.8, "abrupt orbit")
        for (const x of [last.photo, 1 - last.photo]) assert.ok(x >= 0 && x <= 1)
        for (const weight of [a => photoMask(a).edge, a => photoMask(1 - a).edge])
          assert.ok(Math.abs(weight(now.photo) - weight(last.photo)) * hz < 6.5, "hard cut")
        cursor = next
        last = now
      }
      if (from === 0 || to === 0) assert.ok(actors / hz >= .1, "players appeared in a flash")
      assert.deepEqual(cursor, { value: to, speed: 0 })
      const route = [0, 1, 2].filter(i => i >= Math.min(chapter(from), chapter(to)) && i <= Math.max(chapter(from), chapter(to)))
      assert.deepEqual([...titles], direction < 0 ? route.reverse() : route)
      times.push(frames / hz)
    }
    assert.ok(Math.max(...times) - Math.min(...times) < .075, "camera speed changes with display frequency")
  }
})

test("the opening title holds while the camera crosses the unoccupied net", () => {
  for (const [from, to] of [[0, 1], [1, 0], [0, wideStop], [wideStop, 0]]) {
    for (const hz of [20, 24, 30, 50, 60, 90, 120, 144]) {
      let cursor = { value: from, speed: 0 }
      let goal = chapter(from)
      let reading = { value: goal / 2, speed: 0 }
      let gap = 0
      for (let frame = 0; frame < hz * 5 && cursor.value !== to; frame++) {
        cursor = cameraStep(cursor, to, 1 / hz)
        goal = chapter(readingPoint(cursor, to), goal)
        reading = follow(reading, goal / 2, 1 / hz, 33, 1.91)
        const { flight } = shot(presentation(cursor.value))
        // In the narrow crop the shuttle leaves at .659 and the post enters at .721.
        if (flight >= .659 && flight < .721) {
          gap++
          assert.equal(captions(reading.value)[0], 1, "the only subject left is fading")
        }
      }
      assert.ok(gap > 0 && gap / hz <= .15, "expected up to 150 ms of net in a direct jump")
    }
  }
})

test("a reversal carries momentum and a suspended tab cannot skip a scene", () => {
  let cursor = { value: .4, speed: 0 }
  for (let i = 0; i < 10; i++) cursor = cameraStep(cursor, 1, 1 / 60)
  const back = cameraStep(cursor, 0, .001)
  assert.ok(back.speed > 0 && back.speed < cursor.speed)
  assert.equal(readingPoint(back, 0), back.value)
  assert.deepEqual(cameraStep(back, 1, 75), cameraStep(back, 1, .05))
  for (const p of [0, .345, wideStop, .76, 1])
    assert.equal(readingPoint({ value: p, speed: 0 }, 1 - p), p)
})

test("the player resolves before the background and both fade continuously", () => {
  let left = 0, right = 0
  for (let i = 0; i <= 1000; i++) {
    const a = i / 1000
    const { edge, focus } = photoMask(a)
    const center = edge + (1 - edge) * focus
    assert.ok(focus >= 0 && focus <= 1 && edge >= left && center + 1e-12 >= right)
    assert.ok(edge <= center && center <= 1)
    almost((edge + center) / 2, a)
    if (a <= .25) assert.equal(edge, 0)
    if (a >= .75) assert.equal(center, 1)
    left = edge
    right = center
  }
})

test("The spring does not introduce display frequency drift or reverse instantly", () => {
  const values = [30, 60, 120, 144].map((rate) => {
    let a = { value: 0, speed: 0 }
    for (let t = 0; t < rate / 6; t++) a = follow(a, .12, 1 / rate)
    const b = follow(a, .04, 1 / 1000)
    assert.ok(b.speed > 0 && b.speed < a.speed)
    return a.value
  })
  for (const n of values) almost(n, values[0])
})

test("Fast flings, tab suspension and keyboard jumps stay bounded", () => {
  for (const rate of [30, 60, 90, 120, 144, 240]) {
    let s = { value: .4, speed: 0 }
    for (let i = 0; i < rate * 6; i++) {
      const goal = i < rate * 3 && Math.sin(i / rate * 21) > 0 ? 1 : 0
      const next = follow(s, goal, i === rate * 2 ? 80 : 1 / rate)
      assert.ok(next.value >= 0 && next.value <= 1)
      assert.ok(Math.abs(next.speed) <= 1.5)
      assert.ok(Math.abs(s.value - next.value) <= .075)
      s = next
    }
    assert.deepEqual(s, { value: 0, speed: 0 })
  }
  for (const i of [0, 1]) almost(scrub(i), i)
})


const { lightShuttle, paintFlight } = await import(moduleURL("quill", { direction, crane: moduleURL("crane", { direction }) }))

test("A rotating shuttle keeps the key light fixed and only resolves barbs at sufficient scale", () => {
  function draw(angle, size, rotation) {
    const a = size * Math.cos(angle), b = size * Math.sin(angle)
    const stop = () => {}, ink = { addColorStop: stop }
    let skin, count = 0
    paintFlight({
      getTransform: () => ({ a, b }), globalAlpha: 1,
      beginPath: stop, moveTo: stop, lineTo: stop, fill: stop, stroke: stop, arc: stop,
      quadraticCurveTo() { count++ },
      createLinearGradient: () => ink,
      createRadialGradient(x, y, _zero, u, v, radius) {
        // The largest radial light belongs to the cork. Resolve its offset
        // in screen coordinates, excluding the scale of the image.
        if (!skin || radius > skin.radius) skin = {
          radius, x: (a * (x - u) - b * (y - v)) / size, y: (b * (x - u) + a * (y - v)) / size,
        }
        return ink
      },
    }, craneCamera(0), 0, 0, true, rotation)
    return { skin, count }
  }
  const macro = draw(0, 2048, 0)
  assert.ok(macro.count > 0)
  for (const roll of [-.22, 0, .6, 1.59]) {
    for (const rotation of [-.96, -.8, -.72, -.6, -.21, 0]) {
      const { skin, count } = draw(roll, 290, rotation)
      almost(skin.x, macro.skin.x)
      almost(skin.y, macro.skin.y)
      assert.equal(count, 0)
    }
  }
})

test("Every fractional exposure is projected directly at display resolution, including on the way back", async () => {
  let extent, first, last
  const stop = () => {}
  const check = (...args) => {
    if (!args.every(Number.isFinite)) throw new Error("Non-finite projection")
  }
  const gradient = (...args) => {
    check(...args)
    return { addColorStop: stop }
  }
  const context = {
    save: stop, restore: stop, setTransform(...args) { extent = args },
    globalAlpha: 1, getTransform() { return { a: extent[0], b: extent[1] } },
    fillRect: check, beginPath: stop, moveTo(x, y) {
      check(x, y)
      first ??= [x, y]
      last = [x, y]
    }, lineTo: check, quadraticCurveTo: check, arc: check,
    fill: stop, stroke: stop, createLinearGradient: gradient, createRadialGradient: gradient,
    drawImage() { assert.fail("A stretched raster frame replaced the live shuttle") },
  }
  function draw(at, side) {
    first = last = undefined
    lightShuttle(context, side, timeAt(at))
    assert.deepEqual(extent, [side, 0, 0, side, 0, 0])
    assert.ok(first && last)
    return [first, last]
  }
  const saved = []
  for (let i = 0; i < COUNT; i++) saved.push(draw(i, 2300))
  for (let i = COUNT - 1; i >= 0; i--) {
    assert.deepEqual(draw(i, 3072), saved[i])
    if (i < COUNT - 1) assert.notDeepEqual(draw(i + .125, 1170), saved[i])
  }
})
