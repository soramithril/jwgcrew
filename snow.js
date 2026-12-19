// Snow site list: ticks itself off from Geotab.
// Replays two real nights from jwg_snow_visits: a plow storm (Mar 14–15, 2026, plus 3 made-up stops to show the rules)
// and a salt run (Dec 17–18, 2026). Salt stops are so short that a drive-past can look like salting, so salters may tap.
// Rules come from 49 past storms (3,539 site stops): plow stops under 3½ min are rare (5%), half take 11–14 min,
// 9 in 10 are done in 35 min, about 1 in 70 runs past an hour. Salt stops are quick (half under 4½ min).

const SNOW_RULES = {
  plowTick: 3,     // a plow or tractor stopped at a site this long = done
  saltTick: 1,     // salting is a quick drive-through
  longAtSite: 60,  // at one site this long: a quiet "big job or stuck?" note
  stillOffList: 30 // not moving this long away from any site: "check on" note (coffee and bathroom stops are shorter)
};

const SNOW_GROUPS = [
  ['E', 'Downtown & East End', '#00732e'], ['N', 'North End', '#2563eb'], ['W', 'West End', '#9333ea'],
  ['A', 'Essa & Ardagh', '#db2777'], ['SB', 'South End · Bayview side', '#ea580c'], ['SV', 'South End · Veterans side', '#0891b2'],
];
// The shop (E-1) is left off: the trucks park there, so a stop there means nothing.
const SNOW_SITES = {
  A: ['Mandarin', 'One Plant', 'OSPCA', 'West Wing'],
  E: [null, 'Duckworth', 'Grace Church', '67 Strabane Ave', '134 Napier', '104 Codrington Street', '65–75 Collier Street', '4 / 10 Checkley Street'],
  N: ['Tim Hortons (Bayfield)', 'Fat Burger', 'Bell Farm Plaza', 'Gildas Club', 'Hospice Simcoe'],
  SB: ['Centre Town Sports', '680/690 Bayview / 131 Saunders', '160 / 166 Saunders Road', '660 Bayview Dr', '120/122 Saunders Road', '25 Saunders Rd', '647 Welham Road', 'Macs', '353 Saunders Road', 'Scotia Bank', "Gibby G's"],
  SV: ['Big Als', 'RBC Starbucks', 'End of Roll', 'Retro', 'King St / Firehall', 'Tatham', 'Hassey Head Office', 'Vetcap', 'AK / Funvilla', 'Telus'],
  W: ['Wellington Plaza', 'Surplus Furniture', '25-33 Lorena St'],
};
const SNOW_SIDEWALK = ['Kubota B', 'Skid steer', 'Sidewalk truck'];

