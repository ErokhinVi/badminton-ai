// Pack only the parts that share a scene. Do not combine independent
// moving objects in a frame or load a different texture on each scroll.
import { readFileSync, mkdirSync } from "node:fs"
import { resolve, join } from "node:path"
import sharp from "sharp"
import ts from "typescript"

const dir = resolve(process.argv[2] || ".next/gear")
const dest = resolve(process.argv[3] || "public/cover/f1")
mkdirSync(dest, { recursive: true })
const code = ts.transpileModule(readFileSync("src/components/cover/equipment.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
}).outputText
const { equipment } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))
sharp.concurrency(2)

for (const [edition, sheet] of Object.entries(equipment)) {
  if (process.argv.length > 4 && !process.argv.slice(4).includes(edition)) continue
  const { width, height, ...objects } = sheet
  const plates = []
  for (const [name, [left, top, w, h]] of Object.entries(objects)) {
    const source = sharp(join(dir, name + ".png"))
    const dim = await source.metadata()
    if (dim.width < w || dim.height < h) throw Error("Render at full resolution: " + name)
    const input = await source.resize(w, h, {fit: "fill"}).png().toBuffer()
    plates.push({ input, left, top })
  }
  const master = await sharp({create: { width, height, channels: 4, background: "#00000000" }})
    .composite(plates).png().toBuffer()
  for (const scale of [1, .5]) {
    const file = edition + "-gear" + (scale === 1 ? "" : "-phone") + ".webp"
    const result = await sharp(master).resize(width * scale, height * scale)
      .webp({ quality: 95, alphaQuality: 99, effort: 5, smartSubsample: true }).toFile(join(dest, file))
    console.log(file, result.width, result.height, result.size)
  }
}
