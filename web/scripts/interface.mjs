// Local, public example only. No account or model weights needed.
import assert from "node:assert/strict"
import { chromium, firefox, webkit } from "playwright"
const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname))
const engine = { chromium, firefox, webkit }[process.env.TEST_ENGINE || "chromium"]
assert.ok(engine)
const browser = await engine.launch(
  engine === chromium ? { channel: process.env.BROWSER_CHANNEL || "chrome" } : {},
)
const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true })
const button = (name) => page.getByRole("button", { name, exact: true })
const modal = page.locator("dialog[open]")
const errors = []
page.on("pageerror", (e) => errors.push(e.message))
page.setDefaultTimeout(12000)
try {
  // Private browser settings may forbid storage. Legacy design links must not switch away from the single theme.
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Disabled", "SecurityError")
      },
    }),
  )
  // The cover must be usable immediately. The full report and video are opt-in.
  const mediaRequests = []
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname
    if (/\.mp4$|^\/(?:analysis\.json|poster|flight|\d+\.webp|api\/matches)/.test(path)) mediaRequests.push(path)
  })
  const head = page.locator(".pc-head")
  const lead = page.locator(".pc-lead")
  const primary = lead.locator("a.pc-primary")
  const example = lead.locator("a.pc-example")
  const report = page.locator("#example .report")
  const back = page.locator(".mast a.pc-back")
  const widths = [1440, 1024, 802, 800, 540, 390, 360, 320]
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 844 })
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  async function cover() {
    await lead.locator("h1").waitFor()
    const title = await lead.locator("h1").innerText()
    assert.equal(title.replace(/\s+/g, " ").trim(), "Разбор матча по бадминтону")
    const mark = head.getByRole("link", { name: "Поток", exact: true })
    assert.equal(await mark.count(), 1)
    assert.equal((await mark.innerText()).trim(), "Поток")
    assert.ok((await mark.boundingBox()).y < 75)
    assert.equal(await page.locator("[data-entry], .logoBackdrop, .nm-track, .heroFilm, .lead, .intro").count(), 0)
    assert.equal(await page.locator("#example, .report, video").count(), 0)
    assert.equal(await primary.getAttribute("href"), "/login/#new")
    assert.equal(await head.locator(".pc-account").getAttribute("href"), "/login/")
    assert.equal(await example.getAttribute("href"), "#example")
  }
  await page.goto("/", { waitUntil: "domcontentloaded" })
  await cover()
  assert.equal(await page.title(), "Поток")
  await primary.tap({ trial: true })
  await page.reload()
  await cover()
  // Completing the session check changes both actions without loading private match data.
  await page.route("**/api/session", (route) => route.fulfill({ json: true }))
  await page.reload()
  await head.locator('.pc-account[href="/app/"]').waitFor()
  assert.equal(await primary.getAttribute("href"), "/app/")
  await page.unroute("**/api/session")
  assert.deepEqual(mediaRequests, [])
  for (const design of ["paper", "line", "club"]) {
    mediaRequests.length = 0
    await page.goto("/?design=" + design)
    await cover()
    assert.equal(await page.evaluate(() => document.documentElement.dataset.design), undefined)
    assert.equal(await page.getByLabel("Оформление").count(), 0)
    assert.equal(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
      ),
      "#266d31",
    )
    for (const width of widths) {
      await resize(width)
      assert.ok(
        await page.evaluate(() => {
          const doc = document.documentElement
          const controls = [".pc-head .pc-account", ".pc-lead .pc-primary", ".pc-lead .pc-example"]
          return doc.scrollWidth <= doc.clientWidth && controls.every((selector) => {
            const link = document.querySelector(selector)
            const box = link.getBoundingClientRect()
            return (
              box.height >= 44 && box.width >= 44 &&
              box.left >= -1 && box.right <= doc.clientWidth + 1 &&
              box.top >= -1 && box.bottom <= innerHeight + 1 &&
              link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
            )
          })
        }),
        "Cover actions unavailable in " + design + " at " + width,
      )
    }
    assert.deepEqual(mediaRequests, [])
    await example.tap()
    await page.waitForURL(/#example$/)
    await report.waitFor()
    assert.equal(await page.locator(".pc-track").count(), 0)
    assert.equal(await page.locator(".mast .startMatch").getAttribute("href"), "/login/#new")
    assert.equal(await page.locator(".mast .loginLink").getAttribute("href"), "/login/")
    for (const width of widths) {
      await resize(width)
      assert.ok(
        await page.evaluate(() => {
          const surface = document.querySelector(".screen")
          const movie = document.querySelector(".movie")
          const row = document.querySelector(".mast")
          const link = document.querySelector(".mast .startMatch")
          const back = document.querySelector(".mast .pc-back")
          return (
            Math.abs(surface.clientHeight - movie.clientHeight) < 2 &&
            row.scrollWidth <= row.clientWidth + 1 &&
            link.getBoundingClientRect().right <= innerWidth &&
            back.getBoundingClientRect().right <=
              document.querySelector(".mast .loginLink").getBoundingClientRect().left + 1 &&
            document.documentElement.scrollWidth <= document.documentElement.clientWidth
          )
        }),
        "Player bounds or header overflow in " + design + " at " + width,
      )
    }
  }

  // A portrait clip can push the transport below the first fold on a phone.
  // Show how to start on the video itself, then keep the film unobstructed.
  await page.setViewportSize({ width: 390, height: 844 })
  const surface = page.locator(".screen")
  await surface.scrollIntoViewIfNeeded()
  await page.waitForFunction(() => document.querySelector(".movie video")?.readyState >= 2)
  const prompt = page.locator(".playCue")
  await prompt.waitFor({ state: "visible", timeout: 3500 })
  const cue = await prompt.boundingBox()
  assert.ok(cue.width >= 44 && cue.height >= 44)
  await surface.tap()
  await page.waitForFunction(() => !document.querySelector(".movie video").paused)
  await prompt.waitFor({ state: "hidden" })
  await surface.tap()
  await page.waitForFunction(() => document.querySelector(".movie video").paused)
  assert.equal(await prompt.isVisible(), false, "Do not cover a paused frame")
  await button("Воспроизвести запись").press("Space")
  await page.waitForFunction(() => !document.querySelector(".movie video").paused)
  await button("Приостановить запись").press("Enter")
  await page.waitForFunction(() => document.querySelector(".movie video").paused)
  // Back leaves a usable cover and releases the demo decoder.
  await back.click()
  await report.waitFor({ state: "detached" })
  await cover()
  const guide = page.locator("#help").getByRole("button", { name: "Как снимать матч?", exact: true })
  if ((await guide.getAttribute("aria-expanded")) === "true") await guide.press("Enter")
  await guide.press("Enter")
  await page.waitForFunction(() => {
    const trigger = document.querySelector("#help button[aria-expanded=true]")
    const panel = trigger && document.getElementById(trigger.getAttribute("aria-controls"))
    return panel && panel.getBoundingClientRect().height > 0 && panel.textContent.trim().length > 20
  })
  await guide.press("Space")
  assert.equal(await guide.getAttribute("aria-expanded"), "false")
  for (const section of ["Приватность", "Условия"]) {
    await button(section).click()
    await page.getByRole("dialog", { name: section }).waitFor()
    await button("Закрыть").click()
    await modal.waitFor({ state: "detached" })
  }
  const trigger = button("Авторы видео")
  await trigger.focus()
  await page.keyboard.press("Enter")
  await modal.waitFor()
  await page.waitForFunction(() => document.querySelector("dialog[open]")?.contains(document.activeElement))
  await page.waitForFunction(
    () =>
      !document
        .querySelector("dialog[open]")
        .getAnimations()
        .some((a) => a.playState === "running"),
  )
  assert.ok(
    await modal.evaluate((d) => {
      d.querySelector("button.close").click()
      return d.getAnimations().some((a) => a.playState === "running" && a.effect.getTiming().duration < 300)
    }),
    "Dismissal should give immediate feedback",
  )
  await modal.waitFor({ state: "detached" })
  assert.equal(await trigger.evaluate((e) => document.activeElement === e), true)
  await page.keyboard.press("Enter")
  const grip = page.locator("dialog .grip")
  await grip.waitFor()
  // A coordinate drag must start on the handle, after the sheet has
  // stopped moving. Otherwise a paint between measuring and pointerdown
  // can put the pointer below it on Firefox.
  await page.waitForFunction(() => document.querySelector("dialog[open]")
    ?.getAnimations().every(animation => animation.playState !== "running"))
  const box = await grip.boundingBox()
  await page.mouse.move(box.x + 80, box.y + 13)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 130, { steps: 10 })
  await page.mouse.up()
  await modal.waitFor({ state: "detached" })
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto("/")
  await cover()
  assert.equal(await page.locator(".pc-track[data-motion]").count(), 0)
  await head.locator('a[href="#help"]').click()
  await page.waitForURL(/#help$/)
  assert.ok(await guide.evaluate((el) => el.getBoundingClientRect().top < innerHeight))
  await trigger.focus()
  await page.keyboard.press("Enter")
  await modal.waitFor()
  assert.ok(await page.evaluate(() => document.getAnimations().every((a) => a.playState !== "running")))
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "detached" })
  // A recoverable failure must keep the requested rally. Retry starts on its actual coaching pause.
  await page.route("**/analysis.json", (route) => route.fulfill({ json: { report: {} } }))
  await page.goto("/#episode-2")
  await page.locator("#example [role=alert]").waitFor()
  assert.equal(await page.locator(".movie video").count(), 0)
  await page.unroute("**/analysis.json")
  await button("Повторить").click()
  await surface.scrollIntoViewIfNeeded()
  await page.locator(".movie .coachGuide.stepGuide").waitFor()
  assert.equal(await page.locator(".rallies button").nth(1).getAttribute("aria-pressed"), "true")
  assert.ok(
    await page.locator(".movie video").evaluate((v) => v.paused && Math.abs(v.currentTime - 21.2) < 0.022),
  )
  await button("Досмотреть").waitFor()
  // Opening a different replay link must clear the pause even in the same document.
  for (const hash of ["analysis", "advice", "example"]) {
    await page.goto("/#" + hash)
    await page.waitForFunction(() => {
      const first = document.querySelector(".rallies button")
      const v = document.querySelector(".movie video")
      return (
        first?.getAttribute("aria-pressed") === "true" && v?.paused && !v.seeking &&
        v.readyState >= 2 && v.currentTime >= 0.19 && v.currentTime < 1
      )
    })
    await page.locator(".coachAction").waitFor()
    assert.equal(await page.locator(".coachGuide").count(), 0)
  }
  await button("Статистика").click()
  await button("Напарник").click()
  await page.locator(".mapFrame button:enabled").first().click()
  await button("Открыть розыгрыш").click()
  await page.locator(".movie .floorZone").waitFor()
  assert.equal(await prompt.isVisible(), false, "Do not obscure the selected zone")
  // A single seek bar owns the active interval. The browser's video-only
  // fullscreen would hide the camera projection, especially on a phone.
  const movie = page.locator(".movie video")
  await page.waitForFunction(() => document.querySelector(".movie video").readyState >= 2)
  assert.equal(await movie.evaluate((v) => v.controls), false)
  assert.equal(await page.locator(".playback input[type=range]").count(), 1)
  await page.getByLabel("Скорость воспроизведения").selectOption("0.5")
  assert.equal(await movie.evaluate((v) => v.playbackRate), 0.5)
  assert.equal(await button("Выключить звук").count(), 0, "The public example has no sound track")
  const theater = page.locator(".playback.expanded")
  const inFrame = async () => {
    await page.locator(".movie .floorZone").waitFor()
    await page.waitForFunction(() => {
      const film = document.querySelector(".movie video")
      const overlay = document.querySelector(".movie .observations")
      const v = film.getBoundingClientRect()
      const o = overlay.getBoundingClientRect()
      const bar = document.querySelector(".transport").getBoundingClientRect()
      return (
        v.height > 60 &&
        Math.abs(v.width - o.width) < 1 &&
        Math.abs(v.height - o.height) < 1 &&
        v.bottom <= bar.top + 1 &&
        bar.bottom <= innerHeight + 1 &&
        bar.width <= innerWidth + 1
      )
    })
  }
  await button("На весь экран").click()
  await theater.waitFor()
  await inFrame()
  await button("Метки на видео").click()
  assert.equal(await page.locator(".movie .floorZone,.movie .foot,.movie .ball").count(), 0)
  await button("Метки на видео").click()
  await inFrame()
  await button("Свернуть видео").click()
  await theater.waitFor({ state: "detached" })
  // Cover phones without element fullscreen support.
  await page.evaluate(() =>
    Object.defineProperty(document.querySelector(".playback"), "requestFullscreen", { value: undefined }),
  )
  await page.setViewportSize({ width: 360, height: 800 })
  await button("На весь экран").click()
  await theater.waitFor()
  await inFrame()
  await page.keyboard.press("Escape")
  await theater.waitFor({ state: "detached" })
  assert.equal(await button("На весь экран").evaluate((el) => el === document.activeElement), true)
  await page.locator(".transport").getByRole("button", { name: "Воспроизвести", exact: true }).click()
  await page.waitForFunction(() => !document.querySelector(".movie video").paused)
  await movie.click()
  await page.waitForFunction(() => document.querySelector(".movie video").paused)
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.getByLabel("Весь матч").check()
  await page.locator(".movie .floorZone").waitFor({ state: "detached" })
  assert.equal(await page.locator(".coordinates rect[stroke]").count(), 0)
  await button("Статистика").click()
  assert.equal(await button("Напарник").getAttribute("aria-pressed"), "true", "Return to the same player map")
  assert.equal(await page.locator(".lossBreakdown button").count(), 0, "The public example has no reviewed losses")
  // A small outcome group must remain easy to tap without overstating its value.
  // Use only the public replay and controlled outcome counts for this layout test.
  await page.route("**/analysis.json", async (route) => {
    const response = await route.fetch()
    const sample = await response.json()
    const report = sample.report
    report.rallies = report.rallies.map((r, i) => ({
      ...r,
      hits: i === 2 ? 6 : 3,
      win: i === 0 ? true : i === 1 ? false : null,
    }))
    // The sample's reviewed rally is now a win. Model a genuine reviewed
    // loss here, including both sources of the outcome used by the report.
    const lost = report.rallies[1]
    lost.estimate = { ...lost.estimate, win: false }
    lost.review = { side: [2, 3], outcome: false, reason: "winner" }
    report.summary.labelled = 2
    report.summary.won = 1
    await route.fulfill({ json: sample })
  })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.reload()
  await button("Статистика").click()
  const loss = page.locator(".lossBreakdown button").first()
  await loss.waitFor()
  assert.match(await loss.innerText(), /1/)
  assert.ok((await loss.boundingBox()).height >= 44)
  const share = await loss
    .locator(".rateBar > *")
    .evaluate((el) => el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width)
  assert.ok(share > 0.99, "All classified losses account for the full bar")
  await loss.tap()
  await page.locator(".pickedList").waitFor()
  assert.equal(await page.locator(".rallies button").count(), 1)
  await page.unroute("**/analysis.json")
  // Only a recognised practice session should get the warm-up message.
  for (const warmupOnly of [true, false]) {
    await page.route("**/analysis.json", async (route) => {
      const sample = await (await route.fetch()).json()
      sample.config.opponents = ["W".repeat(80), "Гость"]
      Object.assign(sample.report, {
        rallies: [],
        warmupOnly,
        summary: { ...sample.report.summary, count: 0, labelled: 0, won: 0, scores: [] },
      })
      await route.fulfill({ json: sample })
    })
    await page.setViewportSize(warmupOnly ? { width: 1360, height: 900 } : { width: 360, height: 800 })
    await page.reload()
    await page.getByText(warmupOnly ? "Похоже на разминку" : "не удалось выделить розыгрыши").waitFor()
    assert.equal(await page.locator(".rallies button, .gameScore").count(), 0)
    await page.locator(".reviewHead .scoreOpen").click()
    await modal.waitFor()
    assert.equal(await modal.locator(".gameScore").count(), 0)
    assert.doesNotMatch(await modal.innerText(), /Игровое время/)
    await page.keyboard.press("Escape")
    await modal.waitFor({ state: "detached" })
    await movie.scrollIntoViewIfNeeded()
    // WebKit can stop at HAVE_METADATA until the first seek when preload="metadata".
    await page.waitForFunction(() => document.querySelector(".movie video")?.readyState >= 1)
    await button("3D-корт").click()
    await movie.evaluate((v) => {
      v.currentTime = 1.7667
    })
    await page.locator(".nm-live .nm-player").nth(3).waitFor()
    await page.locator(".nm-live-choice button").first().click()
    await page.waitForFunction(
      () => document.querySelector(".nm-live-number")?.textContent.replace(/\s+/g, "") === "4,5м",
    )
    const label = page.locator(".nm-live-person")
    assert.equal((await label.textContent()).length, 80)
    assert.ok(
      await label.evaluate((el) => {
        const col = el.closest(".nm-live-data")
        return (
          el.clientWidth < el.scrollWidth &&
          col.scrollWidth <= col.clientWidth + 1 &&
          getComputedStyle(el).textOverflow === "ellipsis"
        )
      }),
      "Long names must stay in the information column",
    )
    await page.unroute("**/analysis.json")
  }
  await page.locator(".mast .startMatch").click()
  await page.getByRole("heading", { name: "Регистрация" }).waitFor()
  assert.equal((await page.locator(".brand").innerText()).trim(), "Поток")
  await page.locator("input[name=name]").fill("Игрок")
  await button("Приватность").click()
  await modal.waitFor()
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "detached" })
  assert.equal(await page.locator("input[name=name]").inputValue(), "Игрок")
  // Let a visitor start typing while the application scripts are in flight.
  // Keep the native POST disabled until the actual submit handler is ready.
  let resume
  const scripts = "**/_next/static/chunks/*.js"
  const waiting = new Promise((resolve) => { resume = resolve })
  await page.route(scripts, async route => {
    await waiting
    return route.continue()
  })
  const field = page.locator("input[name=name]")
  const submit = page.locator(".auth form .btn.gold")
  try {
    await page.goto("/login/?cold=1#new", { waitUntil: "commit" })
    await page.locator("form[data-initializing]").waitFor()
    await field.waitFor()
    assert.ok(await submit.isDisabled())
    await field.fill("Первый ввод")
    assert.equal(await field.inputValue(), "Первый ввод")
  } finally {
    resume()
  }
  await page.locator(".auth form .btn.gold:enabled").waitFor()
  await page.unroute(scripts)
  assert.equal(await field.inputValue(), "Первый ввод")
  assert.deepEqual(errors, [])
  console.log(
    engine.name(),
    "Cover, report links, retry, responsive styles, storage disabled, touch dismissal, focus and zone reset OK",
  )
} finally {
  await browser.close()
}
