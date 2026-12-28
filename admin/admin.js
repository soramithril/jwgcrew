// JWG Crew office screen (jwgcrew.app/admin/). Plain JS, supabase-js v2 from the CDN.
// Calls only the tc_admin_* RPCs in CONTRACT.md. Hours only, never pay. Times in America/Toronto.
// One screen at a time in #view: show(name) draws it. Details and forms open in the #sheet dialog.

const sb = supabase.createClient(JWG.url, JWG.key);
const TZ = 'America/Toronto';

let tab = 'today';
let started = false;
let timer = null;
let snowTimer = null;
let weekStart = null;  // 'YYYY-MM-DD', a Sunday
let weekRows = [];
let inbox = null;      // {devices, review, timeoff, callouts}: what is waiting for the office
let drawn = 0;         // goes up on every show(); a slow answer for an older screen is dropped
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
  const box = $('sheet').open ? $('shMsg') : $('msg');
  box.textContent = text;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function clearError() { $('msg').hidden = true; $('shMsg').hidden = true; }

let toastTimer = null;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3500);
}

// A panel for one thing: from the bottom on a phone, from the right on a computer.
function openSheet(title, html) {
  $('shTitle').textContent = title;
  $('shBody').innerHTML = html;
  $('shMsg').hidden = true;
  if (!$('sheet').open) $('sheet').showModal();
  $('sheet').scrollTop = 0;
  return $('shBody');
}
const closeSheet = () => $('sheet').close();
$('shX').addEventListener('click', closeSheet);
$('sheet').addEventListener('close', () => { $('shBody').innerHTML = ''; });

// Yes or no, in our own words. Resolves true only on the yes button.
function ask(title, text, yes, bad) {
  $('askTitle').textContent = title;
  $('askText').textContent = text;
  $('askYes').textContent = yes;
  $('askYes').className = `b big ${bad ? 'bad' : 'go'}`;
  $('ask').returnValue = '';
  $('ask').showModal();
  return new Promise((done) => $('ask').addEventListener('close', () => done($('ask').returnValue === 'yes'), { once: true }));
}
$('askNo').addEventListener('click', () => $('ask').close(''));
$('askYes').addEventListener('click', () => $('ask').close('yes'));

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

const KIND = { clock_in: 'Clock in', clock_out: 'Clock out', break_start: 'Break start', break_end: 'Break end', truck: 'Switched vehicle' };
const FLAG = {
  outside_shop: 'Not at the shop', low_accuracy: 'Weak GPS', unscheduled: 'Not on the schedule',
  truck_mismatch: 'Doesn’t match the vehicle', open_shift: 'Forgot to clock out?',
  open_long: 'Clocked in over 16 hours', long_shift: 'Shift over 16 hours', break_open: 'Break never ended',
};
const TRUCK_NOTE = 'Matched to truck back in yard';
function flagWords(f) { return FLAG[f] || f.replace(/_/g, ' '); }

function fmtDistance(m) {
  if (m == null) return '';
  return m < 1000 ? `${Math.round(m)} m from the shop` : `${(m / 1000).toFixed(1)} km from the shop`;
}

// ---------- icons and small pieces ----------
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  home: svg('<path d="M4 11.5 12 4l8 7.500V20h-5.500v-5h-5v5H4z"/>'),
  hours: svg('<rect x="4" y="5" width="16" height="15" rx="2.500"/><path d="M4 10h16M9 3v4M15 3v4"/>'),
  todo: svg('<path d="M4 13v4.500A2.500 2.500 0 0 0 6.500 20h11a2.500 2.500 0 0 0 2.500-2.500V13M4 13l2.500-8h11L20 13M4 13h4.500l1.500 2.500h4l1.500-2.500H20"/>'),
  snow: svg('<path d="M12 3v18M4.200 7.500l15.600 9M4.200 16.500l15.600-9M9.500 4.500 12 7l2.500-2.500M9.500 19.500 12 17l2.500 2.500"/>'),
  setup: svg('<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.600"/><circle cx="8" cy="17" r="2.600"/>'),
  wheel: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.500"/><path d="M3.300 10.500 9.500 12M20.700 10.500 14.500 12M12 14.500V21"/>'),
  phone: svg('<rect x="7" y="3" width="10" height="18" rx="2.500"/><path d="M11 18h2"/>'),
  truck: svg('<path d="M3 6h11v10H3zM14 10h4l3 3v3h-7z"/><circle cx="7.500" cy="17.500" r="1.800"/><circle cx="17" cy="17.500" r="1.800"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.900 4.900l1.400 1.400M17.700 17.700l1.400 1.400M4.900 19.100l1.400-1.400M17.700 6.300l1.400-1.400"/>'),
  look: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7.500v5.500M12 16.500v.01"/>'),
  late: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  check: svg('<path d="M5 12.500l4.500 4.500L19 7.500"/>'),
  go: svg('<path d="M9 5l7 7-7 7"/>'),
};
const initials = (n) => n.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const face = (n, on) => `<span class="face${on ? ' on' : ''}" aria-hidden="true">${esc(initials(n))}</span>`;
const empty = (text) => `<p class="empty">${text}</p>`;
const count = (n, tone) => n ? `<span class="n ${tone || ''}">${n}</span>` : '';
function head(title, sub) { $('title').textContent = title; $('sub').textContent = sub || ''; }

// ---------- sign in / out ----------
$('signinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('signinBtn').disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  $('signinBtn').disabled = false;
  if (error) ask('That didn’t work', error.message, 'Try again');
  else $('password').value = '';
});

document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-signout]')) return;
  const { error } = await sb.auth.signOut();
  if (error) showError(error.message);
});

sb.auth.onAuthStateChange((event, session) => {
  // Don't await Supabase calls inside this callback; run them on the next tick.
  setTimeout(() => (session ? startApp(session) : stopApp()), 0);
});

function startApp(session) {
  $('whoEmail').textContent = session.user.email || '';
  $('signin').hidden = true;
  $('app').hidden = false;
  if (started) return;
  started = true;
  weekStart = sundayOf(todayStr());
  const fromHash = location.hash.slice(1);
  show(SCREENS[fromHash] ? fromHash : 'today');
  if (!['today', 'week', 'approve'].includes(tab)) refresh(); // those three load the counts themselves
  timer = setInterval(refresh, 30000);
  // The snow list refreshes every minute while it's on screen.
  snowTimer = setInterval(() => {
    if (tab === 'callouts' && snowId && !document.hidden) loadSnow();
  }, 60000);
}
// Home redraws itself. The other screens only get fresh counts, so nothing moves while someone is typing.
async function refresh() {
  if (!started || document.hidden) return;
  if (tab === 'today') return show('today');
  try { await loadInbox(); } catch (err) { showError(err.message); }
}
document.addEventListener('visibilitychange', refresh);

