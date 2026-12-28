// JWG Crew office screen (jwgcrew.app/admin/). Plain JS, supabase-js v2 from the CDN.
// Calls only the tc_admin_* RPCs in CONTRACT.md. Hours only, never pay. Times in America/Toronto.

const sb = supabase.createClient(JWG.url, JWG.key);
const TZ = 'America/Toronto';
const TABS = ['today', 'phones', 'review', 'week', 'callouts', 'timeoff', 'vehicles'];

let tab = 'today';
let started = false;
let timer = null;
let snowTimer = null;
let weekStart = null;  // 'YYYY-MM-DD', a Sunday
let weekRows = [];
let reviewRows = [];
let snowId = null;     // call-out whose snow list is showing
let snowOpen = {};     // site id -> detail open
let snowLeft = false;  // "Left to do" filter
let lastSnow = null;

const $ = (id) => document.getElementById(id);

// ---------- text helpers ----------
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showError(text) {
  $('msg').textContent = text;
  $('msg').hidden = false;
  $('msg').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function clearError() { $('msg').hidden = true; }

async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args || {});
  if (error) throw new Error(error.message);
  return data;
}

// ---------- time helpers (America/Toronto) ----------
const partsFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const dowFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });
const mdFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' });
const longFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long', month: 'short', day: 'numeric' });

function tzParts(d) {
  const p = {};
  for (const x of partsFmt.formatToParts(d)) p[x.type] = x.value;
  return p;
}
function torontoDate(d) { const p = tzParts(d); return `${p.year}-${p.month}-${p.day}`; }
function todayStr() { return torontoDate(new Date()); }

function ampm(s) { return s.replace(' AM', ' am').replace(' PM', ' pm'); }
function fmtTime(iso) { return ampm(timeFmt.format(new Date(iso))); }

// Time only if it's today, else "Thu 10:02 pm", else "Dec 12, 10:02 pm".
function fmtWhen(iso) {
  const d = new Date(iso);
  const day = torontoDate(d);
  if (day === todayStr()) return fmtTime(iso);
  if (daysBetween(day, todayStr()) < 7) return `${dowFmt.format(d)} ${fmtTime(iso)}`;
  return `${mdFmt.format(d)}, ${fmtTime(iso)}`;
}

// "07:00" -> "7:00 am"
function fmtClock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// Date-only strings ('YYYY-MM-DD') are handled as UTC midnights so no zone can shift them.
function dayUTC(s) { return new Date(s + 'T00:00:00Z'); }
function addDays(s, n) { const d = dayUTC(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a, b) { return Math.round((dayUTC(b) - dayUTC(a)) / 86400000); }
function sundayOf(s) { return addDays(s, -dayUTC(s).getUTCDay()); }
function fmtDay(s) { return dayUTC(s).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }); }

// ISO -> "YYYY-MM-DDTHH:MM" Toronto wall time, for <input type="datetime-local">
function toLocalInput(iso) { const p = tzParts(new Date(iso)); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; }

// "YYYY-MM-DDTHH:MM" Toronto wall time -> ISO (UTC). Two passes settle the DST offset.
function fromLocalInput(v) {
  const [d, t] = v.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, da, h, mi);
  let ts = want;
  for (let i = 0; i < 2; i++) {
    const p = tzParts(new Date(ts));
    ts += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return new Date(ts).toISOString();
}

// 8.5 -> "8h 30m"
function fmtHours(h) {
  if (h == null) return '—';
  const m = Math.round(Number(h) * 60);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

const KIND = { clock_in: 'Clock in', clock_out: 'Clock out', break_start: 'Break start', break_end: 'Break end', truck: 'Switched truck' };
const FLAG = {
  outside_shop: 'Not at the shop', low_accuracy: 'Weak GPS', unscheduled: 'Not on the schedule',
  truck_mismatch: 'Doesn’t match the truck', open_shift: 'Forgot to clock out?',
  open_long: 'Clocked in over 16 hours', long_shift: 'Shift over 16 hours', break_open: 'Break never ended',
};
const TRUCK_NOTE = 'Matched to truck back in yard';
function flagWords(f) { return FLAG[f] || f.replace(/_/g, ' '); }

function fmtDistance(m) {
  if (m == null) return '';
  return m < 1000 ? `${Math.round(m)} m from the shop` : `${(m / 1000).toFixed(1)} km from the shop`;
}

// ---------- header clock ----------
function tickNow() {
  const d = new Date();
  $('now').textContent = `${longFmt.format(d)} · ${fmtTime(d.toISOString())} · nothing changes hours until you approve it`;
}

// ---------- sign in / out ----------
$('signinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  clearError();
  $('signinBtn').disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  $('signinBtn').disabled = false;
  if (error) showError(error.message);
  else $('password').value = '';
});

$('signOut').addEventListener('click', async () => {
  const { error } = await sb.auth.signOut();
  if (error) showError(error.message);
});

sb.auth.onAuthStateChange((event, session) => {
  // Don't await Supabase calls inside this callback; run them on the next tick.
  setTimeout(() => (session ? startApp(session) : stopApp()), 0);
});

function startApp(session) {
  $('whoEmail').textContent = session.user.email || '';
  $('who').hidden = false;
  $('signin').hidden = true;
  $('app').hidden = false;
  if (started) return;
  started = true;
  clearError();
  weekStart = sundayOf(todayStr());
  const fromHash = location.hash.slice(1);
  showTab(TABS.includes(fromHash) ? fromHash : 'today');
  loadCounts();
  timer = setInterval(() => {
    if (tab === 'today') loadToday();
    loadCounts();
  }, 30000);
  // The snow list refreshes every minute while it's on screen.
  snowTimer = setInterval(() => {
    if (tab === 'callouts' && snowId && !document.hidden) loadSnow();
  }, 60000);
}

function stopApp() {
  started = false;
  clearInterval(timer);
  clearInterval(snowTimer);
  snowId = null;
  $('who').hidden = true;
  $('app').hidden = true;
  $('signin').hidden = false;
  for (const t of TABS) $('tab-' + t).innerHTML = '';
}

