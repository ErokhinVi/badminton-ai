import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"
const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname))
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" })
const p = await browser.newPage({ baseURL, viewport: { width: 360, height: 800 }, reducedMotion: "reduce" })
const errors = []
p.on("pageerror", (err) => errors.push(err.message))
p.setDefaultTimeout(20000)
const btn = (name) => p.getByRole("button", { name, exact: true })
async function verifyPoint() {
  await btn("Счет").click()
  assert.match(await p.locator(".score strong").innerText(), /^1:0$/)
  await p.keyboard.press("Escape")
  await p.locator("dialog").waitFor({ state: "hidden" })
}
let created = false
try {
  const reg = await p.request.post("/api/register", {
    data: { email: randomUUID() + "@example.com", password: randomUUID() },
  })
  assert.ok(reg.ok(), "register " + reg.status())
  created = true
  await p.goto("/app/")
  const input = p.locator('input[type="file"]')
  await p.locator(".empty").waitFor()
  await input.setInputFiles({ name: "пусто.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(0) })
  await p.locator("dialog [role=alert]").waitFor()
  await p.keyboard.press("Escape")
  await p.locator("dialog").waitFor({ state: "hidden" })
  const buffer = execFileSync("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x323d38:s=360x640:r=30:d=6",
    "-c:v",
    "libx264",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
    "pipe:1",
  ])
  await input.setInputFiles({ name: "нераспознаваемый.mp4", mimeType: "video/mp4", buffer })
  await p.waitForURL(/match\/local/, { timeout: 30000 })
  await p.locator(".report").waitFor({ timeout: 240000 })
  assert.equal(
    await p.locator(".canvas,dialog,.foot,.ball,.overlay polyline,.mini,.playerPin,.rallies button").count(),
    0,
  )
  assert.equal(await btn("Выбрать себя").count(), 0)
  await p.waitForFunction(() => document.querySelector(".movie video").readyState >= 2)
  assert.equal(await btn("Выключить звук").count(), 0)
  await p.locator(".movie video").evaluate((v) => v.play())
  await p.waitForFunction(() => document.querySelector(".movie video").currentTime > 0.75)
  await p.locator(".movie video").evaluate((v) => v.pause())
  await btn("Статистика").click()
  assert.equal(await p.locator(".mapFrame").count(), 0)
  await btn("Розыгрыши").click()
  await p.waitForFunction(() => document.querySelector(".movie video").readyState >= 2)
  await p.locator(".movie video").evaluate((v) => (v.currentTime = 1.2))
  await p.waitForFunction(() => !document.querySelector(".movie video").seeking)
  await btn("Добавить розыгрыш").click()
  assert.ok(Math.abs(+(await p.locator("dialog input").first().inputValue()) - 1.2) < 0.05)
  await p.locator("dialog input").nth(1).fill("2")
  await btn("Сохранить").click()
  await p.locator(".rallies button").waitFor()
  await p.getByLabel("Исправить очко").selectOption("true")
  await verifyPoint()
  await btn("Настройки матча").click()
  await btn("Определить корт заново").click()
  await Promise.all([
    p.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/analyze")),
    btn("Найти корт").click(),
  ])
  await p.locator(".app [role=alert]").waitFor({ timeout: 120000 })
  assert.match(await p.locator(".app [role=alert]").innerText(), /Сохранены/)
  await verifyPoint()
  await p.reload()
  await verifyPoint()
  assert.equal(await p.locator(".rallies button").count(), 1)
  assert.equal(await p.locator(".canvas,dialog,.foot,.ball,.overlay polyline,.mini").count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    "Empty file, unrecognized vertical video, no false observations, manual rally, rescan rollback, reload OK",
  )
} finally {
  if (created) assert.ok((await p.request.delete("/api/me")).ok())
  await browser.close()
}
