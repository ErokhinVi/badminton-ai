// Local, read-only journey from the cover to a real rally and back.
// net-live.mjs exercises the report's own 3D camera and player controls.
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { chromium, firefox, webkit } from "playwright"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
const { hostname, origin } = new URL(baseURL)
assert.ok(["localhost", "127.0.0.1"].includes(hostname), "Use the local preview server")
const engine = { chromium, firefox, webkit }[process.env.TEST_ENGINE || "chromium"]
assert.ok(engine, "Unknown TEST_ENGINE")
const channel = process.env.BROWSER_CHANNEL || "chrome"
const browser = await engine.launch(engine === chromium && channel !== "chromium" ? { channel } : {})
const desktop = { width: 1360, height: 850 }
const phone = { width: 390, height: 844 }
const errors = []

async function open(options = {}) {
  const allowed = new URL(options.baseURL ?? baseURL).origin
  const page = await browser.newPage({
    baseURL, viewport: desktop, serviceWorkers: "block", reducedMotion: "no-preference", ...options,
  })
  page.on("pageerror", (e) => errors.push(e.message))
  page.setDefaultTimeout(20000)
  await page.route("**/*", (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === allowed && ["GET", "HEAD"].includes(req.method())) return route.continue()
    errors.push("Blocked " + req.method() + " " + url.pathname)
    return route.abort()
  })
  return page
}

// Compare the rendered result as well as the playhead. Downsample and allow
// for decoder and antialiasing differences across browsers.
async function image(page) {
  return page.locator(".pc-canvas").evaluate((source) => {
    const tiny = document.createElement("canvas")
    tiny.width = 80
    tiny.height = 50
    const ctx = tiny.getContext("2d")
    ctx.drawImage(source, 0, 0, tiny.width, tiny.height)
    return [...ctx.getImageData(0, 0, tiny.width, tiny.height).data]
  })
}

function distance(a, b) {
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length
}

// Wait for both the physical scroll and the eased captions. A rounded public
// pose is accurate to one part per thousand plus browser scroll quantisation.
async function settle(page, phase, target) {
  await page.waitForFunction(({ phase, target }) => {
    const root = document.querySelector(".pc-track[data-motion][data-painted]")
    if (!root || Number(root.dataset.phase) !== phase) return false
    const rect = root.getBoundingClientRect()
    const pin = root.querySelector(".pc-pin").getBoundingClientRect()
    const p = -rect.top / (rect.height - pin.height)
    const copies = [...root.querySelectorAll(".pc-copy")]
    return Math.abs(pin.top) < 2 && Math.abs(pin.width - document.documentElement.clientWidth) < 2 &&
      Number(root.dataset.pose) === Math.round(1000 * Math.min(1, Math.max(0, p))) &&
      (target == null || Math.abs(target - p) < .002) &&
      copies.every((node, i) => Math.abs(Number(getComputedStyle(node).opacity) - Number(i === phase)) < .01)
  }, { phase, target })
}

async function seek(page, target, phase) {
  const trace = await page.locator(".pc-track").evaluateHandle((root, target) => {
    const poses = [Number(root.dataset.pose)]
    const observer = new MutationObserver(() => poses.push(Number(root.dataset.pose)))
    observer.observe(root, { attributes: true, attributeFilter: ["data-pose"] })
    const rect = root.getBoundingClientRect()
    const span = rect.height - root.querySelector(".pc-pin").getBoundingClientRect().height
    scrollTo({ top: scrollY + rect.top + target * span, behavior: "instant" })
    return { poses, observer }
  }, target)
  await settle(page, phase, target)
  const poses = await trace.evaluate(({ poses, observer }) => {
    observer.disconnect()
    return poses
  })
  await trace.dispose()
  const direction = Math.sign(poses.at(-1) - poses[0])
  assert.ok(poses.some((p) => p > Math.min(poses[0], poses.at(-1)) && p < Math.max(poses[0], poses.at(-1))),
    "A scroll jump skipped every intermediate pose at " + target)
  assert.ok(poses.every((p, i) => i === 0 || direction * (p - poses[i - 1]) >= 0),
    "Unexpected reversal on a single stroke at " + target)
}

// Reverse in the browser as the court comes into view. No clock or frame
// rate assumptions, even when the test runner is busy decoding other media.
async function interrupt(page) {
  const trace = await page.locator(".pc-track").evaluateHandle((root) => {
    const rect = root.getBoundingClientRect()
    const top = rect.top + scrollY
    const result = { phase: "" }
    const observer = new MutationObserver(() => {
      observer.disconnect()
      result.phase = root.dataset.phase
      scrollTo({ top, behavior: "instant" })
    })
    observer.observe(root, { attributes: true, attributeFilter: ["data-phase"] })
    scrollTo({ top: top + rect.height - root.querySelector(".pc-pin").clientHeight, behavior: "instant" })
    return result
  })
  await page.waitForFunction((result) => result.phase, trace)
  assert.equal((await trace.jsonValue()).phase, "1")
  await trace.dispose()
  await settle(page, 0, 0)
}

