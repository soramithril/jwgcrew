// JWG Crew time clock: the worker phone app. Plain JS, talks to Supabase only through the tc_* RPCs (see CONTRACT.md).
// Never shows pay. Hours only. Times in America/Toronto.

const TZ = 'America/Toronto';
const db = supabase.createClient(JWG.url, JWG.key, { auth: { persistSession: false, autoRefreshToken: false } });

// The phone's identity: made once, kept forever (until the office resets the phone).
// A phone too old to make one gets a plain "too old" screen instead of a blank page.
const OLD_PHONE = !(window.crypto && crypto.randomUUID);
if (!OLD_PHONE && !localStorage.getItem('jwgcrew.device')) localStorage.setItem('jwgcrew.device', crypto.randomUUID());
// A link made for one person (jwgcrew.app/#snow=…): only the snow sites, nothing to set up. The link is the key, and this phone's own key is left alone.
const LINK = (location.hash.match(/^#snow=([0-9a-f-]{36})$/) || [])[1];
const DEVICE = LINK || localStorage.getItem('jwgcrew.device');
if (LINK) document.querySelector('link[rel=manifest]').remove(); // so "Add to Home Screen" keeps this link

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const ui = {
  view: 'loading', // old, install, loading, code, names, confirm, tablet, tconfirm, pending, revoked, home, truck, finding, location, away, clockout, break-ask, reason, done, hours, snow, timeoff, timeoff-new
  me: null, names: [], pick: null,
  sections: null, secPick: null, // the tractor that usually plows each site: { map: {site: truck}, trucks, can_edit }
  testTrucks: null, // a test tablet (marked by the office): the trucks it may switch between
  code: '', setupTrucks: [], tpick: null, // setup: the shop code, and (for a truck tablet) the truck picked
  busy: '', err: '',
  punch: null,     // {kind, id, pos, dist, shiftIn, truck} for the tap in progress
  reasonFor: null, // {punch, kind} waiting for a note
  reason: '', other: '',
  week: null, weekStart: null, done: null, locCode: 0,
  truckFor: 'in', truckPick: null,  // truck screen: 'in' = clock in, 'switch' = switch mid-shift
  snow: null, snowMap: false, live: null, // snow list: {loading} | {none} | the tc_snow_list result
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
const sentAt = d => `${dayName(ymd(d))} ${monthDay(ymd(d))}, ${time(d)}`; // Mon Dec 28, 11:32 am
const mins = (a, b = Date.now()) => Math.max(0, Math.round((new Date(b) - new Date(a)) / 60000));

// ---------- talking to the database ----------
// Never hangs: a weak signal gives up after 12 seconds with a plain message. Only messages we wrote reach the screen.
const NO_SIGNAL = 'No connection. Nothing was saved. Try again when you have signal.';
async function rpc(fn, args) {
  const res = await Promise.race([db.rpc(fn, args), new Promise(ok => setTimeout(() => ok({ error: { message: 'fetch timed out' } }), 12000))]);
  const { data, error } = res;
  if (!error) return data;
  if (/fetch|network|load failed|timed out/i.test(error.message)) throw new Error(NO_SIGNAL);
  if (/schema cache|function |JWT|violates|syntax|permission|column|relation/i.test(error.message)) throw new Error('Something went wrong. Try again, or call the office.');
  throw new Error(error.message.replace(/\bBarb\b/g, 'the office').replace(/\btruck\b/g, 'vehicle')); // older messages from the database name her, and say truck
}

// The snow list, the map and the sections, in one call that only brings back what changed (db/026). The phone keeps every piece
// with its fingerprint and sends the fingerprints along, so 15 devices open all night stay far under the free plan's limit.
const kept = { snow: { v: {}, d: {} }, map: { v: {}, d: {} }, sections: { v: {}, d: {} } };
async function changed(names) {
  const got = await rpc('tc_changed', { p_device_key: DEVICE, p_truck: tablet(), p_ask: Object.fromEntries(names.map(n => [n, kept[n].v])) });
  for (const n of names) { Object.assign(kept[n].v, got[n].v); Object.assign(kept[n].d, got[n].d); }
  const out = {};
  for (const n of names) {
    const d = structuredClone(kept[n].d); // a copy: the screens change theirs (ticks waiting for signal)
    out[n] = d;
    if (n !== 'snow') continue;
    d.sites = d.order.map(id => d['site:' + id]);
    for (const k of Object.keys(d)) if (k === 'order' || k.startsWith('site:')) delete d[k];
  }
  return out;
}

// A truck tablet: set up as a truck, not a person. It only ever sees the snow list and map.
const tablet = () => !!(ui.me && ui.me.truck);
// A truck tablet, or any wide screen held sideways, shows one screen: the map with the list of sites beside it. A phone stacks the same three: map, card, list.
const WIDE = matchMedia('(min-width:900px) and (orientation:landscape) and (min-height:600px)');
const split = () => (tablet() && !LINK) || WIDE.matches;
// A phone held sideways (worn on the chest, or in a dash mount): the map on the left, what to do next on the right.
const LAND = matchMedia('(orientation:landscape) and (max-height:520px)');
const land = () => (!tablet() || !!LINK) && LAND.matches;
// Night colours from 5 pm to 7 am, so the screen doesn't glare in a dark cab.
// While testing, Day or Night can be picked by hand (Clock screen, and Switch truck on the test tablet).
const lightPick = () => { const v = localStorage.getItem('jwgcrew.light'); return v === 'day' || v === 'night' ? v : ''; };
const isNight = () => { if (lightPick()) return lightPick() === 'night'; const h = Number(fHm.format(new Date()).slice(0, 2)); return h >= 17 || h < 7; };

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
    if (n !== meSeq) return;
    if (ui.view === 'pending') pollTimer = setTimeout(loadMe, 10000); // keep checking through a bad patch
    ui.err = e.message; render(); return;
  }
  if (n !== meSeq) return;
  ui.me = me;
  if (me.status === 'active' && !tablet()) sendSeen();
  const s = ui.me.status, setup = ['loading', 'code', 'names', 'confirm', 'tablet', 'tconfirm', 'pending', 'revoked'];
  if (s === 'none') { if (!setup.slice(1, 6).includes(ui.view)) showCode(); return; }
  if (s === 'pending' && !setup.slice(1, 6).includes(ui.view)) { ui.view = 'pending'; pollTimer = setTimeout(loadMe, 10000); }
  if (s === 'revoked') ui.view = 'revoked';
  ui.err = '';
  if (s === 'active' && tablet()) {
    if (!ui.testTrucks) rpc('tc_test_trucks', { p_device_key: DEVICE }).then(t => {
      ui.testTrucks = t || []; if (!ui.testTrucks.length) return;
      if (LINK && !localStorage.getItem('jwgcrew.linkPicked')) ui.view = 'tswitch'; // the first time: which vehicle are you in
      render();
    }, () => {});
    if (!['snow', 'tswitch', 'section', 'sitenote'].includes(ui.view)) { ui.view = 'snow'; ui.snow = { loading: true }; loadSnow(); showMap(true); return; }
  } else if (s === 'active' && setup.includes(ui.view)) ui.view = 'home';
  render();
}

// Setup starts with the code posted at the shop. Names are only shown to someone who has it.
const CODE_ERR = { wrong: "That's not the shop code. It's posted at the shop.", locked: 'Too many wrong tries. Wait 10 minutes, then try again.' };
function showCode() {
  clearTimeout(pollTimer);
  ui.view = 'code'; ui.pick = null; ui.tpick = null; ui.err = ''; render();
}

async function sendCode() {
  ui.err = ''; ui.busy = 'Checking…'; render();
  try {
    const r = await rpc('tc_names', { p_code: ui.code });
    if (r.status === 'ok') { ui.names = r.names; ui.setupTrucks = r.trucks; ui.view = 'names'; }
    else ui.err = CODE_ERR[r.status];
  } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

// kind 'phone' = this is a person's phone; 'truck' = this is a truck's tablet (always waits for the office).
async function requestSetup(kind) {
  ui.busy = 'Setting up…'; render();
  try {
    const r = kind === 'truck'
      ? await rpc('tc_request_truck', { p_device_key: DEVICE, p_truck: ui.tpick.id, p_label: phoneLabel(), p_code: ui.code })
      : await rpc('tc_request_device', { p_device_key: DEVICE, p_crew_id: ui.pick.id, p_label: phoneLabel(), p_code: ui.code });
    ui.busy = '';
    if (CODE_ERR[r.status]) { ui.err = CODE_ERR[r.status]; ui.view = 'code'; render(); return; }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); // ask the phone not to wipe this setup
    ui.view = 'loading';
    await loadMe();
  } catch (e) { ui.busy = ''; ui.err = e.message; render(); }
}

// ---------- punching ----------
function locate() {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no({ code: 2 });
    setTimeout(() => no({ code: 3 }), 30000); // a phone that left the app mid-search may never answer at all
    navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 });
  });
}
// Start the GPS early (on the screen before the punch), so the punch itself doesn't wait.
const warmGps = () => { if (navigator.geolocation) navigator.geolocation.getCurrentPosition(() => {}, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }); };

function metresFromShop(c) {
  const { lat, lng } = ui.me.shop, R = 6371000, r = x => x * Math.PI / 180;
  const a = Math.sin(r(c.latitude - lat) / 2) ** 2 + Math.cos(r(lat)) * Math.cos(r(c.latitude)) * Math.sin(r(c.longitude - lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---------- trucks ----------
// The pick list in sections: suggested first (what the office set, then one named after you, then your last one), then by kind of vehicle. "No vehicle" is last,
// or for office people (017) it is called Office and is first. The kind comes from the Geotab name.
const KINDS = [['Hinos', /hino/i], ['Trucks and vans', /^(?!.*(hino|tractor|loader|skid|kubota))/i], ['Tractors, loader and Kubotas', /^(?!.*hino).*(tractor|loader|skid|kubota)/i]];
const kindRank = t => /tractor/i.test(t.name) ? 0 : /kubota/i.test(t.name) ? 2 : 1; // tractors, then the loader and skid steer, then the Kubotas
const noTruck = () => ({ id: 'none', name: office() ? 'Office' : 'No vehicle (shop / yard)' });
const named = t => { const me = first().replace(/[^\w]/g, ''); return !!me && new RegExp('\\b' + me + '\\b', 'i').test(t.name); };
const truckGroups = () => {
  const pick = ui.me.vehicle && ui.me.vehicle.pick, set = usual().map(u => u.id), mine = t => set.includes(t.id) || named(t) || t.id === ui.me.last_truck;
  const yours = ui.me.trucks.filter(mine).sort((a, b) => (b.id === pick) - (a.id === pick) || set.includes(b.id) - set.includes(a.id) || named(b) - named(a)), rest = ui.me.trucks.filter(t => !mine(t));
  return [['Suggested', (office() ? [noTruck()] : []).concat(yours)], ...KINDS.map(([title, re]) => [title, rest.filter(t => re.test(t.name)).sort((a, b) => kindRank(a) - kindRank(b))]), ['Not driving', office() ? [] : [noTruck()]]].filter(([, l]) => l.length);
};
// Set by the office (015): locked = one vehicle, nothing to pick. Otherwise a usual one for each kind of work, already picked, changeable.
// 017: 'always' in the office works the same way, with Office as the one thing they're set to.
const office = () => ui.me.vehicle && ui.me.vehicle.office || null;
const locked = () => office() === 'always' ? noTruck() : ui.me.vehicle && ui.me.vehicle.locked || null;
const usual = () => ui.me.vehicle && ui.me.vehicle.mine || [];
const WORK = { plow: 'plowing', salt: 'salting', day: 'daytime' };
const nowIn = () => ui.me.shift.truck ? ui.me.shift.truck.id : 'none';
const truckName = () => ui.me.shift.truck ? ui.me.shift.truck.name : office() ? 'Office' : 'No vehicle';

// Why a vehicle is suggested, in a few words under its name.
const usualFor = t => { const w = usual().filter(u => u.id === t.id).map(u => WORK[u.work]);
  const why = w.length ? `Yours for ${w.join(' and ')}` : t.id === 'none' ? '' : named(t) ? 'Has your name on it' : t.id === ui.me.last_truck ? 'You had this one last' : '';
  return why ? `<span class="muted">${why}</span>` : ''; };

function showTrucks(kind) {
  const ids = truckGroups().flatMap(([, l]) => l.map(t => t.id));
  ui.truckFor = kind; ui.err = '';
  // Clock in: last truck pre-picked so most days it's one tap. Switch: start on the truck they're in now.
  const pre = kind === 'in' ? (usual().length || office() ? ui.me.vehicle.pick : ui.me.last_truck) : nowIn();
  ui.truckPick = ids.includes(pre) ? pre : null;
  ui.view = 'truck'; render();
  if (kind === 'in') warmGps();
}

async function setTruck() {
  ui.err = ''; ui.busy = 'Saving…'; render();
  try {
    const me = await rpc('tc_set_truck', { p_device_key: DEVICE, p_truck: ui.truckPick });
    ++meSeq; ui.me = me;
    if (ui.truckBack) { ui.busy = ''; ui.truckBack = false; showSnow(); return; } // came here from the snow screen
    ui.view = 'home';
  } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

async function startPunch(kind) {
  ui.err = '';
  ui.punch = { kind, id: ui.punch && ui.punch.kind === kind ? ui.punch.id : crypto.randomUUID(), shiftIn: ui.me.shift && ui.me.shift.clock_in, truck: kind === 'clock_in' ? ui.truckPick : null };
  const from = ui.view, p = ui.punch, gone = () => ui.punch !== p || ui.view !== 'finding'; // they tapped Cancel meanwhile
  ui.view = 'finding'; render();
  try {
    const pos = await locate();
    if (gone()) return;
    p.pos = pos;
  } catch (e) {
    if (gone()) return;
    ui.locCode = e.code; ui.view = 'location'; render(); return;
  }
  ui.view = from;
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
    if (day) ui.done.hours = day.hours;
  } catch (e) { /* the clock-out is saved; the hours show on My hours */ }
  render();
}

// A flagged punch from earlier that still has no note (say the app was closed on the note screen).
const missingNote = () => ui.me.punches.find(p => p.flags.includes('outside_shop') && !p.reason && p.status === 'pending');

// ---------- my hours ----------
let hoursSeq = 0;
async function showHours(start, quiet) { // quiet = same week again after coming back to the app: the numbers stay up while it checks
  const n = ++hoursSeq;
  ui.view = 'hours'; ui.err = ''; ui.weekStart = start; if (!quiet) ui.week = null; render();
  try { const w = await rpc('tc_my_week', { p_device_key: DEVICE, p_week_start: start }); if (n !== hoursSeq) return; ui.week = w; } catch (e) { if (n !== hoursSeq) return; ui.err = e.message; }
  if (ui.view === 'hours') render();
}

// ---------- snow site list (snow or salt call-out) ----------
const CALLOUT = { snow: 'Snow call-out', salt: 'Salt call-out', other: 'Call-out' };
const STEPS = [['plow', 'Plow'], ['walk', 'Walks'], ['salt', 'Salt']];
const SNOW_GROUPS = [
  ['E', 'Downtown & East End', '#00732e'], ['N', 'North End', '#2563eb'], ['W', 'West End', '#9333ea'],
  ['A', 'Essa & Ardagh', '#db2777'], ['SB', 'South End · Bayview side', '#ea580c'], ['SV', 'South End · Veterans side', '#0891b2'],
];

function showSnow() {
  ui.view = 'snow'; ui.err = ''; if (!ui.snow || !ui.snow.sites) ui.snow = { loading: true }; 
  if (!ui.snowMap) { loadSnow(); showMap(true); return; }
  render();
  loadSnow();
  loadLive();
}

let secAt = 0;
function gotSections(got) {
  secAt = Date.now();
  if (!got.trucks) return; // a phone that isn't set up has none
  if (LINK) got.can_edit = false;
  ui.sections = got;
}

// Pop-ups live in their own layer over the app, so a redraw of the screen never cuts one off. Each slides in, waits, and slides away.
const RAN_OUT = 'Ran out of salt'; // started but not finished: everyone sees it, and it stays on the route until it is ticked or a salt truck has been back
const NO_NEED = "Doesn't need salt"; // the salt driver's call on site, for this run: the salt step is finished without salt
const unsalted = s => !s.steps.salt.at && (!s.steps.salt.need || (!!s.steps.salt.skip && s.steps.salt.skip.reason === NO_NEED)); // the driver said so, or the office turned salt off there
const skipWord = (k, sk) => sk.reason === NO_NEED ? NO_NEED : `${CANT[k][0].toUpperCase() + CANT[k].slice(1)}: ${sk.reason}`;
const CANT = { plow: "can't plow", walk: "can't do walks", salt: "can't salt" };
const POP = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path pathLength="1" d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" aria-hidden="true"><path pathLength="1" d="M12 5v8.500"/><path pathLength="1" d="M12 18.500v.01"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path pathLength="1" d="M8 5 4 9l4 4M4 9h9a6 6 0 0 1 0 12h-3"/></svg>',
};
const layer = (id, cls) => { let el = document.getElementById(id); if (!el) { el = document.createElement('div'); el.id = id; el.className = cls; el.setAttribute('role', 'status'); document.body.appendChild(el); } return el; };
function toast({ title, text = '', step = '', icon = 'check', ms = 7000 }) {
  if (ui.view !== 'snow') return;
  const host = layer('toasts', 'toasts'), el = document.createElement('div');
  el.className = `toast${step ? ' st-' + step : ''} i-${icon}`;
  el.innerHTML = `<span class="t-ic">${POP[icon]}</span><span class="t-tx"><b>${esc(title)}</b>${text ? `<span>${esc(text)}</span>` : ''}</span>`;
  while (host.children.length > 2) host.firstElementChild.remove();
  host.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, ms);
}
// A short two-note sound and a buzz with a pop-up. The device's own volume turns it down. The phone only lets sound play after a first tap.
let actx = null;
const TUNES = { news: [784, 1047], low: [523, 392], tick: [659, 784, 1047], all: [523, 659, 784, 1047, 1319] };
function ding(tune = 'news') {
  if (navigator.vibrate) navigator.vibrate(tune === 'low' ? [120, 80, 120] : tune === 'all' ? [60, 60, 60, 60, 160] : 80);
  if (!actx || actx.state !== 'running') return;
  const t = actx.currentTime, gap = tune === 'tick' || tune === 'all' ? .1 : .16;
  TUNES[tune].forEach((hz, i) => {
    const o = actx.createOscillator(), g = actx.createGain(), at = t + i * gap;
    o.type = 'sine'; o.frequency.value = hz;
    g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.25, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + .35);
    o.connect(g); g.connect(actx.destination); o.start(at); o.stop(at + .4);
  });
}

// The snow card: what everyone else sees when someone does a site. It sits at the bottom of the map, above the Undo bar, for a few
// seconds; the machine that did it clears the snow off it. On a phone it sits at the top of the screen.
function card({ kind, k, title, text, bar, ms = 7000 }) {
  if (ui.view !== 'snow') return;
  const host = layer('cards', 'cards'), el = document.createElement('div'), snow = !['cant', 'undo'].includes(kind);
  const car = turn => `<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(${turn} 32 32)">${VEHICLE[k](STEP_COLOR[k])}</g></svg>`;
  el.className = `nc l-${kind}`;
  el.innerHTML = `<span class="nc-bd">${car(0)}<i>${POP[kind === 'cant' ? 'warn' : kind === 'undo' ? 'undo' : 'check']}</i></span><span class="nc-tx"><b>${esc(title)}</b><span>${esc(text)}</span>${
    bar ? `<span class="nc-bar"><i style="--a:${((bar[0] - 1) / bar[1]).toFixed(3)};--b:${(bar[0] / bar[1]).toFixed(3)}"></i></span>` : ''}</span>${snow ? `<span class="nc-sn"></span><span class="nc-go">${car(90)}</span>` : ''}`;
  const wrap = document.querySelector('.mapwrap'), most = split() && wrap && wrap.offsetHeight >= 340 ? 2 : 1; // a phone, or a tablet held upright, has room for one
  while (host.children.length >= most) host.firstElementChild.remove();
  host.appendChild(el); placeCards();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, ms);
}
function placeCards() {
  const host = document.getElementById('cards'); if (!host || !host.children.length) return;
  const wrap = split() && document.querySelector('.mapwrap'), b = wrap && wrap.getBoundingClientRect(), undo = wrap && wrap.querySelector('.mc-undo');
  host.classList.toggle('top', !wrap);
  host.style.cssText = wrap ? `left:${b.left + 10}px;width:${b.width - 20}px;bottom:${innerHeight - b.bottom + 14 + (undo ? undo.offsetHeight + 12 : 0)}px` : '';
}

