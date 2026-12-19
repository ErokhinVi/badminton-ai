"""Potok still life. Cycles product models in units of one tube diameter.

Blender in background/factory mode. No user preferences or file are modified.
The opening view uses separate orthographic objects, leaving the camera free
to fly through them and the match playback independent from this offline job.
"""
import argparse
import math
import random
import sys
from math import cos, sin, pi, tau, radians, sqrt, exp
from pathlib import Path

import bpy
from mathutils import Vector

parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("objects", nargs="+")
parser.add_argument("--samples", type=int, default=24)
parser.add_argument("--scale", type=float, default=1.0)
parser.add_argument("--device", choices=["CPU", "OPTIX", "CUDA"], default="CPU")
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
args.out.mkdir(parents=True, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = args.samples
scene.cycles.use_denoising = True
scene.cycles.use_adaptive_sampling = False
scene.cycles.max_bounces = 5
scene.cycles.diffuse_bounces = 3
scene.cycles.glossy_bounces = 3
scene.cycles.transparent_max_bounces = 8
scene.cycles.sample_clamp_indirect = 3
scene.render.film_transparent = True
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.render.image_settings.color_depth = "16"
scene.render.image_settings.compression = 12
scene.render.resolution_percentage = 100
scene.render.use_persistent_data = True
scene.view_settings.view_transform = "Khronos PBR Neutral"
if args.device != "CPU":
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = args.device
    prefs.get_devices()
    for dev in prefs.devices:
        dev.use = dev.type == args.device
    if not any(d.use for d in prefs.devices):
        raise RuntimeError(f"No {args.device} device")
    scene.cycles.device = 'GPU'

def rgb(value):
    def linear(channel):
        v = channel / 255
        return v / 12.92 if v < .04045 else ((v + .055) / 1.055) ** 2.4
    return (*(linear(i) for i in bytes.fromhex(value)), 1.0)

def link_object(name, data, parent=None):
    item = bpy.data.objects.new(name, data)
    scene.collection.objects.link(item)
    item.parent = parent
    return item

def group(name, parent=None):
    return link_object(name, None, parent)

def material(name, color, rough=.42, *, coat=0, metallic=0, grain=0, texture=None, scatter=0):
    mat = bpy.data.materials.new(name)
    nodes = mat.node_tree.nodes
    wire = mat.node_tree.links.new
    bs = nodes["Principled BSDF"]
    bs.inputs['Base Color'].default_value = rgb(color)
    bs.inputs['IOR'].default_value = 1.46
    bs.inputs['Roughness'].default_value = rough
    bs.inputs['Coat Weight'].default_value = coat
    bs.inputs['Coat Roughness'].default_value = rough * .69
    bs.inputs['Metallic'].default_value = metallic
    if texture:
        print_node = nodes.new("ShaderNodeTexImage")
        print_node.image = bpy.data.images.load(str(args.out / texture), check_existing=True)
        print_node.interpolation = 'Cubic'
        wire(print_node.outputs["Color"], bs.inputs["Base Color"])
    if grain:
        tex = nodes.new("ShaderNodeTexCoord")
        paper = nodes.new("ShaderNodeTexNoise")
        paper.inputs["Scale"].default_value = 114
        paper.inputs["Detail"].default_value = 2.
        wire(tex.outputs["Object"], paper.inputs["Vector"])
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = grain
        bump.inputs["Distance"].default_value = .0022
        wire(paper.outputs["Fac"], bump.inputs["Height"])
        wire(bump.outputs["Normal"], bs.inputs["Normal"])
        wire(bump.outputs["Normal"], bs.inputs["Coat Normal"])
    if scatter:
        translucent = nodes.new("ShaderNodeBsdfTranslucent")
        translucent.inputs["Color"].default_value = rgb(color)
        mix = nodes.new("ShaderNodeMixShader")
        mix.inputs[0].default_value = scatter
        wire(bs.outputs[0], mix.inputs[1])
        wire(translucent.outputs[0], mix.inputs[2])
        wire(mix.outputs[0], nodes["Material Output"].inputs["Surface"])
    return mat

def mesh(name, parent, verts, faces, mat, uv=None, smooth=True):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    data.update()
    data.materials.append(mat)
    if uv:
        layer = data.uv_layers.new(name="Varnish")
        coords = [c for ix in data.loops for c in uv[ix.vertex_index]]
        layer.data.foreach_set("uv", coords)
    if smooth:
        data.polygons.foreach_set('use_smooth', [True] * len(faces))
    return link_object(name, data, parent)

def grid(name, parent, rows, columns, point, mat, uv=False):
    verts, faces, coords = [], [], []
    for i in range(rows + 1):
        for j in range(columns + 1):
            u, v = i / rows, j / columns
            verts.append(point(u, v))
            if uv:
                coords.append((u, v))
            if i and j:
                d = i * (columns + 1) + j
                faces.append((d - columns - 2, d - 1, d, d - columns - 1))
    return mesh(name, parent, verts, faces, mat, coords)

def lathe(name, parent, profile, mat, n=224, rib=0):
    def point(u, v):
        x, r = profile[round(u * (len(profile) - 1))]
        phi = (v - .5) * tau
        r += rib * cos(150 * phi)
        return x, r * sin(phi), r * cos(phi)
    return grid(name, parent, len(profile) - 1, n, point, mat)

def seam(name, parent, paths, radius, mat, depth=2):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = radius
    curve.bevel_resolution = depth
    curve.resolution_u = 1
    curve.use_fill_caps = True
    curve.materials.append(mat)
    for path in paths:
        spline = curve.splines.new('POLY')
        spline.points.add(len(path) - 1)
        for p, coord in zip(spline.points, path):
            p.co = (*coord[:3], 1)
            if len(coord) == 4:
                p.radius = coord[3]
    return link_object(name, curve, parent)

def light(name, at, target, w, h, power, color, angle=0):
    lamp = bpy.data.lights.new(name, 'AREA')
    lamp.shape = 'RECTANGLE'
    lamp.size = w
    lamp.size_y = h
    lamp.energy = power
    lamp.color = rgb(color)[:3]
    item = link_object(name, lamp)
    item.location = at
    item.rotation_euler = (Vector(target) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()
    item.rotation_euler.rotate_axis('Z', radians(angle))

def studio(center, dark=False, tilt=0):
    scene.world = bpy.data.worlds.new("Cyclorama")
    env = scene.world.node_tree.nodes.get("Background")
    env.inputs['Color'].default_value = rgb('dfe8df' if dark else 'fff9f3')
    env.inputs['Strength'].default_value = .15 if dark else .347
    camera = bpy.data.cameras.new("Product")
    camera.type = 'ORTHO'
    camera.clip_start = .1
    camera.clip_end = 48
    scene.camera = link_object("Product", camera)
    scene.camera.location = (center, 0, 14)
    def softbox(name, x, y, z, w, h, power, color, skew=0):
        a = radians(tilt)
        dx, dy = cos(a) * x - sin(a) * y, x * sin(a) + y * cos(a)
        light(name, (center + dx, dy, z), (center, 0, -1), w, h, power, color, skew)
    softbox("Window", 2.3, 6.1, 2.6, 6, 4.2, 428, 'fff7ef', 16)
    softbox("Ceiling bounce", 1.2, 2.9, -.86, 6, 3.2, 201, 'fff9f9', 8)
    softbox("Silk strip", 1.121, 2.51, 5.86, 7.5, 1.24, 49, 'fffcf5', -10)
    softbox("Fill card", -2.46, -2.3, 3.1, 5.3, 3.2, 88, 'ebdfff', 7)
    softbox("Rim", 2.7, -3.1, -3.4, 6.4, 2.1, 231 if dark else 135, 'ccf2d5', -9)
    if dark:
        softbox("Backlight", -2.6, .29, -3.2, 2.2, 1.8, 185, "fff6da")

def view(x, y, w, h, resolution):
    side = args.scale * resolution
    scene.render.resolution_x = round(w * side)
    scene.render.resolution_y = round(h * side)
    scene.camera.data.ortho_scale = max(w, h)
    scene.camera.location.x = x + w / 2
    scene.camera.location.y = y + h / 2

def lid(root, color):
    # Injection-moulded plug, rolled lip and shallow knurling.
    mat = material("Matte polypropylene", color, .72, grain=.32)
    lathe("Plug", root, [(.143, .46), (.143, .478), (.138, .48), (.001, .481),
                         (-.001, .502), (-.004, .506), (-.032, .506),
                         (-.044, .499), (-.046, .491), (-.046, .453),
                         (-.042, .448), (-.034, .441), (-.032, .432),
                         (-.032, .392), (-.028, .387), (-.027, .38), (-.027, .001)], mat)
    lathe("Grip", root, [(-.039, .503), (-.037, .51), (-.006, .51), (-.005, .505)],
          mat, 900, .0028)
    lathe("Crown", root, [(-.044, .447), (-.048, .447), (-.049, .452),
                          (-.048, .459), (-.044, .462)], mat)

def tube(root, roll=0, closed=False, dark=False):
    length = 5.76
    card = material("Kraft inner", "815436", .78, grain=.61)
    edge = material("Cut fibers", "e4c49c", .74, grain=.53)
    # Uncoated stock has a broad diffuse lobe. Keep the texture in the
    # paper normal so highlights never form a white stripe over the ink.
    label = material("Matte printed paper", "124022", .82, grain=.63,
                     texture="night.png" if dark else "sleeve.png")
    label.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = .28
    if dark:
        nodes = label.node_tree.nodes
        output = nodes["Image Texture"].outputs["Color"]
        wire = label.node_tree.links.new
        strength = nodes.new("ShaderNodeMath")
        strength.operation = 'MULTIPLY'
        strength.inputs[1].default_value = .12
        wire(output, strength.inputs[0])
        main = nodes["Principled BSDF"]
        wire(strength.outputs[0], main.inputs['Metallic'])
        bevel = nodes.new("ShaderNodeBump")
        bevel.inputs["Strength"].default_value = .73
        bevel.inputs["Distance"].default_value = .00133
        wire(output, bevel.inputs["Height"])
        wire(nodes["Bump"].outputs["Normal"], bevel.inputs["Normal"])
        wire(bevel.outputs["Normal"], main.inputs["Normal"])
    def wrap(u, v):
        theta = (v - .5) * tau + radians(roll)
        return u * length, .5 * sin(theta), .5 * cos(theta)
    grid("Print", root, 6, 512, wrap, label, uv=True)
    lathe("Raw roll", root, [(length, .499), (length + .003, .498),
                              (length + .003, .482), (length, .477), (.003, .477)], card, 320)
    lathe("Cut edge", root, [(.009, .477), (.002, .477), (0, .48),
                               (-.0008, .492), (0, .499), (.002, .5)], edge, 320)
    lathe("Paper edge", root, [(length - .003, .5), (length + .004, .5003),
                               (length + .006, .497), (length + .006, .481)],
          material("Rolled paper", "25532b", .78), 320)
    body = material("Base", "173b20", .54)
    lathe("Disk", root, [(length - .02, .479), (length - .02, .0001)], body)
    if closed:
        lid(root, "17351d")

def shuttle(root, dark=False, twist=0):
    # A feather shuttle measures about 88 x 65 mm; the tube has a 70 mm bore.
    rng = random.Random(305)
    cork = material('Kid leather', 'fff9ee', .6, grain=.75, scatter=.045)
    lathe("Cork", root, [(.186 - .186 * cos(i * pi / 48), .186 * sin(i * pi / 48))
                          for i in range(25)] + [(.252, .187), (.278, .186), (.333, .179),
                                                (.344, .172), (.346, .001)], cork, 192)
    satin = material('Binding', '288636' if dark else '289637', .33, coat=.18, grain=.34)
    lathe("Ribbon", root, [(.229, .185), (.23, .1887), (.234, .19), (.267, .19),
                            (.327, .182), (.33, .181), (.331, .174)], satin)
    lathe("Lap", root, [(.232, .19), (.234, .1909), (.238, .1909), (.239, .19)], satin)
    shaft = material('Rachis', 'f1e8cd', .47, scatter=.132)
    thread = material('Linen', 'f4edd4', .75, grain=.25)
    vane = [material('Down', color, .64, grain=.22, scatter=.27) for color in
            ['fffdfa', 'fefbf8', 'fffdf6', 'f5f2ee']]
    barbs = material('Barbs', 'eee6da', .66, scatter=.31)
    pos = []
    for i in range(16):
        a = i * tau / 16 + twist + rng.uniform(-.015, .015)
        flare = rng.uniform(-.01, .01)
        stride = rng.uniform(-.021, .016)
        bend = rng.uniform(-.047, -.013)
        roll = rng.uniform(.26, .34)
        initial = rng.uniform(-.01, .01)
        def quill(u, a=a, flare=flare, stride=stride, bend=bend):
            x = .325 + (.959 + stride) * u
            r = .146 + (.304 + flare) * u - .015 * sin(pi * u)
            phi = a + bend * u - .098 * u * u
            return x, r, phi
        pos.append(quill)
        def surface(u, v, r_offset=0):
            x, r, phi = quill(u)
            r += v * roll - 2.67 * v * v + r_offset
            return x - .071 * v, r * sin(phi) + v * cos(phi), r * cos(phi) - v * sin(phi)
        def feather(f, v):
            width = (v * 2 - 1)
            start = .372 + initial + (.104 if width < 0 else .13) * abs(width) ** 1.77
            tip = 1 - (.077 if width < 0 else .068) * abs(width) ** 1.62
            u = start + f * (tip - start)
            size = (.053 + .061 * u) * (1 if width > 0 else .96)
            return surface(u, width * size)
        grid("Vane", root, 22, 14, feather, rng.choice(vane))
        seam("Shaft", root, [[(*surface(j / 36, 0, -.002), 1.18 - (j / 36) ** 1.5 * 1.125)
                              for j in range(37)]], .0128, shaft)
        # Fine interlocking barbs catch light differently on each face.
        lines = []
        for j in range(74):
            u = .397 + j * .0079
            for sign in (-1, 1):
                line = []
                for k in range(7):
                    v = k / 6
                    t = u + .068 * v
                    if t > 1 - (.09 if sign < 0 else .069) * v ** 1.38 or t < .383 + .127 * v ** 1.77:
                        break
                    line.append((*surface(t, v * (.051 + .058 * t) * sign, .0002), 1 - v * .63))
                if len(line) > 1:
                    lines.append(line)
        seam("Barbs", root, lines, .00087, barbs, 1)
    for u in (.105, .238):
        points = []
        for j in range(321):
            x, r, a = pos[(j // 20) % 16](u)
            phi = a + (j % 20) * tau / 320
            r += .014 - .011 * sin(phi * 8 - twist * 8) ** 2
            points.append((x, r * sin(phi), r * cos(phi)))
        seam("Binding", root, [points], .008, thread)
        knots = []
        for axis in pos:
            x, r, phi = axis(u)
            knots.append([(x + .006 * sin(j * pi / 16), r * sin(phi) + .016 * sin(j * pi / 8),
                           r * cos(phi) + .016 * cos(j * pi / 8)) for j in range(17)])
        seam("Knots", root, knots, .005, thread)

def racket(root):
    # Tapered isometric head, hollow graphite section, separate grommets,
    # tensioned strings woven above and below each intersection.
    green = material('Graphite', '103527', .28, metallic=.29, coat=.6)
    lime = material('Paint', '9edd42', .25, metallic=.14, coat=.54)
    bone = material('Pinstripe', 'fff9da', .31, coat=.29)
    channel = material('Channel', '081a16', .59, grain=.13)
    string = material('Multifilament', 'fffdeb', .49, scatter=.14)
    power, wide, high = .919, 1.387, 1.84
    def shape(v):
        return math.copysign(abs(v) ** power, v)
    def frame(t):
        y = shape(sin(t))
        return wide * (1 + y * .065) * shape(cos(t)), high * y
    def profile(t, face, shift=0.):
        x, y = frame(t)
        x1, y1 = frame(t + .0007)
        a = math.atan2(y1 - y, x1 - x) - pi / 2
        radius = (.058 + shift) * shape(cos(face))
        return x + radius * cos(a), y + radius * sin(a), (.083 + shift) * shape(sin(face))
    def detail(t0, t1, f0, f1, mat, delta):
        grid("Finish", root, max(3, int(101 * (t1 - t0))), max(4, int(10 * (f1 - f0))),
             lambda u, v: profile(t0 + u * (t1 - t0), f0 + v * (f1 - f0), delta), mat)
    detail(0, tau, 0, tau, green, 0)
    detail(0, tau, -.284, .284, channel, .0011)
    detail(0, tau, .424, .597, bone, .0016)
    detail(0, tau, 1.73, 1.88, lime, .0011)
    detail(0, tau, 2.92, 3.14, channel, .0015)
    for a, b in [(.197, 1.13), (2.01, 2.94), (3.66, 4.12), (5.30, 5.76)]:
        detail(a, b, .341, 2.778, lime, .002)
        for t in (a + .019, a + .055, b - .026, b - .062):
            detail(t, t + .012, .296, 2.793, green, .003)
    for a, b in [(1.26, 1.49), (1.65, 1.88), (3.34, 3.57), (5.86, 6.09)]:
        detail(a, b, .619, 2.37, bone, .002)
    sx, sy = .114, .142
    def inside(x, y):
        t = 2 / power
        return abs(y / high) ** t + abs(x / (wide * (1 + y / high * .065))) ** t < 1
    def reach(free, fixed):
        lo, hi = 0, 2.
        for _ in range(19):
            v = (lo + hi) / 2
            if inside(free[0] * v + fixed[0], free[1] * v + fixed[1]):
                lo = v
            else:
                hi = v
        return lo
    bed = []
    holes = []
    for line in (True, False):
        count = 11 if line else 12
        across, step = (sx, sy) if line else (sy, sx)
        for i in range(-count, count + 1):
            a = across * i
            edge = (0, 1) if line else (1, 0)
            fixed = (a, 0) if line else (0, a)
            left = -reach((-edge[0], -edge[1]), fixed)
            right = reach(edge, fixed)
            def xyz(b):
                z = (.005 if line else -.005) * cos(pi * (i + b / step))
                return (a, b, z) if line else (b, a, z)
            bed.append([xyz(left + (right - left) * j / 141) for j in range(142)])
            for t, sign in ((left, 1), (right, -1)):
                holes.append([xyz(t), xyz(t + sign * .080)])
    seam("String bed", root, bed, .0052, string, 2)
    seam("Grommets", root, holes, .0149, channel, 3)
    throat = group('Shaft', root)
    throat.rotation_euler.z = -pi / 2
    lathe("T", throat, [(1.81, .105), (1.913, .105), (1.95, .092),
                         (2, .073), (2.1, .06), (2.21, .051), (3.94, .046)], green, 96)
    lathe("Paint", throat, [(1.948, .095), (2., .075), (2.104, .061), (2.22, .0514)], lime, 96)
    for x, w, ink in [(2.229, .017, bone), (2.296, .047, lime), (2.39, .012, bone),
                      (2.957, .084, lime), (3.08, .02, lime)]:
        lathe("Ferrule", throat, [(x, .0519), (x + w, .0519)], ink, 96)

def build(name):
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    root = group(name.title())
    if name in {"open", "sealed", "hero", "wild"}:
        dark = name == "hero"
        studio(1.47, dark, -16 if name == "sealed" else (-33 if dark else -4))
        view(-1.28, -.64, 7.2, 1.28, 630 if dark else 496)
        root.rotation_euler.y = radians({"open": 22.8, "sealed": 10, "hero": 31, "wild": 16}[name])
        tube(root, {"open": 2, "sealed": -5, "hero": 2, "wild": 4}[name], name in {"sealed", "wild"}, dark)
        if name == "open":
            insert = group("Shuttle", root)
            insert.rotation_euler.y = pi
            insert.location.x = .506
            insert.rotation_euler.x = radians(16)
            shuttle(insert)
    elif name in {"flight", "loft", "drift"}:
        studio(.417, name == "drift", -14 if name == "flight" else 19)
        view(-.08, -.544, 1.56, 1.088, 648)
        root.rotation_euler.y = radians({"flight": 7, "loft": -23, "drift": 16}[name])
        shuttle(root, dark=name == "drift", twist=.19 if name == "loft" else 0)
    elif name == "racket":
        studio(0, True, 17)
        view(-1.68, -3.504, 3.36, 5.6, 636)
        root.rotation_euler.y = radians(24)
        root.rotation_euler.x = radians(13)
        racket(root)
    elif name == "cap":
        studio(0, True)
        view(-.56, -.56, 1.12, 1.12, 800)
        root.rotation_euler.y = radians(48)
        lid(root, "17351d")
    else:
        raise ValueError(name)
    scene.render.filepath = str(args.out / f"{name}.png")
    bpy.ops.render.render(write_still=True)

for name in args.objects:
    build(name)
