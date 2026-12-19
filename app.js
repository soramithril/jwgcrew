// JWG Crew time clock: practice mode.
// Everything here runs on made-up crew, trucks and a pretend clock, saved in this browser only.
// The rules in punch() and dayOf() mirror tc_punch and the nightly checks in SPEC.md, so they move to Supabase later.

const KEY = 'jwgcrew-practice-v1';

const PEOPLE = [
  { id: 'jake', name: 'Jake', lead: true, start: 420, end: 960 },
  { id: 'sam', name: 'Sam', start: 420, end: 960 },
  { id: 'riley', name: 'Riley', start: 420, end: 960 },
  { id: 'alex', name: 'Alex', lead: true, start: 450, end: 990 },
  { id: 'max', name: 'Max', start: 450, end: 990 },
];
const TRUCKS = [
  { id: 'L7', name: 'Hino L7' },
  { id: '195', name: 'Hino 195' },
  { id: 'SIL', name: 'Silverado' },
  { id: 'F550', name: 'F-550' },
];
const PLACES = {
  shop: { name: 'the shop', short: 'Shop', type: 'shop' },
  road: { name: 'the road (driving)', short: 'Driving', type: 'road' },
  maple: { name: 'Maple Ridge Condos', short: 'Maple Ridge', type: 'snow' },
  bay: { name: 'Bayfield Plaza', short: 'Bayfield', type: 'snow' },
  oak: { name: '42 Oak St junk pickup', short: 'Oak St junk', type: 'junk' },
  home: { name: 'home', short: 'Home', type: 'home' },
};
const CHECKLIST = {
  snow: ['Trash', 'Plow', 'Salt', 'Walks', 'Break'],
  landscape: ['Trash', 'Cut', 'Trim', 'Beds', 'Leaves'],
  junk: [],
};
const EARLY_MIN = 5, TOLERANCE_MIN = 10;
const RATE = 25; // practice pay rate, $/h. Lunch is paid by default; only a rare unpaid break comes off.
const REASONS = ['At the dump', "Barb OK'd it", 'Truck broke down', 'Other'];

const fresh = () => ({
  now: 410, // 6:50 am
  viewer: 'jake',
  place: Object.fromEntries(PEOPLE.map(p => [p.id, 'home'])),
  truckAt: Object.fromEntries(TRUCKS.map(t => [t.id, 'shop'])),
  enrolled: {},
  punches: [],
  crews: [],
  visits: [],
  yard: [],
  ok: {},
  pay: {},
});
let st = load();
let ui = { screen: 'home' };

function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch { return fresh(); }
}
function save() { localStorage.setItem(KEY, JSON.stringify(st)); }

