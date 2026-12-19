// Generate the wrap at press scale with the product's actual type and mark.
// Run from web/, passing the same work directory to equipment.py.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { chromium } from "playwright"

const out = resolve(process.argv[2] || ".next/gear")
mkdirSync(out, { recursive: true })
const artwork = readFileSync("public/brand/potok.svg", "utf8")
const browser = await chromium.launch({ channel: "chrome", headless: true })
try {
  const page = await browser.newPage()
  await page.route("**/*", route => {
    const file = new URL(route.request().url()).pathname.slice(1)
    if (!file) return route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
    if (!["cyrillic", "latin"].includes(file)) return route.abort()
    return route.fulfill({ contentType: "font/woff2",
      path: "node_modules/@fontsource-variable/onest/files/onest-" + file + "-wght-normal.woff2" })
  })
  await page.goto("http://press.localhost/")
  const [day, night] = await page.evaluate(async (artwork) => {
    for (const lang of ["latin", "cyrillic"]) {
      const font = new FontFace("Onest", "url(/" + lang + ")", {weight: "100 900"})
      document.fonts.add(await font.load())
    }
    await document.fonts.ready
    const paper = document.createElement("canvas")
    const scale = 864, length = 5.76
    paper.width = Math.round(length * scale)
    paper.height = Math.round(Math.PI * scale)
    const ink = paper.getContext("2d", { alpha: false })
    ink.scale(paper.width / length, paper.height / Math.PI)
    ink.translate(0, Math.PI / 2)
    function word(text, color, x, y, width, height, weight = 700, spacing = -17) {
      ink.save()
      ink.font = weight + ' 420px "Onest"'
      ink.letterSpacing = spacing + "px"
      const box = ink.measureText(text)
      ink.translate(x, y)
      ink.scale(width / (box.actualBoundingBoxLeft + box.actualBoundingBoxRight),
        height / (box.actualBoundingBoxAscent + box.actualBoundingBoxDescent))
      ink.fillStyle = color
      ink.fillText(text, box.actualBoundingBoxLeft, box.actualBoundingBoxAscent)
      ink.restore()
    }
    const block = (color, x, y, w, h) => {
      ink.fillStyle = color
      ink.fillRect(x, y, w, h)
    }
    const spruce = "#133720", bone = "#fffef4"
    const shape = new DOMParser().parseFromString(artwork, "image/svg+xml").documentElement
    const { width: w, height: h } = shape.viewBox.baseVal
    const ratio = h / w
    async function stamp(x, y, width, color) {
      const svg = new Image()
      shape.setAttribute("fill", color)
      svg.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(shape.outerHTML)
      await svg.decode()
      const height = width * ratio
      ink.drawImage(svg, x, y - height / 2, width, height)
    }
    // Each curve is in diameters on the unfolded tube. Smooth tangents at
    // the joins let the bands turn without a corner on the curved surface.
    function wash(...colors) {
      const gradient = ink.createLinearGradient(0, 0, length, 0)
      colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color))
      return gradient
    }
    function band(tint, path) {
      ink.fillStyle = tint
      ink.fill(new Path2D(path))
    }
    block(wash("#103c27", "#163d23", "#0c301c", "#144326", "#0c311e"), 0, -Math.PI / 2, length, Math.PI)
    band(wash("#287238", "#479733", "#245d34"), `
      M0 -1.02 C1.2 -1.36 1.85 -.88 3.1 -1.04 S4.95 -.80 ${length} -.91
      L${length} -.50 C4.62 -.3 3.5 -.55 2.6 -.50 S1.14 -.78 0 -.49 Z`)
    band(wash("#459936", "#59b844", "#3b9134", "#196130"), `
      M0 -.84 C.8 -.69 1.06 -.9 1.86 -.9 S2.77 -.92 3.37 -.92
      C4.2 -.92 4.5 -.61 ${length} -.74 L${length} -.47
      C4.88 -.38 4.34 -.52 3.3 -.52 S2.44 -.49 1.74 -.49
      C1 -.49 .7 -.6 0 -.5 Z`)
    band(wash("#418f37", "#61b948", "#4fa23e", "#388239"), `
      M0 .64 C.55 .64 .68 .36 1.25 .36 S2.96 .401 3.54 .375
      C4.81 .318 5.01 .408 ${length} .576 L${length} .99
      C5.06 1.21 4.76 .94 3.69 .94 S1.28 1.29 0 1.01 Z`)
    word("БАДМИНТОН", "#0c311d", 1.18, .456, 3.49, .352, 740, -12)
    await stamp(1.75, -.698, 1.62, spruce)

    // The full mark, including the last feather, sits on the broad part.
    const mark = { x: .916, y: -.061, width: 2.78 }
    const inset = .151, half = mark.width * ratio / 2 + .067
    const start = mark.x - inset, end = mark.x + mark.width + inset
    const top = mark.y - half, bottom = mark.y + half
    if (start < .4 || end >= 4.18 || top <= -.46 || bottom >= .34)
      throw new Error("The tube wordmark and its margins overlap the side print")
    const ribbon = new Path2D(`
      M0 -.155
      C.33 -.155 .35 ${top} ${start} ${top}
      C1.73 ${top} 2.07 ${top - .027} 2.61 ${top - .027}
      S3.36 ${top} ${end} ${top}
      C4.21 ${top} 4.33 -.29 4.76 -.29
      S5.41 -.41 ${length} -.41 L${length} -.32
      C5.41 -.32 5.21 -.045 4.59 -.045
      C4.22 -.045 4.15 ${bottom} ${end} ${bottom}
      C3.12 ${bottom} 2.85 ${bottom + .034} 2.2 ${bottom + .034}
      S1.27 ${bottom} ${start} ${bottom}
      C.39 ${bottom} .31 -.04 0 -.04 Z`)
    ink.fillStyle = wash("#256c33", "#55af3e", "#51ac39", "#4fa73a", "#368535", "#266a36")
    ink.fill(ribbon)

    // Echo the curves only in the spare paper beyond the two insets.
    ink.save()
    const echo = ink.createLinearGradient(0, 0, length, 0)
    echo.addColorStop(0, "#88ce70")
    echo.addColorStop(.118, "#88ce7000")
    echo.addColorStop(.766, "#91dc6700")
    echo.addColorStop(.92, "#91dc67")
    echo.addColorStop(1, "#67b255")
    ink.strokeStyle = echo
    ink.lineWidth = .006
    ink.lineCap = "round"
    for (const d of [0, .039, .078]) {
      ink.stroke(new Path2D(`M0 ${.042 + d} C.26 ${.042 + d} .35 ${.31 + d} .68 ${.31 + d}`))
      ink.stroke(new Path2D(`M4.41 ${.026 + d} C5.13 ${.026 + d} 5.26 ${-.246 + d} ${length} ${-.246 + d}`))
    }
    ink.restore()
    await stamp(mark.x, mark.y, mark.width, bone)
    word("Перьевые воланы", bone, 4.336, .132, 1.028, .103, 540, -9)
    word("12", bone, 5.414, .078, .184, .155, 650, -12)
    const day = paper.toDataURL()
    // Alternate evergreen wrap on the same matte stock.
    const jade = "#154127"
    block(jade, 0, -Math.PI / 2, length, Math.PI)
    block("#24643a", 0, .372, length, .724)
    block("#0b2f20", 0, -.998, length, .562)
    for (const x of [.152, .19, 5.568, 5.608]) block("#b7cd9d", x, -Math.PI / 2, .009, Math.PI)
    const metal = "#ecf6d3"
    await stamp(.605, -.012, 2.84, metal)
    await stamp(.65, .71, 2.64, jade)
    for (let j = 0; j < 20; j++) {
      ink.strokeStyle = j % 4 === 0 ? "#bbd7a8" : "#7fbc67"
      ink.lineWidth = j % 4 === 0 ? .009 : .0046
      ink.beginPath()
      let x = 3.34 + j * .048
      ink.moveTo(x, .92)
      ink.bezierCurveTo(x + .02, -.03, x + .64, .157, x + .707, -.96)
      ink.stroke()
    }
    word("12", metal, 4.813, -.13, .315, .245, 590)
    word("ВОЛАНОВ", metal, 4.814, .166, .478, .078, 540, 2)
    return [day, paper.toDataURL()]
  }, artwork)
  writeFileSync(join(out, "sleeve.png"), Buffer.from(day.split(",")[1], "base64"))
  writeFileSync(join(out, "night.png"), Buffer.from(night.split(",")[1], "base64"))
} finally {
  await browser.close()
}
