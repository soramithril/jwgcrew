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
  maple: { name: 'Maple Ridge Condos', short: 'Maple Ridge', type: 'snow', customer: 'maplecorp' },
  bay: { name: 'Bayfield Plaza', short: 'Bayfield', type: 'snow', customer: 'northgate' },
  pine: { name: 'Pine Court Plaza', short: 'Pine Court', type: 'snow', customer: 'northgate' },
  oak: { name: '42 Oak St junk pickup', short: 'Oak St junk', type: 'junk' },
  home: { name: 'home', short: 'Home', type: 'home' },
};
// Barb fills this in once: who owns which sites, and who gets the morning email (made-up here)
const CUSTOMERS = {
  northgate: { name: 'Northgate Property Mgmt', hi: 'Dana', email: 'dana@northgate.example' },
  maplecorp: { name: 'Maple Ridge Condo Corp', hi: 'Maple Ridge board', email: 'board@mapleridge.example' },
};
const SALT = ['½ yd', '1 yd', '2 yd'];
// stand-in for a weather service lookup at the visit time
const weatherAt = m => m < 480 ? '−7°C, snowing ~2 cm/hr' : m < 660 ? '−5°C, light snow' : '−3°C, flurries ending';
const CHECKLIST = {
  snow: ['Trash', 'Plow', 'Salt', 'Walks', 'Break'],
  landscape: ['Trash', 'Cut', 'Trim', 'Beds', 'Leaves'],
  junk: [],
};
const EARLY_MIN = 5, TOLERANCE_MIN = 10;
// Lunch is paid by default; only a rare unpaid break comes off. No pay amounts are ever shown in the app (Jake, 2026-12-18).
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
  stops: [],
  dayOk: {},
  ok: {},
  pay: {},
});
let st = load();
let ui = { screen: 'home' };

