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
const modal = page.locator("dialog")
const errors = []
page.on("pageerror", (e) => errors.push(e.message))
page.setDefaultTimeout(12000)
try {
  // Private browser settings may forbid storage. A design link should still work.
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Disabled", "SecurityError")
      },
    }),
  )
  // A phone does not need the desktop poster or the autoplay download.
  const mediaRequests = []
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname
    if (path === "/club.mp4" || path.startsWith("/poster")) mediaRequests.push(path)
  })
  await page.goto("/")
  const hero = page.locator(".heroFilm")
  await page.locator(".report").waitFor()
  assert.deepEqual([...new Set(mediaRequests)], ["/poster-800.webp"])
  const preloads = await page
    .locator('head link[rel="preload"][as="image"]')
    .evaluateAll((links) =>
      links.filter((link) => matchMedia(link.media).matches).map((link) => new URL(link.href).pathname),
    )
  assert.deepEqual(preloads, ["/poster-800.webp"])
  await hero.locator("img").evaluate((img) => img.decode())
  await hero.getByRole("button", { name: "Воспроизвести" }).tap()
  await page.waitForFunction(() => document.querySelector(".heroFilm video").currentTime > 0.05)
  await hero.locator("picture").waitFor({ state: "detached" })
  await hero.getByRole("button", { name: "Пауза" }).tap()
  assert.ok(await hero.locator("video").evaluate((v) => v.paused && v.currentTime > 0))
  assert.equal(await hero.locator("picture").count(), 0)
  if (engine === chromium) {
    // Drop the first video response. Keep the poster, and allow a fresh request.
    await page.route("**/club.mp4", (route) => route.abort())
    await page.reload()
    await page.locator(".report").waitFor()
    await hero.getByRole("button", { name: "Воспроизвести" }).tap()
    await page.waitForFunction(() => !!document.querySelector(".heroFilm video").error)
    await hero.getByRole("button", { name: "Повторить загрузку видео" }).waitFor()
    assert.ok(await hero.locator("picture img").isVisible())
    await page.unroute("**/club.mp4")
    await hero.getByRole("button", { name: "Повторить загрузку видео" }).tap()
    await page.waitForFunction(() => document.querySelector(".heroFilm video").currentTime > 0.05)
    await hero.locator("video").tap()
    await page.waitForFunction(() => document.querySelector(".heroFilm video").paused)
  }
  for (const design of ["paper", "line", "club"]) {
    await page.goto("/?design=" + design)
    await page.locator(".report").waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.dataset.design), design)
    assert.equal(await page.getByLabel("Оформление").inputValue(), design)
    for (const width of [1440, 1024, 802, 800, 540, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate(() => document.fonts.ready)
      assert.ok(
        await page.evaluate(() => {
          const heading = document.querySelector(".lead h1")
          const lines =
            heading.getBoundingClientRect().height / parseFloat(getComputedStyle(heading).lineHeight)
          return (
            Math.round(lines) === 2 &&
            document.documentElement.scrollWidth <= document.documentElement.clientWidth
          )
        }),
        "Heading or horizontal overflow in " + design + " at " + width,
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
  assert.equal(await prompt.isVisible(), true, "Missing tap-to-play cue on mobile")
  const cue = await prompt.boundingBox()
  assert.ok(cue.width >= 44 && cue.height >= 44)
  await surface.tap()
  await page.waitForFunction(() => !document.querySelector(".movie video").paused)
  await prompt.waitFor({ state: "hidden" })
  await surface.tap()
  await page.waitForFunction(() => document.querySelector(".movie video").paused)
  assert.equal(await prompt.isVisible(), false, "Do not cover a paused frame")
  await page.getByLabel("Оформление").selectOption("paper")
  assert.equal(new URL(page.url()).searchParams.get("design"), "paper")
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
  await page.waitForFunction(() => document.querySelector("dialog")?.contains(document.activeElement))
  await page.waitForFunction(
    () =>
      !document
        .querySelector("dialog")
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
  const box = await grip.boundingBox()
  await page.mouse.move(box.x + 80, box.y + 13)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 130, { steps: 10 })
  await page.mouse.up()
  await modal.waitFor({ state: "detached" })
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.goto("/?design=club")
  await page.locator(".report").waitFor()
  assert.equal(await page.locator(".heroFilm video").evaluate((v) => v.paused), true)
  await trigger.focus()
  await page.keyboard.press("Enter")
  await modal.waitFor()
  assert.ok(await page.evaluate(() => document.getAnimations().every((a) => a.playState !== "running")))
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "detached" })
  await button("Статистика").click()
  await button("Вместе").click()
  await page.locator(".map button:enabled").first().click()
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
  assert.equal(await button("Вместе").getAttribute("aria-pressed"), "true", "Return to the same player map")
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
    report.summary.labelled = 2
    report.summary.won = 1
    await route.fulfill({ json: sample })
  })
  await page.setViewportSize({ width: 360, height: 800 })
  await page.reload()
  await button("Статистика").click()
  const bars = page.locator(".barrow")
  const widths = await bars.evaluateAll((elements) =>
    elements.map((el) => el.querySelector(".bar").getBoundingClientRect().width),
  )
  assert.equal(widths.length, 4)
  assert.ok(
    widths[0] > 0 && Math.abs(widths[1] / widths[0] - 0.5) < 0.01,
    "Two rallies must be twice the width of one",
  )
  assert.equal(widths[2], 0)
  assert.ok(
    await bars.evaluateAll((rows) => rows.every((r) => r.tagName === "BUTTON" && r.offsetHeight >= 44)),
  )
  assert.equal(await page.locator(".formation button").count(), 3)
  await button("Только победы").click()
  assert.equal(await bars.nth(1).isDisabled(), true)
  await bars.first().click()
  assert.equal(await page.locator(".rallies button").count(), 1)
  await page.unroute("**/analysis.json")
  await page.goto("/login/#new")
  await page.getByRole("heading", { name: "Регистрация" }).waitFor()
  await page.locator("input[name=name]").fill("Игрок")
  await button("Приватность").click()
  await modal.waitFor()
  await page.keyboard.press("Escape")
  await modal.waitFor({ state: "detached" })
  assert.equal(await page.locator("input[name=name]").inputValue(), "Игрок")
  assert.deepEqual(errors, [])
  console.log(
    engine.name(),
    "Responsive styles, storage disabled, touch dismissal, focus, reduced motion and zone reset OK",
  )
} finally {
  await browser.close()
}
