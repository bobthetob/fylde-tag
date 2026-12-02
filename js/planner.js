// Map planner: the whole game map from above, over the real street map, with drawing tools so
// players can mark what to fix or add next (with priorities and notes) and copy the list to Claude.
import { toLatLon, toGame } from './geo.js';

const L = window.L;
const STORE = 'fyldeTag.plan.v1';
const PRI = {
  high: { name: 'High', color: '#e5372b' }, med: { name: 'Medium', color: '#f28c18' },
  low: { name: 'Low', color: '#2f9e4f' }, idea: { name: 'Idea', color: '#2f7bd8' },
};
const KIND = { line: 'Line', area: 'Area', pin: 'Pin' };

const $ = (id) => document.getElementById(id);
const toast = (msg) => { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = 'none'), 2600); };

// ------------------------------------------------------------------ map
const map = L.map('map', { zoomControl: true, zoomAnimation: false, maxZoom: 20, minZoom: 12, attributionControl: true })
  .setView(toLatLon(0, 0), 15);
const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 20, maxNativeZoom: 19, opacity: 0.85,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
map.attributionControl.setPrefix(false);

// ------------------------------------------------------------------ game map layer (one canvas, drawn in game metres)
const STYLE_COL = ['#d9b38c', '#e6d3b3', '#b5a593', '#8fa6b8', '#a4abb0', '#c9b88a', '#7fb0d8', '#4f86b8', '#c98d6b'];
const AREA_COL = { grass: '#a9d58c', field: '#c8dd9a', wood: '#6faa5e', water: '#7cb7e0', paved: '#b9b9b4', pitch: '#7cc46a',
  play: '#d9c08a', lot: '#cfc7bb', dirt: '#c9b08a' };

let game = null;      // prepared Path2D layers
let mapData = null;
const pane = map.createPane('game'); pane.style.zIndex = 350; pane.style.pointerEvents = 'none';
const canvas = document.createElement('canvas'); pane.appendChild(canvas);
const ctx = canvas.getContext('2d');

function prepare(m) {
  const poly = (p, pts, start) => { p.moveTo(pts[start], pts[start + 1]); for (let i = start + 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]); p.closePath(); };
  const areas = {};
  for (const a of m.areas) { const p = areas[a[0]] || (areas[a[0]] = new Path2D()); poly(p, a, 1); }
  const order = ['field', 'grass', 'lot', 'dirt', 'paved', 'pitch', 'play', 'wood', 'water'];
  const roads = new Map(), paths = new Map();
  for (const r of m.roads) {
    const tgt = r[1] ? paths : roads; let p = tgt.get(r[0]); if (!p) tgt.set(r[0], (p = new Path2D()));
    p.moveTo(r[2], r[3]); for (let i = 4; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]);
  }
  const hdr = (m.version || 2) >= 3 ? 7 : 6;
  const blds = STYLE_COL.map(() => new Path2D());
  for (const b of m.buildings) poly(blds[b[3]] || blds[0], b, hdr);
  const trees = new Path2D();
  for (const t of m.trees) { const r = Math.max(1.2, t[3] || 2); trees.moveTo(t[0] + r, t[1]); trees.arc(t[0], t[1], r, 0, Math.PI * 2); }
  const fences = new Path2D();
  for (const f of m.fences || []) { fences.moveTo(f[0], f[1]); fences.lineTo(f[2], f[3]); }
  return { areas, order, roads, paths, blds, trees, fences };
}