async function focus(page, selector) {
  await page.waitForFunction((selector) => document.activeElement?.matches(selector), selector)
}

async function chapter(page, section, next) {
  const jump = page.locator(section + " .pc-skip")
  await jump.press("Enter")
  await focus(page, next + " h2")
}

async function report(page) {
  await page.waitForURL(/#episode-2$/)
  await page.locator("#example .movie .stepGuide").waitFor()
  assert.equal(await page.locator(".pc-track, .pc-point").count(), 0)
  assert.equal(await page.locator("#example .movie video").evaluate((v) => v.paused), true)
}

async function controls(page, selectors, active) {
  const available = await page.locator(selectors).evaluateAll((buttons) =>
    buttons.map((b) => {
      const r = b.getBoundingClientRect()
      return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }),
  )
  assert.deepEqual(available, active, "Invisible actions must not intercept taps")
}

async function inView(page, ...selectors) {
  await page.waitForFunction((selectors) => selectors.every((selector) => {
    const r = document.querySelector(selector)?.getBoundingClientRect()
    return r?.height > 0 && r.top >= -1 && r.bottom <= innerHeight + 1
  }), selectors)
}

// The last scroll stop can round up or down. Switching to the stacked
// layout must keep the same section readable without any corrective input.
async function toggleMotion(page) {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.locator(".pc-track:not([data-motion])").waitFor()
  await inView(page, ".pc-training h2", ".pc-training .pc-primary")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await settle(page, 2, 1)
}

async function journey() {
  const page = await open()
  const play = page.locator(".pc-play")
  const popup = page.getByRole("dialog")
  const clip = popup.locator("video")
  await page.goto("/")
  await page.evaluate(() => document.fonts.ready)
  await settle(page, 0, 0)

  const actions = ".pc-sign, .pc-shoot, .pc-account, .pc-example, .pc-detail, .pc-play"
  assert.equal(await page.locator(".pc-next").count(), 0)
  const start = await page.locator(".pc-head").boundingBox()
  await controls(page, actions, [true, true, true, true, false, false])
  // A real wheel must move the document, then precise seeks must work in both directions.
  await page.mouse.move(desktop.width / 2, desktop.height / 2)
  await page.mouse.wheel(0, 150)
  await page.waitForFunction(() => scrollY > 0)
  await settle(page, 0)
  const opening = await image(page)
  // The wordmark and both header actions remain in place throughout a scroll.
  await seek(page, .05, 0)
  assert.equal(await page.locator(".pc-head").evaluate(head => getComputedStyle(head).opacity), "1")
  await controls(page, actions, [true, true, true, true, false, false])
  await seek(page, .13, 0)
  const feather = await image(page)
  assert.ok(distance(opening, feather) > 1, "The opening poster never moved")
  await seek(page, .53, 1)
  const wide = await image(page)
  await controls(page, actions, [true, true, true, false, false, false])
  assert.ok(distance(feather, wide) > 1, "The camera never pulled back")
  await seek(page, .7, 1)
  const stroke = await image(page)
  await seek(page, .94, 2)
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".pc-play")).opacity === "1")
  await play.click({ trial: true })
  await seek(page, 1, 2)
  const photo = await image(page)
  await controls(page, actions, [true, true, true, false, true, true])
  assert.deepEqual(await page.locator(".pc-head").boundingBox(), start)
  assert.ok(distance(wide, stroke) > .1 && distance(stroke, photo) > 1, "Frozen court or missing transition")
  await seek(page, .53, 1)
  assert.ok(distance(wide, await image(page)) < distance(wide, stroke) / 2, "Scrubbing back changed the pose")
  for (const viewport of [phone, desktop]) {
    await page.setViewportSize(viewport)
    await settle(page, 1, .53)
    await controls(page, ".pc-sign, .pc-shoot, .pc-account", [true, true, true])
  }
  await seek(page, 0, 0)
  await interrupt(page)
  console.log(engine.name(), "Wheel, reversible frames and responsive camera OK")

  await chapter(page, ".pc-lead", "#positions")
  await settle(page, 1)
  await chapter(page, ".pc-analysis", "#point")
  await settle(page, 2, 1)
  await page.locator(".pc-training .pc-primary").click({ trial: true })
  await play.press("Enter")
  await popup.waitFor()
  await page.waitForFunction(() => document.querySelector(".pc-point")?.contains(document.activeElement))
  await page.waitForFunction(() => {
    const v = document.querySelector(".pc-point video")
    return v?.readyState >= 2 && !v.error && v.duration > 0
  })
  const player = await clip.elementHandle()
  assert.ok(await player.evaluate((v) => v.muted && v.controls && v.hasAttribute("playsinline")))
  // A decoder can report loadeddata before the playback clock starts.
  // In WebKit a seek during that initial reset can jump back to time zero.
  await page.waitForFunction((v) => !v.paused && v.currentTime > .12, player)
  await player.evaluate((v) => {
    v.pause()
    v.currentTime = v.duration / 2
  })
  await page.waitForFunction((v) => v.paused && !v.seeking && Math.abs(v.currentTime / v.duration - .5) < .02, player)
  await player.evaluate((v) => v.play())
  await page.waitForFunction((v) => v.currentTime > v.duration / 2, player)
  await page.keyboard.press("Escape")
  await popup.waitFor({ state: "detached" })
  await focus(page, ".pc-play")
  assert.equal(await player.evaluate((v) => v.paused && !v.isConnected), true)
  await settle(page, 2, 1)
  // A focused trigger must not stay clickable (or visible) over a different chapter.
  await seek(page, .6, 1)
  await focus(page, "#positions h2")
  assert.equal(await play.evaluate(el => Number(getComputedStyle(el).opacity)), 0)
  await page.keyboard.press("Enter")
  assert.equal(await popup.count(), 0)
  await seek(page, 1, 2)
  console.log(engine.name(), "Keyboard chapters, video seek, playback, Escape and focus return OK")

  // Both entry points must detach the cover and restore the exact initiating control.
  await play.click()
  await popup.locator("a").click()
  await report(page)
  await page.goBack()
  await settle(page, 2, 1)
  await focus(page, ".pc-play")
  await toggleMotion(page)
  // Compare the actual document across both pairs of history traversals.
  const firstDocument = await page.evaluateHandle(() => document)
  const stop = .841
  await seek(page, stop, 2)
  // Back can overtake the transition capture and the first hashchange.
  await page.locator(".pc-detail").press("Enter")
  await page.waitForURL(/#episode-2$/)
  await page.goBack()
  await settle(page, 2, stop)
  await focus(page, ".pc-detail")
  await page.goForward()
  await report(page)
  await page.goBack()
  await settle(page, 2, stop)
  await focus(page, ".pc-detail")
  await page.goForward()
  await report(page)
  assert.equal(await page.evaluate((saved) => saved === document, firstDocument), true,
    "Back/Forward should keep the report in the original document")
  await firstDocument.dispose()
  await page.locator(".pc-back").click()
  await settle(page, 2, stop)
  await focus(page, ".pc-detail")
  await page.locator(".pc-training .pc-primary").click()
  await page.waitForURL(/\/login\/#new$/)
  await page.locator("form").waitFor()
  await page.close()
  console.log(engine.name(), "Both rally entry points, history, cover return and sign-up OK")
}

function isMedia(req) {
  const url = new URL(req.url())
  return url.origin === origin && /^\/(?:_next\/static\/)?cover\//.test(url.pathname) && ["fetch", "xhr"].includes(req.resourceType())
}

async function rotate(page, title) {
  await page.setViewportSize({ width: phone.height, height: phone.width })
  await page.locator(".pc-track:not([data-motion])").waitFor()
  await inView(page, title)
  await page.setViewportSize(phone)
  await page.locator(".pc-track[data-motion]").waitFor()
  await inView(page, title)
}

// A pinned fragment can be resolved a second time after load in WebKit.
// Hold only the still until the application has animated the correct stop.
async function reloadPinned(point) {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await point.route("**/cover/finish.webp", async (route) => {
    await gate
    await route.fallback()
  }, { times: 1 })
  try {
    await point.reload({ waitUntil: "domcontentloaded" })
    await point.waitForFunction(() => document.querySelector(".pc-track")?.dataset.pose === "1000")
  } finally {
    release()
  }
  await point.waitForLoadState("load")
  await point.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await settle(point, 2, 1)
}

async function guideHistory() {
  const page = await open({ viewport: phone, hasTouch: true })
  await page.goto("/")
  await settle(page, 0, 0)
  await page.locator(".pc-shoot").press("Enter")
  await page.waitForURL(/#help$/)
  await inView(page, "#help-title")
  await page.keyboard.press("Tab")
  await focus(page, ".pc-question")
  await page.goBack()
  await settle(page, 0, 0)
  await focus(page, ".pc-shoot")
  await page.goForward()
  await inView(page, "#help-title")
  await focus(page, "#help")
  await page.keyboard.press("Tab")
  await focus(page, ".pc-question")
  await page.close()
}

async function cameraGuide() {
  for (const reduced of [false, true]) {
    const page = await open(reduced ? {
      viewport: { width: 568, height: 320 }, reducedMotion: "reduce",
    } : {})
    const media = []
    page.on("request", req => {
      const file = new URL(req.url()).pathname
      if (file.includes("/f2/camera-")) media.push(file)
    })
    await page.goto("/")
    if (!reduced) await settle(page, 0, 0)
    assert.deepEqual(media, [], "Camera should sleep until the guide becomes visible")
    await page.locator(".pc-shoot").press("Enter")
    await page.waitForURL(/#help$/)
    await focus(page, "#help")
    const group = page.getByRole("radiogroup", { name: "Положение телефона" })
    const back = group.getByRole("radio", { name: "За задней линией" })
    const side = group.getByRole("radio", { name: "Сбоку" })
    const question = page.getByRole("button", { name: "Как снимать матч?" })
    await back.waitFor()
    await page.waitForFunction(() => [...document.querySelectorAll(".pc-glass img")]
      .every(image => image.complete && image.naturalWidth))
    // The browser owns hit testing while the section transition is playing.
    await page.locator(".pc-sign").click({ trial: true })
    await controls(page, ".pc-sign, .pc-shoot, .pc-account", [true, true, true])
    assert.equal(await back.getAttribute("aria-checked"), "true")
    if (reduced) {
      assert.equal(await page.locator(".pc-cycle").count(), 0)
    } else {
      await page.locator('.pc-glass[data-view="side"]').waitFor()
      assert.equal(await side.getAttribute("aria-checked"), "true")
      await page.locator('.pc-glass[data-view="back"]').waitFor()
      assert.equal(await back.getAttribute("aria-checked"), "true")
      await focus(page, "#help")
    }
    await page.keyboard.press("Tab")
    await focus(page, ".pc-question")
    await page.keyboard.press("Tab")
    await focus(page, '.pc-side [aria-checked="true"]')
    await inView(page, '.pc-side [aria-checked="true"]')
    for (const [arrow, view, choice] of [
      ["ArrowRight", "side", side], ["ArrowLeft", "back", back], ["ArrowRight", "side", side],
    ]) {
      await page.keyboard.press(arrow)
      await page.locator('.pc-glass[data-view="' + view + '"]').waitFor()
      assert.equal(await choice.getAttribute("aria-checked"), "true")
      assert.ok(await choice.evaluate(node => node === document.activeElement))
    }
    await page.keyboard.press("Shift+Tab")
    await focus(page, ".pc-question")
    await page.keyboard.press("Enter")
    await group.waitFor({ state: "hidden" })
    assert.equal(await question.getAttribute("aria-expanded"), "false")
    await page.keyboard.press("Enter")
    if (!reduced) await page.getByRole("button", { name: "Включить смену ракурса" }).waitFor()
    await page.keyboard.press("Tab")
    await focus(page, '.pc-side [aria-checked="true"]')
    await inView(page, '.pc-side [aria-checked="true"]')
    assert.equal(await side.getAttribute("aria-checked"), "true")
    if (!reduced) {
      await page.getByRole("button", { name: "Включить смену ракурса" }).click()
      await page.getByRole("button", { name: "Остановить смену ракурса" }).click()
      await page.waitForTimeout(5100)
      assert.equal(await side.getAttribute("aria-checked"), "true")
    }
    assert.equal(media.some(file => file.endsWith(".bin")), !reduced)
    await page.locator(".pc-sign").click()
    await page.waitForURL(/#top$/)
    if (!reduced) await settle(page, 0, 0)
    await inView(page, "#cover-title")
    assert.ok(await page.evaluate(() => window.scrollY < 2))
    await page.locator(".pc-example").click()
    await page.locator("#example .matchReview .reviewBar").waitFor()
    await page.close()
  }
}

async function accountReturn() {
  const page = await open()
  await page.addInitScript(() => {
    for (const name of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, name, { get() { throw new DOMException("Disabled", "SecurityError") } })
    }
  })
  // No form submission. Tab must resume at the same shot after a cold Back.
  await page.goto("/#point")
  await settle(page, 2, 1)
  const cta = ".pc-training .pc-primary"
  await page.locator(cta).press("Enter")
  await page.waitForURL(/\/login\/#new$/)
  const mode = page.locator(".auth form .txt:enabled")
  await mode.press("Enter")
  await focus(page, "input[name=email]")
  await mode.press("Enter")
  await focus(page, "input[name=name]")
  await page.goBack()
  await settle(page, 2, 1)
  await focus(page, cta)
  await inView(page, cta)
  // WebKit on macOS with keyboard navigation off skips anchors on Tab.
  await page.keyboard.press(engine === webkit ? "Alt+Tab" : "Tab")
  await focus(page, ".pc-detail")
  await settle(page, 2, 1)
  await page.close()
}

async function phoneLinks() {
  const page = await open({ viewport: phone, hasTouch: true })
  await page.goto("/#positions")
  await settle(page, 1)
  const pose = Number(await page.locator(".pc-track").getAttribute("data-pose")) / 1000
  await rotate(page, "#positions h2")
  await settle(page, 1, pose)
  await seek(page, 1, 2)
  await settle(page, 2, 1)
  await page.locator(".pc-play").tap()
  await page.locator(".pc-point button").tap()
  await page.locator(".pc-point").waitFor({ state: "detached" })
  await settle(page, 2, 1)
  await page.close()

  const point = await open({ viewport: phone, hasTouch: true })
  await point.goto("/#point")
  await settle(point, 2, 1)
  await reloadPinned(point)
  await rotate(point, "#point h2")
  await settle(point, 2, 1)
  await point.locator(".pc-detail").tap({ trial: true })
  await toggleMotion(point)
  await point.locator(".pc-training .pc-primary").tap({ trial: true })
  await point.close()

  // A fresh document can resolve its fragment against the shorter HTML
  // before hydration. The shooting guide must stay visible after pinning.
  const guide = await open({ viewport: phone, hasTouch: true })
  await guide.goto("/#help")
  await guide.locator(".pc-track[data-motion]").waitFor()
  await inView(guide, "#help-title")
  await rotate(guide, "#help-title")
  await guide.close()
  console.log(engine.name(), "Phone fragments, orientation, touch and preference change OK")
}

async function plain(mode) {
  const page = await open({
    viewport: phone, reducedMotion: mode === "reduce" ? "reduce" : "no-preference",
    javaScriptEnabled: mode !== "html",
  })
  if (mode === "save") await page.addInitScript(() =>
    Object.defineProperty(navigator, "connection", { value: { saveData: true } }),
  )
  if (mode === "canvas") await page.addInitScript(() =>
    Object.defineProperty(window, "Path2D", { value: undefined }),
  )
  const fetched = []
  page.on("request", (req) => { if (isMedia(req)) fetched.push(req.url()) })
  await page.goto("/")
  assert.equal(await page.locator(".pc-track[data-motion]").count(), 0)
  assert.ok(await page.locator(".pc-track img").evaluateAll((images) =>
    images.length >= 3 && images.every((el) => el.complete && el.naturalWidth && el.offsetWidth),
  ))
  for (const [section, next] of [[".pc-lead", "#positions"], [".pc-analysis", "#point"]]) {
    if (mode === "html") {
      await page.locator(section + " .pc-skip").press("Enter")
      await page.waitForURL((u) => u.hash === next)
    } else await chapter(page, section, next)
  }
  const primary = page.locator(".pc-training .pc-primary:visible")
  if (mode === "html") {
    // WebKit can actually follow a trial click with scripting disabled.
    await controls(page, ".pc-training .pc-primary:visible", [true])
    assert.equal(await page.locator(".pc-play:visible, .pc-example:visible, .pc-detail:visible").count(), 0)
    const source = await primary.getAttribute("href")
    assert.equal(await page.locator(".pc-lead .pc-primary:visible").getAttribute("href"), source)
    const url = new URL(source, page.url())
    assert.equal(url.origin, origin)
    const res = await page.request.get(url.href, { maxRedirects: 0, headers: { Range: "bytes=0-63" } })
    assert.ok(res.ok() && res.headers()["content-type"]?.startsWith("video/"), "Broken no-script replay link")
    await res.dispose()
    const question = page.locator("#help details").first()
    const wasOpen = await question.getAttribute("open")
    await question.locator("summary").click()
    assert.notEqual(await question.getAttribute("open"), wasOpen)
  } else await primary.click({ trial: true })
  assert.equal(await page.locator(".pc-track[data-motion]").count(), 0)
  assert.deepEqual(fetched, [], "Static browsing must not fetch motion or video")
  await page.close()
}

// A driver reset must not restart the cover or jump to the next chapter.
// Some CI browsers are software-only. Exercise the same pose there as well.
async function projectionRecovery() {
  const page = await open()
  await page.goto("/")
  await settle(page, 0, 0)
  await seek(page, .235, 0)
  await seek(page, .097, 0)
  const before = await image(page)
  const old = await page.locator(".pc-canvas").elementHandle()
  const interrupted = await old.evaluate(canvas => {
    const gl = canvas.getContext("webgl2")
    const reset = gl?.getExtension("WEBGL_lose_context")
    if (!reset) return false
    reset.loseContext()
    return true
  })
  if (interrupted) {
    await page.waitForFunction(canvas =>
      !canvas.isConnected && document.querySelector(".pc-track[data-painted] .pc-canvas")?.getContext("2d"),
      old,
    )
    await settle(page, 0, .097)
    assert.ok(distance(before, await image(page)) < 3, "The shuttle moved when WebGL was lost")
  }
  await old.dispose()
  await seek(page, .625, 1)
  await seek(page, .097, 0)
  assert.ok(distance(before, await image(page)) < 3, "The return flight no longer matches")
  console.log(engine.name(), interrupted ? "WebGL to 2D recovery OK" : "2D reversible flight OK")
  await page.close()
}

async function missingMedia() {
  const page = await open()
  let attempts = 0
  await page.route("**/*", (route) => {
    const req = route.request()
    if (!isMedia(req)) return route.fallback()
    if (new URL(req.url()).pathname === "/cover/point.mp4") {
      // The WebKit media player can request a byte range of the original
      // source after the retry. Count application downloads, not ranges.
      if (req.resourceType() === "fetch") attempts++
      if (attempts > 1) return route.fallback()
    }
    return route.fulfill({ status: 503 })
  })
  // Only the stationary product parts have a texture atlas. The primary
  // shuttle and the approaching net always resolve at device resolution.
  const macro = []
  page.on("request", r => {
    if (/\/f1\/.*\.bin$/.test(new URL(r.url()).pathname)) macro.push(r.url())
  })
  await page.addInitScript(() => {
    const context = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === "webgl2" ? null : context.call(this, type, ...args)
    }
    const orig = CanvasRenderingContext2D.prototype.drawImage
    window.macroImages = []
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      const prop = source instanceof HTMLImageElement && /\/f1\/club-gear(-phone)?\.webp$/.test(source.src)
        && source.naturalWidth >= 1296 && args.length === 8 && args[3] < source.naturalHeight
        && Number(this.canvas.closest(".pc-track")?.dataset.pose) <= 114
      if (this.canvas.matches(".pc-canvas") && !prop)
        window.macroImages.push([source.width, source.height])
      return orig.call(this, source, ...args)
    }
  })
  await page.goto("/")
  await settle(page, 0, 0)
  await page.locator(".pc-example").click({ trial: true })
  for (const phase of [.073, .12, .17, .086]) await seek(page, phase, 0)
  const screen = await page.locator(".pc-canvas").evaluate(c => ({
    scale: c.width / c.clientWidth, draws: window.macroImages,
  }))
  assert.ok(screen.scale >= 1.5)
  assert.deepEqual(screen.draws, [])
  assert.deepEqual(macro, [])
  const unavailable = page.waitForRequest(isMedia)
  await seek(page, .53, 1)
  await unavailable
  await seek(page, 1, 2)
  await page.locator(".pc-play").click()
  const popup = page.getByRole("dialog")
  await popup.getByRole("status").waitFor()
  assert.equal(attempts, 1)
  await popup.getByRole("button", { name: "Повторить" }).press("Enter")
  await page.waitForFunction(() => {
    const d = document.querySelector(".pc-point")
    return d?.contains(document.activeElement) && d.querySelector("video")?.readyState >= 2
  })
  assert.equal(attempts, 2)
  assert.equal(await popup.getByRole("status").count(), 0)
  await popup.locator("a").click()
  await report(page)
  await page.close()
}

// On Windows, WebKit's native movie decoder bypasses page.route and its
// response events. Intercept the sample at the HTTP boundary so a failed
// retry is a real 503 in every browser. Forward only local, read-only URLs.
async function replayFixture(options, unavailable) {
  const local = createServer(async (req, res) => {
    if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end()
    if (new URL(req.url, origin).pathname === "/doubles.mp4" && await unavailable()) {
      res.writeHead(503, { "Cache-Control": "no-store" }).end()
      local.emit("blocked")
      return
    }
    const target = new URL(origin)
    const forward = target.protocol === "https:" ? httpsRequest : httpRequest
    const upstream = forward(target, {
      method: req.method, path: req.url, headers: { ...req.headers, host: target.host },
    }, (stream) => {
      res.writeHead(stream.statusCode, stream.headers)
      stream.pipe(res)
    })
    res.on("close", () => upstream.destroy())
    upstream.on("error", () => res.destroy())
    upstream.end()
  })
  local.listen(0, "127.0.0.1")
  await once(local, "listening")
  const page = await open({ ...options, baseURL: "http://127.0.0.1:" + local.address().port })
  page.on("close", () => {
    local.close()
    local.closeAllConnections()
  })
  return { page, blocked: () => once(local, "blocked", { signal: AbortSignal.timeout(15000) }) }
}

// Even with blocked artwork and no MP4, the selected rally and its
// exercise can be read. Restoring access should enable the same replay.
async function textExample() {
  let missing = true
  const { page, blocked } = await replayFixture({ viewport: phone, reducedMotion: "reduce" }, () => missing)
  await page.route("**/*", (route) => {
    if (route.request().resourceType() === "image") return route.fulfill({ status: 503 })
    return route.fallback()
  })
  await page.goto("/#point")
  await page.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
  const still = page.locator('.pc-object canvas[aria-hidden="true"]')
  await still.waitFor({ state: "attached" })
  assert.ok(await still.evaluate((c) => c.width > 1 && c.width === c.height))
  for (const selector of [".pc-court", ".pc-photo"]) {
    const box = page.locator(selector + "[data-caption]")
    await box.waitFor()
    const alt = await box.locator("img").getAttribute("alt")
    assert.ok(alt && (await box.ariaSnapshot()).includes(alt))
    assert.ok(await box.evaluate((node) => {
      const text = getComputedStyle(node, "::after").content
      // Firefox serializes attr() itself for generated content.
      return node.dataset.caption === node.querySelector("img").alt &&
        (text.includes(node.dataset.caption) || text.includes("attr(data-caption"))
    }))
  }
  await page.locator(".pc-detail").click()
  const advice = page.locator("#example .coachAction")
  const retry = page.getByRole("alert").getByRole("button", { name: "Повторить" })
  await retry.waitFor()
  assert.equal(await page.locator("#example .playback:visible").count(), 0)
  assert.ok((await advice.locator("h3").textContent()).includes("Первый шаг"))
  await advice.getByRole("button", { name: "Упражнение" }).click()
  await advice.locator(".tipBody p").last().waitFor()
  await retry.focus()
  const failed = blocked()
  await page.keyboard.press("Enter")
  await failed
  await retry.waitFor()
  assert.equal(await retry.evaluate((button) => button === document.activeElement), true)
  missing = false
  await page.keyboard.press("Enter")
  await report(page)
  await page.waitForFunction(() => document.activeElement?.matches("#example .startPlay"))
  await page.locator(".pc-back").click()
  await inView(page, ".pc-detail")
  await page.close()
}

// A paused lesson and its origin should survive a visit to Stats.
async function pausedAdvice() {
  const page = await open({ viewport: phone, reducedMotion: "reduce" })
  await page.goto("/#point")
  await page.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
  await page.evaluate(() => document.fonts.ready)
  const link = page.locator(".pc-detail")
  await link.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }))
  const top = () => link.evaluate(el => el.getBoundingClientRect().top)
  const departure = await top()
  await link.click()
  await report(page)
  const paused = (min, max) => page.waitForFunction(([lo, hi]) => {
    const v = document.querySelector(".replay video")
    return v?.paused && v.readyState >= 2 && !v.seeking && v.currentTime >= lo && v.currentTime <= hi
  }, [min, max])
  await paused(21.18, 21.23)
  await page.locator(".replay .timeline input").press("Home")
  await paused(17, 18)
  const at = await page.locator(".replay video").evaluate(v => v.currentTime)
  // Check the actual decoded frame as well as the media clock.
  const movie = await page.locator(".replay video").elementHandle()
  const snapshot = () => page.locator(".replay video").evaluate(v => {
    const canvas = document.createElement("canvas")
    canvas.width = 160
    canvas.height = 90
    const ctx = canvas.getContext("2d")
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
    return [...ctx.getImageData(0, 0, canvas.width, canvas.height).data]
  })
  const before = await snapshot()
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Статистика", exact: true }).click()
    await page.locator(".ab-root").waitFor()
    assert.ok(await movie.evaluate(v => v.isConnected && v.paused && !v.getClientRects().length))
    await page.getByRole("button", { name: "Розыгрыши", exact: true }).click()
    await page.locator(".replay video").waitFor()
    await paused(at - .001, at + .001)
    assert.ok(distance(before, await snapshot()) < .25, "Returning from stats changed the video frame")
  }
  await page.goBack()
  await focus(page, ".pc-detail")
  assert.ok(Math.abs((await top()) - departure) <= 2, "Static advice link moved after returning from the report")
  await page.close()
}