// A site that just changed is coloured in the list for 12 seconds, says who did it, and keeps its place until then. Nothing else
// moves there: the snow card (or, for your own tick, the big moment) is the one thing that catches the eye.
const LIT_MS = 12000, ranks = {};
const litOf = id => { const l = ui.lit && ui.lit[id]; return l && Date.now() < l.at + LIT_MS ? l : null; };
function light(id, l, wait = 0) {
  (ui.lit = ui.lit || {})[id] = { ...l, at: Date.now() + wait, rank: ranks[id] };
  setTimeout(() => { if (ui.view === 'snow' && !litOf(id)) render(); }, wait + LIT_MS + 50);
}
function litRow(id) {
  const l = litOf(id); if (!l) return null;
  return { cls: ` lit l-${l.kind}`, text: `<b class="lit-tx">${esc(l.text)}</b>`, icon: `<span class="lit-ic">${POP[l.kind === 'cant' ? 'warn' : l.kind === 'undo' ? 'undo' : 'check']}</span>` };
}
// When a refresh shows something someone else just did, that site lights up in everyone's list: "Fat Burger / Plowed by Tractor 2 Kevin".
// The snow card comes with it, for anyone looking at the map or with that row out of sight.
// The first tick of a new run counts too: then everything before it was blank.
function tickNews(old, got) {
  if (!old || !old.sites || !got.sites || !got.callout || got.callout.closed_at) return;
  const same = old.callout && old.callout.starts_at === got.callout.starts_at, news = [];
  for (const s of got.sites) {
    const o = same ? old.sites.find(q => q.id === s.id) : { steps: { plow: {}, walk: {}, salt: {} } }; if (!o) continue;
    for (const [k] of STEPS) {
      const st = s.steps[k], was = o.steps[k], by = st.mark && st.mark.by;
      const word = DONE_WORD[k], who = by ? ' by ' + by : '', add = n => news.push({ id: s.id, k, ...n });
      const need = got.sites.filter(x => x.steps[k].need), all = got.sites.filter(x => x.done_at).length;
      if (st.at && !was.at && !(st.mark && st.mark.mine)) add(s.done_at && !o.done_at
        ? { kind: 'done', line: `All done · ${word}${who}`, title: `${s.name} is all done!`, text: `${word}${who} · ${all} of ${got.sites.length} done`, bar: [all, got.sites.length] }
        : { kind: k, title: s.name, text: word + who, bar: [need.filter(x => x.steps[k].at).length, need.length] });
      if (!st.at && was.at && !(was.mark && was.mark.wait)) add({ kind: 'undo', title: s.name, text: `Not ${word.toLowerCase()} after all. Someone took it back.` });
      if (!st.at && st.skip && !was.skip && !st.skip.mine) { const no = CANT[k][0].toUpperCase() + CANT[k].slice(1); if (st.skip.reason === RAN_OUT) { add({ kind: 'cant', line: `Ran out of salt, has to go back · ${st.skip.by}`, title: s.name, text: `Ran out of salt, has to go back · ${st.skip.by}`, ms: 10000 }); } else if (st.skip.reason === NO_NEED) add({ kind: 'salt', title: s.name, text: `${NO_NEED} · ${st.skip.by}` }); else add({ kind: 'cant', line: `${no}: ${st.skip.reason} · ${st.skip.by}`, title: s.name, text: `${no}: ${st.skip.reason.toLowerCase()} · ${st.skip.by}`, ms: 10000 }); }
      if (st.again && st.again.n > (was.again ? was.again.n : 0) && was.at) { const last = st.again.list[st.again.list.length - 1].by; add({ kind: k, title: s.name, text: `${word} again by ${last}` }); }
    }
  }
  if (!news.length) return;
  ding();
  news.forEach(n => light(n.id, { kind: n.kind, text: n.line || n.text }));
  setTimeout(() => news.slice(-2).forEach((n, i) => setTimeout(() => card(n), i * 350)), 150); // after the redraw
}

// Your own tick, on your screen only: your machine drives across the whole screen and clears it, the check lands, and the bar
// fills one more. Then the site lights up in your list. A tap closes it early; for the first moment taps do nothing, so a
// double press can't close it or tick the next site.
const STEP_COLOR = { plow: '#f59e0b', walk: '#8b5cf6', salt: '#3b82f6' };
const CHEER = { plow: ['Plowed!', 'plowed'], walk: ['Walks done!', 'walks done'], salt: ['Salted!', 'salted'] };
let cheerTimer = null;
function cheer(id, step) {
  const S = ui.snow, site = S && S.sites && S.sites.find(x => x.id === id); if (!site) return;
  const sec = ui.sections, myId = tablet() ? ui.me.truck.id : ui.live && ui.live.my_truck, own = step === 'plow' && sec && sec.map[id] === myId;
  const pool = S.sites.filter(x => x.steps[step].need && (!own || sec.map[x.id] === myId)), n = pool.filter(x => x.steps[step].at).length, left = pool.length - n;
  const all = !left, half = n > 1 && n === Math.ceil(pool.length / 2);
  const line = all ? (own ? 'All of yours are done. Great work!' : 'That was the last one. Great work!') : left === 1 ? 'Just one to go' : n === 1 ? 'First one done' : half ? `Halfway there, ${left} to go` : `${left} to go`;
  const color = STEP_COLOR[step], bits = all ? 60 : 24;
  // Snow for plow and walks, salt grains for salt; the last site of the night gets every colour.
  const bit = i => {
    const a = (i / bits) * 6.283 + Math.random() * .3, r = 20 + Math.random() * (all ? 45 : 28);
    return `<i style="--x:${Math.round(Math.cos(a) * r)}vmax;--y:${Math.round(Math.sin(a) * r * .8)}vmax;--s:${10 + Math.round(Math.random() * 12)}px;--w:${(Math.random() * .14).toFixed(2)}s;background:${all ? ['#f59e0b', '#8b5cf6', '#3b82f6', '#34d399', '#fff'][i % 5] : i % 3 ? '#fff' : color}"></i>`;
  };
  const el = layer('cheer', 'cheer');
  clearTimeout(cheerTimer);
  el.innerHTML = `<div class="ch st-${step}${all ? ' all' : ''}"><div class="ch-bits">${Array.from({ length: bits }, (_, i) => bit(i)).join('')}</div>
    <div class="ch-ok">${POP.check}</div>
    <div class="ch-word">${CHEER[step][0]}</div><div class="ch-site">${esc(site.name)}</div>
    <div class="ch-bar"><i style="--a:${((n - 1) / pool.length).toFixed(3)};--b:${(n / pool.length).toFixed(3)}"></i></div>
    <div class="ch-line"><span>${n} of ${pool.length} ${CHEER[step][1]}</span><b>${line}</b></div>
    <b class="ch-snow"></b><span class="ch-car"><svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(90 32 32)">${VEHICLE[step](color)}</g></svg></span></div>`;
  const ms = all ? 4400 : 3000, born = Date.now(), lit = { kind: site.done_at ? 'done' : step, text: `${site.done_at ? 'All done · ' : ''}${DONE_WORD[step]} by you` };
  const end = () => { clearTimeout(cheerTimer); el.innerHTML = ''; if (ui.view !== 'snow') return; light(id, lit); render(); };
  light(id, lit, ms); // keeps the row in its place under the big moment
  el.onclick = () => { if (Date.now() - born > 700) end(); };
  cheerTimer = setTimeout(end, ms);
  ding(all ? 'all' : 'tick');
}

// A tick pressed with no signal is kept on the device and sent by itself when the signal is back, with the time of the press.
const QKEY = 'jwgcrew.queue';
const queue = () => { try { return JSON.parse(localStorage.getItem(QKEY)) || []; } catch (e) { return []; } };
const setQueue = q => localStorage.setItem(QKEY, JSON.stringify(q));
const markFn = () => tablet() ? 'tc_truck_mark' : 'tc_snow_mark';
// On a phone the office lets see it (sees_gps): a step nobody pressed, where the machine for it was there and left, counts as
// done by GPS. It is drawn differently everywhere (dashed, "GPS"), and the button to really tick it stays.
const gpsDone = st => !!st.auto;
function readGps(S) {
  for (const s of S.sites) {
    for (const [k] of STEPS) { const st = s.steps[k];
      if (st.skip && st.skip.reason === RAN_OUT && (s.visits || []).some(v => v.does === k && v.counts && !v.open && Date.parse(v.arrive) > Date.parse(st.skip.at))) st.skip = null; // been back since
      st.auto = S.sees_gps && !st.at && !st.skip && st.gps && !st.gps.open ? st.gps : null; }
    const need = STEPS.map(([k]) => s.steps[k]).filter(st => st.need);
    s.gps_done = !s.done_at && need.length > 0 && need.every(st => st.at || st.auto || (st.skip && st.skip.reason === NO_NEED));
  }
}
function applyQueue(S) {
  if (!S || !S.sites) return S;
  for (const q of queue()) { const x = S.sites.find(y => y.id === q.id), st = x && x.steps[q.step]; if (st && !st.at) { st.at = q.at; st.mark = { by: 'This device', at: q.at, mine: true, wait: true }; } }
  readGps(S);
  return S;
}
let flushing = false;
async function flushQueue() {
  if (flushing || !queue().length) return;
  flushing = true;
  try {
    for (const q of queue()) {
      try { await rpc(markFn(), { p_device_key: DEVICE, p_location_id: q.id, p_step: q.step, p_on: true, p_at: q.at }); }
      catch (e) { if (e.message === NO_SIGNAL) break; ui.err = e.message; }
      setQueue(queue().filter(x => !(x.id === q.id && x.step === q.step)));
    }
  } finally { flushing = false; }
}

let snowSeq = 0;
async function loadSnow() {
  const n = ++snowSeq;
  await flushQueue();
  if (n !== snowSeq) return;
  try {
    const all = await changed(['snow', ...(ui.snowMap ? ['map'] : []), ...(Date.now() - secAt >= 60000 ? ['sections'] : [])]), got = all.snow;
    if (all.sections) gotSections(all.sections);
    if (all.map) gotLive(all.map);
    if (n !== snowSeq) return;
    tickNews(ui.snow, got);
    ui.snow = applyQueue(got);
    ui.err = '';
  } catch (e) { if (n !== snowSeq || ui.view !== 'snow') return; ui.err = e.message; }
  if (ui.view === 'snow') render();
}

// Tick or untick one step at a site. The server only lets you tick the step your truck does.
async function markStep(id, step, on) {
  ui.err = '';
  const same = q => q.id === id && q.step === step;
  if (!on && ui.lit) delete ui.lit[id];
  if (!on && queue().some(same)) { // taking back a tick that never left the device
    setQueue(queue().filter(q => !same(q)));
    const x = ui.snow.sites.find(y => y.id === id); if (x) { x.steps[step].at = null; x.steps[step].mark = null; }
    render(); return;
  }
  ui.busy = 'Saving…'; render();
  try {
    if (on && navigator.onLine === false) throw new Error(NO_SIGNAL);
    const got = await rpc(markFn(), { p_device_key: DEVICE, p_location_id: id, p_step: step, p_on: on }); ++snowSeq; ui.snow = applyQueue(got); ui.markAt = Date.now(); if (on) { cheer(id, step); }
  } catch (e) {
    if (on && e.message === NO_SIGNAL && ui.snow && ui.snow.sites) {
      setQueue([...queue().filter(q => !same(q)), { id, step, at: new Date().toISOString() }]); applyQueue(ui.snow); ui.markAt = Date.now(); cheer(id, step);
      toast({ title: 'No signal', text: 'Saved on this device. It sends by itself later.', icon: 'warn' });
    } else ui.err = e.message;
  }
  ui.busy = ''; render();
}

// "Can't do it" (skip, with a reason) and a second pass (again), and taking each back (unskip, unagain).
async function snowAct(id, step, kind, reason) {
  ui.err = ''; ui.busy = 'Saving…'; render();
  let ok = false;
  try { const got = await rpc('tc_snow_act', { p_device_key: DEVICE, p_location_id: id, p_step: step, p_kind: kind, p_reason: reason || null }); ++snowSeq; ui.snow = applyQueue(got); ok = true; } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
  return ok;
}

// Undo, the one way for all of it: a tick, a second pass, or a "can't do it". Anyone whose vehicle does the step can.
async function takeBack(id, step, kind) {
  const x = ui.snow.sites.find(y => y.id === id);
  if (kind === 'tick') await markStep(id, step, false); else await snowAct(id, step, kind === 'skip' ? 'unskip' : 'unagain');
  if (ui.err) return false;
  clearTimeout(cheerTimer); layer('cheer', 'cheer').innerHTML = ''; if (ui.lit) delete ui.lit[id];
  if (geo.undo && geo.undo.id === id) geo.undo = null;
  toast({ title: x.name, text: kind === 'skip' ? 'Back on the list' : `Undone. No longer marked ${DONE_WORD[step].toLowerCase()}${kind === 'again' ? ' again' : ''}.`, icon: 'undo', ms: 4000 });
  render();
  return true;
}

// ---------- live map (Snow sites tab) ----------
// Where each snow truck is now. The server notes every truck's spot every 5 minutes anyway. It asks Geotab every 30 s
// only while someone has the map open AND the trucks are out (tc_live_wanted); otherwise the map rests on the 5-minute spots.
// No Geotab login here: the phone only reads tc_live_map. Map tiles: OpenFreeMap (free, no key).
const MAPLIB = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.2/dist/maplibre-gl';
// Few colours, each with one meaning. Sites: orange = still needs you, green = done, grey = someone else's job.
// Trucks are all one dark colour (the label says who and what); yours is bright blue, like "you are here".
const C = { need: '#ea580c', done: '#17a45c', todo: '#9aa6a0', truck: '#1a3127', me: '#2563eb' };
const DID_WORD = { plow: 'I plowed it', walk: 'I did the walks', salt: 'I salted it' }; // on the button: what you did, so it can't be read as what is already done
const DONE_WORD = { plow: 'Plowed', walk: 'Walks done', salt: 'Salted' };
const YARD_PT = [44.40399, -79.69155], YARD_M = 250, STALE_MIN = 120, GONE_H = 12;
const geo = { map: null, el: null, ready: false, fitted: false, loading: null, got: 0, sel: null, undo: null, night: false, lock: null, route: null };
const metres = (a, b) => {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(s));
};

function loadMapLib() {
  if (!geo.loading) geo.loading = new Promise((ok, fail) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = MAPLIB + '.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = MAPLIB + '.js';
    const bad = () => { clearTimeout(slow); geo.loading = null; fail(new Error("The map didn't load. Check your signal.")); };
    const slow = setTimeout(bad, 20000); // a weak signal can hang without ever failing
    js.onload = () => { clearTimeout(slow); ok(); }; js.onerror = bad;
    document.head.appendChild(js);
  });
  return geo.loading;
}

async function keepAwake() {
  const want = ui.view === 'snow' && ui.snowMap && document.visibilityState === 'visible';
  if (!navigator.wakeLock || !!geo.lock === want) return;
  if (!want) { const l = geo.lock; geo.lock = null; if (l && l.release) l.release().catch(() => {}); return; }
  try { geo.lock = await navigator.wakeLock.request('screen'); geo.lock.addEventListener('release', () => { geo.lock = null; }); } catch (e) { geo.lock = null; }
}

async function showMap(on) {
  ui.snowMap = on; ui.err = ''; geo.sel = null; geo.route = null; render();
  if (!on) return;
  if (window.JWGRoute) JWGRoute.load().then(() => { if (ui.view === 'snow' && ui.snowMap && !ui.busy) render(); }).catch(() => {}); // the road map, for the recommended route and Directions
  try { await loadMapLib(); await loadLive(); } catch (e) { ui.err = e.message; render(); }
}

// Your truck pulls into a site: its card opens by itself. It drives away with your step not ticked: the card asks "Did you finish it?".
// Only while a run is on. Goes by the truck's own GPS spot, so it is as fresh as the map (30 seconds while the trucks are out).
const HERE_M = 80, GONE_M = 150;
function track() {
  const d = mapData();
  if (!d.open || !d.me || d.me.stale || !d.mine.length) { geo.here = null; return; }
  const p = [d.me.t.lat, d.me.t.lng], was = geo.here;
  let best = null;
  for (const x of d.sites) { const m = metres(p, x.ll); if (m <= HERE_M && (!best || m < best.m)) best = { x, m }; }
  if (was && (best ? best.x.s.id !== was.id : metres(p, was.ll) > GONE_M)) {
    const x = d.sites.find(q => q.s.id === was.id);
    if (x && x.left.length) { geo.gone = { ...geo.gone, [was.id]: Date.now() }; geo.ask = { id: was.id, step: x.left[0], until: Date.now() + 15 * 60000 }; geo.skip = null; ding('low'); }
    if (geo.sel && geo.sel.site === was.id) geo.sel = null; // the card moves on to your next stop
    geo.here = null;
  }
  const slow = !d.me.t.driving || (d.me.t.speed || 0) < 15; // driving past a site is not arriving
  if (best && slow && !geo.here) {
    geo.here = { id: best.x.s.id, ll: best.x.ll };
    if (best.x.left.length && !geo.ask && !geo.skip && ui.view === 'snow') { geo.sel = { site: best.x.s.id }; geo.route = null; }
  }
}

function gotLive(got) { ++liveSeq; ui.live = got; geo.got = Date.now(); try { track(); } catch (e) {} }
let liveSeq = 0; // a request cut off by leaving the app can't put an error over a newer answer
async function loadLive() {
  const n = ++liveSeq;
  try { const { map } = await changed(['map']); if (n !== liveSeq) return; gotLive(map); } catch (e) { if (n !== liveSeq || ui.view !== 'snow' || !ui.snowMap) return; ui.err = e.message; }
  if (ui.view === 'snow' && ui.snowMap) render();
}

// What the map knows, in one place: my steps left per site, and the trucks worth showing.
function mapData() {
  const L = ui.live, S = ui.snow && ui.snow.sites ? ui.snow : null, open = S && S.callout && !S.callout.closed_at;
  const mine = open ? S.my_steps : [];
  // todo = your steps not ticked there; left = todo without the ones someone marked "can't do it".
  const todoFor = s => STEPS.filter(([k]) => mine.includes(k) && s.steps[k].need && !s.steps[k].at).map(([k]) => k);
  const leftFor = s => todoFor(s).filter(k => s.steps[k].skip ? s.steps[k].skip.reason === RAN_OUT : !gpsDone(s.steps[k]));
  // A salt truck on a plow night: a site that still has to be plowed is not ready for salt yet.
  const saltWaits = open && S.callout.kind === 'snow' && mine.includes('salt') && !mine.includes('plow');
  const waitFor = s => saltWaits && leftFor(s).includes('salt') && s.steps.plow.need && !s.steps.plow.at && !gpsDone(s.steps.plow) && !s.steps.plow.skip;
  const skipOf = s => { const k = STEPS.map(([q]) => q).find(q => s.steps[q].need && !s.steps[q].at && s.steps[q].skip && ![RAN_OUT, NO_NEED].includes(s.steps[q].skip.reason)); return k ? { k, ...s.steps[k].skip } : null; };
  // For a truck with a job, "done" means your step is done there; otherwise it means the site is done.
  const mineDone = s => mine.length > 0 && mine.some(k => s.steps[k].need) && mine.every(k => !s.steps[k].need || s.steps[k].at || (k === 'salt' && unsalted(s)));
  const mineGps = s => !mineDone(s) && mine.length > 0 && mine.some(k => s.steps[k].need) && mine.every(k => !s.steps[k].need || s.steps[k].at || gpsDone(s.steps[k]));
  const sites = (S ? S.sites : []).filter(s => L.sites[s.id]).map(s => ({ s, ll: L.sites[s.id], todo: todoFor(s), left: leftFor(s), wait: waitFor(s), skip: skipOf(s), mineDone: mineDone(s), gps: !s.done_at && (s.gps_done || mineGps(s)) }));
  const now = Date.now();
  const trucks = L.trucks.filter(t => mins(t.at, now) < GONE_H * 60 || t.id === L.my_truck)
    .map(t => ({ t, stale: mins(t.at, now) > STALE_MIN, me: t.id === L.my_truck, yard: metres([t.lat, t.lng], YARD_PT) <= YARD_M && !t.driving }));
  const me = trucks.find(x => x.me);
  // A tractor with its own section: "left for you" and "next for you" mean its own sites until those are done.
  const sec = ui.sections, myId = tablet() ? ui.me.truck.id : L.my_truck;
  const own = sec && mine.includes('plow') ? sites.filter(x => sec.map[x.s.id] === myId && x.left.length) : [];
  const ownAny = !!sec && mine.includes('plow') && sites.some(x => sec.map[x.s.id] === myId);
  return { L, S, open, mine, sites, trucks, me, own, ownAny, saltWaits, leftCount: sites.filter(x => x.left.length).length };
}

