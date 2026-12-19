// Offline shoot for the camera selector. Keep all geometry in court metres,
// including the posts, so a change of side only moves the lens.
import { studio } from './studio.mjs'

const width = 6.1, length = 13.4, rim = .19
const cx = width / 2, cy = length / 2

function lens(t) {
  const yaw = t * 1.398, elevation = .245 + .265 * t
  const ca = Math.cos(yaw), sa = Math.sin(yaw)
  const cb = Math.cos(elevation), sb = Math.sin(elevation)
  const distance = 16.8 + 11.6 * t
  const project = (x, y, z) => {
    const right = (x - cx) * ca + (y - cy) * sa
    const along = (y - cy) * ca - (x - cx) * sa
    const depth = 1 - (along * cb + z * sb) / distance
    return [right / depth, (along * sb - z * cb) / depth * 16 / 9]
  }
  // Stabilise the frame on the actual outside of the slab. The ends have
  // a slightly different field of view, but identical horizontal margins.
  const a = project(-rim, -rim, 0)[0], b = project(-rim, length + rim, 0)[0]
  const c = project(width + rim, length + rim, 0)[0]
  // Ease past the corners where the leftmost and rightmost points change.
  const left = (a + b - Math.hypot(a - b, .62)) / 2
  const right = (b + c + Math.hypot(b - c, .62)) / 2
  const top = project(width + rim, -rim, 1.29)[1]
  const bottom = project(-rim, length + rim, -.22)[1]
  const scale = .896 / (right - left)
  return (x, y, z = 0) => {
    const [u, v] = project(x, y, z)
    return { x: .5 + (u - (left + right) / 2) * scale, y: .5 + (v - (top + bottom) / 2) * scale }
  }
}

function mat(T, blue, players) {
  const canvas = document.createElement('canvas')
  canvas.width = 2048
  canvas.height = 4096
  const ctx = canvas.getContext('2d')
  ctx.scale(canvas.width / (width + 2 * rim), canvas.height / (length + 2 * rim))
  ctx.translate(rim, rim)
  const wash = ctx.createLinearGradient(-1, 0, 7, length)
  wash.addColorStop(0, blue ? '#1b41ba' : '#103e2b')
  wash.addColorStop(.44, blue ? '#355bda' : '#2a7f4a')
  wash.addColorStop(1, blue ? '#2348b9' : '#0b4224')
  ctx.fillStyle = wash
  ctx.fillRect(-rim, -rim, width + 2 * rim, length + 2 * rim)
  ctx.save()
  ctx.translate(4.7, 9.54)
  ctx.rotate(-.53)
  ctx.scale(3.2, 4.85)
  const reflection = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
  reflection.addColorStop(0, blue ? '#a4dcff51' : '#c8ffc437')
  reflection.addColorStop(1, '#ffffff00')
  ctx.fillStyle = reflection
  ctx.fillRect(-1, -1, 2, 2)
  ctx.restore()
  // Paint regulation doubles and singles markings in world coordinates.
  ctx.strokeStyle = blue ? '#e5f1ff' : '#f7f8e9'
  ctx.lineWidth = .044
  ctx.strokeRect(.022, .022, width - .044, length - .044)
  ctx.beginPath()
  for (const x of [.46, width - .46]) { ctx.moveTo(x, 0); ctx.lineTo(x, length) }
  for (const y of [.76, cy - 1.98, cy + 1.98, length - .76]) { ctx.moveTo(0, y); ctx.lineTo(width, y) }
  for (const d of [-1, 1]) { ctx.moveTo(cx, cy + 1.98 * d); ctx.lineTo(cx, cy + cy * d) }
  ctx.stroke()
  function contact(x, y, radius, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius)
    g.addColorStop(0, 'rgba(0,12,24,' + alpha + ')')
    g.addColorStop(1, 'rgba(0,12,24,0)')
    ctx.fillStyle = g
    ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius)
  }
  for (const pose of players) {
    contact(...pose[7].slice(0, 2), .91, .21)
    for (const [x, y, z] of pose.slice(11, 13)) contact(x, y, .26, Math.max(0, .66 - 2 * z))
  }
  for (const x of [0, width]) contact(x, cy, .39, .55)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.flipY = false
  texture.anisotropy = 8
  return texture
}

