// Both the WebGL batcher and the 2D fallback use the same projected
// vertices. The only curves in a stored contour are complete circles.
export type Contour = Pick<Path2D, "moveTo" | "lineTo" | "closePath" | "arc">
export type Plate = HTMLCanvasElement | HTMLImageElement | ImageBitmap
export type Ink = string | CanvasGradient
export type Frame = readonly [x: number, y: number, width: number, height: number]

export interface Pen extends Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "arc"
  | "quadraticCurveTo"
  | "canvas"
  | "scale"
  | "translate"
  | "transform"
  | "fillRect"
  | "rect"
  | "createLinearGradient"
  | "createRadialGradient"
> {
  globalAlpha: number
  lineWidth: number
  lineCap: CanvasLineCap
  lineJoin: CanvasLineJoin
  strokeStyle: Ink | CanvasPattern
  fillStyle: Ink | CanvasPattern
  imageSmoothingEnabled: boolean
  imageSmoothingQuality: ImageSmoothingQuality
  getTransform?(): Pick<DOMMatrixReadOnly, "a" | "b">
  setTransform(a: number, b: number, c: number, d: number, x: number, y: number): void
  roundRect(x: number, y: number, width: number, height: number, radius: number): void
  clip(): void
  clip(path: Contour): void
  stroke(): void
  stroke(path: Contour): void
  fill(): void
  fill(path: Contour): void
  drawImage(source: Plate, x: number, y: number, w: number, h: number): void
  drawImage(
    source: Plate,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    x: number,
    y: number,
    w: number,
    h: number
  ): void
  contour?(): Contour
  clearRect?(x: number, y: number, width: number, height: number): void
  // UV coordinates on the shared sheet, dimensions in model space.
  equipment?(image: HTMLImageElement, uv: Frame, size: Frame, pitch: number, turn: number): void
  finish?(): void
  resetPlates?(): void
  dispose?(): void
}

export function contour(ctx: Pen): Contour {
  return ctx.contour?.() ?? new Path2D()
}
