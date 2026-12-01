"""Tilecast App Store product page header, built and rendered in Blender (EEVEE).

A wall of slanted screens (the shape of the tiles in the Tilecast mark) sits behind a
3D Tilecast logo. Every 6 seconds the mark sends a ring across the wall that lights
screens as it passes. Every value is a function of the frame modulo the loop length,
so the last frame leads straight into the first.

  Blender -b -y --factory-startup --python tilecast_header.py -- stills [--scale 0.5]
  Blender -b -y --factory-startup --python tilecast_header.py -- video [--fps 30]
  Blender -y --factory-startup --python tilecast_header.py -- open     # inspect in the UI
"""

import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, "../../../../.."))
LOGO_SVG = os.path.join(REPO, "apps/player-android/branding/tilecast-standalone-logo.svg")
OUT = os.path.join(HERE, "..", "out", "blender")

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
MODE = argv[0] if argv else "stills"
SCALE = float(argv[argv.index("--scale") + 1]) if "--scale" in argv else 1.0
FPS = int(argv[argv.index("--fps") + 1]) if "--fps" in argv else 30
SAMPLES = int(argv[argv.index("--samples") + 1]) if "--samples" in argv else 48

W, H = 3840, 1646
LOOP_SECONDS = 12
WAVES_PER_LOOP = 2
PHASE_OFFSET = 0.42  # a ring is mid-wall on the poster frame
SHEAR = 0.2814  # rise of the mark's tile top edge
PALETTE = [  # Tilecast blues (packages/design-tokens) with a little white
    (0.24, 0.44, 0.88),
    (0.30, 0.49, 0.90),
    (0.30, 0.49, 0.90),
    (0.44, 0.58, 0.92),
    (0.62, 0.74, 0.98),
    (0.91, 0.93, 1.00),
]


def srgb(c):
    return tuple(((v + 0.055) / 1.055) ** 2.4 if v > 0.04045 else v / 12.92 for v in c)


def frac(v):
    return v - math.floor(v)


def smooth(a, b, v):
    x = min(1.0, max(0.0, (v - a) / (b - a)))
    return x * x * (3 - 2 * x)


def hash01(i, j, k):
    h = (i * 374761393 + j * 668265263 + k * 2147483647) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    h ^= h >> 16
    return h / 0xFFFFFFFF


# ---------------------------------------------------------------- scene reset

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = W
scene.render.resolution_y = H
scene.render.resolution_percentage = int(SCALE * 100)
scene.render.fps = FPS
LOOP_FRAMES = LOOP_SECONDS * FPS
scene.frame_start = 1
scene.frame_end = LOOP_FRAMES
scene.render.film_transparent = False
scene.render.dither_intensity = 1.0
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.eevee.taa_render_samples = SAMPLES
scene.eevee.use_raytracing = True
scene.eevee.ray_tracing_options.resolution_scale = "1"
scene.eevee.use_shadows = True

