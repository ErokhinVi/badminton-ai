import type { Pen } from "./brush"

export const rad = Math.PI / 180

export function place(pen: Pen, x: number, y: number, size: number, degrees: number) {
  const xBasis = Math.cos(degrees * rad) * size, yBasis = Math.sin(degrees * rad) * size
  pen.transform(xBasis, yBasis, -yBasis, xBasis, x, y)
}

// An elliptical softbox or its shadow, composed in the object's own plane.
export function pool(pen: Pen, x: number, y: number, rx: number, ry: number, angle: number, color: string) {
  pen.save()
  place(pen, x, y, 1, angle)
  pen.scale(rx, ry)
  const g = pen.createRadialGradient(0, 0, 0, 0, 0, 1)
  g.addColorStop(0, color)
  g.addColorStop(.45, color.slice(0, 7) + Math.round(parseInt(color.slice(7), 16) * .44).toString(16).padStart(2, "0"))
  g.addColorStop(1, color.slice(0, 7) + "00")
  pen.fillStyle = g
  pen.fillRect(-1, -1, 2, 2)
  pen.restore()
}
