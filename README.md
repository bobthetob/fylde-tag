# Fylde Tag

Arm-swing VR tag on a map of real Bispham streets. Runs in the Meta Quest Browser, nothing to install.

## Files
- `index.html`: lobby page (name, colour, create/join room, Enter VR)
- `js/world.js`: builds the town from the map file and handles collisions
- `js/locomotion.js`: arm-swing movement (push off surfaces, climb, launch)
- `js/game.js`: tag / infection rules and other players' avatars
- `js/net.js`: multiplayer rooms (PeerJS, peer-to-peer)
- `maps/bispham.json`: the map, generated from OpenStreetMap
- `js/textures.js`: brick, render, roof tile, window and door textures (drawn in code)
- `tools/build_map.py`: builds the map from the open datasets below (raw downloads go in `tools/data/`, not uploaded)
- `tools/download_data.sh`: downloads those datasets for the map area (`bash tools/download_data.sh`)
- `tools/manual.json`: hand edits on top of the survey (fence gaps, extra paths, playground kit, walk-in shops,
  modelled houses), mostly requests made with the Map planner
- `planner.html` + `js/planner.js`: the Map planner (whole map from above, draw and prioritise changes)
- `js/marks.js`: drawing on the map inside the game; `js/props.js`, `js/house.js`: playground kit, walk-in shop, modelled house

## Run on this PC (desktop preview)
```
python -m http.server 8123
```
Then open http://localhost:8123

## Put it online (GitHub Pages, free)
VR needs an `https://` address, so the headsets need a hosted copy.
1. Make a free account at github.com
2. Create a new public repository, e.g. `fylde-tag`
3. Upload everything in this folder (except `tools/osm_*.json` if you want it smaller)
4. Settings -> Pages -> Source: "Deploy from a branch", branch `main`, folder `/ (root)`
5. After a minute it's live at `https://<your-username>.github.io/fylde-tag/`

## Where the map comes from (all open data)
- **Ground height / hills**: Environment Agency LiDAR 1 m terrain model (laser-scanned from a plane).
- **Buildings**: Overture Maps outlines (OpenStreetMap + Microsoft's imagery-traced footprints), each one
  checked against the LiDAR surface model: real roof heights, pitched vs flat roofs, outlines nudged onto the scan,
  and anything that isn't actually raised is dropped.
- **Trees**: Forest Research "Trees Outside Woodland" tells us where trees are; each tree is placed on the actual
  treetop found in the LiDAR scan, at its measured height.
- **Fences**: HM Land Registry property boundaries. Where the LiDAR shows something standing on a boundary
  (fence, wall or hedge) its measured height is used; open-plan front gardens are left open; back-garden
  boundaries with no clear scan default to a 1.8 m fence.
- **Roads, paths, parks, water, names**: OpenStreetMap.
- **Not surveyed**: parked cars and street lamps are placed in typical spots, not real ones.
- **Start point**: 43 Champagne Avenue is estimated from the postcode and the house outlines.
- Multiplayer connects headsets directly. It works best when everyone is on home Wi-Fi.

Map data (c) OpenStreetMap contributors (ODbL).
Tree data (c) Forestry Commission copyright and/or database right, Open Government Licence v3.0.
LiDAR (c) Environment Agency copyright and/or database right, Open Government Licence v3.0.
Building footprints: Overture Maps Foundation / Microsoft (ODbL).
This information is subject to Crown copyright and database rights 2026 and is reproduced with the permission of
HM Land Registry. The polygons (including the associated geometry, namely x, y co-ordinates) are subject to Crown
copyright and database rights 2026 Ordnance Survey 100026316.
