import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { setImmediate as drain } from "node:timers/promises"
import sharp from "sharp"
import ts from "typescript"

const path = new URL("../src/components/cover/frame-cache.ts", import.meta.url)
const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
})
const moduleURL = "data:text/javascript;base64," + Buffer.from(outputText).toString("base64")
const { FrameCache, unpackWebP } = await import(moduleURL)

// Minimal RIFF structure for transport tests. The last two bytes identify a fake bitmap.
function chunk(type, length) {
  const b = Buffer.alloc(8 + length + (length % 2))
  b.write(type)
  b.writeUInt32LE(length, 4)
  return b
}

function frame(id, type = "VP8 ") {
  const payload = type === "VP8X" ? [chunk(type, 10), chunk("ALPH", 7), chunk("VP8 ", 12)] : [chunk(type, 12)]
  const b = Buffer.concat([Buffer.from("RIFF0000WEBP"), ...payload])
  b.writeUInt32LE(b.length - 8, 4)
  b.writeUInt16LE(id, b.length - 2)
  return b
}
const bytes = (b) => new Uint8Array(b).buffer
const marker = async (blob) => new DataView(await blob.arrayBuffer()).getUint16(blob.size - 2, true)

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

function replace(t, object, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(object, name)
  Object.defineProperty(object, name, { value, configurable: true, writable: true })
  t.after(() => {
    if (descriptor) Object.defineProperty(object, name, descriptor)
    else delete object[name]
  })
}

function setup(t, overrides = {}, { slowFetch, slowDecode, bitmapError } = {}) {
  const requests = []
  const decodes = []
  const created = []
  const stats = { ready: 0, peakRequests: 0, peakDecodes: 0 }
  const opts = {
    count: 53,
    packSize: 8,
    capacity: 8,
    packUrl: (part) => "/cover/" + part + ".bin",
    onReady: () => { stats.ready++ },
    ...overrides,
  }
  function body(part, offset = 0) {
    const start = part === "low" ? 0 : part * opts.packSize
    const end = part === "low" ? opts.count : Math.min(start + opts.packSize, opts.count)
    const frames = []
    for (let i = start; i < end; i += part === "low" ? opts.preview.step : 1) {
      frames.push(frame(offset + i + (part === "low" ? 1000 : 0)))
    }
    return Buffer.concat(frames)
  }
  // Fetch and both decoders are controlled here. No network, file caches or real timers.
  replace(t, globalThis, "location", new URL("https://potok.example/demo/"))
  replace(t, globalThis, "fetch", async (url, init) => {
    const part = new URL(url).pathname.split("/").pop().split(".")[0].replace(/^(?:m|camera-)(?=\d+$)/, "")
    const job = { ...deferred(), url, init, part: part === "low" ? part : Number(part) }
    job.respond = (offset) => job.resolve(new Response(body(job.part, offset)))
    requests.push(job)
    const active = requests.filter((r) => !r.done && !r.init.signal.aborted).length
    stats.peakRequests = Math.max(stats.peakRequests, active)
    if (!slowFetch) job.respond()
    return job.promise.finally(() => { job.done = true })
  })
  let decoding = 0
  replace(t, globalThis, "createImageBitmap", async (blob) => {
    stats.peakDecodes = Math.max(stats.peakDecodes, ++decoding)
    const job = { ...deferred(), id: await marker(blob) }
    decodes.push(job)
    if (!slowDecode) job.resolve()
    try {
      await job.promise
      if (bitmapError) throw Error("WebP bitmap unsupported")
      const image = { id: job.id, width: 848, height: 478, closed: 0, close() { this.closed++ } }
      created.push(image)
      return image
    } finally {
      decoding--
      job.done = true
    }
  })
  replace(t, globalThis, "Image", undefined)
  const cache = new FrameCache(opts)
  t.after(() => {
    cache.dispose()
    assert.ok(created.every((i) => i.closed === 1), "each owned bitmap must be closed exactly once")
    assert.ok(stats.peakRequests <= 3, "at most three non-aborted fetches")
    assert.ok(stats.peakDecodes <= 2, "at most two bitmap decodes")
  })
  return { cache, requests, decodes, created, body, stats }
}

for (const color of ["green", "blue"]) {
  const prefix = color === "blue" ? "camera-blue-" : "camera-"
  for (const resolution of [528, 960]) {
    test(color + " guide has antialiased silhouettes through all 49 exposures at " + resolution + " px", async () => {
      const lens = new URL("../public/cover/f2/", import.meta.url)
      const file = (name) => readFileSync(new URL(prefix + (resolution === 528 ? "1x-" : "") + name, lens))
      const images = [file("end.webp")]
      for (const [part, count] of [16, 16, 15].entries()) {
        const packet = file(part + ".bin")
        for (const blob of unpackWebP(bytes(packet), count)) images.push(Buffer.from(await blob.arrayBuffer()))
      }
      images.push(file("side.webp"))
      assert.equal(images.length, 49)
      for (const [i, image] of images.entries()) {
        const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        const { width, height } = info
        assert.equal(width * 9, height * 16)
        const still = i === 0 || i === 48
        assert.equal(width, still && resolution === 960 ? 1440 : resolution)
        const alpha = (x, y) => data[(width * y + x) * 4 + 3]
        for (let x = 0; x < width; x += 8) assert.equal(alpha(x, 0) + alpha(x, height - 1), 0)
        for (let y = 0; y < height; y += 8) assert.equal(alpha(0, y) + alpha(width - 1, y), 0)
        assert.equal(alpha(width >> 1, height >> 1), 255, "missing court in frame " + i)
        // Sample the top of the silhouette, excluding the shadow under the
        // slab. A low-resolution binary cutout has no fractional coverage.
        let columns = 0, smooth = 0
        for (let x = 0; x < width; x++) {
          let y = 0
          while (y < height && alpha(x, y) < 8) y++
          if (y === height) continue
          columns++
          if (alpha(x, y) < 248) smooth++
        }
        assert.ok(columns > .82 * width, "court cropped or too small in frame " + i)
        assert.ok(smooth > .45 * columns, "stepped mask in frame " + i)
      }
      assert.notDeepEqual(images[0], images.at(-1))
    })
  }

  test(color + " temporary views match both camera ends and stay below four kilobytes", async () => {
    const { views } = await import(filmURL("framing"))
    const previews = views[color].map(url => Buffer.from(url.split(",")[1], "base64"))
    assert.equal(previews.length, 2)
    assert.ok(previews[0].length + previews[1].length < 4096)
    const background = color === "blue" ? "#173dbe" : "#eef0e6"
    const card = image => sharp(image).flatten({ background }).resize(112, 63).raw().toBuffer()
    for (const [i, name] of ["end", "side"].entries()) {
      const source = new URL("../public/cover/f2/" + prefix + name + ".webp", import.meta.url)
      const retina = new URL("../public/cover/f2/" + prefix + "2x-" + name + ".webp", import.meta.url)
      const { width, height, hasAlpha } = await sharp(readFileSync(retina)).metadata()
      assert.deepEqual([width, height, hasAlpha], [960, 540, true])
      const actual = await card(previews[i])
      const full = await card(readFileSync(source))
      const mean = actual.reduce((sum, value, j) => sum + Math.abs(value - full[j]), 0) / actual.length
      assert.ok(mean < 4, name + " framing changed by " + mean)
    }
  })
}

