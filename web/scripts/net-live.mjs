// Real, published doubles replay on the local FastAPI server. No login, mutations or synthetic tracking.
import assert from "node:assert/strict"
import { chromium, firefox, webkit } from "playwright"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
const { hostname, origin } = new URL(baseURL)
assert.ok(["localhost", "127.0.0.1"].includes(hostname), "Use the local preview server")
const engine = { chromium, firefox, webkit }[process.env.TEST_ENGINE || "chromium"]
assert.ok(engine, "Unknown TEST_ENGINE")
const browser = await engine.launch(
  engine === chromium ? { channel: process.env.BROWSER_CHANNEL || "chrome" } : {},
)

async function replay(width, height, touch) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width, height },
    hasTouch: touch,
    reducedMotion: touch ? "reduce" : "no-preference",
    serviceWorkers: "block",
  })
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.status() + " " + new URL(r.url()).pathname)
  })
  page.setDefaultTimeout(12000)
  const player = page.locator("#example .playback")
  const movie = player.locator(".movie video")
  const court = player.locator(".nm-live")
  const dots = court.locator(".nm-player")
  const people = court.locator(".nm-live-choice button")
  const seek = player.getByRole("slider")
  const button = (name) => player.getByRole("button", { name, exact: true })
  const view3D = button("3D-корт")
  const activate = (item) => (touch ? item.tap() : item.click())
  const time = () => movie.evaluate((v) => v.currentTime)
  const settled = (expected = null) =>
    page.waitForFunction((target) => {
      const v = document.querySelector("#example .movie video")
      return v?.paused && !v.seeking && v.readyState >= 2 &&
        (target === null || Math.abs(v.currentTime - target) < 0.02)
    }, expected)
  async function distance(id, expected) {
    await page.waitForFunction((expected) => {
      const n = document.querySelector("#example .nm-live-number")
      return n?.textContent.replace(/\s+/g, "") === expected
    }, expected)
    assert.equal(await people.nth(id).getAttribute("aria-pressed"), "true")
    assert.equal(await court.locator('.nm-live-choice button[aria-pressed="true"]').count(), 1)
    assert.equal(await court.locator(".nm-on-ground").count(), expected === "—" ? 0 : 1)
  }

  try {
    await page.route("**/*", (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin === origin && ["GET", "HEAD"].includes(req.method())) return route.continue()
      errors.push("Blocked " + req.method() + " " + url.pathname)
      return route.abort()
    })
    await page.addInitScript(() => sessionStorage.setItem("potok-welcome", "seen"))
    await page.goto("/#example", { waitUntil: "domcontentloaded" })
    await movie.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    // WebKit can acknowledge the opening seek at time zero. Wait for the
    // actual start of the rally before asking for a second, measured frame.
    await settled(await seek.evaluate(input => Number(input.min)))
    const original = await movie.elementHandle()
    assert.equal(await movie.getAttribute("src"), "/doubles.mp4")
    // Use a measured frame of the first rally. All four players have simultaneous positions.
    await movie.evaluate((v) => {
      v.currentTime = 1.7667
    })
    await settled()
    const pausedAt = await time()
    assert.ok(Math.abs(pausedAt - 1.7667) < 0.02)
    await activate(view3D)
    await court.waitFor()
    await distance(3, "2,7м")
    assert.equal(await time(), pausedAt)
    assert.equal(await people.count(), 4)
    assert.deepEqual(
      await dots.evaluateAll((els) => els.map((el) => Number(el.dataset.player)).sort()),
      [0, 1, 2, 3],
    )
    assert.equal(await player.locator(".foot, .playCue").count(), 0, "The film must not cover the court")

    await activate(people.first())
    await distance(0, "4,5м")
    const pose = await court.locator("[data-pose]").getAttribute("data-pose")
    const goal = Number(pose) > 0.5 ? 0 : 1
    await activate(button("Повернуть корт"))
    await page.waitForFunction((goal) => {
      const svg = document.querySelector("#example .nm-live-plot [data-pose]")
      return Math.abs(Number(svg?.dataset.pose) - goal) < 0.002
    }, goal)
    await distance(0, "4,5м")

    // The roving camera buttons consume arrow keys without stepping the media clock.
    await view3D.press("ArrowLeft")
    await page.keyboard.press("Space")
    await court.waitFor({ state: "detached" })
    assert.equal(await player.locator(".foot.focused").textContent(), "1")
    assert.equal(await movie.evaluate((v, first) => v === first && v.paused, original), true)
    assert.equal(await time(), pausedAt, "Switching back to video must preserve the frame")
    await activate(view3D)
    await distance(0, "4,5м")
    const restored = Number(await court.locator("[data-pose]").getAttribute("data-pose"))
    assert.ok(Math.abs(restored - goal) < 0.002, "Returning to 3D must keep the manually selected angle")
    await activate(people.nth(1))
    await distance(1, "2,8м")

    // The second player has no observation near 4.2s. Scrubbing must clear stale measurements.
    await seek.scrollIntoViewIfNeeded()
    // Read the native range request before React writes the decoded position back.
    // The same pointer coordinate can round to adjacent frames on narrow screens.
    const request = await seek.evaluateHandle((input) => {
      const state = { time: NaN }
      input.addEventListener("input", () => { state.time = input.valueAsNumber }, true)
      return state
    })
    const thumbCenter = () => player.locator(".timeRail em").evaluate((el) => {
      const box = el.getBoundingClientRect()
      return box.x + box.width / 2
    })
    const beforeGap = await thumbCenter()
    const box = await seek.boundingBox()
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * 0.25, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.66, y, { steps: 9 })
    await page.mouse.up()
    await settled()
    const atGap = await time()
    assert.ok(atGap > 3.5 && atGap < 4.8, "Unexpected scrub time " + atGap)
    await distance(1, "—")
    // WebKit can deliver the seek before the video frame callback refreshes the other players.
    await dots.nth(2).waitFor()
    const railTime = Number(await seek.inputValue())
    assert.ok(Math.abs(railTime - atGap) < 0.02, "Scrubbing must settle at the displayed video frame")
    assert.equal(await dots.count(), 3)
    assert.equal(await court.locator('.nm-player[data-player="1"]').count(), 0)
    const forwardTarget = await request.evaluate((state) => state.time)
    assert.ok(Math.abs(atGap - forwardTarget) < 0.02, "Forward scrub must reach the requested frame")

    // Drag back to a known observation. The missing player and distance must return.
    await seek.focus()
    await page.mouse.move(await thumbCenter(), y)
    await page.mouse.down()
    await page.mouse.move(beforeGap, y, { steps: 9 })
    // While held, the court follows the pointer without seeking the hidden video.
    await distance(1, "2,8м")
    await dots.nth(3).waitFor()
    assert.ok(Math.abs((await time()) - atGap) < 0.001, "Only release should seek the hidden movie")
    await page.mouse.up()
    await settled()
    const restoredTime = await time()
    const reverseTarget = await request.evaluate((state) => state.time)
    await distance(1, "2,8м")
    await dots.nth(3).waitFor()
    assert.equal(await court.locator('.nm-player[data-player="1"]').count(), 1)
    assert.ok(Math.abs(restoredTime - reverseTarget) < 0.02, "Reverse scrub must reach the requested frame")
    assert.ok(Math.abs(Number(await seek.inputValue()) - restoredTime) < 0.02, "Reverse scrub must keep both clocks aligned")
    await request.dispose()
    await seek.press("Home")
    await settled()
    await distance(1, "3,4м")
    await dots.nth(3).waitFor()
    assert.equal(await dots.count(), 4)
    const start = await time()
    await seek.press("ArrowRight")
    await settled()
    assert.ok(Math.abs((await time()) - start - 1 / 30) < 0.005, "Expected one video frame")

    const play = player.locator(".startPlay")
    await play.press("k")
    await page.waitForFunction((start) => {
      const v = document.querySelector("#example .movie video")
      return !v.paused && v.currentTime > start + 0.5
    }, start)
    await play.press("k")
    await settled()
    const stoppedAt = await time()
    await activate(button("Видео"))
    await court.waitFor({ state: "detached" })
    assert.equal(await movie.evaluate((v, first) => v === first && !v.error, original), true)
    assert.equal(await time(), stoppedAt, "Playback and the court must share a clock")
    await activate(view3D)
    await activate(people.nth(1))
    await page.getByLabel("Весь матч").check()
    await settled()
    assert.equal(await people.nth(1).getAttribute("aria-pressed"), "true", "The whole match keeps the player")
    await page.getByLabel("Весь матч").uncheck()
    await settled()
    assert.equal(await people.nth(1).getAttribute("aria-pressed"), "true")
    assert.deepEqual(errors, [], "Replay errors at " + width + "px")
    console.log(engine.name(), width, "Video and court share one decoder, player, scrub and keyboard OK")
  } finally {
    await page.close()
  }
}

try {
  await replay(1360, 850, false)
  await replay(390, 844, true)
} finally {
  await browser.close()
}
