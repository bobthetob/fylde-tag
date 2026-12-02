"""
Turns raw OpenStreetMap data (from the Overpass API) into a compact map file the game loads.

Usage:
    python build_map.py <osm.json> <out.json> <south> <west> <north> <east> "<Map name>"

Coordinates in the output are metres: x = east, z = south (so north is -z, like three.js).
"""
import json, math, random, sys

src, out = sys.argv[1], sys.argv[2]
S, W, N, E = map(float, sys.argv[3:7])
NAME = sys.argv[7] if len(sys.argv) > 7 else "Map"

lat0, lon0 = (S + N) / 2, (W + E) / 2
KX = 111320 * math.cos(math.radians(lat0))
KY = 111320.0


def to_xz(lat, lon):
    return ((lon - lon0) * KX, -(lat - lat0) * KY)


minX, minZ = to_xz(N, W)
maxX, maxZ = to_xz(S, E)
rnd = random.Random(1234)


def ring_from_geom(geom):
    pts = [to_xz(g["lat"], g["lon"]) for g in geom]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    return pts


def signed_area(p):
    a = 0
    for i in range(len(p)):
        x1, z1 = p[i]
        x2, z2 = p[(i + 1) % len(p)]
        a += x1 * z2 - x2 * z1
    return a / 2


def centroid(p):
    return (sum(x for x, _ in p) / len(p), sum(z for _, z in p) / len(p))


def inside_bounds(x, z, pad=0):
    return minX - pad <= x <= maxX + pad and minZ - pad <= z <= maxZ + pad


def clip_rect(poly):
    """Sutherland-Hodgman clip of a polygon to the map rectangle."""
    def clip(pts, inside, inter):
        res = []
        for i in range(len(pts)):
            a, b = pts[i - 1], pts[i]
            ia, ib = inside(a), inside(b)
            if ib:
                if not ia:
                    res.append(inter(a, b))
                res.append(b)
            elif ia:
                res.append(inter(a, b))
        return res

    def ix(a, b, x):
        t = (x - a[0]) / (b[0] - a[0])
        return (x, a[1] + t * (b[1] - a[1]))

    def iz(a, b, z):
        t = (z - a[1]) / (b[1] - a[1])
        return (a[0] + t * (b[0] - a[0]), z)

    p = poly
    for inside, inter in [
        (lambda q: q[0] >= minX, lambda a, b: ix(a, b, minX)),
        (lambda q: q[0] <= maxX, lambda a, b: ix(a, b, maxX)),
        (lambda q: q[1] >= minZ, lambda a, b: iz(a, b, minZ)),
        (lambda q: q[1] <= maxZ, lambda a, b: iz(a, b, maxZ)),
    ]:
        if not p:
            break
        p = clip(p, inside, inter)
    return p


def flat(pts):
    o = []
    for x, z in pts:
        o += [round(x, 1), round(z, 1)]
    return o


def norm_ccw(p):
    return p if signed_area(p) > 0 else p[::-1]


# ---------- building heights / looks ----------
HOUSE = {"semidetached_house", "house", "detached", "terrace", "bungalow", "residential"}
SMALL = {"garage", "garages", "carport", "shed", "hut", "roof"}


def building_height(t, area):
    if "height" in t:
        try:
            return float(str(t["height"]).split()[0])
        except ValueError:
            pass
    if "building:levels" in t:
        try:
            return float(t["building:levels"]) * 3.2 + 1
        except ValueError:
            pass
    b = t.get("building", "yes")
    if b == "bungalow":
        return 4.5
    if b in HOUSE:
        return 7.5
    if b in SMALL:
        return 2.6
    if b in ("school", "college", "university"):
        return 11
    if b in ("apartments", "hotel"):
        return 12
    if b in ("office",):
        return 10
    if b in ("industrial", "warehouse", "post_depot"):
        return 8
    if b in ("church", "chapel") or t.get("amenity") == "place_of_worship":
        return 12
    if b in ("farm_auxiliary", "barn"):
        return 5
    if area < 35:
        return 2.8
    if area < 220:
        return 7.5
    return 9


def building_style(t):
    """0 brick house, 1 render/white house, 2 garage, 3 big modern, 4 industrial, 5 church/old"""
    b = t.get("building", "yes")
    if b in SMALL:
        return 2
    if b in ("school", "college", "university", "office", "hotel", "apartments", "retail", "commercial"):
        return 3
    if b in ("industrial", "warehouse", "post_depot", "farm_auxiliary", "barn", "service"):
        return 4
    if b in ("church", "chapel") or t.get("amenity") == "place_of_worship":
        return 5
    return 0 if rnd.random() < 0.62 else 1