function stopApp() {
  started = false;
  clearInterval(timer);
  clearInterval(snowTimer);
  snowId = null; inbox = null; weekRows = []; lastSnow = null;
  if ($('sheet').open) closeSheet();
  if ($('ask').open) $('ask').close('');
  $('app').hidden = true;
  $('signin').hidden = false;
  $('view').innerHTML = '';
}

// ---------- moving around ----------
const SCREENS = {
  today: { label: 'Home', icon: 'home', draw: drawHome },
  week: { label: 'Hours', icon: 'hours', draw: drawWeek },
  approve: { label: 'To do', icon: 'todo', draw: drawApprove },
  callouts: { label: 'Call-outs', icon: 'snow', draw: drawCallouts },
  setup: { label: 'Setup', icon: 'setup', draw: drawSetup },
  vehicles: { label: 'Who drives what', icon: 'wheel', draw: drawVehicles, setup: 'Give someone a set vehicle, or a usual one for each kind of work.' },
  phones: { label: 'Phones', icon: 'phone', draw: drawPhones, setup: 'The shop code, and every phone and tablet in use.' },
  trucks: { label: 'Vehicle list', icon: 'truck', draw: drawTrucks, setup: 'Choose which vehicles the crew can pick.' },
};

$('nav').innerHTML = Object.entries(SCREENS).map(([k, s]) =>
  `${k === 'vehicles' ? '<p class="navh">Setup</p>' : ''}<button type="button" data-go="${k}" class="${s.setup ? 'sub' : ''}${k === 'setup' ? 'hub' : ''}">${ICON[s.icon]}<span>${s.label}</span><i class="n" data-n="${k}" hidden></i></button>`).join('');

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  if (b.dataset.go === 'callouts') { snowId = null; lastSnow = null; }
  scrollTo(0, 0);
  show(b.dataset.go);
});
$('back').addEventListener('click', () => { scrollTo(0, 0); show('setup'); });