function draw() {
  const size = map.getSize(), dpr = window.devicePixelRatio || 1;
  if (canvas.width !== size.x * dpr || canvas.height !== size.y * dpr) {
    canvas.width = size.x * dpr; canvas.height = size.y * dpr;
    canvas.style.width = size.x + 'px'; canvas.style.height = size.y + 'px';
  }
  L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!game || !$('lyGame').checked) return;
  // game metres -> screen pixels (the map is small enough that this is an exact-enough affine map)
  const o = map.latLngToContainerPoint(toLatLon(0, 0)), ex = map.latLngToContainerPoint(toLatLon(1000, 0)), ez = map.latLngToContainerPoint(toLatLon(0, 1000));
  const a = (ex.x - o.x) / 1000, b = (ex.y - o.y) / 1000, c = (ez.x - o.x) / 1000, d = (ez.y - o.y) / 1000;
  const s = Math.hypot(a, b); // pixels per metre
  ctx.setTransform(a * dpr, b * dpr, c * dpr, d * dpr, o.x * dpr, o.y * dpr);
  const px = (n) => n / s;
  const solid = !$('lyTiles').checked;
  const [x0, z0, x1, z1] = mapData.bounds;

  ctx.globalAlpha = solid ? 1 : 0.55;
  if (solid) { ctx.fillStyle = '#9ccf7f'; ctx.fillRect(x0, z0, x1 - x0, z1 - z0); }
  for (const k of game.order) if (game.areas[k]) { ctx.fillStyle = AREA_COL[k]; ctx.fill(game.areas[k]); }
  ctx.globalAlpha = solid ? 1 : 0.8;
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const [w, p] of game.paths) { ctx.strokeStyle = '#a89a86'; ctx.lineWidth = Math.max(w, px(1.2)); ctx.stroke(p); }
  for (const [w, p] of game.roads) { ctx.strokeStyle = '#6e7276'; ctx.lineWidth = Math.max(w, px(1.5)); ctx.stroke(p); }
  if ($('lyTrees').checked && s > 0.25) { ctx.fillStyle = '#3f7d3a'; ctx.globalAlpha = solid ? 0.9 : 0.6; ctx.fill(game.trees); }
  if ($('lyFences').checked && s > 0.6) { ctx.globalAlpha = 0.9; ctx.strokeStyle = '#7a5532'; ctx.lineWidth = px(1); ctx.stroke(game.fences); }
  ctx.globalAlpha = solid ? 1 : 0.9;
  ctx.lineWidth = px(0.8); ctx.strokeStyle = '#00000055';
  game.blds.forEach((p, i) => { ctx.fillStyle = STYLE_COL[i]; ctx.fill(p); if (s > 0.5) ctx.stroke(p); });
  ctx.globalAlpha = 1;
  // game area edge
  ctx.setLineDash([px(8), px(6)]); ctx.lineWidth = px(2.5); ctx.strokeStyle = '#ffb238';
  ctx.strokeRect(x0, z0, x1 - x0, z1 - z0); ctx.setLineDash([]);
}
map.on('move zoom resize viewreset', draw);

// labels + start point as ordinary markers
const labelLayer = L.layerGroup().addTo(map);
function addLabels(m) {
  for (const [name, x, z] of m.labels) {
    L.marker(toLatLon(x, z), { icon: L.divIcon({ className: 'lbl-icon', html: name.replace(/</g, '&lt;'), iconSize: null }), interactive: false, keyboard: false }).addTo(labelLayer);
  }
  L.circleMarker(toLatLon(m.spawn[0], m.spawn[1]), { radius: 7, color: '#fff', weight: 3, fillColor: '#ffb238', fillOpacity: 1 })
    .bindTooltip('Start (43 Champagne Avenue)').addTo(labelLayer);
  const sync = () => { const z = map.getZoom(); labelLayer.eachLayer((l) => l.getElement && l.getElement() && l.options.icon && (l.getElement().style.display = z >= 15 ? '' : 'none')); };
  map.on('zoomend', sync); sync();
}

fetch('maps/bispham.json').then((r) => r.json()).then((m) => {
  mapData = m; game = prepare(m); addLabels(m); draw();
}).catch(() => toast('Could not load the game map'));

for (const id of ['lyGame', 'lyTrees', 'lyFences']) $(id).addEventListener('change', draw);
$('lyTiles').addEventListener('change', () => { if ($('lyTiles').checked) tiles.addTo(map); else tiles.remove(); draw(); });

