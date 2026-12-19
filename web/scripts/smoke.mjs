import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname))
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" })
const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } })
const p = await context.newPage()
p.setDefaultTimeout(7500)
const errors = []
p.on("pageerror", (error) => errors.push(String(error)))
p.on("response", (res) => {
  if (res.status() >= 400) errors.push(res.status() + " " + new URL(res.url()).pathname)
})
const snap = async (name) => {
  if (process.env.QA_DIR)
    await p.screenshot({ path: resolve(process.env.QA_DIR, name + ".jpg"), quality: 83 })
}
const ui = (s) => p.locator(s)
const btn = (name) => p.getByRole("button", { name, exact: true })
async function openClips() {
  if (!await ui(".clipMenu").isVisible()) await btn("Действия с розыгрышем").click()
  await ui(".clipMenu").waitFor()
}
async function inspectCourt() {
  const panel = ui(".courtDetails")
  await panel.waitFor()
  if (!(await panel.evaluate((node) => node.open))) await panel.locator("summary").click()
}
async function allRallies() {
  const all = ui(".queueMode [data-id='all']")
  if (await all.count()) await all.click()
}
async function resize(width) {
  await p.setViewportSize({ width, height: width < 600 ? 845 : 900 })
  await p.evaluate(() => document.fonts.ready)
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    "Horizontal overflow at " + width + " " + p.url(),
  )
}
async function seek(time) {
  await ui(".movie video").evaluate(async (v, t) => {
    v.pause()
    await new Promise((resolve) => {
      v.addEventListener("seeked", resolve, { once: true })
      v.currentTime = t
    })
  }, time)
  await p.waitForTimeout(140)
}
const sample = JSON.parse(readFileSync("public/analysis.json", "utf8"))
let created = false
try {
  await p.addInitScript(() => localStorage.setItem("court-style", "paper"))
  await p.goto("/#example")
  await ui(".movie video").waitFor()
  assert.equal(await ui(".theme").count(), 0)
  assert.equal(
    await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()),
    "#266d31",
  )
  for (const w of [320, 375, 768, 1024, 1440]) await resize(w)
  assert.equal(await ui(".rallies button").count(), sample.report.rallies.filter((r) => r.review?.cue).length)
  await ui("[data-id=all]").click()
  assert.equal(await ui(".rallies button").count(), sample.report.rallies.length)
  await btn("Статистика").click()
  await ui(".mapFrame").waitFor()
  assert.equal(await ui(".mapFrame button").count(), 6)
  for (const w of [360, 820, 1440]) await resize(w)
  await btn("Напарник").click()
  await ui(".mapFrame button:enabled").first().click()
  await btn("Открыть розыгрыш").click()
  await ui(".pickedList").waitFor()
  await ui(".movie .floorZone").waitFor()
  await p.getByLabel("Метки", { exact: true }).uncheck()
  assert.equal(await ui(".movie .floorZone").count(), 0)
  await p.getByLabel("Метки", { exact: true }).check()
  await ui(".movie .floorZone").waitFor()
  await btn("Сбросить выбор").click()
  await ui(".movie .floorZone").waitFor({ state: "detached" })
  console.log("responsive, courts, zone -> rallies OK")
  await ui(".rallies button").first().click()
  const pt = sample.report.shuttle.find(
    (v, i, a) =>
      i &&
      v[0] - a[i - 1][0] < 0.034 &&
      v[0] < sample.report.rallies[0].end &&
      v[0] > sample.report.rallies[0].start + 0.1 &&
      Math.hypot(v[1] - a[i - 1][1], v[2] - a[i - 1][2]) < 0.09,
  )
  assert.ok(pt)
  await seek(pt[0] + 0.003)
  await ui(".overlay polyline").waitFor()
  await snap("hit")
  await p.getByLabel("Метки", { exact: true }).uncheck()
  assert.equal(await ui(".overlay,.foot,.ball").count(), 0)
  await p.getByLabel("Метки", { exact: true }).check()
  await seek(sample.report.rallies[0].end + 0.4)
  assert.equal(await ui(".overlay polyline,.foot,.ball").count(), 0)
  assert.equal(await p.getByLabel("Без пауз").count(), 0)
  await seek(sample.report.rallies[0].end - 0.27)
  await ui(".movie video").evaluate((v) => v.play())
  await p.waitForFunction(() => document.querySelector(".movie video").paused)
  assert.equal(await ui(".rallies button").first().getAttribute("aria-pressed"), "true")
  await ui(".rallies button").nth(1).click()
  await p.waitForFunction((start) => {
    const v = document.querySelector(".movie video")
    return !v.paused && v.currentTime > start + 0.08 && v.currentTime < start + 1.5
  }, sample.report.rallies[1].start)
  await p.getByLabel("Весь матч").check()
  await seek(10)
  await ui(".movie video").evaluate((v) => v.play())
  await p.waitForTimeout(250)
  assert.ok(await ui(".movie video").evaluate((v) => v.currentTime > 10 && v.currentTime < 12))
  console.log("Timed markers, seek, toggle, full playback OK")
  await p.goto("/login/#new")
  const email = randomUUID() + "@example.com",
    password = randomUUID()
  await ui("[name=name]").fill("Проверка")
  await ui("[name=email]").fill(email)
  await ui("[name=password]").fill(password)
  await btn("Создать аккаунт").click()
  await ui(".empty").waitFor()
  created = true
  await snap("empty")
  const chooser = p.waitForEvent("filechooser")
  await ui(".top .upload").click()
  await (await chooser).setFiles("public/doubles.mp4")
  await p.waitForURL(/match\/local/, { timeout: 30000 })
  await resize(390)
  await snap("progress")
  await ui(".rallies button").first().waitFor({ timeout: 240000 })
  assert.equal(await ui(".canvas").count(), 0)
  assert.equal(await ui("dialog").count(), 0)

  // This report was generated by the local worker. Check a measured foot
  // against the authenticated response, independently of public/analysis.json.
  const matchId = new URL(p.url()).searchParams.get("id")
  assert.ok(matchId)
  const detail = await p.request.get("/api/matches/" + encodeURIComponent(matchId))
  assert.ok(detail.ok())
  const { report } = await detail.json()
  const sampleFoot = report.players.find(([t, , , , u, v]) =>
    u !== null && v !== null && report.rallies.some((r) => t > r.start + 0.2 && t < r.end - 0.2),
  )
  assert.ok(sampleFoot, "Missing measured position in uploaded doubles match")
  const [stamp, playerId, , , , depth] = sampleFoot
  await p.getByLabel("Весь матч").check()
  await btn("3D-корт").click()
  await p.waitForFunction(() => document.querySelector(".movie video")?.readyState >= 2)
  await seek(stamp)
  await ui(".nm-live-choice button").nth(playerId).click()
  await ui(".nm-live-number span").waitFor()
  const metres = parseFloat((await ui(".nm-live-number").textContent()).replace(",", "."))
  assert.ok(Math.abs(metres - Math.abs(depth - 0.5) * 13.4) <= 0.050001, "Court distance differs from API")
  await snap("measured-court")
  await btn("Видео").click()
  assert.ok(Math.abs(await ui(".movie video").evaluate((v) => v.currentTime) - stamp) < 0.006)
  // A stats visit must keep the original position and full-match mode.
  await btn("Статистика").click()
  await ui(".ab-root").waitFor()
  await btn("Розыгрыши").click()
  await p.waitForFunction(t => {
    const video = document.querySelector(".movie video")
    return video?.paused && video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - t) < .006
  }, stamp)
  assert.ok(await p.getByLabel("Весь матч").isChecked())
  await p.getByLabel("Весь матч").uncheck()
  console.log("Uploaded match: court and original video match the authenticated API frame")
  await btn("Статистика").click()
  await ui(".mapFrame button:enabled").first().click()
  await btn("Открыть розыгрыш").click()
  await btn("Сбросить выбор").waitFor()
  await btn("Выбрать себя").first().click()
  await ui(".portraits button").first().waitFor()
  assert.equal(await ui(".portraits button").count(), 4)
  for (const player of await ui(".portraits button").all()) {
    const b = await player.boundingBox()
    assert.ok(b.width >= 44 && b.height >= 44)
  }
  await snap("roles")
  await ui(".portraits button").nth(2).click()
  await ui("dialog").waitFor({ state: "hidden" })
  await inspectCourt()
  await ui(".legend").getByText("Партнер", { exact: true }).waitFor()
  await btn("Сбросить выбор").waitFor({ state: "hidden" })
  await btn("Настройки матча").click()
  const detectedPartner = await p.getByLabel("Партнер на кадре").inputValue()
  assert.equal(detectedPartner, "3")
  await p.getByLabel("Партнер на кадре").selectOption("0")
  await ui("dialog input").first().fill("Тестовая игра")
  await btn("Сохранить").click()
  await p.getByRole("heading", { name: "Тестовая игра" }).waitFor()
  await btn("Настройки матча").click()
  assert.equal(await p.getByLabel("Партнер на кадре").inputValue(), "0")
  await btn("Поправить разметку").click()
  await ui(".marker:enabled").first().waitFor({ timeout: 30000 })
  await snap("calibration")
  await btn("Уменьшить кадр").click()
  await btn("Дальше").click()
  await ui(".marker").nth(2).click()
  await btn("Закрыть").click()
  await ui("dialog").waitFor({ state: "hidden" })
  assert.equal(await ui(".workspace [role=alert]").count(), 0)
  // A deliberately wrong manual partner must not generate distances or tips across the net.
  await ui(".pairWarning").waitFor()
  assert.equal(await ui(".distancePanel").count(), 0)
  assert.equal(await ui(".coachAction").count(), 0)
  await btn("Сменить партнера").click()
  await p.getByLabel("Партнер на кадре").selectOption(detectedPartner)
  await btn("Сохранить").click()
  await ui(".pairWarning").waitFor({ state: "hidden" })
  assert.equal(await btn("Советы").count(), 0)
  await btn("Розыгрыши").click()
  await inspectCourt()
  await ui(".distancePanel").waitFor()
  await snap("own")
  for (const w of [320, 375, 820, 1440]) await resize(w)
  await snap("ownwide")
  await allRallies()
  await ui(".rallies button").first().click()
  const editPoint = p.getByLabel("Исправить очко")
  if ((await editPoint.inputValue()) === "true") {
    await editPoint.selectOption("false")
    await p.waitForFunction(() => document.querySelector(".pointEdit select:enabled")?.value === "false")
  }
  await editPoint.selectOption("true")
  await p.waitForFunction(() => document.querySelector(".pointEdit select:enabled")?.value === "true")
  await btn("Счет").click()
  await ui(".scoreSheet .score").first().waitFor()
  await btn("Закрыть").click()
  await ui("dialog").waitFor({ state: "hidden" })
  assert.equal(await ui(".rallies button .rallyResult b").first().innerText(), "1:0")
  await openClips()
  await btn("Изменить").click()
  assert.ok(await p.getByRole("checkbox", { name: "Считать удары по границам отрезка" }).isChecked())
  const original = await ui("dialog input").first().inputValue()
  await p.waitForFunction(() => !document.querySelector(".trimActions button").disabled)
  await btn("Вперед на 0,1 секунды").click()
  await btn("Отсюда").click()
  assert.ok(Math.abs(+(await ui("dialog input").first().inputValue()) - Number(original) - 0.1) < 0.04)
  await resize(320)
  await p.waitForTimeout(300)
  await snap("trim")
  assert.equal(await ui("dialog").evaluate((d) => d.scrollWidth > d.clientWidth), false)
  await resize(1440)
  await ui("dialog input").first().fill("2")
  await ui("dialog input").first().fill(original)
  await ui("dialog input").nth(2).fill("16")
  assert.equal(
    await p.getByRole("checkbox", { name: "Считать удары по границам отрезка" }).isChecked(),
    false,
  )
  await ui("dialog select").nth(1).selectOption("me")
  await btn("Сохранить").click()
  await ui("dialog").waitFor({ state: "hidden" })
  await p.reload()
  await btn("Счет").waitFor()
  await allRallies()
  await p.getByLabel("Фильтр розыгрышей").selectOption({ label: "Моя подача" })
  assert.ok((await ui(".rallies button").count()) >= 1)
  await openClips()
  await btn("Изменить").click()
  assert.equal(await ui("dialog input").nth(2).inputValue(), "16")
  await btn("Закрыть").click()
  await ui("dialog").waitFor({ state: "hidden" })
  await p.getByLabel("Фильтр розыгрышей").selectOption({ label: "Все исходы" })
  await btn("Статистика").click()
  await ui(".mapFrame").waitFor()
  await ui(".phase").first().waitFor()
  await snap("coach")
  await btn("Розыгрыши").click()
  await openClips()
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 30000 }), ui("a[download]").click()])
  assert.equal(await dl.failure(), null)
  assert.match(dl.suggestedFilename(), /^potok-\d+-\d+-\d+\.mp4$/)
  // Capture the system share request without invoking any external application.
  await p.evaluate(() => {
    Object.defineProperties(navigator, {
      canShare: { value: ({ files }) => files?.[0]?.type === "video/mp4", configurable: true },
      share: {
        value: async ({ files }) => {
          const f = files[0]
          window.clipShare = {
            name: f.name,
            type: f.type,
            size: f.size,
            active: navigator.userActivation.isActive,
          }
          throw new DOMException("cancel", "AbortError")
        },
        configurable: true,
      },
    })
  })
  await ui(".movie video").evaluate((v) => v.play())
  await openClips()
  await btn("Поделиться").click()
  assert.equal(await ui(".movie video").evaluate((v) => v.paused), true)
  assert.equal(await btn("Отозвать ссылку").count(), 0)
  await btn("Поделиться MP4").click({ timeout: 30000 })
  const shared = await p.evaluate(() => window.clipShare)
  assert.equal(shared.name, dl.suggestedFilename())
  assert.equal(shared.type, "video/mp4")
  assert.ok(shared.active && shared.size > 512)
  assert.equal(await ui("dialog [role=alert]").count(), 0)
  assert.equal(await btn("Отозвать ссылку").count(), 0)
  await btn("Создать ссылку").click()
  const link = await p.getByLabel("Ссылка на клип").inputValue({ timeout: 30000 })
  assert.equal((await fetch(link, { headers: { Range: "bytes=0-9" } })).status, 206)
  await btn("Закрыть").click()
  p.on("dialog", (d) => d.accept())
  await allRallies()
  const total = await ui(".rallies button").count()
  for (let i = 0; i < total; i++) {
    await openClips()
    await btn("Изменить").click()
    await btn("Удалить отрезок").click()
    await btn("Удалить розыгрыш").click()
    await ui("dialog").waitFor({ state: "hidden" })
  }
  assert.equal(await ui(".rallies button").count(), 0)
  await btn("Отозвать ссылку").click()
  await btn("Отозвать ссылку").waitFor({ state: "hidden" })
  assert.equal((await fetch(link)).status, 404)
  await btn("Добавить розыгрыш").click()
  await ui("dialog input").first().fill("0")
  await ui("dialog input").nth(1).fill("3")
  await btn("Сохранить").click()
  await ui("dialog").waitFor({ state: "hidden" })
  assert.equal(await ui(".rallies button").count(), 1)
  console.log("Real upload, tracking, corrections after reload, clips, share/revoke OK")
  const other = await context.newPage()
  other.setDefaultTimeout(9000)
  await other.goto(p.url())
  await other.locator(".movie video").waitFor()
  await btn("Настройки матча").click()
  await btn("Удалить матч").click()
  await btn("Удалить").click()
  await ui(".empty").waitFor()
  await other.locator(".movie video").waitFor({ state: "detached" })
  await other.getByText("Матч не найден.", { exact: false }).waitFor()
  await other.goto("/app/")
  await other.locator(".empty").waitFor()
  await ui(".top nav a").nth(1).click()
  await ui(".app h1")
    .getByText("Прогресс")
    .or(p.getByRole("heading", { name: "Прогресс" }))
    .first()
    .waitFor()
  await ui(".avatar").first().click()
  await btn("Левша").click()
  await btn("Сохранить").click()
  await p.getByText("Профиль сохранен").waitFor()
  await btn("Выйти").click()
  await other.waitForURL(/login/)
  assert.equal(await other.locator(".workspace").count(), 0)
  await other.close()
  console.log("Deleted match and signed-out player no longer visible in a second tab")
  await ui("[name=email]").fill(email)
  await ui("[name=password]").fill(password)
  await btn("Войти").click()
  await ui(".empty").waitFor()
  await ui(".avatar").click()
  await p.waitForSelector(".profile [aria-pressed=true]")
  assert.equal(await btn("Левша").getAttribute("aria-pressed"), "true")
  await btn("Удалить аккаунт").click()
  await ui("dialog button.danger").click()
  await p.waitForURL(/login/)
  created = false
  assert.deepEqual(errors, [])
  console.log("Progress, profile, login/logout, account deletion OK")
} catch (err) {
  console.error(errors, new URL(p.url()).pathname)
  await snap("err")
  throw err
} finally {
  if (created) await p.request.delete("/api/me")
  await browser.close()
}