world = bpy.data.worlds.new("World")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (*srgb((0.03, 0.045, 0.065)), 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 1.0


def t_of(frame):
    """Loop position in [0, 1)."""
    return frac((frame - scene.frame_start) / LOOP_FRAMES)


def emission_phase(frame):
    return frac(t_of(frame) * WAVES_PER_LOOP + PHASE_OFFSET)


# ---------------------------------------------------------------- logo

before = set(bpy.data.objects)
bpy.ops.import_curve.svg(filepath=LOGO_SVG)
logo_parts = sorted(set(bpy.data.objects) - before, key=lambda o: o.name)
assert len(logo_parts) == 11, [o.name for o in logo_parts]


def bounds(objs):
    pts = []
    for o in objs:
        for s in o.data.splines:
            pts += [o.matrix_world @ p.co for p in s.bezier_points]
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    return min(xs), max(xs), min(ys), max(ys)


x0, x1, y0, y1 = bounds(logo_parts)
svg_unit = (x1 - x0) / 1157.43  # Blender units per SVG unit after import
logo_center = Vector(((x0 + x1) / 2, (y0 + y1) / 2, 0))

# Front tile of the mark becomes the screen template.
tile_src = logo_parts[2]
tile_mesh_obj = tile_src.copy()
tile_mesh_obj.data = tile_src.data.copy()
bpy.context.scene.collection.objects.link(tile_mesh_obj)

logo_mat = bpy.data.materials.new("Logo")
logo_mat.use_nodes = True
lb = logo_mat.node_tree.nodes["Principled BSDF"]
lb.inputs["Base Color"].default_value = (1, 1, 1, 1)
lb.inputs["Roughness"].default_value = 0.35
lb.inputs["Emission Color"].default_value = (1, 1, 1, 1)
lb.inputs["Emission Strength"].default_value = 2.4

logo_root = bpy.data.objects.new("Logo", None)
scene.collection.objects.link(logo_root)
for o in logo_parts:
    o.data.extrude = 6 * svg_unit
    o.data.bevel_depth = 1.2 * svg_unit
    o.data.bevel_resolution = 3
    o.data.materials.clear()
    o.data.materials.append(logo_mat)
    o.parent = logo_root
    o.location -= logo_center

# ---------------------------------------------------------------- camera

cam_data = bpy.data.cameras.new("Camera")
cam_data.lens = 35
cam_data.sensor_fit = "HORIZONTAL"
cam_data.sensor_width = 36
cam = bpy.data.objects.new("Camera", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
YAW = math.radians(-27)
PITCH = math.radians(-6)
cam.location = (0, 0, 0)
cam.rotation_euler = (math.radians(90) + PITCH, 0, YAW)

# The logo hangs in front of the camera, square to it, so it stays centred in the safe area.
LOGO_DIST = 4.0
frame_w = 2 * LOGO_DIST * (cam_data.sensor_width / 2) / cam_data.lens
logo_w = frame_w * 1240 / W
logo_root.parent = cam
logo_root.location = (0, 0, -LOGO_DIST)
logo_root.rotation_euler = (0, 0, 0)
logo_root.scale = [logo_w / (x1 - x0)] * 3

cam_data.dof.use_dof = True
cam_data.dof.focus_object = logo_root
cam_data.dof.aperture_fstop = 0.8

# ---------------------------------------------------------------- screen wall

WALL_Y = 9.0  # wall plane, world y
bpy.context.view_layer.update()
fwd = (cam.matrix_world.to_3x3() @ Vector((0, 0, -1))).normalized()
origin = Vector((0, 0, 0)) + fwd * (WALL_Y / fwd.y)
# Ring origin sits behind the mark, which is left of the logo centre.
mark_offset_x = (140 - 1157.43 / 2) * svg_unit * logo_root.scale.x * (WALL_Y / fwd.y) / LOGO_DIST
right = (cam.matrix_world.to_3x3() @ Vector((1, 0, 0))).normalized()
ring_origin = origin + right * mark_offset_x

TILE_W = 0.38
tx0, tx1, ty0, ty1 = bounds([tile_mesh_obj])
tile_scale = TILE_W / (tx1 - tx0)
tile_center = Vector(((tx0 + tx1) / 2, (ty0 + ty1) / 2, 0))
tile_mesh_obj.data.extrude = 5 * svg_unit
tile_mesh_obj.data.bevel_depth = 2.5 * svg_unit
tile_mesh_obj.data.bevel_resolution = 3
bpy.context.view_layer.objects.active = tile_mesh_obj
for o in bpy.context.selected_objects:
    o.select_set(False)
tile_mesh_obj.select_set(True)
bpy.ops.object.convert(target="MESH")
tile_mesh = tile_mesh_obj.data
tile_mesh.transform(Matrix.Translation(-tile_center))
bpy.data.objects.remove(tile_mesh_obj)
for p in tile_mesh.polygons:
    p.use_smooth = True

screen_mat = bpy.data.materials.new("Screen")
screen_mat.use_nodes = True
nt = screen_mat.node_tree
sb = nt.nodes["Principled BSDF"]
sb.inputs["Base Color"].default_value = (*srgb((0.075, 0.1, 0.135)), 1)
sb.inputs["Roughness"].default_value = 0.22
sb.inputs["Specular IOR Level"].default_value = 0.6
info = nt.nodes.new("ShaderNodeObjectInfo")
nt.links.new(info.outputs["Color"], sb.inputs["Emission Color"])
sb.inputs["Emission Strength"].default_value = 2.6
tile_mesh.materials.clear()
tile_mesh.materials.append(screen_mat)

PITCH_X = TILE_W * 1.29
PITCH_Z = TILE_W * 0.94
wall = []
for i in range(-34, 35):
    x = ring_origin.x + i * PITCH_X
    for j in range(-26, 27):
        z = ring_origin.z + j * PITCH_Z + SHEAR * (x - ring_origin.x)
        p = Vector((x, WALL_Y, z))
        # Keep only screens that can land in frame.
        rel = p - cam.location
        local = cam.matrix_world.inverted().to_3x3() @ rel
        if local.z >= 0:
            continue
        sx = local.x / -local.z / (cam_data.sensor_width / 2 / cam_data.lens)
        sy = local.y / -local.z / (cam_data.sensor_width / 2 / cam_data.lens) * W / H
        if abs(sx) > 1.15 or abs(sy) > 1.3:
            continue
        o = bpy.data.objects.new(f"Screen.{i}.{j}", tile_mesh)
        o.rotation_euler = (math.radians(90), 0, 0)
        o.scale = [tile_scale] * 3
        o.location = p
        o.color = (0, 0, 0, 1)
        d = p - ring_origin
        mask = 0.08 + 0.92 * smooth(0.8, 1.6, math.hypot(sx / 0.42, sy / 0.5))
        wall.append((o, i, j, p.copy(), math.hypot(d.x, d.z * 1.25), mask))
        scene.collection.objects.link(o)

# ---------------------------------------------------------------- animation (drivers)

WAVELENGTH = 9.0  # wall units between rings


def screen_state(frame, i, j, r):
    p = t_of(frame) * WAVES_PER_LOOP + PHASE_OFFSET - r / WAVELENGTH
    wave = int(math.floor(p)) % WAVES_PER_LOOP
    d = frac(p)
    attack = smooth(0, 0.035, d)
    level = attack * math.exp(-d * 7.5) * (1 - smooth(0.82, 1, d))
    ring = attack * math.exp(-d * 22)
    chosen = hash01(i, j, wave + 11) < 0.55
    color = PALETTE[int(hash01(i, j, wave + 31) * len(PALETTE)) % len(PALETTE)]
    return (level if chosen else 0.0), ring, color


def tc_emit(frame, i, j, r, m, c):
    """Object colour = emission colour already scaled by brightness."""
    level, ring, color = screen_state(frame, i, j, r)
    return m * (srgb(color)[c] * level + srgb((0.43, 0.58, 0.92))[c] * 0.1 * ring)


def tc_push(frame, i, j, r):
    # Lit screens ease toward the camera; every screen drifts on its own slow sine.
    level, ring, _ = screen_state(frame, i, j, r)
    drift = 0.04 * math.sin(2 * math.pi * (t_of(frame) + hash01(i, j, 3)))
    return WALL_Y - 0.28 * level - 0.05 * ring + drift


def tc_mark(frame, index, axis):
    e = emission_phase(frame)
    x = frac(e + 0.12 - (0 if index == 0 else 0.03))
    p = math.sin(math.pi * smooth(0, 0.16, x)) * (1 - smooth(0.16, 0.2, x))
    k = 1.6 if index == 0 else 1.0
    return (4.6 if axis == 0 else -4.0) * p * k * svg_unit


ns = bpy.app.driver_namespace
ns["tc_emit"] = tc_emit
ns["tc_push"] = tc_push
ns["tc_mark"] = tc_mark


def add_driver(obj, path, index, expr):
    fc = obj.driver_add(path, index) if index is not None else obj.driver_add(path)
    fc.driver.type = "SCRIPTED"
    fc.driver.use_self = False
    fc.driver.expression = expr
    for m in list(fc.modifiers):
        fc.modifiers.remove(m)


for o, i, j, _p, r, m in wall:
    args = f"frame,{i},{j},{r:.5f}"
    for c in range(3):
        add_driver(o, "color", c, f"tc_emit({args},{m:.4f},{c})")
    add_driver(o, "location", 1, f"tc_push({args})")

for index in (0, 1):
    part = logo_parts[index]
    base = part.location.copy()
    add_driver(part, "location", 0, f"{base.x:.6f}+tc_mark(frame,{index},0)")
    add_driver(part, "location", 1, f"{base.y:.6f}+tc_mark(frame,{index},1)")

# Soft key light so the logo bevels read.
key = bpy.data.lights.new("Key", "AREA")
key.energy = 120
key.size = 4
key.color = srgb((0.86, 0.9, 1.0))
key_obj = bpy.data.objects.new("Key", key)
key_obj.location = (-2.5, -1.5, 3.0)
key_obj.rotation_euler = (math.radians(50), 0, math.radians(-40))
scene.collection.objects.link(key_obj)

# ---------------------------------------------------------------- compositor: bloom

comp = bpy.data.node_groups.new("Composite", "CompositorNodeTree")
comp.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
rl = comp.nodes.new("CompositorNodeRLayers")
glare = comp.nodes.new("CompositorNodeGlare")
glare.inputs["Type"].default_value = "Bloom"
glare.inputs["Quality"].default_value = "High"
glare.inputs["Highlights Threshold"].default_value = 1.6
glare.inputs["Strength"].default_value = 0.3
glare.inputs["Size"].default_value = 0.7
out = comp.nodes.new("NodeGroupOutput")
comp.links.new(rl.outputs["Image"], glare.inputs["Image"])
comp.links.new(glare.outputs["Image"], out.inputs[0])
scene.compositing_node_group = comp

# ---------------------------------------------------------------- render

scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.render.image_settings.color_depth = "8"
os.makedirs(OUT, exist_ok=True)

if MODE == "stills":
    for sec in [0, 3, 6, 9]:
        scene.frame_set(scene.frame_start + sec * FPS)
        scene.render.filepath = os.path.join(OUT, f"still-{sec:02d}s.png")
        bpy.ops.render.render(write_still=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "tilecast_header.blend"))
elif MODE == "video":
    scene.render.filepath = os.path.join(OUT, "frames", "f_")
    bpy.ops.render.render(animation=True)
elif MODE == "frame":
    f = int(argv[argv.index("--frame") + 1])
    scene.frame_set(f)
    scene.render.filepath = os.path.join(OUT, f"frame-{f:04d}.png")
    bpy.ops.render.render(write_still=True)