export function guide(T, RoundedBox, poses, blue) {
  // Stage the four players for a clear view of both pairs from either end.
  // This is a framing illustration, independent of the measured replay.
  const marks = [[1.38, 1.92], [4.08, 4.65], [4.66, 11.04], [2.46, 8.67]]
  const players = poses.map((pose, i) => pose.map(([x, y, z]) =>
    [x - pose[0][0] + marks[i][0], y - pose[0][1] + marks[i][1], z]))
  const kit = blue ? undefined : [
    [0x93cba0, 0x64ab84, 0xfafff7], [0xa4dbab, 0x7bbb8d, 0xffffff],
    [0xf8f8ed, 0xd5ddd4, 0xffffff], [0xb2ff61, 0x89e044, 0xe7ffb8],
  ]
  function install(scene, renderer) {
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
    const sun = new T.DirectionalLight(0xfffcf6, 2.45)
    sun.target.position.set(cx, cy, 0)
    sun.position.set(cx - 5, cy - 5, 9)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: .5, far: 26 })
    sun.shadow.camera.updateProjectionMatrix()
    Object.assign(sun.shadow, { radius: 5, bias: -.00023, normalBias: .009, intensity: .72 })
    const bounce = new T.DirectionalLight(blue ? 0xd3eaff : 0xe1f8e5, 1.19)
    bounce.position.set(6, 3, 1)
    scene.add(sun, sun.target, bounce, new T.HemisphereLight(0xffffff, blue ? 0x92b0ff : 0xa9ceb3, 1.8))
    const material = color => new T.MeshStandardMaterial({ color, roughness: .82 })
    function put(geometry, surface, x, y, z) {
      const obj = new T.Mesh(geometry, surface)
      obj.position.set(x, y, z)
      scene.add(obj)
      return obj
    }
    const black = material(blue ? 0x0b2052 : 0x0a2919)
    const metal = material(0xd0d9ce)
    const w = width + 2 * rim, h = length + 2 * rim
    put(new RoundedBox(w + .06, h + .06, .20, 4, .04), material(blue ? 0x183490 : 0x144b2c), cx, cy, -.112)
    const map = mat(T, blue, players)
    put(new T.PlaneGeometry(w, h), new T.MeshStandardMaterial({ map, roughness: .92 }), cx, cy, 0).receiveShadow = true
    for (const x of [0, width]) {
      put(new RoundedBox(.235, .35, .1, 4, .035), black, x, cy, .05).castShadow = true
      put(new RoundedBox(.128, .15, .16, 3, .021), metal, x, cy, .145).castShadow = true
      const post = put(new T.CylinderGeometry(.032, .032, 1.37, 24), metal, x, cy, .878)
      post.rotation.x = Math.PI / 2
      post.castShadow = true
    }
    // A translucent woven panel lets the far pair read through the net.
    const net = document.createElement('canvas')
    net.width = 2048
    net.height = 256
    const brush = net.getContext('2d')
    brush.fillStyle = 'rgba(0,18,24,.14)'
    brush.fillRect(0, 0, net.width, net.height)
    brush.fillStyle = 'rgba(0,12,18,.48)'
    for (let x = 0; x < net.width; x += 24) brush.fillRect(x, 0, 5, net.height)
    for (let y = 0; y < net.height; y += 24) brush.fillRect(0, y, net.width, 5)
    const cloth = new T.MeshBasicMaterial({ map: new T.CanvasTexture(net), side: T.DoubleSide, transparent: true })
    put(new T.PlaneGeometry(width, .76), cloth, cx, cy, 1.155).rotation.x = Math.PI / 2
    put(new RoundedBox(width, .021, .049, 2, .009), material(0xfaf8ed), cx, cy, 1.531).castShadow = true
  }
  const image = document.createElement('canvas')
  image.width = 2880
  image.height = 1620
  const ctx = image.getContext('2d')
  const render = studio(T, image.width, image.height, { kit, install })
  return i => {
    const t = i / 48
    const view = lens(t * t * (3 - 2 * t))
    // Only the slab casts a shadow outside the scene. The net and players
    // retain the actual multisample coverage of their silhouettes.
    ctx.clearRect(0, 0, image.width, image.height)
    ctx.save()
    ctx.shadowColor = 'rgba(0,27,17,.27)'
    ctx.shadowBlur = 47
    ctx.fillStyle = 'rgba(0,27,17,.75)'
    ctx.beginPath()
    for (const [x, y] of [[0, 0], [width, 0], [width, length], [0, length]]) {
      const p = view(x, y, -.245)
      ctx.lineTo(p.x * image.width, p.y * image.height)
    }
    ctx.fill()
    ctx.restore()
    ctx.drawImage(render(view, players), 0, 0)
    return image
  }
}