test("a requested camera packet is buffered once without decoding, including the short last packet", async t => {
  const { cache, requests, decodes } = setup(t, { count: 47, packSize: 16, capacity: 3 }, { slowFetch: true })
  cache.prime(46)
  assert.equal(requests.length, 0)
  cache.start()
  const done = cache.prime(46)
  cache.prime(32)
  cache.prime(-1)
  cache.prime(47)
  assert.deepEqual(requests.map(r => r.part), [2])
  requests[0].respond()
  await done
  assert.equal(decodes.length, 0)
  cache.read(46, -60)
  await drain()
  assert.equal(cache.read(46, -60).image.id, 46)
  assert.equal(requests.length, 1)
})

test("explicit camera priming respects the transfer bound and cancellation", async t => {
  const { cache, requests, decodes } = setup(t, { count: 47, packSize: 12, capacity: 3 }, { slowFetch: true })
  cache.start()
  const pending = [0, 12, 24, 36].map(index => cache.prime(index))
  assert.deepEqual(requests.map(r => r.part), [0, 1, 2])
  cache.dispose()
  assert.ok(requests.every(r => r.init.signal.aborted))
  for (const request of requests) request.respond()
  await Promise.all(pending)
  assert.equal(decodes.length, 0)
})

test("priming without an index keeps requesting only the low timeline", async t => {
  const { cache, requests, decodes } = setup(t, {
    count: 47, packSize: 16, capacity: 3, preview: { url: "/cover/low.bin", step: 4 },
  })
  cache.start()
  await cache.prime()
  cache.prime()
  assert.deepEqual(requests.map(r => r.part), ["low"])
  assert.equal(decodes.length, 0)
})

test("unpacks the exact number of mixed WebPs in file order, honoring odd chunk padding", async () => {
  const items = [frame(3, "VP8L"), frame(9, "VP8X"), frame(2)]
  const blobs = unpackWebP(bytes(Buffer.concat(items)), 3)
  assert.deepEqual(await Promise.all(blobs.map(marker)), [3, 9, 2])
  for (const [i, blob] of blobs.entries()) {
    assert.equal(blob.type, "image/webp")
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), items[i])
  }
})

test("real opaque, transparent and lossless WebP frames preserve their pixels in a pack", async () => {
  const opaque = sharp({ create: { width: 12, height: 8, channels: 3, background: "#173dbe" } })
  const transparent = sharp({ create: { width: 8, height: 9, channels: 4, background: "#c6ff8c80" } })
  const original = [
    await opaque.webp({ quality: 72 }).toBuffer(),
    await transparent.webp({ quality: 80 }).toBuffer(),
    await opaque.webp({ lossless: true }).toBuffer(),
  ]
  const blobs = unpackWebP(bytes(Buffer.concat(original)), original.length)
  for (const [i, blob] of blobs.entries()) {
    const expected = await sharp(original[i]).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const actual = await sharp(await blob.arrayBuffer()).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual(actual, expected)
  }
})

test("rejects malformed, truncated and oversized headers, shifted members and trailing bytes", () => {
  const pair = Buffer.concat([frame(0), frame(1)])
  for (const bad of [0, -1, 1, 2.5, 3, NaN, Infinity]) assert.throws(() => unpackWebP(bytes(pair), bad))
  for (let i = 0; i < pair.length; i++) assert.throws(() => unpackWebP(bytes(pair.subarray(0, i)), 2))
  const malformed = [
    [0, 0], [8, 0], [12, 0], [4, 0xffffffff], [4, 0], [4, 56], [16, 0],
    [16, 0xfffffffe], [16, 3], [32, 0], [36, 0xfffffffe], [40, 0], [44, 0], [48, 65535],
  ]
  for (const [pos, value] of malformed) {
    const bad = Buffer.from(pair)
    bad.writeUInt32LE(value, pos)
    assert.throws(() => unpackWebP(bytes(bad), 2))
  }
  assert.throws(() => unpackWebP(bytes(Buffer.concat([pair, Buffer.alloc(1)])), 2))
  assert.throws(() => unpackWebP(bytes(Buffer.from("<html>error</html>")), 1))
})

test("validates dimensions and ignores invalid input before starting work", async (t) => {
  for (const options of [
    { count: 0 }, { packSize: 0 }, { capacity: 0 }, { count: 3.1 },
    { preview: { step: 0 } }, { preview: { step: 1, capacity: -2 } },
  ]) {
    assert.throws(() => new FrameCache({ count: 1, packSize: 1, capacity: 1, ...options }), RangeError)
  }
  const { cache, requests } = setup(t, { count: 3 })
  cache.start()
  assert.equal(cache.read(Infinity), null)
  assert.equal(cache.read(NaN), null)
  assert.equal(requests.length, 0)
  cache.read(-20.1, NaN)
  await drain()
  assert.equal(cache.read(-1).index, 0)
  assert.equal(cache.read(1.7).index, 2)
  assert.equal(cache.read(300).index, 2)
})

test("a lens change releases decoded surfaces but keeps the compressed reverse path", async (t) => {
  const { cache, requests, created } = setup(t, { pinLast: true, count: 16 })
  cache.start()
  cache.read(0)
  await drain()
  const exposed = cache.read(0)
  assert.equal(exposed.image.id, 0)
  cache.trim()
  assert.ok(created.every(image => image.closed === 1))
  assert.equal(requests.length, 1)
  cache.start()
  assert.equal(cache.read(0), null)
  await drain()
  const restored = cache.read(0)
  assert.equal(restored.image.id, exposed.image.id)
  assert.notEqual(restored.image, exposed.image)
  assert.equal(requests.length, 1)
})

test("needs an explicit start and demand, reuses the hot window and releases on reset or dispose", async (t) => {
  const { cache, requests, decodes, stats, created } = setup(t)
  cache.read(0)
  assert.equal(requests.length, 0)
  cache.start()
  cache.start()
  await drain()
  assert.deepEqual(requests.map((r) => r.part), [0])
  assert.equal(decodes.length, 8)
  assert.equal(stats.ready, 1)
  const hot = cache.read(0)
  cache.pause()
  assert.equal(cache.read(0), hot)
  cache.read(52)
  await drain()
  assert.equal(requests.length, 1)
  cache.start()
  await drain()
  assert.equal(cache.read(52).image.id, 52)
  assert.equal(created.filter((i) => !i.closed).length, 8)
  cache.reset()
  assert.ok(created.every((i) => i.closed))
  const n = requests.length
  assert.equal(cache.read(50), null)
  assert.equal(requests.length, n)
  cache.start()
  await drain()
  assert.equal(cache.read(50).image.id, 50)
  cache.dispose()
  cache.start()
  assert.equal(cache.read(50), null)
  assert.ok(created.every((i) => i.closed === 1))
})

test("prefetch downloads whole packs once, warming only the decode window", async (t) => {
  const { cache, requests, decodes, stats } = setup(t, { prefetch: true })
  cache.start()
  cache.read(27)
  await drain()
  assert.equal(requests[0].part, 3)
  assert.deepEqual(requests.map((r) => r.part).sort(), [0, 1, 2, 3, 4, 5, 6])
  assert.equal(decodes.length, 8)
  assert.equal(stats.peakRequests, 3)
  assert.equal(stats.peakDecodes, 2)
  for (const { init } of requests) {
    assert.equal(init.mode, "same-origin")
    assert.equal(init.redirect, "error")
    assert.equal(new Headers(init.headers).has("Range"), false)
  }
  cache.read(52)
  await drain()
  assert.equal(requests.length, 7)
  assert.equal(cache.read(52).image.id, 52)
})

