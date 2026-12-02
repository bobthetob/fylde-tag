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
RE0, RN1 = 331700, 442690
EC, NC = 332710, 440460         # map centre
# map extent in local metres (x east, z south); the centre stays put so saved marks and the spawn keep their places
minX, maxX, minZ, maxZ = -1010, 1770, -2230, 1160
OX, OZ = -minX, -minZ            # raster column = x + OX, row = z + OZ
TERRAIN_STEP = 8                # terrain grid spacing (m)

pyproj.network.set_network_enabled(True)
MANUAL = json.load(open(os.path.join(HERE, "manual.json"), encoding="utf-8"))
extra_solids = []   # hand-placed solids (shops, modelled houses): no fences or trees through them
TR = Transformer.from_crs("EPSG:4326", "EPSG:27700", always_xy=True)
rnd = random.Random(7)


def ll_to_xz(lat, lon):
    e, n = TR.transform(lon, lat)
    return (e - EC, -(n - NC))


def bng_to_xz(e, n):
    return (e - EC, -(n - NC))



# ---------------------------------------------------------------- rasters
dtm = np.load(os.path.join(D, "dtm.npy"))
dsm = np.load(os.path.join(D, "dsm.npy"))
H, W = dtm.shape
ndsm = np.clip(dsm - dtm, 0, 80)
DATUM = 3.0   # fixed height reference (m above sea level) so saved marks keep their heights when the map grows


def rc(x, z):
    return int(math.floor(z + OZ)), int(math.floor(x + OX))


def ground(x, z):
    r, c = rc(x, z)
    r = min(max(r, 0), H - 1); c = min(max(c, 0), W - 1)
    return float(dtm[r, c]) - DATUM


def fill_mask(mask, poly, value=True):
    """Scanline-fill a local-coords polygon into a raster mask (cell centres)."""
    zs = [z for _, z in poly]
    r0 = max(0, int(math.floor(min(zs) + OZ))); r1 = min(H - 1, int(math.ceil(max(zs) + OZ)))
    n = len(poly)
    for r in range(r0, r1 + 1):
        zc = r - OZ + 0.5
        xs = []
        for i in range(n):
            (x1, z1), (x2, z2) = poly[i], poly[(i + 1) % n]
            if (z1 > zc) != (z2 > zc):
                xs.append(x1 + (zc - z1) * (x2 - x1) / (z2 - z1))
        xs.sort()
        for k in range(0, len(xs) - 1, 2):
            c0 = max(0, int(math.ceil(xs[k] + OX - 0.5))); c1 = min(W - 1, int(math.floor(xs[k + 1] + OX - 0.5)))
            if c1 >= c0:
                mask[r, c0:c1 + 1] = value


def poly_cells(poly):
    zs = [z for _, z in poly]; xs = [x for x, _ in poly]
    r0 = max(0, int(math.floor(min(zs) + OZ)) - 1); r1 = min(H, int(math.ceil(max(zs) + OZ)) + 1)
    c0 = max(0, int(math.floor(min(xs) + OX)) - 1); c1 = min(W, int(math.ceil(max(xs) + OX)) + 1)
    if r1 <= r0 or c1 <= c0:
        return None
    m = np.zeros((r1 - r0, c1 - c0), bool)
    sub = [(x - (c0 - OX) - OX + OX, z) for x, z in poly]
    # fill into a small local mask
    tmp = np.zeros((H, W), bool) if False else None
    zs_l = [z + OZ - r0 for _, z in poly]
    xs_l = [x + OX - c0 for x, _ in poly]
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
use_polys = []   # (polygon, use, is_building) from OSM tags: what a building is used for


