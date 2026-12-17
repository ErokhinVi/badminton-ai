// The synthetic rally on the local landing page needs no account or footage.
import assert from "node:assert/strict"
import { chromium, firefox, webkit } from "playwright"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "Use the local preview server")
const engine = { chromium, firefox, webkit }[process.env.TEST_ENGINE || "chromium"]
assert.ok(engine, "Unknown TEST_ENGINE")
const browser = await engine.launch(
  engine === chromium ? { channel: process.env.BROWSER_CHANNEL || "chrome" } : {},
)
const page = await browser.newPage({
  baseURL,
  viewport: { width: 1440, height: 900 },
  reducedMotion: "no-preference",
})
page.setDefaultTimeout(12000)
const errors = []
page.on("pageerror", (error) => errors.push(error.message))

const track = page.locator(".nm-track")
const plot = track.locator(".nm-plot[data-pose]")
const hits = track.locator(".nm-list button")
const views = track.locator(".nm-camera button")
const seek = track.locator(".nm-slider").getByRole("slider")
const skip = track.locator(".nm-skip")
const play = track.locator(".nm-go")
const rate = track.locator(".nm-rate")
const rallies = track.locator(".nm-switch button")
const frames = () =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

// The slider's native range value can round a fractional crossing time to the nearest step.
async function moment() {
  return track.evaluate((root) => ({
    shot: Number(root.querySelector(".nm-plot").getAttribute("aria-valuenow")),
    selected: [...root.querySelectorAll(".nm-list button")].flatMap((b, i) =>
      b.getAttribute("aria-pressed") === "true" ? [i + 1] : [],
    ),
    time: Number(root.querySelector(".nm-slider input").getAttribute("aria-valuenow")),
    clock: root.querySelector(".nm-clock").textContent,
    score: root.querySelector(".nm-match strong").textContent,
  }))
}

async function expectView(target) {
  await page.waitForFunction((target) => {
    const pose = Number(document.querySelector(".nm-track .nm-plot")?.dataset.pose)
    return Math.abs(pose - target) < 0.003
  }, target)
  assert.equal(
    await views.nth(target).getAttribute("aria-pressed"),
    "true",
    "The active camera must match the view",
  )
  assert.equal(await views.nth(1 - target).getAttribute("aria-pressed"), "false")
}

async function layout(width, height = 900) {
  await page.setViewportSize({ width, height })
  await frames()
  const problems = await track.evaluate((root) => {
    const doc = document.documentElement
    const problems = []
    if (doc.scrollWidth > doc.clientWidth + 1) problems.push("Page scrolls horizontally")
    const pin = root.querySelector(".nm-pin")
    if (getComputedStyle(pin).position === "sticky" && pin.getBoundingClientRect().height > innerHeight + 1)
      problems.push("Sticky court is taller than the viewport")
    for (const selector of [
      ".nm-match",
      ".nm-switch",
      ".nm-list",
      ".nm-plot",
      ".nm-camera",
      ".nm-legend",
      ".nm-playbar",
      ".nm-go",
      ".nm-slider",
      ".nm-rate",
    ]) {
      const el = root.querySelector(selector)
      const box = el.getBoundingClientRect()
      if (!box.width || !box.height || box.left < -1 || box.right > doc.clientWidth + 1)
        problems.push(selector + " is hidden or outside the viewport")
      if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1)
        problems.push(selector + " overflows by " + (el.scrollWidth - el.clientWidth) + "px")
    }
    const seek = root.querySelector(".nm-seek").getBoundingClientRect()
    if (seek.width < 40 || seek.height < 40) problems.push("Seek bar is too small to use")
    return problems
  })
  assert.deepEqual(problems, [], "Net layout at " + width + "px — " + problems.join(", "))
}

