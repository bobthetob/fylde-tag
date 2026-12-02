"""
Accurate map builder. Everything is placed on the British National Grid (EPSG:27700) so all
sources line up, then converted to local metres (x = east, z = south, y = up).

Sources (all open data):
  - Environment Agency LiDAR composite DTM + first-return DSM, 1 m  -> ground height, building + tree heights
  - Overture Maps buildings (OpenStreetMap + Microsoft ML footprints)   -> building outlines
  - Forest Research Trees Outside Woodland                              -> where the trees are
  - HM Land Registry INSPIRE index polygons                             -> property boundaries (fences)
  - OpenStreetMap                                                       -> roads, paths, parks, water, names

Usage: python build_map_v2.py   (paths are set below; data lives in tools/data)
"""
import json, math, random, os, sys
import numpy as np
import pyproj
from pyproj import Transformer
import shapely
from shapely.geometry import Polygon, LineString, MultiLineString, shape
from shapely.ops import unary_union, linemerge

HERE = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(HERE, "data")
OUT = os.path.join(HERE, "..", "maps", "bispham.json")
NAME = "Bispham"
SPAWN_POSTCODE = (53.860464, -3.02183)   # FY5 3UD (Champagne Avenue)
SPAWN_STREET = "Champagne Avenue"

# raster window (BNG), 1 m cells, row 0 = north edge
RE0, RN1 = 331700, 441620
EC, NC = 332710, 440460         # map centre
HALF_X, HALF_Z = 1010, 1160
TERRAIN_STEP = 8                # terrain grid spacing (m)

pyproj.network.set_network_enabled(True)
TR = Transformer.from_crs("EPSG:4326", "EPSG:27700", always_xy=True)
rnd = random.Random(7)


def ll_to_xz(lat, lon):
    e, n = TR.transform(lon, lat)
    return (e - EC, -(n - NC))


def bng_to_xz(e, n):
    return (e - EC, -(n - NC))


minX, maxX, minZ, maxZ = -HALF_X, HALF_X, -HALF_Z, HALF_Z

# ---------------------------------------------------------------- rasters
dtm = np.load(os.path.join(D, "dtm.npy"))
dsm = np.load(os.path.join(D, "dsm.npy"))
H, W = dtm.shape
ndsm = np.clip(dsm - dtm, 0, 80)
DATUM = float(np.floor(dtm.min()))


def rc(x, z):
    return int(math.floor(z + HALF_Z)), int(math.floor(x + HALF_X))


def ground(x, z):
    r, c = rc(x, z)
    r = min(max(r, 0), H - 1); c = min(max(c, 0), W - 1)
    return float(dtm[r, c]) - DATUM


def fill_mask(mask, poly, value=True):
    """Scanline-fill a local-coords polygon into a raster mask (cell centres)."""
    zs = [z for _, z in poly]
    r0 = max(0, int(math.floor(min(zs) + HALF_Z))); r1 = min(H - 1, int(math.ceil(max(zs) + HALF_Z)))
    n = len(poly)
    for r in range(r0, r1 + 1):
        zc = r - HALF_Z + 0.5
        xs = []
        for i in range(n):
            (x1, z1), (x2, z2) = poly[i], poly[(i + 1) % n]
            if (z1 > zc) != (z2 > zc):
                xs.append(x1 + (zc - z1) * (x2 - x1) / (z2 - z1))
        xs.sort()
        for k in range(0, len(xs) - 1, 2):
            c0 = max(0, int(math.ceil(xs[k] + HALF_X - 0.5))); c1 = min(W - 1, int(math.floor(xs[k + 1] + HALF_X - 0.5)))
            if c1 >= c0:
                mask[r, c0:c1 + 1] = value


