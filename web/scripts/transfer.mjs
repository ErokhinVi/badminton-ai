import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { chromium, webkit, firefox } from "playwright"

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname))
const engine = process.env.TEST_ENGINE || "chromium"
const browser = await { chromium, webkit, firefox }[engine].launch(
  engine === "chromium" ? { channel: process.env.BROWSER_CHANNEL || "chrome" } : {},
)
const page = await browser.newPage({
  baseURL,
  viewport: { width: 390, height: 844 },
  reducedMotion: "reduce",
})
page.setDefaultTimeout(20000)
const MiB = 2 ** 20
const sample = readFileSync("public/doubles.mp4")
// The optional ISO BMFF free atom pads our real, redistributable demo across four blocks.
const padding = Buffer.alloc(20 * MiB)
padding.writeUInt32BE(padding.length, 0)
padding.write("free", 4)
const file = { name: "тренировка.MOV", mimeType: "video/quicktime", buffer: Buffer.concat([sample, padding]) }
const choose = () => page.locator('input[type="file"]').setInputFiles(file)
const uploads = async () => await (await page.request.get("/api/uploads")).json()
const errors = []
page.on("pageerror", (err) => errors.push(err.message))
let created = false
try {
  const reg = await page.request.post("/api/register", {
    data: { email: randomUUID() + "@example.com", password: randomUUID() },
  })
  assert.ok(reg.ok(), "register " + reg.status())
  created = true
  await page.goto("/app/")
  await page.locator(".empty").waitFor()
  const attempts = []
  let interrupt = true,
    lostPut = true,
    lostFinish = true
  await page.route("**/api/uploads/**", async (route) => {
    const req = route.request()
    if (req.method() === "PUT") {
      const offset = Number(new URL(req.url()).searchParams.get("offset"))
      attempts.push(offset)
      if (interrupt && offset > 0) return route.abort("connectionreset")
      if (!interrupt && offset === 16 * MiB && lostPut) {
        lostPut = false
        const res = await route.fetch()
        assert.equal(res.status(), 200)
        return route.abort("connectionreset")
      }
    }
    if (req.url().endsWith("/finish") && lostFinish) {
      lostFinish = false
      const res = await route.fetch()
      assert.equal(res.status(), 200)
      return route.abort("connectionreset")
    }
    return route.continue()
  })
  const interrupted = () => page.getByText("Восстанавливаем связь", { exact: true }).waitFor()
  await choose()
  await interrupted()
  assert.equal((await uploads())[0].offset, 8 * MiB)
  await page.getByRole("button", { name: "Отменить", exact: true }).click()
  await page.locator("dialog").waitFor({ state: "hidden" })
  assert.equal((await uploads()).length, 0)
  await choose()
  await interrupted()
  await page.reload()
  await page.locator(".resume").waitFor()
  assert.equal((await uploads())[0].offset, 8 * MiB)
  interrupt = false
  attempts.length = 0
  await page.evaluate(() => localStorage.clear())
  const fileChooser = page.waitForEvent("filechooser")
  await page.locator(".resume .inline").click()
  await (await fileChooser).setFiles(file)
  await page.waitForURL(/match\/local/, { timeout: 60000 })
  assert.deepEqual(
    attempts.map((n) => n / MiB),
    [8, 16, 24],
  )
  assert.equal(lostPut, false)
  assert.equal(lostFinish, false)
  assert.equal((await uploads()).length, 0)
  assert.equal((await (await page.request.get("/api/matches")).json()).length, 1)
  await page.locator(".report, .work").first().waitFor()
  const originalURL = page.url()
  await page.goto("/app/")
  await page.locator(".matchCard").first().waitFor()
  attempts.length = 0
  await page.evaluate(() => localStorage.clear())
  await choose()
  await page.waitForURL(/match\/local/, { timeout: 60000 })
  await page.locator(".report, .work").first().waitFor()
  assert.equal(page.url(), originalURL)
  assert.equal(attempts.length, 0)
  assert.equal((await (await page.request.get("/api/matches")).json()).length, 1)
  await page.goto("/app/")
  await page.locator(".matchCard").first().waitFor()
  const changed = Buffer.from(file.buffer)
  // Same size and all three samples, different data in the padding.
  changed[changed.length - 3 * MiB] ^= 1
  await page.locator('input[type="file"]').setInputFiles({ ...file, buffer: changed })
  await page.waitForURL(/match\/local/, { timeout: 60000 })
  assert.notEqual(page.url(), originalURL)
  assert.deepEqual(
    attempts.map((n) => n / MiB),
    [0, 8, 16, 24],
  )
  assert.equal((await (await page.request.get("/api/matches")).json()).length, 2)
  assert.deepEqual(errors, [])
  console.log(
    engine,
    "Cancel, reload, resume without storage, dropped PUT and finish, verified duplicate and distinct file OK",
  )
} finally {
  if (created) assert.ok((await page.request.delete("/api/me")).ok())
  await browser.close()
}