async function show(name) {
  const mine = ++drawn, s = SCREENS[name], moved = tab !== name || !$('view').innerHTML;
  tab = name;
  history.replaceState(null, '', '#' + name);
  document.querySelectorAll('#nav [data-go]').forEach((b) => {
    const on = b.dataset.go === name;
    b.classList.toggle('on', on || (b.dataset.go === 'setup' && !!s.setup));
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('back').hidden = !s.setup;
  if (moved) { clearError(); head(s.label); $('view').innerHTML = '<div class="load"><i></i><i></i><i></i></div>'; }
  try {
    // Each draw function fetches, then returns a function that puts it on the page.
    const put = await s.draw();
    if (mine !== drawn || !started) return;
    $('view').classList.toggle('in', moved); // rise in when a screen opens, not each time it redraws
    put();
  } catch (err) {
    if (mine !== drawn) return;
    if (moved) $('view').innerHTML = `<section class="card">${empty('This didn’t load.')}<button class="b go" type="button" data-go="${name}">Try again</button></section>`;
    showError(err.message);
  }
}

async function loadInbox() {
  const [devices, review, timeoff, callouts] = await Promise.all([
    rpc('tc_admin_devices'), rpc('tc_admin_review'), rpc('tc_admin_timeoff'), rpc('tc_admin_callouts')]);
  inbox = { devices, review, timeoff, callouts };
  inbox.phones = devices.filter((d) => d.status === 'pending');
  inbox.off = timeoff.filter((t) => t.status === 'pending');
  inbox.open = callouts.filter((c) => !c.closed_at);
  const badge = (k, n) => { const b = document.querySelector(`[data-n="${k}"]`); b.textContent = n; b.hidden = !n; };
  badge('approve', inbox.phones.length + inbox.off.length + review.length);
  badge('callouts', inbox.open.length);
  return inbox;
}

// Run an action from a button: disable it, show any error, then draw again and say it worked.
async function act(btn, fn, reload, done) {
  clearError();
  btn.disabled = true;
  try {
    await fn();
    await reload();
    if (done) toast(done);
    if (tab !== 'today' && tab !== 'approve') await loadInbox();
  } catch (err) {
    btn.disabled = false;
    showError(err.message);
  }
}

// ---------- Home ----------
async function drawHome() {
  const [rows] = await Promise.all([rpc('tc_admin_board'), loadInbox()]);
  return () => {
    const now = new Date(), h = +tzParts(now).hour;
    head(h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening', longFmt.format(now));
    const people = (list, f) => { const n = [...new Set(list.map(f))]; return n.length > 3 ? `${n.slice(0, 2).join(', ')} and ${n.length - 2} more` : n.join(', ').replace(/, ([^,]*)$/, ' and $1'); };
    const line = (tone, icon, title, sub, go) => `<button type="button" class="line ${tone}" ${go}><span class="ic">${ICON[icon]}</span><span class="grow"><b>${esc(title)}</b><span class="muted">${esc(sub)}</span></span><span class="chev">${ICON.go}</span></button>`;
    const todo = 'data-go="approve"', { off, review, phones, open } = inbox;
    const late = rows.filter((r) => r.late);
    const needs = [
      ...late.map((r) => line('bad', 'late', `${r.name} isn’t in yet`, `Due ${fmtClock(r.scheduled.start)}`, `data-crew="${esc(r.crew_id)}"`)),
      off.length ? line('org', 'sun', off.length === 1 ? '1 person wants time off' : `${off.length} time off requests`, people(off, (t) => t.crew_name), todo) : '',
      review.length ? line('org', 'look', review.length === 1 ? '1 punch to check' : `${review.length} punches to check`, people(review, (r) => r.crew_name), todo) : '',
      phones.length ? line('org', 'phone', phones.length === 1 ? '1 new phone to approve' : `${phones.length} new phones to approve`, people(phones, (d) => d.crew_name), todo) : '',
    ].join('');

    const on = rows.filter((r) => r.state !== 'off');
    const finished = (r) => r.last_punch && r.last_punch.kind === 'clock_out' && torontoDate(new Date(r.last_punch.at)) === todayStr();
    const out = rows.filter((r) => r.state === 'off');
    const done = out.filter(finished), due = out.filter((r) => !finished(r) && r.scheduled && !r.late), rest = out.filter((r) => !finished(r) && !r.scheduled);
    const mini = (r, text) => `<button type="button" class="mini" data-crew="${esc(r.crew_id)}">${face(r.name)}<b>${esc(r.name)}</b><span class="muted">${esc(text)}</span></button>`;

    $('view').innerHTML = `
      ${needs ? `<section class="card"><h2>Needs you</h2><div class="lines">${needs}</div></section>`
        : `<section class="card clear"><span class="ic">${ICON.check}</span><div><b>All caught up</b><span class="muted">Nothing is waiting on you.</span></div></section>`}
      ${open.map((c) => `<button type="button" class="run" ${c.kind === 'other' ? 'data-go="callouts"' : `data-snow="${esc(c.id)}"`}><img src="../art/${c.kind === 'salt' ? 'salt' : 'snow'}.svg" alt=""><span class="grow"><b>${esc(CO_KIND[c.kind])} is on</b><span>Started ${esc(fmtWhen(c.starts_at))} · ${esc(c.clocked_in)} clocked in</span></span><span class="chev">${ICON.go}</span></button>`).join('')}
      <section class="card"><h2>On the clock ${count(on.length, 'ok')}</h2>
        ${on.length ? `<div class="people">${on.map((r) => `<button type="button" class="person" data-crew="${esc(r.crew_id)}">${face(r.name, true)}
          <span class="grow"><b>${esc(r.name)}</b><span>${esc(r.truck || 'No vehicle')}</span><span class="muted">${r.state === 'break' ? 'On break since' : 'Since'} ${esc(fmtWhen(r.since))}</span>
          ${(r.last_punch.flags || []).map((f) => `<span class="pill org">${esc(flagWords(f))}</span>`).join('')}</span></button>`).join('')}</div>` : empty('Nobody is clocked in right now.')}</section>
      <section class="card rest">
        ${[['Coming in', due, (r) => `Due ${fmtClock(r.scheduled.start)}`], ['Finished today', done, (r) => `Out ${fmtTime(r.last_punch.at)}`], ['Not on today', rest, () => '']]
          .filter(([, l]) => l.length).map(([t, l, f]) => `<div><h3>${t}</h3><div class="minis">${l.map((r) => mini(r, f(r))).join('')}</div></div>`).join('') || empty('Everyone is clocked in.')}</section>
      <p class="foot">Tap a person to see today’s punches or fix one. Updates by itself.</p>`;
    $('view').querySelectorAll('[data-crew]').forEach((b) => b.addEventListener('click', () => openDay(b.dataset.crew, todayStr())));
    wireSnow();
  };
}
function wireSnow() {
  $('view').querySelectorAll('[data-snow]').forEach((b) => b.addEventListener('click', () => {
    snowId = b.dataset.snow; snowOpen = {}; snowLeft = false; lastSnow = null; scrollTo(0, 0); show('callouts');
  }));
}

// ---------- Setup (the phone's way in; a computer has these in the side menu) ----------
async function drawSetup() {
  return () => {
    head('Setup', 'Things you only change now and then.');
    $('view').innerHTML = `<section class="card"><div class="lines">${Object.entries(SCREENS).filter(([, s]) => s.setup).map(([k, s]) =>
      `<button type="button" class="line" data-go="${k}"><span class="ic">${ICON[s.icon]}</span><span class="grow"><b>${s.label}</b><span class="muted">${s.setup}</span></span><span class="chev">${ICON.go}</span></button>`).join('')}</div></section>
      <p class="foot">Signed in as ${esc($('whoEmail').textContent)}</p><button class="b big wide" type="button" data-signout>Sign out</button>`;
  };
}

// ---------- Phones ----------
async function drawPhones() {
  const [rows, cfg] = await Promise.all([rpc('tc_admin_devices'), rpc('tc_admin_settings')]);
  return () => {
    head('Phones', 'Every phone and tablet that uses the crew app.');
    const waiting = rows.filter((d) => d.status === 'pending').length, active = rows.filter((d) => d.status === 'active');
    const list = (l, none) => l.length ? `<div class="rows">${l.map((d) => `<div class="row">${d.truck_id ? `<span class="face">${ICON.truck}</span>` : face(d.crew_name)}
      <span class="grow"><b>${esc(d.crew_name)}</b><span class="muted">${esc(d.label || 'Phone')}${d.approved_at ? ' · approved ' + esc(fmtWhen(d.approved_at)) : ''}</span></span>
      <button class="b" type="button" data-reset="${esc(d.id)}" data-name="${esc(d.truck_id ? d.crew_name : d.crew_name + '’s phone')}">Reset</button></div>`).join('')}</div>` : empty(none);
    const people = active.filter((d) => !d.truck_id), tabs = active.filter((d) => d.truck_id);
    $('view').innerHTML = `
      ${waiting ? `<section class="card"><div class="lines"><button type="button" class="line org" data-go="approve"><span class="ic">${ICON.phone}</span><span class="grow"><b>${waiting === 1 ? '1 new phone is' : `${waiting} new phones are`} waiting</b><span class="muted">Approve it in To do</span></span><span class="chev">${ICON.go}</span></button></div></section>` : ''}
      <section class="card code"><div><h2>Shop code</h2><p class="muted">Post this at the shop. A new phone asks for it once.</p></div><b>${esc(cfg.shop_code)}</b></section>
      <section class="card"><h2>Phones ${count(people.length)}</h2>${list(people, 'No phones set up yet.')}</section>
      <section class="card"><h2>Vehicle tablets ${count(tabs.length)}</h2>${list(tabs, 'No tablets set up yet.')}<p class="muted">A tablet only shows its vehicle’s snow sites. It can’t clock anyone in.</p></section>
      <p class="foot">Reset a phone when it’s lost, replaced or given to someone else. They set it up again and wait for your OK.</p>`;
    $('view').querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
      if (!await ask(`Reset ${b.dataset.name}?`, 'It stops working until it’s set up again and you approve it.', 'Reset it', true)) return;
      act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.reset, p_status: 'revoked' }), () => show('phones'), 'Phone reset');
    }));
  };
}

// ---------- Vehicle list ----------
async function drawTrucks() {
  const trucks = await rpc('tc_admin_trucks');
  return () => {
    head('Vehicle list', 'Turn one off and the crew can’t pick it at clock-in.');
    $('view').innerHTML = `<section class="card">${trucks.length ? `<div class="rows">${trucks.map((t) => `<div class="row${t.hidden ? ' dim' : ''}"><span class="face">${ICON.truck}</span>
      <span class="grow"><b>${esc(t.name)}</b><span class="muted">${[t.last_out ? `Left ${esc(fmtWhen(t.last_out))}` : '', t.last_back ? `Back ${esc(fmtWhen(t.last_back))}` : ''].filter(Boolean).join(' · ') || 'No trips yet'}</span></span>
      <button class="sw${t.hidden ? '' : ' on'}" type="button" role="switch" aria-checked="${!t.hidden}" aria-label="Crew can pick ${esc(t.name)}" data-hide="${esc(t.id)}" data-to="${t.hidden ? '0' : '1'}"><i></i></button></div>`).join('')}</div>` : empty('No vehicles yet.')}</section>
      <p class="foot">The list and the times come from Geotab every 5 minutes.</p>`;
    $('view').querySelectorAll('[data-hide]').forEach((b) => b.addEventListener('click', () =>
      act(b, () => rpc('tc_admin_truck_set', { p_id: b.dataset.hide, p_hidden: b.dataset.to === '1' }), () => show('trucks'), b.dataset.to === '1' ? 'Hidden from the crew' : 'The crew can pick it')));
  };
}