def poly_cells(poly):
    zs = [z for _, z in poly]; xs = [x for x, _ in poly]
    r0 = max(0, int(math.floor(min(zs) + HALF_Z)) - 1); r1 = min(H, int(math.ceil(max(zs) + HALF_Z)) + 1)
    c0 = max(0, int(math.floor(min(xs) + HALF_X)) - 1); c1 = min(W, int(math.ceil(max(xs) + HALF_X)) + 1)
    if r1 <= r0 or c1 <= c0:
        return None
    m = np.zeros((r1 - r0, c1 - c0), bool)
    sub = [(x - (c0 - HALF_X) - HALF_X + HALF_X, z) for x, z in poly]
    # fill into a small local mask
    tmp = np.zeros((H, W), bool) if False else None
    zs_l = [z + HALF_Z - r0 for _, z in poly]
    xs_l = [x + HALF_X - c0 for x, _ in poly]
    n = len(poly)
    for r in range(r1 - r0):
        zc = r + 0.5
        ints = []
        for i in range(n):
            z1, z2 = zs_l[i], zs_l[(i + 1) % n]
            if (z1 > zc) != (z2 > zc):
                x1, x2 = xs_l[i], xs_l[(i + 1) % n]
                ints.append(x1 + (zc - z1) * (x2 - x1) / (z2 - z1))
        ints.sort()
        for k in range(0, len(ints) - 1, 2):
            a = max(0, int(math.ceil(ints[k] - 0.5))); b = min(c1 - c0 - 1, int(math.floor(ints[k + 1] - 0.5)))
            if b >= a:
                m[r, a:b + 1] = True
    return r0, c0, m


def signed_area(p):
    a = 0
    for i in range(len(p)):
        x1, z1 = p[i]; x2, z2 = p[(i + 1) % len(p)]
        a += x1 * z2 - x2 * z1
    return a / 2


def norm_ccw(p):
    return p if signed_area(p) > 0 else p[::-1]


def flat(pts, nd=2):
    o = []
    for x, z in pts:
        o += [round(x, nd), round(z, nd)]
    return o


def inside_bounds(x, z, pad=0):
    return minX - pad <= x <= maxX + pad and minZ - pad <= z <= maxZ + pad


# ---------------------------------------------------------------- terrain grid
nx_t = int(math.ceil((maxX - minX) / TERRAIN_STEP)) + 1
nz_t = int(math.ceil((maxZ - minZ) / TERRAIN_STEP)) + 1
terrain = []
for j in range(nz_t):
    for i in range(nx_t):
        x, z = minX + i * TERRAIN_STEP, minZ + j * TERRAIN_STEP
        r, c = rc(x, z)
        r = min(max(r, 2), H - 3); c = min(max(c, 2), W - 3)
        r0, r1 = r - 2, r + 3; c0, c1 = c - 2, c + 3
        terrain.append(int(round((float(np.median(dtm[r0:r1, c0:c1])) - DATUM) * 10)))  # decimetres
print(f"terrain {nx_t}x{nz_t} grid, {TERRAIN_STEP} m spacing, relief {min(terrain)/10}-{max(terrain)/10} m above datum {DATUM} m")

# ---------------------------------------------------------------- OSM: roads, areas, names
osm = json.load(open(os.path.join(HERE, "osm_bispham.json"), encoding="utf-8"))
ROAD_W = {"motorway": 14, "trunk": 11, "primary": 10, "secondary": 9, "tertiary": 8, "residential": 7, "unclassified": 7,
          "living_street": 6, "construction": 6, "service": 4, "track": 3, "pedestrian": 3,
          "footway": 2, "path": 2, "cycleway": 2.2, "steps": 2, "bridleway": 2}
FOOT = {"footway", "path", "cycleway", "steps", "bridleway", "pedestrian", "track"}


def area_kind(t):
    lu, le, na, am = t.get("landuse"), t.get("leisure"), t.get("natural"), t.get("amenity")
    if na == "water" or lu in ("basin", "reservoir"): return "water"
    if na in ("wood", "scrub") or lu == "forest": return "wood"
    if am == "parking": return "paved"
    if le == "pitch": return "pitch"
    if le == "playground": return "play"
    if lu in ("farmland", "meadow") or na == "grassland": return "field"
    if lu in ("farmyard", "construction", "brownfield"): return "dirt"
    if lu in ("grass", "recreation_ground", "village_green", "cemetery", "allotments") or le in ("park", "garden", "golf_course", "miniature_golf", "common"): return "grass"
    if lu in ("industrial", "commercial", "retail"): return "lot"
    return None


