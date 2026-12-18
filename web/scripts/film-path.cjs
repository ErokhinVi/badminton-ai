const { createHash } = require("node:crypto")
const { readdirSync, readFileSync } = require("node:fs")
const { join } = require("node:path")

// Hash the public footage once per build phase, never in the browser.
module.exports = function filmPath(root) {
  const film = createHash("sha256")
  for (const lens of ["f1", "f2"]) {
    for (const name of readdirSync(join(root, lens)).sort()) {
      if (!/\.(bin|webp)$/.test(name)) continue
      const bytes = readFileSync(join(root, lens, name))
      film.update(lens + "/" + name + "\0").update(createHash("sha256").update(bytes).digest())
    }
  }
  return "/_next/static/cover/" + film.digest("hex").slice(0, 20)
}