// ---------- Who drives what (015) ----------
const vehKind = (c) => c.locked ? 'locked' : c.plow || c.salt || c.day ? 'usual' : 'own';
const WORK = [['plow', 'Plowing', 'When plowing'], ['salt', 'Salting', 'When only salting'], ['day', 'Daytime', 'Daytime work (bins, junk)']];
async function drawVehicles() {
  const data = await rpc('tc_admin_vehicles');
  return () => putVehicles(data);
}
function putVehicles(data) {
  head('Who drives what', 'What each person sees when they clock in.');
  const name = (id) => { const t = data.trucks.find((x) => x.id === id); return t ? t.name : 'Hidden or gone, pick another'; };
  const words = (c) => ({
    locked: () => `<span>${esc(name(c.locked))}</span>`,
    usual: () => WORK.filter(([k]) => c[k]).map(([k, w]) => `<span><i>${w}</i>${esc(name(c[k]))}</span>`).join(''),
    own: () => '',
  })[vehKind(c)]();
  const group = (k, title, text) => {
    const l = data.crew.filter((c) => vehKind(c) === k);
    return l.length ? `<section class="card"><h2>${title} ${count(l.length)}</h2><p class="muted">${text}</p><div class="tiles">${l.map((c) =>
      `<button type="button" class="tile" data-crew="${esc(c.id)}">${face(c.name)}<span class="grow"><b>${esc(c.name)}</b>${words(c)}</span><span class="chev">${ICON.go}</span></button>`).join('')}</div></section>` : '';
  };
  $('view').innerHTML = group('locked', 'Always the same vehicle', 'Nothing to pick. They go straight into it.')
    + group('usual', 'Depends on the work', 'The right one is already picked. They can still change it.')
    + group('own', 'Picks their own', 'Tap someone to give them a vehicle.')
    + '<p class="foot">Snow call-out means plowing. Salt run means only salting. With neither on, 5 am to 5 pm is daytime work, and at night they pick. Someone missing? Add them to the crew in the dashboard first.</p>';
  $('view').querySelectorAll('[data-crew]').forEach((b) => b.addEventListener('click', () => openVehicle(data, data.crew.find((c) => c.id === b.dataset.crew))));
}
function openVehicle(data, c) {
  const k = vehKind(c);
  const opts = (cur, none) => `<option value="">${none}</option>` + data.trucks.map((t) => `<option value="${esc(t.id)}"${t.id === cur ? ' selected' : ''}>${esc(t.name)}</option>`).join('')
    + (cur && !data.trucks.some((t) => t.id === cur) ? '<option value="" selected>Hidden or gone, pick another</option>' : '');
  const pick = (v, title, text, more) => `<div class="opt"><label><input type="radio" name="vk" value="${v}"${k === v ? ' checked' : ''}><span><b>${title}</b><span class="muted">${text}</span></span></label>${more ? `<div class="more" data-for="${v}">${more}</div>` : ''}</div>`;
  const el = openSheet(c.name, `<form class="form">
    ${pick('own', 'Picks their own', 'They choose from the list at clock-in.')}
    ${pick('locked', 'Always the same vehicle', 'Nothing to pick. They go straight into it.', `<label>Vehicle<select name="locked">${opts(c.locked, 'Pick a vehicle')}</select></label>`)}
    ${pick('usual', 'Depends on the work', 'The right one is already picked. They can still change it.', WORK.map(([w, , l]) => `<label>${l}<select name="${w}">${opts(c[w], 'They pick')}</select></label>`).join(''))}
    <div class="acts"><button class="b go big" type="submit">Save</button></div></form>`);
  const f = el.querySelector('form'), el2 = f.elements;
  const paint = () => {
    f.querySelectorAll('.more').forEach((s) => { s.hidden = s.dataset.for !== el2.vk.value; });
    f.querySelectorAll('.opt').forEach((o) => o.classList.toggle('on', o.querySelector('[name=vk]').checked));
    el2.locked.setCustomValidity(''); el2.plow.setCustomValidity('');
  };
  f.addEventListener('change', paint); paint();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const kind = el2.vk.value, v = (n, on) => kind === on && el2[n].value || null;
    const a = { p_crew: c.id, p_locked: v('locked', 'locked'), p_plow: v('plow', 'usual'), p_salt: v('salt', 'usual'), p_day: v('day', 'usual') };
    if (kind === 'locked') el2.locked.setCustomValidity(a.p_locked ? '' : 'Pick the vehicle.');
    if (kind === 'usual') el2.plow.setCustomValidity(a.p_plow || a.p_salt || a.p_day ? '' : 'Pick at least one vehicle.');
    if (!f.reportValidity()) return;
    let fresh;
    act(f.querySelector('[type=submit]'), async () => { fresh = await rpc('tc_admin_vehicle_set', a); }, async () => { closeSheet(); if (tab === 'vehicles') putVehicles(fresh); }, `Saved for ${c.name}`);
  });
}