// [machine, site code, arrive, minutes] straight from Geotab for that night
const SNOW_NIGHTS = {
  plow: { label: 'Plow storm · night of Mar 14', short: 'Plow storm, Mar 14', kind: 'plow', start: '21:50', end: '07:30', first: '01:30',
    data: `Kubota B,SV-6,22:01,13.1|Chevy plow,E-4,23:03,8.1|Tractor 1,SV-8,23:15,34.4|Chevy plow,E-2,23:18,37.5|Silverado plow,SB-6,23:29,21.5|Kubota B,SV-7,23:47,10.2|Tractor 1,SV-2,23:55,83.2|Chevy plow,N-4,23:58,9.6|Loader,E-2,00:05,9.2|Tractor 5,W-1,00:12,20.1|Chevy plow,N-2,00:17,23.9|Silverado plow,SB-4,00:25,12.3|Skid steer,SV-5,00:34,4.2|Loader,E-3,00:35,5.3|Tractor 2,N-4,00:36,14.4|Silverado plow,SB-1,00:37,15.4|Kubota B,SV-5,00:37,7.4|Chevy plow,N-1,00:43,13.8|Loader,N-1,00:49,7.3|Chevy plow,E-7,01:00,3.2|Chevy plow,E-8,01:06,17.9|Tractor 5,W-2,01:16,20.2|Tractor 2,N-2,01:17,17.5|Tractor 1,SV-4,01:19,17.2|Loader,SB-2,01:21,3.9|Skid steer,SB-2,01:23,23.3|Chevy plow,W-2,01:26,13.5|Tractor 1,SV-3,01:36,4.7|Silverado plow,SB-2,01:38,7.9|Kubota B,SV-2,01:43,8.4|Tractor 2,N-1,01:43,14.2|Skid steer,SB-3,01:46,12.3|Silverado plow,SB-7,01:59,4.3|Chevy plow,SB-11,02:04,11.3|Tractor 2,E-8,02:05,22.3|Skid steer,SB-2,02:08,9.4|Kubota B,SB-2,02:11,15.8|Kubota B,SB-5,02:15,13.1|Chevy plow,SB-10,02:17,14.6|Skid steer,SB-5,02:24,10.8|Tractor 3,SB-6,02:26,10.4|Silverado plow,SB-3,02:28,4.3|Silverado plow,SB-2,02:33,19.6|Kubota B,SB-8,02:49,11.9|Skid steer,SB-8,02:51,10.8|Tractor 5,SV-1,02:52,9.5|Tractor 2,A-4,03:06,8.8|Silverado plow,SV-8,03:14,13.3|Tractor 2,A-3,03:18,19.2|Tractor 5,SB-9,03:26,18.2|Chevy plow,A-4,03:34,14.6|Tractor 5,SB-7,03:49,4.1|Chevy plow,SV-7,04:09,19.4|Tractor 1,SV-7,04:12,17.8|Tractor 3,SB-5,04:13,13.5|Tractor 5,SB-3,04:22,4.7|Tractor 5,SB-4,04:30,5.3|Tractor 3,SB-2,04:35,30.1|Chevy plow,SV-3,04:45,6.9|Chevy plow,SV-4,05:06,9.7|Silverado plow,SV-4,05:08,4.8|Silverado plow,SB-8,05:25,4.6|Chevy plow,SV-2,05:36,9.1|Sidewalk truck,SV-1,07:08,4.9`,
    // made up, to show the rules working
    fake: [
      { who: 'Tractor 2', where: 'Tim Hortons, Bayfield St (coffee)', at: '23:40', min: 12 },
      { who: 'Tractor 3', where: 'Essa Rd near the 400', at: '00:40', min: 48 },
      { who: 'Skid steer', site: 'SV-10', at: '03:00', min: 0.6 },
    ] },
  salt: { label: 'Salt run · night of Dec 17', short: 'Salt run, Dec 17 (this week)', kind: 'salt', start: '00:00', end: '08:50', first: '02:30',
    data: `Flatbed 3500,N-3,00:41,1.7|Hino 2019,W-1,00:42,0.0|Hino 2019,W-2,00:44,0.0|Flatbed 3500,E-2,00:48,8.2|Hino 2019,W-3,00:53,0.3|Flatbed 3500,E-3,00:58,0.0|Flatbed 3500,E-4,00:59,1.8|Hino 2019,A-4,00:59,1.4|Flatbed 3500,E-5,01:02,1.7|Hino 2019,SV-8,01:06,2.3|Flatbed 3500,N-5,01:10,0.2|Hino 2019,SV-4,01:11,3.1|Hino 2019,SV-3,01:12,5.1|Hino 2019,SV-2,01:12,4.3|Flatbed 3500,N-4,01:15,2.8|Flatbed 3500,N-3,01:21,0.1|Hino 2019,SV-2,01:35,0.0|Sidewalk truck,N-1,01:38,8.2|Sidewalk truck,N-2,01:48,8.6|Silverado 2500,E-8,01:50,6.0|Hino 2019,W-1,01:53,0.0|Flatbed 3500,N-2,01:57,4.5|Hino 2019,A-2,01:59,0.0|Hino 2019,SV-4,02:04,0.1|Hino 2019,SV-5,02:04,0.1|Flatbed 3500,N-1,02:04,3.2|Hino 2019,SV-6,02:04,2.1|Sidewalk truck,N-4,02:05,9.7|Silverado 2500,SV-3,02:06,5.6|Silverado 2500,SV-2,02:06,10.5|Hino 2019,SV-7,02:09,9.7|Flatbed 3500,E-6,02:12,2.4|Flatbed 3500,E-7,02:16,2.5|Sidewalk truck,E-2,02:18,8.2|Flatbed 3500,E-8,02:20,5.3|Hino 2019,SV-10,02:25,3.1|Flatbed 3500,W-1,02:28,4.9|Sidewalk truck,E-4,02:28,4.7|Hino 2019,SV-9,02:34,4.4|Sidewalk truck,E-6,02:35,4.6|Silverado 2500,SV-4,02:42,4.4|Sidewalk truck,E-7,02:42,5.0|Silverado 2500,SV-3,02:46,5.1|Hino 2019,SV-5,02:53,2.1|Sidewalk truck,W-2,02:53,4.4|Hino 2019,SV-6,02:53,0.2|Flatbed 3500,W-1,02:56,0.0|Flatbed 3500,W-2,02:58,4.8|Silverado 2500,SV-7,03:05,14.0|Hino 2019,SV-4,03:08,0.7|Hino 2019,SV-8,03:10,0.0|Hino 2019,A-2,03:13,0.5|Hino 2019,W-2,03:17,0.0|Hino 2019,W-1,03:19,0.0|Flatbed 3500,SB-10,03:20,4.4|Silverado 2500,SV-6,03:20,7.1|Sidewalk truck,A-4,03:21,9.4|Silverado 2500,SV-8,03:31,11.3|Hino 2019,W-1,03:50,0.0|Hino 2019,W-2,03:53,0.0|Flatbed 3500,SB-10,03:55,0.6|Hino 2019,A-2,03:56,0.4|Flatbed 3500,SB-11,03:57,5.9|Silverado 2500,SV-5,04:00,4.0|Hino 2019,SV-4,04:01,0.0|Hino 2019,SV-6,04:02,0.0|Hino 2019,SV-7,04:02,0.0|Hino 2019,SV-1,04:05,7.4|Flatbed 3500,A-1,04:11,0.4|Flatbed 3500,A-2,04:15,0.4|Hino 2019,SB-1,04:16,2.8|Sidewalk truck,SV-9,04:19,9.6|Hino 2019,SB-4,04:21,0.5|Hino 2019,SB-5,04:21,4.1|Hino 2019,SB-3,04:22,0.0|Flatbed 3500,SB-1,04:27,0.1|Flatbed 3500,SB-4,04:27,0.0|Flatbed 3500,SB-3,04:27,1.8|Flatbed 3500,SB-5,04:27,1.0|Silverado 2500,SB-10,04:27,6.7|Hino 2019,SB-6,04:28,1.8|Hino 2019,SB-2,04:33,3.2|Silverado 2500,SB-11,04:35,6.4|Flatbed 3500,SB-7,04:37,2.3|Sidewalk truck,SV-10,04:39,8.7|Hino 2019,SB-3,04:42,0.2|Hino 2019,SB-7,04:44,0.3|Hino 2019,SB-9,04:47,1.3|Flatbed 3500,A-1,04:48,0.1|Flatbed 3500,W-1,04:53,0.2|Hino 2019,SB-8,04:54,1.7|Sidewalk truck,SB-1,04:58,10.4|Hino 2019,SV-2,05:05,0.0|Hino 2019,SV-3,05:05,0.5|Silverado 2500,SB-8,05:07,13.2|Sidewalk truck,SB-4,05:11,3.3|Hino 2019,SV-8,05:14,0.0|Sidewalk truck,SB-3,05:15,9.7|Hino 2019,A-4,05:19,0.0|Silverado 2500,SB-9,05:25,3.6|Sidewalk truck,SB-2,05:31,8.6|Silverado 2500,SB-7,05:33,8.2|Sidewalk truck,SB-5,05:40,8.9|Silverado 2500,SB-5,05:45,3.7|Sidewalk truck,SB-6,05:50,3.4|Sidewalk truck,N-3,06:51,4.1|Sidewalk truck,E-2,07:03,16.9|Sidewalk truck,A-2,07:37,3.9|Sidewalk truck,A-4,07:49,5.6|Sidewalk truck,SB-8,08:04,4.0`, fake: [] },
};
const SNOW_SALTERS = ['Hino 2019', 'Flatbed 3500'];

