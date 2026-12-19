// Run from web with node scripts/cover/bake.mjs <output-directory>.
// No source video or network access required. The source rig and all camera
// and player tracks are the same TypeScript modules that drive the cover.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { chromium } from 'playwright'
import ts from 'typescript'
import sharp from 'sharp'

const dest = resolve(process.argv[2] || '.next/cover')
for (const part of ['f1','f2']) mkdirSync(join(dest, part), { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
const origin = 'http://cover.localhost'
page.on('pageerror', e => console.error(e.message))
page.on('console', e => { if (e.type() === 'error') console.error(e.text()) })
await page.route('**/*', route => {
  const url = new URL(route.request().url())
  if (url.origin !== origin) return route.abort()
  const name = basename(url.pathname)
  if (!name) return route.fulfill({ contentType: 'text/html', body:
    '<!doctype html><script type="importmap">{"imports":{"three":"/three.module.js"}}</script>' })
  const contentType = 'application/javascript'
  if (/^(club|forest|grass)-gear\.webp$/.test(name))
    return route.fulfill({ contentType: 'image/webp', path: join('public/cover/f1', name) })
  if (name === 'RoundedBoxGeometry.js')
    return route.fulfill({ contentType, path: join('node_modules/three/examples/jsm/geometries', name) })
  if (['studio.mjs', 'guide.mjs', 'three.module.js', 'three.core.js'].includes(name)) {
    const dir = name.endsWith('.mjs') ? 'scripts/cover' : 'node_modules/three/build'
    return route.fulfill({ contentType, path: join(dir, name) })
  }
  if (!/^[\w-]+$/.test(name)) return route.abort()
  const source = readFileSync('src/components/cover/' + name + '.ts', 'utf8')
  return route.fulfill({ contentType, body: ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText })
})
try {
  await page.goto(origin)
  if (process.argv.includes('--guide')) await bakeGuide()
  const timeline = await page.evaluate(async ({ withStudios }) => {
    const studios = (await import('/editions')).studios
    const { studioStill } = await import('/opening')
    const gear = {}
    if (withStudios) for (const edition of studios) {
      const sheet = new Image()
      sheet.src = "/" + edition + "-gear.webp"
      await sheet.decode()
      gear[edition] = sheet
    }
    const { studio } = await import('/studio.mjs')
    const { posesAt } = await import('/athletes')
    const { outline, tiles, cell, viewfinder } = await import('/paint')
    const { lightShuttle } = await import('/quill')
    const { courtScroll, courtCount, courtPack, courtStep } = await import('/exposures')
    const { ENTRY, shot, timeAt } = await import('/direction')
    const T = await import('/three.module.js')
    const size = 4, w = size * 848, h = size * 478
    const render = studio(T, cell.w * 4 * 5, cell.h * 5)
    const sheet = (x, y, alpha = false) => {
      const canvas = document.createElement('canvas')
      canvas.width = x
      canvas.height = y
      return canvas.getContext('2d', { alpha, willReadFrequently: true })
    }
    const play = sheet(w, h), flight = sheet(3072, 3072)
    function clear(ctx) {
      ctx.fillStyle = '#173dbe'
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    }
    const proof = withStudios && sheet(3072, 3072, true)
    window.capture = (index, wide, complete = false, edition = "blue") => {
      if (edition !== "blue" && !wide) {
        proof.clearRect(0, 0, proof.canvas.width, proof.canvas.height)
        studioStill(proof, proof.canvas.width, edition, gear[edition])
        return proof.canvas.toDataURL()
      }
      if (!wide) {
        lightShuttle(flight, flight.canvas.width, timeAt(index))
        return flight.canvas.toDataURL()
      }
      const scene = shot(courtScroll(index)), view = viewfinder(scene.flight, scene)
      const bodies = posesAt(scene.clock)
      const source = render(view, bodies, tiles(view, bodies))
      if (!complete) return source.toDataURL()
      clear(play)
      play.save()
      play.scale(size, size)
      const dest = edition === 'blue' ? play : sheet(w, h, true)
      if (dest !== play) dest.scale(size, size)
      outline(dest, scene.flight, scene, 1200, { source, index, weight: 1 }, edition)
      play.restore()
      return dest.canvas.toDataURL()
    }
    return { courtCount, courtPack, courtStep, ENTRY, studios, tileWidth: cell.w }
  }, { withStudios: process.argv.includes('--studios') })
  const frame = async (index, wide, full = false, edition = "blue") => Buffer.from((await page.evaluate(args => window.capture(...args), [index, wide, full, edition])).split(',')[1], 'base64')
  if (process.argv.includes('--studios')) {
    for (const edition of timeline.studios) {
      const art = await frame(0, false, false, edition)
      for (const [suffix,side] of [['',1760],['-phone',960]]) {
        const q = await sharp(art).resize(side).webp({quality: 92, smartSubsample: true, effort: 5, alphaQuality: 81})
          .toFile(join(dest, 'f1', edition + suffix + '.webp'))
        console.log('Poster', edition, side, q.size)
      }
    }
    await sharp(await frame(100, true, true, 'club')).resize(2120).webp({quality: 94, smartSubsample: true})
      .toFile(join(dest, 'f2', 'green.webp'))
  }
  if (process.argv.includes('--proof')) {
    for (const [wide, indices] of [[true, [54, 105, 163, 194, 237]], [false, [0,48,100,152,214]]]) {
      for (const k of indices) {
        const input = await frame(k, wide, true)
        const q = await sharp(input).resize(wide ? 2120 : 1644).webp({quality: 90, smartSubsample: true}).toBuffer()
        writeFileSync(join(dest, (wide ? 'court' : 'flight') + k + '.webp'), q)
        console.log(wide ? 'Court' : 'Flight', k, q.length)
      }
    }
  }
  if (process.argv.includes('--flight')) {
    for (const [file, index] of [['start', 0], ['still', timeline.ENTRY]]) {
      const input = await frame(index, false)
      for (const [suffix, side] of [['', 1760], ['-phone', 960]]) {
        await sharp(input).resize(side).webp({quality: 96, smartSubsample: true, effort: 5})
          .toFile(join(dest, 'f1', file + suffix + '.webp'))
      }
    }
  }
  if (process.argv.includes('--court')) {
    const { courtCount, courtPack, courtStep, tileWidth } = timeline
    const low = [], pack = []
    const width = tileWidth * 4
    for (let i=0; i<courtCount; i++) {
      const input = await frame(i, true)
      const render = (scale, quality) => sharp(input).resize(width * scale).webp({
        quality, smartSubsample: true, effort: 5, alphaQuality: 99,
      }).toBuffer()
      pack.push(await render(3, 92))
      if (i % courtStep === 0) low.push(await render(2, 88))
      if (pack.length === courtPack || i === courtCount - 1) {
        const path = join(dest,'f2','m' + Math.floor(i / courtPack) + '.bin')
        console.log('Actors', i, writePack(path, pack))
      }
    }
    writePack(join(dest, 'f2', 'low.bin'), low)
    await sharp(await frame(100, true, true)).resize(2120).webp({quality: 94, smartSubsample: true}).toFile(join(dest, 'f2', 'positions.webp'))
  }
} finally {
  await browser.close()
}

function writePack(path, entries) {
  const film = Buffer.concat(entries)
  writeFileSync(path, film)
  entries.length = 0
  return film.length
}

async function bakeGuide() {
  const views = {}
  for (const edition of ['green', 'blue']) {
    await page.evaluate(async blue => {
      const { guide } = await import('/guide.mjs')
      const { RoundedBoxGeometry } = await import('/RoundedBoxGeometry.js')
      const { posesAt } = await import('/athletes')
      window.guide = guide(await import('three'), RoundedBoxGeometry, posesAt(21.15), blue)
    }, edition === 'blue')
    const prefix = join(dest, 'f2', edition === 'blue' ? 'camera-blue-' : 'camera-')
    const pack = [], compact = [], previews = views[edition] = []
    for (let i = 0; i <= 48; i++) {
      const url = await page.evaluate(i => window.guide(i).toDataURL(), i)
      const image = sharp(Buffer.from(url.split(',')[1], 'base64'))
      const still = i === 0 || i === 48
      // Filter the full 2880 px render directly to each display density.
      // A single large image reduced by the compositor can turn oblique
      // service lines into dotted lines, especially on 1x displays.
      const encode = (width, quality, alphaQuality) => image.clone().resize(width)
        .webp({ quality, smartSubsample: true, effort: 6, alphaQuality }).toBuffer()
      const [data, small] = await Promise.all([
        encode(960, still ? 94 : 82, still ? 100 : 76),
        encode(528, still ? 95 : 90, still ? 100 : 86),
      ])
      if (still) {
        const name = i ? 'side.webp' : 'end.webp'
        writeFileSync(prefix + name, await encode(1440, 94, 100))
        writeFileSync(prefix + '2x-' + name, data)
        writeFileSync(prefix + '1x-' + name, small)
        const preview = await image.resize(192).webp({ quality: 35, alphaQuality: 29, effort: 6 }).toBuffer()
        previews.push('data:image/webp;base64,' + preview.toString('base64'))
        console.log('View', edition, i, data.length, 'preview', preview.length)
      } else {
        pack.push(data)
        compact.push(small)
        if (pack.length === 16 || i === 47) {
          const part = Math.floor((i - 1) / 16)
          console.log('Turn', edition, part, writePack(prefix + part + '.bin', pack),
            writePack(prefix + '1x-' + part + '.bin', compact))
        }
      }
    }
    // Drop the previous camera, shadow map and high-resolution floor.
    await page.reload()
  }
  const location = dest === resolve('public/cover') ? 'src/components/cover' : dest
  writeFileSync(join(location, 'framing.ts'), '// Generated by scripts/cover/bake.mjs --guide (192 × 108).\n' +
    'export const views = ' + JSON.stringify(views, null, 2) + ' as const\n')
}