// ---------- tabs ----------
document.querySelectorAll('.otab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

function showTab(name) {
  tab = name;
  history.replaceState(null, '', '#' + name);
  document.querySelectorAll('.otab').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  for (const t of TABS) $('tab-' + t).hidden = t !== name;
  clearError();
  ({ today: loadToday, phones: loadPhones, review: loadReview, week: loadWeek, callouts: loadCallouts, timeoff: loadTimeoff, vehicles: loadVehicles })[name]();
}

function setBadge(id, n) {
  $(id).textContent = n;
  $(id).hidden = !n;
}

async function loadCounts() {
  try {
    const [devices, review, timeoff, callouts] = await Promise.all([
      rpc('tc_admin_devices'), rpc('tc_admin_review'), rpc('tc_admin_timeoff'), rpc('tc_admin_callouts')]);
    setBadge('badgePhones', devices.filter((d) => d.status === 'pending').length);
    setBadge('badgeReview', review.length);
    setBadge('badgeTimeoff', timeoff.filter((t) => t.status === 'pending').length);
    setBadge('badgeCallouts', callouts.filter((c) => !c.closed_at).length);
  } catch (err) {
    showError(err.message);
  }
}

// Run an action from a button: disable it, show any error, then reload.
async function act(btn, fn, reload) {
  clearError();
  btn.disabled = true;
  try {
    await fn();
    await reload();
    loadCounts();
  } catch (err) {
    btn.disabled = false;
    showError(err.message);
  }
}

// ---------- Today ----------
function statusPill(r) {
  if (r.state === 'on') return `<span class="pill p-ok">On since ${esc(fmtWhen(r.since))}</span>`;
  if (r.state === 'break') return `<span class="pill p-org">On break since ${esc(fmtWhen(r.since))}</span>`;
  if (r.late) return `<span class="pill p-bad">Not in · due ${esc(fmtClock(r.scheduled.start))}</span>`;
  const lp = r.last_punch;
  if (lp && lp.kind === 'clock_out' && torontoDate(new Date(lp.at)) === todayStr()) return `<span class="pill p-g">Done ${esc(fmtTime(lp.at))}</span>`;
  if (r.scheduled) return `<span class="pill p-g">Due ${esc(fmtClock(r.scheduled.start))}</span>`;
  return '<span class="pill p-g">Off</span>';
}

async function loadToday() {
  const el = $('tab-today');
  let rows;
  try { rows = await rpc('tc_admin_board'); } catch (err) { showError(err.message); return; }
  if (tab !== 'today') return;

  const onNow = rows.filter((r) => r.state !== 'off').length;
  const late = rows.filter((r) => r.late);

  const body = rows.map((r) => {
    const lp = r.last_punch;
    const lpFlags = lp && lp.flags && lp.flags.length ? ` <span class="pill p-org">${esc(lp.flags.map(flagWords).join(', '))}</span>` : '';
    const lateIn = r.late && r.state !== 'off' ? ' <span class="pill p-bad">Late</span>' : '';
    return `<tr>
      <td class="tname"><b>${esc(r.name)}</b></td>
      <td>${statusPill(r)}${lateIn}</td>
      <td data-l="Vehicle" class="${r.state !== 'off' && r.truck ? '' : 'none'}">${r.state !== 'off' && r.truck ? esc(r.truck) : '<span class="muted">—</span>'}</td>
      <td data-l="Scheduled" class="${r.scheduled ? '' : 'none'}">${r.scheduled ? esc(fmtClock(r.scheduled.start) + ' – ' + fmtClock(r.scheduled.end)) : '<span class="muted">not scheduled</span>'}</td>
      <td data-l="Last punch" class="${lp ? '' : 'none'}">${lp ? esc(KIND[lp.kind] || lp.kind) + ' ' + esc(fmtWhen(lp.at)) + lpFlags : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');

  const lateList = late.length
    ? late.map((r) => `<div class="flag ${r.state === 'off' ? 'bad' : ''}"><b>${esc(r.name)}: ${r.state === 'off' ? 'not in yet' : 'came in late'}</b>
        <div class="muted">Due ${esc(fmtClock(r.scheduled.start))}.${r.state === 'off' ? ' No clock-in yet.' : ''}</div></div>`).join('')
    : '<p class="empty">Nobody late. Everyone due so far is in.</p>';

  el.innerHTML = `<div class="og">
    <section class="sec full"><h2>Right now <span class="pill p-ok">${onNow} on the clock</span></h2>
      ${rows.length ? `<div class="scroll"><table class="stack"><tr><th>Name</th><th>Status</th><th>Truck</th><th>Scheduled</th><th>Last punch</th></tr>${body}</table></div>` : '<p class="empty">No active crew.</p>'}
      <p class="muted">Updates every 30 seconds. Overnight shifts count on the day they started.</p></section>
    <section class="sec full"><h2>Late or not in ${late.length ? `<span class="pill p-bad">${late.length}</span>` : ''}</h2>${lateList}</section>
  </div>`;
}

// ---------- Phones ----------
async function loadPhones() {
  const el = $('tab-phones');
  let rows, trucks, cfg;
  try { [rows, trucks, cfg] = await Promise.all([rpc('tc_admin_devices'), rpc('tc_admin_trucks'), rpc('tc_admin_settings')]); } catch (err) { showError(err.message); return; }
  if (tab !== 'phones') return;

  const pending = rows.filter((d) => d.status === 'pending');
  const active = rows.filter((d) => d.status === 'active');

  const pendingHtml = pending.length
    ? pending.map((d) => `<div class="dev pending">
        <div class="info"><b>${esc(d.crew_name)}</b><div class="muted">${esc(d.label || 'Phone')} · asked ${esc(fmtWhen(d.created_at))}</div>
        <div class="muted">${d.truck_id ? 'Only OK it if you just set up a tablet for this truck.' : `Only OK it if ${esc(d.crew_name)} just set up this phone.`}</div></div>
        <button class="sb go big" data-ok="${esc(d.id)}">OK</button>
        <button class="sb no big" data-no="${esc(d.id)}">Not them</button></div>`).join('')
    : '<p class="empty">No phones waiting.</p>';

  const activeHtml = active.length
    ? active.map((d) => `<div class="dev">
        <div class="info"><b>${esc(d.crew_name)}</b><div class="muted">${esc(d.label || 'Phone')}${d.approved_at ? ' · OK’d ' + esc(fmtWhen(d.approved_at)) : ''}</div></div>
        <button class="sb" data-reset="${esc(d.id)}" data-name="${esc(d.truck_id ? d.crew_name : d.crew_name + '’s phone')}">Reset</button></div>`).join('')
    : '<p class="empty">No phones set up yet.</p>';

  const trucksHtml = trucks.length
    ? `<div class="scroll"><table class="stack"><tr><th>Truck</th><th>Last left the yard</th><th>Last back in the yard</th><th>On the phones</th><th></th></tr>
      ${trucks.map((t) => `<tr${t.hidden ? ' class="dim"' : ''}>
        <td class="tname"><b>${esc(t.name)}</b></td>
        <td data-l="Last left the yard">${t.last_out ? esc(fmtWhen(t.last_out)) : '<span class="muted">—</span>'}</td>
        <td data-l="Last back">${t.last_back ? esc(fmtWhen(t.last_back)) : '<span class="muted">—</span>'}</td>
        <td data-l="On the phones">${t.hidden ? '<span class="pill p-g">Hidden</span>' : '<span class="pill p-ok">Shown</span>'}</td>
        <td><button class="sb" data-hide="${esc(t.id)}" data-to="${t.hidden ? '0' : '1'}">${t.hidden ? 'Show' : 'Hide'}</button></td></tr>`).join('')}</table></div>`
    : '<p class="empty">No trucks yet.</p>';

  el.innerHTML = `<div class="og">
    <section class="sec full"><h2>Shop code</h2><p class="shopcode">${esc(cfg.shop_code)}</p>
      <p class="muted">Post this at the shop. A new phone or tablet asks for it once, at setup. It keeps strangers from seeing the crew’s names.</p></section>
    <section class="sec full"><h2>Waiting for your OK ${pending.length ? `<span class="pill p-org">${pending.length}</span>` : ''}</h2>${pendingHtml}</section>
    <section class="sec full"><h2>Phones and tablets in use</h2>${activeHtml}
      <p class="muted">Reset a phone when it's lost, replaced or given to someone else. That person picks their name again and waits for your OK. A truck tablet only shows that truck its snow sites. It can't clock anyone in.</p></section>
    <section class="sec full"><h2>Trucks</h2>${trucksHtml}
      <p class="muted">The crew picks one of these at clock-in. Hide a truck nobody should pick. The list comes from Geotab every 5 minutes.</p></section>
  </div>`;
  el.querySelectorAll('[data-hide]').forEach((b) => b.addEventListener('click', () =>
    act(b, () => rpc('tc_admin_truck_set', { p_id: b.dataset.hide, p_hidden: b.dataset.to === '1' }), loadPhones)));

  el.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', () =>
    act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.ok, p_status: 'active' }), loadPhones)));
  el.querySelectorAll('[data-no]').forEach((b) => b.addEventListener('click', () =>
    act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.no, p_status: 'revoked' }), loadPhones)));
  el.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm(`Reset ${b.dataset.name}? It stops working until it is set up again and you OK it.`)) return;
    act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.reset, p_status: 'revoked' }), loadPhones);
  }));
}

// ---------- Vehicles: who drives what (015) ----------
const vehKind = (c) => c.locked ? 'locked' : c.plow || c.salt || c.day ? 'usual' : 'own';
async function loadVehicles() {
  let data;
  try { data = await rpc('tc_admin_vehicles'); } catch (err) { showError(err.message); return; }
  if (tab === 'vehicles') renderVehicles(data, null);
}
function renderVehicles(data, openId, saved) {
  const el = $('tab-vehicles');
  const name = (id) => { const t = data.trucks.find((x) => x.id === id); return t ? t.name : 'a vehicle that is hidden or gone'; };
  const opts = (cur, none) => `<option value="">${none}</option>` + data.trucks.map((t) => `<option value="${esc(t.id)}"${t.id === cur ? ' selected' : ''}>${esc(t.name)}</option>`).join('')
    + (cur && !data.trucks.some((t) => t.id === cur) ? '<option value="" selected>Hidden or gone, pick another</option>' : '');
  const words = (c) => ({
    locked: () => `<span class="pill p-ok">Always</span> ${esc(name(c.locked))}`,
    usual: () => [['plow', 'Plowing'], ['salt', 'Salting'], ['day', 'Daytime']].filter(([k]) => c[k]).map(([k, w]) => `<span class="pill p-org">${w}</span> ${esc(name(c[k]))}`).join('<br>'),
    own: () => '<span class="muted">Picks their own</span>',
  })[vehKind(c)]();
  const form = (c) => {
    const k = vehKind(c), r = (v, title, text) => `<label class="ck vk"><input type="radio" name="vk" value="${v}"${k === v ? ' checked' : ''}><span><b>${title}</b><span class="muted">${text}</span></span></label>`;
    return `<form class="edit vform">
      ${r('own', 'Picks their own', 'They choose from the list when they clock in.')}
      ${r('locked', 'Always the same vehicle', 'Nothing to pick. They go straight into it.')}
      <div class="vsub" data-for="locked"><label>Vehicle<select name="locked">${opts(c.locked, 'Pick a vehicle')}</select></label></div>
      ${r('usual', 'Depends on the work', 'The right one is already picked. They can still change it.')}
      <div class="vsub" data-for="usual">
        <label>When plowing<select name="plow">${opts(c.plow, 'They pick')}</select></label>
        <label>When only salting<select name="salt">${opts(c.salt, 'They pick')}</select></label>
        <label>Daytime work (bins, junk)<select name="day">${opts(c.day, 'They pick')}</select></label></div>
      <div class="acts"><button class="sb go big" type="submit">Save</button><button class="sb big" type="button" data-cancel>Cancel</button></div></form>`;
  };
  el.innerHTML = `<div class="og"><section class="sec full"><h2>Who drives what</h2>
    <p class="muted">This sets what each person sees when they clock in. The app goes by the call-out: snow means plowing, salt means only salting. With no call-out on, 5 am to 5 pm counts as daytime work. At night with no call-out on, they pick.</p>
    ${data.crew.map((c) => `<div class="dev${c.id === openId ? ' vopen' : ''}" data-crew="${esc(c.id)}"><div class="info"><b>${esc(c.name)}</b>${c.id === saved ? ' <span class="pill p-ok">Saved</span>' : ''}<div>${words(c)}</div></div>
      ${c.id === openId ? form(c) : '<button class="sb big" type="button" data-change>Change</button>'}</div>`).join('') || '<p class="empty">No active crew.</p>'}
    <p class="muted">Someone missing? Add them to the crew in the dashboard first. Then they show up here.</p></section></div>`;
  el.querySelectorAll('[data-change]').forEach((b) => b.addEventListener('click', () => renderVehicles(data, b.closest('.dev').dataset.crew)));
  const f = el.querySelector('.vform'); if (!f) return;
  const show = () => f.querySelectorAll('.vsub').forEach((s) => { s.hidden = s.dataset.for !== f.elements.vk.value; });
  f.addEventListener('change', () => { show(); f.elements.locked.setCustomValidity(''); f.elements.plow.setCustomValidity(''); }); show();
  f.querySelector('[data-cancel]').addEventListener('click', () => renderVehicles(data, null));
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const k = f.elements.vk.value, v = (n, on) => k === on && f.elements[n].value || null;
    const a = { p_crew: openId, p_locked: v('locked', 'locked'), p_plow: v('plow', 'usual'), p_salt: v('salt', 'usual'), p_day: v('day', 'usual') };
    if (k === 'locked') f.elements.locked.setCustomValidity(a.p_locked ? '' : 'Pick the vehicle.');
    if (k === 'usual') f.elements.plow.setCustomValidity(a.p_plow || a.p_salt || a.p_day ? '' : 'Pick at least one vehicle.');
    if (!f.reportValidity()) return;
    let fresh;
    act(f.querySelector('[type=submit]'), async () => { fresh = await rpc('tc_admin_vehicle_set', a); }, async () => renderVehicles(fresh, null, a.p_crew));
  });
}

// ---------- Needs a look ----------
// Three kinds of item (CONTRACT.md phase 2): 'punch' = a flagged punch, 'truck' = a clock-out that doesn't match
// the truck's yard return, 'open' = still clocked in an hour after the truck got back.
async function loadReview() {
  const el = $('tab-review');
  let rows;
  try { rows = await rpc('tc_admin_review'); } catch (err) { showError(err.message); return; }
  if (tab !== 'review') return;
  reviewRows = rows;

  if (!rows.length) {
    el.innerHTML = '<section class="sec"><h2>Needs a look</h2><p class="empty">All clear. Nothing to check.</p></section>';
    return;
  }

  el.innerHTML = `<section class="sec"><h2>Needs a look <span class="pill p-org">${rows.length}</span></h2>
    <p class="muted">Oldest first. Nothing changes hours until you decide.</p>
    ${rows.map((r, i) => reviewCard(r, i)).join('')}</section>`;

  el.querySelectorAll('.flag').forEach((card) => wireReview(card, reviewRows[+card.dataset.i]));
}

function truckBackText(r) {
  return r.truck_back ? `Truck back in yard ${fmtTime(r.truck_back)}` : '';
}

function reviewCard(r, i) {
  const day = esc(fmtDay(torontoDate(new Date(r.at))));
  const form = `<form class="edit" hidden>
      <label data-only="time">Time<input type="datetime-local" class="newAt"></label>
      <label>Note (required)<textarea class="note" placeholder="Why" required></textarea></label>
      <div class="acts"><button class="sb go" type="submit" data-act="save">Save</button><button class="sb" type="button" data-act="cancel">Cancel</button></div>
    </form>`;

  const pills = (r.flags || []).map((f) => `<span class="pill p-org">${esc(flagWords(f))}</span>`).join('');
  if (r.type === 'truck' && !r.flags.includes('truck_mismatch')) {
    const p = r.punch;
    return `<div class="flag" data-i="${i}">
      <div class="head"><b>${esc(r.crew_name)}: ${esc(fmtWhen(r.clock_in))} to ${esc(fmtTime(p.at))}</b><span class="muted">${day}</span></div>
      <div class="pills">${pills}</div>
      <div class="acts">
        <button class="sb go" data-act="keep">It’s right, keep it</button>
        <button class="sb" data-act="time">Change the clock-out time</button>
      </div>${form}</div>`;
  }
  if (r.type === 'truck') {
    const p = r.punch;
    return `<div class="flag" data-i="${i}">
      <div class="head"><b>${esc(r.crew_name)}: clocked out ${esc(fmtTime(p.at))} · truck back in the yard ${esc(fmtTime(r.truck_back))}${r.truck ? ` (${esc(r.truck)})` : ''}</b><span class="muted">${day}</span></div>
      <div class="pills">${pills}</div>
      <div class="acts">
        <button class="sb go" data-act="truck">Pay to truck time</button>
        <button class="sb" data-act="keep">Keep ${esc(fmtTime(p.at))}</button>
      </div>${form}</div>`;
  }

  if (r.type === 'open') {
    return `<div class="flag bad" data-i="${i}">
      <div class="head"><b>${esc(r.crew_name)}: still clocked in${r.truck_back ? ` · truck back in yard ${esc(fmtTime(r.truck_back))}` : ''}${r.truck ? ` (${esc(r.truck)})` : ''}</b><span class="muted">${day}</span></div>
      <div class="pills">${pills}</div>
      <div class="muted">Clocked in ${esc(fmtWhen(r.clock_in))}</div>
      <div class="acts">
        ${r.suggested_at ? `<button class="sb go" data-act="out">Clock out at ${esc(fmtTime(r.suggested_at))}</button>` : ''}
        <button class="sb${r.suggested_at ? '' : ' go'}" data-act="outAt">Clock out at ${r.suggested_at ? 'another' : 'a'} time</button>
      </div>${form}</div>`;
  }

  const p = r.punch;
  const flags = (p.flags || []).map((f) => {
    const extra = f === 'low_accuracy' && p.accuracy_m != null ? ` (±${Math.round(p.accuracy_m)} m)` : '';
    return `<span class="pill p-org">${esc(flagWords(f) + extra)}</span>`;
  }).join('');
  const where = [fmtDistance(p.dist_shop_m)];
  if (p.lat != null && p.lng != null) where.push(`<a href="https://www.google.com/maps?q=${encodeURIComponent(p.lat + ',' + p.lng)}" target="_blank" rel="noopener">Open in Google Maps</a>`);
  const truck = [r.truck ? `Truck: ${esc(r.truck)}` : '', esc(truckBackText(r))].filter(Boolean).join(' · ');
  return `<div class="flag ${p.flags && p.flags.includes('outside_shop') ? 'bad' : ''}" data-i="${i}">
    <div class="head"><b>${esc(r.crew_name)}: ${esc(KIND[p.kind] || p.kind)} ${esc(fmtTime(p.at))}</b><span class="muted">${day}</span></div>
    <div class="pills">${flags}</div>
    <div class="muted">Reason: ${p.reason ? `“${esc(p.reason)}”` : 'none given'}</div>
    <div class="muted">${where.filter(Boolean).join(' · ')}</div>
    ${truck ? `<div class="muted">${truck}</div>` : ''}
    <div class="acts">
      <button class="sb go" data-act="ok">OK as punched</button>
      ${r.suggested_at ? `<button class="sb go" data-act="truck">Pay to truck time (${esc(fmtTime(r.suggested_at))})</button>` : ''}
      <button class="sb" data-act="time">Change time</button>
      <button class="sb no" data-act="reject">Reject</button>
    </div>${form}</div>`;
}

// Form modes: time (decide at a new time), reject, truck (decide at the yard time),
// out (office clock-out at the yard time), outAt (office clock-out at a time Barb picks).
function wireReview(card, r) {
  const id = r.punch ? r.punch.id : null;
  const edit = card.querySelector('.edit');
  const newAt = card.querySelector('.newAt');
  const note = card.querySelector('.note');
  const save = card.querySelector('[data-act="save"]');
  let mode = '';

  const on = (name, fn) => { const b = card.querySelector(`[data-act="${name}"]`); if (b) b.addEventListener('click', fn); };

  on('ok', (e) => act(e.currentTarget, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: null, p_note: null }), loadReview));
  on('keep', (e) => act(e.currentTarget, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: null, p_note: null }), loadReview));

  const LABEL = {
    time: ['Save new time', 'sb go'], reject: ['Reject punch', 'sb no'], truck: [`Pay to ${fmtTime(r.suggested_at || r.at)}`, 'sb go'],
    out: [`Clock out at ${fmtTime(r.suggested_at || r.at)}`, 'sb go'], outAt: ['Clock out', 'sb go'],
  };
  function open(m) {
    mode = m;
    edit.hidden = false;
    const pickTime = m === 'time' || m === 'outAt';
    card.querySelector('[data-only="time"]').hidden = !pickTime;
    newAt.required = pickTime;
    newAt.value = toLocalInput(m === 'outAt' ? (r.suggested_at || new Date().toISOString()) : (r.punch ? r.punch.at : r.at));
    note.value = m === 'truck' || m === 'out' ? TRUCK_NOTE : '';
    note.setCustomValidity('');
    save.textContent = LABEL[m][0];
    save.className = LABEL[m][1];
    (pickTime ? newAt : note).focus();
  }
  ['time', 'reject', 'truck', 'out', 'outAt'].forEach((m) => on(m, () => open(m)));
  on('cancel', () => { edit.hidden = true; note.value = ''; });
  note.addEventListener('input', () => note.setCustomValidity(''));

  edit.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = note.value.trim();
    note.setCustomValidity(text ? '' : 'Write a short note first.');
    if (!edit.reportValidity()) return;
    const call = {
      time: () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: fromLocalInput(newAt.value), p_note: text }),
      reject: () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: false, p_at: null, p_note: text }),
      truck: () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: r.suggested_at, p_note: text }),
      out: () => rpc('tc_admin_clock_out', { p_crew: r.crew_id, p_at: r.suggested_at, p_note: text }),
      outAt: () => rpc('tc_admin_clock_out', { p_crew: r.crew_id, p_at: fromLocalInput(newAt.value), p_note: text }),
    }[mode];
    act(save, call, loadReview);
  });
}

// ---------- Week ----------
async function loadWeek() {
  const el = $('tab-week');
  const ws = weekStart;
  let rows;
  try { rows = await rpc('tc_admin_week', { p_week_start: ws }); } catch (err) { showError(err.message); return; }
  if (tab !== 'week' || ws !== weekStart) return;
  weekRows = rows;

  const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(ws, i));
  const head = dates.map((d) => `<th>${esc(fmtDay(d))}</th>`).join('');

  const body = rows.map((r) => {
    const byDate = {};
    for (const d of r.days || []) (byDate[d.date] = byDate[d.date] || []).push(d);
    const cells = dates.map((date) => {
      const shifts = byDate[date] || [];
      const open = `<td class="daycell${shifts.length ? '' : ' none'}" data-l="${esc(fmtDay(date))}" tabindex="0" role="button" data-crew="${esc(r.crew_id)}" data-date="${date}">`;
      if (!shifts.length) return open + '<span class="muted">—</span></td>';
      return open + shifts.map((s) => {
        const span = `${fmtTime(s.start)} – ${s.end ? fmtTime(s.end) : 'now'}`;
        const brk = s.break_min ? `<span class="muted">${esc(s.break_min)} min break</span>` : '';
        const truck = s.truck ? `<span class="muted"${s.truck_back ? ` title="Truck back in yard ${esc(fmtTime(s.truck_back))}"` : ''}>${esc(s.truck)}</span>` : '';
        const chk = s.flags && s.flags.length ? `<span class="pill p-org chk">${esc(s.flags.map(flagWords).join(', '))}</span>` : '';
        return `<b>${esc(fmtHours(s.hours))}</b><span class="muted">${esc(span)}</span>${brk}${truck}${chk}`;
      }).join('<br>') + '</td>';
    }).join('');
    return `<tr><td class="tname"><b>${esc(r.name)}</b><button class="sb alldays" type="button">All days</button></td>${cells}<td class="tot">${esc(fmtHours(r.total_hours))}</td></tr>`;
  }).join('');

  const isThis = ws === sundayOf(todayStr());
  el.innerHTML = `<section class="sec">
    <div class="weekbar">
      <h2>Week of ${esc(fmtDay(ws))}${isThis ? ' <span class="pill p-ok">this week</span>' : ''}</h2>
      <button class="sb" id="wkPrev">‹ Prev week</button>
      ${isThis ? '' : '<button class="sb" id="wkThis">This week</button>'}
      <button class="sb" id="wkNext">Next week ›</button>
      <button class="sb go" id="wkCsv"${rows.length ? '' : ' disabled'}>Download CSV</button>
      <button class="sb go" id="wkIif"${rows.length ? '' : ' disabled'}>QuickBooks file</button>
    </div>
    ${rows.length ? `<div class="scroll"><table class="wk"><tr><th>Name</th>${head}<th>Total</th></tr>${body}</table></div>` : '<p class="empty">No hours this week.</p>'}
    <p class="muted"><b>Tap any day</b> to see its punches, fix a time, or add a punch someone missed.</p>
    <div id="day"></div>
    <p class="muted">Sunday to Saturday. Hours are clock-in to clock-out, less any unpaid break. Overnight shifts count on the day they started. A shift still open shows its hours so far and ends in “now”; it is left out of both files until it has a clock-out. Hover a truck to see when it got back to the yard.</p>
    <p class="muted">QuickBooks file: names must match QuickBooks exactly. Import it with File → Utilities → Import → IIF Files.</p>
  </section>`;

  $('wkPrev').addEventListener('click', () => { weekStart = addDays(weekStart, -7); loadWeek(); });
  $('wkNext').addEventListener('click', () => { weekStart = addDays(weekStart, 7); loadWeek(); });
  if ($('wkThis')) $('wkThis').addEventListener('click', () => { weekStart = sundayOf(todayStr()); loadWeek(); });
  el.querySelectorAll('.daycell').forEach((c) => {
    const go = () => openDay(c.dataset.crew, c.dataset.date);
    c.addEventListener('click', go);
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  });
  el.querySelectorAll('.alldays').forEach((b) => b.addEventListener('click', () => { b.textContent = b.closest('tr').classList.toggle('all') ? 'Days worked' : 'All days'; }));
  $('wkCsv').addEventListener('click', downloadCsv);
  $('wkIif').addEventListener('click', (e) => downloadIif(e.currentTarget));
}

// ---------- One person's day (opened from the Week table) ----------
// Every punch that day (and the next morning, for overnight shifts). The office can change a time, remove a punch,
// put a removed one back, or add one that was missed. Every change needs a note and is kept in the history.
const PSTATUS = { ok: ['OK', 'p-ok'], pending: ['In Needs a look', 'p-org'], approved: ['OK’d by the office', 'p-ok'], rejected: ['Not counted', 'p-g'] };
async function openDay(crew, date) {
  clearError();
  let d;
  try { d = await rpc('tc_admin_day', { p_crew: crew, p_date: date }); } catch (err) { showError(err.message); return; }
  const el = $('day');
  if (tab !== 'week' || !el) return;
  const list = d.punches.length ? d.punches.map((p) => {
    const st = PSTATUS[p.status];
    const notes = (p.notes || []).map((n) => `<div class="muted">${esc(fmtWhen(n.at))}: ${esc(n.note || n.action)}</div>`).join('');
    return `<div class="dev${p.status === 'rejected' ? ' dim' : ''}">
      <div class="info"><b>${esc(KIND[p.kind] || p.kind)} · ${esc(fmtWhen(p.at))}</b> <span class="pill ${st[1]}">${esc(st[0])}</span>
        <div class="muted">${[p.truck ? esc(p.truck) : '', p.by_office ? 'Added by the office' : '', p.reason && !p.by_office ? `“${esc(p.reason)}”` : ''].filter(Boolean).join(' · ')}</div>${notes}</div>
      <button class="sb" data-pm="change" data-id="${esc(p.id)}" data-at="${esc(p.at)}">Change time</button>
      ${p.status === 'rejected' ? `<button class="sb" data-pm="back" data-id="${esc(p.id)}">Put back</button>` : `<button class="sb no" data-pm="remove" data-id="${esc(p.id)}">Remove</button>`}</div>`;
  }).join('') : '<p class="empty">No punches this day.</p>';
  el.innerHTML = `<section class="sec day">
    <div class="weekbar"><h2>${esc(d.name)} · ${esc(fmtDay(date))}</h2><button class="sb go" data-pm="add">Add a punch</button><button class="sb" id="dayClose">Close</button></div>
    ${list}
    <form class="edit" id="dayForm" hidden>
      <b id="dfTitle"></b>
      <label id="dfKindL">Punch<select id="dfKind">${['clock_in', 'clock_out', 'break_start', 'break_end'].map((k) => `<option value="${k}">${KIND[k]}</option>`).join('')}</select></label>
      <label id="dfAtL">Time<input type="datetime-local" id="dfAt"></label>
      <label id="dfTruckL">Truck<select id="dfTruck"><option value="">No truck</option>${d.trucks.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
      <label>Note (required)<textarea id="dfNote" placeholder="Why" required></textarea></label>
      <div class="acts"><button class="sb go" type="submit" id="dfSave">Save</button><button class="sb" type="button" id="dfCancel">Cancel</button></div>
    </form></section>`;
  const form = $('dayForm');
  let mode = '', id = null;
  const TITLE = { add: 'Add a punch', change: 'Change the time', remove: 'Remove this punch (it stays in the history, but no longer counts)', back: 'Put this punch back' };
  const showTruck = () => { $('dfTruckL').hidden = mode !== 'add' || $('dfKind').value !== 'clock_in'; };
  el.querySelectorAll('[data-pm]').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.pm; id = b.dataset.id || null;
    form.hidden = false;
    $('dfTitle').textContent = TITLE[mode];
    $('dfKindL').hidden = mode !== 'add';
    const pick = mode === 'add' || mode === 'change';
    $('dfAtL').hidden = !pick;
    $('dfAt').required = pick;
    $('dfAt').value = mode === 'change' ? toLocalInput(b.dataset.at) : date === todayStr() ? toLocalInput(new Date().toISOString()) : `${date}T07:00`;
    $('dfNote').value = '';
    $('dfSave').className = mode === 'remove' ? 'sb no' : 'sb go';
    showTruck();
    (pick ? $('dfAt') : $('dfNote')).focus();
  }));
  $('dfKind').addEventListener('change', showTruck);
  $('dfCancel').addEventListener('click', () => { form.hidden = true; });
  $('dayClose').addEventListener('click', () => { el.innerHTML = ''; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('dfNote').value.trim();
    $('dfNote').setCustomValidity(text ? '' : 'Write a short note first.');
    if (!form.reportValidity()) return;
    const call = mode === 'add'
      ? () => rpc('tc_admin_punch_add', { p_crew: crew, p_kind: $('dfKind').value, p_at: fromLocalInput($('dfAt').value),
          p_truck: $('dfKind').value === 'clock_in' ? ($('dfTruck').value || null) : null, p_note: text })
      : () => rpc('tc_admin_punch_set', { p_id: id, p_at: mode === 'change' ? fromLocalInput($('dfAt').value) : null, p_remove: mode === 'remove', p_note: text, p_date: date });
    act($('dfSave'), call, async () => { await loadWeek(); await openDay(crew, date); });
  });
  $('dfNote').addEventListener('input', () => $('dfNote').setCustomValidity(''));
  el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function saveFile(text, type, name) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// One row per person: decimal hours for each day (several shifts in a day are added), then the week total.
function downloadCsv() {
  const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(weekStart, i));
  const lines = [['Name', ...dates.map((d) => `${fmtDay(d).slice(0, 3)} ${d}`), 'Total hours']];
  for (const r of weekRows) {
    const sums = dates.map((date) => {
      const shifts = (r.days || []).filter((d) => d.date === date && d.end); // finished shifts only, same as the QuickBooks file
      return shifts.length ? shifts.reduce((a, s) => a + Number(s.hours || 0), 0).toFixed(2) : '';
    });
    lines.push([r.name, ...sums, sums.reduce((a, v) => a + Number(v || 0), 0).toFixed(2)]);
  }
  const csv = lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  saveFile(csv, 'text/csv;charset=utf-8', `jwg-hours-week-of-${weekStart}.csv`);
}

// QuickBooks Desktop IIF: one TIMEACT row per finished shift (CONTRACT.md "QuickBooks IIF").
// Open shifts are left out. Warns first if a shift still has a flag waiting in Needs a look.
async function downloadIif(btn) {
  clearError();
  btn.disabled = true;
  let cfg, review;
  try {
    [cfg, review] = await Promise.all([rpc('tc_admin_settings'), rpc('tc_admin_review')]);
  } catch (err) {
    btn.disabled = false;
    showError(err.message);
    return;
  }
  btn.disabled = false;

  const clean = (s) => String(s).replace(/[\t\r\n]/g, ' ');
  const lines = ['!TIMEACT\tDATE\tJOB\tEMP\tITEM\tPITEM\tDURATION\tPROJ\tNOTE\tXFERTOPAYROLL\tBILLINGSTATUS'];
  const open = [];
  const undecided = [];
  for (const r of weekRows) {
    for (const s of r.days || []) {
      const when = `${r.name}, ${fmtDay(s.date)}`;
      if (!s.end) { open.push(when); continue; }
      const a = Date.parse(s.start), b = Date.parse(s.end);
      if (s.flags && s.flags.length && review.some((x) => x.crew_id === r.crew_id && Date.parse(x.at) >= a && Date.parse(x.at) <= b)) undecided.push(when);
      const [y, m, d] = s.date.split('-');
      const mins = Math.round(Number(s.hours) * 60);
      const dur = `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
      lines.push(['TIMEACT', `${m}/${d}/${y}`, '', clean(r.name), '', clean(cfg.qb_item), dur, '', '', 'Y', '0'].join('\t'));
    }
  }
  if (lines.length === 1) { showError('No finished shifts this week, so there’s nothing to send to QuickBooks.'); return; }

  const warn = [];
  if (undecided.length) warn.push(`These shifts still have a flag you haven’t decided (see Needs a look):\n  ${undecided.join('\n  ')}`);
  if (open.length) warn.push(`These shifts are still open, so they’re left out of the file:\n  ${open.join('\n  ')}`);
  if (warn.length && !confirm(`${warn.join('\n\n')}\n\nDownload the QuickBooks file anyway?`)) return;

  saveFile(lines.join('\r\n') + '\r\n', 'text/plain;charset=utf-8', `jwg-hours-${weekStart}.iif`);
}

// ---------- Call-outs ----------
const CO_KIND = { snow: 'Snow call-out', salt: 'Salt run', other: 'Call-out' };

async function loadCallouts() {
  if (snowId) return loadSnow();
  const el = $('tab-callouts');
  let list, board;
  try { [list, board] = await Promise.all([rpc('tc_admin_callouts'), rpc('tc_admin_board')]); } catch (err) { showError(err.message); return; }
  if (tab !== 'callouts' || snowId) return;

  const openCount = list.filter((c) => !c.closed_at).length;
  const cards = list.length ? list.map((c) => `<div class="flag ${c.closed_at ? 'info' : ''}">
      <div class="head"><b>${esc(CO_KIND[c.kind])} · starts ${esc(fmtWhen(c.starts_at))}</b>
        ${c.closed_at ? `<span class="pill p-g">Closed ${esc(fmtWhen(c.closed_at))}</span>` : '<span class="pill p-ok">Open</span>'}</div>
      <div>Who: ${c.crew ? esc(c.crew.join(', ')) : 'Everyone'}</div>
      ${c.note ? `<div class="muted">“${esc(c.note)}”</div>` : ''}
      <div class="muted">${esc(c.clocked_in)} clocked in for it</div>
      <div class="acts">
        ${c.kind !== 'other' ? `<button class="sb go" data-snow="${esc(c.id)}">Snow list</button>` : ''}
        ${c.closed_at ? '' : `<button class="sb no" data-close="${esc(c.id)}">Close call-out</button>`}
      </div></div>`).join('')
    : '<p class="empty">No call-outs in the last two weeks.</p>';

  const names = board.map((b) => `<label class="ck"><input type="checkbox" value="${esc(b.crew_id)}">${esc(b.name)}</label>`).join('');

  el.innerHTML = `<div class="og">
    <section class="sec"><h2>Call-outs ${openCount ? `<span class="pill p-ok">${openCount} open</span>` : ''}</h2>${cards}</section>
    <section class="sec"><h2>New call-out</h2>
      <form id="coForm" class="coform">
        <label>What<select id="coKind"><option value="snow">Snow</option><option value="salt">Salt run</option><option value="other">Other</option></select></label>
        <label>Starts<input type="datetime-local" id="coAt" required value="${esc(toLocalInput(new Date().toISOString()))}"></label>
        <fieldset><legend>Who</legend>
          <label class="ck"><input type="radio" name="coWho" value="all" checked>Everyone</label>
          <label class="ck"><input type="radio" name="coWho" value="pick">Pick names</label>
          <div class="names" id="coNames" hidden>${names}</div>
        </fieldset>
        <label>Note (optional)<input type="text" id="coNote" maxlength="300" placeholder="e.g. Plow everything, salt after"></label>
        <button class="sb go big" type="submit" id="coGo">Start call-out</button>
        <p class="muted">The people called get a push on their phone. Their clock opens an hour before the start, with no “not on the schedule” flag. A snow or salt call-out turns on the snow list.</p>
      </form></section>
  </div>`;

  el.querySelectorAll('[data-snow]').forEach((b) => b.addEventListener('click', () => {
    snowId = b.dataset.snow; snowOpen = {}; snowLeft = false; lastSnow = null; loadSnow();
  }));
  el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm('Close this call-out? Clock-ins after this are back to normal rules.')) return;
    act(b, () => rpc('tc_admin_callout_close', { p_id: b.dataset.close }), loadCallouts);
  }));
  el.querySelectorAll('[name="coWho"]').forEach((r) => r.addEventListener('change', () => {
    $('coNames').hidden = el.querySelector('[name="coWho"]:checked').value !== 'pick';
  }));
  $('coForm').addEventListener('submit', (e) => {
    e.preventDefault();
    clearError();
    const pick = el.querySelector('[name="coWho"]:checked').value === 'pick';
    const ids = [...$('coNames').querySelectorAll('input:checked')].map((x) => x.value);
    if (pick && !ids.length) { showError('Pick at least one name, or choose Everyone.'); return; }
    act($('coGo'), () => rpc('tc_admin_callout_new', {
      p_kind: $('coKind').value, p_starts_at: fromLocalInput($('coAt').value),
      p_crew_ids: pick ? ids : null, p_note: $('coNote').value.trim() || null,
    }), loadCallouts);
  });
}

