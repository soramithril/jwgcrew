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
  view: 'loading', // install, loading, names, confirm, pending, revoked, home, location, away, clockout, reason, done, hours
  me: null, names: [], pick: null,
  busy: '', err: '',
  punch: null,     // {kind, id, pos, dist, shiftIn} for the tap in progress
  reasonFor: null, // {punch, kind} waiting for a note
  reason: '', other: '',
  week: null, weekStart: null, done: null, locCode: 0,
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
async function loadMe() {
  clearTimeout(pollTimer);
  try {
    ui.me = await rpc('tc_me', { p_device_key: DEVICE });
  } catch (e) {
    ui.err = e.message; render(); return;
  }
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
  ui.busy = 'Sending to Barb…'; render();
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

async function startPunch(kind) {
  ui.err = '';
  ui.punch = { kind, id: crypto.randomUUID(), shiftIn: ui.me.shift && ui.me.shift.clock_in };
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
      p_accuracy_m: Math.round(c.accuracy), p_client_id: p.id, p_reason: null,
    });
    ui.busy = ''; ui.me = res.me;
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
    ui.me = await rpc('tc_set_reason', { p_device_key: DEVICE, p_punch_id: ui.reasonFor.punch.id, p_reason: text });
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

// ---------- screens ----------
const fel = (name, cls = '') => `<img class="fel ${cls}" src="fellows/${name}.webp" alt="">`;
const hero = (name, tone, kick, title, sub = '') =>
  `<div class="hero ${tone}"><div class="htxt">${kick ? `<div class="kick">${kick}</div>` : ''}<h2>${title}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${fel(name)}</div>`;
const timerHero = (name, tone, kick, ms, sub) =>
  `<div class="hero ${tone}"><div class="htxt"><div class="kick">${kick}</div><div class="timer">${dur(ms)}</div><div class="sub">${sub}</div></div>${fel(name)}</div>`;
const row = (k, v) => `<div class="row"><span>${k}</span><b>${v}</b></div>`;
const btn = (act, label, cls = '', dis = false) => `<button class="btn ${cls}" data-act="${act}"${dis ? ' disabled' : ''}>${label}</button>`;
const ICON = {
  clock: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>',
  cal: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path></svg>',
};
const tabs = on => `<nav class="tabs" aria-label="App sections">
  <button class="tab ${on === 'clock' ? 'on' : ''}" data-act="tab-clock">${ICON.clock}Clock</button>
  <button class="tab ${on === 'hours' ? 'on' : ''}" data-act="tab-hours">${ICON.cal}My hours</button></nav>`;
const shiftText = t => t ? (t.end ? `${hm(t.start)} – ${hm(t.end)}` : hm(t.start)) : 'Not on the schedule';
const KIND = { clock_in: 'Clocked in', clock_out: 'Clocked out', break_start: 'Break started', break_end: 'Break ended' };

