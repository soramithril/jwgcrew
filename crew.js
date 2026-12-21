// JWG Crew time clock: the worker phone app. Plain JS, talks to Supabase only through the tc_* RPCs (see CONTRACT.md).
// Never shows pay. Hours only. Times in America/Toronto.

const TZ = 'America/Toronto';
const db = supabase.createClient(JWG.url, JWG.key, { auth: { persistSession: false, autoRefreshToken: false } });

// The phone's identity: made once, kept forever (until Barb resets the phone).
if (!localStorage.getItem('jwgcrew.device')) localStorage.setItem('jwgcrew.device', crypto.randomUUID());
const DEVICE = localStorage.getItem('jwgcrew.device');

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const ui = {
  view: 'loading', // install, loading, names, confirm, pending, revoked, home, truck, location, away, clockout, reason, done, hours, snow, timeoff, timeoff-new
  me: null, names: [], pick: null,
  busy: '', err: '',
  punch: null,     // {kind, id, pos, dist, shiftIn, truck} for the tap in progress
  reasonFor: null, // {punch, kind} waiting for a note
  reason: '', other: '',
  week: null, weekStart: null, done: null, locCode: 0,
  truckFor: 'in', truckPick: null,  // truck screen: 'in' = clock in, 'switch' = switch mid-shift
  snow: null, snowShow: 'all', snowOpen: null, snowMap: false, live: null, // snow list: {loading} | {none} | the tc_snow_list result
  to: null,        // time off form {start, end, endSet, kind, note}
};

// ---------- formatting ----------
const fTime = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const fDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });
const fDayLong = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long' });
const fYmd = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const fHm = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); // 06:55