// ---------- Snow list (same look and words as the practice snow screen) ----------
const SNOW_GROUPS = [
  ['E', 'Downtown & East End', '#00732e'], ['N', 'North End', '#2563eb'], ['W', 'West End', '#9333ea'],
  ['A', 'Essa & Ardagh', '#db2777'], ['SB', 'South End · Bayview side', '#ea580c'], ['SV', 'South End · Veterans side', '#0891b2'],
];

async function loadSnow() {
  const id = snowId;
  let data;
  try { data = await rpc('tc_admin_snow', { p_callout: id }); } catch (err) { showError(err.message); return; }
  if (tab !== 'callouts' || snowId !== id) return;
  lastSnow = data;
  renderSnow();
}

function snowMin(m) { return m < 1 ? `${Math.round(m * 60)} sec` : `${Math.round(m)} min`; }

function renderSnow() {
  const el = $('tab-callouts');
  const { callout, synced_at, sites } = lastSnow;
  const salt = callout.kind === 'salt';
  const done = sites.filter((s) => s.done_at).length;
  const nowCount = sites.filter((s) => s.now && s.now.length).length;
  const allDone = sites.length && done === sites.length;

  const groups = SNOW_GROUPS.map(([g, name, color]) => {
    const all = sites.filter((s) => s.group === g).sort((a, b) => a.stop - b.stop);
    if (!all.length) return '';
    const gd = all.filter((s) => s.done_at).length;
    const rows = all.filter((s) => !snowLeft || !s.done_at).map((s) => {
      const here = s.now && s.now.length;
      let right = '<span class="sn-st sn-no">Not yet</span>', cls = '';
      if (here) {
        const v = s.now[0];
        right = `<span class="sn-st sn-now"><i></i>${esc(v.truck)} · ${Math.max(0, Math.round((Date.now() - Date.parse(v.since)) / 60000))}m</span>`;
        cls = s.done_at ? 'ok now' : 'now';
      } else if (s.done_at) {
        right = `<span class="sn-st sn-ok">✓ ${esc(fmtTime(s.done_at))}</span>`; cls = 'ok';
      } else if (s.visits && s.visits.length) {
        right = '<span class="sn-st sn-past">Drove past?</span>';
      }
      const detail = snowOpen[s.id] ? `<div class="sn-detail">${s.visits && s.visits.length
        ? s.visits.map((v) => `<div><b>${esc(v.truck)}</b> · ${esc(fmtTime(v.arrive))}${v.open ? ', still there' : `–${esc(fmtTime(v.depart))}`} · ${esc(snowMin(Number(v.min)))}${v.counts ? '' : ' <span class="muted">(too short to count)</span>'}</div>`).join('')
        : s.tapped_by ? '' : '<div class="muted">No truck has stopped here yet.</div>'}${s.tapped_by ? `<div>Tapped “Salted” by <b>${esc(s.tapped_by)}</b></div>` : ''}</div>` : '';
      return `<button class="sn-row ${cls}" type="button" data-site="${esc(s.id)}"><span class="sn-code" style="background:${color}">${esc(s.code)}</span><span class="sn-name">${esc(s.name)}</span>${right}</button>${detail}`;
    }).join('');
    if (!rows) return '';
    return `<div class="sn-group"><div class="sn-gh"><span style="color:${color}">●</span> ${esc(name)}<span class="muted">${gd} of ${all.length}</span></div>${rows}</div>`;
  }).join('');

  el.innerHTML = `<section class="sec sn-sec">
    <div class="weekbar"><h2>Snow list · ${esc(CO_KIND[callout.kind])}, started ${esc(fmtWhen(callout.starts_at))}</h2>
      <button class="sb" id="snRefresh">Refresh</button><button class="sb" id="snBack">‹ Back to call-outs</button></div>
    <div class="sn-hero"><b>${done} of ${sites.length} done</b>
      <span>${allDone ? 'Every site is done.' : `${nowCount ? `${nowCount} being done right now. ` : ''}${salt ? 'Ticks itself. Salters can tap too.' : 'Ticks itself from the trucks.'}`}</span></div>
    <div class="sn-bar"><i style="width:${sites.length ? (done / sites.length * 100).toFixed(1) : 0}%"></i></div>
    <p class="muted">${callout.closed_at ? `Call-out closed ${esc(fmtWhen(callout.closed_at))}. ` : ''}Trucks last checked ${synced_at ? esc(fmtWhen(synced_at)) : 'never'}. This page refreshes every minute.</p>
    <div class="chips"><button class="chip ${snowLeft ? '' : 'on'}" type="button" data-left="">All sites</button><button class="chip ${snowLeft ? 'on' : ''}" type="button" data-left="1">Left to do (${sites.length - done})</button></div>
    <div class="sn-list">${groups || '<p class="empty">Nothing left.</p>'}</div>
    <p class="muted">Click a site to see which trucks were there.</p>
  </section>`;

  $('snBack').addEventListener('click', () => { snowId = null; lastSnow = null; loadCallouts(); });
  $('snRefresh').addEventListener('click', loadSnow);
  el.querySelectorAll('[data-left]').forEach((b) => b.addEventListener('click', () => { snowLeft = !!b.dataset.left; renderSnow(); }));
  el.querySelectorAll('[data-site]').forEach((b) => b.addEventListener('click', () => { snowOpen[b.dataset.site] = !snowOpen[b.dataset.site]; renderSnow(); }));
}

