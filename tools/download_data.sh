#!/usr/bin/env bash
# Downloads every open dataset the map builder needs, for the raster window below (British National Grid).
# Usage: bash download_data.sh      (writes into tools/data and tools/osm_bispham.json, tools/tow_bispham.json)
set -u
cd "$(dirname "$0")"
mkdir -p data && cd data

# map window (BNG metres). Local game coords: x = E - 332710, z = -(N - 440460)
E0=331700; E1=334480; N0=439300; N1=442690
# same window in WGS84 (with a small margin), from tools/../js/geo.js
S=53.8445; W=-3.0420; NB=53.8772; EB=-2.9955

dl() { # service coverage out e0 e1 n0 n1
  for try in 1 2 3; do
    code=$(curl -s -m 600 -o "$3" -w "%{http_code}" -G "https://environment.data.gov.uk/spatialdata/$1/wcs" \
      --data-urlencode "service=WCS" --data-urlencode "version=2.0.1" --data-urlencode "request=GetCoverage" \
      --data-urlencode "CoverageId=$2" --data-urlencode "format=image/tiff" \
      --data-urlencode "subset=E($4,$5)" --data-urlencode "subset=N($6,$7)")
    [ "$code" = "200" ] && { echo "$3 ok"; return; }
    echo "$3 HTTP $code, retrying"; sleep 5
  done
}
echo "== LiDAR (Environment Agency, 1 m)"
rm -f lt_*.tif
ES=(331700 332700 333700 334480); NS=(439300 440430 441560 442690)
for i in 0 1 2; do for j in 0 1 2; do
  dl lidar-composite-digital-terrain-model-dtm-1m 13787b9a-26a4-4775-8523-806d13af58fc__Lidar_Composite_Elevation_DTM_1m lt_dtm_${i}${j}.tif ${ES[$i]} ${ES[$((i+1))]} ${NS[$j]} ${NS[$((j+1))]} &
  dl lidar-composite-digital-surface-model-first-return-dsm-1m df4e3ec3-315e-48aa-aaaf-b5ae74d7b2bb__Lidar_Composite_Elevation_FZ_DSM_1m lt_dsm_${i}${j}.tif ${ES[$i]} ${ES[$((i+1))]} ${NS[$j]} ${NS[$((j+1))]} &
done; done; wait
python - <<'EOF'
import tifffile, numpy as np
for kind in ("dtm", "dsm"):
    rows = []
    for j in (2, 1, 0):  # north first
        rows.append(np.hstack([tifffile.imread(f"lt_{kind}_{i}{j}.tif").astype(np.float32) for i in (0, 1, 2)]))
    full = np.vstack(rows)
    bad = full < -1000
    if bad.any():  # fill gaps (sea / no data) with the nearest valid value along each row
        full[bad] = np.nan
        med = np.nanmedian(full)
        full = np.where(np.isnan(full), med, full)
    np.save(f"{kind}.npy", full)
    print(kind, full.shape, "nodata cells", int(bad.sum()))
EOF

echo "== Overture buildings"
python - <<EOF
import pyarrow.dataset as ds, pyarrow.fs as pafs, pyarrow.compute as pc, json, shapely
s3 = pafs.S3FileSystem(anonymous=True, region="us-west-2")
d = ds.dataset("overturemaps-us-west-2/release/2026-11-18.0/theme=buildings/type=building/", filesystem=s3, format="parquet")
f = ((pc.field("bbox", "xmin") > $W) & (pc.field("bbox", "xmax") < $EB) & (pc.field("bbox", "ymin") > $S) & (pc.field("bbox", "ymax") < $NB))
tbl = d.to_table(filter=f, columns=["id", "geometry", "height", "num_floors", "class", "sources"])
feats = []
for row in tbl.to_pylist():
    g = shapely.from_wkb(row["geometry"])
    feats.append({"type": "Feature", "geometry": shapely.geometry.mapping(g),
                  "properties": {"id": row["id"], "height": row["height"], "floors": row["num_floors"], "class": row["class"],
                                 "src": sorted({s["dataset"] for s in (row["sources"] or [])})}})
json.dump({"type": "FeatureCollection", "features": feats}, open("overture_buildings.json", "w"), default=list)
print(len(feats), "buildings")
EOF

echo "== OpenStreetMap"
BB="$S,$W,$NB,$EB"
Q="[out:json][timeout:180];(way[\"building\"]($BB);way[\"highway\"]($BB);way[\"landuse\"]($BB);way[\"leisure\"]($BB);way[\"natural\"]($BB);way[\"amenity\"]($BB);way[\"waterway\"]($BB);way[\"shop\"]($BB);relation[\"building\"]($BB);relation[\"landuse\"]($BB);relation[\"leisure\"]($BB);relation[\"natural\"]($BB);relation[\"amenity\"]($BB);node[\"natural\"=\"tree\"]($BB););out geom;"
for EP in https://overpass-api.de/api/interpreter https://overpass.kumi.systems/api/interpreter https://overpass-api.de/api/interpreter; do
  code=$(curl -s -m 240 -o osm_new.json -w "%{http_code}" -A "FyldeTagMapBuilder/1.0" --data-urlencode "data=$Q" $EP)
  if [ "$code" = "200" ] && grep -q '"elements"' osm_new.json; then mv osm_new.json ../osm_bispham.json; echo "osm ok"; break; fi
  echo "overpass HTTP $code, trying again"; sleep 20
done

echo "== Trees Outside Woodland"
python - <<EOF
import json, urllib.request, time
U = "https://environment.data.gov.uk/geoservices/datasets/d00ed613-f860-471a-942f-b2c331fa3a2a/ogc/features/v1/collections/FR_TOW_V1_North_West/items"
url = U + "?f=application/geo%2Bjson&bbox=$W,$S,$EB,$NB&limit=500"
feats = []
while url:
    req = urllib.request.Request(url, headers={"User-Agent": "FyldeTagMapBuilder/1.0"})
    for attempt in range(5):
        try: d = json.load(urllib.request.urlopen(req, timeout=180)); break
        except Exception as e: print("retry", e); time.sleep(5)
    feats += d["features"]
    nxt = [l["href"] for l in d.get("links", []) if l.get("rel") == "next"]
    url = nxt[0] if nxt and d["numberReturned"] > 0 else None
json.dump({"type": "FeatureCollection", "features": feats}, open("../tow_bispham.json", "w"))
print(len(feats), "tree features")
EOF

echo "== Land Registry boundaries (already-downloaded council files, cut to the window)"
python - <<EOF
import re, json
E0, E1, N0, N1 = $E0, $E1, $N0, $N1
parcels = []
for c in ["Blackpool_Borough_Council", "Wyre_Borough_Council"]:
    txt = open(f"inspire/{c}/Land_Registry_Cadastral_Parcels.gml", encoding="utf-8").read()
    for m in re.finditer(r"<LR:PREDEFINED.*?</LR:PREDEFINED>", txt, re.S):
        rings = re.findall(r"<gml:posList[^>]*>([^<]+)</gml:posList>", m.group(0))
        if not rings: continue
        v = list(map(float, rings[0].split())); xs, ys = v[0::2], v[1::2]
        if max(xs) < E0 or min(xs) > E1 or max(ys) < N0 or min(ys) > N1: continue
        parcels.append([[round(x, 2), round(y, 2)] for x, y in zip(xs, ys)])
json.dump(parcels, open("parcels_bng.json", "w"))
print(len(parcels), "parcels")
EOF
echo "== done"
