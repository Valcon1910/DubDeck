# The Jungle kit: the rainforest (giant kapok trees with buttress roots, a
# strangler fig, canopy trees, açaí palms, tree ferns, bananas, bamboo,
# monstera, heliconia, bromeliads, ferns, hanging lianas, fallen logs, mossy
# boulders, mushrooms), the track's own pieces (a giant root arching over the
# road, a rope bridge's deck and its anchor posts), the treetop colony on the
# shortcut (treehouses, platforms, plank stilts, rope ladders, lantern
# strings), overgrown temple ruins, and a wooden grandstand and chevrons.
#   blender -b -P scripts/hexdrift-kit/jungle.py -- out.glb
#
# perched objects (the colony, the stilts) are built with their deck at y = 0:
# the game sets them at the height of the road beside them, trunks and posts
# reaching down into the ground below.
import math, os, sys, random
import bmesh
sys.path.insert(0, os.path.dirname(__file__))
from kit import *

reset()
palette({
    # Bark, wood, rope, thatch.
    "bark": "#5a4232", "bark2": "#6f5440", "bark3": "#4a3a2e", "barkp": "#9a8a78", "root": "#5f4636",
    "plank": "#8a6440", "plank2": "#a47a4e", "plank3": "#6e4e32", "rope": "#c2a46e", "thatch": "#b8954f", "thatch2": "#9c7a3c",
    "trim": "#2b2d36", "dark": "#22242c",
    # Leaves (dark understorey to bright sunlit crowns), moss, flowers.
    "leaf": "#2f6b2e", "leaf2": "#3e7f35", "leaf3": "#255a2a", "leaf4": "#4f9440", "leafy": "#6fae3e", "fern": "#3f8a3a",
    "moss": "#5e8f2e", "moss2": "#4d7a28", "vine": "#3d5e24", "bamboo": "#9cb04a", "bamboo2": "#7f9a3a", "banana": "#5fa040",
    "flower": "#e8323a", "flower2": "#ff8a1f", "flower3": "#ff4fa3", "flowery": "#ffd23d", "berry": "#7a2a8a",
    "mush": "#e8dcc4", "mush2": "#c8452e",
    # Stone of the ruins.
    "stone": "#8a8f7e", "stone2": "#6f7466", "stone3": "#a3a690", "jade": "#3fa58a",
    # Grandstand cloth and paint.
    "canvas_r": "#c8372e", "canvas_y": "#e8b830", "canvas_g": "#2f7d4a", "trimw": "#f2ead8",
    # Special looks (the game knows these names).
    "lamp": "#ffd89a", "arrow": "#ffa928", "arrowl": "#ffa928",
})


