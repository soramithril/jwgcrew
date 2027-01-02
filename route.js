// JWG Crew: directions worked out on the phone itself.
// Nothing here ever sends a position anywhere. The only network request is one
// fetch of roads.json (the Barrie road graph built by tools/build-roads.mjs).
//
//   JWGRoute.load()                 -> Promise, fetches roads.json once (lazy)
//   JWGRoute.route([lat,lng],[lat,lng])
//        -> { line: [[lng,lat],...], metres, minutes, fromOff, toOff } or null
//           (null = roads not loaded yet, a point is too far from any road, or no way through)
//   JWGRoute.times([lat,lng],[[lat,lng],...]) -> minutes to drive to each one (null = no way), all in one search
//   JWGRoute.ready                  -> true once load() has finished
//
// Road data (c) OpenStreetMap contributors, ODbL.
(function (root) {
  'use strict';

  var M_PER_DEG = 111195;      // metres in one degree of latitude
  var CELL = 250;              // size of a snap-grid square, metres
  var MAX_SNAP = 1500;         // a point further than this from any road gets no route
  // Real driving is slower than the posted limit (stops, lights, turns).
  // One factor per road class, same order as "classes" in roads.json.
  var FACTOR = [0.95, 0.9, 0.8, 0.78, 0.75, 0.72, 0.7, 0.8, 0.8, 0.75, 0.75, 0.75];
  var TURN_SECONDS = 4;        // added each time the route moves onto another road piece
  var NO_SNAP = { 0: 1, 7: 1 }; // never snap a truck or a site onto the highway or its ramps

  var G = null;        // the loaded graph
  var loading = null;
  var base = '';
  try {
    var cs = root.document && root.document.currentScript;
    if (cs && cs.src) base = cs.src.replace(/[^\/]*$/, '');
  } catch (e) { /* keep the page-relative path */ }

  function init(d) {
    var N = d.n.length / 2, E = d.e.length / 3, i, k;
    var kx = (M_PER_DEG / d.scale) * Math.cos(((d.lat0 + 8000) / d.scale) * Math.PI / 180);
    var ky = M_PER_DEG / d.scale;
    // every road piece as a run of points in metres: from node a, bends, to node b
    var total = 0;
    for (i = 0; i < E; i++) total += d.g[i].length / 2 + 2;
    var px = new Float64Array(total), py = new Float64Array(total);
    var pStart = new Int32Array(E + 1);
    var ea = new Int32Array(E), eb = new Int32Array(E);
    var eLen = new Float64Array(E), eSec = new Float64Array(E);
    var eOne = new Uint8Array(E), eCls = new Uint8Array(E);
    var vmax = 1, p = 0;
    for (i = 0; i < E; i++) {
      var a = d.e[i * 3], b = d.e[i * 3 + 1], f = d.e[i * 3 + 2];
      ea[i] = a; eb[i] = b; eOne[i] = (f >> 4) & 1; eCls[i] = f & 15;
      pStart[i] = p;
      var x = d.n[a * 2], y = d.n[a * 2 + 1], gg = d.g[i];
      px[p] = x * kx; py[p] = y * ky; p++;
      for (k = 0; k < gg.length; k += 2) { x += gg[k]; y += gg[k + 1]; px[p] = x * kx; py[p] = y * ky; p++; }
      px[p] = d.n[b * 2] * kx; py[p] = d.n[b * 2 + 1] * ky; p++;
      var len = 0;
      for (k = pStart[i] + 1; k < p; k++) len += Math.hypot(px[k] - px[k - 1], py[k] - py[k - 1]);
      var ms = ((f >> 5) / 3.6) * FACTOR[eCls[i]];
      if (ms > vmax) vmax = ms;
      eLen[i] = len; eSec[i] = len / ms;
    }
    pStart[E] = p;
    // what leaves each junction: arc = piece*2 + (0 driving a->b, 1 driving b->a)
    var deg = new Int32Array(N + 1);
    for (i = 0; i < E; i++) { deg[ea[i]]++; if (!eOne[i]) deg[eb[i]]++; }
    var first = new Int32Array(N + 1);
    for (i = 0; i < N; i++) first[i + 1] = first[i] + deg[i];
    var fill = first.slice(0, N), arcs = new Int32Array(first[N]);
    for (i = 0; i < E; i++) { arcs[fill[ea[i]]++] = i * 2; if (!eOne[i]) arcs[fill[eb[i]]++] = i * 2 + 1; }
    // grid of squares, each listing the road pieces that pass through it
    var grid = new Map();
    for (i = 0; i < E; i++) {
      if (NO_SNAP[eCls[i]]) continue;
      for (k = pStart[i] + 1; k < pStart[i + 1]; k++) {
        var x0 = Math.floor(Math.min(px[k], px[k - 1]) / CELL), x1 = Math.floor(Math.max(px[k], px[k - 1]) / CELL);
        var y0 = Math.floor(Math.min(py[k], py[k - 1]) / CELL), y1 = Math.floor(Math.max(py[k], py[k - 1]) / CELL);
        for (var cx = x0; cx <= x1; cx++) for (var cy = y0; cy <= y1; cy++) {
          var key = cx * 100000 + cy, cell = grid.get(key);
          if (!cell) grid.set(key, (cell = []));
          if (cell[cell.length - 1] !== i) cell.push(i);
        }
      }
    }
    var nx = new Float64Array(N), ny = new Float64Array(N);
    for (i = 0; i < N; i++) { nx[i] = d.n[i * 2] * kx; ny[i] = d.n[i * 2 + 1] * ky; }
    G = { N: N, E: E, kx: kx, ky: ky, lat0: d.lat0, lng0: d.lng0, scale: d.scale,
      px: px, py: py, pStart: pStart, ea: ea, eb: eb, eLen: eLen, eSec: eSec, eOne: eOne,
      first: first, arcs: arcs, grid: grid, nx: nx, ny: ny, vmax: vmax,
      // search scratch, reused on every call
      gs: new Float64Array(N + 1), prev: new Int32Array(N + 1), stamp: new Int32Array(N + 1), run: 0 };
    api.ready = true;
  }

  function toXY(ll) {
    return [(ll[1] * G.scale - G.lng0) * G.kx, (ll[0] * G.scale - G.lat0) * G.ky];
  }
  function toLngLat(x, y) {
    return [Math.round(x / G.kx + G.lng0) / G.scale, Math.round(y / G.ky + G.lat0) / G.scale];
  }

  // nearest spot on any road: { e, seg (index of the point before it), x, y, along, off }
  function snap(x, y) {
    var best = null, bd = Infinity, cx0 = Math.floor(x / CELL), cy0 = Math.floor(y / CELL);
    var seen = {}, maxRing = Math.ceil(MAX_SNAP / CELL) + 1;
    for (var r = 0; r <= maxRing; r++) {
      if (bd <= (r - 1) * CELL) break; // nothing in a further ring can be closer
      for (var cx = cx0 - r; cx <= cx0 + r; cx++) for (var cy = cy0 - r; cy <= cy0 + r; cy++) {
        if (Math.max(Math.abs(cx - cx0), Math.abs(cy - cy0)) !== r) continue;
        var cell = G.grid.get(cx * 100000 + cy);
        if (!cell) continue;
        for (var c = 0; c < cell.length; c++) {
          var e = cell[c];
          if (seen[e]) continue;
          seen[e] = 1;
          var along = 0;
          for (var k = G.pStart[e] + 1; k < G.pStart[e + 1]; k++) {
            var ax = G.px[k - 1], ay = G.py[k - 1], dx = G.px[k] - ax, dy = G.py[k] - ay;
            var L2 = dx * dx + dy * dy, t = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
            if (t < 0) t = 0; else if (t > 1) t = 1;
            var qx = ax + t * dx, qy = ay + t * dy, dd = Math.hypot(x - qx, y - qy), L = Math.sqrt(L2);
            if (dd < bd) { bd = dd; best = { e: e, seg: k - 1, x: qx, y: qy, along: along + t * L, off: dd }; }
            along += L;
          }
        }
      }
    }
    return best && bd <= MAX_SNAP ? best : null;
  }

  // small binary heap of (cost, junction), cheapest first
  function Heap() { this.k = []; this.v = []; }
  Heap.prototype.push = function (key, val) {
    var k = this.k, v = this.v, i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  };
  Heap.prototype.pop = function () {
    var k = this.k, v = this.v, top = v[0], key = k.pop(), val = v.pop(), n = k.length;
    if (n > 0) {
      var i = 0;
      for (;;) {
        var c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = key; v[i] = val;
    }
    return top;
  };

  function pushPts(line, e, from, to, back) { // points from..to of piece e; back = counting down
    var s = G.pStart[e], k;
    if (!back) for (k = from; k <= to; k++) line.push(toLngLat(G.px[s + k], G.py[s + k]));
    else for (k = from; k >= to; k--) line.push(toLngLat(G.px[s + k], G.py[s + k]));
  }

  function route(from, to) {
    if (!G || !from || !to) return null;
    var f = toXY(from), t = toXY(to);
    var S = snap(f[0], f[1]), T = snap(t[0], t[1]);
    if (!S || !T) return null;
    var N = G.N, TARGET = N, gs = G.gs, prev = G.prev, stamp = G.stamp, run = ++G.run;
    var sE = S.e, tE = T.e, sLast = G.pStart[sE + 1] - G.pStart[sE] - 1, tLast = G.pStart[tE + 1] - G.pStart[tE] - 1;
    var sRate = G.eSec[sE] / (G.eLen[sE] || 1), tRate = G.eSec[tE] / (G.eLen[tE] || 1);
    var heap = new Heap();
    function h(u) { return Math.hypot(G.nx[u] - T.x, G.ny[u] - T.y) / G.vmax; }
    function relax(u, cost, how) {
      if (stamp[u] === run && gs[u] <= cost) return;
      stamp[u] = run; gs[u] = cost; prev[u] = how;
      heap.push(cost + (u === TARGET ? 0 : h(u)), u);
    }
    // prev codes: >=0 arrived along that arc, -1 start via node b, -2 start via node a,
    // for TARGET: -3 straight along the same piece, -4 came in from node a, -5 from node b
    if (sE === tE) {
      if (T.along >= S.along) relax(TARGET, (T.along - S.along) * sRate, -3);
      else if (!G.eOne[sE]) relax(TARGET, (S.along - T.along) * sRate, -3);
    }
    relax(G.eb[sE], (G.eLen[sE] - S.along) * sRate, -1);
    if (!G.eOne[sE]) relax(G.ea[sE], S.along * sRate, -2);
    var found = false;
    while (heap.k.length) {
      var key = heap.k[0], u = heap.pop();
      if (u === TARGET) { found = true; break; }
      if (key > gs[u] + h(u) + 1e-9) continue; // an older, worse entry
      var gu = gs[u];
      if (u === G.ea[tE]) relax(TARGET, gu + T.along * tRate, -4);
      if (u === G.eb[tE] && !G.eOne[tE]) relax(TARGET, gu + (G.eLen[tE] - T.along) * tRate, -5);
      for (var i = G.first[u]; i < G.first[u + 1]; i++) {
        var arc = G.arcs[i], e = arc >> 1;
        relax(arc & 1 ? G.ea[e] : G.eb[e], gu + G.eSec[e] + TURN_SECONDS, arc);
      }
    }
    if (!found) return null;

    // walk back from the target to list the pieces driven
    var chain = [], how = prev[TARGET], node = -1, startHow;
    if (how === -3) startHow = -3;
    else {
      node = how === -4 ? G.ea[tE] : G.eb[tE];
      while (prev[node] >= 0) { var a2 = prev[node]; chain.push(a2); node = a2 & 1 ? G.eb[a2 >> 1] : G.ea[a2 >> 1]; }
      startHow = prev[node];
      chain.reverse();
    }
    var line = [toLngLat(S.x, S.y)], metres = 0, sSeg = S.seg - G.pStart[sE], tSeg = T.seg - G.pStart[tE];
    if (startHow === -3) {
      if (T.along >= S.along) pushPts(line, sE, sSeg + 1, tSeg, false);
      else pushPts(line, sE, sSeg, tSeg + 1, true);
      metres = Math.abs(T.along - S.along);
    } else {
      if (startHow === -1) { pushPts(line, sE, sSeg + 1, sLast, false); metres += G.eLen[sE] - S.along; }
      else { pushPts(line, sE, sSeg, 0, true); metres += S.along; }
      for (var c = 0; c < chain.length; c++) {
        var ee = chain[c] >> 1, last = G.pStart[ee + 1] - G.pStart[ee] - 1;
        if (chain[c] & 1) pushPts(line, ee, last - 1, 0, true); else pushPts(line, ee, 1, last, false);
        metres += G.eLen[ee];
      }
      if (how === -4) { pushPts(line, tE, 1, tSeg, false); metres += T.along; }
      else { pushPts(line, tE, tLast - 1, tSeg + 1, true); metres += G.eLen[tE] - T.along; }
    }
    line.push(toLngLat(T.x, T.y));
    // drop points that repeat the one before
    var clean = [line[0]];
    for (var q = 1; q < line.length; q++) {
      var w = clean[clean.length - 1];
      if (line[q][0] !== w[0] || line[q][1] !== w[1]) clean.push(line[q]);
    }
    if (clean.length === 1) clean.push(clean[0].slice());
    return { line: clean, metres: Math.round(metres), minutes: Math.round(gs[TARGET] / 6) / 10,
      fromOff: Math.round(S.off), toOff: Math.round(T.off) };
  }

  // Minutes from one spot to each of many, in one search: what the recommended order of sites is worked out from.
  function times(from, tos) {
    if (!G) return null;
    var f = toXY(from), S = snap(f[0], f[1]);
    var out = tos.map(function () { return null; });
    if (!S) return out;
    var ends = tos.map(function (p) { var t = toXY(p); return snap(t[0], t[1]); });
    var gs = G.gs, stamp = G.stamp, run = ++G.run, heap = new Heap(), sE = S.e, sRate = G.eSec[sE] / (G.eLen[sE] || 1);
    var need = {}, open = 0;
    ends.forEach(function (T) { if (T) [G.ea[T.e], G.eb[T.e]].forEach(function (u) { if (!need[u]) { need[u] = 1; open++; } }); });
    function relax(u, cost) { if (stamp[u] === run && gs[u] <= cost) return; stamp[u] = run; gs[u] = cost; heap.push(cost, u); }
    relax(G.eb[sE], (G.eLen[sE] - S.along) * sRate);
    if (!G.eOne[sE]) relax(G.ea[sE], S.along * sRate);
    while (heap.k.length && open) {
      var key = heap.k[0], u = heap.pop();
      if (key > gs[u]) continue; // an older, worse entry
      if (need[u]) { need[u] = 0; open--; }
      for (var i = G.first[u]; i < G.first[u + 1]; i++) {
        var arc = G.arcs[i], e = arc >> 1;
        relax(arc & 1 ? G.ea[e] : G.eb[e], key + G.eSec[e] + TURN_SECONDS);
      }
    }
    ends.forEach(function (T, n) {
      if (!T) return;
      var e = T.e, rate = G.eSec[e] / (G.eLen[e] || 1), best = Infinity, a = G.ea[e], b = G.eb[e];
      if (e === sE && (T.along >= S.along || !G.eOne[e])) best = Math.abs(T.along - S.along) * rate;
      if (stamp[a] === run) best = Math.min(best, gs[a] + T.along * rate);
      if (stamp[b] === run && !G.eOne[e]) best = Math.min(best, gs[b] + (G.eLen[e] - T.along) * rate);
      if (best < Infinity) out[n] = best / 60;
    });
    return out;
  }

  var api = {
    ready: false,
    load: function () {
      if (G) return Promise.resolve(api);
      if (!loading) {
        loading = root.fetch(base + 'roads.json')
          .then(function (r) { if (!r.ok) throw new Error('roads.json ' + r.status); return r.json(); })
          .then(function (d) { init(d); return api; })
          .catch(function (err) { loading = null; throw err; }); // a later call may try again
      }
      return loading;
    },
    route: route,
    times: times,
    _init: init // for tests: hand the parsed roads.json in directly
  };
  root.JWGRoute = api;
})(typeof window !== 'undefined' ? window : globalThis);