// ---------- To do: time off, punches to check, new phones ----------
async function drawApprove() {
  await loadInbox();
  return () => {
    const { off, review, phones, timeoff } = inbox;
    const total = off.length + review.length + phones.length;
    head('To do', total ? `${total} waiting for your answer. Hours don’t change until you decide.` : 'Nothing is waiting on you.');
    const answered = timeoff.filter((t) => t.status !== 'pending');
    $('view').innerHTML = `
      ${total ? '' : `<section class="card clear"><span class="ic">${ICON.check}</span><div><b>All caught up</b><span class="muted">New requests show up here by themselves.</span></div></section>`}
      ${off.length ? `<h2 class="sect">${ICON.sun}Time off ${count(off.length)}</h2><div class="deck">${off.map(offCard).join('')}</div>` : ''}
      ${review.length ? `<h2 class="sect">${ICON.look}Punches to check ${count(review.length)}</h2><div class="deck">${review.map(reviewCard).join('')}</div>` : ''}
      ${phones.length ? `<h2 class="sect">${ICON.phone}New phones ${count(phones.length)}</h2><div class="deck">${phones.map((d) => `<article class="item">
        <div class="ihead">${d.truck_id ? `<span class="face">${ICON.truck}</span>` : face(d.crew_name)}<span class="grow"><b>${esc(d.crew_name)}</b><span class="muted">${esc(d.label || 'Phone')} · asked ${esc(fmtWhen(d.created_at))}</span></span></div>
        <p>${d.truck_id ? 'Only approve it if you just set up a tablet for this vehicle.' : `Only approve it if ${esc(d.crew_name)} just set up this phone.`}</p>
        <div class="acts"><button class="b go" type="button" data-ok="${esc(d.id)}">Approve</button><button class="b no" type="button" data-no="${esc(d.id)}">Not them</button></div></article>`).join('')}</div>` : ''}
      ${answered.length ? `<details class="card fold"><summary>Time off already answered ${count(answered.length)}</summary><div class="rows">${answered.map((t) => `<div class="row">${face(t.crew_name)}
        <span class="grow"><b>${esc(t.crew_name)}</b><span class="muted">${esc(t.kind_label || t.kind)} · ${esc(fmtRange(t.start, t.end))}${t.decision_note ? ` · “${esc(t.decision_note)}”` : ''}</span></span>
        ${t.status === 'approved' ? '<span class="pill ok">Approved</span>' : '<span class="pill bad">Said no</span>'}</div>`).join('')}</div></details>` : ''}`;
    $('view').querySelectorAll('[data-off]').forEach((c) => wireOff(c, c.dataset.off));
    $('view').querySelectorAll('[data-i]').forEach((c) => wireReview(c, review[+c.dataset.i]));
    $('view').querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', () =>
      act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.ok, p_status: 'active' }), () => show('approve'), 'Phone approved')));
    $('view').querySelectorAll('[data-no]').forEach((b) => b.addEventListener('click', () =>
      act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.no, p_status: 'revoked' }), () => show('approve'), 'Phone turned away')));
  };
}

function fmtRange(start, end) {
  const n = daysBetween(start, end) + 1;
  return start === end ? fmtDay(start) : `${fmtDay(start)} – ${fmtDay(end)} (${n} days)`;
}

const offCard = (t) => `<article class="item" data-off="${esc(t.id)}">
  <div class="ihead">${face(t.crew_name)}<span class="grow"><b>${esc(t.crew_name)}</b><span class="muted">${esc(t.kind_label || t.kind)} · asked ${esc(fmtWhen(t.created_at))}</span></span></div>
  <p class="big">${esc(fmtRange(t.start, t.end))}</p>
  ${t.note ? `<p class="quote">“${esc(t.note)}”</p>` : ''}
  <div class="acts first"><button class="b go" type="button" data-act="ok">Approve</button><button class="b no" type="button" data-act="no">Say no</button></div>
  <form class="edit" hidden><label><span class="noteLabel"></span><textarea class="note"></textarea></label>
    <p class="muted okText">This puts ${t.start === t.end ? 'the day' : 'the days'} in the dashboard schedule as away and tells ${esc(t.crew_name)}.</p>
    <div class="acts"><button class="b go" type="submit" data-act="save"></button><button class="b" type="button" data-act="cancel">Cancel</button></div></form></article>`;

function wireOff(card, id) {
  const q = (s) => card.querySelector(s), edit = q('.edit'), note = q('.note'), save = q('[data-act="save"]');
  let ok = true;
  function open(isOk) {
    ok = isOk;
    note.setCustomValidity('');
    edit.hidden = false; q('.first').hidden = true;
    q('.noteLabel').textContent = isOk ? 'Note to them (optional)' : 'Tell them why';
    q('.okText').hidden = !isOk;
    save.textContent = isOk ? 'Approve time off' : 'Say no';
    save.className = isOk ? 'b go' : 'b bad';
    (isOk ? save : note).focus();
  }
  q('[data-act="ok"]').addEventListener('click', () => open(true));
  q('[data-act="no"]').addEventListener('click', () => open(false));
  q('[data-act="cancel"]').addEventListener('click', () => { edit.hidden = true; q('.first').hidden = false; note.value = ''; });
  note.addEventListener('input', () => note.setCustomValidity(''));
  edit.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = note.value.trim();
    note.setCustomValidity(ok || text ? '' : 'Write a short note first.');
    if (!edit.reportValidity()) return;
    act(save, () => rpc('tc_admin_timeoff_decide', { p_id: id, p_ok: ok, p_note: text || null }), () => show('approve'), ok ? 'Time off approved' : 'They’ve been told no');
  });
}

// Three kinds of item (CONTRACT.md phase 2): 'punch' = a flagged punch, 'truck' = a clock-out that doesn't match
// the vehicle's yard return (or a long shift / unended break), 'open' = still clocked in.
function reviewCard(r, i) {
  const p = r.punch, flags = r.type === 'punch' ? p.flags || [] : r.flags || [];
  const mismatch = r.type === 'truck' && flags.includes('truck_mismatch');
  const what = r.type === 'open' ? 'Still clocked in' : mismatch ? `Clocked out ${fmtTime(p.at)}` : r.type === 'truck' ? `${fmtWhen(r.clock_in)} to ${fmtTime(p.at)}` : `${KIND[p.kind] || p.kind} ${fmtTime(p.at)}`;
  const pills = flags.map((f) => `<span class="pill org">${esc(flagWords(f) + (f === 'low_accuracy' && p && p.accuracy_m != null ? ` (±${Math.round(p.accuracy_m)} m)` : ''))}</span>`).join('');
  const facts = [
    r.type === 'open' ? ['Clocked in', esc(fmtWhen(r.clock_in))] : null,
    r.truck ? ['Vehicle', esc(r.truck)] : null,
    r.truck_back ? ['Back in the yard', esc(fmtTime(r.truck_back))] : null,
    r.type === 'punch' && p.dist_shop_m != null ? ['Where', `${esc(fmtDistance(p.dist_shop_m))}${p.lat != null && p.lng != null ? ` · <a href="https://www.google.com/maps?q=${encodeURIComponent(p.lat + ',' + p.lng)}" target="_blank" rel="noopener">Map</a>` : ''}`] : null,
    r.type === 'punch' ? ['Their reason', p.reason ? `“${esc(p.reason)}”` : 'None given'] : null,
  ].filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  const b = (a, text, cls) => `<button class="b ${cls || ''}" type="button" data-act="${a}">${esc(text)}</button>`;
  const acts = r.type === 'open'
    ? (r.suggested_at ? b('out', `Clock out at ${fmtTime(r.suggested_at)}`, 'go') + b('outAt', 'Another time') : b('outAt', 'Clock them out', 'go'))
    : mismatch ? b('truck', `Use the vehicle’s time (${fmtTime(r.truck_back)})`, 'go') + b('keep', `Keep ${fmtTime(p.at)}`)
    : r.type === 'truck' ? b('keep', 'It’s right, keep it', 'go') + b('time', 'Change clock-out')
    : b('ok', 'It’s fine', 'go') + (r.suggested_at ? b('truck', `Use the vehicle’s time (${fmtTime(r.suggested_at)})`) : '') + b('time', 'Change time') + b('reject', 'Don’t count it', 'no');
  return `<article class="item" data-i="${i}">
    <div class="ihead">${face(r.crew_name)}<span class="grow"><b>${esc(r.crew_name)}</b><span class="muted">${esc(fmtDay(torontoDate(new Date(r.at))))}</span></span></div>
    <p class="big">${esc(what)}</p><div class="pills">${pills}</div><dl>${facts}</dl>
    <div class="acts first">${acts}</div>
    <form class="edit" hidden><label data-only="time">Time<input type="datetime-local" class="newAt"></label>
      <label>Why? (kept in the history)<textarea class="note" required></textarea></label>
      <div class="acts"><button class="b go" type="submit" data-act="save">Save</button><button class="b" type="button" data-act="cancel">Cancel</button></div></form></article>`;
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

  on('ok', (e) => act(e.currentTarget, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: null, p_note: null }), () => show('approve'), 'Kept'));
  on('keep', (e) => act(e.currentTarget, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: null, p_note: null }), () => show('approve'), 'Kept'));

  const LABEL = {
    time: ['Save new time', 'b go'], reject: ['Don’t count it', 'b bad'], truck: [`Use ${fmtTime(r.suggested_at || r.at)}`, 'b go'],
    out: [`Clock out at ${fmtTime(r.suggested_at || r.at)}`, 'b go'], outAt: ['Clock out', 'b go'],
  };
  function open(m) {
    mode = m;
    edit.hidden = false; card.querySelector('.first').hidden = true;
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
  on('cancel', () => { edit.hidden = true; card.querySelector('.first').hidden = false; note.value = ''; });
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
    act(save, call, () => show('approve'), 'Saved');
  });
}

