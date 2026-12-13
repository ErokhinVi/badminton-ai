import { copyFileSync, readdirSync } from "node:fs"
import { join, sep } from "node:path"
import sharp from "sharp"

// The static export has no Next image server. Encode the small poster once.
await sharp("out/poster.webp")
  .resize({ width: 800, withoutEnlargement: true })
  .webp({ quality: 79 })
  .toFile("out/poster-800.webp")

// On Windows Next 16.5 sometimes exports nested RSC segments as directories.
// The static router still requests dotted filenames. Keep originals intact.
for (const path of readdirSync("out", { recursive: true })) {
  const parts = path.split(sep)
  const index = parts.findIndex((p) => p.startsWith("__next."))
  if (index < 0 || index === parts.length - 1 || !path.endsWith(".txt")) continue
  copyFileSync(join("out", path), join("out", ...parts.slice(0, index), parts.slice(index).join(".")))
}
