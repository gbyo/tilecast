"""Renders the Northward button in Blender. See README.md for the commands.

blender -b -P spare_button.py -- out.png WIDTH HEIGHT SAMPLES land.png SCALE X Y COLORS

The button has radius 1. SCALE is the width of the view, and X and Y are its
center. COLORS is acidland (green land on black), inkland (black land on
green), or tone (all green).
"""

import bpy, mathutils, numpy as np, math, sys

args = sys.argv[sys.argv.index("--") + 1 :]
out, W, H, spp = args[0], int(args[1]), int(args[2]), int(args[3])
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene


def lin(h):
    v = [int(h[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(
        c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v
    ) + (1,)


# A little darker than the brand green, which the lights bring back up.
ACID, INK, PAPER = lin("#C4F04A"), lin("#141612"), lin("#F4F2E9")
rng = np.random.default_rng(7)


def mesh(name, v, f):
    m = bpy.data.meshes.new(name)
    m.from_pydata(v, [], f) if isinstance(f, list) else None
    if not isinstance(f, list):
        m.vertices.add(len(v))
        m.vertices.foreach_set("co", v.astype(np.float32).ravel())
        m.loops.add(f.size)
        m.loops.foreach_set("vertex_index", f.astype(np.int32).ravel())
        m.polygons.add(len(f))
        m.polygons.foreach_set(
            "loop_start", np.arange(0, f.size, f.shape[1], dtype=np.int32)
        )
        m.update(calc_edges=True)
    m.polygons.foreach_set("use_smooth", np.ones(len(m.polygons), bool))
    o = bpy.data.objects.new(name, m)
    sc.collection.objects.link(o)
    return o


def grid_faces(a, b, wrap):
    i = np.arange(a - 1)[:, None]
    j = np.arange(b if wrap else b - 1)[None, :]
    j2 = (j + 1) % b
    return np.stack(
        [i * b + j, (i + 1) * b + j, (i + 1) * b + j2, i * b + j2], -1
    ).reshape(-1, 4)


def ss(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# --- button -----------------------------------------------------------------
img = bpy.data.images.load(args[4])
n = img.size[0]
land = np.array(img.pixels[:], dtype=np.float32).reshape(n, n, 4)[:, :, 0]
F = 0.80  # globe radius on the face
prof = np.concatenate(
    [
        np.linspace(0.001, 0.30, 420),
        np.linspace(0.301, 0.84, 900),
        np.linspace(0.841, 1, 260),
    ]
)
A = 3000
th = np.linspace(0, 2 * np.pi, A, endpoint=False)
R, T = np.meshgrid(prof, th, indexing="ij")
X, Y = R * np.cos(T), R * np.sin(T)
base = 0.20 + 0.055 * np.sqrt(np.clip(1 - (R / 0.86) ** 2, 0, 1))  # domed face
u = np.clip((X / F * 0.5 + 0.5) * (n - 1), 0, n - 1)
v_ = np.clip((Y / F * 0.5 + 0.5) * (n - 1), 0, n - 1)
u0 = np.floor(u).astype(int).clip(0, n - 2)
v0 = np.floor(v_).astype(int).clip(0, n - 2)
fu = u - u0
fv = v_ - v0
L = (land[v0, u0] * (1 - fu) + land[v0, u0 + 1] * fu) * (1 - fv) + (
    land[v0 + 1, u0] * (1 - fu) + land[v0 + 1, u0 + 1] * fu
) * fv
L *= 1 - ss(F - 0.012, F - 0.004, R)
holes = [(a * 0.165, b * 0.165) for a in (-1, 1) for b in (-1, 1)]
hd = np.min([np.hypot(X - hx, Y - hy) for hx, hy in holes], axis=0)
L *= ss(0.12, 0.135, hd)  # bare land around each hole
Z = base + 0.030 * ss(0.25, 0.75, L)
Z -= 0.035 * (ss(F - 0.005, F + 0.02, R))  # groove
t = np.clip((R - 0.845) / 0.155, 0, 1)
rim = 0.20 + 0.10 * np.sqrt(np.clip(1 - (2 * t - 1) ** 2, 0, 1)) * np.where(
    t < 0.5, 1, 1
)
Z = np.where(R > 0.845, np.where(t < 0.5, np.maximum(rim, 0.185), rim), Z)
Z = np.where((R > F) & (R < 0.845), np.minimum(Z, 0.20 - 0.005), Z)
Z -= 0.02 * (1 - ss(0.092, 0.125, hd))  # softened lip
Z = np.where(hd < 0.092, -0.05, Z)
side_z = np.linspace(0.19, 0.02, 14)
sx = [
    (
        np.cos(th) * (1.0 - 0.04 * ((0.2 - z) / 0.18) ** 2),
        np.sin(th) * (1.0 - 0.04 * ((0.2 - z) / 0.18) ** 2),
        np.full(A, z),
    )
    for z in side_z
]
V = np.concatenate(
    [np.stack([X, Y, Z], -1), np.array([np.stack(s, -1) for s in sx])], 0
)
btn = mesh("button", V.reshape(-1, 3), grid_faces(V.shape[0], A, True))

lm = ss(0.45, 0.55, L) * (hd > 0.122)
lv = np.concatenate([lm, np.zeros((len(side_z), A))], 0).ravel()
at = btn.data.attributes.new("land", "FLOAT", "POINT")
at.data.foreach_set("value", lv.astype(np.float32))


# --- thread -----------------------------------------------------------------
def strand(pts, r, mat):
    c = bpy.data.curves.new("t", "CURVE")
    c.dimensions = "3D"
    c.bevel_depth = r
    c.bevel_resolution = 6
    c.resolution_u = 24
    s = c.splines.new("BEZIER")
    s.bezier_points.add(len(pts) - 1)
    for p, co in zip(s.bezier_points, pts):
        p.co = co
        p.handle_left_type = p.handle_right_type = "AUTO"
    o = bpy.data.objects.new("t", c)
    c.materials.append(mat)
    sc.collection.objects.link(o)


def mat(name, color, rough, spec=0.5):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = color
    b.inputs["Roughness"].default_value = rough
    b.inputs["Specular IOR Level"].default_value = spec
    return m, b


mt, bt = mat("thread", PAPER, 0.8, 0.2)
nt = mt.node_tree
w = nt.nodes.new("ShaderNodeTexWave")
tc = nt.nodes.new("ShaderNodeTexCoord")
mp = nt.nodes.new("ShaderNodeMapping")
w.wave_type = "BANDS"
w.bands_direction = "DIAGONAL"
w.inputs["Scale"].default_value = 26
w.inputs["Distortion"].default_value = 0.6
bp = nt.nodes.new("ShaderNodeBump")
bp.inputs["Strength"].default_value = 0.9
bp.inputs["Distance"].default_value = 0.012
nt.links.new(tc.outputs["Object"], w.inputs["Vector"])
nt.links.new(w.outputs["Color"], bp.inputs["Height"])
nt.links.new(bp.outputs["Normal"], bt.inputs["Normal"])
for k, (p, q, lift) in enumerate(
    [((-0.165, -0.165), (0.165, 0.165), 0), ((-0.165, 0.165), (0.165, -0.165), 0.045)]
):
    d = np.array(q) - np.array(p)
    d = d / np.linalg.norm(d)
    nrm = np.array([-d[1], d[0]])
    N = 6
    for i in range(N):
        o = (i - (N - 1) / 2) * 0.026
        j = rng.normal(0, 0.002)
        a = np.array(p) + nrm * o * 0.62
        b = np.array(q) + nrm * o * 0.62
        out_a = a - d * 0.012
        out_b = b + d * 0.012
        mid = (a + b) / 2 + nrm * (o * 0.5 + j)
        zt = 0.285 + lift + rng.normal(0, 0.002) - abs(o) * 0.2
        strand(
            [
                (*out_a, 0.0),
                (*out_a, 0.2),
                (*(a + d * 0.035 + nrm * o * 0.2), 0.268 + lift * 0.2),
                (*mid, zt),
                (*(b - d * 0.035 + nrm * o * 0.2), 0.268 + lift * 0.2),
                (*out_b, 0.2),
                (*out_b, 0.0),
            ],
            0.0165,
            mt,
        )

# --- ground: only catches the shadow
g = mesh("ground", [(-9, -9, 0), (9, -9, 0), (9, 9, 0), (-9, 9, 0)], [(0, 1, 2, 3)])
g.is_shadow_catcher = True
mb, bb = mat("plastic", ACID, 0.36, 0.5)
btn.data.materials.append(mb)
nt = mb.node_tree
ns = nt.nodes.new("ShaderNodeTexNoise")
ns.inputs["Scale"].default_value = 160
ns.inputs["Detail"].default_value = 4
bp = nt.nodes.new("ShaderNodeBump")
bp.inputs["Strength"].default_value = 0.05
bp.inputs["Distance"].default_value = 0.01
tc = nt.nodes.new("ShaderNodeTexCoord")
nt.links.new(tc.outputs["Object"], ns.inputs["Vector"])
nt.links.new(ns.outputs["Fac"], bp.inputs["Height"])
nt.links.new(bp.outputs["Normal"], bb.inputs["Normal"])

if args[8] != "tone":
    an_ = nt.nodes.new("ShaderNodeAttribute")
    an_.attribute_name = "land"
    m2 = nt.nodes.new("ShaderNodeMix")
    m2.data_type = "RGBA"
    m2.inputs["A"].default_value = ACID if args[8] == "inkland" else INK
    m2.inputs["B"].default_value = INK if args[8] == "inkland" else ACID
    nt.links.new(an_.outputs["Fac"], m2.inputs["Factor"])
    nt.links.new(m2.outputs["Result"], bb.inputs["Base Color"])
# --- light and camera --------------------------------------------------------
wd = bpy.data.worlds.new("w")
sc.world = wd
wd.use_nodes = True
wd.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)
wd.node_tree.nodes["Background"].inputs[1].default_value = 0.46
l = bpy.data.lights.new("sun", "SUN")
l.energy = 2.35
l.angle = math.radians(4)
lo = bpy.data.objects.new("sun", l)
sc.collection.objects.link(lo)
lo.rotation_euler = (math.radians(-13), math.radians(20), 0)
cam = bpy.data.cameras.new("c")
cam.type = "ORTHO"
cam.ortho_scale = float(args[5])
lit = bpy.data.collections.new("lit")
[lit.objects.link(o) for o in sc.collection.objects if o.name != "ground"]
co = bpy.data.objects.new("c", cam)
sc.collection.objects.link(co)
sc.camera = co
co.location = (float(args[6]), float(args[7]), 8)
sc.render.engine = "CYCLES"
sc.render.film_transparent = True
k = bpy.data.lights.new("soft", "AREA")
k.energy = 160
k.size = 2.2
ko = bpy.data.objects.new("soft", k)
ko.location = (-3.2, 3.4, 2.6)
sc.collection.objects.link(ko)
ko.light_linking.receiver_collection = lit
ko.rotation_euler = (
    (mathutils.Vector((0, 0, 0)) - ko.location).to_track_quat("-Z", "Y").to_euler()
)
pr = bpy.context.preferences.addons["cycles"].preferences
pr.compute_device_type = "METAL"
pr.get_devices()
for d in pr.devices:
    d.use = True
sc.cycles.device = "GPU"
sc.cycles.samples = spp
sc.cycles.use_denoising = spp < 200
sc.cycles.seed = 1
sc.view_settings.view_transform = "Standard"
sc.render.resolution_x = W
sc.render.resolution_y = H
sc.render.resolution_percentage = 100
sc.render.image_settings.file_format = "PNG"
sc.render.image_settings.color_mode = "RGBA"
sc.render.filepath = out
bpy.ops.render.render(write_still=True)
