// The same court coordinates as the live illustration. Only the offline bake
// uses WebGL. Neither Three nor the model goes into the landing page bundle.
export function studio(T, width, height, set) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(width, height)
  renderer.setClearColor(0, 0)
  const scene = new T.Scene(), camera = new T.Camera()
  const V = (...p) => new T.Vector3(...p)
  const y = V(0, 1, 0)
  const blend = (a, b, t) => a.clone().lerp(b, t)
  const add = (a, x, y, z) => a.clone().add(V(x, y, z))
  const ball = new T.SphereGeometry(1, 24, 16)
  const shirt = new T.LatheGeometry([
    [0, -.095], [.14, -.06], [.168, -.035], [.152, .14], [.141, .36],
    [.155, .58], [.184, .8], [.187, .925], [.168, 1.016], [.066, 1.092], [0, 1.092],
  ].map(([x, y]) => new T.Vector2(x, y)), 32)
  const tubes = new Map(), actors = new T.Group()
  scene.add(actors)
  const materials = new Map()
  const kit = set?.kit ?? [
    [0x94baff, 0x7da0eb, 0xc3deff], [0xb2d0ff, 0x8db0f7, 0xd1e8ff],
    [0xcbdfff, 0xaeccff, 0xe9f3ff], [0xaaf462, 0x90d657, 0xcaff8c],
  ]
  function material(color) {
    if (!materials.has(color))
      materials.set(color, new T.MeshStandardMaterial({ color, roughness: .63, side: T.FrontSide }))
    return materials.get(color)
  }
  function place(geometry, p, color, a = 1, b = 1, c = 1) {
    const mesh = new T.Mesh(geometry, material(color))
    mesh.position.copy(p)
    mesh.scale.set(a, b, c)
    mesh.frustumCulled = false
    mesh.castShadow = !!set
    actors.add(mesh)
    return mesh
  }
  function sphere(p, r, color, sy = 1, sz = 1) {
    return place(ball, p, color, r, r * sy, r * sz)
  }
  function bone(a, b, r, s, color, caps = true) {
    const axis = b.clone().sub(a), h = axis.length()
    if (h < 1e-5) return
    const ratio = s / r
    if (!tubes.has(ratio)) tubes.set(ratio, new T.CylinderGeometry(ratio, 1, 1, 18))
    const m = place(tubes.get(ratio), blend(a, b, .5), color, r, h, r)
    m.quaternion.setFromUnitVectors(y, axis.normalize())
    if (caps) {
      sphere(a, r, color)
      sphere(b, s, color)
    }
    return m
  }
  function racket(a, b, far, color) {
    const axis = b.clone().sub(a).normalize()
    const cross = (far ? V(-1, 0, 0) : V(-.47, .88, .1)).cross(axis).normalize()
    const rim = (u, v) => b.clone().addScaledVector(axis, .125 * u).addScaledVector(cross, .093 * v)
    bone(a, rim(-1, 0), .01, .008, color, false)
    for (let i = 0; i < 32; i++) {
      const t = i * Math.PI / 16, d = Math.PI / 16
      bone(rim(Math.cos(t), Math.sin(t)), rim(Math.cos(t+d), Math.sin(t+d)), .0078, .0078, color, false)
    }
    for (let i = -4; i <= 4; i++) {
      const u = i * .2, v = Math.sqrt(1 - u * u)
      bone(rim(u, -v), rim(u, v), .0018, .0018, color, false)
      bone(rim(v, u), rim(-v, u), .0018, .0018, color, false)
    }
  }
  // Body lengths, in metres, follow the original keyed joints. Garments and
  // shoes move with their limbs, including ankle lift on the lunge.
  function player(points, id) {
    const p = points.map(j => V(...j))
    const [main, shade, light] = kit[id]
    const shoulder = blend(p[1], p[2], .5), hip = blend(p[7], p[8], .5)
    const dir = id < 2 ? 1 : -1
    const torso = shoulder.clone().sub(hip)
    const up = torso.clone().normalize(), across = p[2].clone().sub(p[1]).normalize()
    const fwd = up.clone().cross(across).normalize()
    const right = fwd.clone().cross(up).normalize()
    const axes = new T.Matrix4().makeBasis(right, up, fwd.clone().negate())
    const jersey = place(shirt, hip, main, 1, torso.length(), .65)
    jersey.setRotationFromMatrix(axes)
    const base = sphere(hip, .17, shade, .77, .64)
    base.setRotationFromMatrix(axes)
    bone(p[1], p[2], .062, .062, main)
    bone(shoulder, p[0], .065, .053, shade)
    const head = p[0]
    sphere(head, .094, main, 1.06, 1.25)
    sphere(add(head, 0, .04 * dir, -.043), .063, main, .99, 1.07)
    sphere(add(head, 0, .095 * dir, -.012), .019, main, 1, 1.31)
    sphere(add(head, 0, -.021 * dir, .039), .098, shade, 1.02, .92)
    if (id % 2) {
      const tie = add(head, 0, -.102 * dir, .032), knot = add(tie, 0, -.04 * dir, -.024)
      bone(tie, knot, .032, .046, shade)
      bone(knot, add(knot, .031, -.04 * dir, id === 1 ? -.116 : -.084), .044, .024, shade)
    }
    for (let j = 0; j < 2; j++) {
      const a = p[1+j], b = p[3+j], wrist = p[5+j]
      bone(a, b, .057, .041, main)
      bone(a, blend(a, b, .46), .072, .065, main, false)
      sphere(a, .071, main)
      bone(b, blend(b, wrist, .26), .042, .045, main)
      bone(blend(b, wrist, .26), wrist, .045, .027, main)
      bone(wrist, j ? blend(wrist, p[13], .087) : blend(b, wrist, 1.22), .033, .04, main)
      const thigh = p[7+j], knee = p[9+j], foot = p[11+j]
      bone(thigh, knee, .094, .053, main)
      bone(thigh, blend(thigh, knee, .42), .104, .094, shade, false)
      sphere(thigh, .104, shade)
      const calf = blend(knee, foot, .36)
      bone(knee, calf, .052, .056, main)
      bone(calf, foot, .056, .031, main)
      const rise = Math.max(0, foot.z - .087)
      const fly = Math.min(1, rise * 7.5)
      const yaw = V(dir * (j ? -.21 : .21) + (foot.x - knee.x) * 2.4 * fly, dir * (1 - .4 * fly), 0).normalize()
      const heel = foot.clone().addScaledVector(yaw, -.044).setZ(.047 + 1.06 * rise)
      const toe = foot.clone().addScaledVector(yaw, .15 - rise * .33).setZ(.035 + .24 * rise)
      bone(heel, foot, .045, .04, light)
      bone(heel, toe, .049, .035, light)
      bone(foot, blend(heel, toe, .67), .042, .039, light)
    }
    racket(p[6], p[13], id < 2, light)
  }
  function sun(x, y, z, intensity, color = 0xffffff) {
    const light = new T.DirectionalLight(color, intensity)
    light.position.set(x, y, z)
    scene.add(light)
  }
  if (set) set.install(scene, renderer)
  else {
    scene.add(new T.HemisphereLight(0xfffdff, 0x98b3ff, 1.88))
    sun(-5, 1, 10, 2.85)
    sun(3, -6, 2, 1.75, 0xd6e8ff)
    sun(-3, 5, 1, .66, 0xe7eeff)
  }
  // Fit the projective transform exactly at the origin and ±1 m on each
  // axis. This also handles the measured pixel shear during the last orbit.
  function project(view) {
    const o = [3.05, 6.7, 0], root = view(...o)
    const columns = o.map((_, i) => {
      const a = [...o], b = [...o]
      a[i]++
      b[i]--
      const p = view(...a), q = view(...b)
      const u = Math.hypot(p.x - root.x, p.y - root.y), v = Math.hypot(q.x - root.x, q.y - root.y)
      const k = (v - u) / (v + u)
      return [2 * ((1+k) * p.x - root.x) - k, k - 2 * ((1+k) * p.y - root.y), k, k]
    })
    const mat = new T.Matrix4().fromArray([...columns.flat(), 2 * root.x - 1, 1 - 2 * root.y, 0, 1])
    // Positive court Y points down in the footage. Counter the handedness
    // change before back-face culling and undo it after rasterization.
    mat.premultiply(new T.Matrix4().makeScale(1, -1, 1))
    camera.projectionMatrix.copy(mat.multiply(new T.Matrix4().makeTranslation(-o[0], -o[1], 0)))
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
  }
  const upright = document.createElement('canvas')
  upright.width = width
  upright.height = height
  const screen = upright.getContext('2d')
  screen.setTransform(1, 0, 0, -1, 0, height)
  screen.globalCompositeOperation = 'copy'
  renderer.autoClear = false
  return (view, poses, pivots) => {
    renderer.clear()
    renderer.setScissorTest(true)
    const columns = pivots ? 4 : 1
    for (let i = 0; i < columns; i++) {
      actors.clear()
      if (pivots) {
        player(poses[i], i)
        const { x, y, w, h } = pivots[i]
        project((...position) => {
          const point = view(...position)
          return { x: (point.x * 848 - x) / w, y: (point.y * 478 - y) / h }
        })
      } else {
        poses.forEach(player)
        project(view)
      }
      renderer.setViewport(i * width / columns, 0, width / columns, height)
      renderer.setScissor(i * width / columns, 0, width / columns, height)
      renderer.render(scene, camera)
    }
    renderer.setScissorTest(false)
    screen.drawImage(renderer.domElement, 0, 0)
    return upright
  }
}