// The recommended route: every site ready for you, in the order that is the least driving, from where your truck is now.
// Worked out on the phone with the Barrie roads it already has. It is worked out again when a site is done or a new one is ready.
// A site you just drove away from is off the route (GPS may take 5 minutes to say it's done); "Not yet" puts it back.
function planFor(d) {
  if (!d.open || !d.mine.length || !window.JWGRoute || !JWGRoute.ready) return null;
  const gone = id => geo.gone && Date.now() - geo.gone[id] < 15 * 60000;
  const all = (d.own.length ? d.own : d.sites).filter(x => x.left.length && !x.wait && !gone(x.s.id));
  const salt = needSalt(d); // out of salt: the route goes by the depot first
  const key = all.map(x => x.s.id).sort().join() + (salt ? salt.id : '');
  if (!all.length) return (geo.plan = null);
  if (!geo.plan || geo.plan.key !== key) {
    const start = salt ? [salt.lat, salt.lng] : routeFrom(d), pts = all.map(x => x.ll), far = (t, m) => t == null ? m / 400 : t; // no road found: as the crow flies, slowly
    const first = JWGRoute.times(start, pts).map((t, i) => far(t, metres(start, pts[i])));
    const T = pts.map(p => JWGRoute.times(p, pts).map((t, i) => far(t, metres(p, pts[i]))));
    const best = bestOrder(first, T), legs = best.slice(1).map((n, i) => JWGRoute.route(pts[best[i]], pts[n]));
    if (salt) legs.unshift(JWGRoute.route(start, pts[best[0]]));
    geo.plan = { key, ids: best.map(i => all[i].s.id), legs, metres: legs.reduce((a, l) => a + (l ? l.metres : 0), 0), minutes: legs.reduce((a, l) => a + (l ? l.minutes : 0), 0), leg: null, salt };
  }
  const pl = geo.plan, c = d.sites.find(x => x.s.id === pl.ids[0]);
  if (!pl.leg || metres(pl.leg.from, routeFrom(d)) > 40) pl.leg = pl.salt ? findRoute(d, { s: { id: pl.salt.id }, ll: [pl.salt.lat, pl.salt.lng] }) : findRoute(d, c);
  return pl;
}
// Your truck ran out (or you pressed "Get salt next") and hasn't been to the depot since.
function needSalt(d) {
  const p = (d.L.depots || [])[0]; if (!p || !d.mine.includes('salt')) return null;
  const out = Math.max(geo.saltNext || 0, ...d.sites.map(x => x.s.steps.salt.skip).filter(k => k && k.mine && k.reason === RAN_OUT).map(k => Date.parse(k.at)));
  return out > (geo.haveSalt || 0) && !p.visits.some(v => v.truck_id === d.L.my_truck && Date.parse(v.depart) > out) ? p : null;
}
// The least driving through them all, ending anywhere: take the closest next, from several starts, then keep moving stops around while that saves time.
function bestOrder(first, T) {
  const n = first.length, cost = o => o.reduce((a, x, i) => a + (i ? T[o[i - 1]][x] : first[x]), 0);
  let win = null, low = Infinity;
  for (const s0 of first.map((t, i) => i).sort((a, b) => first[a] - first[b]).slice(0, 6)) {
    let o = [s0];
    while (o.length < n) { const at = o[o.length - 1]; let nx = -1; for (let i = 0; i < n; i++) if (!o.includes(i) && (nx < 0 || T[at][i] < T[at][nx])) nx = i; o.push(nx); }
    let c = cost(o), better = true;
    while (better) {
      better = false;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const cut = o.slice(i, j + 1), rest = [...o.slice(0, i), ...o.slice(j + 1)];
        const tries = [[...o.slice(0, i), ...cut.slice().reverse(), ...o.slice(j + 1)]]; // turn a stretch around
        if (j === i + 1) for (let k = 0; k < n; k++) { const one = o.filter((_, q) => q !== i); one.splice(k, 0, o[i]); tries.push(one); } // move one stop
        if (j - i < 3) for (let k = 0; k <= rest.length; k++) tries.push([...rest.slice(0, k), ...cut, ...rest.slice(k)]); // move two or three together
        for (const t of tries) { const q = cost(t); if (q < c - 1e-6) { o = t; c = q; better = true; } }
      }
    }
    if (c < low) { low = c; win = o; }
  }
  return win;
}

// The site the card shows: the one you tapped, or else the first stop on your route (the closest one until the roads have loaded).
function cardSite(d) {
  if (geo.sel && geo.sel.site) return d.sites.find(x => x.s.id === geo.sel.site) || null;
  const pl = planFor(d);
  if (pl) return { ...d.sites.find(x => x.s.id === pl.ids[0]), next: true };
  if (!d.me || !d.leftCount) return null;
  let best = null;
  const pool = (d.own.length ? d.own : d.sites).filter(x => x.left.length), ready = pool.filter(x => !x.wait);
  for (const x of ready.length ? ready : pool) { const m = metres([d.me.t.lat, d.me.t.lng], x.ll); if (!best || m < best.m) best = { ...x, m }; }
  return best && { ...best, next: true };
}

const JOB = { plow: 'Plow', walk: 'Walks', salt: 'Salt' };
// Where a machine is, in words, from its GPS.
function whereIs(d, x) {
  if (x.stale || x.yard) return '';
  const at = x.t.driving && x.t.speed >= 15 ? null : d.sites.map(q => ({ q, m: metres([x.t.lat, x.t.lng], q.ll) })).filter(q => q.m <= HERE_M).sort((a, b) => a.m - b.m)[0];
  return at ? `at ${at.q.s.name}` : x.t.driving ? 'driving' : '';
}
// What has happened at a site, for its pin: orange P = plowed, blue S = salted, an empty pin = not plowed yet.
// A plow driver's map is about plowing only, and a walks crew sees purple W instead: everyone's pins are about their own job. gps: seen by GPS, nobody pressed it (a dashed edge).
const PIN = { plow: ['P', '#e8750a', 'Plowed'], salt: ['S', '#1d6bf0', 'Salted'], walk: ['W', '#7c3aed', 'Walks done'], free: ['–', '#64756b', 'Not needed'], todo: ['!', '#d92d20', 'Not done'] }; // free = doesn't get it, or doesn't need it tonight. todo = still to do, in red so nobody misses it
const jobOf = d => d.mine.length === 1 ? d.mine[0] : ''; // '' = looking at everything
const pinSteps = d => ({ plow: ['plow'], walk: ['walk'] })[jobOf(d)] || ['salt', 'plow'];
function pinOf(d, s) {
  const k = pinSteps(d).find(q => s.steps[q].at || gpsDone(s.steps[q]));
  if (pinSteps(d).includes('salt') && k !== 'salt' && unsalted(s) && (k || jobOf(d) === 'salt')) return { k: 'free', gps: false };
  if (!k && d.open) return { k: jobOf(d) && !s.steps[jobOf(d)].need ? 'free' : 'todo', gps: false };
  return k ? { k, gps: !s.steps[k].at } : null;
}
// A plow or walks driver's red pin is their own job; on everyone else's map it waits for a plow.
const todoWord = (d, s) => ['plow', 'walk'].includes(jobOf(d)) ? 'Not done' : !s || s.steps.plow.need ? 'Not plowed' : 'Needs salt';
function geojson(d) {
  const f = (ll, p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [ll[1], ll[0]] }, properties: p });
  const pl = planFor(d);
  const sites = d.sites.map(x => { const p = pinOf(d, x.s), n = pl ? pl.ids.indexOf(x.s.id) + 1 : 0; return f(x.ll, { n: n ? String(n) : '', id: x.s.id, name: x.s.name, pin: p ? `pin-${p.k}${p.gps ? '-gps' : ''}` : 'pin-none',
    step: p ? p.k : 'none', word: p ? p.k === 'todo' ? todoWord(d, x.s) : PIN[p.k][2] : 'Not yet', sort: !p ? 1 : p.k === 'todo' ? jobOf(d) === 'salt' ? 9 : 100 - n : p.k === 'plow' ? 50 - n : 2 }); }); // what is left for you lies on top, and its name goes on first
  // A bubble opens toward the middle of the map, so it doesn't run off the edge or under the buttons.
  const side = x => geo.map && geo.map.project([x.t.lng, x.t.lat]).x > geo.map.getContainer().clientWidth * .5 ? 'left' : 'right';
  const trucks = d.trucks.map(x => f([x.t.lat, x.t.lng], {
    id: x.t.id, me: x.me, does: x.t.does || '', stale: x.stale, driving: !!x.t.driving && !x.stale, bearing: x.t.bearing || 0,
    label: x.me ? 'You' : x.t.name, where: whereIs(d, x), side: side(x), bub: x.me ? 'me' : x.yard || x.stale ? '' : 'on', sort: x.me ? 0 : 1 }));
  return { sites: { type: 'FeatureCollection', features: sites }, trucks: { type: 'FeatureCollection', features: trucks } };
}

const depotGeo = d => ({ type: 'FeatureCollection', features: (d.L.depots || []).map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
  properties: { id: p.id, name: p.name, word: p.visits.length ? `${p.visits.length} refill${p.visits.length === 1 ? '' : 's'}` : 'Salt' } })) });
// Map pictures, drawn here so there is nothing to download: a truck seen from above (nose up, turned by its heading)
// and a white check mark for finished sites.
async function svgImage(w, h, body) {
  const img = new Image(w, h);
  img.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);
  await img.decode();
  return img;
}
const truckSvg = fill => `<g stroke="#fff" stroke-width="3.5" stroke-linejoin="round"><rect x="19" y="24" width="26" height="32" rx="5" fill="${fill}"/>
  <path d="M21 24V15q0-8 11-8t11 8v9Z" fill="${fill}"/></g><rect x="25" y="12" width="14" height="7" rx="2.5" fill="#fff" opacity=".9"/>`;
// Vehicles are small machines seen from above, nose up, turned to their heading, in the colour of their job (the list's step colours):
// an orange tractor plows, a blue dump truck salts, a purple pickup does walks. You are the blue arrow.
const OUT = 'stroke="#fff" stroke-width="3" stroke-linejoin="round"', TYRE = '#172720', GLASS = '<rect fill="#091a13" opacity=".6"';
const VEHICLE = {
  plow: c => `<g ${OUT}><rect x="9" y="33" width="12" height="23" rx="4" fill="${TYRE}"/><rect x="43" y="33" width="12" height="23" rx="4" fill="${TYRE}"/><rect x="15" y="9" width="8" height="14" rx="3" fill="${TYRE}"/><rect x="41" y="9" width="8" height="14" rx="3" fill="${TYRE}"/>
    <rect x="26" y="5" width="12" height="28" rx="4" fill="${c}"/><rect x="20" y="29" width="24" height="25" rx="5" fill="${c}"/></g>${GLASS} x="24" y="33" width="16" height="15" rx="3"/>`,
  salt: c => `<g ${OUT}><rect x="21" y="4" width="22" height="17" rx="6" fill="${c}"/><rect x="18" y="21" width="28" height="39" rx="4" fill="${c}"/></g>${GLASS} x="24.500" y="8" width="15" height="6" rx="2"/><rect x="23" y="26" width="18" height="29" rx="2" fill="#fff" opacity=".35"/>`,
  walk: c => `<g ${OUT}><rect x="21" y="6" width="22" height="52" rx="7" fill="${c}"/></g>${GLASS} x="24.500" y="19" width="15" height="7" rx="2"/>${GLASS} x="24.500" y="31" width="15" height="4" rx="1.500"/><rect x="25" y="39" width="14" height="15" rx="2" fill="#000" opacity=".28"/>`,
};
const ME_SVG = `<path d="M32 5 54 56 32 45 10 56Z" fill="${C.me}" stroke="#fff" stroke-width="4.5" stroke-linejoin="round"/>`;

async function buildLayers() {
  const N = geo.night, m = geo.map, bold = ['Noto Sans Bold'], d = geojson(mapData());
  const halo = N ? '#0f1d17' : '#fff', ring = N ? '#0f1d17' : '#fff';
  const pics = { 'jwg-plow': await svgImage(64, 64, VEHICLE.plow('#f59e0b')), 'jwg-salt': await svgImage(64, 64, VEHICLE.salt('#3b82f6')), 'jwg-walk': await svgImage(64, 64, VEHICLE.walk('#8b5cf6')),
    'jwg-other': await svgImage(64, 64, VEHICLE.walk(N ? '#7d9b8e' : '#466357')), 'jwg-me': await svgImage(64, 64, ME_SVG), 'pin-depot': await svgImage(72, 72, '<rect x="10" y="10" width="52" height="52" rx="14" fill="#fff" stroke="#1c4fcb" stroke-width="5"/><path d="M17 51q7-4 11-14q4-10 8-10t8 10q4 10 11 14z" fill="#1c4fcb"/>'), 'pin-n': await svgImage(44, 44, '<circle cx="22" cy="22" r="20" fill="#fff" stroke="#0b1512" stroke-width="3"/>'), 'pin-none': await svgImage(72, 72, `<circle cx="36" cy="36" r="17" fill="${N ? '#1f3a2e' : '#fff'}" stroke="${N ? '#b9c9c1' : '#55635c'}" stroke-width="6"/>`) };
  for (const k in PIN) for (const gps of [false, true]) pics[`pin-${k}${gps ? '-gps' : ''}`] = await svgImage(72, 72, `<circle cx="36" cy="36" r="33" fill="${PIN[k][1]}"/><circle cx="36" cy="36" r="29" fill="none" stroke="#fff" stroke-width="5"${gps ? ' stroke-dasharray="11 7.2"' : ''}/>
    <text x="36" y="49.500" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="900" font-size="37" fill="#fff">${PIN[k][0]}</text>`);
  if (geo.ready || m !== geo.map || m.getSource('sites')) return; // built already, or the map was swapped while the pictures loaded
  for (const k in pics) if (!m.hasImage(k)) m.addImage(k, pics[k], { pixelRatio: 2 });
  // The bubble behind a machine's name: a rounded box that stretches to fit the words.
  for (const [k, fill, edge] of [['on', N ? '#255d45' : '#ffffff', N ? '#93d0b5' : '#aaccbd'], ['me', '#2563eb', '#ffffff']])
    if (!m.hasImage('bub-' + k)) m.addImage('bub-' + k, await svgImage(80, 80, `<rect x="3" y="3" width="74" height="74" rx="28" fill="${fill}" stroke="${edge}" stroke-width="4"/>`), { pixelRatio: 2, stretchX: [[36, 44]], stretchY: [[36, 44]], content: [20, 14, 60, 66] });
  m.addSource('sites', { type: 'geojson', data: d.sites });
  m.addSource('trucks', { type: 'geojson', data: d.trucks });
  // The Directions line: under every pin, bright and thick, with a dark edge so it reads on any street colour.
  m.addSource('route', { type: 'geojson', data: routeGeo(null) });
  m.addSource('plan', { type: 'geojson', data: planGeo(null) });
  const rl = { 'line-cap': 'round', 'line-join': 'round' }, rw = k => ['interpolate', ['linear'], ['zoom'], 10, 4 * k, 15, 8 * k, 18, 13 * k];
  m.addLayer({ id: 'plan', type: 'line', source: 'plan', layout: rl, paint: { 'line-color': N ? '#4fd8ff' : '#1667d9', 'line-width': rw(.55), 'line-opacity': .6 } }); // the stops after the next one
  m.addLayer({ id: 'route-case', type: 'line', source: 'route', layout: rl, paint: { 'line-color': N ? '#02060f' : '#0b2a66', 'line-width': rw(1.7) } });
  m.addLayer({ id: 'route', type: 'line', source: 'route', layout: rl, paint: { 'line-color': N ? '#4fd8ff' : '#2f9bff', 'line-width': rw(1) } });
  const big = innerWidth >= 700; // truck tablets: bigger labels
  const z = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 15, b];
  m.addLayer({ id: 'site-sel', type: 'circle', source: 'sites', filter: ['==', ['get', 'id'], ''],
    paint: { 'circle-radius': z(18, 26), 'circle-color': C.need, 'circle-opacity': .25 } });
  // The site on the card (the next one for you, or the one you tapped) pulses.
  (function pulse() {
    if (m !== geo.map) return;
    requestAnimationFrame(pulse);
    if (!geo.ready || ui.view !== 'snow' || !ui.snowMap || CALM.matches || document.visibilityState !== 'visible') return;
    const k = (performance.now() % 1700) / 1700;
    m.setPaintProperty('site-sel', 'circle-radius', 12 + k * 26); m.setPaintProperty('site-sel', 'circle-opacity', .5 * (1 - k));
  })();
  m.addLayer({ id: 'site', type: 'symbol', source: 'sites', layout: { 'icon-image': ['get', 'pin'], 'icon-size': z(big ? .9 : .72, big ? 1.35 : 1.15),
    'icon-allow-overlap': true, 'symbol-sort-key': ['get', 'sort'] } });
  // Its number on your route, on the corner of the pin.
  m.addLayer({ id: 'site-n', type: 'symbol', source: 'sites', filter: ['!=', ['get', 'n'], ''], layout: { 'icon-image': 'pin-n', 'icon-size': big ? 1.15 : .9, 'icon-offset': [17, -17], 'text-field': ['get', 'n'], 'text-font': bold, 'text-size': big ? 17 : 13,
    'text-offset': big ? [1.15, -1.15] : [1.18, -1.18], 'icon-allow-overlap': true, 'text-allow-overlap': true, 'symbol-sort-key': ['get', 'sort'] }, paint: { 'text-color': '#0b1512' } });
  // Where the salt comes from.
  m.addSource('depots', { type: 'geojson', data: depotGeo(mapData()) });
  m.addLayer({ id: 'depot', type: 'symbol', source: 'depots', layout: { 'icon-image': 'pin-depot', 'icon-size': z(big ? .95 : .8, big ? 1.3 : 1.15), 'icon-allow-overlap': true,
    'text-field': ['format', ['get', 'name'], {}, '\n', {}, ['get', 'word'], { 'font-scale': .95, 'text-color': N ? '#8fbcff' : '#1550c0' }], 'text-font': bold, 'text-size': big ? 20 : 15, 'text-anchor': 'top', 'text-offset': [0, 1.35], 'text-optional': true },
    paint: { 'text-color': N ? '#fff' : '#14241c', 'text-halo-color': halo, 'text-halo-width': 2 } });
  // Sites go by the names the crew knows them by (the codes are only the list's index), with what happened there under it.
  m.addLayer({ id: 'site-label', type: 'symbol', source: 'sites', filter: ['any', ['!=', ['get', 'step'], 'none'], ['>=', ['zoom'], 12.5]],
    layout: { 'text-field': ['format', ['get', 'name'], {}, '\n', {}, ['get', 'word'], { 'font-scale': .95, 'text-color': ['match', ['get', 'step'], 'plow', N ? '#ffb368' : '#b45309', 'salt', N ? '#8fbcff' : '#1550c0', 'walk', N ? '#c9b3ff' : '#6425d0', 'todo', N ? '#ff9a90' : '#b42318', N ? '#b9c6be' : '#55635c'] }],
      'text-font': bold, 'text-size': big ? 20 : 15, 'text-variable-anchor': ['top', 'bottom', 'left', 'right'], 'text-radial-offset': 1.5, 'text-justify': 'auto', 'text-max-width': 10, 'symbol-sort-key': ['-', 0, ['get', 'sort']] },
    paint: { 'text-color': N ? '#fff' : '#14241c', 'text-halo-color': halo, 'text-halo-width': 2 } }, 'site'); // under the pins, so a name never covers a pin or its number
  m.addLayer({ id: 'truck-me-ring', type: 'circle', source: 'trucks', filter: ['==', ['get', 'me'], true],
    paint: { 'circle-radius': 24, 'circle-color': C.me, 'circle-opacity': .18 } });
  m.addLayer({ id: 'truck', type: 'circle', source: 'trucks', filter: ['==', ['get', 'yard'], true], paint: {
    'circle-radius': ['case', ['==', ['get', 'me'], true], 14, ['==', ['get', 'yard'], true], 15, 11],
    'circle-color': ['case', ['==', ['get', 'me'], true], C.me, ['==', ['get', 'yard'], true], N ? '#2f6b4a' : '#123d2a', N ? '#4b685c' : C.truck],
    'circle-opacity': ['case', ['==', ['get', 'stale'], true], .4, 1],
    'circle-stroke-color': N ? '#e8ece9' : '#fff', 'circle-stroke-width': 3 } });
  // Your own arrow sits exactly where you are. Any other machine stands just beside its spot, so the site's pin under it still shows.
  for (const [id, mine, off] of [['truck-others', false, [20, 20]], ['truck-icon', true, [0, 0]]]) m.addLayer({ id, type: 'symbol', source: 'trucks', filter: ['all', ['!=', ['get', 'yard'], true], ['==', ['get', 'me'], mine]],
    layout: { 'icon-image': ['case', ['==', ['get', 'me'], true], 'jwg-me', ['match', ['get', 'does'], 'plow', 'jwg-plow', 'salt', 'jwg-salt', 'walk', 'jwg-walk', 'jwg-other']],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 10, big ? 1 : .85, 14, big ? 1.5 : 1.25, 18, big ? 1.5 : 1.25], 'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
    paint: { 'icon-translate': off, 'icon-opacity': ['case', ['==', ['get', 'stale'], true], .45, 1] } });
  m.addLayer({ id: 'yard-count', type: 'symbol', source: 'trucks', filter: ['==', ['get', 'yard'], true],
    layout: { 'text-field': ['get', 'count'], 'text-font': bold, 'text-size': big ? 18 : 15, 'text-allow-overlap': true },
    paint: { 'text-color': '#fff' } });
  // The spots a bubble may take around its machine, first choice first; one that fits nowhere waits until you zoom in.
  const o = 1.9, at = { left: [o, 0], right: [-o, 0], top: [0, o], bottom: [0, -o], 'top-left': [o * .7, o * .7], 'top-right': [-o * .7, o * .7], 'bottom-left': [o * .7, -o * .7], 'bottom-right': [-o * .7, -o * .7] };
  const spots = (a, b) => [a, `top-${a}`, `bottom-${a}`, 'bottom', 'top', b].flatMap(k => [k, at[k]]);
  const words = ['case', ['==', ['get', 'bub'], 'on'], N ? '#fff' : '#113727', '#fff'];
  // Tablets only, and only machines out working: a phone's map is too small, so there a tap on a machine says who and where.
  if (big) m.addLayer({ id: 'truck-label', type: 'symbol', source: 'trucks', filter: ['!=', ['get', 'bub'], ''],
    layout: { 'text-field': ['case', ['==', ['get', 'where'], ''], ['get', 'label'], ['format', ['get', 'label'], {}, '\n', {}, ['get', 'where'], { 'font-scale': .82 }]],
      'text-font': bold, 'text-size': 18, 'text-max-width': 14, 'text-line-height': 1.15,
      'text-variable-anchor-offset': ['match', ['get', 'side'], 'left', ['literal', spots('right', 'left')], ['literal', spots('left', 'right')]], 'text-justify': 'auto',
      'icon-image': ['concat', 'bub-', ['get', 'bub']], 'icon-text-fit': 'both', 'symbol-sort-key': ['get', 'sort'] },
    paint: { 'text-color': words } }, 'site'); // under the sites, so a machine's name goes around a pin and never over it
  // Fat-finger taps: anything within 24 px counts.
  m.on('click', e => {
    const p = e.point, hit = m.queryRenderedFeatures([[p.x - 24, p.y - 24], [p.x + 24, p.y + 24]], { layers: ['truck', 'truck-icon', 'truck-others', 'site', 'depot'] });
    // The dot nearest the finger wins (crowded spots have many within reach).
    const far = f => { const q = m.project(f.geometry.coordinates), o = f.layer.id === 'truck-others' ? 20 : 0; return Math.hypot(q.x + o - p.x, q.y + o - p.y); };
    const best = hit.sort((a, b) => far(a) - far(b))[0];
    geo.sel = !best ? null : best.layer.id === 'site' ? { site: best.properties.id } : best.layer.id === 'depot' ? { depot: best.properties.id } : best.properties.id === 'yard' ? { yard: true } : { truck: best.properties.id };
    render();
  });
  m.on('moveend', redrawMap); // the sides change with the view
  geo.ready = true;
}