const SCREENS = {
  loading: () => `<div class="sp"></div>${ui.err ? '' : '<p class="muted ctr">Loading…</p>'}${SP()}${ui.err ? btn('reload', 'Try again') : ''}`,

  install: () => hero('envelope-wave', 'green', 'One time only', 'Put JWG Crew on your Home Screen', 'On iPhone the time clock runs from your Home Screen, like an app.') + `
    <div class="card"><ol class="steps">
      <li>Tap the <b>Share</b> button (the square with the arrow up) at the bottom of Safari.</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
      <li>Close Safari and open <b>JWG Crew</b> from your Home Screen.</li></ol></div>
    <p class="muted">Set the phone up from the Home Screen app, not here. Safari and the Home Screen app don't share what they know.</p>
    ${SP()}`,

  names: () => hero('shop', 'green', 'Welcome', 'Who are you?', 'Set up this phone once. After that you just open the app. No password to forget.') + `
    <div class="names">${ui.names.map((n, i) => `<button class="who" data-act="pick" data-i="${i}"><span class="av">${esc(n.name[0])}</span><b>${esc(n.name)}</b></button>`).join('')}</div>
    ${SP()}${ui.err ? btn('names', 'Try again') : ''}`,

  confirm: () => hero('shop', 'green', 'Welcome', `Hi ${esc(ui.pick.name.split(' ')[0])}!`, 'Set up this phone once. After that you just open the app. No password to forget.') + `
    <div class="card">${row('This phone belongs to', esc(ui.pick.name))}${row('Who OKs it', 'Barb, at the office')}</div>
    <p class="muted">Barb gets a note to OK this phone. Then it clocks in as you, and only you.</p>
    ${SP()}
    ${btn('names', 'Pick a different name', 'ghost sm')}
    ${btn('request', "Yes, that's me")}`,

  pending: () => hero('computer', 'slate', `Hi ${esc(first())}`, 'Waiting for Barb to OK this phone', 'This page checks again every 10 seconds.') + `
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
    const punches = me.punches.length ? `<div class="card"><h3>Your punches</h3>${me.punches.map(p => `<div class="row"><span>${KIND[p.kind]} ${dayTime(p.at)}</span>${
      p.status === 'pending' ? '<span class="pill p-org">Barb checks</span>' : p.status === 'rejected' ? '<span class="pill p-bad">Not counted</span>' : '<span class="pill p-ok">OK</span>'}</div>`).join('')}</div>` : '';

    if (me.state === 'on') {
      const since = new Date(me.shift.clock_in);
      return timerHero('wheel', 'green', `On the clock since ${dayTime(since)}`, now - since - me.shift.break_min * 60000, 'Lunch is paid') + noteCard + `
        <div class="card">${row("Today's shift", shiftText(me.today))}${row('This week so far', hrs(me.week_hours))}</div>
        ${punches}${SP()}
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
    if (t && now < opens) {
      const [h, m] = t.start.split(':').map(Number), [oh, om] = fHm.format(opens).split(':').map(Number);
      const early = ((h * 60 + m) - (oh * 60 + om) + 1440) % 1440; // a midnight start opens the evening before
      return hero('gauge', 'slate', `${greet()}, ${esc(first())}`, `Opens at ${time(opens)}`, `Your shift starts at ${hm(t.start)}.`) + noteCard + `
        <div class="card">${row("Today's shift", shiftText(t))}${row('This week so far', hrs(me.week_hours))}</div>
        ${SP()}
        ${btn('', `Opens at ${time(opens)}`, 'off', true)}
        <p class="muted ctr">You can clock in ${early} minutes before your start.</p>` + tabs('clock');
    }
    return hero('shop', 'green', `${greet()}, ${esc(first())}`, 'Ready when you are', t ? '' : "You're not on the schedule today. You can still clock in.") + noteCard + `
      <div class="card">${row("Today's shift", shiftText(t))}${row('This week so far', hrs(me.week_hours))}</div>
      ${punches}${SP()}
      ${btn('clock_in', 'Clock in')}
      <p class="muted ctr">Clock-in only counts at the shop.</p>` + tabs('clock');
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
};

const km = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
const reasonReady = () => ui.reason && (ui.reason !== 'Other' || ui.other.trim());

// The flexible gap that pushes buttons to the bottom; errors and "working on it" sit with it.
const SP = () => (ui.err ? `<div class="card bad" role="alert">${esc(ui.err)}</div>` : '') + '<div class="sp"></div>' +
  (ui.busy ? `<p class="muted ctr" role="status">${esc(ui.busy)}</p>` : '');

function render() {
  const top = `<div class="top"><span class="brand">JWG Crew</span><span>${time(Date.now())}</span></div>`;
  document.getElementById('app').innerHTML = top + SCREENS[ui.view]();
  if (ui.busy) document.querySelectorAll('#app button').forEach(b => { b.disabled = true; });
}

// ---------- taps ----------
const ACTS = {
  pick: el => { ui.pick = ui.names[el.dataset.i]; ui.view = 'confirm'; ui.err = ''; render(); },
  names: () => showNames(),
  reload: () => { ui.err = ''; render(); loadMe(); },
  request: () => requestPhone(),
  clock_in: () => startPunch('clock_in'),
  clock_out: () => startPunch('clock_out'),
  break_start: () => startPunch('break_start'),
  break_end: () => startPunch('break_end'),
  retry: () => startPunch(ui.punch.kind),
  send: () => sendPunch(),
  home: () => { ui.punch = null; ui.err = ''; ui.view = 'home'; render(); },
  note: () => { const p = missingNote(); ui.reasonFor = { punch: p, kind: p.kind }; ui.reason = ''; ui.other = ''; ui.err = ''; ui.view = 'reason'; render(); },
  reason: el => { ui.reason = el.dataset.r; render(); if (ui.reason === 'Other') document.getElementById('other').focus(); },
  'send-reason': () => sendReason(),
  'tab-clock': () => { ui.err = ''; ui.view = 'home'; render(); loadMe(); },
  'tab-hours': () => showHours(sunday(ymd(Date.now()))),
  'prev-week': () => showHours(addDays(ui.weekStart, -7)),
  'next-week': () => showHours(addDays(ui.weekStart, 7)),
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled && ACTS[el.dataset.act]) ACTS[el.dataset.act](el);
});
document.addEventListener('input', e => {
  if (e.target.id !== 'other') return;
  ui.other = e.target.value;
  document.querySelector('[data-act="send-reason"]').disabled = !reasonReady();
});

// Keep the clock and timers moving; refresh when the phone comes back to the app.
setInterval(() => { if (ui.view === 'home' && !ui.busy) render(); }, 15000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ['home', 'pending'].includes(ui.view) && !ui.busy) loadMe();
});

// ---------- start ----------
if (IOS && !STANDALONE) {
  ui.view = 'install'; render();
} else {
  navigator.serviceWorker.register('sw.js');
  render();
  loadMe();
}