// ---------- helpers ----------
const uid = () => Math.random().toString(36).slice(2, 9);
const person = id => PEOPLE.find(p => p.id === id);
const truck = id => TRUCKS.find(t => t.id === id);
const fmt = m => { m = Math.round(m); let h = Math.floor(m / 60); const mm = m % 60, ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return `${h}:${String(mm).padStart(2, '0')} ${ap}`; };
const dur = m => { m = Math.max(0, Math.round(m)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function clockState(id) {
  const s = { on: false, lunch: false, inAt: null, outAt: null, lunchAt: null, lunchMin: 0, inPunch: null, outPunch: null };
  for (const p of st.punches.filter(p => p.who === id)) {
    if (p.kind === 'in') { s.on = true; s.inAt = p.at; s.inPunch = p; }
    if (p.kind === 'out') { s.on = false; s.outAt = p.at; s.outPunch = p; s.lunch = false; }
    if (p.kind === 'lunch_start') { s.lunch = true; s.lunchAt = p.at; }
    if (p.kind === 'lunch_end') { s.lunch = false; s.lunchMin += p.at - s.lunchAt; }
  }
  s.done = !s.on && s.outAt != null;
  return s;
}
const openCrewOf = id => st.crews.find(c => !c.end && (c.lead === id || (c.members[id] && c.members[id] !== 'no')));
const ledCrew = id => st.crews.find(c => !c.end && c.lead === id);
const lastCrewOf = id => [...st.crews].reverse().find(c => c.lead === id || (c.members[id] && c.members[id] !== 'no'));
const trucksInUse = () => st.crews.filter(c => !c.end && c.truck).map(c => c.truck);
const yardTrucks = () => TRUCKS.filter(t => st.truckAt[t.id] === 'shop' && !trucksInUse().includes(t.id));
const lastEnter = (tid, after) => {
  const ev = st.yard.filter(e => e.truck === tid && e.kind === 'enter' && e.at >= after);
  return ev.length ? ev[ev.length - 1].at : null;
};
const crewLabel = c => !c ? 'No crew' : `${person(c.lead).name}'s crew · ${c.truck ? truck(c.truck).name : 'shop day, no truck'}`;

// ---------- the punch rules (mirror tc_punch) ----------
function punch(who, kind, extra = {}) {
  const place = extra.place || st.place[who];
  const flags = [];
  if ((kind === 'in' || kind === 'out') && place !== 'shop') flags.push('not_at_shop');
  if (extra.byLead) flags.push('by_lead');
  const p = { id: uid(), who, kind, at: st.now, place, flags, by: extra.byLead || who, confirmed: !extra.byLead, reason: null };
  st.punches.push(p);
  return p;
}

// moving people around (practice only): a crew in a truck moves together
function setPlace(id, place) {
  const c = openCrewOf(id);
  let movers = [id];
  if (c && c.truck && place !== 'home') {
    movers = [c.lead, ...Object.keys(c.members).filter(m => c.members[m] !== 'no')];
    const t = c.truck, prev = st.truckAt[t];
    if (prev === 'shop' && place !== 'shop') st.yard.push({ truck: t, kind: 'exit', at: st.now });
    if (prev !== 'shop' && place === 'shop') st.yard.push({ truck: t, kind: 'enter', at: st.now });
    st.truckAt[t] = place;
  }
  for (const m of movers) {
    const v = st.visits.find(v => v.who === m && v.depart == null);
    if (v && v.site !== place) { v.depart = st.now; v.auto = true; }
    st.place[m] = place;
  }
}

// ---------- Barb's view of a day (mirror the nightly checks) ----------
function dayOf(id) {
  const s = clockState(id);
  if (s.inAt == null) return null;
  const crews = st.crews.filter(c => c.lead === id || c.members[id]);
  const crew = crews[crews.length - 1];
  const tid = crew && (crew.backIn || crew.truck);
  const back = tid ? lastEnter(tid, s.inAt) : null;
  const flags = [];
  const add = (code, level, title, text, acts = [['OK', `ok:${id}:${code}`]]) => { if (!st.ok[`${id}:${code}`]) flags.push({ code, level, title, text, acts }); };

  if (s.inPunch.flags.includes('not_at_shop'))
    add('in_not_shop', 'bad', 'Clocked in away from the shop', `Clocked in at ${fmt(s.inAt)} from ${PLACES[s.inPunch.place].name}.${s.inPunch.reason ? ` Reason: ${s.inPunch.reason}.` : ''}`);
  if (s.outPunch && s.outPunch.flags.includes('not_at_shop'))
    add('out_not_shop', 'bad', 'Clocked out away from the shop', `Clocked out at ${fmt(s.outAt)} from ${PLACES[s.outPunch.place].name}.${s.outPunch.reason ? ` Reason: ${s.outPunch.reason}.` : ''}`);
  if (s.inPunch.flags.includes('by_lead') && !s.inPunch.confirmed)
    add('by_lead', 'warn', `${person(s.inPunch.by).name} clocked him in`, `He hasn't confirmed it on his own phone yet.`);
  for (const c of crews) if (c.members[id] && c.members[id] !== 'yes')
    add(`crew_${c.id}`, 'warn', c.members[id] === 'no' ? 'Said he was not on that crew' : 'Crew not confirmed', `${person(c.lead).name} listed him on his crew (${c.truck ? truck(c.truck).name : 'shop day'}). He ${c.members[id] === 'no' ? 'said no' : "hasn't answered"}.`);

  let paidOut = s.outAt, suggested = false;
  if (s.outAt != null && back != null && s.outAt - back > TOLERANCE_MIN) {
    const choice = st.pay[id];
    if (choice !== 'phone') { paidOut = back; suggested = choice !== 'truck'; }
    if (!choice) flags.push({ code: 'truck_mismatch', level: 'warn', title: 'Clock-out later than the truck', text: `Clocked out ${fmt(s.outAt)}, but ${truck(tid).name} was back in the yard at ${fmt(back)} (${s.outAt - back} min earlier).`, acts: [[`Pay to ${fmt(back)} (truck)`, `pay:${id}:truck`, 'go'], [`Pay to ${fmt(s.outAt)} (phone)`, `pay:${id}:phone`]] });
  }
  for (const c of crews) if (c.shopDay) {
    const moved = st.yard.filter(e => e.kind === 'exit' && e.at >= c.start && (c.end == null || e.at <= c.end));
    if (moved.length) add(`shopmove_${c.id}`, 'info', 'Truck left on a shop day', `${moved.map(e => `${truck(e.truck).name} left the yard at ${fmt(e.at)}`).join(', ')}.`);
  }
  if (!crews.length && !person(id).lead && s.on)
    add('no_crew', 'info', 'Not on any crew', 'Clocked in, but no lead has put him on a crew yet.');

  const paid = paidOut != null ? paidOut - s.inAt - s.lunchMin : null;
  return { s, crew, tid, back, flags, paidOut, suggested, paid };
}

// ---------- rendering ----------
function render() {
  save();
  renderBar();
  document.getElementById('stage').innerHTML = st.viewer === 'barb' ? office() : `<div class="ph"><div class="scr">${phone()}</div></div>`;
}

function needsMe(id) {
  const c = st.crews.find(c => !c.end && c.members[id] === 'pending');
  return !!c;
}

function renderBar() {
  const v = st.viewer, isBarb = v === 'barb';
  const who = PEOPLE.map(p => `<button class="c ${v === p.id ? 'on' : ''}" data-a="view" data-v="${p.id}">${p.name}${p.lead ? ' (lead)' : ''}${needsMe(p.id) ? '<span class="dot"></span>' : ''}</button>`).join('')
    + `<button class="c ${isBarb ? 'on' : ''}" data-a="view" data-v="barb">Barb (office)</button>`;
  let where = '';
  if (!isBarb) {
    const c = openCrewOf(v);
    const rides = c && c.truck;
    where = `<div class="lab">Where is ${person(v).name} right now?</div>
      <div class="chips">${Object.entries(PLACES).map(([k, p]) => `<button class="c ${st.place[v] === k ? 'on' : ''}" data-a="place" data-v="${k}">${p.short}</button>`).join('')}</div>
      <div class="hint">${rides ? `He's on ${crewLabel(c)}, so moving him moves the whole crew and the truck (Geotab logs the yard exit and return).` : 'This is the phone GPS. The real app reads it only when he taps a button.'}</div>`;
  }
  const bar = document.getElementById('bar');
  bar.classList.toggle('min', !!st.min);
  bar.innerHTML = `
    <div class="head"><span class="tag">Practice mode</span><button class="fold" data-a="fold">${st.min ? 'Show controls ▾' : 'Hide ▴'}</button></div>
    <div class="more"><h1>JWG Crew time clock</h1>
    <p>Made-up crew, trucks and clock. Nothing here touches real data or real pay.</p>
    <div class="lab">Pretend time</div></div>
    <div class="clock"><span class="num">${fmt(st.now)}</span><span class="minwho">${isBarb ? 'Barb' : person(v).name} · ${isBarb ? 'office' : PLACES[st.place[v]].short}</span></div>
    <div class="more"><div class="chips" style="margin-top:6px">
      <button class="c" data-a="time" data-v="-5">−5 min</button><button class="c" data-a="time" data-v="5">+5 min</button>
      <button class="c" data-a="time" data-v="15">+15 min</button><button class="c" data-a="time" data-v="60">+1 hour</button></div>
    <div class="lab">Look at the app as</div>
    <div class="chips">${who}</div>
    ${where}
    <details ${st.punches.length ? '' : 'open'}><summary>Things to try</summary><ol>
      <li>As Jake at 6:50, try to clock in. It's locked until 6:55.</li>
      <li>Set Jake to Driving, +5 min, clock in. He's warned, and Barb sees a flag.</li>
      <li>Start over. Jake at the Shop, clock in, pick Sam and Riley and a truck.</li>
      <li>Switch to Sam: he gets "Jake put you on his crew". Riley wasn't clocked in, so Jake clocked him in, and Riley has to confirm.</li>
      <li>Move Jake to Maple Ridge, tick the checklist, come back to the Shop. Lunch is paid, so there's nothing to tap for it.</li>
      <li>Jake clocks out right away, Sam 30 min later. Look at Barb: Sam's pay suggests the truck time.</li>
      <li>Try Alex as lead with "No truck, working at the shop" for a shop day.</li>
    </ol></details>
    <button class="reset" data-a="reset">${ui.sure ? 'Tap again to start over' : 'Start over'}</button></div>`;
}

// ---------- worker phone ----------
function phone() {
  const id = st.viewer, me = person(id), s = clockState(id), place = st.place[id], atShop = place === 'shop';
  const top = `<div class="top"><span class="brand">JWG Crew</span><span>${fmt(st.now)}</span></div>`;
  const whereLine = `<div class="where ${atShop ? '' : 'out'}"><i></i>${atShop ? 'At the shop' : place === 'road' ? 'Driving' : `At ${esc(PLACES[place].name)}`}</div>`;

  if (ui.face) return top + faceOverlay();

  if (!st.enrolled[id]) return top + `
    <h2>Set up this phone</h2>
    <p class="muted">You do this once. After that you just open the app. No password to forget.</p>
    <div class="card"><div class="row"><span>This phone belongs to</span><b>${me.name}</b></div>
    <div class="row"><span>Unlock with</span><b>Face ID or fingerprint</b></div></div>
    <p class="muted">The phone remembers you. If someone else picks it up, their face won't open your clock.</p>
    <div class="spacer"></div>
    <button class="big" data-a="enroll">Set up Face ID</button>`;

  if (ui.screen === 'crew') return top + crewPicker(id);
  if (ui.screen === 'warn-in') return top + `
    <div class="card warn"><h2>You're not at the shop</h2>
    <p>Clock-in only counts at the shop. You're at ${esc(PLACES[place].name)}.</p>
    <p class="muted">If you clock in here anyway, Barb sees it and decides.</p></div>
    <div class="spacer"></div>
    <button class="big ghost sm" data-a="home">Cancel</button>
    <button class="big org sm" data-a="clockin" data-v="force">Clock in anyway</button>`;
  if (ui.screen === 'warn-out') return top + `
    <div class="card warn"><h2>You're not at the shop</h2>
    <p>Clock-out only counts at the shop, where the trucks park. You're at ${esc(PLACES[place].name)}.</p>
    <p class="muted">If you clock out here, Barb sees it and pays to when the truck got back.</p></div>
    <div class="spacer"></div>
    <button class="big ghost sm" data-a="home">Cancel</button>
    <button class="big org sm" data-a="clockout" data-v="force">Clock out anyway</button>`;
  if (ui.screen === 'reason') return top + `
    <h2>What happened?</h2><p class="muted">One tap. Barb sees this next to the punch.</p>
    <div class="chips">${REASONS.map(r => `<button class="chip" data-a="reason" data-v="${esc(r)}">${esc(r)}</button>`).join('')}</div>`;
  if (ui.screen === 'out-truck') return top + truckOut(id);

  // done for today
  if (s.done) {
    const lunch = s.lunchMin;
    return top + `<h2>Done for today</h2>
      <div class="card good">
        <div class="row"><span>Clocked in</span><b>${fmt(s.inAt)}</b></div>
        <div class="row"><span>Lunch</span><b>${lunch ? `paid, plus ${lunch} min unpaid break` : 'paid'}</b></div>
        <div class="row"><span>Clocked out</span><b>${fmt(s.outAt)}</b></div>
        <div class="row"><span>Today</span><b>${dur(s.outAt - s.inAt - lunch)}</b></div>
        <div class="row"><span>Earned today</span><b>≈ $${Math.round((s.outAt - s.inAt - lunch) / 60 * RATE)}</b></div></div>
      <p class="muted">If anything was off, Barb fixes it and you'll see why here.</p>${sites(id)}`;
  }

  // not clocked in yet
  if (!s.on) {
    const opens = me.start - EARLY_MIN, open = st.now >= opens;
    return top + `<div><div class="muted">Good morning</div><h2>${me.name}</h2></div>
      <div class="card"><div class="row"><span>Today's shift (Barb)</span><b>${fmt(me.start)} – ${fmt(me.end)}</b></div>
      <div class="row"><span>Where you are</span>${whereLine}</div></div>
      ${crewCard(id)}
      <div class="spacer"></div>
      <button class="big" data-a="clockin" ${open ? '' : 'disabled'}>${open ? 'Clock in' : `Opens at ${fmt(opens)}`}</button>
      <p class="muted" style="text-align:center">${open ? 'Clock-in only counts at the shop.' : `Barb set your start at ${fmt(me.start)}. You can clock in 5 minutes before.`}</p>`;
  }

  // on the clock
  const worked = st.now - s.inAt - s.lunchMin - (s.lunch ? st.now - s.lunchAt : 0);
  const crew = openCrewOf(id);
  return top + `
    <div><div class="muted">On the clock since ${fmt(s.inAt)}</div><div class="timer">${dur(worked)}</div>
    <div class="muted" style="margin-top:4px">Earned today <b style="color:var(--ink)">≈ $${Math.round(worked / 60 * RATE)}</b> · lunch is paid</div></div>
    ${whereLine}
    <div class="card"><div class="row"><span>Crew</span><b>${crew ? esc(crewLabel(crew)) : 'Not on a crew'}</b></div>
    ${crew && crew.lead !== id ? `<div class="row"><span>Your answer</span><span class="pill ${crew.members[id] === 'yes' ? 'p-ok' : 'p-org'}">${crew.members[id] === 'yes' ? 'Confirmed' : 'Not answered'}</span></div>` : ''}</div>
    ${crewCard(id)}
    ${siteCard(id)}
    ${s.lunch ? `<div class="card warn"><b>On an unpaid break since ${fmt(s.lunchAt)}</b> · ${st.now - s.lunchAt} min</div>` : ''}
    <div class="spacer"></div>
    ${me.lead && ledCrew(id) ? `<button class="link" data-a="crewchanged">Crew changed</button>` : ''}
    ${me.lead && !ledCrew(id) ? `<button class="link" data-a="pickcrew">Pick my crew</button>` : ''}
    ${s.lunch ? `<button class="big sm" data-a="lunchend">End break, back to work</button>` : `<button class="link" data-a="lunchstart">Unpaid break (slow day only)</button>`}
    <button class="big red" data-a="clockout" ${s.lunch ? 'disabled' : ''}>Clock out</button>`;
}

function crewCard(id) {
  const c = st.crews.find(c => !c.end && c.members[id] === 'pending');
  if (!c) return '';
  const p = clockState(id).inPunch;
  const byLead = p && p.flags.includes('by_lead') && !p.confirmed;
  const others = Object.keys(c.members).filter(m => m !== id && c.members[m] !== 'no').map(m => person(m).name);
  return `<div class="card warn">
    <h3>${person(c.lead).name} put you on his crew</h3>
    <div class="row"><span>Truck</span><b>${c.truck ? truck(c.truck).name : 'No truck, shop day'}</b></div>
    <div class="row"><span>Also on crew</span><b>${others.join(', ') || 'Just you'}</b></div>
    ${byLead ? `<p class="muted">${person(c.lead).name} clocked you in at ${fmt(p.at)} because you hadn't. Confirm it was you.</p>` : ''}
    <button class="big sm" data-a="crewyes">Yes, that's right</button>
    <button class="big red sm" style="margin-top:8px" data-a="crewno">No, I'm with someone else</button></div>`;
}

function crewPicker(id) {
  const avail = yardTrucks();
  if (ui.truck === undefined) ui.truck = avail[0] ? avail[0].id : null;
  const others = PEOPLE.filter(p => p.id !== id);
  const sorted = others.map(p => {
    const s = clockState(p.id), c = openCrewOf(p.id);
    const recent = s.on && st.place[p.id] === st.place[id];
    return { p, s, c, recent };
  }).sort((a, b) => b.recent - a.recent);
  const rows = sorted.map(({ p, s, c, recent }) => {
    const on = ui.sel.includes(p.id);
    const note = c && c.lead !== id ? `on ${person(c.lead).name}'s crew` : s.done ? 'done today' : s.on ? (recent ? `here · in ${fmt(s.inAt)}` : 'clocked in elsewhere') : 'not clocked in';
    return `<button class="who ${on ? 'on' : ''}" data-a="crewtoggle" data-v="${p.id}"><span class="av">${p.name[0]}</span><b>${p.name}</b><span class="muted">${on ? '' : note}</span>${on ? '<span class="tk">✓</span>' : ''}</button>`;
  }).join('');
  const slots = [34, 104, 174, 244];
  const map = `<div class="map"><div class="yard"></div><span class="lbl">Shop yard · Geotab right now</span>
    ${avail.map((t, i) => `<button class="trk ${ui.truck === t.id ? 'hit' : ''}" style="left:${slots[i]}px" data-a="truck" data-v="${t.id}">${t.id}</button>`).join('')}
    <span class="me" style="left:${slots[0] + 22}px;top:104px"></span></div>`;
  const notIn = ui.sel.filter(m => !clockState(m).on);
  const n = ui.sel.length;
  return `<div class="muted">Clocked in ${fmt(clockState(id).inAt)} · you're a crew lead</div>
    <h2>Who's with you today?</h2>
    ${rows}
    ${notIn.length ? `<p class="muted">${notIn.map(m => person(m).name).join(', ')} ${notIn.length > 1 ? "aren't" : "isn't"} clocked in. Starting will clock ${notIn.length > 1 ? 'them' : 'him'} in too, and ${notIn.length > 1 ? 'they' : 'he'}'ll have to confirm on ${notIn.length > 1 ? 'their own phones' : 'his own phone'}.</p>` : ''}
    <div class="muted">Trucks in the yard, closest to you picked</div>
    ${avail.length ? map : '<div class="card">No trucks in the yard right now.</div>'}
    <div class="chips"><button class="chip ${ui.truck === null ? 'on' : ''}" data-a="truck" data-v="">No truck, working at the shop</button></div>
    <button class="big" data-a="crewstart">${ui.truck ? `Start: ${truck(ui.truck).name}` : 'Start shop day'}${n ? ` + ${n}` : ''}</button>
    <button class="link" data-a="home">Not now</button>`;
}

function truckOut(id) {
  const c = ledCrew(id);
  const tid = ui.outTruck || c.truck;
  const inYard = st.truckAt[tid] === 'shop';
  const back = inYard ? lastEnter(tid, c.start) : null;
  const members = Object.keys(c.members).filter(m => c.members[m] !== 'no').map(m => person(m).name);
  return `<div class="muted">Lead · clock out</div>
    <h2>Came back in ${truck(tid).name}?</h2>
    <div class="card ${inYard ? 'good' : 'warn'}">
      <div class="row"><span>${truck(tid).name} in the yard</span><b>${inYard ? (back != null ? `since ${fmt(back)}` : 'never left') : 'not back yet'}</b></div>
      <div class="row"><span>${members.join(', ') || 'No one else'}</span><span class="pill p-ok">Same truck</span></div></div>
    <p class="muted">Pay for your whole crew lines up with when this truck got back in the yard.</p>
    <div class="muted">Different truck?</div>
    <div class="chips">${TRUCKS.filter(t => t.id !== tid && st.truckAt[t.id] === 'shop').map(t => `<button class="chip" data-a="outtruck" data-v="${t.id}">${t.name}</button>`).join('') || '<span class="muted">No other trucks in the yard</span>'}</div>
    <div class="spacer"></div>
    <button class="big ghost sm" data-a="home">Cancel</button>
    <button class="big red" data-a="clockout" data-v="truckok">Yes, clock me out</button>`;
}

function siteCard(id) {
  const place = st.place[id], type = PLACES[place].type;
  const v = st.visits.find(v => v.who === id && v.depart == null);
  if (v) {
    const list = CHECKLIST[PLACES[v.site].type];
    return `<div class="card good"><h3>${esc(PLACES[v.site].name)}</h3>
      <div class="muted">Arrived ${fmt(v.arrive)}${list.length ? ' · tap what you did' : ''}</div>
      ${list.length ? `<div class="chips" style="margin:10px 0">${list.map(x => `<button class="chip ${v.done.includes(x) ? 'on' : ''}" data-a="check" data-v="${x}">${x}</button>`).join('')}</div>` : '<p class="muted">Junk jobs: just the address and times.</p>'}
      <button class="big sm" data-a="sitedone">Done here</button></div>`;
  }
  if (['snow', 'landscape', 'junk'].includes(type))
    return `<div class="card"><h3>You're at ${esc(PLACES[place].name)}</h3><button class="big sm" data-a="sitearrive">Start this site</button></div>`;
  return '';
}

function sites(id) {
  const vs = st.visits.filter(v => v.who === id);
  if (!vs.length) return '';
  return `<div class="card"><h3>Sites today</h3>${vs.map(v => `<div class="row"><span>${esc(PLACES[v.site].short)}<br><span class="muted">${v.done.join(', ') || '—'}</span></span><b>${fmt(v.arrive)}–${v.depart != null ? fmt(v.depart) : 'now'}</b></div>`).join('')}</div>`;
}

function faceOverlay() {
  return `<div class="face"><div>
    <svg width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="${ui.face === 'ok' ? '#1f8a4c' : '#123d2a'}" stroke-width="4" stroke-linecap="round">
    <path d="M6 20V12a6 6 0 0 1 6-6h8M44 6h8a6 6 0 0 1 6 6v8M58 44v8a6 6 0 0 1-6 6h-8M20 58h-8a6 6 0 0 1-6-6v-8"/>
    ${ui.face === 'ok' ? '<path d="M20 33l8 8 16-17"/>' : '<path d="M24 24v4M40 24v4M32 24v12h-3M25 44c4 3 10 3 14 0"/>'}</svg>
    <span class="${ui.face === 'ok' ? 'ok' : ''}">${ui.face === 'ok' ? 'Face ID ✓' : 'Face ID'}</span></div></div>`;
}

// Face ID stand-in: the real app uses the phone's passkey (WebAuthn)
function faceId(then) {
  ui.face = 'scan'; render();
  setTimeout(() => { ui.face = 'ok'; render(); }, 650);
  setTimeout(() => { ui.face = null; then(); render(); }, 1150);
}

// ---------- office (Barb) ----------
function office() {
  const days = PEOPLE.map(p => ({ p, d: dayOf(p.id) }));
  const live = PEOPLE.map(p => {
    const s = clockState(p.id), c = openCrewOf(p.id) || (s.inAt != null ? lastCrewOf(p.id) : null);
    const status = s.done ? `<span class="pill p-g">Done ${fmt(s.outAt)}</span>` : s.lunch ? `<span class="pill p-org">Unpaid break</span>` : s.on ? `<span class="pill p-ok">On since ${fmt(s.inAt)}</span>` : st.now > p.start ? `<span class="pill p-bad">Not in · due ${fmt(p.start)}</span>` : `<span class="pill p-g">Due ${fmt(p.start)}</span>`;
    return `<tr><td><b>${p.name}</b></td><td>${status}</td><td>${s.on ? esc(PLACES[st.place[p.id]].short) : '—'}</td><td>${c ? esc(crewLabel(c)) : '—'}</td></tr>`;
  }).join('');
  const flags = days.flatMap(({ p, d }) => d ? d.flags.map(f => ({ p, f })) : []);
  const order = { bad: 0, warn: 1, info: 2 };
  flags.sort((a, b) => order[a.f.level] - order[b.f.level]);
  const flagHtml = flags.length ? flags.map(({ p, f }) => `<div class="flag ${f.level === 'bad' ? 'bad' : f.level === 'info' ? 'info' : ''}">
      <b>${p.name}: ${esc(f.title)}</b><span class="muted">${esc(f.text)}</span>
      <div class="acts">${f.acts.map(([l, a, cls]) => `<button class="${cls || ''}" data-a="${a.split(':')[0]}" data-v="${a.slice(a.indexOf(':') + 1)}">${esc(l)}</button>`).join('')}</div></div>`).join('') : '<div class="empty">Nothing needs a look. ✓</div>';
  const rows = days.filter(x => x.d).map(({ p, d }) => `<tr><td><b>${p.name}</b></td><td>${fmt(d.s.inAt)}</td><td>${d.s.lunchMin ? d.s.lunchMin + 'm' : 'paid'}</td>
      <td>${d.s.outAt != null ? fmt(d.s.outAt) : '—'}</td><td>${d.tid ? `${d.tid} ${d.back != null ? fmt(d.back) : '—'}` : d.crew ? 'shop day' : '—'}</td>
      <td><b>${d.paid != null ? dur(d.paid) : 'on clock'}</b>${d.suggested ? '<br><span class="pill p-org">truck time</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nobody has clocked in yet.</td></tr>';
  const yard = st.yard.length ? st.yard.map(e => `<div class="row"><span>${truck(e.truck).name}</span><span>${e.kind === 'exit' ? 'Left the yard' : 'Back in the yard'}</span><b>${fmt(e.at)}</b></div>`).join('') : '<div class="empty">Every truck is still parked at the shop.</div>';
  const visits = st.visits.length ? st.visits.map(v => `<div class="row"><span><b>${person(v.who).name}</b> · ${esc(PLACES[v.site].short)}<br><span class="muted">${v.done.join(', ') || (CHECKLIST[PLACES[v.site].type].length ? 'nothing ticked' : 'junk job')}</span></span><b>${fmt(v.arrive)}–${v.depart != null ? fmt(v.depart) : 'now'}${v.auto ? '<br><span class="pill p-g">left without tapping</span>' : ''}</b></div>`).join('') : '<div class="empty">No site visits yet.</div>';

  return `<div class="office" style="width:100%">
    <div class="top"><span class="brand">JWG Crew · Office</span><span>Today · ${fmt(st.now)}</span></div>
    <h2 style="margin-top:8px">Barb's board</h2>
    <p class="muted">Live from everyone's taps, the trucks on Geotab and (later) the key-board camera. Nothing changes pay until you approve it.</p>
    <div class="grid">
      <section><h3>Right now</h3><table><tr><th>Name</th><th>Status</th><th>Where</th><th>Crew</th></tr>${live}</table></section>
      <section><h3>Needs a look ${flags.length ? `<span class="pill p-org">${flags.length}</span>` : ''}</h3>${flagHtml}</section>
      <section><h3>Today's hours</h3><table><tr><th>Name</th><th>In</th><th>Break</th><th>Out</th><th>Truck back</th><th>Paid</th></tr>${rows}</table>
        <p class="muted">Paid time uses when the truck got back in the yard if the phone clock-out is more than ${TOLERANCE_MIN} min later.</p></section>
      <section><h3>Trucks (Geotab)</h3>${yard}<h3 style="margin-top:14px">Sites</h3>${visits}</section>
    </div></div>`;
}

// ---------- actions ----------
const act = {
  view(v) { st.viewer = v; ui = { screen: 'home' }; },
  time(v) { st.now = Math.max(0, Math.min(1439, st.now + Number(v))); },
  place(v) { setPlace(st.viewer, v); },
  reset() { if (ui.sure) { st = fresh(); ui = { screen: 'home' }; } else ui.sure = true; },
  home() { ui = { screen: 'home' }; },
  fold() { st.min = !st.min; },
  enroll() { faceId(() => { st.enrolled[st.viewer] = true; }); return true; },
  clockin(v) {
    const id = st.viewer;
    if (v !== 'force' && st.place[id] !== 'shop') { ui.screen = 'warn-in'; return; }
    faceId(() => {
      const p = punch(id, 'in');
      if (p.flags.length) { ui = { screen: 'reason', punch: p.id, next: person(id).lead ? 'crew' : 'home' }; }
      else if (person(id).lead) startPicker();
      else ui = { screen: 'home' };
    });
    return true;
  },
  reason(v) {
    const p = st.punches.find(p => p.id === ui.punch); p.reason = v;
    if (ui.next === 'crew') startPicker(); else ui = { screen: 'home' };
  },
  pickcrew() { startPicker(); },
  crewtoggle(v) { ui.sel = ui.sel.includes(v) ? ui.sel.filter(x => x !== v) : [...ui.sel, v]; },
  truck(v) { ui.truck = v || null; },
  crewstart() {
    const lead = st.viewer;
    for (const c of st.crews) if (!c.end) for (const m of ui.sel) if (c.members[m]) delete c.members[m];
    const members = {};
    for (const m of ui.sel) {
      const prev = ui.prev && ui.prev.members[m] === 'yes';
      if (!clockState(m).on) { st.place[m] = st.place[lead]; punch(m, 'in', { byLead: lead, place: st.place[lead] }); }
      members[m] = prev ? 'yes' : 'pending';
    }
    st.crews.push({ id: uid(), lead, truck: ui.truck, shopDay: !ui.truck, members, start: st.now, end: null, backIn: null });
    ui = { screen: 'home' };
  },
  crewchanged() {
    const c = ledCrew(st.viewer); c.end = st.now;
    ui = { screen: 'crew', sel: Object.keys(c.members).filter(m => c.members[m] !== 'no'), truck: c.truck, prev: c };
  },
  crewyes() {
    const id = st.viewer;
    faceId(() => {
      const c = st.crews.find(c => !c.end && c.members[id] === 'pending'); c.members[id] = 'yes';
      const p = clockState(id).inPunch; if (p && p.flags.includes('by_lead')) p.confirmed = true;
    });
    return true;
  },
  crewno() { const c = st.crews.find(c => !c.end && c.members[st.viewer] === 'pending'); c.members[st.viewer] = 'no'; },
  sitearrive() { st.visits.push({ id: uid(), who: st.viewer, site: st.place[st.viewer], arrive: st.now, depart: null, done: [] }); },
  check(v) { const x = st.visits.find(x => x.who === st.viewer && x.depart == null); x.done = x.done.includes(v) ? x.done.filter(d => d !== v) : [...x.done, v]; },
  sitedone() { st.visits.find(x => x.who === st.viewer && x.depart == null).depart = st.now; },
  lunchstart() { punch(st.viewer, 'lunch_start'); },
  lunchend() { punch(st.viewer, 'lunch_end'); },
  outtruck(v) { ui.outTruck = v; },
  clockout(v) {
    const id = st.viewer, c = ledCrew(id);
    if (v !== 'force' && v !== 'truckok' && st.place[id] !== 'shop') { ui.screen = 'warn-out'; return; }
    if (c && c.truck && v !== 'truckok' && st.place[id] === 'shop') { ui.screen = 'out-truck'; ui.outTruck = null; return; }
    faceId(() => {
      if (c) { c.end = st.now; c.backIn = ui.outTruck || c.truck; }
      const open = st.visits.find(x => x.who === id && x.depart == null); if (open) open.depart = st.now;
      const p = punch(id, 'out');
      ui = p.flags.length ? { screen: 'reason', punch: p.id, next: 'home' } : { screen: 'home' };
    });
    return true;
  },
  ok(v) { st.ok[v] = true; },
  pay(v) { const [id, how] = v.split(':'); st.pay[id] = how; },
};

function startPicker() { ui = { screen: 'crew', sel: [] }; }

document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  const f = act[b.dataset.a];
  if (!f) return;
  if (b.dataset.a !== 'reset') ui.sure = false;
  const async = f(b.dataset.v);
  if (!async) render();
});

render();