// coordinates under the pointer
map.on('mousemove', (e) => {
  const [x, z] = toGame(e.latlng.lat, e.latlng.lng);
  const inside = mapData && x >= mapData.bounds[0] && x <= mapData.bounds[2] && z >= mapData.bounds[1] && z <= mapData.bounds[3];
  $('coords').textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}  |  game ${Math.round(x)}, ${Math.round(z)}${inside ? '' : '  (outside game map)'}`;
});

// ------------------------------------------------------------------ plan items
let items = [];
try { items = JSON.parse(localStorage.getItem(STORE) || '[]'); } catch { items = []; }
let tool = 'pan', pri = 'high', selected = null;
const layers = new Map(); // id -> { shape, num }
const drawLayer = L.layerGroup().addTo(map);

const save = () => localStorage.setItem(STORE, JSON.stringify(items));
const newId = () => Math.random().toString(36).slice(2, 9);

function centre(it) {
  if (it.pts.length === 1) return it.pts[0];
  if (it.kind === 'line') return it.pts[Math.floor(it.pts.length / 2)];
  let la = 0, lo = 0; for (const [a, b] of it.pts) { la += a; lo += b; } return [la / it.pts.length, lo / it.pts.length];
}

function render() {
  drawLayer.clearLayers(); layers.clear();
  items.forEach((it, i) => {
    const col = PRI[it.pri].color, sel = it.id === selected;
    let shape;
    if (it.kind === 'area') shape = L.polygon(it.pts, { color: col, weight: sel ? 5 : 3, fillColor: col, fillOpacity: 0.22 });
    else if (it.kind === 'line') shape = L.polyline(it.pts, { color: col, weight: sel ? 7 : 5, opacity: 0.9 });
    else shape = L.circleMarker(it.pts[0], { radius: sel ? 9 : 7, color: '#fff', weight: 2, fillColor: col, fillOpacity: 1 });
    const num = L.marker(it.kind === 'pin' ? it.pts[0] : (it.kind === 'line' ? it.pts[0] : centre(it)), {
      icon: L.divIcon({ className: '', html: `<div class="num-icon" style="border-color:${col}">${i + 1}</div>`, iconSize: [26, 26], iconAnchor: it.kind === 'pin' ? [13, 32] : [13, 13] }),
    });
    for (const l of [shape, num]) {
      l.on('click', (e) => { L.DomEvent.stop(e); if (tool === 'erase') removeItem(it.id); else select(it.id, true); });
      l.addTo(drawLayer);
    }
    if (it.note) shape.bindTooltip(`${i + 1}. ${it.note.replace(/</g, '&lt;')}`, { sticky: true });
    layers.set(it.id, { shape, num });
  });
  renderList();
}

function renderList() {
  const list = $('list');
  list.querySelectorAll('.item').forEach((n) => n.remove());
  $('empty').style.display = items.length ? 'none' : '';
  items.forEach((it, i) => {
    const el = document.createElement('div');
    el.className = 'item' + (it.id === selected ? ' sel' : ''); el.style.borderLeftColor = PRI[it.pri].color; el.dataset.id = it.id;
    const c = centre(it), [gx, gz] = toGame(c[0], c[1]);
    el.innerHTML = `<div class="top"><span class="num">${i + 1}</span><span class="kind">${KIND[it.kind]}${it.src === 'game' ? ' (drawn in game)' : ''}</span>
      <select aria-label="Priority">${Object.entries(PRI).map(([k, p]) => `<option value="${k}"${k === it.pri ? ' selected' : ''}>${p.name}</option>`).join('')}</select>
      <button class="mini" data-act="go" title="Show on map">Show</button><button class="mini" data-act="del" title="Delete">&times;</button></div>
      <textarea placeholder="What should change here? e.g. add the shops, fix this building, make this path..."></textarea>
      <div class="where">game ${Math.round(gx)}, ${Math.round(gz)}${inGame(gx, gz) ? '' : ' - outside the current game map'}</div>`;
    const ta = el.querySelector('textarea'); ta.value = it.note || '';
    ta.addEventListener('input', () => { it.note = ta.value; save(); const l = layers.get(it.id); if (l) { l.shape.unbindTooltip(); if (it.note) l.shape.bindTooltip(`${i + 1}. ${it.note.replace(/</g, '&lt;')}`, { sticky: true }); } });
    ta.addEventListener('focus', () => { if (selected !== it.id) { selected = it.id; highlight(); } });
    el.querySelector('select').addEventListener('change', (e) => { it.pri = e.target.value; save(); render(); });
    el.querySelector('[data-act=go]').addEventListener('click', () => { select(it.id); zoomTo(it); });
    el.querySelector('[data-act=del]').addEventListener('click', () => removeItem(it.id));
    list.appendChild(el);
  });
}

function highlight() {
  document.querySelectorAll('.item').forEach((n) => n.classList.toggle('sel', n.dataset.id === selected));
  for (const [id, l] of layers) {
    const it = items.find((q) => q.id === id), sel = id === selected;
    if (it.kind === 'area') l.shape.setStyle({ weight: sel ? 5 : 3 });
    else if (it.kind === 'line') l.shape.setStyle({ weight: sel ? 7 : 5 });
    else l.shape.setRadius(sel ? 9 : 7);
  }
}

function select(id, scroll = false, focus = false) {
  selected = id; highlight();
  const el = document.querySelector(`.item[data-id="${id}"]`);
  if (el && scroll) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (el && focus) el.querySelector('textarea').focus();
}

function zoomTo(it) {
  if (it.kind === 'pin') map.setView(it.pts[0], Math.max(map.getZoom(), 17));
  else map.fitBounds(L.latLngBounds(it.pts), { padding: [60, 60], maxZoom: 18 });
}

function addItem(kind, pts) {
  const it = { id: newId(), kind, pri, note: '', pts: pts.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]), at: new Date().toISOString() };
  items.push(it); save(); render(); select(it.id, true, true);
}

function removeItem(id) {
  items = items.filter((q) => q.id !== id); if (selected === id) selected = null; save(); render();
}

const inGame = (x, z) => mapData && x >= mapData.bounds[0] && x <= mapData.bounds[2] && z >= mapData.bounds[1] && z <= mapData.bounds[3];

// ------------------------------------------------------------------ tools
const HINTS = {
  pan: 'Drag to move, scroll or pinch to zoom. Click a drawing to edit its note.',
  pen: 'Hold and drag on the map to draw a line (a route, a street, a wall...).',
  area: 'Hold and drag around an area. It closes itself when you let go.',
  pin: 'Click the map to drop a numbered pin.',
  erase: 'Click a drawing to remove it.',
};
function setTool(t) {
  tool = t;
  document.querySelectorAll('#tools button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  const box = map.getContainer();
  box.classList.toggle('drawing', t === 'pen' || t === 'area' || t === 'pin');
  box.classList.toggle('erasing', t === 'erase');
  box.style.touchAction = (t === 'pen' || t === 'area') ? 'none' : '';
  if (t === 'pen' || t === 'area') map.dragging.disable(); else map.dragging.enable();
  $('hint').textContent = HINTS[t];
}
document.querySelectorAll('#tools button').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('#pris button').forEach((b) => b.addEventListener('click', () => {
  pri = b.dataset.pri;
  document.querySelectorAll('#pris button').forEach((q) => q.setAttribute('aria-pressed', String(q === b)));
}));
setTool('pan');

// freehand drawing with pointer events (mouse, touch, pen)
let stroke = null;
const box = map.getContainer();
const pointOf = (e) => { const r = box.getBoundingClientRect(); return L.point(e.clientX - r.left, e.clientY - r.top); };
box.addEventListener('pointerdown', (e) => {
  if ((tool !== 'pen' && tool !== 'area') || e.button > 0) return;
  if (e.target.closest('.leaflet-control')) return;
  e.preventDefault(); box.setPointerCapture(e.pointerId);
  const p = pointOf(e);
  stroke = { pts: [p], temp: L.polyline([map.containerPointToLatLng(p)], { color: PRI[pri].color, weight: 4, dashArray: tool === 'area' ? '6 6' : null }).addTo(map) };
});
box.addEventListener('pointermove', (e) => {
  if (!stroke) return;
  const p = pointOf(e), last = stroke.pts[stroke.pts.length - 1];
  if (p.distanceTo(last) < 3) return;
  stroke.pts.push(p); stroke.temp.addLatLng(map.containerPointToLatLng(p));
});
const endStroke = () => {
  if (!stroke) return;
  const s = stroke; stroke = null; s.temp.remove();
  const simple = L.LineUtil.simplify(s.pts, 1.5);
  const ll = simple.map((p) => { const q = map.containerPointToLatLng(p); return [q.lat, q.lng]; });
  if (tool === 'area' && ll.length >= 3) addItem('area', ll);
  else if (tool === 'pen' && ll.length >= 2) addItem('line', ll);
};
box.addEventListener('pointerup', endStroke);
box.addEventListener('pointercancel', endStroke);

map.on('click', (e) => {
  if (tool === 'pin') addItem('pin', [[e.latlng.lat, e.latlng.lng]]);
  else if (tool === 'pan' && selected) { selected = null; highlight(); }
});

// ------------------------------------------------------------------ export / import
function summary() {
  const lines = [`Fylde Tag map plan - ${items.length} item${items.length === 1 ? '' : 's'} (game coords: x = metres east, z = metres south of the map centre)`];
  const order = ['high', 'med', 'low', 'idea'];
  const sorted = items.map((it, i) => ({ it, n: i + 1 })).sort((a, b) => order.indexOf(a.it.pri) - order.indexOf(b.it.pri) || a.n - b.n);
  for (const { it, n } of sorted) {
    const c = centre(it), [gx, gz] = toGame(c[0], c[1]);
    let line = `#${n} [${PRI[it.pri].name.toUpperCase()}] ${KIND[it.kind]}${it.src === 'game' ? ' (drawn in game)' : ''}: ${it.note ? it.note.trim().replace(/\s+/g, ' ') : '(no note)'}`;
    line += `\n   at ${c[0].toFixed(5)}, ${c[1].toFixed(5)} (game ${Math.round(gx)}, ${Math.round(gz)})${inGame(gx, gz) ? '' : ' OUTSIDE current game map'}`;
    if (it.kind !== 'pin') {
      const g = it.pts.map(([a, b]) => toGame(a, b));
      const xs = g.map((p) => p[0]), zs = g.map((p) => p[1]);
      line += `, about ${Math.round(Math.max(...xs) - Math.min(...xs))} x ${Math.round(Math.max(...zs) - Math.min(...zs))} m`;
      const step = Math.max(1, Math.ceil(g.length / 24));
      const pick = g.filter((_, k) => k % step === 0 || k === g.length - 1);
      line += `\n   ${it.kind === 'area' ? 'outline' : 'path'} (game x,z): ${pick.map(([x, z]) => `${Math.round(x)},${Math.round(z)}`).join(' ')}`;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; } ta.remove(); return ok;
  }
}
$('copyBtn').addEventListener('click', async () => {
  if (!items.length) return toast('Draw something first');
  toast((await copyText(summary())) ? 'Copied. Paste it into your chat with Claude.' : 'Could not copy - use Save file instead');
});
$('undoBtn').addEventListener('click', () => { if (items.length) { items.pop(); selected = null; save(); render(); } });
$('clearBtn').addEventListener('click', () => { if (items.length && confirm('Remove all drawings?')) { items = []; selected = null; save(); render(); } });
$('saveBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ app: 'fylde-tag-plan', version: 1, items }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'fylde-tag-plan.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('loadBtn').addEventListener('click', () => $('fileIn').click());
$('fileIn').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    const got = (d.items || []).filter((it) => it && KIND[it.kind] && PRI[it.pri] && Array.isArray(it.pts) && it.pts.length);
    items = items.concat(got.map((it) => ({ ...it, id: newId(), note: String(it.note || '') }))); save(); render();
    toast(`Added ${got.length} drawing${got.length === 1 ? '' : 's'} from the file`);
  } catch { toast('That file is not a planner file'); }
  e.target.value = '';
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !/TEXTAREA|INPUT/.test(document.activeElement.tagName)) { e.preventDefault(); $('undoBtn').click(); }
});

// marks drawn inside the game (another tab) appear here straight away
window.addEventListener('storage', (e) => {
  if (e.key !== STORE) return;
  try { items = JSON.parse(e.newValue || '[]'); } catch { return; }
  render();
});

render();
window.__planner = { map, get items() { return items; }, summary };
