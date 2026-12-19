// Read-only browser checks for the production wordmark and cover studies.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium, firefox, webkit } from "playwright"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
const { hostname, origin } = new URL(baseURL)
assert.ok(["localhost", "127.0.0.1"].includes(hostname))
const engine = { chromium, firefox, webkit }[process.env.TEST_ENGINE || "chromium"]
assert.ok(engine)
const browser = await engine.launch(engine === chromium ? { channel: process.env.BROWSER_CHANNEL || "chrome" } : {})
const desktop = { width: 1440, height: 900 }
const phone = { width: 390, height: 844 }
const wordmark = "/brand/potok.svg"
const errors = []

async function open(options = {}, fixture) {
  const page = await browser.newPage({
    baseURL, viewport: desktop, serviceWorkers: "block", reducedMotion: "no-preference", ...options,
  })
  page.on("pageerror", e => errors.push(e.message))
  page.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()) })
  await page.route("**/*", route => {
    const request = route.request()
    const url = new URL(request.url())
    // Native WebKit video can bypass interception for media byte ranges.
    // Answer the player's local fallback in memory. Never send a POST.
    if (fixture && url.origin === origin && request.method() === "POST" && url.pathname === "/api/matches/sample/playback")
      return route.fulfill({ json: { url: "/doubles.mp4", expires: Date.now() / 1000 + 300 } })
    if (url.origin !== origin || !["GET", "HEAD"].includes(request.method())) {
      errors.push(request.method() + " " + url.pathname)
      return route.abort()
    }
    if (url.pathname === "/api/session") return route.fulfill({ json: !!fixture })
    if (url.pathname === "/api/auth/options") return route.fulfill({ json: { emailCode: false, googleClientId: null } })
    if (url.pathname === "/api/me") return route.fulfill({ json: {
      name: "Игрок", email: "example@example.test", photo: "", hand: 0, solo: false, partners: "", level: 0, consent: true,
    } })
    if (fixture && url.pathname === "/api/matches") return route.fulfill({ json: [fixture] })
    if (fixture && url.pathname === "/api/matches/sample") return route.fulfill({ json: fixture })
    if (fixture && url.pathname === "/api/matches/sample/video")
      return route.continue({ url: new URL("/doubles.mp4", baseURL).href })
    if (["/api/matches", "/api/uploads"].includes(url.pathname)) return route.fulfill({ json: [] })
    if (url.pathname.startsWith("/api/")) {
      errors.push("Unhandled API request: " + url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  return page
}

async function checkBrand(page) {
  const logo = page.locator(".brandName img").first()
  await logo.waitFor()
  await logo.evaluate(img => img.decode())
  assert.equal(await logo.getAttribute("src"), wordmark)
  assert.ok(await logo.evaluate(img => {
    const { width, height } = img.getBoundingClientRect()
    return width >= 85 && height >= 16 && Math.abs(width / height - 701 / 132) < .02
  }))
  const icon = await page.locator('link[rel="icon"]').last().getAttribute("href")
  assert.equal(new URL(icon, baseURL).pathname, "/icon.svg")
  assert.equal(await page.locator('[src*="/signs/"], a[href*="/concepts/logos/"]').count(), 0)
}

async function identity() {
  const page = await open()
  for (const url of ["/concepts/logos/", "/concepts/logos/sport/", "/concepts/logos/drive/"]) {
    await page.goto(url)
    await page.waitForURL(new URL("/", baseURL).href)
    await checkBrand(page)
  }
  for (const url of ["/login/", "/app/", "/app/progress/", "/app/profile/"]) {
    await page.goto(url)
    await checkBrand(page)
    const home = page.getByRole("link", { name: "Поток", exact: true })
    assert.equal(await home.getAttribute("href"), "/")
    for (const width of [1440, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      const before = await home.boundingBox()
      await home.hover()
      assert.deepEqual(await home.boundingBox(), before)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
  }
  await page.locator(".top .brand").click()
  await page.waitForURL(new URL("/", baseURL).href)
  await checkBrand(page)
  await page.close()
}

async function samples() {
  const page = await open()
  await page.goto("/concepts/")
  const tiles = page.locator(".pc-sample")
  assert.equal(await tiles.count(), 3)
  await checkBrand(page)
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("a[download]").click()])
  assert.equal(download.suggestedFilename(), "potok.svg")
  assert.equal(await download.failure(), null)
  const art = Buffer.concat(await (await download.createReadStream()).toArray()).toString()
  assert.match(art, /viewBox="0 0 701 132"/)
  assert.doesNotMatch(art, /<(text|image)\b/)
  for (const tile of await tiles.all()) {
    const canvas = tile.locator("canvas")
    await tile.hover()
    await canvas.waitFor({ state: "visible" })
    assert.ok(await canvas.evaluate(c => c.width > 300 && c.getContext("2d").getImageData(0, 0,
      c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 200)))
    await page.mouse.move(0, 0)
    await canvas.waitFor({ state: "hidden" })
  }
  await page.locator("header a").last().focus()
  await page.keyboard.press("Tab")
  await tiles.first().locator("canvas").waitFor({ state: "visible" })
  await page.keyboard.press("Shift+Tab")
  await tiles.first().locator("canvas").waitFor({ state: "hidden" })
  await page.close()
}

async function advance(page, position) {
  await page.evaluate(p => {
    const root = document.querySelector(".pc-track")
    scrollTo(0, root.offsetTop + p * (root.offsetHeight - root.querySelector(".pc-pin").offsetHeight))
  }, position)
  await page.waitForFunction(p => {
    const root = document.querySelector(".pc-track[data-painted][data-motion]")
    return root && Math.abs(+root.dataset.pose - p * 1000) <= 1
  }, position)
}

async function motion() {
  const page = await open()
  const sheets = []
  page.on("request", r => { if (/-gear(-phone)?\.webp$/.test(r.url())) sheets.push(new URL(r.url()).pathname) })
  for (const name of ["club", "shadow", "forest", "grass", "blue"]) {
    const path = name === "club" ? "/" : "/concepts/" + name + "/"
    sheets.length = 0
    await page.goto(path)
    await page.locator(".pc-track[data-ready][data-painted]").waitFor({ state: "attached" })
    await checkBrand(page)
    const kit = name === "shadow" ? "club" : name
    if (kit !== "blue") assert.ok(sheets.some(url => url.endsWith("/" + kit + "-gear.webp")))
    await advance(page, .055)
    await advance(page, .19)
    await advance(page, 0)
    await page.setViewportSize(phone)
    // The pinned camera preserves its old fraction through a rotation.
    // Wait for that frame before starting a separate swipe on the new axis.
    await page.waitForFunction(() => {
      const canvas = document.querySelector(".pc-canvas")
      return canvas?.height && Math.abs(canvas.width / canvas.height - innerWidth / innerHeight) < .01
    })
    await advance(page, .11)
    await advance(page, 0)
    await page.setViewportSize(desktop)
    assert.ok(sheets.length <= 1, "Duplicate sheet on resize: " + name)
  }
  await page.close()
}

async function responsive() {
  const page = await open({ viewport: phone, hasTouch: true, deviceScaleFactor: 2 })
  const received = size => page.waitForResponse(r => r.url().endsWith("/club-gear" + size + ".webp") && r.ok())
  await Promise.all([received("-phone"), page.goto("/")])
  await advance(page, .04)
  await Promise.all([received(""), page.setViewportSize(desktop)])
  await advance(page, 0)
  await page.setViewportSize({ width: 320, height: 670 })
  await checkBrand(page)
  await page.locator(".pc-sign").tap()
  await advance(page, 0)
  await page.close()
  const offline = await open()
  await offline.route("**/*-gear*.webp", route => route.abort())
  await offline.goto("/")
  await offline.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
  await offline.locator(".pc-start").waitFor({ state: "visible" })
  await advance(offline, .15)
  await offline.evaluate(() => scrollTo(0, 0))
  await offline.locator(".pc-track[data-motion]:not([data-painted])").waitFor({ state: "attached" })
  await offline.close()
  const still = await open({ viewport: phone, reducedMotion: "reduce" })
  const sheets = []
  still.on("request", r => { if (r.url().includes("-gear")) sheets.push(r.url()) })
  await still.goto("/concepts/")
  await still.locator(".pc-sample").first().hover()
  await still.goto("/")
  await still.locator(".pc-track[data-ready]").waitFor({ state: "attached" })
  assert.equal(await still.locator(".pc-track[data-motion]").count(), 0)
  assert.ok(await still.locator(".pc-start").evaluate(img => img.naturalWidth > 0))
  assert.deepEqual(sheets, [])
  await still.close()
}

// Compare the very same rally using a local example as the entire account.
// The public link must not pick up a second player skin or edit permissions.
async function coachOpenings() {
  const page = await open()
  await page.goto("/")
  assert.equal(await page.locator(".coach-study").count(), 0)
  assert.equal(await page.locator(".pc-example").getAttribute("href"), "#example")
  for (const [view, viewport] of [["step", desktop], ["court", phone], ["strike", phone], ["twin", desktop]]) {
    await page.setViewportSize(viewport)
    await page.goto("/concepts/coach/" + view + "/")
    await page.locator(".pc-track[data-ready][data-motion]").waitFor({ state: "attached" })
    const example = page.locator(".pc-example")
    assert.equal(await example.getAttribute("href"), "#episode-2")
    const art = page.locator(".coach-twin, .coach-strike, .coach-replay")
    const box = await art.boundingBox()
    const text = await page.locator(".pc-lead .pc-copy").boundingBox()
    assert.ok(box && text && box.y + box.height <= viewport.height + 1, view)
    assert.ok(box.y >= text.y + text.height || box.x >= text.x + text.width, view)
    await advance(page, .16)
    assert.ok(await page.locator(".coach-study").evaluate(node =>
      getComputedStyle(node).opacity === "0" && !node.hasAttribute("data-running") &&
      (!node.querySelector("video") || node.querySelector("video").paused)))
    await advance(page, 0)
    if (view === "step") {
      await example.click()
      await page.locator(".stepGuide").waitFor()
      await page.locator(".pc-back").click()
      await page.locator(".coach-study[data-running]").waitFor({ state: "attached" })
      assert.equal(new URL(page.url()).hash, "#top")
    }
  }
  await page.close()
}

async function advice() {
  const game = JSON.parse(readFileSync("public/analysis.json", "utf8"))
  game.preview = true
  for (const [viewport, reducedMotion] of [[desktop, "reduce"], [phone, "no-preference"]]) {
    const page = await open({ viewport, reducedMotion }, game)
    const appearance = async () => {
      await page.locator(".matchReview .reviewBar .viewSwitch").waitFor()
      await page.evaluate(() => document.fonts.ready)
      return page.evaluate(() => [".brandName img", ".report", ".screen", ".reviewBar .viewSwitch", ".coachAction"]
        .map(q => {
          const el = document.querySelector(q)
          const style = getComputedStyle(el)
          return [q, style.backgroundColor, style.color, style.borderRadius, Math.round(el.getBoundingClientRect().width)]
        }))
    }
    const exercise = async () => {
      await page.getByRole("button", { name: "Упражнение", exact: true }).click()
      await page.waitForFunction(() => {
        const panel = document.querySelector(".tipBody[data-open]")
        const bottom = document.querySelector(".top nav")?.getBoundingClientRect().top
        const limit = bottom > 0 && innerWidth <= 900 ? bottom : innerHeight
        return panel && !panel.hasAttribute("data-starting-style") && !panel.getAnimations().length &&
          panel.getBoundingClientRect().height > 0 && panel.getBoundingClientRect().bottom < limit
      })
    }
    await page.goto("/#episode-2")
    await page.locator(".stepGuide").waitFor()
    const sample = await appearance()
    const title = await page.locator(".coachHead h3").innerText()
    assert.equal(await page.locator(".pointEdit, .clipActions").count(), 0)
    await exercise()
    await page.getByRole("button", { name: "Повтор с подводкой" }).click()
    await page.waitForFunction(() => {
      const rect = document.querySelector(".screen").getBoundingClientRect()
      return rect.top >= document.querySelector(".mast").getBoundingClientRect().bottom && rect.bottom <= innerHeight
    })
    await page.goto("/app/match/local/?id=sample#rally-2")
    await page.getByRole("heading", { name: title, exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector(".movie video")?.readyState >= 2)
    assert.deepEqual(await appearance(), sample)
    assert.ok(await page.locator(".pointEdit").isVisible())
    await exercise()
    await page.close()
  }
}

try {
  for (const check of [identity, samples, motion, responsive, coachOpenings, advice]) {
    await check()
    assert.deepEqual(errors, [])
    console.log(engine.name(), check.name, "OK")
  }
} finally {
  await browser.close()
}