test("a sudden seek preempts the least urgent request while preserving the preview", async (t) => {
  const { cache, requests } = setup(t, {
    prefetch: true, preview: { url: "/cover/low.bin", step: 6 },
  }, { slowFetch: true })
  cache.start()
  cache.read(0)
  assert.deepEqual(requests.map((r) => r.part), [0, "low", 1])
  cache.read(52, 420)
  const top = requests.at(-1)
  assert.equal(top.part, 6)
  assert.equal(requests.filter((r) => r.init.signal.aborted).length, 1)
  assert.equal(requests[1].init.signal.aborted, false)
  requests[1].respond()
  await drain()
  const low = cache.read(52)
  assert.deepEqual([low.index, low.preview, low.image.id], [48, true, 1048])
  top.respond()
  await drain()
  const full = cache.read(52)
  assert.deepEqual([full.index, full.preview, full.image.id], [52, false, 52])
  cache.pause()
  assert.ok(requests.every((r) => r.done || r.init.signal.aborted))
})

test("a seek within all previously requested packs still takes priority", async (t) => {
  const { cache, requests } = setup(t, { packSize: 1, count: 9 }, { slowFetch: true })
  cache.start()
  cache.read(0)
  assert.deepEqual(requests.map((r) => r.part), [0, 1, 2])
  cache.read(3)
  assert.equal(requests.at(-1).part, 3)
  assert.equal(requests[0].init.signal.aborted, true)
  requests.at(-1).respond()
  await drain()
  assert.equal(cache.read(3).image.id, 3)
})

test("last partial interval can start from the nearest low frame going backwards", async (t) => {
  const { cache, requests } = setup(t, {
    count: 23, preview: { url: "/cover/low.bin", step: 6, capacity: 2 },
  }, { slowFetch: true })
  cache.start()
  cache.read(22, -80)
  requests.find((r) => r.part === "low").respond()
  await drain()
  assert.equal(cache.read(22, -80).image.id, 1018)
  requests.find((r) => r.part === 2).respond()
  await drain()
  assert.equal(cache.read(22).image.id, 22)
})

test("velocity predicts several frames ahead but cannot display the prediction early", async (t) => {
  const { cache, decodes, stats } = setup(t, { count: 48, packSize: 48 }, { slowDecode: true })
  cache.start()
  cache.read(17, 300)
  await drain()
  assert.deepEqual(decodes.map((d) => d.id), [17, 22])
  decodes[1].resolve()
  await drain()
  assert.equal(cache.read(17, 300), null)
  assert.equal(stats.ready, 0)
  decodes[0].resolve()
  await drain()
  assert.equal(cache.read(17, 300).image.id, 17)
  assert.equal(cache.read(22, 300).image.id, 22)
  cache.read(44, 300)
  for (const job of decodes) job.resolve()
  await drain()
  assert.deepEqual(decodes.slice(-2).map((d) => d.id), [44, 45])
  cache.read(29, -180)
  for (const job of decodes) job.resolve()
  await drain()
  assert.deepEqual(decodes.slice(-2).map((d) => d.id), [29, 26])
})

test("a late lagging preview cannot rewind an already drawn stroke or downgrade detail", async (t) => {
  const { cache, requests } = setup(t, {
    count: 30, capacity: 2, packSize: 2, preview: { url: "/cover/low.bin", step: 6, capacity: 4 },
  }, { slowFetch: true })
  cache.start()
  cache.read(9)
  requests.find((r) => r.part === 4).respond()
  await drain()
  assert.equal(cache.read(9).image.id, 9)
  cache.read(11)
  requests.find((r) => r.part === "low").respond()
  await drain()
  assert.equal(cache.read(11), null)
  cache.read(12)
  assert.equal(cache.read(12).image.id, 1012)
  requests.find((r) => r.part === 6).respond()
  await drain()
  assert.equal(cache.read(12).image.id, 12)
  cache.read(16)
  await drain()
  assert.equal(cache.read(16), null)
})

test("a late response body cannot overwrite the next generation using the same pack key", async (t) => {
  const { cache, requests, body, stats } = setup(t, { count: 5 }, { slowFetch: true })
  const old = deferred()
  cache.start()
  cache.read(0)
  requests[0].resolve({ status: 200, headers: new Headers(), arrayBuffer: () => old.promise })
  await drain()
  cache.reset()
  cache.read(4)
  cache.start()
  assert.equal(requests[0].init.signal.aborted, true)
  old.resolve(bytes(body(0, 500)))
  await drain()
  assert.equal(stats.ready, 0)
  assert.equal(requests.length, 2)
  requests[1].respond()
  await drain()
  assert.equal(cache.read(4).image.id, 4)
})

test("decode limits survive pause/resume, reset, disposal and out-of-order settlement", async (t) => {
  const { cache, decodes, created, stats } = setup(t, { count: 8 }, { slowDecode: true })
  cache.start()
  cache.read(0)
  await drain()
  cache.pause()
  cache.start()
  cache.read(6)
  cache.reset()
  cache.start()
  cache.read(7)
  await drain()
  assert.equal(decodes.length, 2)
  decodes[1].resolve()
  await drain()
  assert.equal(created[0].closed, 1)
  assert.equal(decodes[2].id, 7)
  decodes[2].resolve()
  await drain()
  assert.equal(cache.read(7).image.id, 7)
  assert.equal(stats.ready, 1)
  cache.dispose()
  decodes.forEach((job) => job.resolve())
  await drain()
  assert.equal(stats.ready, 1)
  assert.ok(created.every((i) => i.closed === 1))
})

test("failed or invalid responses have bounded retries, no callbacks or partial decodes", async (t) => {
  const { cache, requests, decodes, stats } = setup(t, { count: 2 }, { slowFetch: true })
  for (const response of [
    () => new Response(null, { status: 404 }),
    () => new Response(frame(0), { status: 206 }),
    () => new Response(frame(0)),
    () => new Response("html"),
    () => new Response(frame(0), { headers: { "content-length": 2 ** 32 } }),
    () => Promise.reject(Error("offline")),
  ]) {
    const before = requests.length
    cache.start()
    cache.read(0)
    requests.at(-1).resolve(response())
    await drain()
    requests.at(-1).resolve(response())
    await drain()
    cache.read(1)
    assert.equal(requests.length, before + 2)
    assert.equal(cache.read(0), null)
    cache.reset()
  }
  assert.equal(decodes.length, 0)
  assert.equal(stats.ready, 0)
})

test("retired frames keep the cached timeline and probe only a settled target", async (t) => {
  const { cache, requests } = setup(t, {
    count: 48, packSize: 4, capacity: 3, preview: { url: "/cover/low.bin", step: 4 },
  }, { slowFetch: true })
  cache.start()
  cache.read(0)
  requests.find(r => r.part === "low").respond()
  requests.find(r => r.part === 0).respond()
  await drain()
  assert.equal(cache.read(0).image.id, 0)
  cache.read(8)
  for (const request of requests) if (!request.done) request.resolve(new Response(null, { status: 404 }))
  await drain()
  const afterLoss = requests.length
  cache.prioritizeMotion(true)
  cache.warm(47)
  cache.read(28)
  cache.read(40)
  await drain()
  assert.equal(requests.length, afterLoss)
  assert.equal(cache.read(40).image.id, 1040)
  cache.prioritizeMotion(false)
  assert.equal(requests.length, afterLoss + 1)
  assert.equal(requests.at(-1).part, 10)
  requests.at(-1).resolve(new Response(null, { status: 410 }))
  await drain()
  cache.read(40)
  assert.equal(requests.length, afterLoss + 1)
  cache.read(0)
  await drain()
  assert.equal(cache.read(0).image.id, 0)
  assert.equal(requests.length, afterLoss + 1)
  cache.read(20)
  requests.at(-1).respond()
  await drain()
  assert.equal(cache.read(20).image.id, 20)
  assert.ok(requests.length > afterLoss + 2, "a live detail pack permits warming again")
})