def clip_rect(poly):
    g = Polygon(poly)
    if not g.is_valid: g = g.buffer(0)
    g = g.intersection(shapely.box(minX, minZ, maxX, maxZ))
    if g.is_empty: return []
    if g.geom_type == "MultiPolygon": g = max(g.geoms, key=lambda q: q.area)
    if g.geom_type != "Polygon": return []
    return list(g.exterior.coords)[:-1]


def outer_rings(e):
    if e["type"] == "way" and "geometry" in e:
        return [[ll_to_xz(g["lat"], g["lon"]) for g in e["geometry"]]]
    rings = []
    if e["type"] == "relation":
        for m in e.get("members", []):
            if m.get("role") == "outer" and "geometry" in m:
                g = m["geometry"]
                if g[0]["lat"] == g[-1]["lat"] and g[0]["lon"] == g[-1]["lon"]:
                    rings.append([ll_to_xz(p["lat"], p["lon"]) for p in g])
    return rings


roads, areas, labels, wood_polys, osm_buildings = [], [], [], [], []
street_names = {}
for e in osm["elements"]:
    t = e.get("tags", {})
    if e["type"] == "node":
        continue
    if "building" in t:
        osm_buildings.append(t)
        continue
    if "highway" in t and e["type"] == "way" and "geometry" in e:
        hw = t["highway"]
        if t.get("area") == "yes" or hw not in ROAD_W: continue
        pts = [ll_to_xz(g["lat"], g["lon"]) for g in e["geometry"]]
        if not any(inside_bounds(x, z, 30) for x, z in pts): continue
        roads.append([ROAD_W[hw], 1 if hw in FOOT else 0] + flat(pts, 1))
        if t.get("name"): street_names.setdefault(t["name"], []).append(len(roads) - 1)
        continue
    kind = area_kind(t)
    if kind:
        for ring in outer_rings(e):
            if ring and ring[0] == ring[-1]: ring = ring[:-1]
            if len(ring) < 3: continue
            ring = clip_rect(ring)
            if len(ring) < 3 or abs(signed_area(ring)) < 2: continue
            ring = norm_ccw(ring)
            areas.append([kind] + flat(ring, 1))
            if kind == "wood": wood_polys.append(ring)
            if "name" in t and abs(signed_area(ring)) > 3000:
                c = Polygon(ring).representative_point(); labels.append([t["name"], round(c.x, 1), round(c.y, 1)])
print(f"OSM: {len(roads)} roads/paths, {len(areas)} areas")

# road segments index (for fronts, fences, lamps)
segs = []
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
    ex, ez = x2 - x1, z2 - z1; l2 = ex * ex + ez * ez or 1e-9
    t = max(0.0, min(1.0, ((x - x1) * ex + (z - z1) * ez) / l2))
    px, pz = x1 + ex * t, z1 + ez * t
    return math.hypot(x - px, z - pz), px, pz


