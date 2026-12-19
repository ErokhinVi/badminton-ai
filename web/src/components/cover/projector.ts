import { Earcut } from "three/src/extras/Earcut.js"
import type { Contour, Frame, Ink, Pen, Plate } from "./brush"

// One material program for all poses. A shared buffer keeps fine strokes,
// light on the net and the four players in the same display transform.
const vertex = `#version 300 es
layout(location=0) in vec2 point;
layout(location=1) in vec2 coord;
layout(location=2) in vec4 color;
layout(location=3) in float kind;
uniform vec2 size;
out vec2 uv;
flat out vec4 paint;
flat out int mode;
void main(){
  gl_Position = vec4((point / size * 2. - 1.) * vec2(1.,-1.), 0., 1.);
  uv = coord;
  paint = color;
  mode = int(kind);
}`

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
flat in vec4 paint;
flat in int mode;
uniform sampler2D strips, floorLight, people, bodies, focus, still, equipment;
uniform vec4 clipBox;
uniform float radius;
out vec4 pixel;
void main(){
  vec2 dist = abs(gl_FragCoord.xy - clipBox.xy) - clipBox.zw + radius;
  float mask = clamp(radius + .5 - length(max(dist, 0.)) - min(0.,max(dist.x,dist.y)),0.,1.);
  vec4 c;
  if (mode == 0) c = paint;
  else if (mode <= 2) {
    float x = uv.x;
    if (mode == 2) {
      float a = max(.001, 1. - dot(paint.xy,paint.xy)), b = dot(uv,paint.xy);
      x = (sqrt(b*b + dot(uv,uv)*a) - b) / a;
    }
    c = textureLod(strips, vec2((clamp(x,0.,1.) * 255. + .5)/256.,paint.z), 0.);
    c.a *= paint.a;
    c.rgb *= c.a;
  }
  else {
    if (mode == 3) c = textureLod(floorLight,uv,0.);
    else if (mode == 4) c = textureLod(people,uv,0.);
    else if (mode == 5) c = textureLod(bodies,uv,0.);
    else if (mode == 6) c = textureLod(focus,uv,0.);
    else if (mode == 7) c = textureLod(still,uv,0.);
    else c = textureLod(equipment,uv,paint.x);
    c *= paint.a;
  }
  pixel = c * mask;
}`

type RGBA = [number, number, number, number]
function rgba(css: string): RGBA {
  if (css === "transparent") return [0, 0, 0, 0]
  if (css.startsWith("#")) {
    const hex = css.length === 4 ? css.slice(1).replace(/./g, "$&$&") : css.slice(1)
    const v = parseInt(hex.slice(0, 6), 16)
    return [v >> 16, (v >> 8) & 255, v & 255, hex.length > 6 ? parseInt(hex.slice(6), 16) / 255 : 1]
  }
  const [r, g, b, a = 1] = css
    .slice(css.indexOf("(") + 1, -1)
    .split(",")
    .map(Number)
  return [r, g, b, a]
}

// Each gradient occupies a single texture row. Stops are given in sRGB,
// with straight alpha. Premultiply after interpolation, as Canvas does.
class Light implements CanvasGradient {
  stops: [number, RGBA][] = []
  index = -1
  constructor(
    readonly x: number,
    readonly y: number,
    readonly u: number,
    readonly v: number,
    readonly r = 0
  ) {}
  addColorStop(stop: number, color: string) {
    this.stops.push([stop, rgba(color)])
  }
  write(bytes: Uint8ClampedArray, row: number) {
    this.index = row
    const keys = this.stops
    for (let i = 0, k = 1, j = row * 1024; i < 256; i++) {
      const t = i / 255
      while (k < keys.length - 1 && t > keys[k][0]) k++
      const [x, a] = keys[k - 1],
        [y, b] = keys[k]
      const f = Math.min(1, Math.max(0, (t - x) / Math.max(1e-8, y - x)))
      bytes[j++] = a[0] + (b[0] - a[0]) * f
      bytes[j++] = a[1] + (b[1] - a[1]) * f
      bytes[j++] = a[2] + (b[2] - a[2]) * f
      bytes[j++] = 255 * (a[3] + (b[3] - a[3]) * f)
    }
  }
}

// Open polylines, solid polygons and the complete circles in the two rigs.
// No SVG parsing on this path. Pack missing player poses separately.
class Trace implements Contour {
  circles = false
  paths: number[][] = []
  current: number[] = []
  moveTo(x: number, y: number) {
    this.paths.push((this.current = [x, y]))
  }
  lineTo(x: number, y: number) {
    this.current.push(x, y)
  }
  closePath() {
    /* Filled contours already close on the last triangle. */
  }
  arc(x: number, y: number, r: number) {
    this.circles = true
    this.moveTo(x + r, y)
    for (let i = 1; i < 20; i++) {
      const a = (i * Math.PI) / 10
      this.lineTo(x + r * Math.cos(a), y + r * Math.sin(a))
    }
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
    const p = this.current,
      u = p[p.length - 2],
      v = p[p.length - 1]
    for (let i = 1; i <= 5; i++) {
      const t = i / 5,
        k = 1 - t
      this.lineTo(k * k * u + 2 * k * t * cx + t * t * x, k * k * v + 2 * k * t * cy + t * t * y)
    }
  }
}

export function projector(canvas: HTMLCanvasElement, transparent = false): Pen | null {
  const gl = canvas.getContext("webgl2", {
    alpha: transparent,
    antialias: true,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    failIfMajorPerformanceCaveat: true,
  })
  if (!gl) return null
  if (gl.getContextAttributes()?.antialias) {
    try {
      return batch(gl, canvas, transparent)
    } catch (error) {
      gl.getExtension("WEBGL_lose_context")?.loseContext()
      throw error
    }
  }
  gl.getExtension("WEBGL_lose_context")?.loseContext()
  return null
}

function batch(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement, transparent: boolean): Pen {
  const program = gl.createProgram()
  if (!program) throw Error("No WebGL program")
  for (const [source, kind] of [
    [vertex, gl.VERTEX_SHADER],
    [fragment, gl.FRAGMENT_SHADER],
  ] as const) {
    const shader = gl.createShader(kind)
    if (!shader) throw Error("No WebGL shader")
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    throw Error("Failed to link the cover shaders")
  }
  gl.useProgram(program)
  const size = gl.getUniformLocation(program, "size")
  const clip = gl.getUniformLocation(program, "clipBox")
  const round = gl.getUniformLocation(program, "radius")
  // The sampler slots correspond to the paint modes 3 through 8 above.
  const uniforms = ["strips", "floorLight", "people", "bodies", "focus", "still", "equipment"]
  const sources: (Plate | undefined)[] = []
  const textures = uniforms.map((name, i) => {
    const tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + i)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE)
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      i === 0 ? 256 : 1,
      i === 0 ? 256 : 1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    )
    gl.uniform1i(gl.getUniformLocation(program, name), i)
    return tex
  })
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  if (transparent) gl.clearColor(0, 0, 0, 0)
  else gl.clearColor(23 / 255, 61 / 255, 190 / 255, 1)
  const points = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, points)
  const indices = gl.createBuffer()
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices)
  // Position, texture coordinate, four paint channels, material.
  const stride = 9
  for (const [i, n, start] of [
    [0, 2, 0],
    [1, 2, 2],
    [2, 4, 4],
    [3, 1, 8],
  ]) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride * 4, start * 4)
  }
  let verts = new Float32Array(65536 * stride),
    tris = new Uint32Array(65536 * 3)
  const lut = new Uint8ClampedArray(256 * 256 * 4)
  let v = 0,
    f = 0,
    rows = 0
  let m = [1, 0, 0, 1, 0, 0],
    path = new Trace()
  let mode = 0,
    red = 0,
    green = 0,
    blue = 0,
    alpha = 1
  let u0 = 0,
    v0 = 0,
    dx = 0,
    dy = 0
  let hull: number[] | undefined
  const pen = {
    contour: () => new Trace(),
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high" as const,
    canvas,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: "round" as const,
    lineJoin: "round" as const,
    fillStyle: "#173dbe" as Ink,
    strokeStyle: "#173dbe" as Ink,
    save() {
      stack.push({
        m,
        hull,
        alpha: pen.globalAlpha,
        lineWidth: pen.lineWidth,
        fill: pen.fillStyle,
        stroke: pen.strokeStyle,
      })
    },
    restore() {
      const state = stack.pop()!
      m = state.m
      hull = state.hull
      pen.globalAlpha = state.alpha
      pen.fillStyle = state.fill
      pen.strokeStyle = state.stroke
      pen.lineWidth = state.lineWidth
    },
    getTransform() {
      return { a: m[0], b: m[1] }
    },
    setTransform(...args: number[]) {
      m = args
    },
    transform(a: number, b: number, c: number, d: number, x: number, y: number) {
      const [A, B, C, D, X, Y] = m
      m = [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * x + C * y + X, B * x + D * y + Y]
    },
    translate(x: number, y: number) {
      pen.transform(1, 0, 0, 1, x, y)
    },
    scale(x: number, y: number) {
      pen.transform(x, 0, 0, y, 0, 0)
    },
    createLinearGradient(x: number, y: number, ex: number, ey: number) {
      const u = ex - x,
        v = ey - y,
        n = 1 / Math.max(1e-18, u * u + v * v)
      return new Light(x, y, u * n, v * n)
    },
    createRadialGradient(x: number, y: number, _r: number, ex: number, ey: number, r: number) {
      return new Light(x, y, (ex - x) / r, (ey - y) / r, r)
    },
    beginPath() {
      path = new Trace()
    },
    moveTo(x: number, y: number) {
      path.moveTo(x, y)
    },
    lineTo(x: number, y: number) {
      path.lineTo(x, y)
    },
    arc(x: number, y: number, r: number, a: number, b: number) {
      path.arc(x, y, r)
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      path.quadraticCurveTo(cx, cy, x, y)
    },
    rect(x: number, y: number, w: number, h: number) {
      pen.roundRect(x, y, w, h, 0)
    },
    roundRect(x: number, y: number, w: number, h: number, r: number) {
      const hw = w * 0.5 * m[0],
        hh = h * 0.5 * m[3]
      win = [x * m[0] + m[4] + hw, canvas.height - (y * m[3] + m[5] + hh), hw, hh, r * m[0]]
    },
    clip(shape?: Contour) {
      hull = shape ? trace(shape).paths[0] : undefined
    },
    fillRect(x: number, y: number, w: number, h: number) {
      pen.fill(rectangle(x, y, w, h))
    },
    fill(source: Contour = path) {
      const shape = trace(source)
      if (pen.globalAlpha <= 0) return
      material(pen.fillStyle)
      for (const p of shape.paths) {
        const n = p.length
        if (n < 6) continue
        const base = v / stride
        reserve(n / 2)
        for (let i = 0; i < n; i += 2) point(p[i], p[i + 1])
        if (n === 6) tri(base, base + 1, base + 2)
        else if (n === 8) quad(base)
        else if (shape.circles) {
          for (let i = 2; i < n / 2; i++) tri(base, base + i - 1, base + i)
        } else for (const i of Earcut.triangulate(p)) tris[f++] = base + i
      }
    },
    stroke(source: Contour = path) {
      const shape = trace(source)
      if (pen.globalAlpha <= 0) return
      material(pen.strokeStyle)
      const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
      // Preserve projected coverage for fine threads as they become subpixel.
      const radius = 0.5 * Math.max(pen.lineWidth, 0.85 / scale)
      const coverage = Math.min(1, (pen.lineWidth * scale) / 0.85)
      alpha *= coverage
      if (mode === 0) {
        red *= coverage
        green *= coverage
        blue *= coverage
      }
      for (const p of shape.paths) {
        const n = p.length
        if (n < 4) continue
        reserve(n)
        let ux = 0,
          uy = 0
        for (let i = 0; i < n; i += 2) {
          const x = p[i],
            y = p[i + 1]
          let tx = ux,
            ty = uy
          if (i + 2 < n) {
            const a = p[i + 1] - p[i + 3],
              b = p[i + 2] - p[i],
              s = 1 / Math.max(1e-12, Math.sqrt(a * a + b * b))
            tx = a * s
            ty = b * s
          }
          if (!i) {
            ux = tx
            uy = ty
          }
          const s = radius / Math.max(0.5, 1 + tx * ux + ty * uy)
          const nx = (tx + ux) * s,
            ny = (ty + uy) * s
          point(x + nx, y + ny)
          point(x - nx, y - ny)
          if (i) {
            const j = v / stride - 4
            tri(j, j + 1, j + 2)
            tri(j + 1, j + 2, j + 3)
          }
          ux = tx
          uy = ty
        }
      }
    },
    equipment(image: HTMLImageElement, uv: Frame, size: Frame, pitch: number, turn: number) {
      // A single Cycles material sheet per variant. Bring it to the GPU
      // once, then let the same camera matrix move all of its parts.
      if (sources[6] !== image) {
        gl.activeTexture(gl.TEXTURE0 + 6)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
        gl.generateMipmap(gl.TEXTURE_2D)
        sources[6] = image
      }
      const [u, t, sw, sh] = uv
      const [x, y, w, h] = size
      mode = 8
      alpha = pen.globalAlpha
      red = Math.max(0, Math.log2(sw * image.naturalWidth / (w * Math.hypot(m[0], m[1]))) - .32)
      if (!pitch || !turn) {
        reserve(4)
        point(x, y, u, t)
        point(x + w, y, u + sw, t)
        point(x + w, y + h, u + sw, t + sh)
        point(x, y + h, u, t + sh)
        quad(v / stride - 4)
        return
      }
      // Reproject the circular lip separately from the barrel. At each
      // latitude the wall begins at the tangent to the new ellipse.
      const facets = 44
      const length = Math.cos(pitch + turn) / Math.cos(pitch)
      const lip = Math.sin(pitch), tilted = Math.sin(pitch + turn)
      reserve((facets + 3) * 4)
      for (let k = -1; k <= facets + 1; k++) {
        const a = Math.PI * (k / facets - .5)
        const r = k < 0 || k > facets ? 0 : .5 * Math.cos(a)
        const dy = k < 0 ? y : k > facets ? y + h : .5 * Math.sin(a)
        const from = r * lip, to = r * tilted
        const sy = t + sh * (dy - y) / h
        const column = (src: number, dst: number) => point(dst, dy, u + sw * (src - x) / w, sy)
        column(x, (x + from) * length - to)
        column(-from, -to)
        column(from, to)
        column(x + w, (x + w - from) * length + to)
        if (k >= 0) {
          const start = v / stride - 8
          for (let j = start; j < start + 3; j++) {
            tri(j, j + 1, j + 4)
            tri(j + 1, j + 5, j + 4)
          }
        }
      }
    },
    drawImage(source: Plate, ...args: number[]) {
      const [x, y, w, h] = args.slice(-4)
      const [sx, sy, sw, sh] = args.length === 8 ? args : [0, 0, source.width, source.height]
      // The light canvas and silhouette sheet change in place. The decoded
      // players, field mask and final photo are immutable source images.
      const i = hull
        ? 1
        : args.length === 8
          ? source instanceof HTMLCanvasElement
            ? 3
            : 2
          : source instanceof HTMLCanvasElement
            ? 4
            : 5
      if (sources[i] !== source || i === 1 || i === 3) {
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
        sources[i] = source
      }
      mode = i + 2
      alpha = pen.globalAlpha
      const corners = hull ?? [x, y, x + w, y, x + w, y + h, x, y + h]
      reserve(4)
      for (let j = 0; j < 8; j += 2) {
        const X = corners[j],
          Y = corners[j + 1]
        point(X, Y, (sx + (sw * (X - x)) / w) / source.width, (sy + (sh * (Y - y)) / h) / source.height)
      }
      quad(v / stride - 4)
    },
    resetPlates() {
      for (let i = 1; i < textures.length; i++) {
        if (!sources[i]) continue
        sources[i] = undefined
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      }
    },
    dispose() {
      sources.length = 0
      gl.useProgram(null)
      gl.deleteProgram(program)
      gl.deleteBuffer(points)
      gl.deleteBuffer(indices)
      for (const t of textures) gl.deleteTexture(t)
      if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext()
    },
    finish() {
      const w = canvas.width,
        h = canvas.height
      gl.viewport(0, 0, w, h)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform2f(size, w, h)
      gl.uniform4f(clip, win[0], win[1], win[2], win[3])
      gl.uniform1f(round, win[4])
      if (rows) {
        gl.activeTexture(gl.TEXTURE0)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          256,
          rows,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(lut.buffer, 0, rows * 1024)
        )
      }
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STREAM_DRAW, 0, v)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tris, gl.STREAM_DRAW, 0, f)
      gl.drawElements(gl.TRIANGLES, f, gl.UNSIGNED_INT, 0)
      v = f = rows = 0
      win = [0, 0, 65536, 65536, 0]
    },
  }
  let win = [0, 0, 65536, 65536, 0]
  const stack: { m: number[]; hull?: number[]; alpha: number; lineWidth: number; fill: Ink; stroke: Ink }[] = []
  function trace(outline: Contour) {
    if (!(outline instanceof Trace)) throw new TypeError("Mismatched projection path")
    return outline
  }
  function reserve(points: number) {
    if (v + points * stride > verts.length) {
      const a = new Float32Array(2 * verts.length)
      a.set(verts)
      verts = a
    }
    if (f + points * 3 > tris.length) {
      const a = new Uint32Array(2 * tris.length)
      a.set(tris)
      tris = a
    }
  }
  function rectangle(x: number, y: number, w: number, h: number) {
    const t = new Trace()
    t.paths.push([x, y, x + w, y, x + w, y + h, x, y + h])
    return t
  }
  function material(fill: Ink) {
    alpha = pen.globalAlpha
    if (fill instanceof Light) {
      if (fill.index < 0) {
        if (rows >= 256) throw Error("Cover gradient atlas full")
        fill.write(lut, rows++)
      }
      blue = (fill.index + 0.5) / 256
      u0 = fill.x
      v0 = fill.y
      if (fill.r) {
        mode = 2
        dx = dy = 1 / fill.r
        red = fill.u
        green = fill.v
      } else {
        mode = 1
        dx = fill.u
        dy = fill.v
      }
    } else {
      const [r, g, b, a] = rgba(String(fill))
      mode = 0
      alpha *= a
      red = (r * alpha) / 255
      green = (g * alpha) / 255
      blue = (b * alpha) / 255
    }
  }
  function point(x: number, y: number, u = 0, t = 0) {
    verts[v++] = m[0] * x + m[2] * y + m[4]
    verts[v++] = m[1] * x + m[3] * y + m[5]
    verts[v++] = mode === 1 ? (x - u0) * dx + (y - v0) * dy : mode === 2 ? (x - u0) * dx : u
    verts[v++] = mode === 2 ? (y - v0) * dy : t
    verts[v++] = red
    verts[v++] = green
    verts[v++] = blue
    verts[v++] = alpha
    verts[v++] = mode
  }
  function tri(a: number, b: number, c: number) {
    tris[f++] = a
    tris[f++] = b
    tris[f++] = c
  }
  function quad(a: number) {
    tri(a, a + 1, a + 2)
    tri(a, a + 2, a + 3)
  }
  return pen
}