// On a short window both secondary links wrap below the first fold.
async function wrappedReturn() {
  const page = await open({ viewport: { width: 390, height: 275 }, reducedMotion: "reduce" })
  await page.goto("/")
  await page.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
  await page.evaluate(() => document.fonts.ready)
  for (const selector of [".pc-example", ".pc-detail"]) {
    await page.locator(selector).press("Enter")
    await focus(page, ".pc-back")
    if (selector === ".pc-detail") await report(page)
    await controls(page, ".pc-back", [true])
    await page.keyboard.press("Enter")
    await focus(page, selector)
    const margin = await page.locator(selector).evaluate((node) => {
      const rect = node.getBoundingClientRect()
      return Math.min(rect.top, innerHeight - rect.bottom)
    })
    assert.ok(margin >= 7, selector + " lost its focus ring on return")
  }
  await page.close()
}

// Activate the next link in the first microtask after keyboard focus returns.
// A deferred history write must not overwrite the new report's fragment.
async function immediateReturn() {
  const page = await open({ viewport: { width: 390, height: 275 }, reducedMotion: "reduce" })
  await page.goto("/")
  await page.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
  await page.evaluate(() => document.fonts.ready)
  await page.locator(".pc-example").press("Enter")
  await focus(page, ".pc-back")
  for (const [from, to, hash, back] of [
    [".pc-example", ".pc-detail", "#episode-2", "#point"],
    [".pc-detail", ".pc-example", "#example", "#top"],
  ]) {
    await page.evaluate(([from, to]) => {
      function restored(event) {
        if (!event.target.matches(from)) return
        window.removeEventListener("focusin", restored)
        queueMicrotask(() => {
          const link = document.querySelector(to)
          link.focus()
          link.click()
        })
      }
      window.addEventListener("focusin", restored)
    }, [from, to])
    await page.keyboard.press("Enter")
    // The old back button may still have focus while the first view unmounts.
    await page.waitForFunction((back) =>
      document.activeElement?.matches(".pc-back") && document.activeElement.hash === back, back)
    assert.equal(await page.evaluate(() => location.hash), hash)
    if (to === ".pc-detail") await report(page)
    else await page.locator("#example .movie").waitFor()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await page.evaluate(() => location.hash), hash, "A late navigation replaced " + hash)
  }
  await page.keyboard.press("Enter")
  await focus(page, ".pc-example")
  await page.close()
}