const time = d => fTime.format(new Date(d)).replace(/\s*([AP])M$/, (m, a) => ' ' + a.toLowerCase() + 'm'); // 6:57 am
const ymd = d => fYmd.format(new Date(d));                                                                    // 2026-12-19
const dayTime = d => ymd(d) === ymd(Date.now()) ? time(d) : fDay.format(new Date(d)) + ' ' + time(d);        // Thu 10:02 pm
const hm = s => { const [h, m] = s.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
const dur = ms => { const m = Math.max(0, Math.round(ms / 60000)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const hrs = h => dur(Number(h) * 3600000);
const first = () => ui.me.crew.name.split(' ')[0];
const greet = () => { const h = Number(fHm.format(new Date()).slice(0, 2)); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const sunday = s => addDays(s, -new Date(s + 'T12:00:00Z').getUTCDay());
const monthDay = s => new Date(s + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const dayName = s => new Date(s + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
const dayRange = (a, b) => a === b ? `${dayName(a)} ${monthDay(a)}` : `${dayName(a)} ${monthDay(a)} – ${dayName(b)} ${monthDay(b)}`; // Thu Dec 24 – Sat Dec 26
const mins = (a, b = Date.now()) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));

// ---------- talking to the database ----------
async function rpc(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(/fetch|network|load failed/i.test(error.message) ? 'No connection. Try again when you have signal.' : error.message);
  return data;
}

function phoneLabel() {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : 'Phone';
  const br = /EdgA?\//.test(u) ? 'Edge' : /CriOS|Chrome\//.test(u) ? 'Chrome' : /FxiOS|Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : 'Browser';
  return `${os} · ${br}${STANDALONE ? ' (home screen)' : ''}`;
}

let pollTimer = 0;
let meSeq = 0; // bumped by anything that sets ui.me, so a slow older refresh can't undo a newer answer
async function loadMe() {
  clearTimeout(pollTimer);
  const n = ++meSeq;
  let me;
  try {
    me = await rpc('tc_me', { p_device_key: DEVICE });
  } catch (e) {
    if (ui.view === 'pending') pollTimer = setTimeout(loadMe, 10000); // keep checking through a bad patch
    ui.err = e.message; render(); return;
  }
  if (n !== meSeq) return;
  ui.me = me;
  const s = ui.me.status;
  if (s === 'none') return showNames();
  if (s === 'pending') { ui.view = 'pending'; pollTimer = setTimeout(loadMe, 10000); }
  if (s === 'revoked') ui.view = 'revoked';
  if (s === 'active' && ['loading', 'names', 'confirm', 'pending', 'revoked'].includes(ui.view)) ui.view = 'home';
  ui.err = '';
  render();
}

async function showNames() {
  clearTimeout(pollTimer);
  ui.view = 'names'; ui.pick = null; ui.err = ''; render();
  try { ui.names = await rpc('tc_names', {}); } catch (e) { ui.err = e.message; }
  render();
}

async function requestPhone() {
  ui.busy = 'Setting up…'; render();
  try {
    await rpc('tc_request_device', { p_device_key: DEVICE, p_crew_id: ui.pick.id, p_label: phoneLabel() });
    ui.busy = '';
    await loadMe();
  } catch (e) { ui.busy = ''; ui.err = e.message; render(); }
}

// ---------- punching ----------
function locate() {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no({ code: 2 });
    navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}

function metresFromShop(c) {
  const { lat, lng } = ui.me.shop, R = 6371000, r = x => x * Math.PI / 180;
  const a = Math.sin(r(c.latitude - lat) / 2) ** 2 + Math.cos(r(lat)) * Math.cos(r(c.latitude)) * Math.sin(r(c.longitude - lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---------- trucks ----------
// The pick list: Barb's visible trucks, then "No truck" last.
const truckList = () => ui.me.trucks.concat([{ id: 'none', name: 'No truck (shop / yard)' }]);
const truckName = () => ui.me.shift.truck ? ui.me.shift.truck.name : 'No truck';

function showTrucks(kind) {
  const ids = truckList().map(t => t.id);
  ui.truckFor = kind; ui.err = '';
  // Clock in: last truck pre-picked so most days it's one tap. Switch: start on the truck they're in now.
  const pre = kind === 'in' ? ui.me.last_truck : (ui.me.shift.truck ? ui.me.shift.truck.id : 'none');
  ui.truckPick = ids.includes(pre) ? pre : null;
  ui.view = 'truck'; render();
}

async function setTruck() {
  ui.err = ''; ui.busy = 'Saving…'; render();
  try {
    const me = await rpc('tc_set_truck', { p_device_key: DEVICE, p_truck: ui.truckPick });
    ++meSeq; ui.me = me;
    ui.view = 'home';
  } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

async function startPunch(kind) {
  ui.err = '';
  ui.punch = { kind, id: ui.punch && ui.punch.kind === kind ? ui.punch.id : crypto.randomUUID(), shiftIn: ui.me.shift && ui.me.shift.clock_in, truck: kind === 'clock_in' ? ui.truckPick : null };
  ui.busy = 'Finding where you are…'; render();
  try {
    ui.punch.pos = await locate();
  } catch (e) {
    ui.busy = ''; ui.locCode = e.code; ui.view = 'location'; render(); return;
  }
  ui.busy = '';
  const c = ui.punch.pos.coords, d = metresFromShop(c);
  // Same test the database uses for the outside_shop flag; here it only decides which screen to show.
  ui.punch.dist = (kind === 'clock_in' || kind === 'clock_out') && d > ui.me.shop.radius_m + Math.min(c.accuracy, 50) ? d : 0;
  if (kind === 'clock_out') { ui.view = 'clockout'; render(); return; }
  if (ui.punch.dist) { ui.view = 'away'; render(); return; }
  sendPunch();
}

async function sendPunch() {
  const p = ui.punch, c = p.pos.coords;
  ui.err = ''; ui.busy = 'Saving…'; render();
  try {
    const res = await rpc('tc_punch', {
      p_device_key: DEVICE, p_kind: p.kind, p_lat: c.latitude, p_lng: c.longitude,
      p_accuracy_m: Math.round(c.accuracy), p_client_id: p.id, p_reason: null, p_truck: p.truck,
    });
    ++meSeq; ui.busy = ''; ui.me = res.me;
    if (res.needs_reason) {
      ui.reasonFor = { punch: res.punch, kind: p.kind }; ui.reason = ''; ui.other = ''; ui.view = 'reason'; render(); return;
    }
    afterPunch(p.kind, res.punch);
  } catch (e) { ui.busy = ''; ui.err = e.message; render(); }
}

async function sendReason() {
  const text = ui.reason === 'Other' ? ui.other.trim() : ui.reason;
  ui.err = ''; ui.busy = 'Sending…'; render();
  try {
    const me = await rpc('tc_set_reason', { p_device_key: DEVICE, p_punch_id: ui.reasonFor.punch.id, p_reason: text });
    ++meSeq; ui.me = me;
    ui.busy = '';
    afterPunch(ui.reasonFor.kind, ui.reasonFor.punch);
  } catch (e) { ui.busy = ''; ui.err = e.message; render(); }
}

async function afterPunch(kind, punch) {
  ui.reasonFor = null;
  if (kind !== 'clock_out' || !ui.punch) { ui.view = 'home'; ui.punch = null; render(); return; }
  // Clocked out: show the finished shift, with hours worked out by the database.
  const shiftIn = ui.punch.shiftIn;
  ui.punch = null;
  ui.done = { in: shiftIn, out: punch.at, hours: null };
  ui.view = 'done'; render();
  try {
    const wk = await rpc('tc_my_week', { p_device_key: DEVICE, p_week_start: sunday(ymd(shiftIn)) });
    const day = wk.days.find(x => new Date(x.start).getTime() === new Date(shiftIn).getTime());
    ui.done.hours = day.hours;
  } catch (e) { ui.err = e.message; }
  render();
}

// A flagged punch from earlier that still has no note (say the app was closed on the note screen).
const missingNote = () => ui.me.punches.find(p => p.flags.includes('outside_shop') && !p.reason && p.status === 'pending');

// ---------- my hours ----------
async function showHours(start) {
  ui.view = 'hours'; ui.err = ''; ui.weekStart = start; ui.week = null; render();
  try { ui.week = await rpc('tc_my_week', { p_device_key: DEVICE, p_week_start: start }); } catch (e) { ui.err = e.message; }
  render();
}

// ---------- snow site list (snow or salt call-out) ----------
const CALLOUT = { snow: 'Snow call-out', salt: 'Salt call-out', other: 'Call-out' };
const STEPS = [['plow', 'Plow'], ['walk', 'Walks'], ['salt', 'Salt']];
const SNOW_GROUPS = [
  ['E', 'Downtown & East End', '#00732e'], ['N', 'North End', '#2563eb'], ['W', 'West End', '#9333ea'],
  ['A', 'Essa & Ardagh', '#db2777'], ['SB', 'South End · Bayview side', '#ea580c'], ['SV', 'South End · Veterans side', '#0891b2'],
];

function showSnow() {
  ui.view = 'snow'; ui.err = ''; ui.snow = { loading: true }; ui.snowOpen = null; render();
  loadSnow();
  if (ui.snowMap) loadLive();
}

async function loadSnow() {
  try {
    ui.snow = (await rpc('tc_snow_list', { p_device_key: DEVICE })) || { none: true };
    ui.err = '';
  } catch (e) { ui.err = e.message; }
  if (ui.view === 'snow') render();
}

// Tick or untick one step at a site. The server only lets you tick the step your truck does.
async function markStep(id, step, on) {
  ui.err = ''; ui.busy = 'Saving…'; render();
  try { ui.snow = await rpc('tc_snow_mark', { p_device_key: DEVICE, p_location_id: id, p_step: step, p_on: on }); } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

// ---------- live map (Snow sites tab) ----------
// Where each snow truck is now. The server notes every truck's spot every 5 minutes anyway. It asks Geotab every 30 s
// only while someone has the map open AND the trucks are out (tc_live_wanted); otherwise the map rests on the 5-minute spots.
// No Geotab login here: the phone only reads tc_live_map. Map tiles: OpenFreeMap (free, no key).
const MAPLIB = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.2/dist/maplibre-gl';
// Few colours, each with one meaning. Sites: orange = still needs you, green = done, grey = someone else's job.
// Trucks are all one dark colour (the label says who and what); yours is bright blue, like "you are here".
const C = { need: '#ea580c', done: '#1f8a4c', todo: '#9aa6a0', truck: '#1f2f3c', me: '#2563eb' };
const DONE_WORD = { plow: 'Plowed', walk: 'Walks done', salt: 'Salted' };
const YARD_PT = [44.40399, -79.69155], YARD_M = 250, STALE_MIN = 120, GONE_H = 12;
const geo = { map: null, el: null, ready: false, fitted: false, loading: null, got: 0, sel: null, undo: null };
const metres = (a, b) => {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(s));
};

function loadMapLib() {
  if (!geo.loading) geo.loading = new Promise((ok, fail) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = MAPLIB + '.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = MAPLIB + '.js'; js.onload = ok; js.onerror = () => { geo.loading = null; fail(new Error("The map didn't load. Check the signal.")); };
    document.head.appendChild(js);
  });
  return geo.loading;
}

async function showMap(on) {
  ui.snowMap = on; ui.err = ''; geo.sel = null; render();
  if (!on) return;
  try { await loadMapLib(); await loadLive(); } catch (e) { ui.err = e.message; render(); }
}

async function loadLive() {
  try { ui.live = await rpc('tc_live_map', { p_device_key: DEVICE }); geo.got = Date.now(); } catch (e) { ui.err = e.message; }
  if (ui.view === 'snow' && ui.snowMap) render();
}

// What the map knows, in one place: my steps left per site, and the trucks worth showing.
function mapData() {
  const L = ui.live, S = ui.snow && ui.snow.sites ? ui.snow : null, open = S && !S.callout.closed_at;
  const mine = open ? S.my_steps : [];
  const leftFor = s => STEPS.filter(([k]) => mine.includes(k) && s.steps[k].need && !s.steps[k].at).map(([k]) => k);
  // For a truck with a job, "done" means your step is done there; otherwise it means the site is done.
  const mineDone = s => mine.length > 0 && mine.some(k => s.steps[k].need) && mine.every(k => !s.steps[k].need || s.steps[k].at);
  const sites = (S ? S.sites : []).filter(s => L.sites[s.id]).map(s => ({ s, ll: L.sites[s.id], left: leftFor(s), mineDone: mineDone(s) }));
  const now = Date.now();
  const trucks = L.trucks.filter(t => mins(t.at, now) < GONE_H * 60 || t.id === L.my_truck)
    .map(t => ({ t, stale: mins(t.at, now) > STALE_MIN, me: t.id === L.my_truck, yard: metres([t.lat, t.lng], YARD_PT) <= YARD_M && !t.driving }));
  const me = trucks.find(x => x.me);
  return { L, S, open, mine, sites, trucks, me, leftCount: sites.filter(x => x.left.length).length };
}

// The site the card shows: the one you tapped, or else the closest one that still needs you.
function cardSite(d) {
  if (geo.sel && geo.sel.site) return d.sites.find(x => x.s.id === geo.sel.site) || null;
  if (!d.me || !d.leftCount) return null;
  let best = null;
  for (const x of d.sites) if (x.left.length) { const m = metres([d.me.t.lat, d.me.t.lng], x.ll); if (!best || m < best.m) best = { ...x, m }; }
  return best && { ...best, next: true };
}

const JOB = { plow: 'Plow', walk: 'Walks', salt: 'Salt' };
function geojson(d) {
  const f = (ll, p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [ll[1], ll[0]] }, properties: p });
  const sites = d.sites.map(x => f(x.ll, { id: x.s.id, code: x.s.code, name: x.s.name,
    state: x.left.length ? 'need' : x.mineDone || x.s.done_at ? 'done' : 'todo' }));
  const yard = d.trucks.filter(x => x.yard && !x.me);
  const trucks = d.trucks.filter(x => !x.yard || x.me).map(x => f([x.t.lat, x.t.lng], {
    id: x.t.id, me: x.me, stale: x.stale, driving: !!x.t.driving, bearing: x.t.bearing || 0,
    label: x.me ? 'You' : `${x.t.name}${x.stale ? ` · ${seenAt(x.t.at)}` : ''}` }));
  if (yard.length) trucks.push(f(YARD_PT, { id: 'yard', yard: true, label: `${yard.length} at the yard`, count: String(yard.length) }));
  return { sites: { type: 'FeatureCollection', features: sites }, trucks: { type: 'FeatureCollection', features: trucks } };
}

// A white arrow for trucks that are moving (turned by the truck's heading).
async function arrowImage() {
  const img = new Image(48, 48);
  img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><path d="M24 6 38 40 24 31 10 40Z" fill="#fff"/></svg>');
  await img.decode();
  return img;
}

async function buildLayers() {
  const m = geo.map, bold = ['Noto Sans Bold'], d = geojson(mapData());
  m.addImage('arrow', await arrowImage(), { pixelRatio: 2 });
  m.addSource('sites', { type: 'geojson', data: d.sites });
  m.addSource('trucks', { type: 'geojson', data: d.trucks });
  const z = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 15, b];
  m.addLayer({ id: 'site-sel', type: 'circle', source: 'sites', filter: ['==', ['get', 'id'], ''],
    paint: { 'circle-radius': z(18, 26), 'circle-color': C.need, 'circle-opacity': .25 } });
  m.addLayer({ id: 'site', type: 'circle', source: 'sites', paint: {
    'circle-radius': z(['match', ['get', 'state'], 'need', 8, 5], ['match', ['get', 'state'], 'need', 14, 8]),
    'circle-color': ['match', ['get', 'state'], 'need', C.need, 'done', C.done, C.todo],
    'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5 } });
  // Sites that need you: the code always (when it fits); the name too once you zoom in. Others: only zoomed in.
  m.addLayer({ id: 'site-label', type: 'symbol', source: 'sites',
    filter: ['any', ['==', ['get', 'state'], 'need'], ['>=', ['zoom'], 13.5]],
    layout: { 'text-field': ['step', ['zoom'], ['get', 'code'], 14, ['format', ['get', 'code'], {}, '\n', {}, ['get', 'name'], { 'font-scale': .85 }]],
      'text-font': bold, 'text-size': 14, 'text-anchor': 'top', 'text-offset': [0, 1.1], 'text-max-width': 12, 'text-optional': true },
    paint: { 'text-color': ['match', ['get', 'state'], 'need', '#7a2e05', 'done', '#14532d', '#3d4a43'], 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  m.addLayer({ id: 'truck-me-ring', type: 'circle', source: 'trucks', filter: ['==', ['get', 'me'], true],
    paint: { 'circle-radius': 24, 'circle-color': C.me, 'circle-opacity': .18 } });
  m.addLayer({ id: 'truck', type: 'circle', source: 'trucks', paint: {
    'circle-radius': ['case', ['==', ['get', 'me'], true], 14, ['==', ['get', 'yard'], true], 15, 11],
    'circle-color': ['case', ['==', ['get', 'me'], true], C.me, ['==', ['get', 'yard'], true], '#123d2a', C.truck],
    'circle-opacity': ['case', ['==', ['get', 'stale'], true], .4, 1],
    'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  m.addLayer({ id: 'truck-arrow', type: 'symbol', source: 'trucks', filter: ['==', ['get', 'driving'], true],
    layout: { 'icon-image': 'arrow', 'icon-size': 1, 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true } });
  m.addLayer({ id: 'yard-count', type: 'symbol', source: 'trucks', filter: ['==', ['get', 'yard'], true],
    layout: { 'text-field': ['get', 'count'], 'text-font': bold, 'text-size': 14, 'text-allow-overlap': true },
    paint: { 'text-color': '#fff' } });
  m.addLayer({ id: 'truck-label', type: 'symbol', source: 'trucks',
    layout: { 'text-field': ['get', 'label'], 'text-font': bold, 'text-size': ['case', ['==', ['get', 'me'], true], 16, 14],
      'text-anchor': 'left', 'text-offset': [1.4, 0], 'text-optional': true },
    paint: { 'text-color': ['case', ['==', ['get', 'me'], true], C.me, '#111'], 'text-halo-color': '#fff', 'text-halo-width': 2.5,
      'text-opacity': ['case', ['==', ['get', 'stale'], true], .6, 1] } });
  // Fat-finger taps: anything within 24 px counts.
  m.on('click', e => {
    const p = e.point, hit = m.queryRenderedFeatures([[p.x - 24, p.y - 24], [p.x + 24, p.y + 24]], { layers: ['truck', 'site'] });
    // The dot nearest the finger wins (crowded spots have many within reach).
    const far = f => { const q = m.project(f.geometry.coordinates); return Math.hypot(q.x - p.x, q.y - p.y); };
    const best = hit.sort((a, b) => far(a) - far(b))[0];
    geo.sel = !best ? null : best.layer.id === 'site' ? { site: best.properties.id } : best.properties.id === 'yard' ? { yard: true } : { truck: best.properties.id };
    render();
  });
  geo.ready = true;
}

// The map lives in one element that is moved into each fresh render, so it never reloads.
function placeMap() {
  const slot = document.getElementById('map-slot');
  if (!slot || !window.maplibregl || !ui.live) return;
  if (!geo.el) {
    geo.el = document.createElement('div'); geo.el.className = 'map';
    slot.appendChild(geo.el);
    geo.map = new maplibregl.Map({ container: geo.el, style: 'https://tiles.openfreemap.org/styles/positron', center: [YARD_PT[1], YARD_PT[0]], zoom: 11, attributionControl: { compact: true } });
    geo.map.dragRotate.disable(); geo.map.touchZoomRotate.disableRotation(); geo.map.keyboard.disableRotation();
    geo.map.once('load', async () => {
      geo.el.querySelector('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show'); // credits behind the (i)
      await buildLayers(); drawMap();
    });
  } else { slot.appendChild(geo.el); geo.map.resize(); drawMap(); }
}

function drawMap() {
  if (!geo.ready) return;
  const d = mapData(), g = geojson(d), card = cardSite(d);
  geo.map.getSource('sites').setData(g.sites);
  geo.map.getSource('trucks').setData(g.trucks);
  geo.map.setFilter('site-sel', ['==', ['get', 'id'], card ? card.s.id : '']);
  if (!geo.fitted) { geo.fitted = true; fitMap(d, true); }
}

// Show what matters: you and the sites still left for you; if none, every site and truck out working.
function fitMap(d, first) {
  const pts = d.sites.filter(x => x.left.length).map(x => x.ll);
  if (d.me) pts.push([d.me.t.lat, d.me.t.lng]);
  if (pts.length < 2) d.sites.forEach(x => pts.push(x.ll));
  d.trucks.filter(x => !x.stale && !x.yard).forEach(x => pts.push([x.t.lat, x.t.lng]));
  if (!pts.length) pts.push(YARD_PT);
  const lats = pts.map(p => p[0]), lngs = pts.map(p => p[1]);
  geo.map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
    { padding: { top: 70, bottom: 40, left: 40, right: 40 }, maxZoom: 15, duration: first ? 0 : 600 });
}

const fShort = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric' });
const seenAt = d => Date.now() - new Date(d) < 6 * 864e5 ? dayTime(d) : fShort.format(new Date(d)); // Thu 11:18 am, or Oct 22
const directions = ll => `https://www.google.com/maps/dir/?api=1&destination=${ll[0]},${ll[1]}&travelmode=driving`;

const mapToggle = () => `<div class="seg"><button class="${ui.snowMap ? '' : 'on'}" data-act="snow-map" data-v="">List</button><button class="${ui.snowMap ? 'on' : ''}" data-act="snow-map" data-v="1">Map</button></div>`;

// The card at the bottom: one thing at a time, in big type, with big buttons.
function mapCard(d) {
  if (ui.err) return `<div class="mc bad" role="alert">${esc(ui.err)}</div>`;
  const calm = geo.undo && Date.now() - geo.undo.at < 2500; // just ticked one: the next card's button waits a moment, so a double tap can't tick it
  const sel = geo.sel || {};
  if (sel.truck || sel.yard) {
    const t = sel.truck && d.L.trucks.find(x => x.id === sel.truck);
    const yard = sel.yard ? d.trucks.filter(x => x.yard && !x.me).map(x => x.t.name) : null;
    return `<div class="mc"><button class="mc-x" data-act="map-close" aria-label="Close">Close</button>${yard
      ? `<div class="mc-kick">At the yard</div><div class="mc-name">${yard.length} trucks parked</div><p class="mc-line">${esc(yard.join(', '))}</p>`
      : `<div class="mc-kick">${JOB[t.does]} truck</div><div class="mc-name">${esc(t.name)}</div>
        <p class="mc-line">${t.driving ? `Driving, ${Math.round(t.speed)} km/h` : 'Parked'} · GPS ${mins(t.at) < 2 ? 'just now' : seenAt(t.at)}</p>`}</div>`;
  }
  const c = cardSite(d);
  if (c) {
    const s = c.s, dist = d.me ? km(metres([d.me.t.lat, d.me.t.lng], c.ll)) : '';
    const status = STEPS.filter(([k]) => s.steps[k].need).map(([k, n]) => `<span class="${s.steps[k].at ? 'y' : ''}">${n}: <b>${s.steps[k].at ? time(s.steps[k].at) : 'not yet'}</b></span>`).join('');
    const doneBtns = c.left.map(k => `<button class="btn mc-done" data-act="map-done" data-id="${esc(s.id)}" data-step="${k}"${calm ? ' disabled' : ''}>${DONE_WORD[k]}</button>`).join('');
    return `<div class="mc">${c.next ? '' : '<button class="mc-x" data-act="map-close" aria-label="Close">Close</button>'}
      <div class="mc-kick">${c.next ? 'Next for you' : c.left.length ? 'Needs you' : s.done_at ? 'Done' : 'Site'}${dist ? ` · ${dist} away` : ''}</div>
      <div class="mc-name"><span class="mc-code">${esc(s.code)}</span>${esc(s.name)}</div>
      <div class="mc-steps">${status}</div>
      <div class="mc-btns"><a class="btn ghost mc-go" href="${directions(c.ll)}" target="_blank" rel="noopener">Directions</a>${doneBtns}</div></div>`;
  }
  const msg = !d.S ? 'No snow run right now. The map shows where the trucks are.'
    : !d.open ? 'This run is over. Tap a site to see when it was done.'
    : d.mine.length && !d.leftCount ? 'Nothing left for you. Every site has your step done.'
    : d.mine.length ? 'Tap an orange site to see it and get directions.'
    : 'Tap a site or a truck to see it.';
  return `<div class="mc"><p class="mc-line">${msg}</p></div>`;
}

// Map mode: the map fills the screen. A plain line on top says how much is left; the card at the bottom says what to do.
function mapView() {
  const L = ui.live;
  if (!L) return `<div class="map-top"><b>Map</b>${mapToggle()}</div><div class="mapwrap"><div id="map-slot" class="map-slot"><p class="muted">Loading the map…</p></div></div>`;
  const d = mapData();
  const head = !d.S ? 'Snow map' : !d.open ? 'Last run' : d.mine.length ? (d.leftCount ? `${d.leftCount} left for you` : 'All done for you')
    : `${d.S.sites.filter(s => s.done_at).length} of ${d.S.sites.length} done`;
  const live = L.live ? '<span class="mp-live">Live</span>' : `<span class="mp-rest">Updated ${time(L.synced_at)}</span>`;
  return `<div class="map-top"><b>${head}</b>${mapToggle()}</div>
    <div class="mapwrap">
      <div id="map-slot" class="map-slot"></div>
      <div class="mp-state">${live}</div>
      ${geo.undo && Date.now() < geo.undo.until ? `<div class="mc-undo"><span>${esc(geo.undo.code)} marked ${DONE_WORD[geo.undo.step].toLowerCase()}.</span><button data-act="map-undo">Undo</button></div>` : ''}
      <div class="mp-btns">${d.me ? '<button data-act="map-me">My truck</button>' : ''}<button data-act="map-all">Show all</button></div>
    </div>
    ${mapCard(d)}`;
}

// ---------- time off ----------
function newTimeoff() {
  const today = ymd(Date.now());
  ui.to = { start: today, end: today, endSet: false, kind: null, note: '' };
  ui.err = ''; ui.view = 'timeoff-new'; render();
}
const toReady = () => ui.to.start && ui.to.end && ui.to.end >= ui.to.start && ui.to.kind;

async function sendTimeoff() {
  const t = ui.to;
  ui.err = ''; ui.busy = 'Sending to Barb…'; render();
  try {
    ui.me = await rpc('tc_timeoff_request', { p_device_key: DEVICE, p_start: t.start, p_end: t.end, p_kind: t.kind, p_note: t.note.trim() || null });
    ui.view = 'timeoff';
  } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

async function cancelTimeoff(id) {
  if (!confirm('Cancel this time off request?')) return;
  ui.err = ''; ui.busy = 'Cancelling…'; render();
  try { ui.me = await rpc('tc_timeoff_cancel', { p_device_key: DEVICE, p_id: id }); } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

// ---------- reminders (web push) ----------
// Asked with a button, never on load. On iPhone this only works from the Home Screen app, which the app already requires.
const PUSH = 'PushManager' in window && 'Notification' in window;
// Android: the app works in Chrome as it is, and the Home Screen icon shares this phone's setup. Chrome offers its own Install box when it can.
let installAsk = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installAsk = e; render(); });
addEventListener('appinstalled', () => { installAsk = null; localStorage.setItem('jwgcrew.installed', '1'); render(); });
const installCard = () => {
  if (IOS || STANDALONE || localStorage.getItem('jwgcrew.installed')) return '';
  return `<div class="card"><h3>Put JWG Crew on your Home Screen</h3>${installAsk
    ? `<p class="muted" style="margin:0 0 10px">One tap, then it opens like an app.</p>${btn('install', 'Add to Home Screen', 'sm')}`
    : demo('android')}</div>`;
};
const urlBase64ToUint8Array = s => Uint8Array.from(atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function turnOnPush() {
  ui.err = ''; ui.busy = 'Turning on reminders…'; render();
  try {
    if (await Notification.requestPermission() === 'granted') {
      const reg = await Promise.race([navigator.serviceWorker.ready,
        new Promise((_, no) => setTimeout(() => no(new Error("This phone couldn't turn on reminders. Try again later.")), 5000))]);
      const sub = (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(ui.me.push_key) }).catch(() => {
        throw new Error("This phone couldn't turn on reminders. Try again later.");
      })).toJSON();
      await rpc('tc_push_subscribe', { p_device_key: DEVICE, p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth: sub.keys.auth });
      localStorage.setItem('jwgcrew.push', 'on');
    }
  } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

// ---------- screens ----------
const fel = (name, cls = '') => `<img class="fel ${cls}" src="fellows/${name}.webp" alt="">`;
const hero = (name, tone, kick, title, sub = '') =>
  `<div class="hero ${tone}"><div class="htxt">${kick ? `<div class="kick">${kick}</div>` : ''}<h2>${title}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${fel(name)}</div>`;
const timerHero = (name, tone, kick, ms, sub) =>
  `<div class="hero ${tone}"><div class="htxt"><div class="kick">${kick}</div><div class="timer">${dur(ms)}</div><div class="sub">${sub}</div></div>${fel(name)}</div>`;
// A little phone that plays the Home Screen steps on a loop: 4 scenes, 3 s each, a finger shows where to tap.
const demo = (os) => {
  const icon = '<img class="d-ic" src="icons/icon-192.png" alt="">';
  const page = (bar) => `<div class="d-page">${bar}<div class="d-hero"></div><div class="d-ln"></div><div class="d-ln d-short"></div><div class="d-ln"></div></div>`;
  const home = `<div class="d-home">${'<i></i>'.repeat(5)}<span class="d-app">${icon}<em>JWG Crew</em></span>${'<i></i>'.repeat(2)}</div>`;
  const S = os === 'ios' ? [
    ['1. Tap Share', 'On newer iPhones tap ⋯ first, then Share.', page('') + '<div class="d-sbar"><b>‹</b><b>›</b><b class="d-hit">⬆︎</b><b>▢</b><b>⧉</b></div>', 'f-share'],
    ['2. Tap Add to Home Screen', 'Scroll down the list if you need to.', page('') + '<div class="d-sheet"><div>Copy</div><div>Add to Reading List</div><div class="d-hit">Add to Home Screen ⊞</div><div>Find on Page</div></div>', 'f-row'],
    ['3. Tap Add', '', `<div class="d-add"><div class="d-top"><span>Cancel</span><b class="d-hit">Add</b></div><div class="d-add-in">${icon}<span>JWG Crew</span></div></div>`, 'f-add'],
    ['4. Open JWG Crew', 'From your Home Screen, every time.', home, 'f-app'],
  ] : [
    ['1. Tap ⋮', 'Top right corner of Chrome.', page('<div class="d-cbar"><span>jwgcrew.app</span><b class="d-hit">⋮</b></div>'), 'f-dots'],
    ['2. Tap Add to Home screen', 'Some phones say Install app.', page('<div class="d-cbar"><span>jwgcrew.app</span><b>⋮</b></div>') + '<div class="d-menu"><div>New tab</div><div>History</div><div>Downloads</div><div class="d-hit">Add to Home screen</div><div>Settings</div></div>', 'f-menu'],
    ['3. Tap Install', '', page('') + `<div class="d-dlg">${icon}<b>Install app?</b><span>JWG Crew</span><div><em>Cancel</em><em class="d-hit">Install</em></div></div>`, 'f-inst'],
    ['4. Open JWG Crew', 'From your Home Screen, every time.', home, 'f-app'],
  ];
  return `<div class="demo" aria-label="How to put JWG Crew on your Home Screen">${S.map(([t, sub, body, f], i) =>
    `<div class="d-scene" style="animation-delay:${i * 3}s"><div class="d-phone">${body}<span class="d-finger ${f}" style="animation-delay:${i * 3}s"></span></div><div class="d-cap"><b>${t}</b>${sub ? `<span>${sub}</span>` : ''}</div></div>`).join('')}</div>`;
};
const row = (k, v) => `<div class="row"><span>${k}</span><b>${v}</b></div>`;
const btn = (act, label, cls = '', dis = false) => `<button class="btn ${cls}" data-act="${act}"${dis ? ' disabled' : ''}>${label}</button>`;
const ICON = {
  clock: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>',
  cal: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg>',
  snow: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5"></path></svg>',
  sun: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>',
};
const tab = (on, id, icon, label) => `<button class="tab ${on === id ? 'on' : ''}" data-act="tab-${id}">${icon}${label}</button>`;
const tabs = on => `<nav class="tabs" aria-label="App sections">${tab(on, 'clock', ICON.clock, 'Clock')}${tab(on, 'snow', ICON.snow, 'Snow sites')}${
  tab(on, 'hours', ICON.cal, 'My hours')}${tab(on, 'timeoff', ICON.sun, 'Time off')}</nav>`;
const shiftText = t => t ? (t.end ? `${hm(t.start)} – ${hm(t.end)}` : hm(t.start)) : 'Not on the schedule';
const KIND = { clock_in: 'Clocked in', clock_out: 'Clocked out', break_start: 'Break started', break_end: 'Break ended' };
const punchText = p => p.kind === 'truck'
  ? `Switched to ${p.truck === 'No truck' ? 'no truck' : esc(p.truck)} at ${dayTime(p.at)}`
  : `${KIND[p.kind]} ${dayTime(p.at)}${p.kind === 'clock_in' && p.truck ? ` · ${esc(p.truck)}` : ''}`;

const calloutCard = () => {
  const c = ui.me.callout;
  return c ? `<div class="card good"><h3>${CALLOUT[c.kind]} · come in for ${dayTime(c.starts_at)}</h3>${c.note ? `<p>${esc(c.note)}</p>` : ''}</div>` : '';
};
// One-time "Get reminders" card. Gone once it's on; if the phone said no, one line on how to turn it on.
const pushCard = () => {
  if (!PUSH) return '';
  const p = Notification.permission;
  if (p === 'denied') return `<p class="muted">Reminders are off on this phone. To turn them on: ${IOS
    ? '<b>Settings</b>, <b>Notifications</b>, <b>JWG Crew</b>, then <b>Allow Notifications</b>.'
    : `in Chrome tap <b>⋮</b>, <b>Settings</b>, <b>Site settings</b>, <b>Notifications</b>, and allow <b>${esc(location.host)}</b>.`}</p>`;
  if (p === 'granted' && localStorage.getItem('jwgcrew.push') === 'on') return '';
  return `<div class="card"><h3>Get reminders on this phone</h3><p class="muted" style="margin:0 0 10px">Like "Still on the clock?", call-outs, and Barb's answer on time off.</p>${btn('push', 'Turn on reminders', 'sm')}</div>`;
};

const SCREENS = {
  loading: () => `<div class="sp"></div>${ui.err ? '' : '<p class="muted ctr">Loading…</p>'}${SP()}${ui.err ? btn('reload', 'Try again') : ''}`,

  install: () => hero('envelope-wave', 'green', 'One time only', 'Put JWG Crew on your Home Screen', 'On iPhone the time clock runs from your Home Screen, like an app.') + `
    <div class="card">${demo('ios')}</div>
    <p class="muted">Set the phone up from the Home Screen app, not here. Safari and the Home Screen app don't share what they know.</p>
    ${SP()}`,

  names: () => hero('shop', 'green', 'Welcome', 'Who are you?', 'Set up this phone once. After that you just open the app. No password to forget.') + `
    <div class="names">${ui.names.map((n, i) => `<button class="who" data-act="pick" data-i="${i}"><span class="av">${esc(n.name[0])}</span><b>${esc(n.name)}</b></button>`).join('')}</div>
    ${SP()}${ui.err ? btn('names', 'Try again') : ''}`,

  confirm: () => hero('shop', 'green', 'Welcome', `Hi ${esc(ui.pick.name.split(' ')[0])}!`, 'Set up this phone once. After that you just open the app. No password to forget.') + `
    <div class="card">${row('This phone belongs to', esc(ui.pick.name))}</div>
    <p class="muted">From now on this phone clocks in as you, and only you. Only tap yes if this is your name.</p>
    ${SP()}
    ${btn('names', 'Pick a different name', 'ghost sm')}
    ${btn('request', "Yes, that's me")}`,

  pending: () => hero('computer', 'slate', `Hi ${esc(first())}`, 'Waiting for Barb to OK this phone', 'You already have a phone set up, so Barb OKs a new one. This page checks every 10 seconds.') + `
    <div class="card">${row('This phone belongs to', esc(ui.me.crew.name))}${row('Status', '<span class="pill p-org">Waiting for Barb</span>')}</div>
    <p class="muted">Once Barb OKs it, this phone is yours. No password to forget. You can close the app and come back later.</p>
    ${SP()}
    <button class="link" data-act="names">Not you? Pick your name again</button>`,

  revoked: () => hero('yard-gate', 'orange', 'Hold on', 'This phone is turned off', 'Barb turned off clocking in from this phone.') + `
    <p class="muted">If that's a mistake, set it up again and ask Barb to OK it.</p>
    ${SP()}
    ${btn('names', 'Set up this phone again')}`,

  home: () => {
    const me = ui.me, now = Date.now(), note = missingNote();
    const noteCard = note ? `<div class="card warn"><h3>Barb needs a quick note</h3><p class="muted" style="margin:0 0 10px">About your ${note.kind === 'clock_in' ? 'clock-in' : 'clock-out'} at ${dayTime(note.at)}, away from the shop.</p>${btn('note', 'Add a note', 'org sm')}</div>` : '';
    const punches = me.punches.length ? `<div class="card"><h3>Your punches</h3>${me.punches.map(p => `<div class="row"><span>${punchText(p)}</span>${
      p.status === 'pending' ? '<span class="pill p-org">Barb checks</span>' : p.status === 'rejected' ? '<span class="pill p-bad">Not counted</span>' : '<span class="pill p-ok">OK</span>'}</div>`).join('')}</div>` : '';

    if (me.state === 'on') {
      const since = new Date(me.shift.clock_in);
      return timerHero('wheel', 'green', `On the clock since ${dayTime(since)}`, now - since - me.shift.break_min * 60000, 'Lunch is paid') + noteCard + `
        <div class="card">${row("Today's shift", shiftText(me.today))}
          <div class="row"><span>Truck</span><span class="rt"><b>${esc(truckName())}</b><button class="link in" data-act="switch-truck">Switch truck</button></span></div>
          ${row('This week so far', hrs(me.week_hours))}
          ${me.shift.truck_back ? `<p class="muted">Truck back in the yard at ${dayTime(me.shift.truck_back)}</p>` : ''}</div>
        ${installCard()}${pushCard()}${punches}${SP()}
        <button class="link" data-act="break_start">Unpaid break (slow day only)</button>
        ${btn('clock_out', 'Clock out', 'red')}` + tabs('clock');
    }
    if (me.state === 'break') {
      const b = new Date(me.punches.find(p => p.kind === 'break_start').at);
      return timerHero('gauge', 'orange', 'Unpaid break', now - b, `Since ${time(b)}`) + noteCard + `
        <div class="card"><p>Lunch is paid, so most days you never tap this. It's only for a slow day when Barb says to take an unpaid break.</p></div>
        ${SP()}
        ${btn('break_end', 'End break, back to work')}
        ${btn('clock_out', 'Clock out', 'red')}` + tabs('clock');
    }
    const t = me.today, opens = t && new Date(t.opens_at);
    if (t && now < opens && !me.callout) { // a call-out opens the clock, so no early stop then
      const [h, m] = t.start.split(':').map(Number), [oh, om] = fHm.format(opens).split(':').map(Number);
      const early = ((h * 60 + m) - (oh * 60 + om) + 1440) % 1440; // a midnight start opens the evening before
      return hero('gauge', 'slate', `${greet()}, ${esc(first())}`, `Opens at ${time(opens)}`, `Your shift starts at ${hm(t.start)}.`) + noteCard + `
        <div class="card">${row("Today's shift", shiftText(t))}${row('This week so far', hrs(me.week_hours))}</div>
        ${installCard()}${pushCard()}${SP()}
        ${btn('', `Opens at ${time(opens)}`, 'off', true)}
        <p class="muted ctr">You can clock in ${early} minutes before your start.</p>` + tabs('clock');
    }
    const c = me.callout, look = c && c.kind === 'snow' ? 'snowball' : c && c.kind === 'salt' ? 'salt' : 'shop';
    return hero(look, 'green', `${greet()}, ${esc(first())}`, 'Ready when you are', t || c ? '' : "You're not on the schedule today. You can still clock in.") + noteCard + calloutCard() + `
      <div class="card">${row("Today's shift", shiftText(t))}${row('This week so far', hrs(me.week_hours))}</div>
      ${installCard()}${pushCard()}${punches}${SP()}
      ${btn('clock_in', 'Clock in')}
      <p class="muted ctr">Clock-in only counts at the shop.</p>` + tabs('clock');
  },

  truck: () => {
    const sw = ui.truckFor === 'switch';
    return hero('jwg-truck', 'green', sw ? 'Switch truck' : 'Clock in', sw ? 'Which truck now?' : 'Which truck today?',
      sw ? `Now: ${esc(truckName())}` : "Pick the truck you're in.") + `
      <div class="names">${truckList().map(t => `<button class="who ${ui.truckPick === t.id ? 'on' : ''}" data-act="truck-pick" data-id="${esc(t.id)}"><b>${esc(t.name)}</b>${
        ui.truckPick === t.id ? '<span class="sp"></span><span class="tick">✓</span>' : ''}</button>`).join('')}</div>
      ${SP()}
      <div class="dock">${btn('home', 'Cancel', 'ghost sm')}${sw
        ? btn('truck-switch', 'Switch truck', '', !ui.truckPick || ui.truckPick === (ui.me.shift.truck ? ui.me.shift.truck.id : 'none'))
        : btn('truck-go', 'Clock in', '', !ui.truckPick)}</div>`;
  },

  location: () => {
    const denied = ui.locCode === 1;
    const steps = !denied
      ? '<p>Your phone couldn\'t find where you are. Make sure Location is on, step outside or near a window, and try again.</p>'
      : IOS
        ? `<ol class="steps"><li>Open <b>Settings</b>, then <b>Privacy &amp; Security</b>, then <b>Location Services</b>. Make sure it's on.</li>
           <li>In that list, tap <b>Safari Websites</b> and pick <b>While Using the App</b>.</li>
           <li>Come back here and tap <b>Try again</b>. If it asks, tap <b>Allow</b>.</li></ol>`
        : `<ol class="steps"><li>Swipe down from the top of the screen and turn <b>Location</b> on.</li>
           <li>In Chrome, tap <b>⋮</b>, then <b>Settings</b>, <b>Site settings</b>, <b>Location</b>, and allow <b>${esc(location.host)}</b>.</li>
           <li>Come back here and tap <b>Try again</b>. If it asks, tap <b>Allow</b>.</li></ol>`;
    return hero('pin', 'orange', 'Hold on', denied ? 'Location is off' : "Can't find you", 'A punch needs your location, so Barb can see it was at the shop.') + `
      <div class="card">${steps}</div>
      <p class="muted">Nothing was saved. Your clock hasn't changed.</p>
      ${SP()}
      ${btn('home', 'Cancel', 'ghost sm')}
      ${btn('retry', 'Try again')}`;
  },

  away: () => hero('pin', 'orange', 'Hold on', "You're not at the shop", 'Clock-in only counts at the shop.') + `
    <span class="where"><i class="dot do"></i>About ${km(ui.punch.dist)} from the shop</span>
    <p class="muted">You can still clock in here. Barb sees where you were and decides.</p>
    ${SP()}
    ${btn('home', 'Cancel', 'ghost sm')}
    ${btn('send', 'Clock in anyway', 'org')}`,

  clockout: () => {
    const me = ui.me, since = new Date(me.shift.clock_in);
    const so = `${dur(Date.now() - since - me.shift.break_min * 60000)} so far.`;
    const top = ui.punch.dist
      ? hero('pin', 'orange', 'Hold on', "You're not at the shop", 'Clock-out only counts at the shop.') +
        `<span class="where"><i class="dot do"></i>About ${km(ui.punch.dist)} from the shop</span>
         <p class="muted">You can still clock out here. Barb sees where you were and decides.</p>`
      : hero('bay-door', 'green', `On the clock since ${dayTime(since)}`, 'Clock out?', so) +
        '<span class="where"><i class="dot"></i>At the shop</span>';
    return top + `
      <div class="card">${row('Clocked in', dayTime(since))}${row('Lunch', 'paid')}${me.state === 'break' ? row('Break', 'ends now') : ''}</div>
      ${SP()}
      ${btn('home', 'Cancel', 'ghost sm')}
      ${btn('send', ui.punch.dist ? 'Clock out anyway' : 'Yes, clock me out', ui.punch.dist ? 'org' : 'red')}`;
  },

  reason: () => hero('envelope-list', 'slate', 'Quick note for Barb', 'What happened?', 'One tap. Barb sees it next to the punch.') + `
    <div class="chips">${['At a job site', 'At the dump', "Barb OK'd it", 'Other'].map(r =>
      `<button class="chip ${ui.reason === r ? 'on' : ''}" data-act="reason" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
    ${ui.reason === 'Other' ? `<textarea id="other" maxlength="300" placeholder="Tell Barb what happened">${esc(ui.other)}</textarea>` : ''}
    ${SP()}
    ${btn('home', 'Later', 'ghost sm')}
    ${btn('send-reason', 'Send', '', !reasonReady())}`,

  done: () => {
    const d = ui.done;
    return `<div class="hero green" style="min-height:200px"><div class="htxt"><div class="kick">Nice work, ${esc(first())}</div><h2>Done for today</h2>
      <div class="sub">${d.hours == null ? '&nbsp;' : hrs(d.hours) + ' on the clock'}</div></div>${fel('clock-checks-watch', 'big')}</div>
      <div class="card">${row('Clocked in', fDay.format(new Date(d.in)) + ' ' + time(d.in))}${row('Lunch', 'paid')}${row('Clocked out', fDay.format(new Date(d.out)) + ' ' + time(d.out))}
        ${row('Counts on', fDayLong.format(new Date(d.in)))}${row('This shift', d.hours == null ? '…' : hrs(d.hours))}</div>
      <p class="muted">If anything was off, Barb fixes it and you'll see why here.</p>
      ${SP()}` + tabs('clock');
  },

  hours: () => {
    const w = ui.week, start = ui.weekStart, thisWeek = sunday(ymd(Date.now()));
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i)).map(date => {
      const shifts = w ? w.days.filter(x => x.date === date) : [];
      const label = new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
      const pills = (shifts.some(x => !x.end) ? ' <span class="pill p-ok">on now</span>' : '') +
        (shifts.some(x => x.end && ymd(x.end) !== date) ? ' <span class="pill p-g">overnight</span>' : '');
      const total = shifts.reduce((a, x) => a + Number(x.hours), 0);
      return `<div class="row"><span>${label} ${monthDay(date)}${pills}</span>${shifts.length ? `<b>${hrs(total)}</b>` : '<span class="muted">—</span>'}</div>`;
    }).join('');
    return hero('sticker', 'green', `Week of ${monthDay(start)}`, w ? hrs(w.total_hours) : '…', 'Hours only. Barb checks them before payroll.') + `
      <div class="card">${days}</div>
      <div class="wk">${btn('prev-week', '‹ Last week', 'ghost sm')}${btn('next-week', 'Next week ›', 'ghost sm', start >= thisWeek)}</div>
      ${SP()}` + tabs('hours');
  },

  // Three steps per site: Plow (tractors), Walks (sidewalk pickups), Salt (salt trucks). GPS ticks them; you can tick your own step.
  snow: () => {
    const L = ui.snow;
    if (L.loading) return hero('snowball', 'sky', 'Snow sites', 'Loading…') + SP() + tabs('snow');
    if (L.none && ui.snowMap) return mapView() + tabs('snow');
    if (L.none) return hero('snowball', 'sky', 'Snow sites', 'No snow run yet', 'The list starts by itself when a salt truck leaves the yard at night, or when Barb calls you in.') +
      mapToggle() + SP() + tabs('snow');
    const ended = !!L.callout.closed_at, saltRun = L.callout.kind === 'salt', sites = L.sites, mine = ended ? [] : L.my_steps;
    const done = sites.filter(s => s.done_at).length, allDone = sites.length > 0 && done === sites.length;
    const left = s => STEPS.some(([k]) => mine.includes(k) && s.steps[k].need && !s.steps[k].at);
    const ready = s => s.steps.salt.need && !s.steps.salt.at && (!s.steps.plow.need || s.steps.plow.at);
    const show = { all: () => true, mine: left, ready, done: s => s.done_at }[ui.snowShow] || (() => true);
    const bars = STEPS.map(([k, name]) => {
      const need = sites.filter(s => s.steps[k].need), n = need.filter(s => s.steps[k].at).length;
      return `<div class="sn-sum"><span>${name}</span><b><i class="st-${k}" style="width:${need.length ? (n / need.length * 100).toFixed(1) : 0}%"></i></b><span>${n} of ${need.length}</span></div>`;
    }).join('');
    const chip = (v, label) => `<button class="chip ${ui.snowShow === v ? 'on' : ''}" data-act="snow-show" data-v="${v}">${label}</button>`;
    const groups = SNOW_GROUPS.map(([g, name, color]) => {
      const gs = sites.filter(s => s.group === g);
      const rows = gs.filter(show).map(s => {
        const cells = STEPS.map(([k, label]) => {
          const st = s.steps[k], can = mine.includes(k) && st.need, m = st.mark;
          const val = !st.need ? 'Not needed' : st.at ? time(st.at) : can ? 'Tap if done' : 'Not yet';
          const cls = `sn-step st-${k} ${!st.need ? 'na' : st.at ? 'yes' : can ? 'can' : ''}`;
          const inner = `<span>${label}</span><b>${val}</b>`;
          // Your own tick can be undone; GPS ticks and other people's ticks can't.
          if (can && (!st.at || (m && m.mine))) return `<button class="${cls}" data-act="mark" data-id="${esc(s.id)}" data-step="${k}" data-on="${st.at ? '' : '1'}">${inner}</button>`;
          return `<div class="${cls}">${inner}</div>`;
        }).join('');
        const p = s.steps.plow.at, sa = s.steps.salt.at;
        const note = s.now ? `<span class="sn-st sn-now"><i></i>${esc(s.now[0].truck)} here now</span>`
          : p && sa && sa < p ? '<span class="sn-st sn-past">Salted before plow</span>' : '';
        const detail = ui.snowOpen !== s.id ? '' : `<div class="sn-detail">${(s.visits || []).map(v => {
          const m = v.open ? mins(v.arrive) : v.min;
          return `<div><b>${esc(v.truck)}</b> · ${time(v.arrive)}${v.open ? ', still there' : `–${time(v.depart)}`} · ${m < 1 ? `${Math.round(m * 60)} sec` : `${Math.round(m)} min`}${
            v.counts || v.open ? '' : ' <span class="muted">(too short to count)</span>'}</div>`;
        }).join('')}${STEPS.filter(([k]) => s.steps[k].mark).map(([k, label]) => `<div><b>${label}</b> · ticked by ${esc(s.steps[k].mark.by)} at ${time(s.steps[k].mark.at)}</div>`).join('')}${
          !s.visits && !STEPS.some(([k]) => s.steps[k].mark) ? '<div class="muted">No truck has stopped here yet.</div>' : ''}</div>`;
        return `<div class="sn-site ${s.done_at ? 'ok' : ''} ${s.now ? 'now' : ''}"><button class="sn-head" data-act="snow-open" data-id="${esc(s.id)}"><span class="sn-code" style="background:${color}">${esc(s.code)}</span><span class="sn-name">${esc(s.name)}</span>${note}</button><div class="sn-steps">${cells}</div>${detail}</div>`;
      }).join('');
      return rows ? `<div class="sn-group"><div class="sn-gh"><span class="sn-dot" style="background:${color}"></span>${esc(name)}<span class="muted">${gs.filter(s => s.done_at).length} of ${gs.length}</span></div>${rows}</div>` : '';
    }).join('');
    const can = mine.map(k => STEPS.find(x => x[0] === k)[1]).join(' and ');
    const who = ended ? 'This run is over. A new one starts by itself when a salt truck leaves the yard.'
      : allDone ? 'Every site is done.'
      : can ? `You're in ${esc(L.my_truck)}. You can tick ${can}.` : 'Ticks itself from the trucks. Clock in with your truck to tick your own step.';
    const head = `<div class="hero sky"><div class="htxt"><div class="kick">${ended ? `Last ${L.callout.kind} run · ${dayTime(L.callout.starts_at)} to ${time(L.callout.closed_at)}` : `${CALLOUT[L.callout.kind]} · since ${dayTime(L.callout.starts_at)}`}</div><h2>${done} of ${sites.length} ${saltRun ? 'salted' : 'done'}</h2>
        <div class="sub">${who}</div></div>${fel(allDone ? 'sticker' : saltRun ? 'salt' : 'snowball')}</div>`;
    if (ui.snowMap) return mapView() + tabs('snow');
    return head + `${mapToggle()}
      <div class="card sn-sums">${bars}</div>
      <div class="chips">${chip('all', 'All')}${mine.length ? chip('mine', `Left for me (${sites.filter(left).length})`) : ''}${chip('ready', `Ready to salt (${sites.filter(ready).length})`)}${chip('done', `Done (${done})`)}</div>
      ${groups || '<div class="card good ctr">Nothing here.</div>'}
      <p class="muted ctr">Tap a site name to see which trucks were there.${L.synced_at ? `<br>Trucks checked at ${time(L.synced_at)}.` : ''}</p>
      ${SP()}` + tabs('snow');
  },

  timeoff: () => {
    const STATUS = { pending: '<span class="pill p-org">Waiting for Barb</span>', approved: "<span class=\"pill p-ok\">OK'd</span>", denied: "<span class=\"pill p-bad\">Not OK'd</span>" };
    const list = ui.me.timeoff.map(t => `<div class="to"><div class="row"><span><b>${dayRange(t.start, t.end)}</b> · ${esc(t.kind_label)}</span>${STATUS[t.status]}</div>${
      t.note ? `<p class="muted">${esc(t.note)}</p>` : ''}${t.decision_note ? `<p class="muted">Barb: ${esc(t.decision_note)}</p>` : ''}${
      t.status === 'pending' ? `<button class="link in" data-act="to-cancel" data-id="${esc(t.id)}">Cancel this request</button>` : ''}</div>`).join('');
    return hero('yard-gate', 'green', 'Time off', 'Need a day off?', "Ask here. Barb says OK or not. OK'd days go on the schedule.") + `
      ${list ? `<div class="card"><h3>Your requests</h3>${list}</div>` : '<p class="muted">No requests yet.</p>'}
      ${SP()}
      ${btn('to-new', 'Ask for time off')}` + tabs('timeoff');
  },

  'timeoff-new': () => {
    const t = ui.to;
    return hero('envelope-list', 'slate', 'Time off', 'Ask for time off', 'Barb gets it right away.') + `
      <div class="card">
        <label class="fl">First day<input type="date" id="to-start" value="${t.start}" min="${ymd(Date.now())}"></label>
        <label class="fl">Last day<input type="date" id="to-end" value="${t.end}" min="${t.start}"></label>
      </div>
      <div class="lbl">What for?</div>
      <div class="chips">${ui.me.timeoff_kinds.map(k => `<button class="chip ${t.kind === k.id ? 'on' : ''}" data-act="to-kind" data-id="${esc(k.id)}">${esc(k.label)}</button>`).join('')}</div>
      <textarea id="to-note" maxlength="300" placeholder="Note for Barb (if you want)">${esc(t.note)}</textarea>
      ${SP()}
      ${btn('tab-timeoff', 'Cancel', 'ghost sm')}
      ${btn('to-send', 'Send to Barb', '', !toReady())}`;
  },
};

const km = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
const reasonReady = () => ui.reason && (ui.reason !== 'Other' || ui.other.trim());

// The flexible gap that pushes buttons to the bottom; errors and "working on it" sit with it.
const SP = () => (ui.err ? `<div class="card bad" role="alert">${esc(ui.err)}</div>` : '') + '<div class="sp"></div>' +
  (ui.busy ? `<p class="muted ctr" role="status">${esc(ui.busy)}</p>` : '');

let shown = '';
function render() {
  const top = `<div class="top"><span class="brand">JWG Crew</span><span>${time(Date.now())}</span></div>`;
  const app = document.getElementById('app');
  app.classList.toggle('full', ui.view === 'snow' && ui.snowMap); // the map screen is exactly one screen tall
  app.innerHTML = top + SCREENS[ui.view]();
  if (ui.busy) document.querySelectorAll('#app button').forEach(b => { b.disabled = true; });
  if (shown !== ui.view) { shown = ui.view; scrollTo(0, 0); } // a new screen starts at the top
  if (ui.view === 'snow' && ui.snowMap) placeMap();
}

// ---------- taps ----------
const ACTS = {
  pick: el => { ui.pick = ui.names[el.dataset.i]; ui.view = 'confirm'; ui.err = ''; render(); },
  names: () => showNames(),
  reload: () => { ui.err = ''; render(); loadMe(); },
  request: () => requestPhone(),
  install: async () => { const a = installAsk; if (!a) return; a.prompt(); const r = await a.userChoice; installAsk = null; if (r.outcome === 'accepted') localStorage.setItem('jwgcrew.installed', '1'); render(); },
  clock_in: () => showTrucks('in'),
  'switch-truck': () => showTrucks('switch'),
  'truck-pick': el => { ui.truckPick = el.dataset.id; render(); },
  'truck-go': () => startPunch('clock_in'),
  'truck-switch': () => setTruck(),
  clock_out: () => startPunch('clock_out'),
  break_start: () => startPunch('break_start'),
  break_end: () => startPunch('break_end'),
  retry: () => startPunch(ui.punch.kind),
  send: () => sendPunch(),
  home: () => { ui.punch = null; ui.err = ''; ui.view = 'home'; render(); loadMe(); },
  note: () => { const p = missingNote(); ui.reasonFor = { punch: p, kind: p.kind }; ui.reason = ''; ui.other = ''; ui.err = ''; ui.view = 'reason'; render(); },
  reason: el => { ui.reason = el.dataset.r; render(); if (ui.reason === 'Other') document.getElementById('other').focus(); },
  'send-reason': () => sendReason(),
  'tab-clock': () => { ui.err = ''; ui.view = 'home'; render(); loadMe(); },
  'tab-hours': () => showHours(sunday(ymd(Date.now()))),
  'prev-week': () => showHours(addDays(ui.weekStart, -7)),
  'next-week': () => showHours(addDays(ui.weekStart, 7)),
  'tab-snow': () => showSnow(),
  'snow-map': el => showMap(!!el.dataset.v),
  'map-done': async el => {
    const { id, step } = el.dataset, s = ui.snow.sites.find(x => x.id === id);
    await markStep(id, step, true);
    if (!ui.err) { geo.undo = { id, step, code: s.code, at: Date.now(), until: Date.now() + 20000 }; geo.sel = null; render(); setTimeout(render, 2600); }
  },
  'map-undo': async () => { const u = geo.undo; geo.undo = null; await markStep(u.id, u.step, false); },
  'map-close': () => { geo.sel = null; render(); },
  'map-me': () => {
    const d = mapData(), c = cardSite(d); if (!d.me) return;
    const pts = [[d.me.t.lng, d.me.t.lat], ...(c ? [[c.ll[1], c.ll[0]]] : [])];
    geo.map.fitBounds([[Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1]))], [Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))]],
      { padding: { top: 80, bottom: 50, left: 60, right: 60 }, maxZoom: 15, duration: 600 });
  },
  'map-all': () => fitMap(mapData(), false),
  'snow-show': el => { ui.snowShow = el.dataset.v; render(); },
  'snow-open': el => { ui.snowOpen = ui.snowOpen === el.dataset.id ? null : el.dataset.id; render(); },
  mark: el => markStep(el.dataset.id, el.dataset.step, !!el.dataset.on),
  'tab-timeoff': () => { ui.err = ''; ui.view = 'timeoff'; render(); loadMe(); },
  'to-new': () => newTimeoff(),
  'to-kind': el => { ui.to.kind = el.dataset.id; render(); },
  'to-send': () => sendTimeoff(),
  'to-cancel': el => cancelTimeoff(el.dataset.id),
  push: () => turnOnPush(),
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled && ACTS[el.dataset.act]) ACTS[el.dataset.act](el);
});
function onField(e) {
  const id = e.target.id, v = e.target.value;
  if (id === 'other') {
    ui.other = v;
    document.querySelector('[data-act="send-reason"]').disabled = !reasonReady();
    return;
  }
  if (!['to-start', 'to-end', 'to-note'].includes(id)) return;
  const t = ui.to, end = document.getElementById('to-end');
  if (id === 'to-start') { t.start = v; if (!t.endSet || t.end < v) { t.end = v; end.value = v; } end.min = v; } // last day follows the first
  if (id === 'to-end') { t.end = v; t.endSet = true; }
  if (id === 'to-note') t.note = v;
  document.querySelector('[data-act="to-send"]').disabled = !toReady();
}
document.addEventListener('input', onField);
document.addEventListener('change', onField);

// Keep the clock and timers moving; refresh when the phone comes back to the app. The snow list reloads every minute while open.
setInterval(() => { if (['home', 'snow'].includes(ui.view) && !ui.busy) render(); }, 15000);
setInterval(() => { if (ui.view === 'snow' && !ui.busy) loadSnow(); }, 60000);
// Live: every 30 s. Resting: every 2 minutes (the spots only change every 5 anyway), which also notices when it goes live.
setInterval(() => {
  if (ui.view !== 'snow' || !ui.snowMap || document.visibilityState !== 'visible' || ui.busy) return;
  if ((ui.live && ui.live.live) || Date.now() - geo.got >= 115000) loadLive();
}, 30000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || ui.busy) return;
  if (ui.reloadDue) return location.reload();
  if (!IOS || STANDALONE) navigator.serviceWorker.getRegistration().then(r => r && r.update()); // the Home Screen app resumes, so look for a new version
  if (ui.view === 'done') ui.view = 'home';
  if (['home', 'pending', 'timeoff'].includes(ui.view)) loadMe();
  if (ui.view === 'snow') loadSnow();
  if (ui.view === 'snow' && ui.snowMap) loadLive();
});

// ---------- start ----------
if (IOS && !STANDALONE) {
  ui.view = 'install'; render();
} else {
  // A new version takes over: reload into it, unless they're in the middle of something (then on the next return to the app).
  const hadWorker = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadWorker) ui.reloadDue = true;
    if (ui.reloadDue && !ui.busy && ['home', 'snow', 'hours', 'timeoff', 'done', 'pending', 'loading'].includes(ui.view)) location.reload();
  });
  navigator.serviceWorker.register('sw.js');
  render();
  loadMe();
}