def building_use(t):
    am, le, bu = t.get("amenity"), t.get("leisure"), t.get("building")
    if le in ("sports_centre", "sports_hall", "swimming_pool", "fitness_centre") or bu in ("sports_hall", "sports_centre"): return "leisure"
    if am in ("clinic", "doctors", "hospital", "dentist", "library", "community_centre", "social_centre", "townhall") or bu in ("civic", "public", "hospital"): return "civic"
    if am in ("school", "college", "university", "kindergarten") or bu in ("school", "college", "university", "kindergarten"): return "school"
    if am in ("place_of_worship",) or bu in ("church", "chapel"): return "church"
    if bu in ("retail", "supermarket", "commercial", "office") or t.get("shop"): return "shop"
    nm = (t.get("name") or "").lower()
    if any(w in nm for w in ("health", "medical", "surgery", "clinic", "library", "community centre")): return "civic"
    if any(w in nm for w in ("leisure", "sports", "swimming", "pool")): return "leisure"
    if any(w in nm for w in ("school", "college", "academy")): return "school"
    return None
street_names = {}
for e in osm["elements"]:
    t = e.get("tags", {})
    if e["type"] == "node":
        continue
    use = building_use(t)
    if use:
        for ring in outer_rings(e):
            if ring and ring[0] == ring[-1]: ring = ring[:-1]
            if len(ring) >= 3:
                g = Polygon(ring)
                use_polys.append((g if g.is_valid else g.buffer(0), use, "building" in t))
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
for mp in MANUAL.get("paths", []):
    roads.append([mp["width"], 1] + flat([tuple(q) for q in mp["pts"]], 1))
for ma in MANUAL.get("areas", []):
    areas.append([ma["kind"]] + flat(norm_ccw([tuple(q) for q in ma["pts"]]), 1))
print(f"OSM: {len(roads)} roads/paths, {len(areas)} areas (incl. manual)")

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


def smooth_med(win, mask):
    """3x3 median of the LiDAR heights, only using cells inside the footprint."""
    import warnings
    a = np.where(mask, win, np.nan)
    pd = np.pad(a, 1, constant_values=np.nan)
    st = np.stack([pd[i:i + a.shape[0], j:j + a.shape[1]] for i in range(3) for j in range(3)])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        out = np.nanmedian(st, axis=0)
    return np.where(mask, out, np.nan)


def height_levels(vals, n):
    """Distinct roof heights in a footprint: peaks of the height histogram at least 2.2 m apart."""
    top = float(vals.max())
    bins = np.arange(0, top + 1.0, 0.5)
    hist, _ = np.histogram(vals, bins)
    ker = np.exp(-0.5 * (np.arange(-4, 5) / 1.5) ** 2)
    sm = np.convolve(hist, ker / ker.sum(), "same")
    peaks = []
    for i in range(len(sm)):
        if sm[i] <= 0: continue
        if (i == 0 or sm[i] >= sm[i - 1]) and (i == len(sm) - 1 or sm[i] > sm[i + 1]):
            hc = bins[i] + 0.25
            mass = int(((vals > hc - 1.0) & (vals < hc + 1.0)).sum())
            if hc >= 2.4 and mass >= max(40, 0.06 * n): peaks.append((mass, hc))
    peaks.sort(reverse=True)
    keep = []
    for mass, hc in peaks:
        if all(abs(hc - k) >= 2.2 for k in keep): keep.append(hc)
    return sorted(keep)[:5]


def components(mask):
    """4-connected components of a boolean array -> list of (rows, cols) index arrays."""
    seen = np.zeros_like(mask, bool); out = []
    hh, ww = mask.shape
    for r0_, c0_ in zip(*np.nonzero(mask)):
        if seen[r0_, c0_]: continue
        stack = [(r0_, c0_)]; seen[r0_, c0_] = True; rr, cc = [], []
        while stack:
            r, c = stack.pop(); rr.append(r); cc.append(c)
            for r2, c2 in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                if 0 <= r2 < hh and 0 <= c2 < ww and mask[r2, c2] and not seen[r2, c2]:
                    seen[r2, c2] = True; stack.append((r2, c2))
        out.append((np.array(rr), np.array(cc)))
    return out


def cells_to_poly(mask, r0, c0):
    boxes = []
    for r in range(mask.shape[0]):
        row = mask[r]; c = 0; n = len(row)
        while c < n:
            if row[c]:
                c1 = c
                while c1 < n and row[c1]: c1 += 1
                x0 = c0 + c - OX; z0 = r0 + r - OZ
                boxes.append(shapely.box(x0, z0, c0 + c1 - OX, z0 + 1)); c = c1
            else: c += 1
    if not boxes: return None
    g = shapely.union_all(boxes)
    return g.buffer(0.6, join_style=2).buffer(-0.6, join_style=2)