try {
  await page.addInitScript(() => sessionStorage.setItem("potok-welcome", "seen"))
  await page.goto("/")
  await track.locator('.nm-camera button[tabindex="0"]').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await track.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }))
  await expectView(0)
  await hits.nth(1).click()
  const chosen = await moment()
  assert.equal(chosen.shot, 2)
  assert.deepEqual(chosen.selected, [2])
  assert.ok(chosen.time > 0, "Selecting a shot must seek to its crossing")

  // Wheel over the court itself. Verify document movement as well as the actual projected net.
  const mesh = plot.locator(".nm-weave")
  const front = await mesh.getAttribute("d")
  const travel = await track.evaluate(
    (el) => el.getBoundingClientRect().height - el.querySelector(".nm-pin").clientHeight,
  )
  assert.ok(travel > 0, "Missing desktop scroll distance")
  const top = await page.evaluate(() => scrollY)
  await plot.hover()
  await page.mouse.wheel(0, Math.round(travel * 0.45))
  await page.waitForFunction(
    ({ top, travel }) => {
      const progress = (scrollY - top) / travel
      const pose = Number(document.querySelector(".nm-track .nm-plot").dataset.pose)
      return progress > 0.1 && progress < 0.9 && Math.abs(progress - pose) < 0.02
    },
    { top, travel },
  )
  assert.ok(Math.abs((await track.locator(".nm-pin").boundingBox()).y) < 2, "The court must stay pinned")
  assert.notEqual(await mesh.getAttribute("d"), front, "The net must rotate during scroll")
  assert.deepEqual(await moment(), chosen, "Scrolling changed the selected shot or time")
  await page.mouse.wheel(0, -Math.ceil(travel))
  await expectView(0)
  assert.ok(
    await page.evaluate((top) => scrollY <= top + 1, top),
    "Reverse wheel did not return to the start",
  )
  assert.deepEqual(await moment(), chosen, "Reversing the camera changed the replay")

  // A partially rotated camera already marks the 3D toggle as pressed. Clicking it must finish the turn.
  await page.mouse.wheel(0, Math.round(travel * 0.68))
  await page.waitForFunction(() => {
    const pose = Number(document.querySelector(".nm-track .nm-plot").dataset.pose)
    return pose > 0.55 && pose < 0.95
  })
  assert.equal(await views.last().getAttribute("aria-pressed"), "true")
  await views.last().click()
  await expectView(1)
  assert.ok(
    await page.evaluate((end) => Math.abs(scrollY - end) < 2, top + travel),
    "3D button stopped short",
  )
  assert.deepEqual(await moment(), chosen, "Turning the camera changed the replay")
  await views.last().press("ArrowLeft")
  // Engines vary in their :focus-visible heuristic after a pointer click.
  // Check real keyboard focus and the visible ring, regardless of its source.
  assert.ok(
    await views.first().evaluate((el) => {
      const css = getComputedStyle(el)
      return document.activeElement === el && css.outlineStyle !== "none" && parseFloat(css.outlineWidth) >= 2
    }),
    "Missing camera keyboard focus",
  )
  await page.keyboard.press("Space")
  await expectView(0)
  assert.deepEqual(await moment(), chosen, "Keyboard camera switch reset the replay")

  await plot.press("End")
  assert.equal((await moment()).shot, await hits.count())
  await plot.press("Home")
  assert.deepEqual((await moment()).selected, [1])
  await plot.press("ArrowRight")
  assert.deepEqual(await moment(), chosen, "Keyboard and list should select the same crossing")
  await seek.press("Home")
  assert.equal((await moment()).time, 0)
  await seek.press("ArrowRight")
  assert.equal((await moment()).time, 1, "The time slider should advance one step")
  await skip.last().click()
  assert.deepEqual((await moment()).selected, [2])
  await skip.first().click()
  assert.equal((await moment()).time, 0)
  const speed = await rate.innerText()
  await rate.click()
  assert.notEqual(await rate.innerText(), speed, "Playback speed did not change")
  await play.click()
  await page.waitForFunction(
    () => Number(document.querySelector(".nm-track .nm-slider input").getAttribute("aria-valuenow")) > 1,
  )
  await play.press("Space")
  const paused = await moment()
  assert.ok(
    paused.time > 0 && paused.time < Number(await seek.getAttribute("max")),
    "Playback did not pause mid-rally",
  )
  await frames()
  assert.deepEqual(await moment(), paused, "Replay continued after pause")
  await rallies.last().click()
  const next = await moment()
  assert.notEqual(next.score, chosen.score, "Next rally did not load")
  assert.deepEqual(next.selected, [1])
  assert.equal(next.time, 0)
  await rallies.first().press("Enter")
  assert.equal((await moment()).score, chosen.score, "Previous rally did not load")

  await hits.nth(1).click()
  for (const [width, height] of [
    [320, 900], [390, 900], [768, 900], [768, 1024], [840, 1050], [1024, 900], [1920, 608], [1440, 900],
  ]) {
    await layout(width, height)
    assert.deepEqual(await moment(), chosen, "Resizing reset the replay at " + width + "×" + height)
  }

  // Reduced motion still allows explicit changes, without any intermediate poses.
  await page.emulateMedia({ reducedMotion: "reduce" })
  await track.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }))
  await frames()
  await expectView(0)
  const start = await page.evaluate(() => scrollY)
  const history = await plot.evaluateHandle((el) => {
    const poses = []
    const observer = new MutationObserver(() => poses.push(Number(el.dataset.pose)))
    observer.observe(el, { attributes: true, attributeFilter: ["data-pose"] })
    return { poses, observer }
  })
  await plot.hover()
  await page.mouse.wheel(0, 170)
  await page.waitForFunction((start) => scrollY > start + 10, start)
  await frames()
  assert.equal(Number(await plot.getAttribute("data-pose")), 0, "Reduced motion should ignore wheel input")
  await views.last().click()
  await expectView(1)
  await views.first().click()
  await expectView(0)
  const poses = await history.evaluate(({ observer, poses }) => {
    observer.disconnect()
    return poses
  })
  assert.deepEqual(poses, [1, 0], "Reduced motion should switch views directly")
  assert.deepEqual(await moment(), chosen)
  assert.deepEqual(errors, [])
  console.log(engine.name(), "Net scroll, reversal, replay controls, responsive layout and reduced motion OK")
} finally {
  await browser.close()
}