# ---------- areas ----------
def area_kind(t):
    lu, le, na, am = t.get("landuse"), t.get("leisure"), t.get("natural"), t.get("amenity")
    if na == "water" or lu in ("basin", "reservoir"):
        return "water"
    if na in ("wood", "scrub") or lu == "forest":
        return "wood"
    if am == "parking":
        return "paved"
    if le == "pitch":
        return "pitch"
    if le == "playground":
        return "play"
    if lu in ("farmland", "meadow") or na == "grassland":
        return "field"
    if lu in ("farmyard", "construction", "brownfield"):
        return "dirt"
    if lu in ("grass", "recreation_ground", "village_green", "cemetery", "allotments") or le in (
        "park", "garden", "golf_course", "miniature_golf", "common"
    ):
        return "grass"
    if lu in ("industrial", "commercial", "retail"):
        return "lot"
    return None


ROAD_W = {
    "motorway": 14, "trunk": 11, "primary": 10, "secondary": 9, "tertiary": 8,
    "residential": 7, "unclassified": 7, "living_street": 6, "construction": 6,
    "service": 4, "track": 3, "pedestrian": 3,
    "footway": 2, "path": 2, "cycleway": 2.2, "steps": 2, "bridleway": 2,
}
FOOT = {"footway", "path", "cycleway", "steps", "bridleway", "pedestrian", "track"}


def osm_tree(x, z):
    h = rnd.uniform(7, 11)
    return [round(x, 1), round(z, 1), round(h, 1), round(h * rnd.uniform(0.3, 0.4), 1), 1 if rnd.random() < 0.12 else 0]


def pip(ring, x, z):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


wood_polys = []

data = json.load(open(src, encoding="utf-8"))
buildings, roads, areas, trees, labels = [], [], [], [], []


def outer_rings(e):
    if e["type"] == "way" and "geometry" in e:
        return [ring_from_geom(e["geometry"])]
    rings = []
    if e["type"] == "relation":
        for m in e.get("members", []):
            if m.get("role") == "outer" and "geometry" in m:
                g = m["geometry"]
                if g[0]["lat"] == g[-1]["lat"] and g[0]["lon"] == g[-1]["lon"]:
                    rings.append(ring_from_geom(g))
    return rings


for e in data["elements"]:
    t = e.get("tags", {})
    if e["type"] == "node":
        if t.get("natural") == "tree":
            x, z = to_xz(e["lat"], e["lon"])
            if inside_bounds(x, z):
                trees.append(osm_tree(x, z))
        continue

    if "building" in t:
        for ring in outer_rings(e):
            if len(ring) < 3:
                continue
            cx, cz = centroid(ring)
            if not inside_bounds(cx, cz):
                continue
            a = abs(signed_area(ring))
            if a < 4:
                continue
            ring = norm_ccw(ring)
            buildings.append([round(building_height(t, a), 1), building_style(t)] + flat(ring))
            if "name" in t and a > 300:
                labels.append([t["name"], round(cx, 1), round(cz, 1)])
        continue

    if "highway" in t and e["type"] == "way" and "geometry" in e:
        hw = t["highway"]
        if t.get("area") == "yes" or hw not in ROAD_W:
            continue
        pts = [to_xz(g["lat"], g["lon"]) for g in e["geometry"]]
        if not any(inside_bounds(x, z, 30) for x, z in pts):
            continue
        roads.append([ROAD_W[hw], 1 if hw in FOOT else 0] + flat(pts))
        continue

    if t.get("natural") == "tree_row" and "geometry" in e:
        pts = [to_xz(g["lat"], g["lon"]) for g in e["geometry"]]
        for i in range(len(pts) - 1):
            (x1, z1), (x2, z2) = pts[i], pts[i + 1]
            n = max(1, int(math.hypot(x2 - x1, z2 - z1) / 7))
            for k in range(n):
                x, z = x1 + (x2 - x1) * k / n, z1 + (z2 - z1) * k / n
                if inside_bounds(x, z):
                    trees.append(osm_tree(x, z))
        continue

    kind = area_kind(t)
    if kind:
        for ring in outer_rings(e):
            if len(ring) < 3:
                continue
            ring = clip_rect(ring)
            if len(ring) < 3 or abs(signed_area(ring)) < 2:
                continue
            ring = norm_ccw(ring)
            areas.append([kind] + flat(ring))
            a = abs(signed_area(ring))
            if kind == "wood":
                wood_polys.append(ring)
            if "name" in t and a > 3000:
                cx, cz = centroid(ring)
                labels.append([t["name"], round(cx, 1), round(cz, 1)])


