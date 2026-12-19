// JWG Crew office screen (jwgcrew.app/admin/). Plain JS, supabase-js v2 from the CDN.
// Calls only the tc_admin_* RPCs in CONTRACT.md. Hours only, never pay. Times in America/Toronto.

const sb = supabase.createClient(JWG.url, JWG.key);
const TZ = 'America/Toronto';
const TABS = ['today', 'phones', 'review', 'week'];

let tab = 'today';
let started = false;
let timer = null;
let weekStart = null;  // 'YYYY-MM-DD', a Sunday
let weekRows = [];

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

const KIND = { clock_in: 'Clock in', clock_out: 'Clock out', break_start: 'Break start', break_end: 'Break end' };
const FLAG = { outside_shop: 'Away from the shop', low_accuracy: 'Weak GPS', unscheduled: 'Not on the schedule' };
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
}

function stopApp() {
  started = false;
  clearInterval(timer);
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
  ({ today: loadToday, phones: loadPhones, review: loadReview, week: loadWeek })[name]();
}

function setBadge(id, n) {
  $(id).textContent = n;
  $(id).hidden = !n;
}

async function loadCounts() {
  try {
    const [devices, review] = await Promise.all([rpc('tc_admin_devices'), rpc('tc_admin_review')]);
    setBadge('badgePhones', devices.filter((d) => d.status === 'pending').length);
    setBadge('badgeReview', review.length);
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
      <td><b>${esc(r.name)}</b></td>
      <td>${statusPill(r)}${lateIn}</td>
      <td>${r.scheduled ? esc(fmtClock(r.scheduled.start) + ' – ' + fmtClock(r.scheduled.end)) : '<span class="muted">not scheduled</span>'}</td>
      <td>${lp ? esc(KIND[lp.kind] || lp.kind) + ' ' + esc(fmtWhen(lp.at)) + lpFlags : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');

  const lateList = late.length
    ? late.map((r) => `<div class="flag ${r.state === 'off' ? 'bad' : ''}"><b>${esc(r.name)}: ${r.state === 'off' ? 'not in yet' : 'came in late'}</b>
        <div class="muted">Due ${esc(fmtClock(r.scheduled.start))}.${r.state === 'off' ? ' No clock-in yet.' : ''}</div></div>`).join('')
    : '<p class="empty">Nobody late. Everyone due so far is in.</p>';

  el.innerHTML = `<div class="og">
    <section class="sec full"><h2>Right now <span class="pill p-ok">${onNow} on the clock</span></h2>
      ${rows.length ? `<div class="scroll"><table><tr><th>Name</th><th>Status</th><th>Scheduled</th><th>Last punch</th></tr>${body}</table></div>` : '<p class="empty">No active crew.</p>'}
      <p class="muted">Updates every 30 seconds. Overnight shifts count on the day they started.</p></section>
    <section class="sec full"><h2>Late or not in ${late.length ? `<span class="pill p-bad">${late.length}</span>` : ''}</h2>${lateList}</section>
  </div>`;
}

// ---------- Phones ----------
async function loadPhones() {
  const el = $('tab-phones');
  let rows;
  try { rows = await rpc('tc_admin_devices'); } catch (err) { showError(err.message); return; }
  if (tab !== 'phones') return;

  const pending = rows.filter((d) => d.status === 'pending');
  const active = rows.filter((d) => d.status === 'active');

  const pendingHtml = pending.length
    ? pending.map((d) => `<div class="dev pending">
        <div class="info"><b>${esc(d.crew_name)}</b><div class="muted">${esc(d.label || 'Phone')} · asked ${esc(fmtWhen(d.created_at))}</div>
        <div class="muted">Only OK it if ${esc(d.crew_name)} just set up this phone.</div></div>
        <button class="sb go big" data-ok="${esc(d.id)}">OK</button>
        <button class="sb no big" data-no="${esc(d.id)}">Not them</button></div>`).join('')
    : '<p class="empty">No phones waiting.</p>';

  const activeHtml = active.length
    ? active.map((d) => `<div class="dev">
        <div class="info"><b>${esc(d.crew_name)}</b><div class="muted">${esc(d.label || 'Phone')}${d.approved_at ? ' · OK’d ' + esc(fmtWhen(d.approved_at)) : ''}</div></div>
        <button class="sb" data-reset="${esc(d.id)}" data-name="${esc(d.crew_name)}">Reset</button></div>`).join('')
    : '<p class="empty">No phones set up yet.</p>';

  el.innerHTML = `<div class="og">
    <section class="sec full"><h2>Waiting for your OK ${pending.length ? `<span class="pill p-org">${pending.length}</span>` : ''}</h2>${pendingHtml}</section>
    <section class="sec full"><h2>Phones in use</h2>${activeHtml}
      <p class="muted">Reset a phone when it's lost, replaced or given to someone else. That person picks their name again and waits for your OK.</p></section>
  </div>`;

  el.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', () =>
    act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.ok, p_status: 'active' }), loadPhones)));
  el.querySelectorAll('[data-no]').forEach((b) => b.addEventListener('click', () =>
    act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.no, p_status: 'revoked' }), loadPhones)));
  el.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', () => {
    if (!confirm(`Reset ${b.dataset.name}'s phone? It stops working until they set it up again and you OK it.`)) return;
    act(b, () => rpc('tc_admin_device_set', { p_id: b.dataset.reset, p_status: 'revoked' }), loadPhones);
  }));
}