// The street map is OpenFreeMap's full-colour "liberty" style: green parks, blue water, named streets, like the maps people know.
// We drop the clutter (small shop icons, transit stops, 3D buildings) and, at night, repaint the same map in dark colours.
function streetStyle(s, night) {
  const drop = ['poi_r20', 'poi_transit', 'building-3d', 'natural_earth'];
  const layers = s.layers.filter(l => !drop.includes(l.id) && !(night && l.paint && l.paint['fill-pattern']));
  if (night) for (const l of layers) {
    const id = l.id, p = l.paint = { ...l.paint }, has = w => id.includes(w);
    if (l.type === 'background') p['background-color'] = '#16271f';
    else if (l.type === 'fill') {
      p['fill-color'] = has('water') ? '#123a50' : has('park') || has('grass') || has('pitch') || has('cemetery') ? '#1d3a2c' : has('wood') ? '#1a3427'
        : has('building') ? '#203a2e' : has('residential') ? '#172a22' : has('aeroway') ? '#1c3128' : '#1a2d25';
      if (p['fill-outline-color']) p['fill-outline-color'] = has('building') ? '#274538' : p['fill-color'];
    } else if (l.type === 'line') {
      p['line-color'] = has('waterway') ? '#123a50' : has('rail') ? '#263b32' : has('boundary') ? '#3a574a' : has('park') ? '#1d3a2c'
        : has('casing') ? '#112019' : has('motorway') ? '#8a7440' : has('trunk_primary') ? '#547265' : has('secondary_tertiary') ? '#446054'
        : has('path') ? '#2b493c' : '#334e42';
    } else if (l.type === 'symbol' && p['text-color']) {
      p['text-color'] = has('water') ? '#7fb0e6' : has('highway-name') ? '#b9c3d3' : has('poi') ? '#9fb7a8' : '#dfe6f0';
      p['text-halo-color'] = '#0f1d17'; p['text-halo-width'] = 1.5;
      if (has('poi')) p['icon-opacity'] = .6;
    }
  }
  return { ...s, layers };
}

// The map lives in one element that is moved into each fresh render, so it never reloads.
function placeMap() {
  const slot = document.getElementById('map-slot');
  if (!slot || !window.maplibregl || !ui.live) return;
  // Day turned to night (or back): start the map again in the other colours.
  // Same when the phone threw the map's drawing away while the app was in the background: it would stay blank.
  if (geo.lost && document.visibilityState !== 'visible') return;
  if (geo.map && (geo.lost || geo.night !== isNight())) { geo.map.remove(); geo.map = null; geo.el = null; geo.ready = false; geo.fitted = false; geo.lost = false; }
  if (!geo.el) {
    geo.night = isNight();
    geo.el = document.createElement('div'); geo.el.className = 'map';
    slot.appendChild(geo.el);
    geo.map = new maplibregl.Map({ container: geo.el, center: [YARD_PT[1], YARD_PT[0]], zoom: 11, attributionControl: { compact: true } });
    geo.map.setStyle('https://tiles.openfreemap.org/styles/liberty', { transformStyle: (_, s) => streetStyle(s, geo.night) });
    { const m = geo.map; m.on('webglcontextlost', () => { if (geo.map !== m) return; geo.lost = true; setTimeout(() => { if (geo.lost && ui.view === 'snow' && !ui.busy) render(); }, 1500); }); }
    for (const ev of ['dragstart', 'zoomstart']) geo.map.on(ev, e => { if (e.originalEvent) geo.hand = Date.now(); });
    geo.map.dragRotate.disable(); geo.map.touchZoomRotate.disableRotation(); geo.map.keyboard.disableRotation();
    geo.map.once('load', async () => {
      { const cs = geo.el.querySelector('.maplibregl-compact-show'); if (cs) cs.classList.remove('maplibregl-compact-show'); } // credits behind the (i)
      await buildLayers(); drawMap();
    });
  } else { slot.appendChild(geo.el); geo.map.resize(); drawMap(); }
}

const redrawMap = () => { if (geo.ready && ui.view === 'snow' && ui.snowMap) drawMap(); };
function drawMap() {
  if (!geo.ready) return;
  const d = mapData(), g = geojson(d), card = cardSite(d);
  geo.map.getSource('sites').setData(g.sites);
  glideTrucks(g.trucks);
  geo.map.setFilter('site-sel', ['==', ['get', 'id'], card ? card.s.id : '']);
  // Directions you asked for, or else your recommended route: the way to the next stop bright, the rest of it thin.
  const asked = routeFor(d, card), pl = planFor(d);
  geo.map.getSource('route').setData(routeGeo(asked || (pl && pl.leg)));
  geo.map.getSource('plan').setData(planGeo(asked ? null : pl));
  // A phone held sideways follows your truck and the next stop by itself. Touch the map and it leaves it alone for 30 seconds.
  const follow = land() && pl && pl.leg && !(geo.sel && geo.sel.site !== pl.ids[0]);
  geo.map.getSource('depots').setData(depotGeo(d));
  if (!geo.fitted && !(ui.snow && ui.snow.loading)) { geo.fitted = true; if (!follow) fitMap(d, true); }
  if (follow && geo.fitted && geo.followed !== pl.leg && Date.now() - (geo.hand || 0) > 30000) { geo.followed = pl.leg; fitRoute(pl.leg); }
}

// Trucks glide from where the map last drew them to where they are now (about 2 seconds). A jump of more than
// about 2 km is not a drive we watched, so that one just appears in its new spot.
function glideTrucks(fc) {
  const map = geo.map, src = map.getSource('trucks'), from = geo.pos || {}, t0 = performance.now();
  const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) >= .025;
  const moves = f => { const a = from[f.properties.id], b = f.geometry.coordinates; return a && (a[0] !== b[0] || a[1] !== b[1]) && !far(a, b); };
  cancelAnimationFrame(geo.raf);
  const put = e => {
    const pos = {};
    src.setData({ ...fc, features: fc.features.map(f => {
      const b = f.geometry.coordinates, a = from[f.properties.id], c = e < 1 && moves(f) ? [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e] : b;
      pos[f.properties.id] = c;
      return c === b ? f : { ...f, geometry: { type: 'Point', coordinates: c } };
    }) });
    geo.pos = pos;
  };
  if (CALM.matches || !fc.features.some(moves)) return put(1);
  (function step(t) {
    if (map !== geo.map) return;
    const k = Math.min(1, (t - t0) / 2000); put(k * (2 - k));
    if (k < 1) geo.raf = requestAnimationFrame(step);
  })(t0);
}

// How far down the floating title reaches on a phone, the iPhone's island included.
const headH = () => { const h = document.querySelector('.map-top'); return h ? h.offsetTop + h.offsetHeight : 60; };
// Show what matters: you and the sites still left for you; if none, every site and truck out working.
function fitMap(d, first) {
  const pts = d.sites.filter(x => x.left.length).map(x => x.ll);
  if (d.me) pts.push([d.me.t.lat, d.me.t.lng]);
  if (pts.length < 2) d.sites.forEach(x => pts.push(x.ll));
  d.trucks.filter(x => !x.stale && !x.yard).forEach(x => pts.push([x.t.lat, x.t.lng]));
  if (!pts.length) pts.push(YARD_PT);
  const lats = pts.map(p => p[0]), lngs = pts.map(p => p[1]);
  geo.map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
    { padding: land() ? { top: 40, bottom: 70, left: 70, right: 130 } : split() ? { top: 70, bottom: 60, left: 50, right: 150 } : { top: headH() + 12, bottom: 75, left: 50, right: 50 }, maxZoom: 15, duration: first ? (CALM.matches ? 0 : 1200) : 600 }); // the first look glides in from the whole town
}

const fShort = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric' });
const seenAt = d => Date.now() - new Date(d) < 6 * 864e5 ? dayTime(d) : fShort.format(new Date(d)); // Thu 11:18 am, or Oct 22

// Directions drawn on our own map (route.js, Barrie roads kept on the phone). geo.route = { id, from, line, metres, minutes }.
const routeGeo = r => ({ type: 'FeatureCollection', features: r ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: r.line } }] : [] });
const planGeo = pl => ({ type: 'FeatureCollection', features: pl ? pl.legs.filter(Boolean).map(l => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.line } })) : [] });
const routeFrom = d => d.me ? [d.me.t.lat, d.me.t.lng] : YARD_PT;
function findRoute(d, c) {
  if (!c || !window.JWGRoute || !JWGRoute.ready) return null;
  const from = routeFrom(d), r = JWGRoute.route(from, c.ll); // from your truck, or from the yard when the app can't see a truck of yours
  return r && r.line.length > 1 ? { id: c.s.id, from, line: r.line, metres: r.metres, minutes: r.minutes } : null;
}
// The route for the card on screen, or nothing. It goes away when the card closes or shows another site, and follows the truck as it moves.
function routeFor(d, c) {
  const r = geo.route; if (!r) return null;
  if (!c || c.s.id !== r.id) return (geo.route = null);
  if (metres(r.from, routeFrom(d)) > 40) geo.route = findRoute(d, c) || r;
  return geo.route;
}
const routeText = r => `${r.metres < 950 ? Math.max(100, Math.round(r.metres / 100) * 100) + ' m' : (r.metres / 1000).toFixed(1) + ' km'}, about ${Math.max(1, Math.round(r.minutes))} min`;
const mapUp = () => scrollTo({ top: 0, behavior: CALM.matches ? 'auto' : 'smooth' }); // on a phone the map may be scrolled away
function fitRoute(r) {
  const xs = r.line.map(p => p[0]), ys = r.line.map(p => p[1]);
  geo.map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: land() ? { top: 60, bottom: 75, left: 75, right: 135 } : { top: 80, bottom: 50, left: 60, right: 60 }, maxZoom: 16, duration: 600 });
}

// The list beside the map can be read two ways: your own way first (a tractor's own sites, or what is left for a salt or walks truck),
// or by area in the order of the book. The choice is remembered on the tablet.
const myDoes = () => { const st = (ui.snow && ui.snow.my_steps) || []; return tablet() ? ui.me.truck.does : st.includes('plow') ? 'plow' : st[0] || ''; };
const listBy = () => localStorage.getItem('jwgcrew.listBy') === 'area' ? 'area' : 'own';
const listToggle = () => `<div class="seg"><button class="${listBy() === 'own' ? 'on' : ''}" data-act="list-by" data-v="own">${['salt', 'walk'].includes(myDoes()) || mapData().open ? "What's left" : 'By tractor'}</button><button class="${listBy() === 'area' ? 'on' : ''}" data-act="list-by" data-v="area">By area</button></div>`;

// Why this person can't tick anything, and the button that fixes it. null = they can (or it's a truck tablet).
function cantTick(d) {
  if (tablet() || !d.S || (d.S.my_steps || []).length) return null;
  const go = (act, label) => `<button class="btn mc-done" data-act="${act}">${label}</button>`;
  if (!ui.me.shift) return { title: 'Clock in to tick sites', text: locked() ? 'Then you can tick sites here.' : 'You pick your vehicle when you clock in. Then you can tick sites here.', btn: go('tab-clock', 'Go to clock in') };
  const t = ui.me.shift.truck, l = locked();
  if (office() === 'always') return { title: "You're set to the office", text: 'You can see every site here. The crews tick them.', btn: '' };
  if (l && t && t.id === l.id) return { title: "This vehicle doesn't do snow sites", text: `The office set you to ${esc(l.name)}. Call them if that's wrong.`, btn: '' };
  if (l) return { title: `You're set to ${esc(l.name)}`, text: 'Switch to it to tick sites.', btn: go('snow-truck', `Switch to ${esc(l.name)}`) };
  return t ? { title: "This vehicle doesn't do snow sites", text: `You're in ${esc(t.name)}. If that's wrong, switch to the one you're driving.`, btn: go('snow-truck', 'Switch vehicle') }
    : { title: office() ? "You're in the office" : 'No vehicle picked', text: `${office() ? 'Driving now? ' : ''}Pick the one you're driving. Then you can tick sites.`, btn: go('snow-truck', 'Pick your vehicle') };
}

const askNext = d => { const pl = planFor(d); if (pl && pl.salt) return ''; const x = pl && d.sites.find(q => q.s.id === pl.ids[0]); return x ? `<p class="mc-note">Next: <b>${esc(x.s.name)}</b>${pl.leg ? `, ${routeText(pl.leg)}` : ''}</p>` : ''; };
// The card at the bottom: one thing at a time, in big type, with big buttons.
function mapCard(d) {
  const err = ui.err ? `<p class="mc-err" role="alert">${esc(ui.err)}</p>` : '';
  const calm = geo.undo && Date.now() - geo.undo.at < 2500; // just ticked one: the next card's button waits a moment, so a double tap can't tick it
  const sel = geo.sel || {};
  if (sel.truck || sel.yard) {
    const t = sel.truck && d.L.trucks.find(x => x.id === sel.truck);
    if (sel.truck && !t) { geo.sel = null; return mapCard(d); }
    const at = t ? whereIs(d, d.trucks.find(x => x.t.id === t.id) || { t, stale: true }) : '';
    const yard = sel.yard ? d.trucks.filter(x => x.yard && !x.me).map(x => x.t.name) : null;
    return `<div class="mc">${err}<button class="mc-x" data-act="map-close" aria-label="Close">Close</button>${yard
      ? `<div class="mc-kick">At the yard</div><div class="mc-name">${yard.length} vehicle${yard.length === 1 ? '' : 's'} parked</div><p class="mc-line">${esc(yard.join(', '))}</p>`
      : `<div class="mc-kick">${JOB[t.does] ? JOB[t.does] + ' truck' : 'Vehicle'}</div><div class="mc-name">${esc(t.name)}</div>
        <p class="mc-line">${t.driving ? `Driving, ${Math.round(t.speed || 0)} km/h` : 'Stopped'}${at.startsWith('at ') ? ' ' + esc(at) : ''} · GPS ${mins(t.at) < 2 ? 'just now' : seenAt(t.at)}</p>`}</div>`;
  }
  // The salt depot: tapped on the map, or the next place to go because your truck is out of salt.
  const pn = !geo.sel && !geo.skip && !geo.unask && !geo.ask && !geo.here && planFor(d), dep = sel.depot ? (d.L.depots || []).find(p => p.id === sel.depot) : pn && pn.salt;
  if (dep) {
    const fresh = geo.cardShown !== dep.id; geo.cardShown = dep.id;
    const next = needSalt(d), first = pn && d.sites.find(q => q.s.id === pn.ids[0]);
    return `<div class="mc${fresh ? ' fresh' : ''}">${err}${sel.depot ? '<button class="mc-x" data-act="map-close" aria-label="Close">Close</button>' : ''}
      <div class="mc-kick">${sel.depot ? 'Salt depot' : 'Get salt'}${pn && pn.leg ? ` · ${routeText(pn.leg)}` : ''}</div><div class="mc-name">${esc(dep.name)}</div>
      ${first && !sel.depot ? `<p class="mc-note">Then: <b>${esc(first.s.name)}</b></p>` : ''}
      <div class="mc-usual"><span>${dep.visits.length ? `<b>${dep.visits.length} refill${dep.visits.length === 1 ? '' : 's'} this run</b>` : 'No refills yet this run'}</span></div>${dep.visits.map(v => `<div class="mc-usual"><span><b>${esc(v.truck)}</b> ${time(v.arrive)}${v.open ? ', still there' : `–${time(v.depart)}`}</span></div>`).join('')}
      ${d.mine.includes('salt') ? next ? `<div class="mc-small"><button class="mc-dir" data-act="salt-no">I have salt</button></div>` : '<div class="mc-btns"><button class="btn mc-done" data-act="salt-next">Get salt next</button></div>' : ''}</div>`;
  }
  // Why can't you do it: one tap on a reason.
  if (geo.skip) {
    const x = d.sites.find(q => q.s.id === geo.skip.id);
    if (!x) geo.skip = null;
    else {
      const fresh = geo.cardShown !== 'skip' + x.s.id; geo.cardShown = 'skip' + x.s.id;
      return `<div class="mc${fresh ? ' fresh' : ''}">${err}<button class="mc-x" data-act="skip-back" aria-label="Back">Back</button>
        <div class="mc-kick">Can't do it</div><div class="mc-name">${esc(x.s.name)}</div>
        <p class="mc-note">Why not? Everyone and the office will see it.</p>
        <div class="mc-why">${SKIP_WHY.map(r => `<button class="btn sm ghost" data-act="skip-pick" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div></div>`;
    }
  }
  // Taking back a tick asks once, because it changes the board for everyone.
  if (geo.unask) {
    const { id, step: k, kind } = geo.unask, x = d.sites.find(q => q.s.id === id), st = x && x.s.steps[k];
    if (!d.open || !st || !(kind === 'again' ? st.again : st.at)) geo.unask = null;
    else {
      const last = kind === 'again' ? st.again.list[st.again.list.length - 1] : st.mark, word = DONE_WORD[k].toLowerCase() + (kind === 'again' ? ' again' : '');
      const fresh = geo.cardShown !== 'un' + id; geo.cardShown = 'un' + id;
      return `<div class="mc${fresh ? ' fresh' : ''}">${err}<div class="mc-kick">Undo</div><div class="mc-name">${esc(x.s.name)}</div>
        <p class="mc-note">Marked ${word}${last ? ` by ${last.mine ? 'you' : esc(last.by)} at ${time(last.at)}` : ''}. Undo it for everyone?</p>
        <div class="mc-btns"><button class="btn mc-done" data-act="un-go">Yes, undo it</button><button class="btn ghost mc-no" data-act="un-keep">Keep it</button></div></div>`;
    }
  }
  // You drove away from a site with your step not ticked.
  if (geo.ask) {
    const x = d.sites.find(q => q.s.id === geo.ask.id), k = geo.ask.step;
    if (!x || !x.left.includes(k) || Date.now() > geo.ask.until) geo.ask = null;
    else {
      const fresh = geo.cardShown !== 'ask' + x.s.id; geo.cardShown = 'ask' + x.s.id;
      return `<div class="mc ask${fresh ? ' fresh' : ''}">${err}
        <div class="mc-kick">You left ${esc(x.s.name)}</div><div class="mc-name">Did you finish it?</div>${askNext(d)}
        <div class="mc-btns"><button class="btn mc-done" data-act="map-done" data-id="${esc(x.s.id)}" data-step="${k}">Yes, ${DONE_WORD[k].toLowerCase()}</button><button class="btn ghost mc-no" data-act="ask-no">Not yet</button></div>
        <div class="mc-small${k === 'salt' ? ' two' : ''}">${k === 'salt' ? `<button class="mc-dir" data-act="no-salt" data-id="${esc(x.s.id)}">Doesn't need salt</button>` : ''}${k === 'salt' && (d.L.depots || []).length ? `<button class="mc-dir" data-act="ran-out" data-id="${esc(x.s.id)}">Ran out of salt</button>` : ''}<button class="mc-dir" data-act="skip-ask" data-id="${esc(x.s.id)}" data-step="${k}">Can't do it</button></div></div>`;
    }
  }
  const c = cardSite(d);
  if (c) {
    const s = c.s, dist = d.me ? km(metres([d.me.t.lat, d.me.t.lng], c.ll)) : '', pl = planFor(d), rt = routeFor(d, c) || (pl && !pl.salt && pl.ids[0] === s.id ? pl.leg : null);
    const status = STEPS.filter(([k]) => s.steps[k].need).map(([k, n]) => `<span class="${s.steps[k].at ? 'y' : s.steps[k].skip ? 'k' : ''}">${n}: <b>${stepLine(s.steps[k])}</b></span>`).join('');
    // No run on: your step can still be ticked, and that first tick starts the run for everyone.
    const start = d.open ? [] : STEPS.filter(([k]) => ((d.S && d.S.my_steps) || []).includes(k) && s.steps[k].need).map(([k]) => k);
    const fresh = geo.cardShown !== s.id; geo.cardShown = s.id;
    const here = geo.here && geo.here.id === s.id;
    // The office turned salt off here, but it can still be salted on a bad night.
    const can = d.open ? jobOf(d) === 'salt' && !s.steps.salt.need && !s.steps.salt.at ? ['salt'] : c.todo : start, cant = can.find(k => !s.steps[k].skip), skipped = can.find(k => s.steps[k].skip);
    const again = d.open ? d.mine.filter(k => s.steps[k].need && s.steps[k].at && !(s.steps[k].mark && s.steps[k].mark.wait)) : [];
    const ticked = d.open ? d.mine.filter(k => s.steps[k].need && s.steps[k].at) : []; // your step, whoever ticked it
    const edit = ui.sections && ui.sections.can_edit;
    const note = s.note || edit ? `<div class="mc-usual mc-sn"><span>${s.note ? `Note: <b>${esc(s.note)}</b>` : 'No note for this site'}</span>${edit ? `<button data-act="note-edit" data-id="${esc(s.id)}">${s.note ? 'Change' : 'Add a note'}</button>` : ''}</div>` : '';
    const doneBtns = can.map(k => `<button class="btn mc-done" data-act="map-done" data-id="${esc(s.id)}" data-step="${k}"${calm ? ' disabled' : ''}>${DID_WORD[k]}</button>`).join('');
    // Started it but the truck went empty: one tap, here or on a site GPS already calls salted. Anywhere else it is under More.
    const ran = (d.L.depots || []).length > 0 && can.includes('salt') && !s.steps.salt.skip ? `<button class="mc-dir" data-act="ran-out" data-id="${esc(s.id)}">Ran out of salt</button>` : '';
    // The driver looked and it doesn't need any: their call, for this run.
    const noSalt = d.open && can.includes('salt') && !unsalted(s) ? `<button class="mc-dir" data-act="no-salt" data-id="${esc(s.id)}">Doesn't need salt</button>` : '';
    const redo = s.steps.salt.skip && s.steps.salt.skip.reason === RAN_OUT ? `<p class="mc-note">Ran out of salt here at ${time(s.steps.salt.skip.at)}. Go back and finish it.</p>` : '';
    const no = cantTick(d);
    // The card is the name and the button; everything else is behind More, so the map and the list get the room (tablets too).
    const slim = doneBtns && geo.more !== s.id, moreBtn = doneBtns ? `<button class="btn ghost mc-more" data-act="map-more" data-id="${esc(s.id)}" aria-expanded="${!slim}">${slim ? 'More' : 'Less'}</button>` : '';
    return `<div class="mc${fresh ? ' fresh' : ''}${slim ? ' slim' : ''}">${err}${c.next ? '' : '<button class="mc-x" data-act="map-close" aria-label="Close">Close</button>'}
      <div class="mc-kick">${here ? "You're here" : c.next ? pl ? 'Next stop' : 'Next for you' : c.wait ? 'Not plowed yet' : c.left.length ? 'Needs you' : jobOf(d) === 'salt' && unsalted(s) ? 'No salt needed' : c.skip ? 'Skipped' : s.done_at ? 'Done' : c.gps ? 'Done by GPS, not ticked' : 'Site'}${here ? '' : rt ? ` · ${routeText(rt)}${d.me ? '' : ' from the yard'}` : dist ? ` · ${dist} away` : ''}</div>
      <div class="mc-name">${esc(s.name)}</div>
      ${slim ? (s.note ? `<div class="mc-usual"><span>Note: <b>${esc(s.note)}</b></span></div>` : '') : `<div class="mc-steps">${status}</div>${note}${usualLine(s)}${visitLines(s)}`}
      ${redo}${d.open ? '' : `<p class="mc-note">${start.length ? 'No run is on. Your tick starts tonight\'s run for everyone.' : d.S.callout ? 'The last run is over.' : 'No run is on.'}</p>`}
      ${doneBtns ? `<div class="mc-btns">${doneBtns}${moreBtn}</div>` : no ? `<p class="mc-note">${no.title}. ${no.text}</p><div class="mc-btns">${no.btn}</div>` : ''}
      ${slim ? (noSalt || ran) && (here || c.gps) ? `<div class="mc-small two">${noSalt}${ran}</div>` : '' : `<div class="mc-small">${noSalt}${ran}${again.map(k => `<button class="mc-dir" data-act="again-do" data-id="${esc(s.id)}" data-step="${k}"${calm ? ' disabled' : ''}>${DONE_WORD[k]} again</button>`).join('')}${
        cant ? `<button class="mc-dir" data-act="skip-ask" data-id="${esc(s.id)}" data-step="${cant}">Can't do it</button>` : ''}${
        skipped ? `<button class="mc-dir" data-act="skip-undo" data-id="${esc(s.id)}" data-step="${skipped}">${s.steps[skipped].skip.reason === RAN_OUT ? 'It was finished' : s.steps[skipped].skip.reason === NO_NEED ? 'It does need salt' : 'Undo "can\'t do it"'}</button>` : ''}${
        ticked.map(k => `<button class="mc-dir" data-act="un-ask" data-id="${esc(s.id)}" data-step="${k}"${calm ? ' disabled' : ''}>Undo ${DONE_WORD[k].toLowerCase()}${s.steps[k].again ? ' again' : ''}</button>`).join('')}<button class="mc-dir" data-act="map-route">Directions</button>${split() ? '' : '<button class="mc-dir" data-act="map-all">Show all sites</button>'}</div>`}</div>`;
  }
  geo.cardShown = null;
  if (err && (!d.open || !d.S)) return `<div class="mc">${err}</div>`; // the list didn't load: say so, even with no run on
  const no = cantTick(d);
  if (no) return `<div class="mc why">${err}<div class="mc-name">${no.title}</div><p class="mc-note">${no.text}</p><div class="mc-btns">${no.btn}</div></div>`;
  if (!d.open) return ''; // no run on: nothing to say, the map and the list are the screen
  const msg = d.mine.length && !d.leftCount ? 'Nothing left for you. Every site has your step done.'
    : d.mine.length ? 'Tap a site to tick it off.'
    : 'Tap a site or a vehicle to see it.';
  return `<div class="mc"><p class="mc-line">${msg}</p></div>`;
}