# ---------- real trees (Forest Research "Trees Outside Woodland", from 2018 LiDAR) ----------
TOW = sys.argv[9] if len(sys.argv) > 9 else None
real_tree_count = 0
if TOW:
    tow = json.load(open(TOW, encoding="utf-8"))
    for f in tow["features"]:
        p = f["properties"]
        g = f["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        mean = p.get("meanht") or 6
        lo = max(3.0, p.get("minht") or mean * 0.7)
        hi = max(lo + 0.5, p.get("maxht") or mean * 1.3)
        std = p.get("stdvht") or 1.0
        for poly in polys:
            ring = [to_xz(lat, lon) for lon, lat in poly[0]]
            if len(ring) > 1 and ring[0] == ring[-1]:
                ring = ring[:-1]
            if len(ring) < 3:
                continue
            a = abs(signed_area(ring))
            cx, cz = centroid(ring)
            if p.get("woodland_type") == "Lone Tree" or a < 45:
                if inside_bounds(cx, cz):
                    h = min(26, max(3.5, hi * 0.95))
                    cr = min(9, max(1.4, math.sqrt(a / math.pi)))
                    trees.append([round(cx, 1), round(cz, 1), round(h, 1), round(cr, 1), 1 if rnd.random() < 0.1 else 0])
                    real_tree_count += 1
                continue
            # groups / small woods: individual trees on a jittered grid inside the real outline
            spacing = 5.2
            xs = [x for x, _ in ring]
            zs = [z for _, z in ring]
            x = min(xs) + spacing / 2
            while x < max(xs):
                z = min(zs) + spacing / 2
                while z < max(zs):
                    jx = x + rnd.uniform(-1.6, 1.6)
                    jz = z + rnd.uniform(-1.6, 1.6)
                    if inside_bounds(jx, jz) and pip(ring, jx, jz):
                        h = min(26, max(lo, min(hi, rnd.gauss(mean, std))))
                        trees.append([round(jx, 1), round(jz, 1), round(h, 1), round(rnd.uniform(2.6, 3.6), 1),
                                      1 if rnd.random() < 0.15 else 0])
                        real_tree_count += 1
                    z += spacing
                x += spacing
print(f"real trees placed from Trees Outside Woodland data: {real_tree_count}")

# woods mapped in OpenStreetMap but not covered above: fill them, skipping spots that already have trees
tree_cells = {}
for tr in trees:
    tree_cells.setdefault((int(tr[0] // 5), int(tr[1] // 5)), []).append(tr)


def has_tree_near(x, z, d=4.0):
    cx, cz = int(x // 5), int(z // 5)
    for dx in (-1, 0, 1):
        for dz in (-1, 0, 1):
            for tr in tree_cells.get((cx + dx, cz + dz), []):
                if (tr[0] - x) ** 2 + (tr[1] - z) ** 2 < d * d:
                    return True
    return False


wood_fill = 0
for ring in wood_polys:
    xs = [x for x, _ in ring]
    zs = [z for _, z in ring]
    x = min(xs) + 2.75
    while x < max(xs):
        z = min(zs) + 2.75
        while z < max(zs):
            jx, jz = x + rnd.uniform(-1.5, 1.5), z + rnd.uniform(-1.5, 1.5)
            if pip(ring, jx, jz) and not has_tree_near(jx, jz):
                h = rnd.uniform(6, 13)
                tr = [round(jx, 1), round(jz, 1), round(h, 1), round(rnd.uniform(2.4, 3.4), 1), 1 if rnd.random() < 0.15 else 0]
                trees.append(tr)
                tree_cells.setdefault((int(jx // 5), int(jz // 5)), []).append(tr)
                wood_fill += 1
            z += 5.5
        x += 5.5
print(f"trees added in OSM woods without survey data: {wood_fill}")

# ---------- fill in houses OpenStreetMap doesn't have ----------
# Many residential streets have no buildings mapped. Line them with houses so the town
# doesn't look empty, but only where nothing real is nearby.
RES = 1.0  # occupancy grid resolution (m)
GW, GH = int((maxX - minX) / RES) + 1, int((maxZ - minZ) / RES) + 1
occ = bytearray(GW * GH)  # 0 free, 1 blocked


def fill_poly(pts, pad=0.0):
    zs = [z for _, z in pts]
    r0 = max(0, int((min(zs) - pad - minZ) / RES))
    r1 = min(GH - 1, int((max(zs) + pad - minZ) / RES))
    n = len(pts)
    for r in range(r0, r1 + 1):
        z = minZ + (r + 0.5) * RES
        xs = []
        for i in range(n):
            (x1, z1), (x2, z2) = pts[i], pts[(i + 1) % n]
            if (z1 > z) != (z2 > z):
                xs.append(x1 + (z - z1) * (x2 - x1) / (z2 - z1))
        xs.sort()
        for k in range(0, len(xs) - 1, 2):
            c0 = max(0, int((xs[k] - pad - minX) / RES))
            c1 = min(GW - 1, int((xs[k + 1] + pad - minX) / RES))
            occ[r * GW + c0: r * GW + c1 + 1] = b"\x01" * (c1 - c0 + 1)


def fill_segment(x1, z1, x2, z2, hw):
    c0 = max(0, int((min(x1, x2) - hw - minX) / RES)); c1 = min(GW - 1, int((max(x1, x2) + hw - minX) / RES))
    r0 = max(0, int((min(z1, z2) - hw - minZ) / RES)); r1 = min(GH - 1, int((max(z1, z2) + hw - minZ) / RES))
    ex, ez = x2 - x1, z2 - z1
    l2 = ex * ex + ez * ez or 1e-9
    for r in range(r0, r1 + 1):
        z = minZ + (r + 0.5) * RES
        for c in range(c0, c1 + 1):
            x = minX + (c + 0.5) * RES
            t = max(0.0, min(1.0, ((x - x1) * ex + (z - z1) * ez) / l2))
            if (x - x1 - ex * t) ** 2 + (z - z1 - ez * t) ** 2 <= hw * hw:
                occ[r * GW + c] = 1


def blocked(x, z):
    c, r = int((x - minX) / RES), int((z - minZ) / RES)
    if c < 0 or r < 0 or c >= GW or r >= GH:
        return True
    return occ[r * GW + c] == 1


for b in buildings:
    fill_poly(list(zip(b[2::2], b[3::2])), pad=1.5)
for tr in trees:
    r = min(3.0, tr[3] * 0.6)
    fill_poly([(tr[0] + r * math.cos(k * 0.785), tr[1] + r * math.sin(k * 0.785)) for k in range(8)])
for ar in areas:
    if ar[0] != "lot":
        fill_poly(list(zip(ar[1::2], ar[2::2])))
for r in roads:
    w, foot = r[0], r[1]
    pts = list(zip(r[2::2], r[3::2]))
    hw = w / 2 + (0.6 if foot else 2.2)
    for i in range(len(pts) - 1):
        fill_segment(*pts[i], *pts[i + 1], hw)

# coarse cells that already contain real buildings -> leave those neighbourhoods alone
REAL = 25.0
real_cells = set()
for b in buildings:
    xs, zs = b[2::2], b[3::2]
    real_cells.add((int((sum(xs) / len(xs) - minX) // REAL), int((sum(zs) / len(zs) - minZ) // REAL)))


def near_real(x, z):
    cx, cz = int((x - minX) // REAL), int((z - minZ) // REAL)
    return any((cx + dx, cz + dz) in real_cells for dx in (-1, 0, 1) for dz in (-1, 0, 1))


generated = 0
STREETS = {"residential", "unclassified", "living_street"}
for e in data["elements"]:
    t = e.get("tags", {})
    if e["type"] != "way" or t.get("highway") not in STREETS or "geometry" not in e:
        continue
    hw = ROAD_W[t["highway"]] / 2
    pts = [to_xz(g["lat"], g["lon"]) for g in e["geometry"]]
    for i in range(len(pts) - 1):
        (x1, z1), (x2, z2) = pts[i], pts[i + 1]
        L = math.hypot(x2 - x1, z2 - z1)
        if L < 8:
            continue
        ux, uz = (x2 - x1) / L, (z2 - z1) / L
        nx, nz = -uz, ux
        for side in (-1, 1):
            s = 4.0
            while s < L - 4:
                bungalow = rnd.random() < 0.22
                width = rnd.uniform(6.5, 8.0) if not bungalow else rnd.uniform(9, 11)
                depth = rnd.uniform(8, 9.5)
                setback = hw + 2.0 + rnd.uniform(4.5, 6.5)
                cx = x1 + ux * (s + width / 2) + nx * side * (setback + depth / 2)
                cz = z1 + uz * (s + width / 2) + nz * side * (setback + depth / 2)
                corners = []
                for a, d in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    corners.append((cx + ux * a * width / 2 + nx * side * d * depth / 2,
                                    cz + uz * a * width / 2 + nz * side * d * depth / 2))
                samples = corners + [(cx, cz)] + [((corners[k][0] + corners[(k + 1) % 4][0]) / 2,
                                                   (corners[k][1] + corners[(k + 1) % 4][1]) / 2) for k in range(4)]
                if not near_real(cx, cz) and not any(blocked(x, z) for x, z in samples):
                    ring = norm_ccw(corners)
                    buildings.append([4.8 if bungalow else 7.5, 0 if rnd.random() < 0.6 else 1] + flat(ring))
                    fill_poly(ring, pad=1.2)
                    generated += 1
                    s += width + rnd.choice([0.0, 1.5, 2.5, 3.5])
                else:
                    s += 2.0
print(f"generated {generated} extra houses on streets OSM has no buildings for")

# drop trees whose trunk ends up inside a building
bgrid = {}
for i, b in enumerate(buildings):
    xs, zs = b[2::2], b[3::2]
    for gx in range(int(min(xs) // 20), int(max(xs) // 20) + 1):
        for gz in range(int(min(zs) // 20), int(max(zs) // 20) + 1):
            bgrid.setdefault((gx, gz), []).append(i)


def in_building(x, z):
    for i in bgrid.get((int(x // 20), int(z // 20)), []):
        b = buildings[i]
        if pip(list(zip(b[2::2], b[3::2])), x, z):
            return True
    return False




def blocked_strict(x, z, way, clear=2.0):
    """True if (x,z) is near a junction (another road), or inside a building."""
    d, px, pz, s = nearest_road(x, z, vehicles_only=False, skip_way=way)
    if d < clear + 3:
        return True
    return in_building(x, z)

before = len(trees)
trees = [tr for tr in trees if not in_building(tr[0], tr[1])]
print(f"removed {before - len(trees)} trees that were inside buildings")


# ---------- street details: which wall faces the road (front door), parked cars, street lamps ----------
segs = []  # (x1, z1, x2, z2, half_width, is_foot, way_index)
for wi, r in enumerate(roads):
    pts = list(zip(r[2::2], r[3::2]))
    for i in range(len(pts) - 1):
        segs.append((*pts[i], *pts[i + 1], r[0] / 2, r[1] == 1, wi))
SG = 25.0
sgrid = {}
for si, (x1, z1, x2, z2, hw, foot, wi) in enumerate(segs):
    for gx in range(int(min(x1, x2) // SG) - 1, int(max(x1, x2) // SG) + 2):
        for gz in range(int(min(z1, z2) // SG) - 1, int(max(z1, z2) // SG) + 2):
            sgrid.setdefault((gx, gz), []).append(si)


def seg_dist(x, z, s):
    x1, z1, x2, z2 = s[:4]
    ex, ez = x2 - x1, z2 - z1
    l2 = ex * ex + ez * ez or 1e-9
    t = max(0.0, min(1.0, ((x - x1) * ex + (z - z1) * ez) / l2))
    px, pz = x1 + ex * t, z1 + ez * t
    return math.hypot(x - px, z - pz), px, pz


def nearest_road(x, z, vehicles_only=True, skip_way=None):
    best = (1e9, 0, 0, None)
    for si in sgrid.get((int(x // SG), int(z // SG)), []):
        s = segs[si]
        if vehicles_only and s[5]:
            continue
        if skip_way is not None and s[6] == skip_way:
            continue
        d, px, pz = seg_dist(x, z, s)
        d -= s[4]
        if d < best[0]:
            best = (d, px, pz, s)
    return best


# front wall = the wall facing the nearest road (gets the front door)
for bi, b in enumerate(buildings):
    pts = list(zip(b[2::2], b[3::2]))
    cx, cz = centroid(pts)
    d, px, pz, s = nearest_road(cx, cz)
    front = -1
    if s is not None and d < 40:
        dx, dz = px - cx, pz - cz
        l = math.hypot(dx, dz) or 1
        best = -0.3
        for i in range(len(pts)):
            (x1, z1), (x2, z2) = pts[i], pts[(i + 1) % len(pts)]
            el = math.hypot(x2 - x1, z2 - z1)
            if el < 2.2:
                continue
            nx, nz = (z2 - z1) / el, -(x2 - x1) / el
            score = (nx * dx + nz * dz) / l + min(el, 8) * 0.02
            if score > best:
                best, front = score, i
    buildings[bi] = [b[0], b[1], front] + b[2:]

lamps, cars = [], []
CAR_COLORS = 8
for wi, r in enumerate(roads):
    w, foot = r[0], r[1] == 1
    if foot or w < 6:
        continue
    pts = list(zip(r[2::2], r[3::2]))
    hw = w / 2
    lamp_next = rnd.uniform(5, 20)
    walked = 0.0
    for i in range(len(pts) - 1):
        (x1, z1), (x2, z2) = pts[i], pts[i + 1]
        L = math.hypot(x2 - x1, z2 - z1)
        if L < 1:
            continue
        ux, uz = (x2 - x1) / L, (z2 - z1) / L
        nx, nz = -uz, ux
        # street lamps on the pavement, alternating sides every ~32 m
        while lamp_next < walked + L:
            t = lamp_next - walked
            side = 1 if int(lamp_next / 32) % 2 == 0 else -1
            lx, lz = x1 + ux * t + nx * side * (hw + 1.3), z1 + uz * t + nz * side * (hw + 1.3)
            if inside_bounds(lx, lz) and not blocked_strict(lx, lz, wi):
                lamps.append([round(lx, 1), round(lz, 1), round(math.atan2(-nx * side, -nz * side), 2)])
            lamp_next += 32
        walked += L
        # parked cars along residential streets
        if w <= 8 and L > 12:
            for side in (-1, 1):
                s = 6.0
                while s < L - 6:
                    if rnd.random() < 0.3:
                        cx = x1 + ux * s + nx * side * (hw - 1.1)
                        cz = z1 + uz * s + nz * side * (hw - 1.1)
                        if inside_bounds(cx, cz) and not blocked_strict(cx, cz, wi, 3.5):
                            ang = math.atan2(ux, uz) + (math.pi if side < 0 else 0)
                            cars.append([round(cx, 1), round(cz, 1), round(ang, 2), rnd.randrange(CAR_COLORS)])
                            s += 5.5
                            continue
                    s += rnd.uniform(5.5, 9)
print(f"{len(lamps)} street lamps, {len(cars)} parked cars")

# spawn: the centre of the open grass/pitch area closest to the hint point (argv[8] = "x,z")
hint = tuple(map(float, sys.argv[8].split(","))) if len(sys.argv) > 8 else (0.0, 0.0)
spawn, best = [0, 0], 1e18
for ar in areas:
    if ar[0] not in ("grass", "pitch", "field"):
        continue
    ring = list(zip(ar[1::2], ar[2::2]))
    if abs(signed_area(ring)) < 2500:
        continue
    cx, cz = centroid(ring)
    d = (cx - hint[0]) ** 2 + (cz - hint[1]) ** 2
    if d < best:
        best, spawn = d, [round(cx, 1), round(cz, 1)]

result = {
    "name": NAME,
    "origin": [round(lat0, 6), round(lon0, 6)],
    "bounds": [round(minX, 1), round(minZ, 1), round(maxX, 1), round(maxZ, 1)],
    "spawn": spawn,
    "buildings": buildings,
    "roads": roads,
    "areas": areas,
    "trees": trees,
    "lamps": lamps,
    "cars": cars,
    "labels": labels,
    "credit": "Map data (c) OpenStreetMap contributors, ODbL. Trees: Forest Research Trees Outside Woodland (c) Forestry Commission, OGL",
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(result, f, separators=(",", ":"))
print(
    f"{NAME}: {len(buildings)} buildings, {len(roads)} roads, {len(areas)} areas, "
    f"{len(trees)} trees, size {round(maxX - minX)}x{round(maxZ - minZ)} m, spawn {spawn}"
)
