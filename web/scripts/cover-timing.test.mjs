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
  ease, inkOpacity, follow, scrub, shot, chapter, captions, progressAt, craneTime, timeAt, frameAt, manualFrame, COUNT,
  JOIN, ENTRY, reach, contact, wideStop, cameraStep, presentation, readingPoint, photoMask,
} = await import(direction)
const { craneCamera } = await import(moduleURL("crane", { direction }))
const { camera } = await import(moduleURL("episode"))
const almost = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) < eps, a + " vs " + b)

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

test("the return maps every exposure both ways and keeps its plate fixed", async () => {
  const { courtCount, courtFrame, courtScroll, courtStep, onPlate } = await import(moduleURL("exposures"))
  const poster = courtFrame(wideStop)
  assert.equal(poster, 100)
  assert.ok(onPlate(poster))
  assert.ok(shot(wideStop).clock > contact && shot(wideStop).clock < reach)
  assert.equal((courtCount - 1) % courtStep, 0)
  for (let i = 0; i < courtCount; i++) {
    const p = courtScroll(i)
    almost(courtFrame(p), i)
    if (i) assert.ok(p > courtScroll(i - 1))
    if (onPlate(i)) {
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

test("A late download lets the gesture open the lens without a second launch", () => {
  const opening = p => manualFrame(p, shot(p).frame)
  assert.equal(opening(0), 0)
  assert.ok(opening(.009) < .5, "a tiny nudge still shows the start photograph")
  assert.ok(opening(.012) > .5, "a real gesture must start to move the lens")
  let previous = 0
  for (let i = 1; i <= 1600; i++) {
    const p = i / 10000
    const desired = opening(p)
    assert.ok(desired >= previous && desired - previous < .2)
    if (p >= .109) almost(desired, shot(p).frame)
    previous = desired
  }
  // Match velocity on both sides of the splice into the regular tape shot.
  const at = .109, dt = .0002
  const difference = p => opening(p) - shot(p).frame
  almost((difference(at) - difference(at - dt)) / dt, 0, .3)
  for (const rate of [20, 24, 30, 60, 90, 120, 144]) {
    let c = { value: 0, speed: 0 }, prior = 0
    for (let i = 0; i < rate && c.value < .109; i++) {
      c = cameraStep(c, 1, 1 / rate)
      const n = opening(c.value)
      assert.ok(n >= prior && (n - prior) * rate < 1010)
      prior = n
    }
    assert.ok(c.value >= .109)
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


test("The cold flight draws only while needed and hands back one aligned exposure", async t => {
  const { FlightSketch } = await import(moduleURL("quill", { direction, crane: moduleURL("crane", { direction }) }))
  const sketch = new FlightSketch()
  let allocations = 0, draws = 0, available = true
  const stop = () => {}
  const check = (...args) => assert.ok(args.every(Number.isFinite))
  function gradient(...args) {
    check(...args)
    return { addColorStop: stop }
  }
  const doc = globalThis.document
  t.after(() => {
    if (doc === undefined) delete globalThis.document
    else globalThis.document = doc
  })
  globalThis.document = {
    createElement(tag) {
      allocations++
      assert.equal(tag, "canvas")
      return {
        getContext: function () {
          return !available ? null : {
            canvas: this, save: stop, restore: stop, setTransform: check,
            fillRect: () => { draws++ }, beginPath: stop, moveTo: check, lineTo: check,
            fill: stop, stroke: stop, arc: check,
            createLinearGradient: gradient, createRadialGradient: gradient,
          }
        },
      }
    },
  }
  for (let k = 0; k < COUNT; k++) assert.equal(sketch.sample(k, k % 7, true, true), undefined)
  assert.equal(allocations, 0)
  const first = sketch.sample(0, Infinity, true, true)
  assert.equal(first.image.width, 432)
  assert.equal(sketch.sample(.12, 0, true, true).image, first.image)
  assert.equal(draws, 1)
  for (let i = 1; i < COUNT * 2 - 1; i++) {
    const current = sketch.sample(i / 2, 0, true, true)
    assert.equal(current.index, i / 2)
    assert.equal(current.image, first.image)
  }
  assert.equal(allocations, 1)
  assert.equal(draws, (COUNT - 1) * 2 + 1)
  // Settling near a poster is safe. Settling many frames away must keep the shot.
  assert.ok(sketch.sample(56, 20, false, true))
  assert.equal(sketch.sample(56, .5, false, true), undefined)
  assert.equal(sketch.take(), first.image)
  assert.equal(sketch.take(), undefined)
  assert.equal(first.image.width, 432, "the owner can dissolve this frame into the film")
  available = false
  assert.equal(sketch.sample(152, Infinity, true, false), undefined)
  available = true
  const second = sketch.sample(152, 15, true, false)
  assert.equal(second.image.width, 576)
  sketch.discard()
  assert.equal(second.image.width * second.image.height, 1)
  assert.equal(sketch.take(), undefined)
})