// The still can already be moving to the replay when the decoder fails.
// Its overlay must disappear before the same space is used by the advice.
async function lateReplayFailure() {
  let release
  const gate = new Promise((resolve) => { release = () => resolve(true) })
  const { page } = await replayFixture({ viewport: phone }, () => gate)
  try {
    await page.goto("/#point")
    await settle(page, 2, 1)
    await page.locator(".pc-detail").click()
    const still = 'body > img[aria-hidden="true"][src$="/cover/finish.webp"]'
    await page.waitForFunction((selector) => {
      const shot = document.querySelector(selector)
      if (!document.querySelector("#example .movie")) return false
      return !shot || shot.getAnimations().some((animation) => animation.currentTime >= 100)
    }, still)
    release()
    await page.locator("#example .textOnly [role='alert']").waitFor()
    assert.equal(await page.locator(still).count(), 0, "Failed replay obscures the advice")
  } finally {
    release()
    await page.close()
  }
}

// Some WebKit builds keep a failed preload, even after the browser is online.
// Check the actual exported startup guard and both kinds of visual resources.
async function reconnectLanding() {
  const page = await open({ viewport: phone })
  let offline = true
  const retried = new Map()
  try {
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { value: false, configurable: true }))
    await page.route("**/*", route => {
      const { pathname } = new URL(route.request().url())
      if (pathname !== "/cover/finish.webp" && !/^\/_next\/static\/(css|chunks)\/.+\.(css|js)$/.test(pathname))
        return route.fallback()
      if (offline) {
        retried.set(pathname, 0)
        return route.abort("internetdisconnected")
      }
      if (retried.has(pathname)) retried.set(pathname, retried.get(pathname) + 1)
      return route.fallback()
    })
    await page.goto("/")
    for (const ext of [".css", ".js", ".webp"]) assert.ok([...retried.keys()].some(path => path.endsWith(ext)))
    offline = false
    await page.evaluate(() => {
      delete navigator.onLine
      dispatchEvent(new Event("online"))
    })
    await settle(page, 0, 0)
    await page.waitForFunction(() => document.querySelector(".pc-still")?.naturalWidth > 0 &&
      [...document.querySelectorAll('link[rel="stylesheet"]')].every(link => link.sheet?.cssRules.length))
    for (const [file, count] of retried) assert.equal(count, 1, file)
  } finally {
    await page.close()
  }
}