def split_by_height(poly, win, m, r0, c0):
    """Split a big footprint into stacked sections at the distinct roof heights the LiDAR shows
    (e.g. a tall sports hall rising out of a lower 2-storey block). Returns [(ring, bottom, top)]."""
    sm = smooth_med(win, m)
    vals = sm[m]
    vals = vals[np.isfinite(vals)]
    if vals.size < 150: return None
    lv = height_levels(vals, vals.size)
    if len(lv) < 2: return None
    L = len(lv)
    idx = np.argmin(np.abs(np.nan_to_num(sm)[..., None] - np.array(lv)[None, None, :]), axis=2)
    lab = np.where(m, idx, -1)
    # mode filter (twice) to clean up rooftop clutter and edge noise
    for _ in range(2):
        cnt = np.zeros((L,) + m.shape)
        for k in range(L):
            ind = np.pad((lab == k).astype(float), 1)
            cnt[k] = sum(ind[i:i + m.shape[0], j:j + m.shape[1]] for i in range(3) for j in range(3))
        lab = np.where(m, np.argmax(cnt, axis=0), -1)
    # drop small raised patches (plant rooms, rooflights): push them down a level
    for k in range(1, L):
        for rr, cc in components(lab >= k):
            if len(rr) < 45: lab[rr, cc] = np.minimum(lab[rr, cc], k - 1)
    used = sorted(set(lab[m].tolist()))
    if len(used) < 2: return None
    heights = {}
    for k in used:
        v = sm[(lab == k) & np.isfinite(sm)]
        heights[k] = float(np.percentile(v, 70)) if v.size else lv[k]
    parts = [(list(poly.exterior.coords)[:-1], 0.0, heights[used[0]])]
    parent = poly
    for a, k in enumerate(used[1:], 1):
        g = cells_to_poly(lab >= k, r0, c0)
        if g is None or g.is_empty: break
        g = g.intersection(parent).simplify(0.7)
        if g.is_empty: break
        geoms = list(g.geoms) if g.geom_type in ("MultiPolygon", "GeometryCollection") else [g]
        geoms = [q for q in geoms if q.geom_type == "Polygon" and q.area >= 30]
        if not geoms: break
        for q in geoms:
            parts.append((list(q.exterior.coords)[:-1], heights[used[a - 1]], heights[k]))
        parent = shapely.union_all(geoms)
    return parts if len(parts) > 1 else None


def use_at(poly):
    """What OSM says the building is (or the grounds it stands in): leisure / civic / school / church / shop."""
    c = poly.representative_point(); best = None
    for g, use, isb in use_polys:
        if g.contains(c):
            if isb: return use
            best = best or use
    return best