test("a missing preview still allows available high resolution frames", async (t) => {
  const { cache, requests } = setup(t, {
    count: 20, packSize: 4, preview: { url: "/cover/low.bin", step: 4 },
  }, { slowFetch: true })
  cache.start()
  cache.prioritizeMotion(true)
  cache.read(4)
  assert.deepEqual(requests.map(r => r.part), ["low"])
  requests[0].resolve(new Response(null, { status: 404 }))
  await drain()
  requests.find(r => r.part === 1).respond()
  await drain()
  assert.equal(cache.read(4).image.id, 4)
  assert.equal(requests.filter(r => r.part === "low").length, 1)
})

test("switching to data saver stops only downloads and resumes from current demand", async t => {
  const connection = Object.assign(new EventTarget(), { saveData: false, effectiveType: "4g" })
  replace(t, globalThis, "navigator", { connection })
  const { cache, requests } = setup(t, {
    count: 40, packSize: 4, capacity: 1, preview: { url: "/cover/low.bin", step: 4, capacity: 1 },
  }, { slowFetch: true })
  cache.start()
  cache.read(0)
  requests.find(r => r.part === "low").respond()
  requests.find(r => r.part === 0).respond()
  await drain()
  assert.equal(cache.read(0).image.id, 0)
  cache.read(8)
  const interrupted = requests.at(-1)
  connection.saveData = true
  connection.dispatchEvent(new Event("change"))
  assert.ok(interrupted.init.signal.aborted)
  cache.read(20)
  await drain()
  assert.equal(cache.read(20).image.id, 1020)
  assert.equal(requests.at(-1), interrupted)
  connection.saveData = false
  connection.effectiveType = "slow-2g"
  connection.dispatchEvent(new Event("change"))
  assert.equal(requests.at(-1), interrupted)
  connection.effectiveType = "4g"
  connection.dispatchEvent(new Event("change"))
  assert.equal(requests.at(-1).part, 5)
  requests.at(-1).respond()
  await drain()
  assert.equal(cache.read(20).image.id, 20)
  assert.equal(requests.filter(r => r.part === "low").length, 1)
})

test("a camera activated on a metered connection stays idle after disposal", async t => {
  const connection = Object.assign(new EventTarget(), { effectiveType: "2g" })
  replace(t, globalThis, "navigator", { connection })
  const { cache, requests } = setup(t, { count: 8, capacity: 1 })
  cache.start()
  cache.read(4)
  cache.prime(3)
  await drain()
  assert.equal(requests.length, 0)
  cache.dispose()
  connection.effectiveType = "4g"
  connection.dispatchEvent(new Event("change"))
  assert.equal(requests.length, 0)
})

test("a real disconnect parks transfers but preserves cached frames and resumes only current demand", async t => {
  const events = new EventTarget()
  const network = { onLine: false }
  replace(t, globalThis, "window", events)
  replace(t, globalThis, "navigator", network)
  const { cache, requests } = setup(t, {
    count: 40, packSize: 4, capacity: 1, preview: { url: "/cover/low.bin", step: 4, capacity: 1 },
  }, { slowFetch: true })
  cache.start()
  cache.read(0)
  requests.find(r => r.part === "low").respond()
  requests.find(r => r.part === 0).respond()
  await drain()
  assert.equal(cache.read(0).image.id, 0)
  cache.read(8)
  requests.at(-1).reject(new TypeError("disconnected"))
  await drain()
  const interrupted = requests.length
  cache.read(20)
  await drain()
  assert.equal(cache.read(20).image.id, 1020)
  assert.equal(requests.length, interrupted)
  network.onLine = true
  events.dispatchEvent(new Event("online"))
  assert.equal(requests.at(-1).part, 5)
  requests.at(-1).respond()
  await drain()
  assert.equal(cache.read(20).image.id, 20)
  assert.equal(requests.length, interrupted + 1)
  assert.equal(requests.filter(r => r.part === "low").length, 1)
})

test("reconnecting never starts work on a parked or disposed camera", async t => {
  const events = new EventTarget()
  const network = { onLine: false }
  replace(t, globalThis, "window", events)
  replace(t, globalThis, "navigator", network)
  const { cache, requests } = setup(t, { count: 8, capacity: 1 }, { slowFetch: true })
  cache.start()
  cache.read(1)
  requests[0].reject(new TypeError("disconnected"))
  await drain()
  cache.trim()
  assert.equal(requests.length, 1)
  network.onLine = true
  events.dispatchEvent(new Event("online"))
  assert.equal(requests.length, 1)
  cache.start()
  cache.read(1)
  assert.equal(requests.length, 2)
  network.onLine = false
  requests[1].reject(new TypeError("disconnected"))
  await drain()
  cache.dispose()
  network.onLine = true
  events.dispatchEvent(new Event("online"))
  assert.equal(requests.length, 2)
})

test("rejects external, protocol-relative and non-HTTP pack sources before fetch", async (t) => {
  const bad = [
    "https://other.example/test.bin",
    "//other.example/q.bin",
    "data:text/html,hi",
    "blob:https://potok.example/key",
  ]
  const { cache, requests } = setup(t, {
    count: 4, packSize: 1, prefetch: true, packUrl: (part) => bad[part],
  })
  cache.start()
  cache.read(1)
  await drain()
  assert.equal(requests.length, 0)
})

function mockSafari(t, settleOnCancel = true) {
  const images = []
  const urls = []
  const revoked = []
  replace(t, URL, "createObjectURL", (blob) => {
    const url = "blob:local/" + urls.length
    urls.push({ blob, url })
    return url
  })
  replace(t, URL, "revokeObjectURL", (url) => revoked.push(url))
  replace(t, globalThis, "Image", class {
    constructor() {
      images.push(this)
      this.result = deferred()
    }
    decode() {
      return this.result.promise
    }
    removeAttribute(key) {
      if (key === "src") {
        delete this.src
        if (settleOnCancel) this.result.reject(Error("cancelled"))
      }
    }
  })
  return { images, urls, revoked }
}

test("Safari fallback revokes URLs on success, failure and cancellation", async (t) => {
  const { cache, stats } = setup(t, { count: 4 }, { bitmapError: true })
  const { images, urls, revoked } = mockSafari(t)
  cache.start()
  cache.read(0)
  await drain()
  assert.equal(images.length, 2)
  images[0].result.resolve()
  images[1].result.reject(Error("decode failed"))
  await drain()
  assert.equal(cache.read(0).image, images[0])
  assert.equal(images[1].src, undefined)
  assert.equal(stats.ready, 1)
  cache.dispose()
  await drain()
  assert.equal(images.length, 4)
  assert.deepEqual(revoked.sort(), urls.map((u) => u.url).sort())
  assert.ok(images.every((img) => !img.src))
})

test("abort releases object URLs and decode slots even if Image.decode() never settles", async (t) => {
  const { cache, stats } = setup(t, { count: 6 }, { bitmapError: true })
  const { images, urls, revoked } = mockSafari(t, false)
  cache.start()
  cache.read(0)
  await drain()
  assert.equal(images.length, 2)
  cache.pause()
  cache.read(5)
  cache.start()
  await drain()
  assert.equal(revoked.length, 2)
  assert.equal(images.length, 4)
  images[0].result.resolve()
  images[1].result.reject(Error("late native rejection"))
  images[2].result.resolve()
  await drain()
  assert.equal(cache.read(5).image, images[2])
  assert.equal(stats.ready, 1)
  cache.dispose()
  await drain()
  assert.deepEqual(revoked.sort(), urls.map((u) => u.url).sort())
})