const SKIP_WHY = ['Car in the way', 'Gate locked', 'Called to another site', 'Machine trouble', 'Other reason'];
// One step in words: when it was ticked (and again), or that someone couldn't do it, or that a truck stopped but nobody pressed.
const stepLine = st => st.at ? time(st.at) + (st.mark && st.mark.wait ? ' · waiting for signal' : '') + (st.again ? ` · again ${time(st.again.at)}${st.again.n > 1 ? ` (${st.again.n + 1} times)` : ''}` : '')
  : st.skip ? `${st.skip.reason === RAN_OUT ? 'ran out of salt' : st.skip.reason === NO_NEED ? 'not needed' : `skipped · ${esc(st.skip.reason)}`} · ${esc(st.skip.by)} ${time(st.skip.at)}`
  : st.gps ? st.auto ? `GPS, not ticked · ${esc(st.gps.truck)} ${time(st.gps.at)} to ${time(st.gps.depart)}` : `not confirmed · ${esc(st.gps.truck)} here ${time(st.gps.at)}` : 'not yet';

// The tractor that usually plows a site (sections). It only orders the list; anyone who plows can tick any site.
const secName = id => { const t = ui.sections && ui.sections.trucks.find(q => q.id === id); return t ? t.name : 'Another tractor'; };
// Which trucks stopped at a site, and for how long (phone card, behind More).
const visitLines = s => (s.visits || []).map(v => {
  const m = v.open ? mins(v.arrive) : v.min;
  return `<div class="mc-usual"><span><b>${esc(v.truck)}</b> ${time(v.arrive)}${v.open ? ', still there' : `–${time(v.depart)}`} · ${m < 1 ? `${Math.round(m * 60)} sec` : `${Math.round(m)} min`}${v.counts || v.open ? '' : ' (too short to count)'}</span></div>`;
}).join('');
function usualLine(s) {
  const sec = ui.sections, id = sec && sec.map[s.id];
  if (!sec || !s.steps.plow.need || (!id && !sec.can_edit)) return '';
  return `<div class="mc-usual"><span>Usual tractor: <b>${id ? esc(secName(id)) : 'none set'}</b></span>${sec.can_edit ? `<button data-act="sec-edit" data-id="${esc(s.id)}">Change</button>` : ''}</div>`;
}

// The list beside the map (truck tablets, and wide screens held sideways): every site with its steps and who is there now.
// A plow tractor sees its own sites first, then each other tractor's; everyone else sees what still needs them first, closest first.
// A tap shows the site on the map and in the card. On a phone it runs on under the card, which stays at the top as you scroll.
function mapList(d) {
  const mine = (d.trucks.find(x => x.me) || { t: {} }).t.name, hereNow = s => !s.now || !s.now.length ? '' : s.now.some(v => v.truck === mine) ? "You're here" : `${esc(s.now[0].truck)} here now`;
  if (!d.S) return '';
  const sel = geo.sel && geo.sel.site, far = x => d.me ? metres([d.me.t.lat, d.me.t.lng], x.ll) : 0;
  const sec = ui.sections, myId = tablet() ? ui.me.truck.id : d.L.my_truck, by = listBy();
  // Needs you now, then waiting (a salt truck's sites that aren't plowed yet), then the rest, then done.
  const pl = planFor(d), stop = x => pl ? pl.ids.indexOf(x.s.id) : -1, turn = (p, q) => (stop(p) + 1 || 99) - (stop(q) + 1 || 99);
  const restRank = x => x.left.length ? (x.wait ? 1 : 0) : x.s.done_at || x.mineDone || x.gps ? 3 : 2;
  const rank = x => { const l = litOf(x.s.id); return l && l.rank !== undefined ? l.rank : (ranks[x.s.id] = (d.open ? jobRank : restRank)(x)); }; // a lit row stays put
  const order = xs => xs.map((x, i) => ({ x, i, r: rank(x), m: far(x) })).sort((p, q) => p.r - q.r || (p.r ? 0 : turn(p.x, q.x)) || (p.r < 2 ? p.m - q.m : 0) || p.i - q.i).map(o => o.x);
  const count = (n, of, word) => d.open ? `${n} of ${of} ${word}` : `${of} site${of === 1 ? '' : 's'}`;
  const row = x => {
    const s = x.s, lit = litRow(s.id), g = SNOW_GROUPS.find(q => q[0] === s.group), uid = by === 'area' && sec && s.steps.plow.need && sec.map[s.id];
    const pills = STEPS.filter(([k]) => s.steps[k].need).map(([k, name]) => `<i class="st-${k}${s.steps[k].at ? ' y' : s.steps[k].skip ? ' k' : gpsDone(s.steps[k]) ? ' g' : ''}">${s.steps[k].at ? DONE_WORD[k] + (s.steps[k].again ? ' x' + (s.steps[k].again.n + 1) : '') : s.steps[k].skip ? s.steps[k].skip.reason === RAN_OUT ? 'Not finished' : s.steps[k].skip.reason === NO_NEED ? 'No salt needed' : "Can't" : gpsDone(s.steps[k]) ? `${DONE_WORD[k]} · GPS` : name}</i>`).join('');
    const now = hereNow(s) ? `<em class="ml-now">${hereNow(s)}</em>` : '';
    const why = s.steps.salt.skip && s.steps.salt.skip.reason === RAN_OUT ? '<em class="ml-skip">Ran out of salt, go back</em>' : x.skip ? `<em class="ml-skip">${CANT[x.skip.k][0].toUpperCase() + CANT[x.skip.k].slice(1)}: ${esc(x.skip.reason)}</em>` : '';
    const who = uid ? `<u class="ml-who${uid === myId ? ' me' : ''}">${uid === myId ? 'Yours to plow' : 'Plows: ' + esc(secName(uid))}</u>` : '';
    const end = s.done_at ? '<span class="ml-end ok"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Done</span>'
      : x.gps && !x.left.length ? '<span class="ml-end gps"><b>GPS</b>Not ticked</span>' : x.wait ? '<span class="ml-end wait">Not plowed</span>' : stop(x) >= 0 ? `<span class="ml-end stop"><i>${stop(x) + 1}</i></span>` : x.left.length ? '<span class="ml-end need">Needs you</span>' : x.skip ? '<span class="ml-end skip">Skipped</span>' : x.mineDone ? '<span class="ml-end ok">Yours done</span>' : '';
    return `<button class="ml${sel === s.id ? ' on' : ''}${x.left.length ? ' left' : s.done_at || x.mineDone ? ' ok' : x.gps ? ' gps' : ''}${lit ? lit.cls : ''}" data-act="map-pick" data-id="${esc(s.id)}"><span class="sn-code" style="background:${g ? g[2] : '#566'}">${esc(s.code)}</span><span class="ml-body"><span class="ml-name">${esc(s.name)}</span>${lit ? lit.text : `${who}${now}${why}<span class="ml-steps">${pills}</span>`}</span>${lit ? lit.icon : end}</button>`;
  };
  // While a run is on, everyone's list is about their own job: what to do on top, what is done at the very bottom (solid colour, crossed out).
  // Each row has the same pin, colour and number as on the map. What the others did there is a small word after it.
  const job = jobOf(d), salter = job === 'salt', TODO = { plow: 'Needs plowing', walk: 'Needs walks', salt: 'Needs salt' };
  const did = (s, k) => !!s.steps[k].at || gpsDone(s.steps[k]), saltRun = d.S.callout && d.S.callout.kind === 'salt';
  const all3 = x => did(x.s, 'salt') ? 3 : did(x.s, 'plow') ? unsalted(x.s) ? 2.5 : 1 : saltRun && unsalted(x.s) ? 2.5 : 0; // nobody's job in particular: how far along the site is
  const jobRank = x => !job ? all3(x) : (salter && unsalted(x.s)) || !x.s.steps[job].need ? 2.5 : did(x.s, job) && !x.left.length ? 3 : !x.left.length ? 2
    : x.wait || (job === 'plow' && d.own.length && !d.own.some(o => o.s.id === x.s.id)) ? 1 : 0;
  const jobRow = x => {
    const s = x.s, st = s.steps, lit = litRow(s.id), p = pinOf(d, s), k = p ? p.k : 'none', n = stop(x) + 1, end = jobRank(x) === 3;
    const on = job || (did(s, 'salt') ? 'salt' : did(s, 'plow') ? 'plow' : ''), skip = job ? st[job].skip : x.skip;
    const main = salter && unsalted(s) ? st.salt.skip ? `${NO_NEED} · ${esc(st.salt.skip.by)}` : 'Usually no salt' : job && !st[job].need ? `No ${job === 'walk' ? 'walks' : job === 'plow' ? 'plowing' : 'salt'} here`
      : on && did(s, on) ? `${DONE_WORD[on]}${st[on].at ? ` ${time(st[on].at)}` : ' (GPS)'}${!job && on === 'plow' ? unsalted(s) ? '. No salt needed' : '. Needs salt' : ''}`
      : skip && skip.reason === RAN_OUT ? 'Ran out of salt, go back' : skip ? esc(skipWord(job || skip.k, skip))
      : saltRun && !job && unsalted(s) ? 'No salt needed' : salter ? x.wait ? 'Not plowed yet' : k === 'plow' ? 'Plowed. Needs salt' : 'Needs salt' : job ? TODO[job] : saltRun ? 'Needs salt' : 'Not plowed yet';
    const whose = job === 'plow' && !end && sec && sec.map[s.id] && sec.map[s.id] !== myId ? `${esc(secName(sec.map[s.id]))}'s site` : '';
    const more = salter ? '' : ['plow', 'walk', 'salt'].filter(q => q !== on && st[q].need && did(s, q) && !(on === 'salt' && q === 'plow')).map(q => ({ plow: 'plowed', walk: 'walks done', salt: 'salted too' })[q]).join(', ');
    const extra = [whose, more, hereNow(s)].filter(Boolean).join(' · ').replace(/^[a-z]/, c => c.toUpperCase());
    return `<button class="ml mr mr-${k}${end ? ' mr-end' : ''}${sel === s.id ? ' on' : ''}${lit ? lit.cls : ''}"${p ? ` style="--pin:${PIN[k][1]}"` : ''} data-act="map-pick" data-id="${esc(s.id)}"><span class="mk mk-${k}${p && p.gps ? ' g' : ''}">${p ? PIN[k][0] : ''}${n ? `<b>${n}</b>` : ''}</span><span class="ml-body"><span class="ml-name">${esc(s.name)}</span>${lit ? lit.text : `<em class="mr-w">${main}${extra ? `<small>${extra}</small>` : ''}</em>`}</span>${lit ? lit.icon : ''}</button>`;
  };
  const line = d.open ? jobRow : row;
  let body;
  if (by === 'area') body = SNOW_GROUPS.map(([g, name, color]) => {
    const xs = d.sites.filter(x => x.s.group === g);
    return xs.length ? `<div class="ml-h"><b><span class="sn-dot" style="background:${color}"></span>${esc(name)}</b><span>${count(xs.filter(x => x.s.done_at).length, xs.length, 'done')}</span></div>` + xs.map(line).join('') : '';
  }).join('');
  else if (d.open) {
    const free = { salt: 'No salt needed', walk: 'No walks needed', plow: 'No plowing needed', '': 'No salt needed' }[job];
    const names = { salt: ['Go salt these', 'Wait, not plowed yet', 'Skipped', 'Salted, all done'], walk: ['Do these walks', '', 'Skipped', 'Walks done'],
      plow: [d.ownAny && !d.own.length ? 'Yours are done, these are left' : 'Go plow these', 'Other tractors\' sites', 'Skipped', 'Plowed, all done'],
      '': [saltRun ? 'Not salted yet' : 'Not plowed yet', 'Plowed, needs salt', '', saltRun ? 'Salted, all done' : 'All done'] }[job];
    const xs = order(d.sites), drive = pl ? ` · ${Math.max(1, Math.round(pl.minutes + (pl.leg ? pl.leg.minutes : 0)))} min` : '';
    body = xs.map((x, i) => (i && rank(xs[i - 1]) === rank(x) ? '' : `<div class="ml-h mr-h"><b>${names[rank(x)] || free}</b><span>${xs.filter(q => rank(q) === rank(x)).length}${rank(x) ? '' : drive}</span></div>`) + line(x)).join('');
  }
  else if (!sec || !Object.keys(sec.map).length || ['salt', 'walk'].includes(myDoes())) body = order(d.sites).map(row).join('');
  else {
    const of = x => sec.map[x.s.id] || '';
    const ids = [...new Set(d.sites.map(of))].sort((p, q) => (q === myId) - (p === myId) || !p - !q || secName(p).localeCompare(secName(q)));
    body = ids.map(id => {
      const xs = d.sites.filter(x => of(x) === id);
      return `<div class="ml-h${id && id === myId ? ' me' : ''}"><b>${id && id === myId ? 'Your sites' : id ? esc(secName(id)) : 'No usual tractor'}</b><span>${count(xs.filter(x => !x.s.steps.plow.need || x.s.steps.plow.at).length, xs.length, 'plowed')}</span></div>` + order(xs).map(row).join('');
    }).join('');
  }
  const stag = geo.listFresh; geo.listFresh = false;
  return body ? `<div class="mc-list${stag ? ' stag' : ''}" id="mc-list">${body}</div>` : '';
}