bld_mask = np.zeros((H, W), bool)
buildings = []
dropped = shifted = split_count = 0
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
    hit_house = next((hs for hs in MANUAL.get("houses", []) if math.hypot(cx - hs["at"][0], cz - hs["at"][1]) < hs.get("replace_radius", 8)), None)
    if hit_house is not None:
        hit_house.setdefault("_rings", []).append(ring)
        continue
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
    use = use_at(poly) if area > 120 else None
    if cls in SMALL_CLASSES or (area < 32 and ridge < 3.8): style = 2
    elif use == "church" or cls in ("church", "chapel", "religious"): style = 5
    elif use in ("leisure", "civic", "shop") and area > 120: style = 6
    elif use == "school" and area > 120: style = 8
    elif cls in IND_CLASSES: style = 4
    elif cls in BIG_CLASSES or area > 500: style = 3
    elif area > 260: style = 4 if ridge < 9 else 3
    else: style = 0 if rnd.random() < 0.6 else 1
    pitched = (ridge - eave) > 1.0 and area < 420 and style in (0, 1, 5)
    if not pitched:
        top = float(np.percentile(vals, 85)); eave = ridge = max(2.2, top)
    eave = max(2.2, min(eave, ridge))
    fill_mask(bld_mask, norm_ccw(ring))
    parts = None
    if not pitched and area > 300 and style not in (0, 1, 2):
        parts = split_by_height(Polygon(ring), win, m, r0, c0)
    if parts:
        split_count += 1
        top_h = max(t for _, _, t in parts)
        for k, (pr, bot, toph) in enumerate(parts):
            st = style
            # leisure centres: the tallest single-volume parts are the sports hall / pool hall
            if style == 6 and use == "leisure" and toph >= 7.0 and toph >= top_h - 0.6: st = 7
            hh_ = round(max(toph, bot + 1.0), 1)
            buildings.append({"ring": norm_ccw(pr), "ridge": hh_, "eave": hh_, "base": round(base, 2), "style": st,
                              "pitched": False, "bottom": round(bot, 1), "main": k == 0, "use": use})
        continue
    if style == 6 and use == "leisure" and eave >= 7.0: style = 7
    buildings.append({"ring": norm_ccw(ring), "ridge": round(ridge, 1), "eave": round(eave, 1), "base": round(base, 2),
                      "style": style, "pitched": pitched, "bottom": 0.0, "main": True, "use": use})
print(f"buildings: {len(buildings)} parts kept, {dropped} dropped (not raised in LiDAR), {shifted} nudged onto LiDAR, {split_count} split into height sections")

# front wall (faces nearest road; public buildings face their car park) for doors / entrances
parking_polys = [Polygon(list(zip(a[1::2], a[2::2]))) for a in areas if a[0] == "paved"]
for b in buildings:
    pts = b["ring"]
    front = -1
    if not b.get("main", True):
        b["front"] = front; continue
    cx = sum(x for x, _ in pts) / len(pts); cz = sum(z for _, z in pts) / len(pts)
    d, px, pz, s = nearest_road(cx, cz)
    if b["style"] in (6, 7, 8):
        fp = Polygon(pts)
        for pp in parking_polys:
            dd = fp.distance(pp)
            if dd < 35 and pp.area > 300 and dd < d:
                q = pp.exterior.interpolate(pp.exterior.project(shapely.Point(cx, cz)))
                d, px, pz, s = dd, q.x, q.y, True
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

# ---------------------------------------------------------------- hand-placed: walk-in shops, modelled houses
def rect_pieces(fp, cell=0.25, min_area=6.0):
    """Split a roughly right-angled outline into rectangular wings: repeatedly take the largest rectangle
    (in the outline's own frame) that fits inside, then grow each back out to the walls."""
    from shapely import affinity
    from shapely.geometry import box
    from shapely.prepared import prep
    cs = list(fp.minimum_rotated_rectangle.exterior.coords)
    e = max([(cs[i], cs[i + 1]) for i in range(2)], key=lambda q: math.dist(*q))
    ang = math.atan2(e[1][1] - e[0][1], e[1][0] - e[0][0])
    org = fp.centroid
    r = affinity.rotate(fp, -ang, origin=org, use_radians=True)
    x0, y0, x1, y1 = r.bounds
    nx, ny = int(math.ceil((x1 - x0) / cell)), int(math.ceil((y1 - y0) / cell))
    pr = prep(r.buffer(0.2))
    grid = np.array([[pr.contains(shapely.Point(x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell)) for i in range(nx)] for j in range(ny)])
    out = []
    while grid.sum() * cell * cell > min_area:
        # largest all-true rectangle (histogram method)
        h = np.zeros(nx, int); best = (0, 0, 0, 0, 0)
        for j in range(ny):
            h = np.where(grid[j], h + 1, 0)
            st = []
            for i in range(nx + 1):
                hi = h[i] if i < nx else 0
                start = i
                while st and st[-1][1] >= hi:
                    si, sh_ = st.pop()
                    a = sh_ * (i - si)
                    if a > best[0]: best = (a, si, i, j - sh_ + 1, j + 1)
                    start = si
                st.append((start, hi))
        a, i0, i1, j0, j1 = best
        if a * cell * cell < min_area: break
        grid[j0:j1, i0:i1] = False
        rect = box(x0 + i0 * cell, y0 + j0 * cell, x0 + i1 * cell, y0 + j1 * cell)
        out.append(rect)
    pieces = []
    for rect in out:
        g = rect.buffer(0.5, join_style=2).intersection(r)
        g = max(getattr(g, "geoms", [g]), key=lambda q: q.area)
        pieces.append(affinity.rotate(g.minimum_rotated_rectangle.intersection(r.buffer(0.05)).simplify(0.05), ang, origin=org, use_radians=True))
    return [q for q in pieces if q.geom_type == "Polygon"] or [fp]


