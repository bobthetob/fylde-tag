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
- `tools/build_map.py`: turns OpenStreetMap + tree survey data into a map file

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

## Notes
- Trees are real: positions, heights and canopy sizes come from Forest Research's
  "Trees Outside Woodland" map (measured by aircraft LiDAR in 2018). Tree groups are filled with
  individual trees inside their real outlines.
- Some houses are generated: OpenStreetMap is missing buildings on many Bispham streets, so
  the builder fills those streets with houses. Real mapped buildings are kept as they are.
- Multiplayer connects headsets directly. It works best when everyone is on home Wi-Fi.
  Some mobile/school networks block direct connections.

Map data (c) OpenStreetMap contributors (ODbL).
Tree data (c) Forestry Commission copyright and/or database right, Open Government Licence v3.0.