// Map mode: the map fills the screen. A plain line on top says how much is left; the card at the bottom says what to do.
function mapView() {
  const L = ui.live;
  if (!L || !window.maplibregl) return `<div class="map-top"><b>Map</b></div><div class="mapwrap"><div class="map-slot map-wait">${ui.err
    ? `<p role="alert">${esc(ui.err)}</p><button class="btn sm" data-act="snow-map" data-v="1">Try again</button>`
    : '<div class="spin"></div><p class="muted">Loading the map…</p>'}</div></div>`;
  const d = mapData();
  const toSalt = d.saltWaits ? d.sites.filter(x => x.left.length && !x.wait).length : 0;
  const head = !d.S || !d.S.callout ? 'Snow sites' : !d.open ? 'Last run' : d.saltWaits && d.leftCount ? (toSalt ? `${toSalt} to salt` : 'Waiting on plows') : d.mine.length ? (d.own.length ? `${d.own.length} left for you` : d.leftCount ? (d.ownAny ? `Yours done · ${d.leftCount} others left` : `${d.leftCount} left for you`) : 'All done for you')
    : `${d.S.sites.filter(s => s.done_at).length} of ${d.S.sites.length} done`;
  // The key to the pins, with how many of each: on the map, so nobody has to guess a colour.
  const pins = d.sites.map(x => pinOf(d, x.s)), many = k => pins.filter(p => p && p.k === k).length, none = pins.filter(p => !p).length;
  const key = pins.length ? `<div class="mp-key${pinSteps(d).length > 1 || many('free') ? ' four' : ''}">${[...pinSteps(d).slice().reverse(), ...['free', 'todo'].filter(many)].map(k => `<span><i style="background:${PIN[k][1]}">${PIN[k][0]}</i>${k === 'free' ? 'No salt' : k === 'todo' ? todoWord(d) : PIN[k][2]}<b>${many(k)}</b></span>`).join('')}${none ? `<span><i class="no"></i>Not yet<b>${none}</b></span>` : ''}</div>` : '';
  const live = L.live ? '<span class="mp-live">Live</span>' : L.synced_at ? `<span class="mp-rest">Updated ${time(L.synced_at)}</span>` : '';
  const undo = `${geo.undo && Date.now() < geo.undo.until ? `<div class="mc-undo${Date.now() - geo.undo.at < 700 ? ' in' : ''}"><span>${esc(geo.undo.name)}: ${geo.undo.kind === 'skip' ? (({ [RAN_OUT]: 'ran out of salt', [NO_NEED]: "doesn't need salt" })[(ui.snow.sites.find(y => y.id === geo.undo.id).steps[geo.undo.step].skip || {}).reason] || CANT[geo.undo.step]) : DONE_WORD[geo.undo.step].toLowerCase() + (geo.undo.kind === 'again' ? ' again' : '')}</span><button data-act="map-undo">Undo</button></div>` : ''}`;
  return `<div class="map-top"><b>${head}</b>${split() ? listToggle() : ''}</div>
    <div class="mapwrap">
      <div id="map-slot" class="map-slot"></div>
      <div class="mp-state">${live}${queue().length ? `<span class="mp-wait">${queue().length} tick${queue().length === 1 ? '' : 's'} waiting for signal</span>` : ''}</div>
      ${split() ? undo : ''}
      <div class="mp-btns">${d.me ? '<button data-act="map-me">Find me</button>' : ''}${split() || land() ? '<button data-act="map-all">Show all</button>' : ''}</div>
      ${key}
    </div>
    ${mapCard(d)}${split() ? '' : d.S ? listToggle() : ui.snow && ui.snow.none ? '<div class="mc"><p class="mc-line">No snow sites to show yet.</p></div>' : ''}${mapList(d)}${split() ? '' : undo}`;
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
  ui.err = ''; ui.busy = 'Sending to the office…'; render();
  try {
    const me = await rpc('tc_timeoff_request', { p_device_key: DEVICE, p_start: t.start, p_end: t.end, p_kind: t.kind, p_note: t.note.trim() || null });
    ++meSeq; ui.me = me;
    ui.view = 'timeoff';
  } catch (e) { ui.err = e.message; }
  ui.busy = ''; render();
}

let toAt = 0;
async function cancelTimeoff(id) {
  ui.toAsk = null;
  ui.err = ''; ui.busy = 'Cancelling…'; render();
  try { const me = await rpc('tc_timeoff_cancel', { p_device_key: DEVICE, p_id: id }); ++meSeq; ui.me = me; } catch (e) { ui.err = e.message; }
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
    ? `<p class="muted" style="margin:0 0 12px">One tap, then it opens like an app.</p>${btn('install', 'Add to Home Screen', 'sm')}`
    : '<p class="muted">In Chrome, tap the three dots at the top right, then <b>Add to Home screen</b>.</p>'}</div>`;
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
// Three looks, kept on the phone in 'jwgcrew.plain': '' = the sculpted pictures (app/art), 'toon' = the cartoon mascots, '1' = no pictures.
const lookNow = () => { const v = localStorage.getItem('jwgcrew.plain'); return v === '1' || v === 'toon' ? v : ''; };
const plain = () => lookNow() === '1';
// Season of the look: by the calendar (May to October is summer), or picked by hand to see the other one.
const seasonPick = () => { const v = localStorage.getItem('jwgcrew.season'); return v === 'summer' || v === 'winter' ? v : ''; };
const seasonAuto = () => { const m = Number(ymd(Date.now()).slice(5, 7)); return m >= 5 && m <= 10 ? 'summer' : 'winter'; };
const seasonNow = () => seasonPick() || seasonAuto();
// Each mascot's closest sculpted picture. '' = there is none, so that spot stays empty.
const timeoffView = () => ui.view.startsWith('timeoff') ? 'calendar' : '';
const ART = { shop: 'yard', 'bay-door': 'yard', truck: 'yard', 'jwg-truck': 'plow', wheel: 'plow', gauge: 'clock', pin: 'pin', sticker: 'check', 'clock-checks-watch': 'check',
  snowball: 'snow', salt: 'salt', 'envelope-wave': timeoffView, 'envelope-list': timeoffView, computer: '', 'yard-gate': '' };
// Spots where the cartoon goes by another name: the shop and pin guys are retired, and the truck here is JWG's.
const TOON = { shop: 'jwg-truck', pin: 'jwg-truck', truck: 'jwg-truck', 'bay-door': 'clock-checks-watch', 'yard-gate': 'toolbox' };
const fel = (name, cls = '') => {
  const look = lookNow(); if (look === '1') return '';
  if (look === 'toon') return `<img class="fel ${cls}" src="fellows/${TOON[name] || name}.webp" alt="">`;
  const a = typeof ART[name] === 'function' ? ART[name]() : ART[name];
  return a ? `<img class="fel art ${cls}" src="art/${a}.svg" alt="">` : '';
};
const lightBtn = () => `<div class="lookpick" role="group" aria-label="Day or night"><span>Colours</span>${[['', 'Auto'], ['day', 'Day'], ['night', 'Night']].map(([v, n]) =>
  `<button class="${lightPick() === v ? 'on' : ''}" data-act="light" data-v="${v}" aria-pressed="${lightPick() === v}">${n}</button>`).join('')}</div>`;
const lookBtn = () => `${lightBtn()}
  <div class="lookpick" role="group" aria-label="Pictures"><span>Pictures</span>${[['', 'New'], ['toon', 'Cartoons'], ['1', 'None']].map(([v, n]) =>
  `<button class="${lookNow() === v ? 'on' : ''}" data-act="look" data-v="${v}" aria-pressed="${lookNow() === v}">${n}</button>`).join('')}</div>
  <div class="lookpick" role="group" aria-label="Season"><span>Season</span>${[['', 'Auto'], ['winter', 'Winter'], ['summer', 'Summer']].map(([v, n]) =>
  `<button class="${seasonPick() === v ? 'on' : ''}" data-act="season" data-v="${v}" aria-pressed="${seasonPick() === v}">${n}</button>`).join('')}</div>`;

// The weather picture at the top of the Clock screen (scene.js). Real Barrie weather when it loads; without it, just the sky.
let wx = null, wxAt = 0;
function loadWx() {
  if (!window.JWGScene) return;
  JWGScene.loadWeather().then(w => {
    if (w) { wx = w; wxAt = Date.now(); } else if (Date.now() - wxAt > 3600000) wx = null; // an hour without news: stop showing old weather
    if (ui.view === 'home' && !ui.busy) render();
  }).catch(() => {});
}
const sceneTop = () => { try { return window.JWGScene ? `<div class="clockscene">${JWGScene.html(seasonNow() === seasonAuto() ? { night: isNight(), season: seasonNow(), weather: wx }
  : { night: isNight(), season: seasonNow(), forced: true, weather: { kind: 'clear', text: seasonNow() === 'summer' ? 'Summer look' : 'Winter look' } })}</div>` : ''; } catch (e) { return ''; } };
const hero = (name, tone, kick, title, sub = '') =>
  `<div class="hero ${tone}"><div class="htxt">${kick ? `<div class="kick">${kick}</div>` : ''}<h2>${title}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${fel(name)}</div>`;
// The clock is one ring. frac (0 to 1) is how much of it is lit; ms shows as the time in the middle, or `big` as plain words.
const RING = 641; // the ring's length in its own units
const ringHero = ({ name, tone, kick, ms, big, sub, frac = 0, live, note }) =>
  `<div class="hero ring ${tone}"><div class="ringwrap"><svg class="rg" viewBox="0 0 232 232" aria-hidden="true"><defs><linearGradient id="rg-${tone}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--r1)"/><stop offset="1" style="stop-color:var(--r2)"/></linearGradient></defs>
    <circle class="tr" cx="116" cy="116" r="102"/><circle class="pr" cx="116" cy="116" r="102" stroke="url(#rg-${tone})" style="stroke-dashoffset:${(RING * (1 - Math.min(1, Math.max(0, frac)))).toFixed(0)}"/></svg>
    <div class="mid"><small class="${live ? 'live' : ''}">${kick}</small>${ms == null ? `<b class="words">${big}</b>` : `<b class="timer" data-count="${Math.round(ms / 60000)}">${dur(ms)}</b>`}<span>${sub}</span></div></div>
    ${note ? `<div class="ringnote">${note}</div>` : ''}${fel(name, 'corner')}</div>`;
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
    `<div class="d-scene" style="animation-delay:${i * 7}s"><div class="d-phone">${body}<span class="d-finger ${f}" style="animation-delay:${i * 7}s"></span></div><div class="d-cap"><b>${t}</b>${sub ? `<span>${sub}</span>` : ''}</div></div>`).join('')}</div>
    <ol class="d-steps">${S.map(([t, sub]) => `<li><b>${t.slice(3)}</b>${sub ? `<span>${sub}</span>` : ''}</li>`).join('')}</ol>`;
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
// The Snow sites tab shows in snow season (November to April), or any time a snow or salt run is on.
const snowSeason = () => { const m = Number(ymd(Date.now()).slice(5, 7)); return m >= 11 || m <= 4 || !!(ui.me.callout && ui.me.callout.kind !== 'other'); };
let pillAt = null; // where the tab pill sat on the last screen, so it can slide from there
const tabsBar = on => {
  const ids = ['clock', 'hours', 'timeoff', ...(snowSeason() ? ['snow'] : [])], i = ids.indexOf(on);
  return `<nav class="tabs" aria-label="App sections"><i class="pill" style="--n:${ids.length};--i:${i};--from:${pillAt == null ? i : pillAt}"></i>${tab(on, 'clock', ICON.clock, 'Clock')}${
    tab(on, 'hours', ICON.cal, 'My hours')}${tab(on, 'timeoff', ICON.sun, 'Time off')}${snowSeason() ? tab(on, 'snow', ICON.snow, 'Snow sites') : ''}</nav>`;
};
// The foot is pinned to the bottom of every screen: the main button (lowest), then the tabs. A truck tablet has no tabs.
const foot = (actions, on) => `<div class="foot">${actions}${on && !tablet() ? tabsBar(on) : ''}</div>`;
const tabs = on => foot('', on);
const shiftText = t => t ? (t.end ? `${hm(t.start)} – ${hm(t.end)}` : hm(t.start)) : 'Not on the schedule';
const shiftRow = t => t || !office() ? row("Today's shift", shiftText(t)) : ''; // office people aren't on the crew schedule
const KIND = { clock_in: 'Clocked in', clock_out: 'Clocked out', break_start: 'Break started', break_end: 'Break ended' };
const punchText = p => p.kind === 'truck'
  ? `Switched to ${p.truck === 'No truck' ? (office() ? 'the office' : 'no vehicle') : esc(p.truck)} at ${dayTime(p.at)}`
  : `${KIND[p.kind]} ${dayTime(p.at)}${p.kind === 'clock_in' && p.truck ? ` · ${p.truck === 'No truck' ? (office() ? 'office' : 'no vehicle') : esc(p.truck)}` : ''}`;

const calloutCard = () => {
  const c = ui.me.callout;
  return c ? `<div class="card good"><h3>${CALLOUT[c.kind]} · come in for ${dayTime(c.starts_at)}</h3>${c.note ? `<p>${esc(c.note)}</p>` : ''}</div>` : '';
};
// ---------- tomorrow's start and notes from the office (019) ----------
// The card stays on the Clock screen. The pop-up says the same thing once, by itself, so nobody has to go looking for it.
const dayWord = d => d === ymd(Date.now()) ? 'Today' : d === addDays(ymd(Date.now()), 1) ? 'Tomorrow' : dayLong(d);
const dayLong = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
const nextText = n => n.status === 'work' ? hm(n.start) : n.status === 'unset' ? 'No start time yet' : n.label && n.label !== 'Day off' ? esc(n.label) : "You're off";
const nextSub = n => n.status === 'work' ? 'Clock in at the shop.' : n.status === 'unset' ? 'The office will let you know.' : n.back ? `Back ${dayLong(n.back.date)}, ${monthDay(n.back.date)} at ${hm(n.back.start)}` : '';
const noteRows = (l, from = 'From the office · ') => l.map(n => `<div class="nx-note"><small>${from}${dayTime(n.at)}</small><p>${esc(n.text)}</p></div>`).join('');
// From noon on, tomorrow's start also sits right under the ring, so it shows without scrolling.
const ringNext = () => { const n = ui.me.next; return n.status === 'work' && dayWord(n.date) === 'Tomorrow' && Number(fHm.format(new Date()).slice(0, 2)) >= 12 ? `<b class="nx-ring">Tomorrow: ${hm(n.start)}</b>` : ''; };
const nextCard = () => {
  const n = ui.me.next, notes = ui.me.notes;
  // Today's own start is already on this screen. Office people aren't on the crew schedule, so "no start time yet" means nothing to them.
  const day = dayWord(n.date) !== 'Today' && !(n.status === 'unset' && office());
  if (!day && !notes.length) return '';
  return `<div class="card nx">${day ? `<div class="nx-day${n.status === 'work' ? '' : ' nx-off'}"><span class="nx-ic">${n.status === 'work' ? ICON.clock : ICON.cal}</span><div><small>Tomorrow, ${dayName(n.date)} ${monthDay(n.date)}</small><b>${nextText(n)}</b>${
    n.status === 'work' ? '' : `<span class="muted">${nextSub(n)}</span>`}</div></div>` : ''}${noteRows(notes)}</div>`;
};

const store = (k, v) => v === undefined ? JSON.parse(localStorage.getItem('jwgcrew.' + k) || 'null') : localStorage.setItem('jwgcrew.' + k, JSON.stringify(v));
// Notes closed on this phone that the office hasn't heard about yet (no signal at the time) go again on the next load.
function sendSeen() {
  const mine = store('notesSeen') || [], late = ui.me.notes.filter(n => !n.seen && mine.includes(n.id)).map(n => n.id);
  if (late.length) rpc('tc_notes_seen', { p_device_key: DEVICE, p_ids: late }).then(() => ui.me.notes.forEach(n => { if (late.includes(n.id)) n.seen = true; }), () => {});
}
// What the pop-up would say right now, or null. Each thing pops up once: a note, a start time (again if it changes), and "still on the clock?".
function popNow() {
  const me = ui.me;
  if (!me || me.status !== 'active' || tablet() || ui.busy || ui.err || !['home', 'done'].includes(ui.view)) return null;
  const mine = store('notesSeen') || [], notes = me.notes.filter(n => !n.seen && !mine.includes(n.id));
  const s = me.still_on;
  if (s && ui.view === 'home' && store('stillSeen') !== s.in_id + s.level) return { still: s, notes };
  const n = me.next, told = store('nextSeen'), changed = !!told && told.date === n.date && told.what !== n.status + n.start;
  // After they clock out, or from noon on when they open the app. A change shows at any hour.
  const day = me.state === 'off' && (n.status !== 'unset' || changed) && (changed || ((!told || told.date !== n.date) && (ui.view === 'done' || Number(fHm.format(new Date()).slice(0, 2)) >= 12)));
  return day || notes.length ? { next: day ? n : null, changed, was: changed ? told.text : '', notes } : null;
}
let popTimer = null, popUp = null;
function checkPop() {
  if (popUp || popTimer || !popNow()) return;
  popTimer = setTimeout(() => { popTimer = null; const p = popNow(); if (p && !popUp) openPop(p); }, ui.view === 'done' ? 2200 : 500); // the finished shift gets its moment first
}
function openPop(p) {
  popUp = p;
  const s = p.still, n = p.next;
  const body = s ? `${fel('gauge')}<small>Since ${dayTime(s.since)}</small><h2 id="pop-t">Still on the clock?</h2>
      <p>${s.level === 'truck' ? `Your vehicle got back to the yard at ${dayTime(s.back)}.` : `You've been clocked in for ${dur(Date.now() - new Date(s.since)).replace(/ \d+m$/, '')}.`} If you forgot to clock out, do it now. The office can fix the time.</p>`
    : n ? `${fel('gauge')}<small>${dayWord(n.date)}, ${dayName(n.date)} ${monthDay(n.date)}</small>${p.changed ? '<span class="pop-new">Changed</span>' : ''}<h2 id="pop-t" class="big">${nextText(n)}</h2>${
        p.changed ? `<p>It was ${esc(p.was)}.${n.status === 'unset' ? ' ' + nextSub(n) : ''}</p>` : nextSub(n) ? `<p>${nextSub(n)}</p>` : ''}`
    : `${fel('envelope-list')}<h2 id="pop-t">Note from the office</h2>`;
  const el = document.createElement('div');
  el.id = 'pop'; el.className = 'pop';
  el.innerHTML = `<div class="pop-in" role="dialog" aria-modal="true" aria-labelledby="pop-t">${body}${s || n ? noteRows(p.notes) : noteRows(p.notes, '')}
    <div class="pop-b">${s ? btn('pop-out', 'Clock out', 'red') + btn('pop-ok', "I'm still working", 'ghost') : btn('pop-ok', 'OK')}</div></div>`;
  document.body.append(el);
  document.getElementById('app').inert = true;
  shownAt = Date.now(); // a tap already on its way can't close it
  el.querySelector('.btn').focus({ preventScroll: true });
}
function closePop() {
  const p = popUp; if (!p) return;
  if (p.still) store('stillSeen', p.still.in_id + p.still.level);
  if (p.next) store('nextSeen', { date: p.next.date, what: p.next.status + p.next.start, text: nextText(p.next) });
  if (p.notes.length) { store('notesSeen', [...(store('notesSeen') || []), ...p.notes.map(n => n.id)].slice(-50)); sendSeen(); }
  popUp = null; document.getElementById('pop').remove(); document.getElementById('app').inert = false;
  render();
}
// "Get reminders" card. Gone once it's on; if the phone said no, one line on how to turn it on.
const pushCard = () => {
  if (!PUSH) return '';
  const p = Notification.permission;
  if (p === 'denied') return `<p class="muted">Reminders are off on this phone. To turn them on, open your phone's <b>Settings</b>, then ${IOS
    ? '<b>Notifications</b>, <b>JWG Crew</b>, <b>Allow Notifications</b>.'
    : '<b>Apps</b>, <b>JWG Crew</b> (or Chrome), <b>Notifications</b>.'}</p>`;
  if (p === 'granted' && localStorage.getItem('jwgcrew.push') === 'on') return '';
  return `<div class="card"><h3>Get reminders on this phone</h3><p class="muted" style="margin:0 0 12px">Like what time you start tomorrow, "Still on the clock?", call-outs, and notes from the office.</p>${btn('push', 'Turn on reminders', 'sm')}</div>`;
};
// What the app keeps, in plain words. Shown before a phone is set up.
const KEEPS = `<div class="card"><h3>What this app keeps</h3><ul class="keeps">
  <li>The time of each clock-in, clock-out and break.</li>
  <li>Where this phone was <b>at the second you tap</b>, to show the punch was at the shop. Never in between, never after you clock out.</li>
  <li>Which vehicle you picked. Company vehicles have their own GPS.</li></ul>
  <p class="muted">The office sees it, for payroll. It is kept with the payroll records, on a secure service in the United States.</p></div>`;
const who = () => tablet() ? esc(ui.me.truck.name) : esc(ui.me.crew.name);