props = [list(pr) for pr in MANUAL.get("props", [])]
for sh in MANUAL.get("shops", []):
    P = shapely.Point(*sh["at"])
    idx = next((i for i, b in enumerate(buildings) if b.get("main", True) and Polygon(b["ring"]).contains(P)), None)
    if idx is None:
        print("shop: no building at", sh["at"]); continue
    b = buildings[idx]
    fp = Polygon(b["ring"])
    ups = [i for i, q in enumerate(buildings) if i != idx and q.get("bottom", 0) > 0 and fp.buffer(0.5).contains(Polygon(q["ring"]))]
    top = max([b["ridge"]] + [buildings[i]["ridge"] for i in ups])
    for i in sorted(ups + [idx], reverse=True): buildings.pop(i)
    extra_solids.append(fp)
    # shop floor = highest ground under the outline (the game raises the floor to it)
    pc_ = poly_cells(b["ring"])
    floor = b["base"]
    if pc_:
        r0_, c0_, m_ = pc_
        floor = max(floor, float(dtm[r0_:r0_ + m_.shape[0], c0_:c0_ + m_.shape[1]][m_].max()) - DATUM)
    floor = round(floor + 0.06, 2)
    lift = floor - b["base"]
    props.append(["shop", {"pts": [[round(x, 2), round(z, 2)] for x, z in b["ring"]], "base": floor,
                           "front": b["front"], "name": sh["name"], "upper": True, "render": sh.get("render", True)}])
    # single-storey shop: a pitched roof sits on the shop walls (eaves at the ceiling, ridge at the LiDAR top)
    eave_rel = round(lift + 3.5, 2)
    # an L/T-shaped shop gets one pitched roof per rectangular wing, so no roof hangs over the forecourt
    for piece in rect_pieces(fp):
        mr = piece.minimum_rotated_rectangle
        cs = list(mr.exterior.coords)
        minor = min(math.dist(cs[0], cs[1]), math.dist(cs[1], cs[2]))
        rise = min(max(top, eave_rel + 1.5) - eave_rel, 0.55 * minor)
        ring = [(round(x, 2), round(z, 2)) for x, z in norm_ccw(list(piece.exterior.coords)[:-1])]
        buildings.append({"ring": ring, "ridge": round(eave_rel + max(0.8, rise), 1), "eave": eave_rel, "base": b["base"],
                          "style": 2, "pitched": True, "bottom": round(eave_rel - 0.05, 2), "main": False, "front": -1})
    print(f"shop: {sh['name']} in a {fp.area:.0f} m2 building, front edge {b['front']}, upper part {top > 4.6} (top {top:.1f} m)")