const snowT = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m + (h < 12 ? 1440 : 0); };
const snowFmt = t => fmt(Math.round(t) % 1440);
for (const n of Object.values(SNOW_NIGHTS)) {
  n.visits = n.data.split('|').map(r => { const [who, code, at, min] = r.split(','); return { who, code, at: snowT(at), min: +min }; })
    .concat(n.fake.filter(f => f.site).map(f => ({ who: f.who, code: f.site, at: snowT(f.at), min: f.min, fake: true })));
  n.off = n.fake.filter(f => !f.site).map(f => ({ ...f, at: snowT(f.at) }));
  n.s = snowT(n.start); n.e = snowT(n.end);
}
const siteName = code => { const [g, s] = code.split('-'); return SNOW_SITES[g][s - 1]; };
let sn = { night: 'plow', t: snowT('01:30'), play: null, left: false, open: null, taps: { plow: {}, salt: {} } };
const night = () => SNOW_NIGHTS[sn.night];

function snowState(T) {
  const N = night(), tick = N.kind === 'salt' ? SNOW_RULES.saltTick : SNOW_RULES.plowTick;
  const sites = {};
  for (const v of N.visits) {
    if (v.at > T) continue;
    const here = Math.min(T, v.at + v.min) - v.at, now = T < v.at + v.min;
    const s = sites[v.code] = sites[v.code] || { visits: [], done: null, now: [] };
    const ticked = here >= tick;
    s.visits.push({ ...v, here, now, ticked });
    if (ticked && (!s.done || v.at < s.done.at)) s.done = v;
    if (now) s.now.push(v);
  }
  // a salter's optional tap counts as done right away
  for (const [code, at] of Object.entries(sn.taps[sn.night])) if (at <= T) {
    const s = sites[code] = sites[code] || { visits: [], done: null, now: [] };
    const tap = { who: 'Salter tapped', code, at, min: 0, tap: true };
    s.visits.push({ ...tap, here: 0, now: false, ticked: true });
    if (!s.done || at < s.done.at) s.done = tap;
  }
  const notes = [];
  for (const [code, s] of Object.entries(sites)) for (const v of s.now)
    if (T - v.at >= SNOW_RULES.longAtSite) notes.push({ tone: 'info', who: v.who, text: `At ${siteName(code)} for ${Math.round(T - v.at)} min. Big job, or stuck?` });
  const ignored = [];
  for (const o of N.off) {
    if (o.at > T) continue;
    const still = Math.min(T, o.at + o.min) - o.at, now = T < o.at + o.min;
    if (still >= SNOW_RULES.stillOffList && now) notes.push({ tone: 'warn', who: o.who, text: `Hasn't moved in ${Math.round(still)} min on ${o.where}. Not a site. Breakdown?` });
    else if (!now) ignored.push(`${o.who} stopped ${o.min} min at ${o.where}${o.min >= SNOW_RULES.stillOffList ? ', then got going (the note went away)' : ', under 30 min so nobody was bothered'}`);
  }
  for (const [code, s] of Object.entries(sites)) for (const v of s.visits)
    if (v.fake && !v.now && !v.ticked) ignored.push(`${v.who} drove through ${siteName(code)} (${Math.round(v.min * 60)} sec), so it wasn't ticked`);
  return { sites, notes, ignored };
}