const SCREENS = {
  old: () => hero('yard-gate', 'orange', 'Sorry', 'This phone is too old', 'The time clock needs a newer phone or a software update.') + `
    <p class="muted">See the office. They can enter your hours.</p>${SP()}${foot('')}`,

  loading: () => `<div class="wait">${ui.err ? '' : '<div class="spin"></div><h2>Loading…</h2>'}</div>${SP()}${foot(ui.err ? btn('reload', 'Try again') : '')}`,

  install: () => hero('envelope-wave', 'green', 'One time only', 'Put JWG Crew on your Home Screen', 'On iPhone the time clock runs from your Home Screen, like an app.') + `
    <div class="card">${demo('ios')}</div>
    <p class="muted">Set the phone up from the Home Screen app, not here. Safari and the Home Screen app don't share what they know.</p>
    ${SP()}`,

  code: () => hero('shop', 'green', 'Welcome', 'Type the shop code', 'It is posted at the shop. You only do this once.') + `
    <input class="code" id="code" inputmode="numeric" autocomplete="off" maxlength="4" aria-label="Shop code" value="${esc(ui.code)}">
    ${SP()}${foot(btn('code-send', 'Next', '', ui.code.replace(/\D/g, '').length !== 4))}`,

  names: () => hero('shop', 'green', 'Welcome', 'Who are you?', 'Tap your own name.') + `
    <div class="names">${ui.names.map((n, i) => `<button class="who" data-act="pick" data-i="${i}"><span class="av">${esc(n.name[0])}</span><b>${esc(n.name)}</b></button>`).join('')}</div>
    <p class="muted ctr">Setting up a tablet that stays in a truck?</p>
    ${btn('tablet', 'Set up a truck tablet', 'ghost sm')}
    ${SP()}`,

  confirm: () => hero('shop', 'green', 'Welcome', `Hi ${esc(ui.pick.name.split(' ')[0])}!`, 'Set up this phone once. After that you just open the app. No password to forget.') + `
    <div class="card">${row('This phone belongs to', esc(ui.pick.name))}</div>
    <p class="muted">From now on this phone clocks in as you, and only you. Only tap yes if this is your name.</p>
    ${KEEPS}
    ${SP()}${foot(btn('names', 'Pick a different name', 'ghost sm') + btn('request', "Yes, that's me"))}`,

  tablet: () => hero('jwg-truck', 'slate', 'Truck tablet', 'Which truck is this tablet in?', 'The tablet shows that truck its snow sites. It cannot clock anyone in.') + `
    <div class="names">${ui.setupTrucks.map((t, i) => `<button class="who" data-act="tpick" data-i="${i}"><b>${esc(t.name)}</b><span class="sp"></span><span class="muted">${JOB[t.does]}</span></button>`).join('')}</div>
    ${SP()}${foot(btn('names', 'Back', 'ghost sm'))}`,

  tswitch: () => (LINK ? hero('jwg-truck', 'slate', 'Snow sites', 'Which vehicle are you in?', 'Then the map knows which one is you.')
    : hero('jwg-truck', 'slate', 'Testing', 'Switch this tablet to which truck?', `It is ${esc(ui.me.truck.name)} now. Only this test tablet can switch.`)) + `
    <div class="names">${ui.testTrucks.map((t, i) => `<button class="who${t.id === ui.me.truck.id ? ' on' : ''}" data-act="tswitch-pick" data-i="${i}"><b>${esc(t.name)}</b><span class="sp"></span><span class="muted">${JOB[t.does]}</span></button>`).join('')}</div>
    ${LINK ? '' : lightBtn()}${SP()}${LINK && !localStorage.getItem('jwgcrew.linkPicked') ? '' : foot(btn('tswitch-back', 'Back', 'ghost sm'))}`,

  section: () => {
    const s = ui.snow && ui.snow.sites && ui.snow.sites.find(x => x.id === ui.secPick), cur = (ui.sections.map[ui.secPick]) || '';
    return hero('jwg-truck', 'slate', 'Who plows it', esc(s ? s.name : 'This site'), 'Pick the tractor that usually plows this site. Anyone can still tick it.') + `
    <div class="names">${ui.sections.trucks.map(t => `<button class="who${t.id === cur ? ' on' : ''}" data-act="sec-set" data-v="${esc(t.id)}"><b>${esc(t.name)}</b></button>`).join('')}<button class="who${cur ? '' : ' on'}" data-act="sec-set" data-v=""><b>No usual tractor</b></button></div>
    ${SP()}${foot(btn('sec-back', 'Back', 'ghost sm'))}`;
  },

  sitenote: () => {
    const x = ui.snow && ui.snow.sites && ui.snow.sites.find(y => y.id === ui.noteFor);
    return hero('envelope-list', 'slate', 'Site note', esc(x ? x.name : 'This site'), 'Everyone sees this on the site card. Keep it short. Leave it empty to remove the note.') + `
    <div class="card"><textarea id="site-note" maxlength="200" rows="3" placeholder="For example: pile snow at the back">${esc(ui.noteText || '')}</textarea></div>
    ${SP()}${foot(btn('note-save', 'Save the note') + btn('note-back', 'Back', 'ghost sm'))}`;
  },

  tconfirm: () => hero('jwg-truck', 'slate', 'Truck tablet', esc(ui.tpick.name), `This tablet will tick ${JOB[ui.tpick.does].toLowerCase()} for this truck.`) + `
    <p class="muted">The office OKs the tablet before it works.</p>
    ${SP()}${foot(btn('tablet', 'Pick a different truck', 'ghost sm') + btn('request-truck', 'Yes, set it up'))}`,

  pending: () => hero('computer', 'slate', tablet() ? 'Truck tablet' : `Hi ${esc(first())}`, tablet() ? 'Waiting for the office to OK this tablet' : 'Waiting for the office to OK this phone',
      (tablet() ? '' : 'You already have a phone set up, so the office OKs a new one. ') + 'This page checks every 10 seconds.') + `
    <div class="card">${row(tablet() ? 'This tablet is for' : 'This phone belongs to', who())}${row('Status', '<span class="pill p-org">Waiting</span>')}</div>
    <p class="muted">You can close the app and come back later.${tablet() ? '' : ' If you need to clock in right now, call the office and they will enter it.'}</p>
    ${SP()}${foot(btn('names', tablet() ? 'Wrong truck? Start again' : 'Not you? Start again', 'ghost sm'))}`,

  revoked: () => hero('yard-gate', 'orange', 'Hold on', tablet() ? 'This tablet is turned off' : 'This phone is turned off', 'The office turned it off.') + `
    <p class="muted">If that's a mistake, set it up again and ask the office to OK it.</p>
    ${SP()}${foot(btn('names', 'Set it up again'))}`,

  home: () => {
    const me = ui.me, now = Date.now(), note = missingNote();
    const noteCard = note ? `<div class="card warn"><h3>The office needs a quick note</h3><p style="margin:0 0 12px">About your ${note.kind === 'clock_in' ? 'clock-in' : 'clock-out'} at ${dayTime(note.at)}, away from the shop.</p>${btn('note', 'Add a note', 'org sm')}</div>` : '';
    const punches = me.punches.length ? `<div class="card"><h3>Your punches</h3>${me.punches.map(p => `<div class="row"><span>${punchText(p)}</span>${
      p.status === 'pending' ? '<span class="pill p-g">Saved. Office confirms</span>' : p.status === 'rejected' ? '<span class="pill p-bad">Not counted</span>' : '<span class="pill p-ok">OK</span>'}</div>`).join('')}</div>` : '';

    if (me.state === 'on') {
      const since = new Date(me.shift.clock_in);
      const t = me.today, worked = now - since - me.shift.break_min * 60000;
      const len = t && t.end ? ((Number(t.end.slice(0, 2)) * 60 + Number(t.end.slice(3, 5)) - Number(t.start.slice(0, 2)) * 60 - Number(t.start.slice(3, 5)) + 1440) % 1440) * 60000 : 8 * 3600000;
      return sceneTop() + ringHero({ name: 'wheel', tone: 'green', kick: 'On the clock', ms: worked, sub: `Since ${dayTime(since)}`, frac: worked / len, live: true, note: ringNext() || 'Lunch is paid' }) + noteCard + nextCard() + `
        <div class="card">${shiftRow(me.today)}${row(office() && !me.shift.truck ? 'Working in' : 'Vehicle', esc(truckName()))}${row('This week so far', hrs(me.week_hours))}
          ${me.shift.truck_back ? `<p class="muted">Vehicle back in the yard at ${dayTime(me.shift.truck_back)}</p>` : ''}</div>
        ${!locked() ? btn('switch-truck', 'Switch vehicle', 'ghost sm') : nowIn() === locked().id ? '' : btn('truck-lock', `Switch to ${esc(locked().name)}`, 'ghost sm')}
        ${punches}${pushCard()}
        ${btn('break-ask', 'Unpaid break (slow day only)', 'ghost sm')}${lookBtn()}
        ${SP()}${foot(btn('clock_out', 'Clock out', 'red'), 'clock')}`;
    }
    if (me.state === 'break') {
      const bs = me.punches.find(p => p.kind === 'break_start' && p.status !== 'rejected'); const b = new Date(bs ? bs.at : me.shift.clock_in);
      return sceneTop() + ringHero({ name: 'gauge', tone: 'orange', kick: 'Unpaid break', ms: now - b, sub: `Since ${time(b)}`, frac: (now - b) / 3600000, live: true, note: 'This time is not paid.' }) + noteCard + `
        <div class="card"><p>Lunch is paid, so most days you never use this. It's only for a slow day when the office says to take an unpaid break.</p></div>
        ${btn('clock_out', 'Clock out', 'red sm')}
        ${SP()}${foot(btn('break_end', 'End break, back to work'), 'clock')}`;
    }
    const t = me.today, early = t && !office() && now < new Date(t.opens_at); // early is noted for the office, never stopped
    const c = me.callout, look = c && c.kind === 'snow' ? 'snowball' : c && c.kind === 'salt' ? 'salt' : 'truck';
    return sceneTop() + ringHero({ name: look, tone: 'green', kick: `${greet()}, ${esc(first())}`, big: 'Ready', sub: t ? `Shift starts ${hm(t.start)}` : 'when you are',
      note: (!c && early && 'Called in early? Go ahead and clock in.') || (!c && ringNext()) || (t || c || office() ? 'Clock-in only counts at the shop.' : "You're not on the schedule today. You can still clock in.") }) + noteCard + calloutCard() + nextCard() + `
      <div class="card">${shiftRow(t)}${locked() ? row(office() ? 'Working in' : 'Your vehicle', esc(locked().name)) : ''}${row('This week so far', hrs(me.week_hours))}</div>
      ${punches}${installCard()}${pushCard()}${lookBtn()}${SP()}${foot(btn('clock_in', 'Clock in'), 'clock')}`;
  },

  truck: () => {
    const sw = ui.truckFor === 'switch';
    return hero('jwg-truck', 'green', sw ? 'Switch vehicle' : 'Clock in', sw ? (office() ? 'Office or driving now?' : 'Which vehicle now?') : office() ? 'Office or driving today?' : 'Which vehicle today?',
      sw ? `Now: ${esc(truckName())}` : office() ? 'Driving? Pick the vehicle.' : "Pick the one you're driving or riding in.") + `
      ${truckGroups().map(([title, l]) => `<h3 class="names-h">${title}</h3><div class="names">${l.map(t => `<button class="who ${ui.truckPick === t.id ? 'on' : ''}" data-act="truck-pick" data-id="${esc(t.id)}"><span><b>${esc(t.name)}</b>${usualFor(t)}</span>${
        ui.truckPick === t.id ? '<span class="sp"></span><span class="tick">Picked</span>' : ''}</button>`).join('')}</div>`).join('')}
      ${SP()}${foot(btn(sw && ui.truckBack ? 'tab-snow' : 'home', 'Cancel', 'ghost sm') + (sw
        ? btn('truck-switch', ui.truckPick === 'none' && office() ? 'Switch to Office' : 'Switch vehicle', '', !ui.truckPick || ui.truckPick === nowIn())
        : btn('truck-go', 'Clock in', '', !ui.truckPick)))}`;
  },

  finding: () => `<div class="wait"><div class="spin"></div><h2>Finding you…</h2><p class="muted">This can take a few seconds. Keep the phone out in the open.</p><p class="muted">Your location is only checked when you punch, to confirm you're at the shop. It is not tracked in between.</p></div>${SP()}${foot(btn('home', 'Cancel', 'ghost sm'))}`,

  location: () => {
    const denied = ui.locCode === 1;
    const steps = !denied
      ? '<p>Your phone couldn\'t find where you are. Make sure Location is on, step outside or near a window, and try again.</p>'
      : IOS
        ? `<ol class="steps"><li>Open <b>Settings</b>, then <b>Privacy &amp; Security</b>, then <b>Location Services</b>. Make sure it's on.</li>
           <li>In that list, tap <b>Safari Websites</b> and pick <b>While Using the App</b>.</li>
           <li>Come back here and tap <b>Try again</b>. If it asks, tap <b>Allow</b>.</li></ol>`
        : `<ol class="steps"><li>Swipe down from the top of the screen and turn <b>Location</b> on.</li>
           <li>Open your phone's <b>Settings</b>, then <b>Apps</b>, then <b>JWG Crew</b> (or Chrome), then <b>Permissions</b>, and allow <b>Location</b>.</li>
           <li>Come back here and tap <b>Try again</b>. If it asks, tap <b>Allow</b>.</li></ol>`;
    return hero('pin', 'orange', 'Hold on', denied ? 'Location is off' : "Can't find you", 'Location is only used to confirm you are at the shop when you punch. It is not tracked in between.') + `
      <div class="card">${steps}</div>
      <p class="muted">Nothing was saved. Your clock hasn't changed. If it still won't work, call the office and they will enter your time.</p>
      ${SP()}${foot(btn('home', 'Cancel', 'ghost sm') + btn('retry', 'Try again'))}`;
  },

  away: () => hero('pin', 'orange', 'Hold on', "You're not at the shop", 'Clock-in only counts at the shop.') + `
    <span class="where"><i class="dot do"></i>About ${km(ui.punch.dist)} from the shop</span>
    <p class="muted">You can still clock in here. The office sees where you were and decides.</p>
    ${SP()}${foot(btn('home', 'Cancel', 'ghost sm') + btn('send', 'Clock in anyway', 'org'))}`,

  clockout: () => {
    const me = ui.me, since = new Date(me.shift.clock_in);
    const so = `${dur(Date.now() - since - me.shift.break_min * 60000)} so far.`;
    const top = ui.punch.dist
      ? hero('pin', 'orange', 'Hold on', "You're not at the shop", 'Clock-out only counts at the shop.') +
        `<span class="where"><i class="dot do"></i>About ${km(ui.punch.dist)} from the shop</span>
         <p class="muted">You can still clock out here. The office sees where you were and decides.</p>`
      : hero('bay-door', 'green', `On the clock since ${dayTime(since)}`, 'Clock out?', so) +
        '<span class="where"><i class="dot"></i>At the shop</span>';
    return top + `
      <div class="card">${row('Clocked in', dayTime(since))}${row('Lunch', 'paid')}${me.state === 'break' ? row('Break', 'ends now') : ''}</div>
      ${SP()}${foot(btn('home', 'No, stay clocked in', 'ghost sm') + btn('send', ui.punch.dist ? 'Clock out anyway' : 'Yes, clock me out', ui.punch.dist ? 'org' : 'red'))}`;
  },

  'break-ask': () => hero('gauge', 'orange', 'Check first', 'Start an unpaid break?', 'This time is not paid.') + `
    <div class="card"><p>Lunch is already paid. You don't need this for lunch.</p><p style="margin-top:8px">Only start an unpaid break on a slow day, when the office tells you to.</p></div>
    ${SP()}${foot(btn('break_start', 'Yes, start unpaid break', 'org sm') + btn('home', 'No, go back'))}`,

  reason: () => hero('envelope-list', 'slate', 'Quick note for the office', 'What happened?', 'Tap one. The office sees it next to the punch.') + `
    <div class="chips">${['At a job site', 'At the dump', "Office OK'd it", 'Other'].map(r =>
      `<button class="chip ${ui.reason === r ? 'on' : ''}" data-act="reason" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
    ${ui.reason === 'Other' ? `<textarea id="other" maxlength="300" placeholder="Tell the office what happened">${esc(ui.other)}</textarea>` : ''}
    ${SP()}${foot(btn('home', 'Later', 'ghost sm') + (ui.reason === 'Other' ? btn('send-reason', 'Send', '', !reasonReady()) : ''))}`,

  done: () => {
    const d = ui.done;
    return `<div class="hero green donehero"><div class="okmark"><svg viewBox="0 0 44 44" aria-hidden="true"><path d="M10 23l8 8 16-18"/></svg></div>
      <div class="kick">Nice work, ${esc(first())}</div><h2>Done for today</h2>
      ${d.hours == null ? '' : `<div class="bigh" data-count="${Math.round(d.hours * 60)}">${hrs(d.hours)}</div><div class="sub">on the clock</div>`}${fel('clock-checks-watch', 'corner')}</div>
      <div class="card">${row('Clocked in', fDay.format(new Date(d.in)) + ' ' + time(d.in))}${row('Lunch', 'paid')}${row('Clocked out', fDay.format(new Date(d.out)) + ' ' + time(d.out))}
        ${row('Counts on', fDayLong.format(new Date(d.in)))}${d.hours == null ? '' : row('This shift', hrs(d.hours))}</div>
      ${nextCard()}
      <p class="muted">Something look wrong? Tell the office and they can fix it.</p>
      ${SP()}${foot('', 'clock')}`;
  },

  hours: () => {
    const w = ui.week, start = ui.weekStart, thisWeek = sunday(ymd(Date.now()));
    const days = Array.from({ length: 7 }, (_, i) => addDays(start, i)).map(date => {
      const shifts = w ? w.days.filter(x => x.date === date) : [];
      const label = new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
      const pills = (shifts.some(x => !x.end) ? ' <span class="pill p-ok">on now</span>' : '') +
        (shifts.some(x => x.end && ymd(x.end) !== date) ? ' <span class="pill p-g">overnight</span>' : '');
      const total = shifts.reduce((a, x) => a + Number(x.hours), 0);
      return { row: `<div class="row"><span>${label} ${monthDay(date)}${pills}</span>${shifts.length ? `<b>${hrs(total)}</b>` : '<span class="muted">none</span>'}</div>` };
    });
    return hero('sticker', 'green', `Week of ${monthDay(start)}`, w ? hrs(w.total_hours) : '…', 'Hours only. The office checks them before payroll.') + `
      <div class="card">${days.map(d => d.row).join('')}</div>
      <div class="wk">${btn('prev-week', 'Last week', 'ghost sm')}${btn('next-week', 'Next week', 'ghost sm', start >= thisWeek)}</div>
      <p class="muted ctr">Something look wrong? Tell the office and they can fix it.</p>
      ${SP()}${foot('', 'hours')}`;
  },

  // Three steps per site: Plow (tractors), Walks (sidewalk pickups), Salt (salt trucks). Only a press of the button ticks a step; a truck's GPS stop shows as "here", not as done.
  snow: () => mapView() + (LINK && ui.testTrucks && ui.testTrucks.length ? foot(btn('tswitch', `${esc(ui.me.truck.name)} · Change`, 'ghost sm')) : tabs('snow')),

  timeoff: () => {
    const STATUS = { pending: '<span class="pill p-org">Waiting</span>', approved: "<span class=\"pill p-ok\">OK'd</span>", denied: "<span class=\"pill p-bad\">Not OK'd</span>" };
    const list = ui.me.timeoff.map(t => `<div class="to"><div class="row"><span><b>${dayRange(t.start, t.end)}</b><br>${esc(t.kind_label)}</span>${STATUS[t.status]}</div>
      <p class="muted">Sent ${sentAt(t.created_at)}</p>${
      t.note ? `<p class="muted">${esc(t.note)}</p>` : ''}${t.decision_note ? `<p class="muted">Office: ${esc(t.decision_note)}</p>` : ''}${
      t.status !== 'pending' ? '' : ui.toAsk !== String(t.id) ? `<button class="btn ghost sm" data-act="to-ask" data-id="${esc(t.id)}">Cancel this request</button>`
      : `<div class="to-sure" role="alert"><b>Are you sure you want to cancel this request?</b><div><button class="btn red sm" data-act="to-cancel" data-id="${esc(t.id)}">Yes, cancel it</button><button class="btn ghost sm" data-act="to-keep">No, keep it</button></div></div>`}</div>`).join('');
    return hero('envelope-wave', 'green', 'Time off', 'Need a day off?', "Ask here. The office says OK or not. OK'd days go on the schedule.") + `
      ${list ? `<div class="card"><h3>Your requests</h3>${list}</div>` : '<p class="muted">No requests yet.</p>'}
      ${SP()}${foot(btn('to-new', 'Ask for time off'), 'timeoff')}`;
  },

  'timeoff-new': () => {
    const t = ui.to;
    return hero('envelope-list', 'slate', 'Time off', 'Ask for time off', 'The office gets it right away, with the day and time you sent it.') + `
      <div class="card">
        <label class="fl">First day<input type="date" id="to-start" value="${t.start}" min="${ymd(Date.now())}"></label>
        <label class="fl">Last day<input type="date" id="to-end" value="${t.end}" min="${t.start}"></label>
      </div>
      <div class="lbl">What for?</div>
      <div class="chips">${ui.me.timeoff_kinds.map(k => `<button class="chip ${t.kind === k.id ? 'on' : ''}" data-act="to-kind" data-id="${esc(k.id)}">${esc(k.label)}</button>`).join('')}</div>
      <textarea id="to-note" maxlength="300" placeholder="Note for the office (if you want)">${esc(t.note)}</textarea>
      ${SP()}${foot(btn('tab-timeoff', 'Cancel', 'ghost sm') + btn('to-send', 'Send to the office', '', !toReady()))}`;
  },
};

const km = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
const reasonReady = () => ui.reason && (ui.reason !== 'Other' || ui.other.trim());

// The flexible gap that pushes the foot to the bottom; errors and "working on it" sit with it.
const SP = () => (ui.err ? `<div class="card bad" role="alert">${esc(ui.err)}</div>` : '') + '<div class="sp"></div>' +
  (ui.busy ? `<p class="muted ctr" role="status">${esc(ui.busy)}</p>` : '');

const CALM = matchMedia('(prefers-reduced-motion:reduce)');
// Numbers marked data-count (minutes) run up from zero when a screen opens.
function countUp(el) {
  const to = Number(el.dataset.count), t0 = performance.now();
  (function step(t) { const k = Math.min(1, (t - t0) / 1100); el.textContent = dur(to * (1 - Math.pow(1 - k, 3)) * 60000); if (k < 1 && el.isConnected) requestAnimationFrame(step); })(t0);
}
let shown = '', shownAt = 0, enterKey = '', lastMsg = '';
const viewKey = () => ui.view + (ui.view === 'home' ? (ui.me && ui.me.state) : ui.view === 'snow' ? (ui.snow.loading ? 'l' : 'd') + (ui.snowMap ? 'm' : '') : '');
// A change of screen cross-fades (where the browser can); a redraw of the same screen is instant.
function render() {
  if (enterKey && viewKey() !== enterKey && document.startViewTransition && document.visibilityState === 'visible') document.startViewTransition(paint).ready.catch(() => {}); // a newer change of screen skips this one's fade
  else paint();
}
function paint() {
  const night = isNight(), root = document.documentElement;
  root.classList.toggle('night', night);
  root.classList.toggle('summer', seasonNow() === 'summer');
  root.classList.toggle('snowy', !!ui.me && ui.me.status === 'active' && snowSeason() && seasonNow() !== 'summer'); // falling snow in the season (look3d.css), truck tablets too
  document.querySelector('meta[name="theme-color"]').content = night ? '#0b271b' : '#e5f2ec';
  const st = ui.me && ui.me.state, snowOn = ui.view === 'snow' && ui.snow && ui.snow.callout && !ui.snow.callout.closed_at;
  root.dataset.mood = snowOn ? 'snow' : st === 'on' ? 'on' : st === 'break' ? 'break' : ''; // colours the slow light behind the screen
  const phone = ui.me && ui.me.office_phone;
  const top = `<div class="top"><span class="brand">${tablet() ? esc(ui.me.truck.name) : 'JWG Crew'}</span>${
    tablet() && ui.testTrucks && ui.testTrucks.length && ui.view === 'snow' ? '<button class="call" data-act="tswitch">Switch truck (test)</button>' : ''}${
    phone ? `<a class="call" href="tel:${esc(phone)}">Call the office</a>` : ''}</div>`;
  const app = document.getElementById('app');
  app.classList.toggle('full', ui.view === 'snow' && ui.snowMap);
  app.classList.toggle('land', land());
  app.classList.toggle('split', ui.view === 'snow' && ui.snowMap && split()); // the map screen is exactly one screen tall
  const key = viewKey();
  const enter = key !== enterKey; enterKey = key;
  app.classList.toggle('enter', enter);
  const ml = document.getElementById('mc-list'), mlTop = ml ? ml.scrollTop : 0;
  app.innerHTML = top + SCREENS[ui.view]();
  if (ui.view !== 'snow') for (const id of ['toasts', 'cards', 'cheer']) { const l = document.getElementById(id); if (l) l.innerHTML = ''; }
  if (mlTop) { const l = document.getElementById('mc-list'); if (l) l.scrollTop = mlTop; }
  placeCards();
  if (enter) {
    const p = app.querySelector('.tabs .pill'); if (p) pillAt = p.style.getPropertyValue('--i');
    if (!CALM.matches) app.querySelectorAll('[data-count]').forEach(countUp);
  }
  if (ui.busy) document.querySelectorAll('#app button').forEach(b => { b.disabled = true; });
  if (shown !== ui.view) { shown = ui.view; shownAt = Date.now(); scrollTo(0, 0); } // a new screen starts at the top
  // An error or "Saving…" that would land below the screen is brought into view, once.
  const msg = ui.err || ui.busy;
  if (msg && msg !== lastMsg) {
    const a = app.querySelector('[role=alert],[role=status]'), r = a && a.getBoundingClientRect();
    if (r && (r.top < 60 || r.bottom > innerHeight - 140)) a.scrollIntoView({ block: 'center' });
  }
  lastMsg = msg;
  if (ui.view === 'snow' && ui.snowMap) placeMap();
  keepAwake();
  checkPop();
}

// ---------- taps ----------
const ACTS = {
  pick: el => { ui.pick = ui.names[el.dataset.i]; ui.view = 'confirm'; ui.err = ''; render(); },
  names: () => { ui.err = ''; clearTimeout(pollTimer); ++meSeq; if (ui.names.length) { ui.view = 'names'; render(); } else showCode(); },
  'code-send': () => sendCode(),
  tablet: () => { ui.err = ''; ui.view = 'tablet'; render(); },
  'list-by': el => { localStorage.setItem('jwgcrew.listBy', el.dataset.v); geo.listFresh = true; render(); const l = document.getElementById('mc-list'); if (l) l.scrollTop = 0; },
  'sec-edit': el => { ui.secPick = el.dataset.id; ui.err = ''; ui.view = 'section'; render(); },
  'sec-back': () => { ui.err = ''; ui.view = 'snow'; render(); },
  'sec-set': async el => {
    try { ui.sections = await rpc('tc_section_set', { p_device_key: DEVICE, p_location_id: ui.secPick, p_truck: el.dataset.v || null }); } catch (e) { ui.err = e.message; render(); return; }
    ui.err = ''; ui.view = 'snow'; render();
  },
  tswitch: () => { ui.err = ''; ui.view = 'tswitch'; render(); },
  'tswitch-back': () => { ui.err = ''; showSnow(); },
  'tswitch-pick': async el => {
    const t = ui.testTrucks[el.dataset.i];
    try { const me = await rpc('tc_test_switch', { p_device_key: DEVICE, p_truck: t.id }); ++meSeq; ui.me = me; } catch (e) { ui.err = e.message; render(); return; }
    if (LINK) localStorage.setItem('jwgcrew.linkPicked', '1');
    Object.assign(geo, { sel: null, skip: null, ask: null, unask: null, undo: null, here: null, route: null, fitted: false }); // nothing carries over from the other truck
    ui.snow = { loading: true }; showSnow();
  },
  tpick: el => { ui.tpick = ui.setupTrucks[el.dataset.i]; ui.view = 'tconfirm'; ui.err = ''; render(); },
  reload: () => { ui.err = ''; render(); loadMe(); },
  request: () => requestSetup('phone'),
  'request-truck': () => requestSetup('truck'),
  install: async () => { const a = installAsk; if (!a) return; a.prompt(); const r = await a.userChoice; installAsk = null; if (r.outcome === 'accepted') localStorage.setItem('jwgcrew.installed', '1'); render(); },
  clock_in: () => { const l = locked(); if (!l) return showTrucks('in'); ui.truckPick = l.id; startPunch('clock_in'); },
  'truck-lock': () => { ui.truckBack = ui.view === 'snow'; ui.truckPick = locked().id; setTruck(); },
  'switch-truck': () => { ui.truckBack = false; showTrucks('switch'); },
  'snow-truck': () => { ui.truckBack = true; if (locked()) return ACTS['truck-lock'](); showTrucks('switch'); },
  'truck-pick': el => { ui.truckPick = el.dataset.id; render(); },
  'truck-go': () => startPunch('clock_in'),
  'truck-switch': () => setTruck(),
  clock_out: () => startPunch('clock_out'),
  'break-ask': () => { ui.err = ''; ui.view = 'break-ask'; render(); },
  break_start: () => startPunch('break_start'),
  break_end: () => startPunch('break_end'),
  retry: () => { ui.view = 'home'; startPunch(ui.punch.kind); },
  send: () => sendPunch(),
  home: () => { ui.punch = null; ui.err = ''; ui.view = 'home'; render(); loadMe(); },
  note: () => { const p = missingNote(); ui.reasonFor = { punch: p, kind: p.kind }; ui.reason = ''; ui.other = ''; ui.err = ''; ui.view = 'reason'; render(); },
  // One tap sends it. "Other" opens a box to type in, then Send.
  reason: el => { ui.reason = el.dataset.r; if (ui.reason !== 'Other') return sendReason(); render(); document.getElementById('other').focus(); },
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
    if (!ui.err) { geo.undo = { id, step, name: s.name, at: Date.now(), until: Date.now() + 20000 }; geo.sel = null; geo.skip = null; geo.unask = null; if (geo.ask && geo.ask.id === id) geo.ask = null; render(); setTimeout(render, 2600); }
  },
  'ask-no': () => { if (geo.ask && geo.gone) delete geo.gone[geo.ask.id]; geo.ask = null; render(); },
  'ran-out': async el => {
    const id = el.dataset.id, x = ui.snow.sites.find(y => y.id === id);
    if (!(await snowAct(id, 'salt', 'skip', RAN_OUT))) return;
    geo.sel = null; geo.here = null; if (geo.ask && geo.ask.id === id) geo.ask = null; if (geo.gone) delete geo.gone[id];
    geo.undo = { id, step: 'salt', kind: 'skip', name: x.name, at: Date.now(), until: Date.now() + 20000 };
    toast({ title: x.name, text: 'Kept on your route. Everyone can see it.', icon: 'warn' }); render(); setTimeout(render, 2600);
  },
  'salt-next': () => { geo.saltNext = Date.now(); geo.sel = null; render(); },
  'salt-no': () => { geo.saltNext = 0; geo.haveSalt = Date.now(); geo.sel = null; render(); },
  'no-salt': async el => {
    const id = el.dataset.id, x = ui.snow.sites.find(y => y.id === id);
    if (!(await snowAct(id, 'salt', 'skip', NO_NEED))) return;
    geo.sel = null; if (geo.ask && geo.ask.id === id) geo.ask = null;
    geo.undo = { id, step: 'salt', kind: 'skip', name: x.name, at: Date.now(), until: Date.now() + 20000 };
    toast({ title: x.name, text: 'No salt needed. Everyone can see it.', step: 'salt' }); render(); setTimeout(render, 2600);
  },
  'skip-ask': el => { geo.skip = { id: el.dataset.id, step: el.dataset.step }; ui.err = ''; render(); },
  'skip-back': () => { geo.skip = null; ui.err = ''; render(); },
  'skip-pick': async el => {
    const k = geo.skip; if (!k) return;
    const x = ui.snow.sites.find(y => y.id === k.id);
    if (!(await snowAct(k.id, k.step, 'skip', el.dataset.r))) return;
    geo.skip = null; geo.sel = null; if (geo.ask && geo.ask.id === k.id) geo.ask = null;
    geo.undo = { id: k.id, step: k.step, kind: 'skip', name: x.name, at: Date.now(), until: Date.now() + 20000 };
    toast({ title: `${x.name}: ${CANT[k.step]}`, text: 'Everyone can see it.', icon: 'warn' }); render(); setTimeout(render, 2600);
  },
  'skip-undo': el => takeBack(el.dataset.id, el.dataset.step, 'skip'),
  'un-ask': el => { const { id, step } = el.dataset, x = ui.snow.sites.find(y => y.id === id); geo.unask = { id, step, kind: x.steps[step].again ? 'again' : 'tick' }; ui.err = ''; render(); },
  'un-keep': () => { geo.unask = null; ui.err = ''; render(); },
  'un-go': async () => { const u = geo.unask; if (u && await takeBack(u.id, u.step, u.kind)) { geo.unask = null; geo.sel = { site: u.id }; render(); } },
  'again-do': async el => {
    const { id, step } = el.dataset, x = ui.snow.sites.find(y => y.id === id);
    if (await snowAct(id, step, 'again')) { geo.undo = { id, step, kind: 'again', name: x.name, at: Date.now(), until: Date.now() + 20000 }; toast({ title: x.name, text: `${DONE_WORD[step]} again`, step }); ding('tick'); render(); setTimeout(render, 2600); }
  },

  'note-edit': el => { const x = ui.snow.sites.find(y => y.id === el.dataset.id); ui.noteFor = x.id; ui.noteText = x.note || ''; ui.err = ''; ui.view = 'sitenote'; render(); },
  'note-back': () => { ui.err = ''; ui.view = 'snow'; render(); },
  'note-save': async () => {
    ui.busy = 'Saving…'; ui.err = ''; render();
    try { await rpc('tc_site_note_set', { p_device_key: DEVICE, p_location_id: ui.noteFor, p_note: ui.noteText }); ui.view = 'snow'; } catch (e) { ui.err = e.message; }
    ui.busy = ''; render(); if (ui.view === 'snow') loadSnow();
  },
  'map-undo': async () => { const u = geo.undo; if (!u) return; geo.undo = null; if (!(await takeBack(u.id, u.step, u.kind || 'tick'))) { geo.undo = { ...u, until: Date.now() + 20000 }; render(); } },
  'map-pick': el => {
    const id = el.dataset.id, ll = ui.live && ui.live.sites[id];
    geo.sel = { site: id }; geo.route = null; ui.err = ''; render();
    if (ll && geo.map) geo.map.easeTo({ center: [ll[1], ll[0]], zoom: Math.max(geo.map.getZoom(), 14) });
  },
  'map-more': el => { geo.more = geo.more === el.dataset.id ? null : el.dataset.id; render(); },
  'map-close': () => { geo.sel = null; geo.route = null; render(); },
  // Directions: draw the way there on our own map. No truck spot, or no way found: the link opens Google Maps, as before.
  'map-route': (el, e) => {
    const d = mapData(), c = cardSite(d), r = geo.ready ? findRoute(d, c) : null;
    if (!r) { ui.err = "Directions aren't ready yet. Try again in a moment."; render(); return; }
    ui.err = ''; geo.route = r; if (c.next) geo.sel = { site: c.s.id }; render(); mapUp(); fitRoute(r);
  },
  'map-me': () => {
    const d = mapData(), c = cardSite(d); if (!d.me) return;
    const pts = [[d.me.t.lng, d.me.t.lat], ...(c ? [[c.ll[1], c.ll[0]]] : [])];
    geo.map.fitBounds([[Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1]))], [Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))]],
      { padding: { top: 80, bottom: 50, left: 60, right: 60 }, maxZoom: 15, duration: 600 });
  },
  'map-all': () => { geo.hand = Date.now(); mapUp(); fitMap(mapData(), false); },
  light: el => { localStorage.setItem('jwgcrew.light', el.dataset.v || ''); render(); },
  season: el => { localStorage.setItem('jwgcrew.season', el.dataset.v || ''); render(); },
  look: el => { localStorage.setItem('jwgcrew.plain', el.dataset.v || ''); render(); },
  'tab-timeoff': () => { ui.err = ''; ui.toAsk = null; ui.view = 'timeoff'; render(); loadMe(); },
  'to-new': () => newTimeoff(),
  'to-kind': el => { ui.to.kind = el.dataset.id; render(); },
  'to-send': () => sendTimeoff(),
  'to-ask': el => { ui.toAsk = String(el.dataset.id); toAt = Date.now(); render(); },
  'to-keep': () => { ui.toAsk = null; render(); },
  'to-cancel': el => { if (Date.now() - toAt > 500) cancelTimeoff(el.dataset.id); }, // a double tap on Cancel can't also press Yes
  push: () => turnOnPush(),
  'pop-ok': () => closePop(),
  'pop-out': () => { closePop(); startPunch('clock_out'); },
};

// Turned the tablet: lay the snow screen out again and fit the map to its new shape.
let turned = null;
matchMedia('(orientation:landscape)').addEventListener('change', () => {
  clearTimeout(turned);
  turned = setTimeout(() => { if (ui.view !== 'snow' || !ui.snowMap) return; if (!ui.busy) render(); geo.followed = null; if (geo.ready) { if (!land()) fitMap(mapData(), false); else drawMap(); } }, 300);
});
document.addEventListener('touchstart', () => {}, { passive: true }); // lets iPhone show a button's pressed look
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled || !ACTS[el.dataset.act]) return;
  // A new screen ignores taps for a moment, so a double tap can't press the button that just appeared under the finger.
  if (Date.now() - shownAt < 400) return;
  // Sound can only start from a tap, so the first tap anywhere gets it ready.
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!actx && AC) try { actx = new AC(); } catch (x) {}
  if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
  ACTS[el.dataset.act](el, e);
});
function onField(e) {
  const id = e.target.id, v = e.target.value;
  if (id === 'code') {
    ui.code = v;
    document.querySelector('[data-act="code-send"]').disabled = v.replace(/\D/g, '').length !== 4;
    return;
  }
  if (id === 'other') {
    ui.other = v;
    document.querySelector('[data-act="send-reason"]').disabled = !reasonReady();
    return;
  }
  if (id === 'site-note') { ui.noteText = v; return; }
  if (!['to-start', 'to-end', 'to-note'].includes(id)) return;
  const t = ui.to, end = document.getElementById('to-end');
  if (id === 'to-start') { t.start = v; if (!t.endSet || t.end < v) { t.end = v; end.value = v; } end.min = v; } // last day follows the first
  if (id === 'to-end') { t.end = v; t.endSet = true; }
  if (id === 'to-note') t.note = v;
  document.querySelector('[data-act="to-send"]').disabled = !toReady();
}
document.addEventListener('input', onField);
document.addEventListener('change', onField);

// Keep the timers moving; refresh when the phone comes back to the app. The snow list reloads every minute while open.
setInterval(() => { if (['home', 'snow'].includes(ui.view) && !ui.busy) render(); }, 15000);
// The snow list: every 20 seconds while a run is on (so a tick reaches everyone quickly), every minute otherwise.
let snowTick = 0;
setInterval(() => { const on = ui.snow && ui.snow.callout && !ui.snow.callout.closed_at; if (ui.view === 'snow' && document.visibilityState === 'visible' && !ui.busy && (on || ++snowTick % 3 === 0)) loadSnow(); }, 20000);
// Signal is back: send the waiting ticks, and load again whatever failed.
addEventListener('online', () => {
  if (ui.view === 'snow') { loadSnow(); if (ui.snowMap) mapAgain(); return; }
  flushQueue();
  if (!ui.busy && ['loading', 'home', 'timeoff'].includes(ui.view)) loadMe();
  if (!ui.busy && ui.view === 'hours') showHours(ui.weekStart, true);
});
const mapAgain = () => ui.live && window.maplibregl ? loadLive() : showMap(true); // showMap also fetches the map itself if that failed
const RESTING = ['home', 'snow', 'hours', 'timeoff', 'done', 'pending', 'loading', 'code']; // screens with nothing half-typed, safe to reload
setInterval(loadWx, 960000); // the weather picture: every 15 minutes
// Live: every 30 s. Resting: every 2 minutes (the spots only change every 5 anyway), which also notices when it goes live.
setInterval(() => {
  if (ui.view !== 'snow' || !ui.snowMap || document.visibilityState !== 'visible' || ui.busy) return;
  if (Date.now() - geo.got >= (ui.live && ui.live.live ? 28000 : 115000)) loadLive(); // the list brings the map along, so this is for when it didn't
}, 30000);
// Nobody has to close and reopen for an update: an app that is open looks for a new version every minute (one tiny file) and loads it by itself.
const checkUpdate = () => { if (!IOS || STANDALONE || LINK) navigator.serviceWorker.getRegistration().then(r => r && r.update()); };
setInterval(() => { if (document.visibilityState === 'visible') checkUpdate(); }, 60000);
// It waits for a quiet moment: nothing being saved, no question on the card, and no touch for 10 seconds.
let touchedAt = 0;
document.addEventListener('pointerdown', () => { touchedAt = Date.now(); }, { passive: true, capture: true });
const quietNow = () => !ui.busy && (RESTING.includes(ui.view) || (!!LINK && ui.view === 'tswitch')) && !geo.ask && !geo.skip && !geo.unask && Date.now() - touchedAt > 10000;
setInterval(() => { if (ui.reloadDue && quietNow()) location.reload(); }, 3000);
document.addEventListener('visibilitychange', () => {
  keepAwake();
  if (document.visibilityState !== 'visible' || ui.busy) return;
  if (ui.reloadDue && RESTING.includes(ui.view)) return location.reload();
  checkUpdate(); // the Home Screen app resumes, so look for a new version
  if (ui.view === 'done') ui.view = 'home';
  if (['loading', 'home', 'pending', 'timeoff'].includes(ui.view)) loadMe();
  if (ui.view === 'hours') showHours(ui.weekStart, true);
  if (ui.view === 'home' && Date.now() - wxAt > 900000) loadWx();
  if (ui.view === 'snow') loadSnow();
  if (ui.view === 'snow' && ui.snowMap) mapAgain();
});

// ---------- start ----------
if (OLD_PHONE) {
  ui.view = 'old'; render();
} else if (IOS && !STANDALONE && !LINK) { // a link made for one person opens right in Safari
  ui.view = 'install'; render();
} else {
  // A new version takes over: reload into it, unless they're in the middle of something (then on the next return to the app).
  let hadWorker = !!navigator.serviceWorker.controller; // the very first one is this same version, so that one is no update
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadWorker) ui.reloadDue = true;
    hadWorker = true;
  });
  navigator.serviceWorker.register('sw.js');
  render();
  loadMe();
  loadWx();
}

// ---------- light snowfall behind the screen while a run is on (off when the phone asks for less motion) ----------
(function snowfall() {
  const cv = document.getElementById('flakes'); if (!cv) return;
  const cx = cv.getContext('2d'); let fl = [], last = 0;
  const size = () => { cv.width = innerWidth; cv.height = innerHeight; };
  size(); addEventListener('resize', size);
  (function draw(t) {
    requestAnimationFrame(draw);
    const on = document.documentElement.dataset.mood === 'snow' && !ui.snowMap && !CALM.matches && document.visibilityState === 'visible';
    if (!on) { if (fl.length) { fl = []; cx.clearRect(0, 0, cv.width, cv.height); } return; }
    if (t - last < 33) return; last = t; // about 30 frames a second is plenty
    if (!fl.length) fl = Array.from({ length: 36 }, () => ({ x: Math.random() * cv.width, y: Math.random() * cv.height, r: 1 + Math.random() * 2.6, v: .5 + Math.random() * 1.2, w: Math.random() * 6 }));
    cx.clearRect(0, 0, cv.width, cv.height); cx.fillStyle = isNight() ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.95)'; cx.shadowColor = 'rgba(67,138,107,.4)'; cx.shadowBlur = 4;
    for (const f of fl) { f.y += f.v; f.w += .02; if (f.y > cv.height + 5) { f.y = -5; f.x = Math.random() * cv.width; }
      cx.beginPath(); cx.arc(f.x + Math.sin(f.w) * 12, f.y, f.r, 0, 7); cx.fill(); }
  })(0);
})();