test("immediate image fallback also works if no bitmap decoder exists", async (t) => {
  const { cache } = setup(t, { count: 1 })
  const { images, revoked } = mockSafari(t)
  replace(t, globalThis, "createImageBitmap", undefined)
  cache.read(0)
  cache.start()
  await drain()
  images[0].result.resolve()
  await drain()
  assert.equal(cache.read(0).image, images[0])
  assert.equal(revoked.length, 1)
})

test("full forward and reverse scrub never leaks, refetches or hands back a closed frame", async (t) => {
  const { cache, created, requests } = setup(t, {
    count: 217, packSize: 18, capacity: 12, prefetch: true,
    preview: { url: "/cover/low.bin", step: 6, capacity: 5 },
  })
  cache.start()
  for (const dir of [1, -1]) {
    for (let i = 0; i < 217; i++) {
      const index = dir > 0 ? i : 216 - i
      const speed = dir * (i % 6 === 0 ? 240 : 60)
      const now = cache.read(index, speed)
      if (now) assert.equal(now.image.closed, 0)
      await drain()
      const hot = cache.read(index, speed)
      assert.equal(hot.image.id, index)
      assert.equal(hot.image.closed, 0)
      const open = created.filter((img) => !img.closed)
      assert.ok(open.filter((img) => img.id < 1000).length <= 12)
      assert.ok(open.filter((img) => img.id >= 1000).length <= 5)
    }
  }
  assert.equal(requests.length, Math.ceil(217 / 18) + 1)
})

// Load CourtReel with the same FrameCache tested above, without a DOM.
function filmURL(name, dependencies = {}) {
  const file = new URL(name + ".ts", path)
  let { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })
  for (const [key, url] of Object.entries(dependencies))
    outputText = outputText.replaceAll('"./' + key + '"', '"' + url + '"')
  return "data:text/javascript;base64," + Buffer.from(outputText).toString("base64")
}
const { cameraTurn } = await import(filmURL("camera-turn", { "frame-cache": moduleURL }))
for (const hz of [60, 120, 240]) {
  test("turning the phone view brakes before reversing at " + hz + " Hz", async t => {
    const { requests } = setup(t, { count: 47, packSize: 16, capacity: 3 })
    let now = 1000, tick = null, current = 0
    const poses = []
    replace(t, globalThis, "window", new EventTarget())
    replace(t, globalThis, "document", new EventTarget())
    replace(t, globalThis, "matchMedia", () => new EventTarget())
    replace(t, globalThis, "performance", { now: () => now })
    replace(t, globalThis, "requestAnimationFrame", fn => { tick = fn; return 1 })
    replace(t, globalThis, "cancelAnimationFrame", () => { tick = null })
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ clearRect() {}, drawImage(image) { current = image.id + 1 } }),
    }
    const turn = cameraTurn(canvas, "/cover/f2/camera-", side => {
      if (side !== null) current = side * 48
    }, 0)
    turn.choose(1)
    for (let i = 0; tick && i < hz * 2; i++) {
      if (i === hz * .4) turn.choose(0)
      await drain()
      now += 1000 / hz
      tick(now)
      poses.push(current)
    }
    assert.equal(tick, null, "reversing should settle with no live animation")
    assert.equal(current, 0)
    turn.dispose()
    await drain()
    assert.equal(canvas.width, 0)
    assert.deepEqual(requests.map(r => r.part), [0, 1, 2])
    // At 120 Hz every 60 fps exposure should stay for two display ticks.
    const expected = Array.from({ length: hz * .4 }, (_, i) => 1 + Math.floor(i * 60 / hz))
    assert.deepEqual(poses.slice(0, expected.length), expected)
    const peak = Math.max(...poses)
    assert.equal(peak, 25)
    assert.ok(poses.filter(p => p === peak).length >= 2 * hz / 60)
    assert.ok(poses.every((p, i) => !i || Math.abs(p - poses[i - 1]) <= 1))
  })
}

const exposures = filmURL("exposures")
const direction = filmURL("direction")
const { CourtReel } = await import(filmURL("court-reel", { exposures, direction, "frame-cache": moduleURL }))
const { courtScroll, courtCount, courtPack, courtStep } = await import(exposures)
const { wideStop } = await import(direction)

test("The three poster pairs and their separate equipment sheets retain alpha and match the UV layout", async () => {
  const { equipment } = await import(filmURL("equipment"))
  const film = new URL("../public/cover/f1/", import.meta.url)
  for (const [name, { width, height, ...items }] of Object.entries(equipment)) {
    for (const [key, [x, y, w, h]] of Object.entries(items)) {
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, key)
    }
    for (const zoom of [1, .5]) {
      const suffix = zoom === 1 ? "" : "-phone"
      const side = zoom === 1 ? 1760 : 960
      for (const [role, w, h] of [["", side, side], ["-gear", width * zoom, height * zoom]]) {
        const file = name + role + suffix + ".webp"
        const meta = await sharp(readFileSync(new URL(file, film))).metadata()
        assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [w, h, true], file)
      }
    }
  }
})

test("Cover posters and transparent player poses retain their resolution", async () => {
  const film = new URL("../public/cover/", import.meta.url)
  for (const [name, w, h] of [
    ["f1/start", 1760, 1760], ["f1/still", 1760, 1760], ["f1/start-phone", 960, 960],
    ["f1/still-phone", 960, 960], ["f2/positions", 2120, 1195], ["f2/green", 2120, 1195],
  ]) {
    const { width, height } = await sharp(readFileSync(new URL(name + ".webp", film))).metadata()
    assert.deepEqual([width, height], [w, h], name)
  }
  async function check(name, count, scale) {
    const packet = readFileSync(new URL("f2/" + name + ".bin", film))
    const frames = unpackWebP(bytes(packet), count)
    for (const frame of frames) {
      const { width, height, hasAlpha } = await sharp(Buffer.from(await frame.arrayBuffer())).metadata()
      assert.deepEqual([width, height, hasAlpha], [4 * 160 * scale, 128 * scale, true], name)
    }
  }
  for (let i = 0; i < courtCount; i += courtPack)
    await check("m" + i / courtPack, Math.min(courtPack, courtCount - i), 3)
  await check("low", Math.ceil(courtCount / courtStep), 2)
})

test("a useful intermediate outside the predicted window stays pinned until its replacement is usable", async (t) => {
  let available = 3
  const { cache, created } = setup(t, {
    pinLast: true, count: 48, packSize: 48, capacity: 4, accept: item => item.index <= available,
  })
  cache.start()
  cache.read(0)
  await drain()
  assert.equal(cache.read(0).index, 0)
  // The new window is around 30. The furthest useful decoded frame is 3.
  const held = cache.read(30)
  assert.equal(held.index, 3)
  await drain()
  assert.equal(held.image.closed, 0)
  assert.equal(cache.read(30).image, held.image)
  assert.ok(created.filter(image => !image.closed).length <= 4)
  available = 30
  assert.equal(cache.read(30).index, 30)
})

test("a late current-generation intermediate advances the stroke without a rewind", async (t) => {
  const { cache, decodes } = setup(t, { pinLast: true, count: 48, packSize: 48, capacity: 4 }, { slowDecode: true })
  try {
    cache.start()
    cache.read(0)
    await drain()
    decodes.find(job => job.id === 0).resolve()
    await drain()
    assert.equal(cache.read(0).index, 0)
    cache.read(30)
    decodes.find(job => job.id === 2).resolve()
    await drain()
    assert.equal(cache.read(30).index, 2)
    decodes.find(job => job.id === 1).resolve()
    await drain()
    assert.equal(cache.read(30).index, 2)
  } finally {
    cache.dispose()
    for (const job of decodes) job.resolve()
    await drain()
  }
})

