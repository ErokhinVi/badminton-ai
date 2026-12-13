// Opt-in local acceptance run against real videos. Never print account credentials,
// file names or playable URLs. No input or report is written to the source tree.
import { randomUUID } from "node:crypto"
import { resolve } from "node:path"
import { statSync } from "node:fs"
import assert from "node:assert/strict"
import { chromium } from "playwright"
import ts from "typescript"
import { readFileSync } from "node:fs"
const geometry = ts.transpileModule(readFileSync("src/data/geometry.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText
const { zonePolygon } = await import(
  "data:text/javascript;base64," + Buffer.from(geometry).toString("base64")
)
function checkFloor(report) {
  const camera = new Map(report.projections.map((p) => [p[0], p]))
  const count = Array(12).fill(0)
  for (const [t, , x, y, u, v] of report.players) {
    if (u === null || v === null) continue
    const index = Math.min(1, Math.floor(u * 2)) + 2 * Math.min(5, Math.floor(v * 6))
    const outline = zonePolygon(camera.get(t), index)
    assert.ok(outline.length >= 3, "Missing visible zone " + index + " at " + t)
    for (let k = 0; k < outline.length; k++) {
      const [a, b] = outline[k],
        [c, d] = outline[(k + 1) % outline.length]
      assert.ok(
        (c - a) * (y - b) - (d - b) * (x - a) >= -0.00035 * Math.hypot(c - a, d - b),
        "Marker outside projected zone " + index + " at " + t,
      )
    }
    count[index]++
  }
  return count
}

const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:4173"
assert.ok(["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname))
const files = process.argv.slice(2).map((p) => resolve(p))
assert.ok(files.length, "Pass local paths to one or more matches")
for (const file of files) assert.ok(statSync(file).isFile())
const expected = Number(process.env.EXPECT_PLAYERS || 4)
assert.ok([2, 4].includes(expected))
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "chrome" })
const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true })
const errors = []
page.on("pageerror", (e) => errors.push(e.message))
const account = { email: randomUUID() + "@example.com", password: randomUUID() }
let created = false
const request = { maxRetries: 5, headers: { Connection: "close" } }
async function get(path) {
  const res = await page.request.get(path, request)
  assert.ok(res.ok(), "API status " + res.status())
  return res.json()
}
try {
  const signup = await page.request.post("/api/register", { data: account })
  assert.ok(signup.ok(), "register returned " + signup.status())
  created = true
  for (const [index, file] of files.entries()) {
    const started = Date.now()
    const elapsed = () => Math.round((Date.now() - started) / 1000)
    await page.goto("/app/")
    await page.locator(".app.limit.stack").waitFor()
    const chooser = page.waitForEvent("filechooser")
    await page.locator(".top .upload").click()
    await (await chooser).setFiles(file)
    await page.waitForURL(/match\/local/, { timeout: 30 * 60 * 1000 })
    const id = new URL(page.url()).searchParams.get("id")
    assert.ok(id)
    await page.locator(".work,.report").first().waitFor()
    assert.equal(await page.locator("dialog,.canvas").count(), 0)
    let last = ""
    for (;;) {
      const game = (await get("/api/matches")).find((g) => g.id === id)
      assert.ok(game)
      const title = [game.status, game.stage, Math.trunc(game.progress * 10) * 10].join(" ")
      if (title !== last) {
        console.log(index + 1, elapsed() + "s", title + "%")
        last = title
      }
      assert.notEqual(game.status, "error")
      assert.notEqual(game.status, "draft")
      if (game.status === "ready") break
      assert.ok(elapsed() < 8 * 3600, "Processing took over 8 hours")
      await page.waitForTimeout(5000)
    }
    await page.locator(".rallies button").first().waitFor({ timeout: 30000 })
    const m = await get("/api/matches/" + id)
    assert.equal(m.config.automatic, true)
    assert.equal(m.config.me, null)
    assert.equal(m.config.players.length, expected)
    assert.equal(m.config.corners.length, 4)
    assert.equal(await page.locator("dialog,.canvas").count(), 0)
    const { players, rallies, shuttle, events, projections } = m.report
    assert.ok(projections?.length)
    assert.ok(rallies.length && players.length && shuttle.length)
    let end = 0
    for (const r of rallies) {
      assert.ok(end <= r.start && r.start < r.end && r.end <= m.duration + 0.01)
      assert.equal(r.win, null)
      end = r.end
    }
    for (const series of [players, shuttle, events, projections]) {
      assert.ok(series.every(([t], i) => t >= 0 && (!i || t >= series[i - 1][0]) && t <= m.duration + 0.01))
    }
    const camera = new Map(projections.map(([t, ...matrix]) => [t, matrix]))
    assert.equal(camera.size, projections.length)
    for (const [t, , x, y, u, v] of players) {
      if (u === null || v === null) continue
      assert.ok(camera.has(t), "Missing registration at " + t)
      const [a, b, c, d, e, f, g, h] = camera.get(t)
      const w = 1 + g * u + h * v
      assert.ok(
        Math.hypot((a * u + b * v + c) / w - x, (d * u + e * v + f) / w - y) < 0.00035,
        "Court projection drift at " + t,
      )
    }
    checkFloor(m.report)
    const ids = new Set(players.filter((row) => row[4] !== null).map((row) => row[1]))
    assert.equal(ids.size, expected)
    assert.ok(
      players.every(
        ([, id, x, y, u, v]) =>
          id >= 0 &&
          id < expected &&
          [x, y].every((p) => p >= 0 && p <= 1) &&
          ((u === null && v === null) || [u, v].every((p) => p !== null && p >= 0 && p <= 1)),
      ),
    )
    await page.waitForFunction(() => document.querySelector(".movie video")?.readyState >= 2)
    if (m.report.viewports?.length) {
      const [start, stop] = m.report.viewports[0]
      await page.locator(".movie video").evaluate(
        (v, t) => {
          v.currentTime = t
        },
        (start + stop) / 2,
      )
      await page.locator(".movie.letterbox").waitFor()
      for (const [width, height] of [
        [740, 360],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height })
        const [expectedWidth, actualWidth] = await page.locator(".movie").evaluate((movie) => {
          const v = movie.querySelector("video")
          const { width, height } = v.getBoundingClientRect()
          return [
            Math.max(width, (height * v.videoWidth) / v.videoHeight),
            movie.querySelector(".observations").getBoundingClientRect().width,
          ]
        })
        assert.ok(Math.abs(expectedWidth - actualWidth) < 1)
      }
    }
    await page.getByRole("button", { name: "Статистика", exact: true }).click()
    const zone = page.locator(".map button:enabled").first()
    await zone.click()
    await page.locator(".notice").waitFor()
    await page.locator(".movie .foot").first().waitFor()
    const activeZone = page.locator(".coordinates .mini rect[stroke]")
    await activeZone.waitFor()
    await page.locator(".movie .floorZone").waitFor()
    if ((await page.locator(".rallies button").count()) > 1) {
      await page.getByRole("button", { name: "Следующий розыгрыш" }).click()
      await page.waitForFunction(() => !document.querySelector(".movie video").seeking)
      await activeZone.waitFor()
      await page.locator(".movie .floorZone").waitFor()
      await page.locator(".movie .foot").first().waitFor()
    }
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
      false,
    )
    console.log("Automatic report", index + 1, {
      seconds: Math.round(m.duration),
      elapsed: elapsed(),
      players: ids.size,
      rallies: rallies.length,
      points: shuttle.length,
      contacts: events.length,
    })
  }
  assert.deepEqual(errors, [])
} finally {
  try {
    if (created)
      assert.ok((await page.request.delete("/api/me", request)).ok(), "Temporary account cleanup failed")
  } finally {
    await browser.close()
  }
}