def nearest_road(x, z, vehicles_only=True, skip_way=None):
    best = (1e9, 0, 0, None)
    for si in sgrid.get((int(x // SG), int(z // SG)), []):
        s = segs[si]
        if vehicles_only and s[5]: continue
        if skip_way is not None and s[6] == skip_way: continue
        d, px, pz = seg_dist(x, z, s); d -= s[4]
        if d < best[0]: best = (d, px, pz, s)
    return best


# ---------------------------------------------------------------- buildings (Overture + LiDAR)
ov = json.load(open(os.path.join(D, "overture_buildings.json"), encoding="utf-8"))
SMALL_CLASSES = {"garage", "garages", "shed", "carport", "hut", "roof"}
HOUSE_CLASSES = {"house", "detached", "semidetached_house", "terrace", "bungalow", "residential"}
BIG_CLASSES = {"school", "college", "university", "office", "hotel", "apartments", "retail", "commercial", "hospital", "civic", "public"}
IND_CLASSES = {"industrial", "warehouse", "farm_auxiliary", "barn", "service", "post_depot"}


def interior(m):
    i = m.copy()
    i[1:, :] &= m[:-1, :]; i[:-1, :] &= m[1:, :]; i[:, 1:] &= m[:, :-1]; i[:, :-1] &= m[:, 1:]
    return i if i.sum() >= 3 else m


bld_mask = np.zeros((H, W), bool)
buildings = []
dropped = shifted = 0
for f in ov["features"]:
    g = shape(f["geometry"])
    if g.geom_type == "MultiPolygon": g = max(g.geoms, key=lambda q: q.area)
    if g.geom_type != "Polygon": continue
    ring = [ll_to_xz(lat, lon) for lon, lat in list(g.exterior.coords)[:-1]]
    if len(ring) < 3: continue
    poly = Polygon(ring).simplify(0.3)
    if poly.is_empty or poly.geom_type != "Polygon" or poly.area < 6: continue
    ring = list(poly.exterior.coords)[:-1]
    cx, cz = poly.centroid.x, poly.centroid.y
    if not inside_bounds(cx, cz, -2): continue
    pc = poly_cells(ring)
    if pc is None: continue
    r0, c0, m = pc
    hh, ww = m.shape
    # snap the outline onto the LiDAR building by up to 2 m (imagery-traced outlines can be offset)
    best, bdr, bdc = -1, 0, 0
    for dr in range(-2, 3):
        for dc in range(-2, 3):
            rr, cc = r0 + dr, c0 + dc
            if rr < 0 or cc < 0 or rr + hh > H or cc + ww > W: continue
            sc = float(ndsm[rr:rr + hh, cc:cc + ww][m].mean()) - 0.05 * (abs(dr) + abs(dc))
            if sc > best: best, bdr, bdc = sc, dr, dc
    if bdr or bdc:
        shifted += 1
        ring = [(x + bdc, z + bdr) for x, z in ring]
        r0, c0 = r0 + bdr, c0 + bdc
    win = ndsm[r0:r0 + hh, c0:c0 + ww]
    vals = win[interior(m)]
    if vals.size < 3 or np.percentile(vals, 75) < 1.8:
        dropped += 1
        continue
    ridge = float(np.percentile(vals, 95))
    eave = float(np.percentile(vals, 20))
    base = float(np.percentile(dtm[r0:r0 + hh, c0:c0 + ww][m], 10)) - DATUM
    ridge = min(ridge, 45)
    cls = (f["properties"].get("class") or "").lower()
    area = poly.area
    if cls in SMALL_CLASSES or (area < 32 and ridge < 3.8): style = 2
    elif cls in IND_CLASSES: style = 4
    elif cls in BIG_CLASSES or area > 500: style = 3
    elif cls in ("church", "chapel", "religious"): style = 5
    elif area > 260: style = 4 if ridge < 9 else 3
    else: style = 0 if rnd.random() < 0.6 else 1
    pitched = (ridge - eave) > 1.0 and area < 420 and style in (0, 1, 5)
    if not pitched:
        top = float(np.percentile(vals, 85)); eave = ridge = max(2.2, top)
    eave = max(2.2, min(eave, ridge))
    ring = norm_ccw(ring)
    fill_mask(bld_mask, ring)
    buildings.append({"ring": ring, "ridge": round(ridge, 1), "eave": round(eave, 1), "base": round(base, 2),
                      "style": style, "pitched": pitched})
print(f"buildings: {len(buildings)} kept, {dropped} dropped (not raised in LiDAR), {shifted} nudged onto LiDAR")

# front wall (faces nearest road) for doors
for b in buildings:
    pts = b["ring"]
    cx = sum(x for x, _ in pts) / len(pts); cz = sum(z for _, z in pts) / len(pts)
    d, px, pz, s = nearest_road(cx, cz)
    front = -1
    if s is not None and d < 40:
        dx, dz = px - cx, pz - cz; l = math.hypot(dx, dz) or 1; best = -0.3
        for i in range(len(pts)):
            (x1, z1), (x2, z2) = pts[i], pts[(i + 1) % len(pts)]
            el = math.hypot(x2 - x1, z2 - z1)
            if el < 2.2: continue
            nx, nz = (z2 - z1) / el, -(x2 - x1) / el
            sc = (nx * dx + nz * dz) / l + min(el, 8) * 0.02
            if sc > best: best, front = sc, i
    b["front"] = front

# ---------------------------------------------------------------- trees (TOW outlines + LiDAR canopy peaks)
tow = json.load(open(os.path.join(HERE, "tow_bispham.json"), encoding="utf-8"))
veg_mask = np.zeros((H, W), bool)
trees = []
lone = 0
for f in tow["features"]:
    p = f["properties"]; g = f["geometry"]
    polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    for poly in polys:
        ring = [ll_to_xz(lat, lon) for lon, lat in poly[0]]
        if len(ring) > 1 and ring[0] == ring[-1]: ring = ring[:-1]
        if len(ring) < 3: continue
        a = abs(signed_area(ring))
        if p.get("woodland_type") == "Lone Tree" or a < 45:
            pc = poly_cells(ring)
            if pc is None: continue
            r0, c0, m = pc
            win = ndsm[r0:r0 + m.shape[0], c0:c0 + m.shape[1]]
            if not m.any(): continue
            idx = np.argmax(np.where(m, win, -1))
            rr, cc = divmod(int(idx), m.shape[1])
            x, z = c0 + cc - HALF_X + 0.5, r0 + rr - HALF_Z + 0.5
            h = float(win[rr, cc])
            if h < 2.5: h = p.get("maxht") or 5
            if inside_bounds(x, z) and not bld_mask[r0 + rr, c0 + cc]:
                trees.append([round(x, 1), round(z, 1), round(min(h, 28), 1), round(min(8, max(1.4, math.sqrt(a / math.pi))), 1), 1 if rnd.random() < 0.08 else 0])
                lone += 1
        else:
            fill_mask(veg_mask, ring)
for ring in wood_polys:
    fill_mask(veg_mask, ring)

# canopy peaks: local maxima of LiDAR height in a 5x5 window inside tree groups / woods
cand = veg_mask & (ndsm > 3.0) & ~bld_mask
pad = np.pad(ndsm, 2, mode="edge")
lmax = np.zeros_like(ndsm)
for dr in range(5):
    for dc in range(5):
        np.maximum(lmax, pad[dr:dr + H, dc:dc + W], out=lmax)
peaks = cand & (ndsm >= lmax - 1e-4)
pr, pcs = np.nonzero(peaks)
pts = np.stack([pcs - HALF_X + 0.5, pr - HALF_Z + 0.5], 1)
hts = ndsm[pr, pcs]
# thin out peaks closer than 3 m (keep the taller)
order = np.argsort(-hts)
kept = []
grid = {}
for k in order:
    x, z = pts[k]
    key = (int(x // 3), int(z // 3)); ok = True
    for dx in (-1, 0, 1):
        for dz in (-1, 0, 1):
            for (ox, oz) in grid.get((key[0] + dx, key[1] + dz), []):
                if (ox - x) ** 2 + (oz - z) ** 2 < 9: ok = False; break
            if not ok: break
        if not ok: break
    if ok:
        grid.setdefault(key, []).append((x, z)); kept.append(k)
for k in kept:
    x, z = pts[k]; h = float(hts[k])
    trees.append([round(float(x), 1), round(float(z), 1), round(min(h, 28), 1), round(min(5.5, max(1.6, 0.22 * h + 1.0)), 1), 1 if rnd.random() < 0.12 else 0])
print(f"trees: {lone} lone trees (placed at their LiDAR peak), {len(kept)} trees found as canopy peaks in groups/woods")

# ---------------------------------------------------------------- fences (Land Registry boundaries + LiDAR evidence)
parcels = json.load(open(os.path.join(D, "parcels_bng.json")))
lines = []
for p in parcels:
    ring = [bng_to_xz(e, n) for e, n in p]
    if len(ring) < 4: continue
    lines.append(LineString(ring))
boundary = unary_union(lines)                      # merges shared edges between neighbours
blds = unary_union([Polygon(b["ring"]).buffer(0.25) for b in buildings])
boundary = boundary.difference(blds)               # no fences through houses (party walls)
boundary = boundary.intersection(shapely.box(minX, minZ, maxX, maxZ))
merged = linemerge(boundary) if boundary.geom_type == "MultiLineString" else boundary
geoms = list(merged.geoms) if hasattr(merged, "geoms") else [merged]

fences = []
fence_len = 0.0
skipped_open = 0
for g in geoms:
    if g.geom_type != "LineString": continue
    g = g.simplify(0.25)
    cs = list(g.coords)
    for i in range(len(cs) - 1):
        (x1, z1), (x2, z2) = cs[i], cs[i + 1]
        L = math.hypot(x2 - x1, z2 - z1)
        if L < 0.8: continue
        n = max(1, int(math.ceil(L / 6)))       # pieces of <= 6 m so they follow the ground
        for k in range(n):
            ax, az = x1 + (x2 - x1) * k / n, z1 + (z2 - z1) * k / n
            bx, bz = x1 + (x2 - x1) * (k + 1) / n, z1 + (z2 - z1) * (k + 1) / n
            mx, mz = (ax + bx) / 2, (az + bz) / 2
            # is it along a road (front boundary)?
            d, _, _, s = nearest_road(mx, mz, vehicles_only=False)
            on_road = s is not None and d < 0.8
            if on_road and s[5] is False and d < -0.5:
                continue  # lies inside a carriageway
            # LiDAR evidence: max height in a 3x3 neighbourhood, sampled every 0.5 m
            samples = []
            steps = max(2, int((L / n) / 0.5))
            for q in range(steps + 1):
                sx, sz = ax + (bx - ax) * q / steps, az + (bz - az) * q / steps
                r, c = rc(sx, sz)
                if 1 <= r < H - 1 and 1 <= c < W - 1 and not bld_mask[r, c]:
                    samples.append(float(ndsm[r - 1:r + 2, c - 1:c + 2].max()))
            h_ev = float(np.percentile(samples, 60)) if samples else 0.0
            near_road = s is not None and d < 3.5
            if h_ev < 0.5:
                if near_road:            # open-plan front garden: no fence
                    skipped_open += 1
                    continue
                h = 1.8                  # back/side garden boundary: assume a standard fence
            else:
                h = min(2.2, max(0.8, h_ev))
                if near_road: h = min(h, 1.2)
            fences.append([round(ax, 2), round(az, 2), round(bx, 2), round(bz, 2), round(h, 1)])
            fence_len += L / n
print(f"fences: {len(fences)} pieces, {fence_len/1000:.1f} km; {skipped_open} open front-garden pieces left open")

# ---------------------------------------------------------------- street lamps + parked cars (typical, not surveyed)
def in_building(x, z):
    r, c = rc(x, z)
    return 0 <= r < H and 0 <= c < W and bld_mask[r, c]


def blocked_strict(x, z, way, clear=2.0):
    d, px, pz, s = nearest_road(x, z, vehicles_only=False, skip_way=way)
    if d < clear + 3: return True
    return in_building(x, z)


lamps, cars = [], []
for wi, r in enumerate(roads):
    w, foot = r[0], r[1] == 1
    if foot or w < 6: continue
    pts = list(zip(r[2::2], r[3::2])); hw = w / 2
    lamp_next = rnd.uniform(5, 20); walked = 0.0
    for i in range(len(pts) - 1):
        (x1, z1), (x2, z2) = pts[i], pts[i + 1]
        L = math.hypot(x2 - x1, z2 - z1)
        if L < 1: continue
        ux, uz = (x2 - x1) / L, (z2 - z1) / L; nx, nz = -uz, ux
        while lamp_next < walked + L:
            t = lamp_next - walked
            side = 1 if int(lamp_next / 32) % 2 == 0 else -1
            lx, lz = x1 + ux * t + nx * side * (hw + 1.3), z1 + uz * t + nz * side * (hw + 1.3)
            if inside_bounds(lx, lz) and not blocked_strict(lx, lz, wi):
                lamps.append([round(lx, 1), round(lz, 1), round(math.atan2(-nx * side, -nz * side), 2)])
            lamp_next += 32
        walked += L
        if w <= 8 and L > 12:
            for side in (-1, 1):
                s = 6.0
                while s < L - 6:
                    if rnd.random() < 0.22:
                        cx = x1 + ux * s + nx * side * (hw - 1.1); cz = z1 + uz * s + nz * side * (hw - 1.1)
                        if inside_bounds(cx, cz) and not blocked_strict(cx, cz, wi, 3.5):
                            ang = math.atan2(ux, uz) + (math.pi if side < 0 else 0)
                            cars.append([round(cx, 1), round(cz, 1), round(ang, 2), rnd.randrange(8)])
                            s += 5.5; continue
                    s += rnd.uniform(5.5, 9)

# drop trees inside buildings; drop fences crossing trees' trunks is fine
trees = [t for t in trees if not in_building(t[0], t[1])]

# ---------------------------------------------------------------- spawn: 43 Champagne Avenue (best estimate)
px, pz = ll_to_xz(*SPAWN_POSTCODE)
street = [roads[i] for i in street_names.get(SPAWN_STREET, [])]
street_segs = []
for r in street:
    p = list(zip(r[2::2], r[3::2]))
    street_segs += [(p[i], p[i + 1]) for i in range(len(p) - 1)]
best = None
for b in buildings:
    if b["style"] not in (0, 1): continue
    cx = sum(x for x, _ in b["ring"]) / len(b["ring"]); cz = sum(z for _, z in b["ring"]) / len(b["ring"])
    dpc = math.hypot(cx - px, cz - pz)
    dst = min((seg_dist(cx, cz, (a[0], a[1], c[0], c[1]))[0] for a, c in street_segs), default=99)
    if dst > 25: continue
    score = dpc + dst
    if best is None or score < best[0]: best = (score, cx, cz)
if best:
    _, hx, hz = best
    # stand on the street side of the house
    d, sx, sz = min((seg_dist(hx, hz, (a[0], a[1], c[0], c[1])) for a, c in street_segs), key=lambda q: q[0])
    k = max(0.0, (d - 4.5)) / max(d, 1e-6)
    spawn = [round(hx + (sx - hx) * (1 - k * 0.0) * (1 - 4.5 / max(d, 4.6)), 1), round(hz + (sz - hz) * (1 - 4.5 / max(d, 4.6)), 1)]
    spawn = [round(sx + (hx - sx) * min(1, 3.0 / max(d, 3.0)), 1), round(sz + (hz - sz) * min(1, 3.0 / max(d, 3.0)), 1)]
else:
    spawn = [round(px, 1), round(pz, 1)]
labels.append(["Champagne Avenue", spawn[0], spawn[1]])
print("spawn (43 Champagne Avenue estimate):", spawn)

# ---------------------------------------------------------------- write
out_b = []
for b in buildings:
    out_b.append([b["ridge"], b["eave"], b["base"], b["style"], b["front"], 1 if b["pitched"] else 0] + flat(b["ring"]))
result = {
    "name": NAME, "version": 2,
    "bounds": [minX, minZ, maxX, maxZ],
    "terrain": {"step": TERRAIN_STEP, "nx": nx_t, "nz": nz_t, "x0": minX, "z0": minZ, "dm": terrain},
    "spawn": spawn,
    "buildings": out_b, "roads": roads, "areas": areas, "trees": trees, "fences": fences,
    "lamps": lamps, "cars": cars, "labels": labels,
    "credit": "OpenStreetMap contributors (ODbL); Overture Maps / Microsoft building footprints (ODbL); "
              "Environment Agency LiDAR (OGL); Forest Research Trees Outside Woodland (OGL); "
              "HM Land Registry INSPIRE polygons, Crown copyright and database rights, OS 100026316",
}
with open(OUT, "w", encoding="utf-8") as fo:
    json.dump(result, fo, separators=(",", ":"))
print(f"wrote {OUT}: {os.path.getsize(OUT)/1e6:.1f} MB")
