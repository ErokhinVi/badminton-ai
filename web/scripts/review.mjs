// Against the public match only. No account, storage, or private video required.
import assert from "node:assert/strict"
import { chromium, firefox, webkit } from "playwright"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
const engine = process.env.TEST_ENGINE || "chromium"
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { channel: process.env.BROWSER_CHANNEL || "chrome" } : {},
)
const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 960 } })
page.setDefaultTimeout(12000)
const ui = (selector) => page.locator(selector)
const btn = (name) => page.getByRole("button", { name, exact: true })
const video = ui(".movie video")
const ready = () => page.waitForFunction(() => document.querySelector(".movie video")?.readyState >= 2)
const errors = []
page.on("pageerror", (err) => errors.push(err.message))
async function seek(t) {
  await video.evaluate((v, t) => {
    v.pause()
    v.currentTime = t
  }, t)
  await page.waitForFunction((t) => {
    const v = document.querySelector(".movie video")
    return !v.seeking && Math.abs(v.currentTime - t) < 0.04
  }, t)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}
async function pointAdvice(t, mode, second = false) {
  const title = await ui(".coachHead h3").innerText()
  const shoot = btn(second ? "Повтор с подводкой" : "Показать момент")
  await shoot.click()
  await page.waitForFunction((t) => {
    const v = document.querySelector(".movie video")
    return !v.paused && v.currentTime < t - 1.0 && v.playbackRate === 1
  }, t)
  await page.waitForFunction((t) => {
    const v = document.querySelector(".movie video")
    return !v.paused && v.currentTime >= t - 0.62 && v.currentTime < t && v.playbackRate === 0.5
  }, t)
  await ui(".movie .coachGuide." + mode).waitFor()
  await ui(".movie .shuttleFocus").waitFor()
  assert.equal((await ui(".guideTag").innerText()).trim(), title.trim())
  const [paused, time, rate] = await video.evaluate((v) => [v.paused, v.currentTime, v.playbackRate])
  assert.ok(
    paused && Math.abs(time - t) < 0.022 && rate === 1,
    "stop on the action frame and restore the pace",
  )
  await btn("Скрыть подсказку").click()
  assert.equal(await ui(".movie .coachGuide,.movie .shuttleFocus").count(), 0)
  await btn("Показать подсказку").click()
  await ui(".coachGuide").waitFor()
  await btn("Упражнение").click()
  await ui(".coachAction .tipBody").waitFor()
  assert.ok((await ui(".coachAction .tipBody p").last().textContent()).length > 25)
  await btn("Упражнение").click()
}
try {
  await page.goto("/#example")
  await ready()
  assert.ok(await ui(".matchReview .reviewBar .viewSwitch").isVisible())
  assert.equal(await ui(".clipActions, .pointEdit").count(), 0)
  assert.equal(await ui(".courtDetails").getAttribute("open"), null)
  await ui(".courtDetails summary").click()
  await video.scrollIntoViewIfNeeded()
  await seek(0.867)
  await ui(".movie .ball.estimated").waitFor()
  await ui(".flightLine polyline").waitFor()
  await seek(2.61)
  await ui(".movie .ball").waitFor()
  await seek(4.21)
  assert.equal(await ui(".movie .ball, .flightLine").count(), 0)
  await seek(0.53)
  await ui(".movie .ball").waitFor()
  const frames = await video.evaluate(async (v) => {
    v.playbackRate = 0.75
    await v.play()
    const samples = []
    const stop = performance.now() + 5000
    while (v.currentTime < 1.78 && performance.now() < stop) {
      const head = document.querySelector(".movie .ball")
      const foot = document.querySelector(".mini g[transform]")
      samples.push([head?.style.left, foot?.getAttribute("transform")])
      await new Promise(requestAnimationFrame)
    }
    v.pause()
    v.playbackRate = 1
    return {
      frames: samples.length,
      head: new Set(samples.map((s) => s[0])).size,
      feet: new Set(samples.map((s) => s[1])).size,
      missing: samples.filter(([x, y]) => !x || !y).length,
    }
  })
  console.log(engine, "Motion sample on 0.53–1.78s", frames)
  assert.ok(frames.frames > 6 && frames.head > frames.frames * 0.55 && frames.feet > frames.frames * 0.55)
  assert.equal(frames.missing, 0)
  await seek(1.62)
  assert.equal(await ui(".metricTag").innerText(), await ui(".distanceValue strong").innerText())
  await btn("Линия дистанции").click()
  assert.equal(await ui(".measureLine, .diagramMeasure, .metricTag").count(), 0)
  await btn("Линия дистанции").click()
  await ui(".measureLine").waitFor()
  for (const extreme of await ui(".pairReplay button").all()) {
    const expected = (await extreme.locator("b").innerText()).trim()
    await extreme.click()
    await page.waitForFunction((value) => document.querySelector(".metricTag")?.innerText === value, expected)
  }
  await ui(".legend button").first().click()
  await ui(".foot.focused").waitFor()
  await ui(".swapPair").click()
  assert.equal(await ui(".swapPair").innerText(), "Соперники")
  assert.equal(await ui(".foot.focused").count(), 0)
  await ui(".swapPair").click()
  assert.equal(await ui(".rallies button").count(), 2)
  await pointAdvice(3.8, "shotGuide")
  await pointAdvice(3.8, "shotGuide", true)
  await btn("Досмотреть").click()
  await page.waitForFunction(() => {
    const v = document.querySelector(".movie video")
    return v.paused && v.currentTime >= 6.16
  })
  assert.equal(await ui(".rallies button").first().getAttribute("aria-pressed"), "true")
  assert.equal(await ui(".coachGuide").count(), 0)
  await ui(".rallies button").nth(1).click()
  await page.waitForFunction(() => document.querySelector(".movie video").currentTime > 17.5)
  await pointAdvice(21.2, "stepGuide")
  await ui("[data-id=all]").click()
  assert.equal(await ui(".rallies button").count(), 3)
  await ui(".rallies button").last().click()
  await page.waitForFunction(() => document.querySelector(".movie video").currentTime > 34)
  assert.equal(await ui(".coachAction,.coachGuide").count(), 0)
  // Rotating the screen changes both playlist axes. Keep the active clip visible.
  await video.evaluate((v) => v.pause())
  for (const width of [390, 1280, 360, 1440]) {
    await page.setViewportSize({ width, height: 885 })
    await page.waitForFunction(() => {
      const rail = document.querySelector(".rallies")?.getBoundingClientRect()
      const current = document.querySelector(".rallies [aria-pressed=true]")?.getBoundingClientRect()
      return (
        rail &&
        current &&
        current.left >= rail.left - 2 &&
        current.right <= rail.right + 2 &&
        current.top >= rail.top - 2 &&
        current.bottom <= rail.bottom + 2
      )
    })
  }
  // An immediate seek supersedes the pending cue for the previous clip.
  for (let i = 0; i < 3; i++) {
    await ui(".rallies button").nth(1).click()
    await ui(".rallies button").first().click()
    await seek(0.55)
    await ui(".movie .ball").waitFor()
    await page.waitForTimeout(120)
    assert.ok(Math.abs((await video.evaluate((v) => v.currentTime)) - 0.55) < 0.04)
  }
  await btn("Статистика").click()
  await page.waitForURL(/#stats$/)
  await page.reload()
  await ui(".courtExplore").waitFor()
  assert.equal(await btn("Статистика").getAttribute("aria-pressed"), "true")
  assert.equal(await ui(".mapFrame").count(), 1)
  // Watch the short lead-in while the player mounts. Waiting for the rail
  // first can miss the whole interval on a busy machine.
  await Promise.all([
    page.waitForFunction(() => {
      const v = document.querySelector(".movie video")
      return v && !v.paused && v.currentTime > 18.9 && v.currentTime < 20.5
    }),
    ui(".lessonLinks button").first().click(),
  ])
  await page.waitForURL(/#example$/)
  await ready()
  await ui(".pickedList").waitFor()
  assert.equal(await ui(".rallies button").count(), 1)
  await ui(".coachGuide").waitFor()
  assert.ok(await video.evaluate((v) => v.paused && Math.abs(v.currentTime - 21.2) < 0.022))
  await btn("Статистика").click()
  await btn("Напарник").click()
  assert.equal(await ui(".mapFrame button").count(), 6)
  await ui(".mapFrame button:enabled").first().press("Enter")
  const zone = await ui('.mapFrame button[aria-pressed="true"]').getAttribute("aria-label")
  const moment = await ui(".zoneReplay > .row small").innerText()
  await ui(".floorZone").waitFor()
  await btn("Открыть розыгрыш").click()
  await ui(".pickedList").waitFor()
  await ui(".floorZone").waitFor()
  await btn("Статистика").click()
  await ui(".courtExplore").waitFor()
  assert.equal(await btn("Напарник").getAttribute("aria-pressed"), "true")
  assert.equal(await ui('.mapFrame button[aria-pressed="true"]').getAttribute("aria-label"), zone)
  assert.equal(await ui(".zoneReplay > .row small").innerText(), moment)
  await btn("Розыгрыши").click()
  await btn("Вернуться на карту").click()
  await page.waitForFunction(() => document.activeElement?.classList.contains("courtExplore"))
  assert.equal(await ui(".zoneReplay > .row small").innerText(), moment)
  await btn("Я").click()
  await btn("Направления").click()
  await ui(".mapFrame polygon").waitFor({ state: "attached" })
  assert.equal(await ui(".mapFrame button").count(), 8)
  await ui(".mapFrame button:enabled").first().press("Enter")
  await btn("Путь").click()
  await ui(".mapFrame path[stroke-linecap]").waitFor({ state: "attached" })
  const mapVideo = ui(".zoneReplay video")
  await page.waitForFunction(() => document.querySelector(".zoneReplay video")?.readyState >= 2)
  await mapVideo.evaluate((v) => v.play())
  await ui(".mapFrame g[transform]").waitFor()
  assert.ok(await ui(".replay video").evaluate(v => v.paused && !v.getClientRects().length))
  await ui(".scoreOpen").click()
  await ui(".scoreSheet").waitFor()
  assert.ok(await mapVideo.evaluate(v => v.paused))
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto("/#advice")
  await page.reload()
  await ready()
  await ui(".coachAction").waitFor()
  await page.getByLabel("Весь матч").check()
  await ui(".fullMoment").first().waitFor({ state: "attached" })
  assert.equal(await ui(".fullMoment").count(), 2)
  await seek(20.96)
  assert.equal(await ui(".coachGuide,.coachAction").count(), 0)
  await page.getByLabel("Весь матч").uncheck()
  await ui(".coachAction").waitFor()
  for (const w of [320, 360, 390, 540, 680, 810, 920, 1024, 1366]) {
    await page.setViewportSize({ width: w, height: 820 })
    for (const tab of ["Розыгрыши", "Статистика"]) {
      await btn(tab).click()
      await ui(tab === "Статистика" ? ".courtExplore" : ".playlist").waitFor()
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
      assert.ok(overflow <= 1, tab + " at " + w + "px overflow " + overflow)
    }
  }
  // A portrait insert with one teammate initially out of the picture.
  // Keep the distance control in place and use the exact same measured
  // samples in the film and on the court. No estimates across a missing pair.
  await page.route("**/analysis.json", async (route) => {
    const sample = await (await route.fetch()).json()
    const { report } = sample
    report.viewports = [[0, report.rallies[0].end, 81 / 256]]
    report.players = report.players.filter(([t, id]) => id !== report.mate || t >= 1.32)
    await route.fulfill({ json: sample })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/#example")
  await page.reload()
  await ready()
  await ui(".movie.portrait").waitFor()
  await ui(".courtDetails summary").click()
  await video.scrollIntoViewIfNeeded()
  // WebKit can fire loadeddata before the lead-in seek has settled.
  await page.waitForFunction(() => {
    const v = document.querySelector(".movie video")
    return !v.seeking && v.currentTime >= 0.19 && v.currentTime < 1
  })
  const badge = ui(".portraitDistance")
  const readout = badge.locator("strong")
  const drawer = ui(".distanceActions")
  assert.equal(await readout.innerText(), "—")
  const origin = await badge.boundingBox()
  for (const index of [0, 1]) {
    const value = (await ui(".coordinates .pairReplay b").nth(index).innerText()).trim()
    await badge.click()
    const action = drawer.getByRole("button").nth(index)
    assert.equal((await action.locator("b").innerText()).trim(), value)
    await action.click()
    await drawer.waitFor({ state: "detached" })
    await page.waitForFunction(
      (value) => document.querySelector(".portraitDistance strong")?.innerText === value,
      value,
    )
    assert.equal(await video.evaluate((v) => v.paused), true)
    assert.equal(await ui(".distanceValue strong").innerText(), value)
    assert.ok(Math.abs((await badge.boundingBox()).width - origin.width) < 1)
  }
  await badge.click()
  await drawer.waitFor()
  await page.keyboard.press("Escape")
  await drawer.waitFor({ state: "detached" })
  await btn("Линия дистанции").click()
  assert.equal(await badge.count(), 0)
  await btn("Линия дистанции").click()
  await badge.waitFor()
  await ui(".screenAction").click()
  await page.waitForFunction(() => !document.querySelector(".movie video").paused)
  await badge.click()
  await drawer.waitFor()
  assert.equal(await video.evaluate((v) => v.paused), true)
  await ui(".screenAction").click()
  await drawer.waitFor({ state: "detached" })
  await video.evaluate((v) => v.pause())
  await page.unroute("**/analysis.json")
  assert.deepEqual(errors, [])
  console.log(engine, "Distances, slow motion, action frames, replays, court, deep links, mobile widths OK")
} finally {
  await browser.close()
}