// The browser can resolve a fragment and accept a wheel gesture while
// Next's scripts are still loading. Neither hydration nor a temporary
// reduction of the document height may undo the gesture.
async function loadingGesture(hash, delta, viewport = phone, saveData = false) {
  const page = await open({ viewport })
  if (saveData) await page.addInitScript(() =>
    Object.defineProperty(navigator, "connection", { value: { saveData: true } }),
  )
  let release
  const gate = new Promise((resolve) => { release = resolve })
  try {
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      await gate
      return route.fallback()
    })
    await page.goto("/" + hash, { waitUntil: "commit" })
    await page.waitForFunction((id) =>
      scrollY > 0 && Math.abs(document.querySelector(id)?.getBoundingClientRect().top) < 2, hash)
    const title = () => page.locator(hash + " h2").evaluate((h) => h.getBoundingClientRect().top)
    if (!delta || saveData) await page.waitForFunction(() => [...document.fonts].every(font => font.status !== "loading"))
    if (delta) {
      const start = await page.evaluate(() => scrollY)
      await page.mouse.wheel(0, delta)
      await page.waitForFunction(({ start, delta }) => Math.abs(scrollY - start - delta) < 2, { start, delta })
    }
    const top = delta && !saveData ? null : await title()
    const before = await page.evaluate(() => scrollY)
    assert.equal(await page.locator(".pc-track[data-ready]").count(), 0)
    release()
    await page.waitForLoadState()
    if (top != null) {
      await page.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
      assert.equal(await page.locator(".pc-track[data-motion]").count(), saveData ? 0 : 1)
    }
    if (!saveData) await page.locator(".pc-track[data-ready][data-pose]").waitFor({ state: "attached" })
    if (top != null) assert.ok(Math.abs((await title()) - top) <= 2, hash + " moved during hydration")
    // A data saver shortens the first row. The title should stay in place.
    if (saveData) return
    const after = await page.evaluate(() => scrollY)
    assert.ok(Math.abs(after - before) < 2, hash + " lost early scroll from " + before + " to " + after)
  } finally {
    release()
    await page.close()
  }
}

try {
  await reconnectLanding()
  await loadingGesture("#positions", 809)
  await loadingGesture("#help", -703)
  // A chapter can move even if the absolute scroll offset stays unchanged.
  await loadingGesture("#positions", 0, { width: 521, height: 521 })
  await loadingGesture("#point", 0, { width: 660, height: 610 })
  await loadingGesture("#positions", 0, phone, true)
  await loadingGesture("#point", -112, phone, true)
  await journey()
  await phoneLinks()
  await guideHistory()
  await accountReturn()
  await cameraGuide()
  for (const mode of ["reduce", "save", "canvas", "html"]) await plain(mode)
  await projectionRecovery()
  await missingMedia()
  await textExample()
  await lateReplayFailure()
  await pausedAdvice()
  await wrappedReturn()
  await immediateReturn()
  assert.deepEqual(errors, [])
  console.log(engine.name(), "Static alternatives and unavailable footage OK")
} finally {
  await browser.close()
}
