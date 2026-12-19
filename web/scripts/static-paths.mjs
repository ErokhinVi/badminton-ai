import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join, sep } from "node:path"
import sharp from "sharp"
import filmPath from "./film-path.cjs"

// Only the two animated lenses are fingerprinted. The public clip and
// posters must also be present in a clean checkout before publishing.
for (const name of ["point.mp4", "finish.webp", "serve.webp", "reply.webp"]) {
  const file = join("out", "cover", name)
  const info = statSync(file, { throwIfNoEntry: false })
  if (!info?.isFile() || !info.size) throw Error("Missing public replay asset: " + name)
}

// The exported page and both lenses must describe one immutable edition.
const film = filmPath("out/cover")
const page = readFileSync("out/index.html", "utf8")
if (!page.includes(film + "/f1/"))
  throw Error("Cover changed during export. Rebuild the site.")
mkdirSync(join("out", film), { recursive: true })
for (const lens of ["f1", "f2"]) renameSync(join("out/cover", lens), join("out", film, lens))

// This guard must run before any external startup chunk can fail.
writeFileSync("out/index.html", page.replace(/<(?:link|script)\b/, tag =>
  "<script>(" + recoverLanding + ")()</script>" + tag))

// Shared design-review links now lead straight to the chosen identity.
for (const name of ["", "sport", "drive"]) {
  const dir = join("out", "concepts", "logos", name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "index.html"), '<!doctype html><html lang="ru"><meta charset="utf-8">' +
    '<meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=/">' +
    '<title>Поток</title><a href="/">Поток</a></html>')
}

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

// On a short connection loss, retry only this page's failed startup resources.
// Do not intercept ordinary HTTP errors or keep listening after a clean load.
function recoverLanding() {
  const failed = new Map(), visuals = new Set()
  function capture(event) {
    const node = event.target
    if (navigator.onLine) return
    if (node instanceof HTMLLinkElement && node.rel === "stylesheet" &&
      node.href.startsWith(location.origin + "/_next/static/css/")) visuals.add(node)
    if (node instanceof HTMLImageElement && node.closest(".landing .pc-track")) visuals.add(node)
    if (!(node instanceof HTMLScriptElement) ||
      !node.src.startsWith(location.origin + "/_next/static/chunks/")) return
    // Keep the server-rendered page visible while this script is offline.
    event.stopPropagation()
    failed.set(node.src, node)
  }
  function stop() {
    removeEventListener("error", capture, true)
    removeEventListener("online", retry)
  }
  function retry() {
    stop()
    // A stylesheet or poster can fail even if React mounted successfully.
    // Preserve stylesheet order. Reassigning src retries picture sources in WebKit.
    for (const node of visuals) {
      if (!node.isConnected) continue
      if (node instanceof HTMLLinkElement) {
        const path = node.getAttribute("href")
        node.removeAttribute("href")
        node.setAttribute("href", path)
      } else if (node.complete && !node.naturalWidth) node.src = node.src
    }
    const cover = document.querySelector(".landing .pc-track:not([data-ready])")
    if (!cover || !failed.size) return
    for (const [src, original] of failed) {
      const script = document.createElement("script")
      script.async = false
      // WebKit can retain the failed script preload after reconnection.
      const address = new URL(src)
      address.searchParams.set("reconnect", "1")
      script.src = address.href
      script.onload = () => original.dispatchEvent(new Event("load"))
      script.onerror = () => original.dispatchEvent(new Event("error"))
      document.head.appendChild(script)
    }
  }
  addEventListener("error", capture, true)
  addEventListener("online", retry)
  addEventListener("load", () => { if (!failed.size && !visuals.size) stop() }, { once: true })
}