function snowPhone() {
  const T = sn.t, N = night(), { sites, notes } = snowState(T);
  const all = SNOW_GROUPS.flatMap(([g]) => SNOW_SITES[g].map((n, i) => n && `${g}-${i + 1}`).filter(Boolean));
  const done = all.filter(c => sites[c] && sites[c].done).length;
  const nowCount = all.filter(c => sites[c] && sites[c].now.length).length;
  const allDone = done === all.length;
  const groups = SNOW_GROUPS.map(([g, name, color]) => {
    const codes = SNOW_SITES[g].map((n, i) => n && `${g}-${i + 1}`).filter(Boolean);
    const gd = codes.filter(c => sites[c] && sites[c].done).length;
    const rows = codes.filter(c => !sn.left || !(sites[c] && sites[c].done)).map(c => {
      const s = sites[c], open = sn.open === c;
      let right = '<span class="sn-st sn-no">Not yet</span>', cls = '';
      if (s && s.now.length) { const v = s.now[0]; right = `<span class="sn-st sn-now"><i></i>${esc(v.who)} · ${Math.round(T - v.at)}m</span>`; cls = 'now'; }
      if (s && s.done && !s.now.length) { right = `<span class="sn-st sn-ok">✓ ${snowFmt(s.done.at)}</span>`; cls = 'ok'; }
      if (s && s.done && s.now.length) cls = 'ok now';
      if (s && !s.done && !s.now.length) right = `<span class="sn-st sn-past">Drove past?</span>`;
      const tapBtn = N.kind === 'salt' && !(s && s.done) ? `<span class="sn-tap" data-a="sntap" data-v="${c}">Salted</span>` : '';
      const detail = open ? `<div class="sn-detail">${s ? s.visits.map(v => `<div><b>${esc(v.who)}</b>${SNOW_SIDEWALK.includes(v.who) ? ' <span class="muted">(sidewalks)</span>' : ''} · ${snowFmt(v.at)}${v.tap ? ' · tapped Salted' : v.now ? ', still there' : `–${snowFmt(v.at + v.min)}`}${v.tap ? '' : ' · '}${v.tap ? '' : `${v.here < 1 ? `${Math.round(v.here * 60)} sec` : `${Math.round(v.here)} min`}${v.ticked ? '' : ' <span class="muted">(too short to count)</span>'}`}</div>`).join('') : '<div class="muted">No truck has stopped here yet.</div>'}</div>` : '';
      return `<button class="sn-row ${cls}" data-a="snopen" data-v="${c}"><span class="sn-code" style="background:${color}">${c}</span><span class="sn-name">${esc(siteName(c))}</span>${right}${tapBtn}</button>${detail}`;
    }).join('');
    if (!rows) return '';
    return `<div class="sn-group"><div class="sn-gh"><span style="color:${color}">●</span> ${esc(name)}<span class="muted">${gd} of ${codes.length}</span></div>${rows}</div>`;
  }).join('');
  return `<div class="top"><span class="brand">JWG Snow</span><span>${snowFmt(T)}</span></div>
    <div class="hero sky"><div class="htxt"><div class="kick">${N.label} (replay)</div><h2>${done} of ${all.length} done</h2>
      <div class="sub">${allDone ? 'Every site is done.' : `${nowCount ? `${nowCount} being done right now. ` : ''}${N.kind === 'salt' ? 'Ticks itself. Salters can tap too.' : 'Ticks itself from the trucks.'}`}</div></div>${fellow(allDone ? 'sticker' : N.kind === 'salt' ? 'salt' : 'snowball')}</div>
    <div class="sn-bar"><i style="width:${(done / all.length * 100).toFixed(1)}%"></i></div>
    ${notes.map(n => `<div class="card ${n.tone === 'warn' ? 'warn' : ''} sn-note"><b>${esc(n.who)}</b> ${esc(n.text)}<div class="muted">Only the lead and Barb see this. Nobody has to answer it.</div></div>`).join('')}
    <div class="chips"><button class="chip ${sn.left ? '' : 'on'}" data-a="snleft" data-v="">All sites</button><button class="chip ${sn.left ? 'on' : ''}" data-a="snleft" data-v="1">Left to do (${all.length - done})</button></div>
    ${groups || `<div class="empty allgood">${fellow('sticker', 'mini')}Nothing left. Go home.</div>`}
    <p class="muted" style="text-align:center">Tap a site to see which trucks were there.${N.kind === 'salt' ? ' "Salted" is optional: for the salters who like to tick as they go.' : ''}</p>`;
}