for hs in MANUAL.get("houses", []):
    x, z = hs["at"]
    d, px, pz, sg = nearest_road(x, z)
    want = math.atan2(-(px - x), -(pz - z))          # local -z (front) faces the road
    # square the house up with the surveyed outline it replaces
    a = want
    if hs.get("_rings"):
        mr = Polygon(max(hs["_rings"], key=lambda r: Polygon(r).area)).minimum_rotated_rectangle
        cs = list(mr.exterior.coords)
        best = None
        for i in range(4):
            ex, ez = cs[i + 1][0] - cs[i][0], cs[i + 1][1] - cs[i][1]
            base_a = math.atan2(ex, ez)
            for k in range(4):
                cand = base_a + k * math.pi / 2
                diff = abs((cand - want + math.pi) % (2 * math.pi) - math.pi)
                if best is None or diff < best[0]: best = (diff, cand)
        a = best[1]
    props.append(["house", {"x": x, "z": z, "a": round(a, 4), "model": hs.get("model", "tudor")}])
    # 14 x 12 m plot of house + garage: keep trees and fences out of it
    c, s_ = math.cos(a), math.sin(a)
    w = lambda u, v: (x + u * c + v * s_, z - u * s_ + v * c)
    rect = [w(-7.2, -2.2), w(7.2, -2.2), w(7.2, 10.5), w(-7.2, 10.5)]
    extra_solids.append(Polygon(rect))
    fill_mask(bld_mask, norm_ccw(rect))
    print(f"house: {hs.get('model')} at {x},{z} facing the road ({d:.0f} m away), replaced {len(hs.get('_rings', []))} surveyed outline(s)")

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
            x, z = c0 + cc - OX + 0.5, r0 + rr - OZ + 0.5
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
pts = np.stack([pcs - OX + 0.5, pr - OZ + 0.5], 1)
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
blds = unary_union([Polygon(b["ring"]).buffer(0.25) for b in buildings] + [g.buffer(0.25) for g in extra_solids])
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


def cut_fences(px, pz, width):
    """Remove the part of any fence within width/2 of (px, pz)."""
    global fences
    out, cut = [], 0
    for f in fences:
        ax, az, bx, bz, h = f
        ex, ez = bx - ax, bz - az; L = math.hypot(ex, ez) or 1e-9
        t = ((px - ax) * ex + (pz - az) * ez) / (L * L)
        qx, qz = ax + ex * max(0, min(1, t)), az + ez * max(0, min(1, t))
        dd = math.hypot(px - qx, pz - qz)
        if dd > width / 2:
            out.append(f); continue
        half = math.sqrt(max(0.0, (width / 2) ** 2 - dd * dd)) / L
        t0, t1 = t - half, t + half
        if t0 > 0.02: out.append([ax, az, round(ax + ex * t0, 2), round(az + ez * t0, 2), h])
        if t1 < 0.98: out.append([round(ax + ex * t1, 2), round(az + ez * t1, 2), bx, bz, h])
        cut += 1
    fences = out
    return cut


for g in MANUAL.get("fence_gaps", []):
    print("fence gap at", g["at"], "cut", cut_fences(g["at"][0], g["at"][1], g.get("width", 1.6)), "piece(s)")
for mp in MANUAL.get("paths", []):
    line = LineString(mp["pts"]); n_cut = 0
    for f in list(fences):
        ip = line.intersection(LineString([(f[0], f[1]), (f[2], f[3])]))
        if not ip.is_empty and ip.geom_type == "Point":
            n_cut += cut_fences(ip.x, ip.y, mp["width"] + 0.6)
    print("path", mp["pts"][0], "->", mp["pts"][-1], "cut through", n_cut, "fence piece(s)")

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
    out_b.append([b["ridge"], b["eave"], b["base"], b["style"], b["front"], 1 if b["pitched"] else 0, b["bottom"]] + flat(b["ring"]))
result = {
    "name": NAME, "version": 3,
    "bounds": [minX, minZ, maxX, maxZ],
    "terrain": {"step": TERRAIN_STEP, "nx": nx_t, "nz": nz_t, "x0": minX, "z0": minZ, "dm": terrain},
    "spawn": spawn,
    "buildings": out_b, "roads": roads, "areas": areas, "trees": trees, "fences": fences,
    "lamps": lamps, "cars": cars, "labels": labels, "props": props,
    "credit": "OpenStreetMap contributors (ODbL); Overture Maps / Microsoft building footprints (ODbL); "
              "Environment Agency LiDAR (OGL); Forest Research Trees Outside Woodland (OGL); "
              "HM Land Registry INSPIRE polygons, Crown copyright and database rights, OS 100026316",
}
with open(OUT, "w", encoding="utf-8") as fo:
    json.dump(result, fo, separators=(",", ":"))
print(f"wrote {OUT}: {os.path.getsize(OUT)/1e6:.1f} MB")