test("a late bitmap from before trim is closed even when it fits the new stroke", async (t) => {
  const { cache, decodes, created, stats, requests } = setup(t, {
    count: 32, packSize: 32, capacity: 4, pinLast: true,
  }, { slowDecode: true })
  try {
    cache.start()
    cache.read(12)
    await drain()
    decodes.find(job => job.id === 12).resolve()
    await drain()
    assert.equal(cache.read(12).index, 12)
    const old = decodes.find(job => job.id === 13)
    cache.trim()
    cache.start()
    cache.read(14, -60)
    decodes.find(job => job.id === 11).resolve()
    await drain()
    decodes.find(job => job.id === 14).resolve()
    await drain()
    assert.equal(cache.read(14).index, 14)
    // The old 13 is between 14 and 0, but its request belongs to a retired signal.
    cache.read(0, -240)
    const ready = stats.ready
    old.resolve()
    await drain()
    assert.equal(created.find(image => image.id === 13).closed, 1)
    assert.equal(stats.ready, ready)
    assert.equal(cache.read(0, -240).index, 14)
    assert.equal(requests.length, 1)
  } finally {
    cache.dispose()
    for (const job of decodes) job.resolve()
    await drain()
  }
})

async function withReel(t, work, slowFetch = false, slowDecode = false) {
  const fixture = setup(t, {
    count: courtCount, packSize: courtPack, preview: { step: courtStep },
  }, { slowFetch, slowDecode })
  // A pose atlas is transparent and never needs a temporary opaque court.
  replace(t, globalThis, "document", {
    createElement() { assert.fail("unexpected offscreen allocation") },
  })
  const reel = new CourtReel("/cover/f2", () => {})
  const sample = (p, speed = 0, target = p) => reel.sample(p, speed, 1 / 30, target, 0)
  try {
    await work({ ...fixture, reel, sample })
  } finally {
    reel.dispose()
    for (const job of fixture.decodes) job.resolve()
    await drain()
  }
}

test("two delayed court decodes keep the orbit sharp through a reversal", async t => {
  let clock = 0
  replace(t, performance, "now", () => clock)
  await withReel(t, async ({ reel, decodes, created, requests }) => {
    // Two ticks per decode on a 60 Hz panel.
    const tick = async (index, stride = 0, target = index) => {
      const p = courtScroll(index)
      const speed = (courtScroll(index + stride) - p) * 60
      const shot = reel.sample(p, speed, 1 / 60, courtScroll(target), 0)
      await drain()
      clock += 1000 / 60
      for (const job of decodes.filter(job => !job.done)) {
        job.left ??= 2
        if (!--job.left) job.resolve()
      }
      await drain()
      assert.ok(created.filter(image => !image.closed).length <= 15)
      return shot
    }
    for (let i = 0; i < 24; i++) await tick(64)
    for (const [from, to, stride] of [[64, 226, 3], [226, 64, -3]]) {
      let changes = 0, sharp = 0, last = from
      for (let i = from + stride; i !== to + stride; i += stride) {
        const shot = await tick(i, stride, to)
        if (!shot) continue
        if (shot.index !== last) changes++
        if (!shot.preview && shot.weight >= .99) sharp++
        assert.ok((shot.index - last) * stride >= 0)
        last = shot.index
      }
      assert.ok(changes >= 36, "only " + changes + " motion updates out of 54")
      assert.ok(sharp >= 45, "only " + sharp + " sharp frames out of 54")
      for (let i = 0; i < 20; i++) await tick(to)
      const end = await tick(to)
      assert.equal(end.index, to)
      assert.equal(end.preview, false)
    }
    assert.equal(new Set(requests.map(job => job.part)).size, requests.length)
  }, false, true)
})

for (const [from, to] of [[192, 195], [192, 189]]) {
  test("late court detail follows the gesture from " + from + " to " + to, t =>
    withReel(t, async ({ sample, requests, created }) => {
      const dir = Math.sign(to - from)
      const tick = (index = to) => sample(courtScroll(index), dir * .01)
      tick()
      requests.find(job => job.part === "low").respond()
      await drain()
      const held = Array.from({ length: 8 }, () => tick()).at(-1)
      assert.equal(held.index, from)
      assert.equal(held.preview, true)
      const count = requests.length
      requests.find(job => job.part === Math.floor(to / courtPack)).respond()
      await drain()
      const shots = [tick(), tick(to + .1 * dir), tick(to + .2 * dir)]
      assert.deepEqual(shots.map(frame => frame.index), [from + dir, from + 2 * dir, to])
      assert.ok(shots.every(frame => !frame.preview && frame.weight === 1 && frame.source.id === frame.index))
      assert.equal(requests.length, count)
      assert.ok(created.filter(image => !image.closed).length <= 15)
    }, true))
}

test("a missing background never blocks intermediate poses through a reversal", t =>
  withReel(t, async ({ sample, requests }) => {
    const p = courtScroll(53)
    sample(p, -.01)
    requests.find(job => job.part === "low").respond()
    await drain()
    const preview = Array.from({ length: 8 }, () => sample(p, -.01)).at(-1)
    assert.equal(preview.index, 56)
    requests.find(job => job.part === 3).respond()
    await drain()
    const full = Array.from({ length: 3 }, () => sample(p, -.01))
    assert.deepEqual(full.map(frame => frame.index), [55,54,53])
    assert.ok(full.every(frame => !frame.preview && frame.source.id === frame.index))
  }, true))

test("a late studio pose replaces the preview at exactly the same instant without waiting for a background", t =>
  withReel(t, async ({ sample, requests }) => {
    assert.equal(sample(wideStop), undefined)
    requests.find(job => job.part === "low").respond()
    await drain()
    const first = Array.from({ length: 6 }, () => sample(wideStop))
    assert.ok(first.every(frame => frame?.preview && frame.index === 100))
    assert.equal(first[0].source.id, 1100)
    assert.ok(first[0].weight > 0 && first[0].weight < first.at(-1).weight)
    assert.equal(first.at(-1).weight, 1)
    requests.find(job => job.part === 6).respond()
    await drain()
    const detail = sample(wideStop)
    assert.equal(detail.index, 100)
    assert.equal(detail.preview, false)
    assert.equal(detail.weight, 1)
    assert.equal(detail.source.id, 100)
  }, true))

test("a cold reverse waits for a timeline instead of exposing one isolated final frame", t =>
  withReel(t, async ({ requests, sample }) => {
    const end = courtScroll(256)
    // A cold link requests both tiers, then scrolling starts before the preview arrives.
    sample(end)
    requests.find(job => job.part === 16).respond()
    await drain()
    assert.equal(sample(end, -.4, .45), undefined)
    requests.find(job => job.part === "low").respond()
    await drain()
    const mid = courtScroll(120)
    sample(mid, -.4, .45)
    await drain()
    const next = sample(mid, -.4, .45)
    assert.equal(next?.index, 120)
    assert.ok(next.preview && next.weight > 0 && next.weight < 1)
  }, true))

test("pause keeps a settled camera while an explicit seek never exposes the previous one", t =>
  withReel(t, async ({ sample, reel, created }) => {
    sample(.445)
    await drain()
    const held = Array.from({ length: 6 }, () => sample(.445)).at(-1)
    reel.pause()
    const resumed = sample(.445)
    assert.equal(resumed.source, held.source)
    assert.equal(resumed.weight, 1)
    reel.pause()
    reel.seek()
    assert.equal(sample(wideStop), undefined)
    await drain()
    const result = Array.from({ length: 6 }, () => sample(wideStop))
    assert.ok(result.every(frame => frame?.index === 100))
    assert.equal(result.at(-1).weight, 1)
    reel.trim()
    assert.ok(created.every(image => image.closed === 1))
  }))

