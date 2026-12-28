/* JWG Crew: the living weather scene at the top of the Clock screen.
   Plain browser JS, no dependencies. Everything is drawn with inline SVG and CSS (see scene.css).

   window.JWGScene.html(state)   -> string of markup
       state = { night:boolean, weather:{ kind:'clear'|'cloud'|'snow'|'rain'|'storm', temp:number, snowCm:number, text:string } | null }
   window.JWGScene.loadWeather() -> Promise<weather|null>   real Barrie weather from Open-Meteo, cached 15 minutes in memory
*/
(function (root) {
  'use strict';

  var KINDS = { clear: 1, cloud: 1, snow: 1, rain: 1, storm: 1 };
  var uid = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Small seeded random so the same weather always lays its flakes out the same way.
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function f(n) { return (Math.round(n * 100) / 100).toString(); }

  /* ---------- SVG building blocks ---------- */

  // "Clay" filter: soft drop shadow underneath, a dark inner rim bottom-right, a light inner rim top-left.
  function clay(id, o) {
    var a = o.rim, s = o.blur;
    return '<filter id="' + id + '" x="-50%" y="-50%" width="200%" height="220%" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceAlpha" stdDeviation="' + s + '" result="b"/>' +
      '<feOffset in="b" dx="' + (-a) + '" dy="' + f(-a * 1.3) + '" result="o1"/>' +
      '<feComposite in="SourceAlpha" in2="o1" operator="out" result="m1"/>' +
      '<feFlood flood-color="' + o.shade + '" flood-opacity="' + o.shadeOp + '" result="f1"/>' +
      '<feComposite in="f1" in2="m1" operator="in" result="shadeL"/>' +
      '<feOffset in="b" dx="' + a + '" dy="' + f(a * 1.3) + '" result="o2"/>' +
      '<feComposite in="SourceAlpha" in2="o2" operator="out" result="m2"/>' +
      '<feFlood flood-color="' + (o.light || '#ffffff') + '" flood-opacity="' + o.lightOp + '" result="f2"/>' +
      '<feComposite in="f2" in2="m2" operator="in" result="lightL"/>' +
      '<feGaussianBlur in="SourceAlpha" stdDeviation="' + o.dropBlur + '" result="db"/>' +
      '<feOffset in="db" dx="' + (o.dropX || 0) + '" dy="' + o.dropY + '" result="do"/>' +
      '<feFlood flood-color="' + o.drop + '" flood-opacity="' + o.dropOp + '" result="df"/>' +
      '<feComposite in="df" in2="do" operator="in" result="dropL"/>' +
      '<feMerge><feMergeNode in="dropL"/><feMergeNode in="SourceGraphic"/><feMergeNode in="shadeL"/><feMergeNode in="lightL"/></feMerge>' +
      '</filter>';
  }

  function defs(p, night) {
    return '<defs>' +
      // clouds
      '<linearGradient id="' + p + 'cl" gradientUnits="userSpaceOnUse" x1="-20" y1="-50" x2="20" y2="42">' +
        '<stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#f3f6f5"/><stop offset="1" stop-color="#c6d2cd"/></linearGradient>' +
      '<linearGradient id="' + p + 'cd" gradientUnits="userSpaceOnUse" x1="-20" y1="-50" x2="20" y2="42">' +
        (night
          ? '<stop offset="0" stop-color="#4f8069"/><stop offset="1" stop-color="#244a38"/>'
          : '<stop offset="0" stop-color="#8d9cc4"/><stop offset="1" stop-color="#55648f"/>') +
        '</linearGradient>' +
      '<linearGradient id="' + p + 'cg" gradientUnits="userSpaceOnUse" x1="-20" y1="-50" x2="20" y2="42">' +
        '<stop offset="0" stop-color="#e6eeea"/><stop offset="1" stop-color="#a7bab1"/></linearGradient>' +
      // moon
      '<linearGradient id="' + p + 'mn" gradientUnits="userSpaceOnUse" x1="-40" y1="-40" x2="30" y2="46">' +
        '<stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#eefaf3"/><stop offset="1" stop-color="#a9d2bd"/></linearGradient>' +
      '<radialGradient id="' + p + 'mg" cx="50%" cy="50%" r="50%">' +
        '<stop offset="0" stop-color="#b5f0d0" stop-opacity=".3"/><stop offset=".5" stop-color="#74d3a3" stop-opacity=".14"/><stop offset="1" stop-color="#74d3a3" stop-opacity="0"/></radialGradient>' +
      '<mask id="' + p + 'mm" maskUnits="userSpaceOnUse" x="-60" y="-60" width="120" height="120">' +
        '<circle r="46" fill="#fff"/><circle cx="21" cy="-17" r="40" fill="#000"/></mask>' +
      // sun
      '<radialGradient id="' + p + 'sn" cx="36%" cy="32%" r="75%">' +
        '<stop offset="0" stop-color="#fffbe0"/><stop offset=".45" stop-color="#ffd865"/><stop offset="1" stop-color="#f6962c"/></radialGradient>' +
      '<radialGradient id="' + p + 'sg" cx="50%" cy="50%" r="50%">' +
        '<stop offset="0" stop-color="#fff3b8" stop-opacity=".75"/><stop offset=".5" stop-color="#ffe9a3" stop-opacity=".25"/><stop offset="1" stop-color="#ffe9a3" stop-opacity="0"/></radialGradient>' +
      // lightning
      '<linearGradient id="' + p + 'bt" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#e6f3ff"/><stop offset=".5" stop-color="#7fb4ff"/><stop offset="1" stop-color="#2f6bff"/></linearGradient>' +
      '<filter id="' + p + 'bg" x="-150%" y="-60%" width="400%" height="220%" color-interpolation-filters="sRGB">' +
        '<feGaussianBlur in="SourceGraphic" stdDeviation="7" result="g1"/>' +
        '<feGaussianBlur in="SourceGraphic" stdDeviation="2" result="g2"/>' +
        '<feMerge><feMergeNode in="g1"/><feMergeNode in="g2"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
      // drops under the rain cloud
      '<linearGradient id="' + p + 'dr" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#dfe8ff"/><stop offset="1" stop-color="#7f99e6"/></linearGradient>' +
      // sculpting filters
      clay(p + 'fl', { blur: 3.2, rim: 3.2, shade: night ? '#2f6b4e' : '#5f7f92', shadeOp: night ? .5 : .42, lightOp: .95,
                       dropBlur: 7, dropY: 9, dropX: 2, drop: night ? '#04140d' : '#24407a', dropOp: night ? .55 : .32 }) +
      clay(p + 'fd', { blur: 3.2, rim: 3, shade: night ? '#0a2a1c' : '#2c3a66', shadeOp: .6, light: night ? '#a5ebc6' : '#e3eaff', lightOp: night ? .42 : .55,
                       dropBlur: 7, dropY: 9, dropX: 2, drop: night ? '#04120b' : '#24407a', dropOp: night ? .6 : .3 }) +
      clay(p + 'fm', { blur: 2.6, rim: 2.6, shade: '#4c9672', shadeOp: .5, lightOp: 1,
                       dropBlur: 8, dropY: 10, dropX: 3, drop: '#04140d', dropOp: .6 }) +
      clay(p + 'fs', { blur: 4, rim: 4, shade: '#c9541a', shadeOp: .5, light: '#fffbe6', lightOp: .85,
                       dropBlur: 9, dropY: 10, dropX: 2, drop: '#1f4a8f', dropOp: .35 }) +
      '</defs>';
  }

  // One cloud. Its own coordinates run about -62..74 wide and -48..40 tall. tone: 'l' white, 'g' grey, 'd' dark.
  function cloud(p, x, y, s, tone, cls) {
    var fill = 'url(#' + p + (tone === 'd' ? 'cd' : tone === 'g' ? 'cg' : 'cl') + ')';
    var filt = 'url(#' + p + (tone === 'd' ? 'fd' : 'fl') + ')';
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')">' +
      '<g class="jscene-float ' + (cls || '') + '">' +
      '<g filter="' + filt + '" fill="' + fill + '">' +
        '<circle cx="-34" cy="8" r="26"/><circle cx="-6" cy="-14" r="34"/><circle cx="30" cy="-2" r="28"/><circle cx="52" cy="16" r="20"/>' +
        '<rect x="-60" y="6" width="132" height="34" rx="17"/>' +
      '</g></g></g>';
  }

  function moon(p, x, y, r, dim) {
    var s = f(r / 46);
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')"' + (dim ? ' opacity="' + dim + '"' : '') + '>' +
      '<circle class="jscene-glow" cx="-12" cy="10" r="110" fill="url(#' + p + 'mg)"/>' +
      '<g filter="url(#' + p + 'fm)"><circle r="46" fill="url(#' + p + 'mn)" mask="url(#' + p + 'mm)"/></g>' +
      '</g>';
  }

  function sun(p, x, y, r, dim) {
    var s = f(r / 40);
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')"' + (dim ? ' opacity="' + dim + '"' : '') + '>' +
      '<circle class="jscene-glow" r="100" fill="url(#' + p + 'sg)"/>' +
      '<circle r="62" fill="#fff6c4" opacity=".16"/><circle r="51" fill="#fff6c4" opacity=".22"/>' +
      '<g filter="url(#' + p + 'fs)"><circle r="40" fill="url(#' + p + 'sn)"/></g>' +
      '</g>';
  }

  function bolt(p, x, y, s) {
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')"><g class="jscene-bolt" filter="url(#' + p + 'bg)">' +
      '<path d="M12 0 L-18 38 L1 38 L-10 72 L30 26 L10 26 L24 0 Z" fill="url(#' + p + 'bt)" stroke="#f2f8ff" stroke-width="1.2" stroke-linejoin="round"/>' +
      '</g></g>';
  }

  // A few sculpted drops hanging under a rain cloud (the moving streaks are separate, in the fall layer).
  function drops(p, x, y, list) {
    var out = '<g fill="url(#' + p + 'dr)" opacity=".9">';
    for (var i = 0; i < list.length; i++) {
      var dx = x + list[i][0], dy = y + list[i][1];
      out += '<path transform="translate(' + dx + ' ' + dy + ') rotate(14)" d="M0 -7 C3.4 -1.5 4.2 1 4.2 3 A4.2 4.2 0 0 1 -4.2 3 C-4.2 1 -3.4 -1.5 0 -7 Z"/>';
    }
    return out + '</g>';
  }

  function art(p, night, kind) {
    var body = night ? moon : sun, o = '';
    if (kind === 'clear') {
      o += body(p, 166, 172, night ? 46 : 42);
      o += cloud(p, 238, 134, .5, night ? 'd' : 'l', 'jscene-float--b');
    } else if (kind === 'cloud') {
      o += body(p, 142, 152, night ? 40 : 38);
      o += cloud(p, 248, 126, .42, 'd', 'jscene-float--b');
      o += cloud(p, 190, 186, .98, 'l');
    } else if (kind === 'snow') {
      o += body(p, 126, 150, night ? 36 : 34, night ? 0 : .8);
      o += cloud(p, 242, 128, .44, 'd', 'jscene-float--b');
      o += cloud(p, 192, 178, .98, 'l');
    } else if (kind === 'rain') {
      o += cloud(p, 168, 160, 1.16, 'd', 'jscene-float--b');
      o += cloud(p, 184, 172, .9, 'g');
      o += drops(p, 184, 222, [[-40, 0], [-14, 8], [12, 0], [38, 8]]);
    } else { // storm
      o += cloud(p, 170, 148, 1.2, 'd', 'jscene-float--b');
      o += bolt(p, 174, 184, .82);
      o += cloud(p, 184, 158, .92, 'l');
      o += drops(p, 184, 212, [[-50, 0], [-36, 14], [40, 2], [56, 15]]);
    }
    return '<svg class="jscene-art" viewBox="0 0 360 300" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">' +
      defs(p, night) + o + '</svg>';
  }

  // The rounded hill at the bottom edge, and (when it is freezing) a snowbank with icicles lying on it.
  // Drawn in a 360 x 70 box pinned bottom right; the hill runs on far to the left so wide screens are covered.
  function ground(p, night, snowy, summer) {
    var hillTop = 'M-1600 24 C-700 24 -200 27 0 22 C50 14 90 10 130 10 C210 10 290 26 360 46';
    var c1, c2, rim;
    if (summer) { c1 = night ? '#2f7d6c' : '#8fd66b'; c2 = night ? '#123f47' : '#3c9a57'; rim = night ? '#9fe8c8' : '#eaffc9'; }
    else if (night) { c1 = '#2f7a55'; c2 = '#123d2a'; rim = '#a5ebc6'; }
    else if (snowy) { c1 = '#6f8fd0'; c2 = '#44609f'; rim = '#eaf1ff'; }
    else { c1 = '#63b092'; c2 = '#3a7d69'; rim = '#d6f5e4'; }
    var o = '<svg class="jscene-ground" viewBox="0 0 360 70" preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false"><defs>' +
      '<linearGradient id="' + p + 'hl" gradientUnits="userSpaceOnUse" x1="0" y1="8" x2="0" y2="70"><stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient>' +
      '<linearGradient id="' + p + 'hr" gradientUnits="userSpaceOnUse" x1="-80" y1="0" x2="360" y2="0"><stop offset="0" stop-color="' + rim + '" stop-opacity=".15"/><stop offset=".45" stop-color="' + rim + '" stop-opacity=".85"/><stop offset="1" stop-color="' + rim + '" stop-opacity=".2"/></linearGradient>' +
      '<linearGradient id="' + p + 'sw" gradientUnits="userSpaceOnUse" x1="0" y1="-8" x2="0" y2="34"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#f1f7f4"/><stop offset="1" stop-color="#bfd6ca"/></linearGradient>' +
      '<filter id="' + p + 'hs" x="-5%" y="-80%" width="110%" height="260%" color-interpolation-filters="sRGB">' +
        '<feGaussianBlur in="SourceAlpha" stdDeviation="6" result="b"/><feOffset in="b" dy="-4" result="o"/>' +
        '<feFlood flood-color="' + (night ? '#03100a' : '#1d3a73') + '" flood-opacity="' + (night ? .55 : .28) + '"/><feComposite in2="o" operator="in" result="d"/>' +
        '<feMerge><feMergeNode in="d"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
      clay(p + 'fw', { blur: 2.2, rim: 2, shade: night ? '#5f9a7d' : '#6f8fa8', shadeOp: .5, lightOp: 1,
                       dropBlur: 4, dropY: 4, dropX: 0, drop: night ? '#04140d' : '#1f3566', dropOp: night ? .55 : .35 }) +
      '</defs>' +
      '<path filter="url(#' + p + 'hs)" fill="url(#' + p + 'hl)" d="' + hillTop + ' V90 H-1600 Z"/>' +
      '<path fill="none" stroke="url(#' + p + 'hr)" stroke-width="1.6" stroke-linecap="round" d="' + hillTop + '"/>';
    if (snowy) {
      // snow lying thin along the crest
      o += '<path fill="#f4faf7" opacity=".9" d="M40 17.5 C70 11.5 100 9 130 9 C150 9 165 10 178 12 C160 12.5 150 12.6 130 12.8 C100 13 70 14.5 40 17.5 Z"/>';
      // the bank: bumpy top, overhang on the right with three icicles
      o += '<path filter="url(#' + p + 'fw)" fill="url(#' + p + 'sw)" d="' +
        'M150 12 C160 2 185 -2 204 3 C218 -8 252 -9 270 0 C286 -6 312 -4 324 5 C336 0 353 2 362 6 L362 30 ' +
        'L349 30.5 L346.4 42 Q345 46.5 343.6 42 L341 31 ' +
        'Q336 33 331 31 L327.6 52 Q326 57 324.4 52 L321 31 ' +
        'Q316 33.5 311 31 L308.4 44 Q307 48.5 305.6 44 L303 31 ' +
        'C292 32 278 28 262 24 C230 18 190 13 150 12 Z"/>';
      // sparkle dust on the crest
      o += '<g fill="#fff"><circle cx="64" cy="10" r="1"/><circle cx="96" cy="5" r=".8"/><circle cx="118" cy="3" r="1.1"/><circle cx="20" cy="15" r=".8"/><circle cx="142" cy="2" r=".7"/></g>';
    }
    if (summer) {
      // mowing stripes on the lawn, a hedge and a tree where the snowbank sits in winter, flowers along the crest
      var g1 = night ? '#5fae8e' : '#c4f08a', g2 = night ? '#1d5c58' : '#3f9d52';
      o += '<defs><clipPath id="' + p + 'hc"><path d="' + hillTop + ' V90 H-1600 Z"/></clipPath>' +
        '<linearGradient id="' + p + 'lf" gradientUnits="userSpaceOnUse" x1="200" y1="-80" x2="330" y2="40"><stop offset="0" stop-color="' + g1 + '"/><stop offset="1" stop-color="' + g2 + '"/></linearGradient>' +
        '<linearGradient id="' + p + 'tk" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="' + (night ? '#6a6250' : '#b98a5c') + '"/><stop offset="1" stop-color="' + (night ? '#2f2b22' : '#6e4a2c') + '"/></linearGradient>' +
        clay(p + 'fg', { blur: 2.6, rim: 2.6, shade: night ? '#06222c' : '#1f6a3c', shadeOp: .55, light: night ? '#bff5dc' : '#f6ffd9', lightOp: night ? .45 : .85,
                         dropBlur: 4, dropY: 4, dropX: 1, drop: night ? '#041019' : '#1d5236', dropOp: night ? .6 : .38 }) +
        '</defs>';
      o += '<g clip-path="url(#' + p + 'hc)" fill="#fff" opacity="' + (night ? .06 : .14) + '">';
      for (var sx = -420; sx < 380; sx += 56) o += '<path d="M' + sx + ' 0 h28 l-36 90 h-28 Z"/>';
      o += '</g>';
      o += '<rect x="257" y="-34" width="9" height="46" rx="4" fill="url(#' + p + 'tk)"/>';
      o += '<g filter="url(#' + p + 'fg)" fill="url(#' + p + 'lf)">' +
        '<circle cx="262" cy="-58" r="24"/><circle cx="240" cy="-42" r="18"/><circle cx="284" cy="-44" r="19"/><circle cx="262" cy="-36" r="16"/></g>';
      o += '<g filter="url(#' + p + 'fg)" fill="url(#' + p + 'lf)">' +
        '<circle cx="196" cy="14" r="14"/><circle cx="220" cy="8" r="17"/><circle cx="300" cy="18" r="16"/><circle cx="326" cy="22" r="18"/><circle cx="352" cy="28" r="16"/>' +
        '<path d="M184 18 H362 V70 H184 Z"/></g>';
      var fl = [[30, 17, '#ffd1e8'], [56, 12, '#fff3a6'], [82, 8, '#ffffff'], [108, 6, '#ffb7c9'], [140, 6, '#fff3a6'], [164, 9, '#ffffff']];
      for (var fi = 0; fi < fl.length; fi++) o += '<path stroke="' + (night ? '#7fd0b0' : '#2f7d44') + '" stroke-width="1.2" d="M' + fl[fi][0] + ' ' + (fl[fi][1] + 2) + ' v8"/>' +
        '<circle cx="' + fl[fi][0] + '" cy="' + fl[fi][1] + '" r="2.8" fill="' + fl[fi][2] + '"' + (night ? ' opacity=".8"' : '') + '/><circle cx="' + fl[fi][0] + '" cy="' + fl[fi][1] + '" r="1" fill="#f0a020"/>';
    }
    return o + '</svg>';
  }

  // Fireflies on a summer night: slow glowing dots low in the scene.
  function flies(seed) {
    var r = rng(seed + 4242), o = '<div class="jscene-flies" aria-hidden="true">';
    for (var i = 0; i < 9; i++) o += '<i style="left:' + f(6 + r() * 88) + '%;top:' + f(46 + r() * 40) + '%;--d:' + f(3 + r() * 4) + 's;--t:' + f(-r() * 6) + 's;--w:' + f(7 + r() * 8) + 's"></i>';
    return o + '</div>';
  }

  /* ---------- Falling snow and rain ---------- */

  function fall(kind, snowCm, seed) {
    var n, cls;
    if (kind === 'snow') {
      n = Math.round(14 + (isFinite(snowCm) ? Math.max(0, snowCm) : 0) * 2.2);
      n = Math.max(14, Math.min(40, n)); cls = 'jscene-fall--snow';
    } else if (kind === 'rain') { n = 26; cls = 'jscene-fall--rain'; }
    else if (kind === 'storm') { n = 34; cls = 'jscene-fall--rain'; }
    else return '';
    var r = rng(seed + n * 7919), now = Date.now() / 1000, o = '<div class="jscene-fall ' + cls + '" aria-hidden="true">';
    for (var i = 0; i < n; i++) {
      // spread evenly across the width, then jitter, so there are no bare columns
      var x = ((i + r()) / n) * 104 - 2;
      var phase = r(), d, extra;
      if (kind === 'snow') {
        var big = r();
        d = 6.5 + r() * 6.5 - big * 2;                       // nearer (bigger) flakes fall faster
        extra = '--s:' + f(3 + big * 5) + 'px;--o:' + f(.55 + big * .45) + ';--w:' + f(2.4 + r() * 2.6) + 's';
      } else {
        d = .75 + r() * .55;
        extra = '--s:' + f(11 + r() * 9) + 'px;--o:' + f(.35 + r() * .45);
      }
      // The delay is tied to the wall clock, so a redraw of the screen does not make the flakes jump.
      var t = -((now + phase * d) % d);
      o += '<i style="--x:' + f(x) + '%;--d:' + f(d) + 's;--t:' + f(t) + 's;--p:' + f(phase * 82) + '%;' + extra + '"></i>';
    }
    return o + '</div>';
  }

  /* ---------- Public: markup ---------- */

  function tempText(t) {
    var n = Math.round(t);
    if (n === 0) n = 0; // no "-0"
    return (n < 0 ? '\u2212' + Math.abs(n) : String(n)) + '\u00b0';
  }

  function html(state) {
    state = state || {};
    var night = !!state.night;
    var w = state.weather && typeof state.weather === 'object' ? state.weather : null;
    var kind = w && KINDS[w.kind] ? w.kind : 'clear';
    var hasTemp = !!w && typeof w.temp === 'number' && isFinite(w.temp);
    var summer = state.season === 'summer';
    var snowy = !summer && (state.forced ? true : hasTemp && w.temp < 0);
    var snowCm = w && typeof w.snowCm === 'number' && isFinite(w.snowCm) ? w.snowCm : 0;
    var p = 'jsc' + (++uid) + '-';
    var seed = (night ? 11 : 23) + kind.length * 101 + kind.charCodeAt(1);

    var label = 'Barrie weather';
    if (hasTemp) label += ', ' + (Math.round(w.temp) < 0 ? 'minus ' + Math.abs(Math.round(w.temp)) : Math.round(w.temp)) + ' degrees';
    if (w && w.text) label += '. ' + w.text;

    var top = '<div class="jscene-top" aria-hidden="true">' +
      '<div class="jscene-row"><span class="jscene-place">Barrie</span>' +
      (hasTemp ? '<span class="jscene-temp">' + tempText(w.temp) + '</span>' : '') + '</div>' +
      (w && w.text ? '<div class="jscene-line">' + esc(w.text) + '</div>' : '') +
      '</div>';

    return '<div class="jscene jscene--' + (night ? 'night' : 'day') + ' jscene--' + kind + (snowy ? ' jscene--frozen' : '') + (summer ? ' jscene--summer' : '') +
      '" role="img" aria-label="' + esc(label) + '">' +
      '<div class="jscene-sky"></div>' +
      art(p, night, kind) +
      fall(kind, snowCm, seed) +
      (summer && night && (kind === 'clear' || kind === 'cloud') ? flies(seed) : '') +
      ground(p, night, snowy, summer) +
      top +
      '</div>';
  }

  /* ---------- Public: real weather ---------- */

  var URL_ = 'https://api.open-meteo.com/v1/forecast?latitude=44.39&longitude=-79.69' +
    '&current=temperature_2m,weather_code&hourly=snowfall&forecast_days=2&timezone=America%2FToronto';
  var CACHE_MS = 15 * 60 * 1000;
  var cache = null, cacheAt = 0, pending = null;

  function kindOf(code) {
    if (code >= 95) return 'storm';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
    if (code === 2 || code === 3 || code === 45 || code === 48) return 'cloud';
    return 'clear';
  }

  function byWhen(hourNow) {
    var end = (hourNow + 12) % 24;
    if (end >= 4 && end < 12) return 'by morning';
    if (end >= 12 && end < 18) return 'by afternoon';
    if (end >= 18) return 'by tonight';
    return 'overnight';
  }

  function describe(kind, code, temp, snowCm, hourNow) {
    var name = { clear: 'Clear', cloud: 'Cloudy', snow: 'Snow', rain: 'Rain', storm: 'Thunderstorm' }[kind];
    if (code === 45 || code === 48) name = 'Fog';
    if (code === 56 || code === 57 || code === 66 || code === 67) name = 'Freezing rain';
    if (snowCm >= 0.5) {
      var cm = Math.max(1, Math.round(snowCm));
      return kind === 'snow' ? 'Snow, ' + cm + ' cm ' + byWhen(hourNow) : name + ', ' + cm + ' cm of snow ' + byWhen(hourNow);
    }
    if (kind === 'snow') return 'Light snow, under 1 cm more';
    if (temp < 3) return name + ', no snow coming';
    return name;
  }

  function parse(j) {
    var cur = j && j.current;
    if (!cur || typeof cur.temperature_2m !== 'number' || typeof cur.weather_code !== 'number') return null;
    var snowCm = 0;
    var h = j.hourly;
    if (h && h.time && h.snowfall) {
      var from = String(cur.time || '').slice(0, 13); // "2026-12-24T03", local Toronto time, same form as hourly.time
      var count = 0;
      for (var i = 0; i < h.time.length && count < 12; i++) {
        if (String(h.time[i]).slice(0, 13) >= from) {
          if (typeof h.snowfall[i] === 'number') snowCm += h.snowfall[i];
          count++;
        }
      }
    }
    snowCm = Math.round(snowCm * 10) / 10;
    var hourNow = parseInt(String(cur.time || '').slice(11, 13), 10);
    if (!isFinite(hourNow)) hourNow = new Date().getHours();
    var kind = kindOf(cur.weather_code);
    return { kind: kind, temp: cur.temperature_2m, snowCm: snowCm, text: describe(kind, cur.weather_code, cur.temperature_2m, snowCm, hourNow) };
  }

  function loadWeather() {
    if (cache && Date.now() - cacheAt < CACHE_MS) return Promise.resolve(cache);
    if (pending) return pending;
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
    var done = function () { if (timer) clearTimeout(timer); pending = null; };
    try {
      pending = fetch(URL_, ctl ? { signal: ctl.signal } : undefined)
        .then(function (r) { if (!r.ok) throw new Error('weather ' + r.status); return r.json(); })
        .then(function (j) {
          var w = parse(j);
          if (w) { cache = w; cacheAt = Date.now(); }
          done();
          return w;
        })
        .catch(function () { done(); return null; });
    } catch (e) {
      done();
      return Promise.resolve(null);
    }
    return pending;
  }

  root.JWGScene = { html: html, loadWeather: loadWeather };
})(typeof window !== 'undefined' ? window : globalThis);