# ── Pieces ───────────────────────────────────────────────────────────────────
def fin(ang, r0, R, H, t, material="bark"):
    """A buttress root: a thin wall curving down from the trunk (radius r0, height H) to the ground at R."""
    n = 3 if far() else 6
    ca, sa = math.cos(ang), math.sin(ang)
    px, pz = -sa * t / 2, ca * t / 2
    bm = bmesh.new()
    top, bot = [], []
    for i in range(n + 1):
        u = i / n
        d = r0 + (R - r0) * u
        y = H * (1 - u) ** 2.2
        thin = 1 - 0.6 * u
        top.append([bm.verts.new(G(ca * d + s * px * thin, y, sa * d + s * pz * thin)) for s in (-1, 1)])
        bot.append([bm.verts.new(G(ca * d + s * px * thin, -0.4, sa * d + s * pz * thin)) for s in (-1, 1)])
    for i in range(n):
        for s in (0, 1):
            bm.faces.new((bot[i][s], bot[i + 1][s], top[i + 1][s], top[i][s]))
        bm.faces.new((top[i][0], top[i + 1][0], top[i + 1][1], top[i][1]))
    bm.faces.new((bot[0][0], top[0][0], top[0][1], bot[0][1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return smooth(link(bm, material), 50)


def blade(base, ang, L, W, rise, droop, material, n=6, split=False, tilt=0.0):
    """A broad leaf: a midrib arcing out from base (up by rise, then drooping), an oval blade either side.
    split: monstera-style holes (every other strip left out)."""
    if far(): n = max(3, n // 2)
    bm = bmesh.new()
    dx, dz = math.cos(ang), math.sin(ang)
    sx, sz = -dz, dx
    prev = None
    for i in range(n + 1):
        t = i / n
        o = t * L
        y = base[1] + rise * t - droop * t * t
        w = W * math.sin(math.pi * min(1.0, 0.08 + t * 0.95)) ** 0.8
        c = Vector((base[0] + dx * o, y, base[2] + dz * o))
        cup = 0.18 * w
        ring = [bm.verts.new(G(*(c + Vector((sx * w, -cup + tilt * w, sz * w))))), bm.verts.new(G(*c)),
                bm.verts.new(G(*(c + Vector((-sx * w, -cup - tilt * w, -sz * w)))))]
        if prev and not (split and i % 2 == 0 and 0 < i < n and not far()):
            bm.faces.new((prev[0], prev[1], ring[1], ring[0]))
            bm.faces.new((prev[1], prev[2], ring[2], ring[1]))
        prev = ring
    ob = link(bm, material)
    s = ob.modifiers.new("sol", "SOLIDIFY"); s.thickness = 0.03 if not far() else 0.08
    apply_mod(ob, s)
    return smooth(ob, 80)


def crown(c, r, mats, n, rnd, flat=0.55, spread=1.0):
    """A canopy: clumps of leaves around c, flattened, the biggest in the middle."""
    sub = 1
    ball(mats[0], c, r, sub, flat)
    for k in range(n):
        a = 2 * math.pi * k / n + rnd.random() * 0.6
        d = r * (0.55 + 0.35 * rnd.random()) * spread
        rr = r * (0.45 + 0.25 * rnd.random())
        y = c[1] + (rnd.random() - 0.6) * r * 0.5
        ball(mats[(k + 1) % len(mats)], (c[0] + math.cos(a) * d, y, c[2] + math.sin(a) * d), rr, sub, flat * 1.1)


def liana(top, length, rnd, material="vine", sway=0.6, leaves=True):
    """A vine hanging from top, gently curving, with a few leaves on it."""
    n = 4 if far() else 7
    a = rnd.random() * 2 * math.pi
    pts = []
    for i in range(n + 1):
        t = i / n
        s = math.sin(t * math.pi * 1.3) * sway
        pts.append((top[0] + math.cos(a) * s, top[1] - length * t, top[2] + math.sin(a) * s))
    tube(material, pts, 0.06 if not far() else 0.1, 4)
    if leaves and not far():
        for i in range(2, n, 2):
            p = pts[i]
            blade(p, a + i, 0.6, 0.18, 0.1, 0.3, "leaf2", 3)


def branch(a, b, r, material="bark"):
    """A branch from a to b, bending up a little in the middle."""
    m = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.6, (a[2] + b[2]) / 2)
    tube(material, [a, m, b], r, 6)


def trunk(h, r0, r1, lean, rnd, material="bark", n=8):
    """A tall, slightly wandering trunk; returns its points."""
    k = 3 if far() else 6
    pts = []
    for i in range(k + 1):
        t = i / k
        pts.append((lean[0] * h * t * t + (rnd.random() - 0.5) * 0.3 * (0 < i < k), h * t, lean[1] * h * t * t))
    if far():
        tube(material, pts, (r0 + r1) / 2, 5)
        return pts
    for i in range(k):
        r = r0 + (r1 - r0) * (i + 0.5) / k
        tube(material, [pts[i], pts[i + 1]], r, n)
    return pts


# ── Trees ────────────────────────────────────────────────────────────────────
def kapok(name, h, seed):
    """A giant emergent kapok: a pale trunk on tall buttress roots, a few huge
    limbs and a broad, flat crown high above everything, lianas hanging down."""
    rnd = random.Random(seed)
    pts = trunk(h * 0.82, 1.3, 0.8, (0.02, 0.0), rnd, "barkp", 10)
    for k in range(6 if not far() else 4):
        a = 2 * math.pi * k / (6 if not far() else 4) + rnd.random() * 0.4
        fin(a, 0.9, 4.2 + rnd.random() * 1.8, 5.5 + rnd.random() * 2.5, 0.35, "barkp")
    top = pts[-1]
    limbs = []
    for k in range(5):
        a = 2 * math.pi * k / 5 + rnd.random() * 0.5
        d = h * 0.26
        e = (top[0] + math.cos(a) * d, top[1] + h * 0.1 + rnd.random() * 2, top[2] + math.sin(a) * d)
        branch(top, e, 0.45, "barkp")
        limbs.append(e)
    crown((top[0], top[1] + h * 0.14, top[2]), h * 0.15, ["leaf", "leaf3", "leaf2"], 4, rnd, 0.45)
    for e in limbs:
        crown((e[0], e[1] + 1.2, e[2]), h * 0.12, ["leaf2", "leaf", "leaf4"], 3 if not far() else 1, rnd, 0.45)
    if not far():
        for e in limbs:
            for j in range(2):
                liana((e[0] * (0.5 + 0.4 * j), e[1] - 0.5, e[2] * (0.5 + 0.4 * j)), h * (0.45 + rnd.random() * 0.3), rnd)
        # Epiphytes on the trunk.
        for j in range(4):
            y = h * (0.3 + 0.12 * j)
            a = rnd.random() * 6.28
            c = (math.cos(a) * 1.05, y, math.sin(a) * 1.05)
            for q in range(4):
                blade(c, a + q * 1.4, 0.9, 0.2, 0.4, 0.3, "flower3" if q == 0 else "leafy", 3)
    obj(name)


def fig(name, h, seed):
    """A strangler fig: a hollow lattice of roots wound round a long-gone host,
    aerial roots dropping from its limbs, a dense dark crown."""
    rnd = random.Random(seed)
    n = 5 if far() else 9
    for k in range(n):
        a0 = 2 * math.pi * k / n
        pts = []
        steps = 4 if far() else 9
        for i in range(steps + 1):
            t = i / steps
            a = a0 + t * 2.2 * (1 if k % 2 else -1)
            r = 1.6 - 0.5 * t + 0.9 * (1 - t) ** 4
            pts.append((math.cos(a) * r, -0.3 + h * 0.62 * t, math.sin(a) * r))
        tube("bark3" if k % 2 else "bark", pts, 0.28 - 0.06 * (k % 3), 5)
    top = (0, h * 0.6, 0)
    ends = []
    for k in range(4):
        a = 2 * math.pi * k / 4 + 0.5
        e = (math.cos(a) * h * 0.3, h * 0.7 + rnd.random() * 2, math.sin(a) * h * 0.3)
        branch(top, e, 0.4, "bark3")
        ends.append(e)
    crown((0, h * 0.8, 0), h * 0.2, ["leaf3", "leaf", "leaf3"], 5, rnd, 0.55)
    for e in ends:
        crown((e[0], e[1] + 0.8, e[2]), h * 0.13, ["leaf", "leaf3"], 2 if not far() else 0, rnd, 0.55)
        if not far():
            # Aerial roots, straight down to the ground.
            for j in range(3):
                x, z = e[0] * (0.6 + 0.15 * j), e[2] * (0.6 + 0.15 * j)
                tube("bark2", [(x, e[1] - 0.5, z), (x + 0.2, e[1] * 0.5, z - 0.1), (x, -0.3, z)], 0.07, 4)
    obj(name)


def canopy(name, h, seed, mats):
    """A canopy tree: a straight trunk forking into a few limbs, round leafy
    clumps, a vine or two."""
    rnd = random.Random(seed)
    pts = trunk(h * 0.62, 0.55, 0.35, (0.03 * (seed % 3 - 1), 0.02), rnd, "bark2", 7)
    top = pts[-1]
    if not far():
        for k in range(3):
            fin(2 * math.pi * k / 3 + seed, 0.4, 1.6, 1.6, 0.18, "bark2")
    ends = []
    for k in range(3):
        a = 2 * math.pi * k / 3 + seed
        e = (top[0] + math.cos(a) * h * 0.18, top[1] + h * 0.18, top[2] + math.sin(a) * h * 0.18)
        branch(top, e, 0.22, "bark2")
        ends.append(e)
    crown((top[0], top[1] + h * 0.26, top[2]), h * 0.2, mats, 3 if not far() else 1, rnd, 0.6)
    for e in ends:
        ball(mats[1], (e[0], e[1] + 0.8, e[2]), h * 0.14, 1, 0.65)
    if not far():
        for e in ends[:2]:
            liana((e[0], e[1], e[2]), h * 0.5, rnd)
    obj(name)


def giant(name, h, seed):
    """A canopy giant: a thick trunk on buttresses, long limbs reaching out
    ~17 m each way and a broad, flat roof of leaves over the road. Rows of
    these close the sky; the sun only gets through where they're left out."""
    rnd = random.Random(seed)
    th = h * 0.62
    pts = trunk(th, 1.6, 1.0, (0.01, 0.01), rnd, "bark2", 10)
    for k in range(6 if not far() else 3):
        a = 2 * math.pi * k / (6 if not far() else 3) + rnd.random() * 0.4
        fin(a, 1.1, 3.4 + rnd.random() * 1.4, 4.2 + rnd.random() * 2.0, 0.35, "bark2")
    top = pts[-1]
    n = 7
    crown((top[0], th + 6, top[2]), 8, ["leaf4", "leaf2", "leaf"], 4 if not far() else 2, rnd, 0.4)
    for k in range(n):
        a = 2 * math.pi * k / n + rnd.random() * 0.5
        mid = (top[0] + math.cos(a) * 8, th + 3 + rnd.random(), top[2] + math.sin(a) * 8)
        end = (top[0] + math.cos(a) * 16, th + 4 + rnd.random() * 1.5, top[2] + math.sin(a) * 16)
        branch((top[0], th - 2, top[2]), mid, 0.6, "bark2")
        branch(mid, end, 0.32, "bark2")
        crown((end[0], end[1] + 1.4, end[2]), 6 + rnd.random() * 1.5, ["leaf2", "leaf4", "leaf", "leaf3"], 2 if not far() else 0, rnd, 0.42, 1.2)
        ball("leaf4" if k % 2 else "leaf", (mid[0], mid[1] + 2.2, mid[2]), 6, 1, 0.42)
        if not far():
            for j in range(2):
                f = 0.5 + 0.45 * j
                liana((top[0] + (end[0] - top[0]) * f, end[1] - 0.6, top[2] + (end[2] - top[2]) * f), 5 + rnd.random() * 6, rnd)
    obj(name)


def acai(name, seed):
    """A clump of slim açaí palms, their fronds hanging like feathers."""
    rnd = random.Random(seed)
    for k in range(3):
        a = 2 * math.pi * k / 3 + seed
        h = 11 + 4 * rnd.random()
        bx, bz = math.cos(a) * 0.7, math.sin(a) * 0.7
        lean = (math.cos(a) * 0.12, math.sin(a) * 0.12)
        top = (bx + lean[0] * h, h, bz + lean[1] * h)
        tube("bark2", [(bx, 0, bz), (bx + lean[0] * h * 0.4, h * 0.5, bz + lean[1] * h * 0.4), top], 0.13, 5)
        cyl("leaf3", (top[0], top[1] - 0.6, top[2]), 0.18, 1.2, 6)
        for q in range(7 if not far() else 3):
            frond(Vector(top), 2 * math.pi * q / 7 + k, 2.8, 0.7, "leaf2" if q % 2 else "leaf4", 6)
        if not far():
            ball("berry", (top[0], top[1] - 1.2, top[2] + 0.2), 0.25, 1, 1.4)
    obj(name)


def treefern(name, h, seed):
    """A tree fern: a shaggy dark trunk and a crown of long arching fronds."""
    rnd = random.Random(seed)
    tube("bark3", [(0, 0, 0), (0.2, h * 0.5, 0.1), (0.1, h, 0)], 0.22, 6)
    if not far():
        for j in range(5):
            cyl("bark", (0.15, h * (0.15 + 0.17 * j), 0.05), 0.27, 0.35, 7)
    for q in range(10 if not far() else 5):
        frond(Vector((0.1, h, 0)), 2 * math.pi * q / 10 + rnd.random() * 0.3, 2.6 + rnd.random() * 0.6, 0.9, "fern" if q % 2 else "leaf2", 7)
    obj(name)


def banana(name, seed):
    """Banana plants: soft trunks and huge torn leaves, a hanging bunch."""
    rnd = random.Random(seed)
    for k in range(2):
        x, z = (k - 0.5) * 1.4, (rnd.random() - 0.5)
        h = 2.8 + k * 0.9
        cyl("banana", (x, h / 2, z), 0.2, h, 7, r1=0.14)
        for q in range(6 if not far() else 3):
            a = 2 * math.pi * q / 6 + k
            blade((x, h, z), a, 2.6, 0.42, 1.0, 1.3, "leafy" if q % 2 else "banana", 6, tilt=0.15)
        if k and not far():
            for j in range(5):
                ball("flowery", (x + 0.35, h - 0.6 - j * 0.18, z), 0.15, 1, 1.4)
            ball("berry", (x + 0.35, h - 1.6, z), 0.18, 1, 1.6)
    obj(name)


def bamboo(name, seed):
    """A bamboo grove: tall segmented canes, bowing out, with feathery tops."""
    rnd = random.Random(seed)
    n = 7 if not far() else 4
    for k in range(n):
        a = 2 * math.pi * k / n + rnd.random() * 0.5
        bx, bz = math.cos(a) * 0.9 * rnd.random(), math.sin(a) * 0.9 * rnd.random()
        h = 9 + 5 * rnd.random()
        bend = 0.25 + 0.15 * rnd.random()
        pts = [(bx + math.cos(a) * bend * h * (t / 4) ** 2, h * t / 4, bz + math.sin(a) * bend * h * (t / 4) ** 2) for t in range(5)]
        if far():
            tube("bamboo", pts, 0.12, 4)
        else:
            for i in range(4):
                tube("bamboo" if (i + k) % 2 else "bamboo2", [pts[i], pts[i + 1]], 0.12, 6)
        top = pts[-1]
        for q in range(3 if not far() else 1):
            ball("leaf4" if q % 2 else "leafy", (top[0] + (q - 1) * 0.5, top[1] - q * 0.8, top[2]), 0.9, 1, 0.5)
    obj(name)


# ── Undergrowth (drawn only: you drive through it) ──────────────────────────
def monstera(name, seed):
    """Monstera: big glossy split leaves on long stalks, close to the ground."""
    rnd = random.Random(seed)
    for q in range(9 if not far() else 4):
        a = 2 * math.pi * q / 9 + rnd.random() * 0.4
        L = 1.1 + 0.5 * rnd.random()
        s = 0.8 + 0.6 * rnd.random()
        base = (math.cos(a) * s, 0.9 + rnd.random() * 0.7, math.sin(a) * s)
        if not far():
            tube("leaf3", [(0, 0, 0), (base[0] * 0.5, base[1] * 0.9, base[2] * 0.5), base], 0.03, 3)
        blade(base, a, L, 0.55, 0.15, 0.6, "leaf" if q % 2 else "leaf4", 7, split=True)
    obj(name)


def heliconia(name, seed):
    """Heliconia: paddle leaves and zigzag red-and-yellow lobster-claw flowers."""
    rnd = random.Random(seed)
    for k in range(4):
        x, z = (rnd.random() - 0.5) * 1.6, (rnd.random() - 0.5) * 1.2
        h = 1.6 + rnd.random() * 0.9
        tube("leaf3", [(x, 0, z), (x, h, z)], 0.04, 4)
        blade((x, h * 0.7, z), rnd.random() * 6.28, 1.4, 0.3, 0.8, 0.6, "leaf2", 5)
        if k % 2 == 0:
            for j in range(5 if not far() else 2):
                s = 1 if j % 2 else -1
                cyl("flower" if j < 4 else "flowery", (x + s * 0.12, h + 0.15 - j * 0.2, z), 0.08, 0.3, 4, r1=0.01, axis="x")
    obj(name)


def bromeliad(name, seed):
    """A bromeliad rosette: stiff striped leaves round a bright pink heart."""
    rnd = random.Random(seed)
    n = 12 if not far() else 6
    for q in range(n):
        blade((0, 0.1, 0), 2 * math.pi * q / n + rnd.random() * 0.2, 0.9, 0.12, 0.8, 0.5, "leaf4" if q % 2 else "leafy", 4)
    cyl("flower3", (0, 0.5, 0), 0.12, 0.6, 6, r1=0.03)
    if not far():
        for k in range(3):
            a = k * 2.1
            ball("flower2", (math.cos(a) * 0.9, 0.2, math.sin(a) * 0.9), 0.14, 1)
    obj(name)


def ferns(name, seed):
    """Ground ferns: a low spray of fronds."""
    rnd = random.Random(seed)
    for c in range(3):
        cx, cz = (c - 1) * 1.2, (rnd.random() - 0.5) * 1.2
        for q in range(7 if not far() else 3):
            frond(Vector((cx, 0.05, cz)), 2 * math.pi * q / 7 + c, 1.3 + rnd.random() * 0.4, 1.4, "fern" if q % 2 else "leaf2", 5)
    obj(name)


def flowers(name, seed):
    """A patch of jungle flowers in the leaf litter."""
    rnd = random.Random(seed)
    for k in range(5):
        x, z = (rnd.random() - 0.5) * 3, (rnd.random() - 0.5) * 2
        blade((x, 0.05, z), rnd.random() * 6.28, 0.8, 0.25, 0.4, 0.5, "leaf4", 4)
        if not far():
            for j in range(3):
                ball(["flower", "flower2", "flower3", "flowery"][(k + j) % 4], (x + 0.15 * j, 0.45 + 0.1 * j, z), 0.13, 1)
    obj(name)


def curtain(name, seed):
    """A curtain of lianas hanging from a mossy branch high above (drawn only)."""
    rnd = random.Random(seed)
    tube("bark", [(-6, 14, 0), (-2, 15.2, 0.3), (2, 14.8, -0.2), (6, 13.5, 0)], 0.45, 6)
    if not far():
        for x in (-4, 0, 4):
            ball("moss", (x, 14.9, 0), 0.7, 1, 0.5)
    for k in range(9 if not far() else 4):
        x = -5 + 10 * k / 8
        liana((x, 14.2, rnd.random() * 0.4), 6 + rnd.random() * 6, rnd, sway=0.4)
    obj(name)


# ── Logs, rocks, fungi ───────────────────────────────────────────────────────
def log(name, seed):
    """A fallen mossy log with a broken root plate and shelf fungi."""
    rnd = random.Random(seed)
    tube("bark", [(-6, 0.6, 0), (-2, 0.8, 0.2), (2, 0.7, -0.2), (6, 0.55, 0)], 0.75, 8)
    cyl("bark3", (-6.2, 1.2, 0), 1.8, 0.5, 9, axis="x")
    for k in range(4 if not far() else 2):
        x = -4 + k * 2.6
        ball("moss" if k % 2 else "moss2", (x, 1.25, 0), 0.75, 1, 0.45)
    if not far():
        for k in range(5):
            x = -3 + k * 1.5
            cyl("mush", (x, 0.6 + 0.12 * (k % 2), 0.72), 0.3, 0.06, 8, axis="y")
        for k in range(3):
            tube("root", [(-6.3, 1.2, 0), (-7.4, 2.2 + k * 0.4, (k - 1) * 1.1), (-7.8, 2.9 + k * 0.3, (k - 1) * 1.6)], 0.12, 4)
    obj(name)


def boulder(name, r, seed):
    """A mossy boulder half sunk in the ground."""
    rnd = random.Random(seed)
    ball("stone2", (0, r * 0.45, 0), r, 1 if far() else 2, 0.75)
    ball("stone", (r * 0.6, r * 0.25, r * 0.3), r * 0.55, 1, 0.8)
    ball("moss", (-r * 0.1, r * 0.9, 0), r * 0.75, 1, 0.35)
    if not far():
        ball("moss2", (r * 0.5, r * 0.55, -r * 0.2), r * 0.4, 1, 0.4)
        for k in range(3):
            frond(Vector((-r * 0.6, 0.1, (k - 1) * r * 0.4)), 3.14 + (k - 1) * 0.6, 1.2, 1.2, "fern", 5)
    obj(name)


def mushrooms(name, seed):
    """A stump ringed with toadstools (drawn only)."""
    rnd = random.Random(seed)
    cyl("bark3", (0, 0.4, 0), 0.6, 0.8, 9, r1=0.5)
    cyl("moss", (0, 0.82, 0), 0.5, 0.06, 9)
    for k in range(7 if not far() else 3):
        a = 2 * math.pi * k / 7
        d = 0.9 + 0.3 * rnd.random()
        h = 0.25 + 0.35 * rnd.random()
        x, z = math.cos(a) * d, math.sin(a) * d
        cyl("mush", (x, h / 2, z), 0.05, h, 5)
        cyl("mush2" if k % 2 else "flower2", (x, h, z), 0.22, 0.14, 8, r1=0.02)
    obj(name)


# ── The track's own pieces ───────────────────────────────────────────────────
HUMP_L, HUMP_H, ROAD_W = 10.0, 1.2, 10.0


def hump(z):
    """The bump the giant root makes in the road (the same curve as the game's)."""
    # The game's road rises straight up to the crest and straight down again
    # (road steps of 2.5 m: 0, half, full, half, 0), so the root follows that.
    u = abs(z) / (HUMP_L / 2)
    return HUMP_H * (1 - u) if u <= 1 else 0.0


def root_arch(name):
    """A giant canopy root crossing the road: gnarled bark over the hump the
    car drives across (10 m of road), then rearing up in arches either side
    before diving into the ground. Built along z (the road runs along z)."""
    nz = 4 if far() else 16
    nx = 4 if far() else 10
    bm = bmesh.new()
    rows = []
    for i in range(nz + 1):
        z = -HUMP_L / 2 + HUMP_L * i / nz
        row = []
        for j in range(nx + 1):
            x = -ROAD_W / 2 - 0.3 + (ROAD_W + 0.6) * j / nx
            rid = 0.06 * math.sin(x * 2.1 + z * 0.7) ** 2 if not far() else 0
            row.append(bm.verts.new(G(x, hump(z) + 0.05 + rid, z)))
        rows.append(row)
    for i in range(nz):
        for j in range(nx):
            bm.faces.new((rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]))
    s = smooth(link(bm, "root"), 70)
    so = s.modifiers.new("sol", "SOLIDIFY"); so.thickness = 0.3; so.offset = -1
    apply_mod(s, so)
    # Braided strands across the hump, knotting at the edges.
    if not far():
        for k, dz in enumerate((-1.2, 0.0, 1.1)):
            pts = [(x, hump(dz + 0.3 * math.sin(x)) + 0.12, dz + 0.3 * math.sin(x)) for x in (-5.4, -3.5, -1.5, 0.5, 2.5, 4.5, 5.4)]
            tube("bark" if k % 2 else "root", pts, 0.16, 5)
    for s in (-1, 1):
        # The arches: two thick roots each side, up and over, into the ground.
        for k, (dz, top, reach) in enumerate(((-0.8, 4.6, 7.5), (1.0, 3.4, 6.2))):
            x0 = s * (ROAD_W / 2 + 0.4)
            pts = [(x0, hump(dz) * 0.8, dz), (s * (ROAD_W / 2 + 1.4), top * 0.75, dz * 1.2),
                   (s * (ROAD_W / 2 + 1 + reach * 0.4), top, dz * 1.5), (s * (ROAD_W / 2 + 1 + reach * 0.8), top * 0.6, dz * 1.7),
                   (s * (ROAD_W / 2 + 1 + reach), -0.5, dz * 1.8)]
            tube("root" if k else "bark", pts, 0.95 - 0.2 * k, 7)
        ball("root", (s * (ROAD_W / 2 + 0.6), 0.4, 0), 1.6, 1, 0.6)
        ball("moss", (s * (ROAD_W / 2 + 2.6), 4.4, -1.0), 0.9, 1, 0.4)
        if not far():
            for j in range(3):
                liana((s * (ROAD_W / 2 + 2.2 + j * 1.6), 4.2 - j * 0.5, -1.1 + j * 0.3), 2.0 + j, random.Random(j), sway=0.2)
    obj(name)


def bridge_deck(name):
    """2.5 m of rope-bridge deck (a road step): loose planks across 10 m on two
    sagging support ropes, no rails. The game rolls each step as the bridge sways."""
    rnd = random.Random(7)
    n = 6
    for k in range(n):
        z = -1.25 + (k + 0.5) * 2.5 / n
        w = ROAD_W + 0.4 + (rnd.random() - 0.5) * 0.5
        box("plank" if k % 3 == 0 else ("plank2" if k % 3 == 1 else "plank3"), ((rnd.random() - 0.5) * 0.2, -0.07, z),
            (w, 0.13, 0.34), 0.02 if not far() else 0, yaw=(rnd.random() - 0.5) * 0.04)
    for s in (-1, 1):
        cyl("rope", (s * (ROAD_W / 2 - 0.2), -0.2, 0), 0.07, 2.52, 5, axis="z", cap=False)
        cyl("rope", (s * (ROAD_W / 2 - 2.2), -0.2, 0), 0.05, 2.52, 4, axis="z", cap=False)
        if not far():
            # Rope lashings at the plank ends.
            for k in range(0, n, 2):
                z = -1.25 + (k + 0.5) * 2.5 / n
                cyl("rope", (s * (ROAD_W / 2 - 0.2), -0.12, z), 0.1, 0.12, 5, axis="z")
    obj(name)


def bridge_post(name):
    """A bridge anchor beside the road: a lashed log pair with the support ropes tied off."""
    for dz in (-0.5, 0.5):
        cyl("bark2", (0, 1.8, dz), 0.3, 4.2, 8, r1=0.24)
        cyl("plank3", (0, 3.95, dz), 0.26, 0.14, 8)
    box("plank3", (0, 2.9, 0), (0.3, 0.3, 1.6), 0.03)
    for y in (0.9, 1.6, 2.6):
        cyl("rope", (0, y, 0), 0.34, 0.18, 8)
        cyl("rope", (0, y, 0), 0.34, 0.18, 8)
    if not far():
        tube("rope", [(0, 2.6, 0), (-1.2, 1.4, 0.2), (-2.4, 0.2, 0.3)], 0.06, 4)
        for dz in (-0.5, 0.5):
            ball("moss", (0.1, 4.1, dz), 0.3, 1, 0.5)
            liana((0.2, 3.8, dz), 1.6, random.Random(3), sway=0.1, leaves=False)
    obj(name)


# ── The treetop colony (perched: deck at y = 0) ──────────────────────────────
DOWN = 46.0  # how far trunks and posts reach below the deck


def deck_disc(r, y=0.0, material="plank"):
    """A round plank deck (top at y) with a rim beam."""
    n = 8 if far() else 16
    cyl(material, (0, y - 0.15, 0), r, 0.3, n)
    if not far():
        for k in range(int(r * 2)):
            x = -r + 0.5 + k
            w = 2 * math.sqrt(max(0.0, r * r - x * x)) - 0.3
            if w > 0.3:
                box("plank2" if k % 2 else "plank3", (x, y + 0.01, 0), (0.45, 0.04, w))
    cyl("plank3", (0, y - 0.35, 0), r + 0.08, 0.22, n, cap=False)


def railing(r, y=0.0, gap=(math.pi * 0.35, math.pi * 0.65)):
    """A rope rail on posts round a deck, open where it faces the road (+z)."""
    n = 6 if far() else 12
    for k in range(n + 1):
        a = 2 * math.pi * k / n
        if gap[0] < a % (2 * math.pi) < gap[1]:
            continue
        cyl("bark2", (math.cos(a) * (r - 0.2), y + 0.55, math.sin(a) * (r - 0.2)), 0.07, 1.1, 5)
    if not far():
        pts = []
        for k in range(25):
            a = gap[1] + (2 * math.pi - (gap[1] - gap[0])) * k / 24
            pts.append((math.cos(a) * (r - 0.2), y + 1.0 - 0.08 * math.sin(k * math.pi / 4) ** 2, math.sin(a) * (r - 0.2)))
        tube("rope", pts, 0.04, 4)


def hut(c, w, d, h, roof="thatch"):
    """A little plank hut on a deck with a steep thatched roof and a lit doorway facing +z."""
    x, y, z = c
    box("plank2", (x, y + h / 2, z), (w, h, d), 0.03)
    if not far():
        for k in range(int(w / 0.5)):
            box("plank3", (x - w / 2 + 0.25 + k * 0.5, y + h / 2, z + d / 2 + 0.02), (0.06, h, 0.04))
    box("lamp", (x, y + 0.9, z + d / 2 + 0.03), (0.8, 1.6, 0.04))
    box("lamp", (x + w / 2 + 0.03, y + 1.4, z), (0.04, 0.6, 0.7))
    # A four-sided thatch roof, overhanging.
    bm = bmesh.new()
    ov = 0.6
    b = [bm.verts.new(G(x + sx * (w / 2 + ov), y + h - 0.1, z + sz * (d / 2 + ov))) for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    t = bm.verts.new(G(x, y + h + max(w, d) * 0.75, z))
    for i in range(4):
        bm.faces.new((b[i], b[(i + 1) % 4], t))
    bm.faces.new(list(reversed(b)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    link(bm, roof)
    if not far():
        cyl("thatch2", (x, y + h + max(w, d) * 0.75, z), 0.12, 0.6, 5)


def lantern_at(p, drop=0.6):
    if not far():
        tube("rope", [p, (p[0], p[1] - drop, p[2])], 0.02, 3)
    box("lamp", (p[0], p[1] - drop - 0.2, p[2]), (0.26, 0.36, 0.26))
    box("dark", (p[0], p[1] - drop + 0.01, p[2]), (0.32, 0.05, 0.32))


def colony_trunk(r, up, rnd):
    """A huge host tree through the deck: from far below to a crown above."""
    tube("bark", [(0, -DOWN, 0), (0.3, -DOWN * 0.5, -0.2), (0, 0, 0), (-0.2, up * 0.6, 0.2), (0, up, 0)], r, 9)
    crown((0, up + 3, 0), 7.5, ["leaf", "leaf2", "leaf3"], 4 if not far() else 1, rnd, 0.45)
    if not far():
        for k in range(3):
            a = 2 * math.pi * k / 3 + 0.4
            liana((math.cos(a) * 4, up + 0.5, math.sin(a) * 4), 9 + 3 * k, rnd)


def treehouse(name, seed, two=False):
    """A treehouse: a round deck round a giant trunk, a hut, lanterns, a rope
    rail; two: a second, smaller deck up a rope ladder with a lookout hut."""
    rnd = random.Random(seed)
    colony_trunk(1.2, 20 if two else 15, rnd)
    deck_disc(5.0)
    railing(5.0)
    hut((-1.6, 0, -1.8), 3.2, 2.6, 2.4)
    # Diagonal braces from the trunk to the deck.
    for k in range(4 if not far() else 2):
        a = 2 * math.pi * k / 4 + 0.8
        tube("bark2", [(math.cos(a) * 1.0, -4.5, math.sin(a) * 1.0), (math.cos(a) * 4.4, -0.35, math.sin(a) * 4.4)], 0.16, 5)
    for k in range(3):
        a = 2 * math.pi * k / 3 + 1.2
        lantern_at((math.cos(a) * 4.6, 2.2, math.sin(a) * 4.6), 0.8)
        if not far():
            cyl("bark2", (math.cos(a) * 4.6, 1.2, math.sin(a) * 4.6), 0.06, 2.4, 4)
    if two:
        y2 = 7.5
        cyl("plank", (1.0, y2 - 0.15, 0.5), 3.0, 0.3, 8 if far() else 14)
        for k in range(3 if not far() else 2):
            a = 2 * math.pi * k / 3
            tube("bark2", [(math.cos(a) * 1.0, y2 - 4, math.sin(a) * 1.0), (1.0 + math.cos(a) * 2.6, y2 - 0.3, 0.5 + math.sin(a) * 2.6)], 0.13, 5)
        hut((1.6, y2, 0.8), 2.2, 2.0, 2.0, "thatch2")
        # The rope ladder up.
        lx, lz = 3.4, 2.0
        for s in (-0.3, 0.3):
            tube("rope", [(lx + s, 0, lz), (lx + s, y2, lz - 0.6)], 0.035, 3)
        if not far():
            for k in range(12):
                t = (k + 0.5) / 12
                box("plank3", (lx, t * y2, lz - 0.6 * t), (0.62, 0.05, 0.12))
        lantern_at((-1.0, y2 + 2.6, 2.5), 0.5)
    obj(name)


def platform(name, seed):
    """A bare lookout deck round a trunk, with lanterns and hanging baskets."""
    rnd = random.Random(seed)
    colony_trunk(1.0, 13, rnd)
    deck_disc(3.6, 0, "plank2")
    railing(3.6)
    for k in range(3 if not far() else 2):
        a = 2 * math.pi * k / 3 + 2.0
        tube("bark2", [(math.cos(a) * 0.9, -3.5, math.sin(a) * 0.9), (math.cos(a) * 3.2, -0.35, math.sin(a) * 3.2)], 0.14, 5)
    for k in range(4):
        a = 2 * math.pi * k / 4 + 0.4
        lantern_at((math.cos(a) * 2.2, 3.6, math.sin(a) * 2.2), 1.2)
    if not far():
        for k in range(2):
            a = 2 * math.pi * k / 2 + 1.0
            cyl("thatch", (math.cos(a) * 3.4, -1.2, math.sin(a) * 3.4), 0.35, 0.5, 8, r1=0.5)
            ball("flower3", (math.cos(a) * 3.4, -0.85, math.sin(a) * 3.4), 0.35, 1, 0.6)
    obj(name)


def stilts(name):
    """Road stilts for the plank causeway (9 m wide): log legs down from the deck
    with cross braces, lashed with rope."""
    for s in (-1, 1):
        x = s * 4.0
        cyl("bark2", (x, -DOWN / 2, 0), 0.28, DOWN, 7)
        if not far():
            for y in (-0.6, -1.0):
                cyl("rope", (x, y, 0), 0.33, 0.14, 7)
    cyl("bark2", (0, -0.5, 0), 0.22, 8.6, 6, axis="x")
    for k in range(6):
        y0 = -1.5 - k * 6.5
        tube("bark3", [(-4.0, y0, 0), (4.0, y0 - 5.5, 0)] if k % 2 else [(4.0, y0, 0), (-4.0, y0 - 5.5, 0)], 0.12, 4)
    obj(name)


def skybridge(name, seed):
    """A decorative rope walkway slung between two trees beside the colony (perched)."""
    rnd = random.Random(seed)
    L = 24
    for s in (-1, 1):
        tube("bark", [(s * L / 2, -DOWN, 0), (s * L / 2 + 0.3, -10, 0), (s * L / 2, 12, 0)], 0.8, 7)
        crown((s * L / 2, 15, 0), 5.5, ["leaf2", "leaf"], 3 if not far() else 1, rnd, 0.5)
        cyl("plank", (s * L / 2, 3.7, 0), 2.2, 0.25, 8 if far() else 12)
    n = 12 if not far() else 6
    for side in (-0.5, 0.5):
        pts = [(-L / 2 + 2 + (L - 4) * k / n, 3.6 - 1.4 * math.sin(math.pi * k / n), side) for k in range(n + 1)]
        tube("rope", pts, 0.04, 3)
        tube("rope", [(x, y + 1.0, z * 1.6) for x, y, z in pts], 0.03, 3)
    if not far():
        for k in range(n * 2):
            t = (k + 0.5) / (n * 2)
            box("plank2" if k % 2 else "plank3", (-L / 2 + 2 + (L - 4) * t, 3.55 - 1.4 * math.sin(math.pi * t), 0), (0.3, 0.06, 1.1))
    obj(name)


def lanterns(name):
    """A string of lanterns between two poles (by the road)."""
    for s in (-1, 1):
        cyl("bark2", (s * 4, 2.6, 0), 0.12, 5.2, 6)
    pts = [(-4 + 8 * k / 8, 5.0 - 1.0 * math.sin(math.pi * k / 8), 0) for k in range(9)]
    tube("rope", pts, 0.025, 3)
    for k in range(1, 8):
        lantern_at(pts[k], 0.25)
    obj(name)


# ── Ruins ────────────────────────────────────────────────────────────────────
def temple(name):
    """An overgrown stepped temple: stone tiers, a stair, a shrine on top, roots and moss all over."""
    rnd = random.Random(11)
    tiers = 5
    for k in range(tiers):
        w = 22 - k * 3.6
        box("stone" if k % 2 else "stone2", (0, 1.6 + k * 3.2, 0), (w, 3.2, w), 0.15)
    box("stone3", (0, 1.6 + tiers * 3.2 - 0.2 + 2.2, 0), (5, 4.4, 5), 0.1)
    box("dark", (0, 1.6 + tiers * 3.2 + 1.2, 2.52), (1.6, 2.6, 0.05))
    # The stair up the front (+z): solid steps from the ground to the shrine.
    steps = tiers * 4 if not far() else tiers
    rise = tiers * 3.2 / steps
    for k in range(steps):
        zf = 12.4 - (k + 1) * (12.4 - 2.6) / steps
        box("stone3" if k % 2 else "stone2", (0, (k + 0.5) * rise, zf / 2 + 0.6), (4.2, rise, zf), 0.02 if not far() else 0)
    if not far():
        box("jade", (0, 1.6 + tiers * 3.2 + 4.0, 2.55), (0.8, 0.8, 0.05))
    for k in range(9 if not far() else 4):
        a = rnd.random() * 6.28
        y = 1 + rnd.random() * 14
        w = 22 - (y / 3.2) * 3.6
        ball("moss" if k % 2 else "leaf2", (math.cos(a) * w / 2, y, math.sin(a) * w / 2), 1.6 + rnd.random() * 1.4, 1, 0.5)
    # A fig strangling the corner.
    tube("bark3", [(10, -0.5, 9), (8.5, 8, 7.5), (6.5, 16, 5), (4, 22, 3)], 0.55, 6)
    crown((4, 24, 3), 5, ["leaf3", "leaf"], 3 if not far() else 1, rnd, 0.5)
    if not far():
        for k in range(4):
            liana((-9 + k * 6, 16 - k, 10 - k * 1.5), 6 + k * 2, rnd, sway=0.3)
    obj(name)


def ruin_wall(name):
    """A crumbling carved wall with a doorway, roots over it, moss on top."""
    rnd = random.Random(5)
    for k in range(6):
        x = -6 + k * 2.4
        h = 4.5 - (1.8 if k in (0, 5) else 0) + rnd.random() * 0.6
        if k in (2, 3):
            box("stone2", (x, h - 0.6, 0), (2.3, 1.2, 1.2), 0.08)
            continue
        box("stone" if k % 2 else "stone2", (x, h / 2, 0), (2.3, h, 1.2), 0.08)
        if not far():
            box("stone3", (x, h * 0.6, 0.61), (1.6, 0.8, 0.04))
    for x in (-6, 0, 6):
        ball("moss", (x, 4.0, 0), 1.0, 1, 0.4)
    tube("root", [(4.5, 4.8, 0.3), (5.2, 3, 0.9), (5.6, 0.5, 1.4), (6.2, -0.4, 2)], 0.28, 5)
    tube("root", [(4.5, 4.8, 0), (3.5, 2.5, -0.8), (3.0, -0.4, -1.6)], 0.22, 5)
    if not far():
        liana((-3.5, 4.5, 0.6), 3.0, rnd, sway=0.2)
    obj(name)


def stele(name):
    """A carved stone stele, tilted, with a jade glyph and moss."""
    box("stone3", (0, 2.2, 0), (1.4, 4.4, 0.6), 0.08, yaw=0.1)
    box("stone2", (0, 0.3, 0), (2.0, 0.6, 1.2), 0.05)
    box("jade", (0, 3.1, 0.31), (0.6, 0.6, 0.03))
    if not far():
        for k in range(4):
            box("stone2", (0, 1.0 + k * 0.5, 0.31), (1.0, 0.12, 0.03))
    ball("moss", (0, 4.4, 0), 0.6, 1, 0.5)
    obj(name)


# ── Race furniture ───────────────────────────────────────────────────────────
def stand(name, w):
    """A wooden grandstand: plank tiers on log posts, a thatched roof, flags."""
    d, rows = 8, 6
    for r in range(rows):
        y = 0.5 + r * 0.65
        box("plank" if r % 2 else "plank2", (0, y / 2, d / 2 - 1.0 - r * 1.0), (w, y, 1.0), 0.02)
    box("plank3", (0, 2.6, -d / 2 + 0.4), (w, 5.2, 0.3))
    for k in range(6):
        x = -w / 2 + 0.5 + k * (w - 1) / 5
        cyl("bark2", (x, 3.6, d / 2 - 0.4), 0.2, 7.2, 7)
        cyl("bark2", (x, 3.6, -d / 2 + 0.4), 0.2, 7.2, 7)
    bm = bmesh.new()
    vs = [bm.verts.new(G(*p)) for p in ((-w / 2 - 0.6, 6.8, d / 2 + 0.8), (w / 2 + 0.6, 6.8, d / 2 + 0.8), (w / 2 + 0.6, 8.6, 0), (-w / 2 - 0.6, 8.6, 0),
                                         (-w / 2 - 0.6, 6.8, -d / 2 - 0.8), (w / 2 + 0.6, 6.8, -d / 2 - 0.8))]
    bm.faces.new((vs[0], vs[1], vs[2], vs[3])); bm.faces.new((vs[3], vs[2], vs[5], vs[4]))
    ob = link(bm, "thatch")
    so = ob.modifiers.new("sol", "SOLIDIFY"); so.thickness = 0.35
    apply_mod(ob, so)
    for k in range(int(w / 3)):
        x = -w / 2 + 1.5 + k * 3
        box(["canvas_r", "canvas_y", "canvas_g"][k % 3], (x, 6.3, d / 2 + 0.85), (1.2, 1.0, 0.04))
    if not far():
        cols = ["canvas_r", "canvas_g", "canvas_y", "trimw", "flower2", "flower3"]
        for r in range(rows):
            for k in range(int(w / 1.2)):
                if (k * 5 + r * 3) % 7 == 0: continue
                x = -w / 2 + 0.6 + k * 1.2
                box(cols[(k + r) % 6], (x, 0.5 + r * 0.65 + 0.42, d / 2 - 1.0 - r * 1.0), (0.5, 0.6, 0.35), 0.04)
    obj(name)


def chevron(name, way):
    """A wooden chevron board on log posts, lamp arrows (sequenced)."""
    lamp = "arrow" if way > 0 else "arrowl"
    for s in (-1, 1):
        cyl("bark2", (s * 0.95, 1.1, -0.05), 0.09, 2.2, 6)
    box("plank3", (0, 2.2, 0.0), (2.4, 1.0, 0.1), 0.02)
    if not far():
        tube("rope", [(-1.2, 2.72, 0.06), (1.2, 2.72, 0.06)], 0.03, 3)
        ball("moss", (0.9 * way, 2.75, 0), 0.25, 1, 0.5)
    for c in (-0.72, 0.0, 0.72):
        if far():
            box(lamp, ((c + 0.1) * way, 2.2, 0.06), (0.32, 0.6, 0.02))
            continue
        for v in (-0.3, -0.15, 0.0, 0.15, 0.3):
            u = c + (0.3 - abs(v)) * 0.75
            cyl(lamp, (u * way, 2.2 + v, 0.065), 0.07, 0.03, 8, axis="z")
    obj(name)


# ── The boulder chase ───────────────────────────────────────────────────────
def rock_ball(material, c, r, rnd, sub, rough=0.12, sy=1.0):
    """A lumpy rock: an icosphere pushed in and out by a few smooth waves."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=1)
    w = [(rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(2, 5), rnd.uniform(0, 6)) for _ in range(5)]
    for v in bm.verts:
        x, y, z = v.co.x, v.co.z, -v.co.y
        k = 1.0
        for a, b, cc, f, ph in w:
            k += rough / len(w) * 2 * math.sin(f * (a * x + b * y + cc * z) + ph)
        v.co = G(c[0] + x * r * k, c[1] + y * r * k * sy, c[2] + z * r * k)
    return smooth(link(bm, material), 55)


def rolling_stone(name):
    """The great round temple stone that rolls after you: rough granite, a
    carved band of glyph blocks round it, a jade eye, moss in its hollows.
    Its middle is at y = 0 (the game rolls it about there); radius 6."""
    rnd = random.Random(70)
    r = 6.0
    rock_ball("stone2", (0, 0, 0), r, rnd, 2 if far() else 4, 0.06)
    n = 8 if far() else 16
    for k in range(n):
        a = 2 * math.pi * k / n
        box("stone3" if k % 2 else "stone", (math.cos(a) * (r - 0.05), 0, math.sin(a) * (r - 0.05)), (2.0, 1.7, 0.5), 0.08 if not far() else 0, yaw=math.pi / 2 - a)
    if not far():
        # A carved eye on each side, and the cracks of its long fall.
        for sd in (-1, 1):
            cyl("jade", (0, 0, sd * (r - 0.15)), 1.1, 0.5, 16, axis="z")
            cyl("dark", (0, 0, sd * (r + 0.05)), 0.45, 0.3, 12, axis="z")
        for k in range(14):
            a, b = rnd.uniform(0, 6.28), rnd.uniform(-1.1, 1.1)
            ball("moss" if k % 3 else "moss2", (math.cos(a) * math.cos(b) * r * 0.97, math.sin(b) * r * 0.97, math.sin(a) * math.cos(b) * r * 0.97), 0.8 + rnd.random() * 0.9, 1, 0.45)
    obj(name)


def smash_hut(name):
    """A flimsy bamboo stall right on the road: posts, a slatted counter and a
    thatched roof, baskets of fruit. Smashed to pieces when hit."""
    rnd = random.Random(71)
    for x in (-1.9, 1.9):
        for z in (-1.4, 1.4):
            cyl("bamboo2", (x, 1.7, z), 0.1, 3.4, 6)
    box("bamboo", (0, 1.0, 1.4), (3.9, 0.1, 0.5))
    box("plank3", (0, 0.5, 1.4), (3.8, 1.0, 0.08))
    for k in range(4 if not far() else 2):
        box("thatch" if k % 2 else "thatch2", (0, 3.4 + k * 0.28, 0), (4.6 - k * 1.0, 0.3, 3.6 - k * 0.8), 0.05 if not far() else 0)
    if not far():
        for k in range(5):
            x = -1.5 + k * 0.75
            cyl("thatch2", (x, 1.2, 1.4), 0.3, 0.35, 8)
            ball(["flower2", "flowery", "banana", "flower", "berry"][k], (x, 1.45, 1.4), 0.24, 1, 0.8)
        for k in range(3):
            box("canvas_r" if k % 2 else "canvas_y", (-1.2 + k * 1.2, 2.9, 1.85), (1.1, 0.6, 0.03))
    obj(name)


def smash_crates(name):
    """A pile of supply crates and a barrel blocking a lane."""
    rnd = random.Random(72)
    spots = [(-0.9, 0.5, 0, 1.0), (0.3, 0.5, 0.1, 1.0), (-0.3, 1.5, 0, 0.95), (1.2, 0.4, -0.4, 0.8), (0.5, 1.4, -0.1, 0.8)]
    for k, (x, y, z, w) in enumerate(spots if not far() else spots[:3]):
        box("plank" if k % 2 else "plank2", (x, y, z), (w, w, w), 0.04 if not far() else 0, yaw=rnd.uniform(-0.3, 0.3))
        if not far():
            box("plank3", (x, y, z + w / 2 + 0.01), (w * 0.9, 0.12, 0.02), 0, yaw=0)
    cyl("plank3", (-1.6, 0.55, 0.3), 0.42, 1.1, 10)
    if not far():
        cyl("trim", (-1.6, 0.9, 0.3), 0.44, 0.08, 10)
        cyl("trim", (-1.6, 0.2, 0.3), 0.44, 0.08, 10)
    obj(name)


def smash_fence(name):
    """A bamboo barricade across half the road: sharpened stakes lashed to
    rails, leaning outward. 5 m long."""
    rnd = random.Random(73)
    n = 6 if far() else 13
    for k in range(n):
        x = -2.4 + 4.8 * k / (n - 1)
        h = 1.9 + rnd.random() * 0.6
        tube("bamboo" if k % 2 else "bamboo2", [(x, 0, 0), (x, h, 0.35)], 0.09, 5)
        if not far():
            cyl("bamboo2", (x, h + 0.15, 0.38), 0.09, 0.3, 5, r1=0.0)
    for y in (0.6, 1.4):
        box("rope", (0, y, 0.12 if y < 1 else 0.22), (5.0, 0.12, 0.12))
    obj(name)


def falls_cliff(name):
    """The cliff the river pours over, with the mouth of the cave at its foot:
    jagged rock 70 m wide and 50 m high (its face at z = 0, toward +z), the
    road's way into the cave in the middle: a tall cleft (17 m wide, 21 high),
    room for a car still flying from the jump. Vines and moss hang down; the
    lip the water spills from is dark and wet."""
    rnd = random.Random(74)
    W, H, HW, HH = 35.0, 50.0, 8.5, 21.0
    cols = 8 if far() else 18
    for i in range(cols):
        x0 = -W + 2 * W * i / cols
        x1 = x0 + 2 * W / cols
        xm = (x0 + x1) / 2
        dz = rnd.uniform(-2.5, 1.0)
        top = H + rnd.uniform(-5, 4) - (abs(xm) / W) ** 2 * 12
        if abs(xm) < HW + 1.0:
            # Over the cave mouth: a lintel of rock.
            box("stone2" if i % 2 else "stone", (xm, (HH + top) / 2, -10 + dz), (x1 - x0 + 0.6, top - HH, 20), 0)
        else:
            box("stone2" if i % 2 else "stone", (xm, top / 2 - 4, -10 + dz), (x1 - x0 + 0.6, top + 8, 20), 0)
    # Boulders and ledges along the face (rough, not a flat wall).
    for k in range(14 if far() else 40):
        x = rnd.uniform(-W, W)
        if abs(x) < HW + 2:
            y = rnd.uniform(HH + 2, H - 2)
        else:
            y = rnd.uniform(0, H - 4)
        rock_ball("stone2" if k % 3 else "stone3", (x, y, rnd.uniform(-1.5, 0.8)), rnd.uniform(2.0, 4.5), rnd, 1 if far() else 2, 0.15, 0.8)
    # The mouth: rocks framing it.
    n = 16 if not far() else 7
    for k in range(n):
        t = k / (n - 1)
        a = math.pi * t
        # A pointed arch: straight sides most of the way up, closing at the top.
        rock_ball("stone3", (math.cos(a) * (HW + 1.6) * (1 - 0.25 * math.sin(a) ** 6), HH * math.sin(a) ** 0.6 * 0.97 + 0.5, 0.6), 2.4, rnd, 1 if far() else 2, 0.2)
    # The wet lip where the river goes over.
    box("dark", (0, H + 0.6, 0.2), (16, 1.6, 3), 0)
    if not far():
        for k in range(16):
            x = rnd.uniform(-W, W)
            if abs(x) < 9: continue
            ball("moss" if k % 2 else "leaf3", (x, rnd.uniform(6, H), 0.8), rnd.uniform(1.2, 2.6), 1, 0.5)
            liana((x, rnd.uniform(14, H), 1.2), rnd.uniform(5, 12), rnd, sway=0.2)
        for k in range(6):
            crown((rnd.uniform(-W, W), H + 2, rnd.uniform(-14, -2)), 5, ["leaf", "leaf3", "leaf2"], 2, rnd, 0.5)
    obj(name)


def cave_exit(name):
    """Where the road comes up out of the cave: a ragged rock arch, ferns and
    roots over it (it faces +z, the way out; the road runs through x = 0)."""
    rnd = random.Random(75)
    HW, HH = 8.5, 9.5
    n = 9 if far() else 15
    for k in range(n):
        a = math.pi * k / (n - 1)
        rock_ball("stone2" if k % 2 else "stone", (math.cos(a) * (HW + 1.6), math.sin(a) * HH + 0.3, rnd.uniform(-1, 1)), 2.6 + rnd.random(), rnd, 1 if far() else 2, 0.2)
    rock_ball("stone", (0, HH + 3.5, -1), 6, rnd, 1 if far() else 2, 0.15, 0.6)
    if not far():
        for k in range(6):
            ball("moss" if k % 2 else "fern", (rnd.uniform(-9, 9), HH + 4 + rnd.random() * 2, rnd.uniform(-2, 2)), 1.6, 1, 0.5)
            liana((rnd.uniform(-8, 8), HH + 1, 1.5), rnd.uniform(3, 6), rnd, sway=0.2)
    obj(name)


def crystals(name):
    """Glowing crystals growing out of a cave wall (toward -x: it's placed on
    the road's right-hand wall facing in; the game turns it for the left)."""
    rnd = random.Random(76)
    rock_ball("stone2", (0.3, 0, 0), 1.0, rnd, 1, 0.2, 0.8)
    for k in range(6 if not far() else 3):
        a = rnd.uniform(-0.9, 0.9)
        b = rnd.uniform(-0.6, 0.9)
        L = rnd.uniform(0.9, 2.0)
        base = (-0.2, rnd.uniform(-0.4, 0.4), rnd.uniform(-0.5, 0.5))
        tip = (base[0] - math.cos(a) * L, base[1] + math.sin(b) * L, base[2] + math.sin(a) * L * 0.6)
        tube("lamp" if k % 2 else "jade", [base, tip], 0.16 + rnd.random() * 0.1, 5)
    obj(name)


def stalag(name):
    """Stalagmites: a cluster of pale stone spikes on the cave floor."""
    rnd = random.Random(77)
    for k in range(5 if not far() else 3):
        x, z = rnd.uniform(-0.9, 0.9), rnd.uniform(-0.9, 0.9)
        h = rnd.uniform(1.2, 3.6)
        cyl("stone3" if k % 2 else "stone", (x, h / 2, z), rnd.uniform(0.25, 0.5), h, 7, r1=0.03)
    obj(name)


# ── Build ────────────────────────────────────────────────────────────────────
def build():
    kapok("kapok_a", 34, 1)
    kapok("kapok_b", 28, 2)
    fig("fig", 24, 3)
    canopy("canopy_a", 18, 4, ["leaf2", "leaf", "leaf4"])
    canopy("canopy_b", 14, 5, ["leaf4", "leafy", "leaf2"])
    canopy("canopy_c", 16, 6, ["leaf3", "leaf", "leaf2"])
    giant("giant_a", 30, 31)
    giant("giant_b", 27, 32)
    acai("acai", 7)
    treefern("treefern", 5.5, 8)
    banana("banana", 9)
    bamboo("bamboo", 10)
    monstera("monstera", 11)
    heliconia("heliconia", 12)
    bromeliad("bromeliad", 13)
    ferns("ferns", 14)
    flowers("flowers", 15)
    curtain("curtain", 16)
    log("log", 17)
    boulder("boulder_a", 1.8, 18)
    boulder("boulder_b", 3.2, 19)
    mushrooms("mushrooms", 20)
    root_arch("root_arch")
    bridge_deck("bridge_deck")
    bridge_post("bridge_post")
    treehouse("treehouse_a", 21)
    treehouse("treehouse_b", 22, two=True)
    platform("platform", 23)
    stilts("stilts")
    skybridge("skybridge", 24)
    lanterns("lanterns")
    temple("temple")
    ruin_wall("ruin_wall")
    stele("stele")
    stand("stand", 30)
    chevron("chevron_r", 1)
    chevron("chevron_l", -1)
    rolling_stone("rolling_stone")
    smash_hut("smash_hut")
    smash_crates("smash_crates")
    smash_fence("smash_fence")
    falls_cliff("falls_cliff")
    cave_exit("cave_exit")
    crystals("crystals")
    stalag("stalag")


build_both(build)
export()