test("a cold fling gives the low timeline the link and still fetches a sharp landing on rest", t =>
  withReel(t, async ({ sample, requests }) => {
    const p = courtScroll(160)
    sample(p, -.45, .45)
    assert.deepEqual(requests.map(job => job.part), ["low"])
    sample(p)
    const full = requests.find(job => job.part === 10)
    assert.ok(full, "rest must not wait on a stalled low pack")
    full.respond()
    await drain()
    const result = Array.from({ length: 6 }, () => sample(p))
    assert.ok(result.every(frame => frame?.index === 160 && !frame.preview))
    assert.equal(result.at(-1).weight, 1)
  }, true))

test("a failed low timeline cannot suppress detail forever", t =>
  withReel(t, async ({ sample, requests }) => {
    const p = courtScroll(160)
    sample(p, -.45, .45)
    requests.find(job => job.part === "low").reject(Error("link reset"))
    await drain()
    const full = requests.find(job => job.part === 10)
    assert.ok(full)
    full.respond()
    await drain()
    assert.equal(sample(p)?.index, 160)
    assert.ok(requests.filter(job => job.part === "low").length <= 2)
  }, true))

test("ending the entrance warmup keeps in-flight packets and requests only the landing window", async t => {
  const { cache, requests } = setup(t, {
    count: 65, packSize: 4, capacity: 2, pinLast: true,
  }, { slowFetch: true })
  let warmed = false
  cache.start()
  cache.warm(35, () => { warmed = true })
  cache.read(0)
  assert.deepEqual(requests.map(job => job.part), [0, 1, 2])
  cache.endWarm()
  for (const job of requests) job.respond()
  await drain()
  assert.equal(warmed, false)
  assert.equal(requests.length, 3)
  assert.ok(requests.every(job => !job.init.signal.aborted))
  cache.read(48)
  assert.deepEqual(requests.map(job => job.part), [0, 1, 2, 12])
  requests.at(-1).respond()
  await drain()
  assert.equal(cache.read(48).index, 48)
  assert.equal(requests.length, 4)
})

test("detail preference only breaks a one-frame tie during motion after a sharp exposure", async t => {
  const { cache, requests } = setup(t, {
    count: 35, packSize: 6, capacity: 5, pinLast: true, preferDetail: true,
    preview: { url: "/cover/low.bin", step: 6, capacity: 4 },
  }, { slowFetch: true })
  cache.start()
  cache.read(5)
  requests.find(job => job.part === 0).respond()
  requests.find(job => job.part === "low").respond()
  await drain()
  const sharp = cache.read(5)
  assert.equal(sharp.index, 5)
  assert.equal(sharp.preview, false)
  assert.equal(cache.displayed, sharp)
  cache.prioritizeMotion(true)
  assert.equal(cache.read(6, 60), sharp)
  cache.prioritizeMotion(false)
  const endpoint = cache.read(6)
  assert.equal(endpoint.index, 6)
  assert.equal(endpoint.preview, true)
  assert.equal(cache.displayed, endpoint)
  cache.unpin()
  assert.equal(cache.displayed, undefined)
  cache.prioritizeMotion(true)
  assert.equal(cache.read(6, 60), endpoint)
  requests.find(job => job.part === 1).respond()
  await drain()
  assert.equal(cache.read(6).preview, false)
  cache.trim()
  assert.equal(cache.displayed, undefined)
})

test("the return past the cork reserves a neighbour on either side of the projected tick", async t => {
  const { cache } = setup(t, {
    count: 241, packSize: 16, capacity: 9, pinLast: true, preferDetail: true,
    preview: { url: "/cover/low.bin", step: 6, capacity: 8 },
  })
  cache.start()
  cache.prioritizeMotion(true)
  cache.read(164, -360)
  await drain()
  // Six exposures at nominal speed. The next steps on the eased lens
  // are five, six and five. Capture the immediately displayed frame.
  assert.equal(cache.read(164, -360).index, 164)
  for (const index of [159, 153, 148, 143, 137]) {
    const shown = cache.read(index, -360)
    assert.equal(shown.index, index)
    assert.equal(shown.preview, false)
    await drain()
  }
})

test("pause retains only the painted exposure and rebuilds its neighbours on demand", async t => {
  const { cache, created, requests, decodes } = setup(t, {
    count: 16, packSize: 16, capacity: 4, pinLast: true,
    preview: { url: "/cover/low.bin", step: 4, capacity: 3 },
  })
  const live = () => created.filter(image => !image.closed)
  cache.start()
  cache.read(8)
  await drain()
  const held = cache.read(8)
  assert.equal(held.index, 8)
  assert.equal(live().length, 7)
  const before = decodes.length
  cache.pause()
  cache.pause()
  assert.deepEqual(live(), [held.image])
  cache.start()
  await drain()
  assert.equal(decodes.length, before, "the previous lens may already be off screen")
  assert.equal(cache.read(8), held)
  await drain()
  assert.equal(live().length, 7)
  assert.equal(requests.length, 2, "reuse the downloaded full and preview packs")
  cache.unpin()
  cache.pause()
  assert.equal(live().length, 0)
})

test("pausing a dissolve holds only the visible transparent pose", t =>
  withReel(t, async ({ reel, sample, created }) => {
    sample(.445)
    await drain()
    const first = sample(.445)
    assert.ok(first.weight > 0 && first.weight < 1)
    const image = first.source
    assert.ok(first.source.width > 1)
    reel.pause()
    assert.equal(image.closed, 0)
    assert.deepEqual(created.filter(frame => !frame.closed), [image])
    const next = sample(.445)
    assert.equal(next.index, first.index)
    assert.ok(next.weight > first.weight && next.weight < 1)
    assert.equal(next.source, image)
    assert.ok(next.source.width > 1)
  }))

test("a stalled HTML decode uses complete pixels and rejects a broken image exactly once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { cache, stats } = setup(t, { count: 2 }, { bitmapError: true })
  const { images, urls, revoked } = mockSafari(t, false)
  cache.start()
  cache.read(0)
  await drain()
  assert.equal(images.length, 2)
  Object.assign(images[0], { complete: true, naturalWidth: 760 })
  Object.assign(images[1], { complete: true, naturalWidth: 0 })
  t.mock.timers.tick(1000)
  await drain()
  assert.equal(revoked.length, 0)
  t.mock.timers.tick(1000)
  await drain()
  assert.deepEqual(revoked.sort(), urls.map(row => row.url).sort())
  assert.equal(images[1].src, undefined)
  assert.equal(cache.read(0).image, images[0])
  images[0].result.reject(Error("late decode failure"))
  images[1].result.resolve()
  await drain()
  assert.equal(stats.ready, 1)
  assert.equal(cache.read(0).image, images[0])
  cache.dispose()
  assert.ok(images.every(image => !image.src))
  assert.equal(revoked.length, 2)
})