// The replay controls: a strip pinned above the phone so it stays in reach while you scroll the list
function snowCtl() {
  const N = night(), marks = N.kind === 'salt' ? ['00:00', '02:00', '04:00', '06:00', '08:00'] : ['22:00', '00:00', '02:00', '04:00', '06:00'];
  return `<div class="sn-time"><b id="sn-clock">${snowFmt(sn.t)}</b>
      <button class="small go" data-a="snplay">${sn.play ? '❚❚ Pause' : '▶ Play the night'}</button>
      <button class="small" data-a="snjump" data-v="${N.start}">Start</button><button class="small" data-a="snjump" data-v="${N.end}">End</button>
      <span class="sn-nights">${Object.entries(SNOW_NIGHTS).map(([k, n]) => `<button class="chip ${sn.night === k ? 'on' : ''}" data-a="snnight" data-v="${k}">${n.short}</button>`).join('')}</span></div>
    <input type="range" class="sn-range" min="${N.s}" max="${N.e}" step="1" value="${sn.t}" data-snr>
    <div class="sn-marks">${marks.map(m => `<span>${snowFmt(snowT(m))}</span>`).join('')}</div>`;
}
function snowIgnored() {
  const { ignored } = snowState(sn.t);
  return ignored.length ? `<h3>Ignored so far, on purpose</h3><ul class="sn-rules">${ignored.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
}

function snowNotes() {
  if (night().kind === 'salt') return `
    <h3>Salt nights are different</h3>
    <ul class="sn-rules">
      <li><b>Salting is fast.</b> That night the salt trucks were usually at a site for 1–5 min.</li>
      <li><b>Done:</b> a truck at a site for ${SNOW_RULES.saltTick}+ min.</li>
      <li><b>Drove past?</b> Under a minute could be quick salting or just the road. The Hino passed Wellington Plaza 5 times at 0 sec. So those stay grey, not ticked.</li>
      <li><b>Optional "Salted" tap</b> for the salters who want it (Jake and Josh). It ticks the site right away, and the other salter sees it. Neil and Darren don't need to tap. It ticks itself for them.</li>
      <li>Try it: tap <b>Salted</b> on a grey site.</li>
    </ul>
    <p class="muted">All real, from Geotab: Hino 2019, the Flatbed 3500, the Silverado 2500 and the sidewalk truck, Dec 17–18. Nothing made up on this night.</p>`;
  return `
    <h3>How it decides, from 49 of our storms</h3>
    <ul class="sn-rules">
      <li><b>Done:</b> a plow, tractor or sidewalk machine stops at a site for ${SNOW_RULES.plowTick}+ min. 19 in 20 real plow stops are longer than that, so a quick drive-through doesn't count.</li>
      <li><b>Coffee or bathroom:</b> a stop that isn't a site is ignored if it's under ${SNOW_RULES.stillOffList} min.</li>
      <li><b>Maybe broke down:</b> a truck that hasn't moved for ${SNOW_RULES.stillOffList}+ min away from any site sends a quiet note to the lead and Barb. It goes away by itself when the truck moves.</li>
      <li><b>Long job:</b> ${SNOW_RULES.longAtSite}+ min at one site sends a gentle "big job, or stuck?" note. That's about 1 stop in 70. Half our stops take 11–14 min.</li>
      <li><b>No taps.</b> The guys just work and use the radio.</li>
    </ul>
    <p class="muted">The trucks, sites and times are real. The coffee stop, the breakdown on Essa Rd and the drive-through at Telus are made up to show the rules. Machine names are short versions of the Geotab names.</p>
    <p class="muted">Sites still "Not yet" at the end: 6 of them are new this winter (Telus, AK / Funvilla, Hospice Simcoe, Bell Farm Plaza, Mandarin, Lorena St), so last March they weren't on the list yet. 134 Napier, Codrington and One Plant just didn't get a truck stop logged that night.</p>`;
}

function snowStage() {
  return `<div class="sn-wrap"><div class="sn-ctl" id="sn-ctl">${snowCtl()}</div><div class="sn-body">
    <div class="ph"><div class="scr" id="sn-phone">${snowPhone()}</div></div><div class="sn-side">
    <h2>Snow site list</h2>
    <p>Drag the time or press play and watch the sites tick themselves off. Switch nights at the top.</p>
    ${snowNotes()}
    <div id="sn-ign">${snowIgnored()}</div>
    <button class="small" data-a="snback">← Back to the time clock practice</button>
  </div></div></div>`;
}
// Redraw only the moving parts, so dragging the time slider keeps working
function snowPaint() {
  const ph = document.getElementById('sn-phone');
  if (!ph) return render();
  ph.innerHTML = snowPhone();
  document.getElementById('sn-ign').innerHTML = snowIgnored();
  document.getElementById('sn-clock').textContent = snowFmt(sn.t);
  const r = document.querySelector('[data-snr]'); if (document.activeElement !== r) r.value = sn.t;
}

Object.assign(act, {
  snopen(v) { sn.open = sn.open === v ? null : v; },
  snleft(v) { sn.left = !!v; },
  snjump(v) { sn.t = snowT(v); },
  snnight(v) { snowStop(); sn.night = v; sn.t = snowT(night().first); sn.open = null; },
  sntap(v) { sn.taps[sn.night][v] = sn.t; },
  snback() { st.viewer = 'jake'; snowStop(); },
  snplay() {
    const N = night();
    if (sn.play) return snowStop();
    if (sn.t >= N.e) { sn.t = N.s; sn.taps[sn.night] = {}; }
    sn.play = setInterval(() => { sn.t = Math.min(N.e, sn.t + 3); if (sn.t >= N.e) snowStop(); snowPaint(); }, 120);
  },
});
function snowStop() { clearInterval(sn.play); sn.play = null; }
document.addEventListener('input', e => { if (e.target.matches('[data-snr]')) { sn.t = +e.target.value; snowStop(); snowPaint(); } });