function load() {
  try { return Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch { return fresh(); }
}
function save() { localStorage.setItem(KEY, JSON.stringify(st)); }

// ---------- helpers ----------
const uid = () => Math.random().toString(36).slice(2, 9);
const person = id => PEOPLE.find(p => p.id === id);
const truck = id => TRUCKS.find(t => t.id === id);
const fmt = m => { m = Math.round(m); let h = Math.floor(m / 60); const mm = m % 60, ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12; return `${h}:${String(mm).padStart(2, '0')} ${ap}`; };
const dur = m => { m = Math.max(0, Math.round(m)); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const fellow = (name, cls = '') => `<img class="fellow ${cls}" src="fellows/${name}.webp" alt="" draggable="false">`;
// A big friendly header: little fellow on the right, words on the left
const hero = (name, tone, kick, title, sub = '') => `<div class="hero ${tone}"><div class="htxt">${kick ? `<div class="kick">${kick}</div>` : ''}<h2>${title}</h2>${sub ? `<div class="sub">${sub}</div>` : ''}</div>${fellow(name)}</div>`;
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

// The day as the truck saw it (Geotab), for a crew with a truck
function truckDay(c) {
  const t = c.truck, from = c.start, to = c.end ?? st.now, items = [];
  for (const e of st.yard) if (e.truck === t && e.at >= from && e.at <= to)
    items.push({ at: e.at, text: e.kind === 'exit' ? 'Left the shop' : 'Back at the shop', kind: e.kind });
  let onSite = 0;
  for (const x of st.stops) if (x.truck === t && x.place !== 'shop' && x.arrive >= from && x.arrive <= to) {
    const end = x.depart ?? st.now; onSite += end - x.arrive;
    items.push({ at: x.arrive, text: PLACES[x.place].name, until: x.depart, mins: end - x.arrive, kind: 'site' });
  }
  items.sort((a, b) => a.at - b.at);
  const left = items.find(i => i.kind === 'exit'), back = [...items].reverse().find(i => i.kind === 'enter');
  const away = left ? (back && back.at > left.at ? back.at : st.now) - left.at : 0;
  return { items, onSite, drive: Math.max(0, away - onSite) };
}
function truckDayHtml(c, withButton) {
  const d = truckDay(c);
  if (!d.items.length) return '';
  const ok = st.dayOk[c.id];
  return `<div class="card ${ok ? 'good' : ''} withfellow">${fellow(ok ? 'sticker' : 'truck', 'mini')}<h3>Your day from ${truck(c.truck).name} <span class="muted">(Geotab)</span></h3>
    ${d.items.map(i => `<div class="row"><span>${esc(i.text)}</span><b>${fmt(i.at)}${i.kind === 'site' ? `–${i.until != null ? fmt(i.until) : 'now'}` : ''}</b></div>`).join('')}
    <div class="muted" style="margin-top:6px">On sites ${dur(d.onSite)} · Driving ${dur(d.drive)}</div>
    ${withButton ? (ok ? '<div class="pill p-ok" style="margin-top:8px">You checked it ✓</div>' : '<button class="big sm" style="margin-top:8px" data-a="dayok">Looks right</button>') : ''}</div>`;
}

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
  const leftAt = st.now;
  if (c && c.truck && place !== 'home') {
    movers = [c.lead, ...Object.keys(c.members).filter(m => c.members[m] !== 'no')];
    const t = c.truck, prev = st.truckAt[t];
    if (prev === place) return;
    // Geotab: the truck's stop at each zone (shop, sites, dump), stand-in for zone ExceptionEvents
    const open = st.stops.find(x => x.truck === t && x.depart == null);
    if (open) open.depart = st.now;
    if (prev === 'shop') st.yard.push({ truck: t, kind: 'exit', at: st.now });
    if (prev !== 'road' && place !== 'road') st.now = Math.min(1439, st.now + 10); // practice: a 10-minute drive
    if (place === 'shop') st.yard.push({ truck: t, kind: 'enter', at: st.now });
    if (place !== 'road') st.stops.push({ truck: t, place, arrive: st.now, depart: null });
    st.truckAt[t] = place;
  }
  for (const m of movers) {
    const v = st.visits.find(v => v.who === m && v.depart == null);
    if (v && v.site !== place) { v.depart = leftAt; v.auto = true; }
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
  document.getElementById('stage').innerHTML = st.viewer === 'snow' ? snowStage() : st.viewer === 'barb' ? office() : `<div class="ph"><div class="scr">${phone()}</div></div>`;
  // little fellows pop in only when they're new on screen, not on every tap
  const now = [...document.querySelectorAll('#stage .fellow')].map(i => i.getAttribute('src'));
  document.querySelectorAll('#stage .fellow').forEach(i => { if (shown.includes(i.getAttribute('src'))) i.classList.add('still'); });
  shown = now;
}
let shown = [];

function needsMe(id) {
  const c = st.crews.find(c => !c.end && c.members[id] === 'pending');
  return !!c;
}

function renderBar() {
  const v = st.viewer, isBarb = v === 'barb';
  const who = PEOPLE.map(p => `<button class="c ${v === p.id ? 'on' : ''}" data-a="view" data-v="${p.id}">${p.name}${p.lead ? ' (lead)' : ''}${needsMe(p.id) ? '<span class="dot"></span>' : ''}</button>`).join('')
    + `<button class="c ${isBarb ? 'on' : ''}" data-a="view" data-v="barb">Barb (office)</button>`
    + `<button class="c ${v === 'snow' ? 'on' : ''}" data-a="view" data-v="snow">❄ Snow site list</button>`;
  let where = '';
  if (!isBarb && v !== 'snow') {
    const c = openCrewOf(v);
    const rides = c && c.truck;
    where = `<div class="lab">Where is ${person(v).name} right now?</div>
      <div class="chips">${Object.entries(PLACES).map(([k, p]) => `<button class="c ${st.place[v] === k ? 'on' : ''}" data-a="place" data-v="${k}">${p.short}</button>`).join('')}</div>
      <div class="hint">${rides ? `He's on ${crewLabel(c)}, so moving him moves the whole crew and the truck, with a pretend 10-minute drive. Geotab logs every stop.` : 'This is the phone GPS. The real app reads it only when he taps a button.'}</div>`;
  }
  const bar = document.getElementById('bar');
  bar.classList.toggle('min', !!st.min);
  bar.classList.toggle("snow", v === "snow");
  bar.innerHTML = `
    <div class="head"><span class="tag">Practice mode</span><button class="fold" data-a="fold">${st.min ? 'Show controls ▾' : 'Hide ▴'}</button></div>
    <div class="more"><h1>JWG Crew time clock</h1>
    <p>Made-up crew, trucks and clock. Nothing here touches real data or real pay.</p>
    <div class="lab pt">Pretend time</div></div>
    <div class="clock"><span class="num">${fmt(st.now)}</span><span class="minwho">${isBarb ? 'Barb · office' : v === 'snow' ? 'Snow list · use the storm time on the right' : `${person(v).name} · ${PLACES[st.place[v]].short}`}</span></div>
    <div class="more"><div class="chips tchips" style="margin-top:6px">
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
      <li><b>Snow run:</b> Jake's crew in a truck → Bayfield, "Start this site", tick Plow + Salt, pick salt, take a photo → Pine Court, do the same → Maple Ridge → back to the Shop.</li>
      <li>Jake sees "Your day from the truck" and taps "Looks right".</li>
      <li>Barb → <b>Storm report</b>: one email per customer (Bayfield + Pine Court go together), "Open in email" and "See proof page".</li>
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
    ${hero('shop', 'green', 'Welcome', `Hi ${me.name}!`, 'Set up this phone once. After that you just open the app. No password to forget.')}
    <div class="card"><div class="row"><span>This phone belongs to</span><b>${me.name}</b></div>
    <div class="row"><span>Unlock with</span><b>Face ID or fingerprint</b></div></div>
    <p class="muted">The phone remembers you. If someone else picks it up, their face won't open your clock.</p>
    <div class="spacer"></div>
    <button class="big" data-a="enroll">Set up Face ID</button>`;

  if (ui.screen === 'crew') return top + crewPicker(id);
  if (ui.screen === 'warn-in') return top + `
    ${hero('pin', 'orange', 'Hold on', "You're not at the shop", `Clock-in only counts at the shop. You're at ${esc(PLACES[place].name)}.`)}
    <p class="muted">If you clock in here anyway, Barb sees it and decides.</p>
    <div class="spacer"></div>
    <button class="big ghost sm" data-a="home">Cancel</button>
    <button class="big org sm" data-a="clockin" data-v="force">Clock in anyway</button>`;
  if (ui.screen === 'warn-out') return top + `
    ${hero('pin', 'orange', 'Hold on', "You're not at the shop", `Clock-out only counts at the shop, where the trucks park. You're at ${esc(PLACES[place].name)}.`)}
    <p class="muted">If you clock out here, Barb sees it and pays to when the truck got back.</p>
    <div class="spacer"></div>
    <button class="big ghost sm" data-a="home">Cancel</button>
    <button class="big org sm" data-a="clockout" data-v="force">Clock out anyway</button>`;
  if (ui.screen === 'reason') return top + `
    ${hero('envelope-list', 'slate', 'Quick note for Barb', 'What happened?', 'One tap. Barb sees this next to the punch.')}
    <div class="chips">${REASONS.map(r => `<button class="chip" data-a="reason" data-v="${esc(r)}">${esc(r)}</button>`).join('')}</div>`;
  if (ui.screen === 'out-truck') return top + truckOut(id);

  // done for today
  if (s.done) {
    const lunch = s.lunchMin;
    return top + `${hero('sticker', 'green', `Nice work, ${me.name}`, 'Done for today', `${dur(s.outAt - s.inAt - lunch)} on the clock`)}
      <div class="card">
        <div class="row"><span>Clocked in</span><b>${fmt(s.inAt)}</b></div>
        <div class="row"><span>Lunch</span><b>${lunch ? `paid, plus ${lunch} min unpaid break` : 'paid'}</b></div>
        <div class="row"><span>Clocked out</span><b>${fmt(s.outAt)}</b></div>
        <div class="row"><span>Today</span><b>${dur(s.outAt - s.inAt - lunch)}</b></div></div>
      <p class="muted">If anything was off, Barb fixes it and you'll see why here.</p>${(() => { const c = lastCrewOf(id); return c && c.truck ? truckDayHtml(c, c.lead === id) : ''; })()}${sites(id)}`;
  }

  // not clocked in yet
  if (!s.on) {
    const opens = me.start - EARLY_MIN, open = st.now >= opens;
    const h = !open ? hero('gauge', 'slate', `Good morning, ${me.name}`, `Opens at ${fmt(opens)}`, `Your shift starts at ${fmt(me.start)}.`)
      : atShop ? hero('shop', 'green', `Good morning, ${me.name}`, 'Ready when you are', "You're at the shop.")
      : hero('pin', 'orange', `Good morning, ${me.name}`, 'Head to the shop', 'Clock-in only counts at the shop.');
    return top + `${h}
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
  const type = PLACES[place].type;
  const who = s.lunch ? 'couch' : place === 'road' ? 'wheel' : type === 'junk' ? 'junk' : type === 'landscape' ? 'dirt' : type === 'snow' ? 'pin'
    : crew && crew.truck ? 'truck' : crew && crew.shopDay ? 'toolbox' : 'shop';
  const tone = s.lunch ? 'orange' : type === 'snow' ? 'sky' : 'green';
  return top + `
    <div class="hero ${tone}"><div class="htxt"><div class="kick">${s.lunch ? 'Unpaid break' : `On the clock since ${fmt(s.inAt)}`}</div>
      <div class="timer">${dur(worked)}</div><div class="sub">${s.lunch ? `Since ${fmt(s.lunchAt)}` : 'Lunch is paid'}</div></div>${fellow(who)}</div>
    ${whereLine}
    <div class="card"><div class="row"><span>Crew</span><b>${crew ? esc(crewLabel(crew)) : 'Not on a crew'}</b></div>
    ${crew && crew.lead !== id ? `<div class="row"><span>Your answer</span><span class="pill ${crew.members[id] === 'yes' ? 'p-ok' : 'p-org'}">${crew.members[id] === 'yes' ? 'Confirmed' : 'Not answered'}</span></div>` : ''}</div>
    ${crewCard(id)}
    ${siteCard(id)}
    ${crew && crew.truck ? truckDayHtml(crew, crew.lead === id) : ''}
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
  return `<div class="card warn withfellow">${fellow(c.truck ? 'truck' : 'toolbox', 'mini')}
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
  return `${hero('truck', 'green', `Clocked in ${fmt(clockState(id).inAt)} · crew lead`, "Who's with you today?")}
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
  return `${hero('truck-r', 'green', 'Lead · clock out', `Came back in ${truck(tid).name}?`)}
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
    const sf = { snow: 'pin', landscape: 'dirt', junk: 'junk' }[PLACES[v.site].type];
    return `<div class="card good withfellow">${fellow(sf, 'mini')}<h3>${esc(PLACES[v.site].name)}</h3>
      <div class="muted">Arrived ${fmt(v.arrive)}${list.length ? ' · tap what you did' : ''}</div>
      ${list.length ? `<div class="chips" style="margin:10px 0">${list.map(x => `<button class="chip ${v.done.includes(x) ? 'on' : ''}" data-a="check" data-v="${x}">${x}</button>`).join('')}</div>` : '<p class="muted">Junk jobs: just the address and times.</p>'}
      ${PLACES[v.site].type === 'snow' ? `<div class="muted">Salt used</div><div class="chips" style="margin:6px 0 10px">${SALT.map(x => `<button class="chip ${v.salt === x ? 'on' : ''}" data-a="salt" data-v="${x}">${x}</button>`).join('')}</div>
        ${(v.photos || []).map(at => photoHtml(v, at)).join('')}
        <button class="big ghost sm" style="margin-bottom:8px" data-a="photo">📷 Take a photo</button>` : ''}
      <button class="big sm" data-a="sitedone">Done here</button></div>`;
  }
  if (['snow', 'landscape', 'junk'].includes(type))
    return `<div class="card"><h3>You're at ${esc(PLACES[place].name)}</h3><button class="big sm" data-a="sitearrive">Start this site</button></div>`;
  return '';
}

function photoHtml(v, at) {
  return `<div class="photo"><span>${esc(PLACES[v.site].short)} · ${fmt(at)} · ${weatherAt(at)} · ${person(v.who).name}</span></div>`;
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
  const tabs = `<div class="tabs"><button class="${ui.tab !== 'storm' ? 'on' : ''}" data-a="tab" data-v="board">Today</button><button class="${ui.tab === 'storm' ? 'on' : ''}" data-a="tab" data-v="storm">Storm report</button></div>`;
  return `<div class="office" style="width:100%">
    <div class="ohead">${fellow(ui.tab === 'storm' ? 'envelope-list' : 'computer')}<div><span class="brand">JWG Crew · Office</span><div class="muted">Today · ${fmt(st.now)}</div>${tabs}</div></div>
    ${ui.tab === 'storm' ? stormTab() : boardTab()}</div>`;
}

function boardTab() {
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
      <div class="acts">${f.acts.map(([l, a, cls]) => `<button class="${cls || ''}" data-a="${a.split(':')[0]}" data-v="${a.slice(a.indexOf(':') + 1)}">${esc(l)}</button>`).join('')}</div></div>`).join('') : `<div class="empty allgood">${fellow('sticker', 'mini')}Nothing needs a look. All good.</div>`;
  const rows = days.filter(x => x.d).map(({ p, d }) => `<tr><td><b>${p.name}</b></td><td>${fmt(d.s.inAt)}</td><td>${d.s.lunchMin ? d.s.lunchMin + 'm' : 'paid'}</td>
      <td>${d.s.outAt != null ? fmt(d.s.outAt) : '—'}</td><td>${d.tid ? `${d.tid} ${d.back != null ? fmt(d.back) : '—'}` : d.crew ? 'shop day' : '—'}</td>
      <td><b>${d.paid != null ? dur(d.paid) : 'on clock'}</b>${d.suggested ? '<br><span class="pill p-org">truck time</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nobody has clocked in yet.</td></tr>';
  const truckCrews = st.crews.filter(c => c.truck && truckDay(c).items.length);
  const yard = truckCrews.length ? truckCrews.map(c => `<div style="margin-bottom:10px"><b>${esc(crewLabel(c))}</b> ${st.dayOk[c.id] ? '<span class="pill p-ok">Lead checked ✓</span>' : '<span class="pill p-g">Lead hasn\'t checked</span>'}
      ${truckDay(c).items.map(i => `<div class="row"><span>${esc(i.text)}</span><b>${fmt(i.at)}${i.kind === 'site' ? `–${i.until != null ? fmt(i.until) : 'now'}` : ''}</b></div>`).join('')}
      <div class="muted">On sites ${dur(truckDay(c).onSite)} · Driving ${dur(truckDay(c).drive)}</div></div>`).join('') : '<div class="empty">Every truck is still parked at the shop.</div>';
  const visits = st.visits.length ? st.visits.map(v => `<div class="row"><span><b>${person(v.who).name}</b> · ${esc(PLACES[v.site].short)}<br><span class="muted">${v.done.join(', ') || (CHECKLIST[PLACES[v.site].type].length ? 'nothing ticked' : 'junk job')}</span></span><b>${fmt(v.arrive)}–${v.depart != null ? fmt(v.depart) : 'now'}${v.auto ? '<br><span class="pill p-g">left without tapping</span>' : ''}</b></div>`).join('') : '<div class="empty">No site visits yet.</div>';

  return `
    <h2 style="margin-top:8px">Barb's board</h2>
    <p class="muted">Live from everyone's taps, the trucks on Geotab and (later) the key-board camera. Nothing changes pay until you approve it.</p>
    <div class="grid">
      <section><h3>Right now</h3><table><tr><th>Name</th><th>Status</th><th>Where</th><th>Crew</th></tr>${live}</table></section>
      <section><h3>Needs a look ${flags.length ? `<span class="pill p-org">${flags.length}</span>` : ''}</h3>${flagHtml}</section>
      <section><h3>Today's hours</h3><table><tr><th>Name</th><th>In</th><th>Break</th><th>Out</th><th>Truck back</th><th>Paid</th></tr>${rows}</table>
        <p class="muted">Paid time uses when the truck got back in the yard if the phone clock-out is more than ${TOLERANCE_MIN} min later.</p></section>
      <section><h3>Each truck's day (Geotab)</h3>${yard}<h3 style="margin-top:14px">Site taps</h3>${visits}</section>
    </div>`;
}

// ---------- storm report: one email per customer, built from the night's records ----------
function snowRecords() {
  const recs = [];
  for (const x of st.stops) {
    if (PLACES[x.place].type !== 'snow') continue;
    const c = st.crews.find(c => c.truck === x.truck && c.start <= x.arrive && (c.end == null || c.end >= x.arrive));
    const crew = c ? [c.lead, ...Object.keys(c.members).filter(m => c.members[m] !== 'no')] : [];
    const vs = st.visits.filter(v => v.site === x.place && crew.includes(v.who) && v.arrive <= (x.depart ?? st.now) && (v.depart ?? st.now) >= x.arrive);
    recs.push({ site: x.place, truck: x.truck, arrive: x.arrive, depart: x.depart, crew, vs });
  }
  for (const v of st.visits) if (PLACES[v.site].type === 'snow' && !recs.some(r => r.vs.includes(v)))
    recs.push({ site: v.site, truck: null, arrive: v.arrive, depart: v.depart, crew: [v.who], vs: [v] });
  return recs.map(r => ({ ...r,
    done: [...new Set(r.vs.flatMap(v => v.done))],
    salt: (r.vs.find(v => v.salt) || {}).salt,
    photos: r.vs.flatMap(v => (v.photos || []).map(at => ({ v, at }))),
  })).sort((a, b) => a.arrive - b.arrive);
}

function customerReport(key) {
  const cu = CUSTOMERS[key];
  const sites = Object.keys(PLACES).filter(k => PLACES[k].customer === key);
  const recs = snowRecords().filter(r => PLACES[r.site].customer === key);
  const missed = sites.filter(k => !recs.some(r => r.site === k));
  const link = `https://jwgcrew.app/proof/${key}-storm-dec18`;
  const lines = recs.map(r => `${PLACES[r.site].name}: ${fmt(r.arrive)} to ${r.depart != null ? fmt(r.depart) : 'still there'}
  Crew: ${r.crew.map(m => person(m).name).join(', ')}${r.truck ? ` (${truck(r.truck).name})` : ''}
  Done: ${r.done.join(', ') || 'not recorded'}${r.salt ? ` · Salt: ${r.salt}` : ''}
  Weather: ${weatherAt(r.arrive)}`);
  const body = `Hi ${cu.hi},

Here's what we did at your properties during last night's snow:

${lines.join('\n\n') || '(no visits recorded yet)'}${missed.length ? `\n\nNot done yet: ${missed.map(k => PLACES[k].name).join(', ')}. We'll be back and send an update.` : ''}

Photos with times: ${link}

Thanks,
Barb
Jeff White Group`;
  const subject = `Snow service report: ${recs.length} visit${recs.length === 1 ? '' : 's'}`;
  return { cu, recs, missed, body, subject };
}

function stormTab() {
  const keys = Object.keys(CUSTOMERS);
  if (ui.proof) {
    const r = customerReport(ui.proof);
    return `<h2 style="margin-top:8px">Proof page: ${esc(r.cu.name)}</h2>
      <p class="muted">What the customer sees when they tap the photo link in the email. Private link, kept 5+ years.</p>
      ${r.recs.map(x => `<section style="margin-bottom:14px"><h3>${esc(PLACES[x.site].name)}</h3>
        <div class="muted">${fmt(x.arrive)}–${x.depart != null ? fmt(x.depart) : 'now'} · ${x.crew.map(m => person(m).name).join(', ')} · ${esc(x.done.join(', ') || '—')}${x.salt ? ` · salt ${x.salt}` : ''} · ${weatherAt(x.arrive)}</div>
        <div class="pgrid">${x.photos.map(p => photoHtml(p.v, p.at)).join('') || '<div class="empty">No photos taken.</div>'}</div></section>`).join('') || '<div class="empty">No visits yet.</div>'}
      <button class="small" data-a="proof" data-v="">← Back to storm report</button>`;
  }
  return `<h2 style="margin-top:8px">Storm report</h2>
    <p class="muted">Built on its own from the trucks (Geotab), the crew's checklist taps, salt, photos and the weather. Sites are grouped by customer, so each one gets one email. Check it, then open it in your email.</p>
    ${keys.map(k => {
      const r = customerReport(k);
      return `<section style="margin-top:16px" class="cust">${fellow(r.missed.length ? 'envelope-run' : 'envelope-wave', 'mini')}<div class="row" style="border:0"><h3 style="margin:0">${esc(r.cu.name)}</h3><span class="muted">${esc(r.cu.email)}</span></div>
        ${r.recs.map(x => `<div class="row"><span><b>${esc(PLACES[x.site].short)}</b> · ${x.crew.map(m => person(m).name).join(', ')}<br><span class="muted">${esc(x.done.join(', ') || 'nothing ticked')}${x.salt ? ` · salt ${x.salt}` : ''} · ${x.photos.length} photo${x.photos.length === 1 ? '' : 's'} · ${weatherAt(x.arrive)}</span></span><b>${fmt(x.arrive)}–${x.depart != null ? fmt(x.depart) : 'now'}</b></div>`).join('')}
        ${r.missed.map(k2 => `<div class="row"><span><b>${esc(PLACES[k2].short)}</b></span><span class="pill p-org">Not done yet</span></div>`).join('')}
        <details style="margin-top:8px"><summary class="muted" style="cursor:pointer">See the email</summary><pre class="mail">${esc(`To: ${r.cu.email}\nSubject: ${r.subject}\n\n${r.body}`)}</pre></details>
        <div class="acts" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
          <a class="small go" href="mailto:${r.cu.email}?subject=${encodeURIComponent(r.subject)}&body=${encodeURIComponent(r.body)}" target="_blank" rel="noopener">Open in email</a>
          <button class="small" data-a="proof" data-v="${k}">See proof page</button></div></section>`;
    }).join('')}`;
}

// ---------- actions ----------
const act = {
  view(v) { st.viewer = v; ui = { screen: 'home', tab: ui.tab }; },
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
  salt(v) { const x = st.visits.find(x => x.who === st.viewer && x.depart == null); x.salt = x.salt === v ? null : v; },
  photo() { const x = st.visits.find(x => x.who === st.viewer && x.depart == null); (x.photos = x.photos || []).push(st.now); },
  dayok() { const c = lastCrewOf(st.viewer); st.dayOk[c.id] = true; },
  tab(v) { ui.tab = v; ui.proof = null; },
  proof(v) { ui.proof = v || null; },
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

// snow.js loads after this file, so draw once both are in
window.addEventListener("DOMContentLoaded", render);