test("two unfinished HTML decodes cannot block a new destination in the foreground", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { cache, stats } = setup(t, { count: 6, capacity: 2, pinLast: true })
  const { images, urls, revoked } = mockSafari(t, false)
  replace(t, globalThis, "createImageBitmap", undefined)
  cache.start()
  cache.read(0)
  await drain()
  assert.equal(images.length, 2)
  cache.read(5)
  t.mock.timers.tick(2000)
  await drain()
  assert.equal(images.length, 4)
  assert.equal(revoked.length, 2)
  assert.ok(images.slice(0, 2).every(image => !image.src))
  images[2].result.resolve()
  await drain()
  assert.equal(cache.read(5).image, images[2])
  cache.pause()
  await drain()
  t.mock.timers.tick(3000)
  images[0].result.resolve()
  images[1].result.reject(Error("late failure"))
  images[3].result.resolve()
  await drain()
  assert.equal(stats.ready, 1)
  assert.deepEqual(revoked.sort(), urls.map(row => row.url).sort())
  assert.deepEqual(images.filter(image => image.src), [images[2]])
  cache.dispose()
  assert.ok(images.every(image => !image.src))
})

test("a temporary HTML timeout retries the requested exposure from the same blob", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { cache, requests, stats } = setup(t, { count: 1 }, { bitmapError: true })
  const { images, urls, revoked } = mockSafari(t, false)
  cache.start()
  cache.read(0)
  await drain()
  images[0].complete = false
  t.mock.timers.tick(1500)
  await drain()
  assert.equal(images.length, 2)
  assert.equal(images[0].src, undefined)
  assert.equal(urls[0].blob, urls[1].blob)
  images[1].result.resolve()
  images[0].result.reject(Error("late failure"))
  await drain()
  t.mock.timers.tick(6000)
  await drain()
  assert.equal(cache.read(0).image, images[1])
  assert.equal(stats.ready, 1)
  assert.equal(requests.length, 1)
  assert.deepEqual(revoked, urls.map(row => row.url))
})

test("a superseded timeout leaves its retry for a later return to that frame", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { cache, requests } = setup(t, { count: 6, capacity: 2, pinLast: true })
  const { images, urls, revoked } = mockSafari(t, false)
  replace(t, globalThis, "createImageBitmap", undefined)
  cache.start()
  cache.read(0)
  await drain()
  for (const image of images) image.complete = false
  cache.read(5)
  t.mock.timers.tick(1500)
  await drain()
  assert.deepEqual(await Promise.all(urls.map(row => marker(row.blob))), [0, 1, 5, 4])
  images[2].result.resolve()
  images[3].result.resolve()
  await drain()
  assert.equal(cache.read(5).index, 5)
  cache.read(0)
  await drain()
  assert.equal(urls[4]?.blob, urls[0].blob)
  images[4].result.resolve()
  await drain()
  assert.equal(cache.read(0).index, 0)
  assert.equal(requests.length, 1)
  assert.deepEqual(revoked.sort(), urls.map(row => row.url).sort())
})

test("a persistent timeout stops after one retry and a broken image never retries", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { cache, requests, stats } = setup(t, { count: 3 }, { bitmapError: true })
  const { images, urls, revoked } = mockSafari(t, false)
  cache.start()
  cache.read(0)
  await drain()
  images[0].complete = false
  images[1].result.reject(Error("invalid WebP"))
  await drain()
  Object.assign(images[2], { complete: true, naturalWidth: 0 })
  t.mock.timers.tick(1500)
  await drain()
  assert.equal(images.length, 4)
  images[3].complete = false
  t.mock.timers.tick(1500)
  await drain()
  for (const i of [0, 1, 2, 0]) {
    cache.trim()
    cache.start()
    assert.equal(cache.read(i), null)
    t.mock.timers.tick(6000)
    await drain()
  }
  assert.deepEqual(await Promise.all(urls.map(row => marker(row.blob))), [0, 1, 2, 0])
  assert.deepEqual(revoked.sort(), urls.map(row => row.url).sort())
  assert.ok(images.every(image => !image.src))
  assert.equal(requests.length, 1)
  assert.equal(stats.ready, 0)
})

test("parking a late entrance finishes its useful scroll pack without decoding or starting the film", async t => {
  const { cache, requests, decodes } = setup(t, {
    count: 241, packSize: 16, capacity: 9, pinLast: true, preferDetail: true,
    preview: { url: "/cover/low.bin", step: 6, capacity: 8 },
  }, { slowFetch: true })
  let ready = false
  cache.prioritizeMotion(true)
  cache.start()
  cache.read(0, 48)
  cache.warm(47, () => { ready = true })
  assert.deepEqual(requests.map(job => job.part), ["low"])
  cache.hold()
  assert.equal(requests[0].init.signal.aborted, false)
  requests[0].respond()
  await drain()
  assert.equal(cache.hasTimeline, true)
  assert.equal(ready, false)
  assert.equal(requests.length, 1)
  assert.equal(decodes.length, 0)
  cache.read(0, 48)
  await drain()
  assert.equal(requests[1].part, 0)
  assert.equal(cache.read(0, 48).preview, true)
})

for (const delay of [90, 950]) test(`deferred drag after a ${delay} ms preview requests the exact rest once and accepts detail`, async t => {
  let ms = 0
  replace(t, globalThis, "performance", { now: () => ms })
  const { cache, requests } = setup(t, {
    count: 241, packSize: 16, capacity: 9, pinLast: true, preferDetail: true,
    preview: { url: "/cover/low.bin", step: 6, capacity: 8 },
  }, { slowFetch: true })
  cache.prioritizeMotion(true)
  cache.start()
  cache.read(0, 48)
  cache.hold()
  ms = delay
  requests[0].respond()
  await drain()
  for (const index of [6, 12, 24, 48, 60, 84]) {
    cache.read(index, 60, true)
    cache.warm(240)
    await drain()
  }
  assert.equal(cache.read(84, 60, true).preview, true)
  assert.deepEqual(requests.map(job => job.part), ["low"])
  cache.read(84, 60, false)
  assert.deepEqual(requests.map(job => job.part), ["low", 5])
  requests[1].respond()
  await drain()
  const sharp = cache.read(84, 60, false)
  assert.equal(sharp.index, 84)
  assert.equal(sharp.preview, false)
  assert.equal(requests.length, 2)
  cache.read(84, 60)
  assert.ok(requests.length > 2, "resume normal travel outside the deferred opening")
})

test("an absent preview cannot prevent fetching a requested landing", async t => {
  const { cache, requests } = setup(t, {
    count: 64, packSize: 16, capacity: 8, pinLast: true,
    preview: { url: "/cover/low.bin", step: 6 },
  }, { slowFetch: true })
  cache.start()
  cache.prioritizeMotion(true)
  cache.read(0, 48)
  cache.hold()
  requests[0].reject(Error("unavailable"))
  await drain()
  cache.read(24, 60, true)
  assert.ok(requests.some(r => r.part === 1))
  requests.find(r => r.part === 1).respond()
  await drain()
  assert.equal(cache.read(24, 0, false).preview, false)
})

test("parking a partially decoded entrance releases surfaces but preserves compressed data", async t => {
  const { cache, requests, created } = setup(t, {
    count: 241, packSize: 16, capacity: 9, pinLast: true, preferDetail: true,
    preview: { url: "/cover/low.bin", step: 6, capacity: 8 },
  }, { slowFetch: true })
  cache.prioritizeMotion(true)
  cache.start()
  cache.read(0, 48)
  cache.warm(47)
  requests[0].respond()
  await drain()
  requests.find(r => r.part === 0).respond()
  await drain()
  assert.equal(cache.read(0, 48).preview, false)
  const window = created.slice()
  assert.ok(window.length > 1)
  cache.hold()
  assert.equal(window.filter(i => !i.closed).length, 0)
  assert.equal(cache.displayed, undefined)
  for (const r of requests.filter(r => !r.done)) r.respond()
  await drain()
  assert.equal(created.length, window.length)
  cache.read(0, 48)
  await drain()
  assert.equal(cache.read(0, 48).preview, false)
  assert.equal(requests.filter(r => r.part === 0).length, 1)
})