// ---------- Time off ----------
function fmtRange(start, end) {
  const n = daysBetween(start, end) + 1;
  return start === end ? fmtDay(start) : `${fmtDay(start)} – ${fmtDay(end)} (${n} days)`;
}

async function loadTimeoff() {
  const el = $('tab-timeoff');
  let rows;
  try { rows = await rpc('tc_admin_timeoff'); } catch (err) { showError(err.message); return; }
  if (tab !== 'timeoff') return;

  const pending = rows.filter((t) => t.status === 'pending');
  const answered = rows.filter((t) => t.status !== 'pending');

  const pendingHtml = pending.length ? pending.map((t) => `<div class="flag" data-id="${esc(t.id)}">
      <div class="head"><b>${esc(t.crew_name)}: ${esc(t.kind_label || t.kind)}</b><span class="muted">asked ${esc(fmtWhen(t.created_at))}</span></div>
      <div><b>${esc(fmtRange(t.start, t.end))}</b></div>
      ${t.note ? `<div class="muted">“${esc(t.note)}”</div>` : ''}
      <div class="muted">OK puts ${t.start === t.end ? 'this day' : 'these days'} into the scheduler as away (${esc(t.kind_label || t.kind)}).</div>
      <div class="acts"><button class="sb go" data-act="ok">OK</button><button class="sb no" data-act="no">Not OK</button></div>
      <form class="edit" hidden>
        <label><span class="noteLabel">Note</span><textarea class="note"></textarea></label>
        <div class="acts"><button class="sb go" type="submit" data-act="save">Save</button><button class="sb" type="button" data-act="cancel">Cancel</button></div>
      </form></div>`).join('')
    : '<p class="empty">No time off waiting.</p>';

  const answeredHtml = answered.length ? `<div class="scroll"><table class="stack"><tr><th>Name</th><th>Days</th><th>Kind</th><th>Answer</th><th>Note</th><th>Answered</th></tr>
      ${answered.map((t) => `<tr><td class="tname"><b>${esc(t.crew_name)}</b></td><td data-l="Days">${esc(fmtRange(t.start, t.end))}</td><td data-l="Kind">${esc(t.kind_label || t.kind)}</td>
        <td>${t.status === 'approved' ? '<span class="pill p-ok">OK’d</span>' : '<span class="pill p-bad">Not OK’d</span>'}</td>
        <td data-l="Note" class="${t.decision_note ? '' : 'none'}">${t.decision_note ? esc(t.decision_note) : '<span class="muted">—</span>'}</td>
        <td data-l="Answered">${t.decided_at ? esc(fmtWhen(t.decided_at)) : ''}</td></tr>`).join('')}</table></div>`
    : '<p class="empty">Nothing answered lately.</p>';

  el.innerHTML = `<div class="og">
    <section class="sec full"><h2>Waiting for your answer ${pending.length ? `<span class="pill p-org">${pending.length}</span>` : ''}</h2>${pendingHtml}
      <p class="muted">OK writes the days into the dashboard scheduler as away. They get a push either way.</p></section>
    <section class="sec full"><h2>Answered lately</h2>${answeredHtml}</section>
  </div>`;

  el.querySelectorAll('.flag[data-id]').forEach((card) => {
    const id = card.dataset.id;
    const edit = card.querySelector('.edit');
    const note = card.querySelector('.note');
    const save = card.querySelector('[data-act="save"]');
    let ok = true;
    function open(isOk) {
      ok = isOk;
      note.setCustomValidity('');
      edit.hidden = false;
      card.querySelector('.noteLabel').textContent = isOk ? 'Note (optional)' : 'Note (required)';
      note.placeholder = isOk ? 'Anything they should know' : 'Why not';
      save.textContent = isOk ? 'OK it' : 'Say not OK';
      save.className = isOk ? 'sb go' : 'sb no';
      note.focus();
    }
    card.querySelector('[data-act="ok"]').addEventListener('click', () => open(true));
    card.querySelector('[data-act="no"]').addEventListener('click', () => open(false));
    card.querySelector('[data-act="cancel"]').addEventListener('click', () => { edit.hidden = true; note.value = ''; });
    note.addEventListener('input', () => note.setCustomValidity(''));
    edit.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = note.value.trim();
      note.setCustomValidity(ok || text ? '' : 'Write a short note first.');
      if (!edit.reportValidity()) return;
      act(save, () => rpc('tc_admin_timeoff_decide', { p_id: id, p_ok: ok, p_note: text || null }), loadTimeoff);
    });
  });
}

// ---------- go ----------
tickNow();
setInterval(tickNow, 30000);