// ---------- Needs a look ----------
async function loadReview() {
  const el = $('tab-review');
  let rows;
  try { rows = await rpc('tc_admin_review'); } catch (err) { showError(err.message); return; }
  if (tab !== 'review') return;

  if (!rows.length) {
    el.innerHTML = '<section class="sec"><h2>Needs a look</h2><p class="empty">All clear. Nothing to check.</p></section>';
    return;
  }

  el.innerHTML = `<section class="sec"><h2>Needs a look <span class="pill p-org">${rows.length}</span></h2>
    <p class="muted">Oldest first. Nothing changes hours until you decide.</p>
    ${rows.map((r) => reviewCard(r.punch, r.crew_name)).join('')}</section>`;

  el.querySelectorAll('.flag').forEach((card) => wireReview(card));
}

function reviewCard(p, name) {
  const flags = (p.flags || []).map((f) => {
    const extra = f === 'low_accuracy' && p.accuracy_m != null ? ` (±${Math.round(p.accuracy_m)} m)` : '';
    return `<span class="pill p-org">${esc(flagWords(f) + extra)}</span>`;
  }).join('');
  const where = [fmtDistance(p.dist_shop_m)];
  if (p.lat != null && p.lng != null) where.push(`<a href="https://www.google.com/maps?q=${encodeURIComponent(p.lat + ',' + p.lng)}" target="_blank" rel="noopener">Open in Google Maps</a>`);
  return `<div class="flag ${p.flags && p.flags.includes('outside_shop') ? 'bad' : ''}" data-id="${esc(p.id)}" data-at="${esc(p.at)}">
    <div class="head"><b>${esc(name)}: ${esc(KIND[p.kind] || p.kind)} ${esc(fmtTime(p.at))}</b><span class="muted">${esc(fmtDay(torontoDate(new Date(p.at))))}</span></div>
    <div class="pills">${flags}</div>
    <div class="muted">Reason: ${p.reason ? `“${esc(p.reason)}”` : 'none given'}</div>
    <div class="muted">${where.filter(Boolean).join(' · ')}</div>
    <div class="acts">
      <button class="sb go" data-act="ok">OK as punched</button>
      <button class="sb" data-act="time">Change time</button>
      <button class="sb no" data-act="reject">Reject</button>
    </div>
    <form class="edit" data-mode="" hidden>
      <label data-only="time">New time<input type="datetime-local" class="newAt"></label>
      <label>Note (required)<textarea class="note" placeholder="Why the change" required></textarea></label>
      <div class="acts"><button class="sb go" type="submit" data-act="save">Save</button><button class="sb" type="button" data-act="cancel">Cancel</button></div>
    </form>
  </div>`;
}