// ---------- Hours ----------
async function drawWeek() {
  const ws = weekStart;
  const [rows] = await Promise.all([rpc('tc_admin_week', { p_week_start: ws }), loadInbox()]);
  return () => {
    weekRows = rows;
    const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(ws, i)), isThis = ws === sundayOf(todayStr()), today = todayStr();
    head('Hours', 'Tap a day to see its punches or fix one.');
    const shiftsOn = (r, date) => (r.days || []).filter((d) => d.date === date);
    const cell = (l) => l.map((s) => `<b>${esc(fmtHours(s.hours))}</b><span><span>${esc(fmtTime(s.start))} –</span> <span>${s.end ? esc(fmtTime(s.end)) : 'now'}</span></span>${s.flags && s.flags.length ? `<span class="pill org" title="${esc(s.flags.map(flagWords).join(', '))}">Check</span>` : ''}`).join('');
    const attrs = (r, date) => `type="button" data-crew="${esc(r.crew_id)}" data-date="${date}" aria-label="${esc(r.name)}, ${esc(fmtDay(date))}"`;
    const n = inbox.review.length;

    $('view').innerHTML = `
      <div class="bar"><div class="step"><button type="button" id="wkPrev" aria-label="Week before">‹</button><b>${esc(fmtDay(ws).slice(5))} – ${esc(fmtDay(dates[6]).slice(5))}</b><button type="button" id="wkNext" aria-label="Week after">›</button></div>
        ${isThis ? '<span class="pill ok">This week</span>' : '<button class="b" type="button" id="wkThis">Go to this week</button>'}<span class="sp"></span>
        <button class="b" type="button" id="wkCsv"${rows.length ? '' : ' disabled'}>Spreadsheet</button><button class="b go" type="button" id="wkIif"${rows.length ? '' : ' disabled'}>QuickBooks file</button></div>
      ${n ? `<section class="card slim"><div class="lines"><button type="button" class="line org" data-go="approve"><span class="ic">${ICON.look}</span><span class="grow"><b>${n === 1 ? '1 punch' : `${n} punches`} to check first</b><span class="muted">Do ${n === 1 ? 'it' : 'them'} before you send hours to QuickBooks</span></span><span class="chev">${ICON.go}</span></button></div></section>` : ''}
      ${!rows.length ? `<section class="card">${empty('No hours this week.')}</section>` : `
      <section class="card table"><table><thead><tr><th>Name</th>${dates.map((d) => `<th class="${d === today ? 'now' : ''}"><span>${esc(fmtDay(d).slice(0, 3))}</span>${+d.slice(8)}</th>`).join('')}<th>Total</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><th>${face(r.name)}<b>${esc(r.name)}</b></th>${dates.map((d) => { const l = shiftsOn(r, d); return `<td><button class="cell${l.length ? '' : ' none'}" ${attrs(r, d)}>${l.length ? cell(l) : '+'}</button></td>`; }).join('')}<td class="tot">${esc(fmtHours(r.total_hours))}</td></tr>`).join('')}</tbody></table></section>
      <div class="folds">${rows.map((r) => `<details class="card fold"><summary>${face(r.name)}<b class="grow">${esc(r.name)}</b><b>${esc(fmtHours(r.total_hours))}</b></summary>
        ${dates.map((d) => { const l = shiftsOn(r, d); return `<button class="dline${l.length ? '' : ' none'}" ${attrs(r, d)}><span>${esc(fmtDay(d))}</span><span>${l.length ? cell(l) : d > today ? '' : 'Off'}</span></button>`; }).join('')}</details>`).join('')}</div>`}
      <details class="help"><summary>How hours are counted</summary><p>Weeks run Sunday to Saturday. Hours are clock-in to clock-out, less any unpaid break. A night shift counts on the day it started. A shift that’s still open is left out of both files until it has a clock-out.</p>
        <p>QuickBooks: names must match QuickBooks exactly. Import it with File, Utilities, Import, IIF Files.</p></details>`;

    const go = (w) => { weekStart = w; show('week'); };
    $('wkPrev').addEventListener('click', () => go(addDays(ws, -7)));
    $('wkNext').addEventListener('click', () => go(addDays(ws, 7)));
    if (!isThis) $('wkThis').addEventListener('click', () => go(sundayOf(todayStr())));
    $('view').querySelectorAll('[data-crew]').forEach((c) => c.addEventListener('click', () => openDay(c.dataset.crew, c.dataset.date)));
    $('wkCsv').addEventListener('click', downloadCsv);
    $('wkIif').addEventListener('click', (e) => downloadIif(e.currentTarget));
  };
}

// ---------- One person's day (in the sheet) ----------
// Every punch that day (and the next morning, for overnight shifts). The office can change a time, remove a punch,
// put a removed one back, or add one that was missed. Every change needs a note and is kept in the history.
const PSTATUS = { ok: null, pending: ['Waiting in To do', 'org'], approved: ['Approved', 'ok'], rejected: ['Not counted', ''] };
async function openDay(crew, date) {
  clearError();
  let d;
  try { d = await rpc('tc_admin_day', { p_crew: crew, p_date: date }); } catch (err) { showError(err.message); return; }
  if (!started) return;
  const list = d.punches.length ? `<ol class="time">${d.punches.map((p) => {
    const st = PSTATUS[p.status], gone = p.status === 'rejected';
    const sub = [p.truck ? esc(p.truck) : '', p.by_office ? 'Added by the office' : '', p.reason && !p.by_office ? `“${esc(p.reason)}”` : ''].filter(Boolean).join(' · ');
    return `<li class="${gone ? 'dim' : ''}"><div class="when"><b>${esc(fmtTime(p.at))}</b>${torontoDate(new Date(p.at)) === date ? '' : `<span class="muted">${esc(fmtDay(torontoDate(new Date(p.at))).slice(0, 3))}</span>`}</div>
      <div class="grow"><b>${esc(KIND[p.kind] || p.kind)}</b>${st ? ` <span class="pill ${st[1]}">${st[0]}</span>` : ''}${sub ? `<span class="muted">${sub}</span>` : ''}
        ${(p.notes || []).map((n) => `<span class="muted">${esc(fmtWhen(n.at))}: ${esc(n.note || n.action)}</span>`).join('')}
        <div class="acts"><button class="b sm" type="button" data-pm="change" data-id="${esc(p.id)}" data-at="${esc(p.at)}">Change time</button>
        ${gone ? `<button class="b sm" type="button" data-pm="back" data-id="${esc(p.id)}">Put back</button>` : `<button class="b sm no" type="button" data-pm="remove" data-id="${esc(p.id)}">Remove</button>`}</div></div></li>`;
  }).join('')}</ol>` : empty('No punches this day.');
  const el = openSheet(d.name, `<p class="shsub">${esc(fmtDay(date))}</p>${list}
    <button class="b big wide" type="button" data-pm="add">Add a missed punch</button>
    <form class="form boxed" id="dayForm" hidden>
      <h3 id="dfTitle"></h3>
      <label id="dfKindL">Punch<select id="dfKind">${['clock_in', 'clock_out', 'break_start', 'break_end'].map((k) => `<option value="${k}">${KIND[k]}</option>`).join('')}</select></label>
      <label id="dfAtL">Time<input type="datetime-local" id="dfAt"></label>
      <label id="dfTruckL">Vehicle<select id="dfTruck"><option value="">No vehicle</option>${d.trucks.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
      <label>Why? (kept in the history)<textarea id="dfNote" required></textarea></label>
      <div class="acts"><button class="b go" type="submit" id="dfSave">Save</button><button class="b" type="button" id="dfCancel">Cancel</button></div>
    </form>`);
  const form = $('dayForm');
  let mode = '', id = null;
  const TITLE = { add: 'Add a missed punch', change: 'Change the time', remove: 'Remove this punch', back: 'Put this punch back' };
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
    $('dfSave').className = mode === 'remove' ? 'b bad' : 'b go';
    $('dfSave').textContent = mode === 'remove' ? 'Remove it' : 'Save';
    showTruck();
    (pick ? $('dfAt') : $('dfNote')).focus();
    form.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }));
  $('dfKind').addEventListener('change', showTruck);
  $('dfCancel').addEventListener('click', () => { form.hidden = true; });
  $('dfNote').addEventListener('input', () => $('dfNote').setCustomValidity(''));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('dfNote').value.trim();
    $('dfNote').setCustomValidity(text ? '' : 'Write a short note first.');
    if (!form.reportValidity()) return;
    const call = mode === 'add'
      ? () => rpc('tc_admin_punch_add', { p_crew: crew, p_kind: $('dfKind').value, p_at: fromLocalInput($('dfAt').value),
          p_truck: $('dfKind').value === 'clock_in' ? ($('dfTruck').value || null) : null, p_note: text })
      : () => rpc('tc_admin_punch_set', { p_id: id, p_at: mode === 'change' ? fromLocalInput($('dfAt').value) : null, p_remove: mode === 'remove', p_note: text, p_date: date });
    act($('dfSave'), call, async () => { await openDay(crew, date); await show(tab); }, 'Saved');
  });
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
// Open shifts are left out. Warns first if a shift still has a flag waiting in To do.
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
  if (undecided.length) warn.push(`Still waiting in To do:\n${undecided.join('\n')}`);
  if (open.length) warn.push(`Still clocked in, so left out of the file:\n${open.join('\n')}`);
  if (warn.length && !await ask('Download anyway?', warn.join('\n\n'), 'Download')) return;

  saveFile(lines.join('\r\n') + '\r\n', 'text/plain;charset=utf-8', `jwg-hours-${weekStart}.iif`);
}

// ---------- Call-outs ----------
const CO_KIND = { snow: 'Snow call-out', salt: 'Salt run', other: 'Call-out' };

async function drawCallouts() {
  if (snowId) {
    const id = snowId, data = await rpc('tc_admin_snow', { p_callout: id });
    return () => { lastSnow = data; renderSnow(); };
  }
  const [list, board] = await Promise.all([rpc('tc_admin_callouts'), rpc('tc_admin_board')]);
  return () => {
    const open = list.filter((c) => !c.closed_at), past = list.filter((c) => c.closed_at);
    head('Call-outs', open.length ? `${open.length} on right now.` : 'None on right now.');
    const by = (c) => c.note === 'Started by the first tick' ? 'Started by the crew' : `Who: ${c.crew ? c.crew.join(', ') : 'Everyone'}`;
    $('view').innerHTML = `<button class="b go big wide" type="button" id="coNew">${ICON.snow}Start a call-out</button>
      ${open.map((c) => `<section class="card on"><div class="ihead"><img src="../art/${c.kind === 'salt' ? 'salt' : c.kind === 'snow' ? 'snow' : 'clock'}.svg" alt=""><span class="grow"><b>${esc(CO_KIND[c.kind])}</b><span class="muted">Starts ${esc(fmtWhen(c.starts_at))}</span></span><span class="pill ok">On now</span></div>
        <p>${esc(by(c))}</p>${c.note ? `<p class="quote">“${esc(c.note)}”</p>` : ''}<p class="muted">${esc(c.clocked_in)} clocked in for it</p>
        <div class="acts">${c.kind !== 'other' ? `<button class="b go" type="button" data-snow="${esc(c.id)}">See the snow sites</button>` : ''}<button class="b no" type="button" data-close="${esc(c.id)}">End it</button></div></section>`).join('')}
      <section class="card"><h2>Last two weeks</h2>${past.length ? `<div class="rows">${past.map((c) => `<div class="row"><span class="face">${ICON[c.kind === 'other' ? 'late' : 'snow']}</span><span class="grow"><b>${esc(CO_KIND[c.kind])}</b>
        <span class="muted">${esc(fmtWhen(c.starts_at))} to ${esc(fmtWhen(c.closed_at))} · ${esc(c.clocked_in)} clocked in</span></span>${c.kind !== 'other' ? `<button class="b" type="button" data-snow="${esc(c.id)}">Sites</button>` : ''}</div>`).join('')}</div>` : empty('No call-outs in the last two weeks.')}</section>`;
    wireSnow();
    $('view').querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', async () => {
      if (!await ask('End this call-out?', 'After this, clock-ins go back to the normal rules.', 'End it', true)) return;
      act(b, () => rpc('tc_admin_callout_close', { p_id: b.dataset.close }), () => show('callouts'), 'Call-out ended');
    }));
    $('coNew').addEventListener('click', () => openCallout(board));
  };
}
function openCallout(board) {
  const seg = (name, l) => `<div class="seg">${l.map(([v, t], i) => `<label><input type="radio" name="${name}" value="${v}"${i ? '' : ' checked'}><span>${t}</span></label>`).join('')}</div>`;
  const el = openSheet('Start a call-out', `<form class="form">
    <fieldset><legend>What is it?</legend>${seg('kind', [['snow', 'Snow'], ['salt', 'Salt only'], ['other', 'Other']])}</fieldset>
    <label>When does it start?<input type="datetime-local" name="at" required value="${esc(toLocalInput(new Date().toISOString()))}"></label>
    <fieldset><legend>Who’s coming in?</legend>${seg('who', [['all', 'Everyone'], ['pick', 'Pick names']])}
      <div class="names" hidden>${board.map((b) => `<label><input type="checkbox" name="crew" value="${esc(b.crew_id)}"><span>${esc(b.name)}</span></label>`).join('')}</div></fieldset>
    <label>Note (optional)<input type="text" name="note" maxlength="300" placeholder="Plow everything, salt after"></label>
    <p class="muted">They get a message on their phone, and can clock in from an hour before the start.</p>
    <div class="acts"><button class="b go big" type="submit">Start call-out</button></div></form>`);
  const f = el.querySelector('form'), names = el.querySelector('.names');
  f.addEventListener('change', () => { names.hidden = f.elements.who.value !== 'pick'; });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    clearError();
    const pick = f.elements.who.value === 'pick', ids = [...names.querySelectorAll('input:checked')].map((x) => x.value);
    if (pick && !ids.length) { showError('Pick at least one name, or choose Everyone.'); return; }
    act(f.querySelector('[type=submit]'), () => rpc('tc_admin_callout_new', {
      p_kind: f.elements.kind.value, p_starts_at: fromLocalInput(f.elements.at.value),
      p_crew_ids: pick ? ids : null, p_note: f.elements.note.value.trim() || null,
    }), async () => { closeSheet(); await show('callouts'); }, 'Call-out started');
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

// Who ticked each step this site needs, or why it was skipped.
const stepLines = (s) => [['plow', 'Plow'], ['walk', 'Walks'], ['salt', 'Salt']].filter(([k]) => s.steps[k].need).map(([k, w]) => {
  const t = s.steps[k];
  return `<div><b>${w}</b> · ${t.skip ? `can’t do it: ${esc(t.skip.reason)} (${esc(t.skip.by)})` : t.at ? `${esc(fmtTime(t.at))}${t.mark ? ` by ${esc(t.mark.by)}` : ''}` : '<span class="muted">not yet</span>'}</div>`;
}).join('');

function snowMin(m) { return m < 1 ? `${Math.round(m * 60)} sec` : `${Math.round(m)} min`; }

function renderSnow() {
  const el = $('view');
  const { callout, synced_at, sites } = lastSnow;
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
        right = '<span class="sn-st sn-past">Was there, not ticked</span>';
      }
      const detail = snowOpen[s.id] ? `<div class="sn-detail">${stepLines(s)}${s.visits && s.visits.length
        ? s.visits.map((v) => `<div><b>${esc(v.truck)}</b> · ${esc(fmtTime(v.arrive))}${v.open ? ', still there' : `–${esc(fmtTime(v.depart))}`} · ${esc(snowMin(Number(v.min)))}${v.counts ? '' : ' <span class="muted">(too short to count)</span>'}</div>`).join('')
        : s.tapped_by ? '' : '<div class="muted">No vehicle has stopped here yet.</div>'}${s.tapped_by ? `<div>Tapped “Salted” by <b>${esc(s.tapped_by)}</b></div>` : ''}</div>` : '';
      return `<button class="sn-row ${cls}" type="button" data-site="${esc(s.id)}"><span class="sn-code" style="background:${color}">${esc(s.code)}</span><span class="sn-name">${esc(s.name)}</span>${right}</button>${detail}`;
    }).join('');
    if (!rows) return '';
    return `<div class="sn-group"><div class="sn-gh"><span style="color:${color}">●</span> ${esc(name)}<span class="muted">${gd} of ${all.length}</span></div>${rows}</div>`;
  }).join('');

  head('Snow sites', `${CO_KIND[callout.kind]}, started ${fmtWhen(callout.starts_at)}`);
  el.innerHTML = `<div class="bar"><button class="b" id="snBack">‹ Call-outs</button><button class="b" id="snRefresh">Refresh</button></div>
    <section class="card">
    <div class="sn-hero"><b>${done} of ${sites.length} done</b>
      <span>${allDone ? 'Every site is done.' : `${nowCount ? `${nowCount} being done right now. ` : ''}The crew tick each site when it’s done.`}</span></div>
    <div class="sn-bar"><i style="width:${sites.length ? (done / sites.length * 100).toFixed(1) : 0}%"></i></div>
    <p class="muted">${callout.closed_at ? `Call-out closed ${esc(fmtWhen(callout.closed_at))}. ` : ''}Vehicles last checked ${synced_at ? esc(fmtWhen(synced_at)) : 'never'}. This page refreshes every minute.</p>
    <div class="chips"><button class="chip ${snowLeft ? '' : 'on'}" type="button" data-left="">All sites</button><button class="chip ${snowLeft ? 'on' : ''}" type="button" data-left="1">Left to do (${sites.length - done})</button></div>
    <div class="sn-list">${groups || '<p class="empty">Nothing left.</p>'}</div>
    <p class="muted">Tap a site to see which vehicles were there.</p>
  </section>`;

  $('snBack').addEventListener('click', () => { snowId = null; lastSnow = null; show('callouts'); });
  $('snRefresh').addEventListener('click', loadSnow);
  el.querySelectorAll('[data-left]').forEach((b) => b.addEventListener('click', () => { snowLeft = !!b.dataset.left; renderSnow(); }));
  el.querySelectorAll('[data-site]').forEach((b) => b.addEventListener('click', () => { snowOpen[b.dataset.site] = !snowOpen[b.dataset.site]; renderSnow(); }));
}