function wireReview(card) {
  const id = card.dataset.id;
  const edit = card.querySelector('.edit');
  const newAt = card.querySelector('.newAt');
  const note = card.querySelector('.note');
  const save = card.querySelector('[data-act="save"]');

  card.querySelector('[data-act="ok"]').addEventListener('click', (e) =>
    act(e.currentTarget, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: null, p_note: null }), loadReview));

  function open(mode) {
    edit.dataset.mode = mode;
    edit.hidden = false;
    card.querySelector('[data-only="time"]').hidden = mode !== 'time';
    newAt.required = mode === 'time';
    newAt.value = toLocalInput(card.dataset.at);
    save.textContent = mode === 'time' ? 'Save new time' : 'Reject punch';
    save.className = mode === 'time' ? 'sb go' : 'sb no';
    (mode === 'time' ? newAt : note).focus();
  }
  card.querySelector('[data-act="time"]').addEventListener('click', () => open('time'));
  card.querySelector('[data-act="reject"]').addEventListener('click', () => open('reject'));
  card.querySelector('[data-act="cancel"]').addEventListener('click', () => { edit.hidden = true; note.value = ''; });
  note.addEventListener('input', () => note.setCustomValidity(''));

  edit.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = note.value.trim();
    note.setCustomValidity(text ? '' : 'Write a short note first.');
    if (!edit.reportValidity()) return;
    if (edit.dataset.mode === 'time') {
      act(save, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: true, p_at: fromLocalInput(newAt.value), p_note: text }), loadReview);
    } else {
      act(save, () => rpc('tc_admin_decide', { p_punch_id: id, p_ok: false, p_at: null, p_note: text }), loadReview);
    }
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
      if (!shifts.length) return '<td><span class="muted">—</span></td>';
      return '<td>' + shifts.map((s) => {
        const span = `${fmtTime(s.start)} – ${s.end ? fmtTime(s.end) : 'now'}`;
        const brk = s.break_min ? `<span class="muted">${esc(s.break_min)} min break</span>` : '';
        const chk = s.flags && s.flags.length ? `<span class="pill p-org chk">${esc(s.flags.map(flagWords).join(', '))}</span>` : '';
        return `<b>${esc(fmtHours(s.hours))}</b><span class="muted">${esc(span)}</span>${brk}${chk}`;
      }).join('<br>') + '</td>';
    }).join('');
    return `<tr><td><b>${esc(r.name)}</b></td>${cells}<td class="tot">${esc(fmtHours(r.total_hours))}</td></tr>`;
  }).join('');

  const isThis = ws === sundayOf(todayStr());
  el.innerHTML = `<section class="sec">
    <div class="weekbar">
      <h2>Week of ${esc(fmtDay(ws))}${isThis ? ' <span class="pill p-ok">this week</span>' : ''}</h2>
      <button class="sb" id="wkPrev">‹ Prev week</button>
      ${isThis ? '' : '<button class="sb" id="wkThis">This week</button>'}
      <button class="sb" id="wkNext">Next week ›</button>
      <button class="sb go" id="wkCsv"${rows.length ? '' : ' disabled'}>Download CSV</button>
    </div>
    ${rows.length ? `<div class="scroll"><table class="wk"><tr><th>Name</th>${head}<th>Total</th></tr>${body}</table></div>` : '<p class="empty">No hours this week.</p>'}
    <p class="muted">Sunday to Saturday. Hours are clock-in to clock-out, less any unpaid break. Overnight shifts count on the day they started. A shift still open shows its hours so far and ends in “now”.</p>
  </section>`;

  $('wkPrev').addEventListener('click', () => { weekStart = addDays(weekStart, -7); loadWeek(); });
  $('wkNext').addEventListener('click', () => { weekStart = addDays(weekStart, 7); loadWeek(); });
  if ($('wkThis')) $('wkThis').addEventListener('click', () => { weekStart = sundayOf(todayStr()); loadWeek(); });
  $('wkCsv').addEventListener('click', downloadCsv);
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// One row per person: decimal hours for each day (several shifts in a day are added), then the week total.
function downloadCsv() {
  const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(weekStart, i));
  const lines = [['Name', ...dates.map((d) => `${fmtDay(d).slice(0, 3)} ${d}`), 'Total hours']];
  for (const r of weekRows) {
    const sums = dates.map((date) => {
      const shifts = (r.days || []).filter((d) => d.date === date);
      return shifts.length ? shifts.reduce((a, s) => a + Number(s.hours || 0), 0).toFixed(2) : '';
    });
    lines.push([r.name, ...sums, Number(r.total_hours || 0).toFixed(2)]);
  }
  const csv = lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `jwg-hours-week-of-${weekStart}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---------- go ----------
tickNow();
setInterval(tickNow, 30000);
