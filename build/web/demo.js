'use strict';
// Start page of the phone app: plays the Mac with made-up songs, so every button does something, and shows how to connect.
{
  const PADS = [[['strobe', 'Strobe', 'mod'], ['blackout', 'Blackout', 'mod'], ['riser', 'Rise → Drop', 'riser'], ['hit', 'Hit', 'hit'], ['full', 'Full', 'scene'], ['breathe', 'Breathe', 'scene'], ['pulse', 'Pulse', 'scene'], ['chase', 'Chase', 'scene']],
    [['wave', 'Wave', 'scene', 1], ['alternate', 'Ping-Pong', 'scene', 1], ['djonly', 'Nur DJ', 'scene', 1], ['frontonly', 'Nur Crowd', 'scene', 1], ['strobeC', 'Strobe Farbe', 'mod'], ['beatstrobe', 'Strobe Beat', 'scene', 1], ['drift', 'Drift', 'scene', 1], ['blinder', 'Blinder', 'mod']]].map(b => b.map(([id, t, k, latch]) => ({ id, t, k, latch: !!latch })));
  const COL = [['Weiß', '255,229,199'], ['Kalt', '240,247,255'], ['Rot', '255,0,0'], ['Amber', '255,102,0'], ['Magenta', '255,0,162'], ['UV', '119,0,255'], ['Eis', '64,204,255'], ['Acid', '102,255,0'], ['Eigene', '0,255,255']];
  const NAME = Object.fromEntries(PADS.flat().map(p => [p.id, p.t])), WHITE = ['strobe', 'blinder', 'beatstrobe', 'hit'];
  // [bars, effect, colour, loudness, bass]
  const mk = (id, song, bpm, parts) => {
    const spb = 60 / bpm; let b = 0; const P = parts.map(([n, fx, c, v, low]) => { const p = { a: b * 4 * spb, b: (b + n) * 4 * spb, bars: n, fx, c, v, low }; b += n; return p; }), len = b * 4 * spb;
    const n = Math.ceil(len * 100), full = new Uint8Array(n), bass = new Uint8Array(n); let s = 7; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < n; i++) {
      const t = i / 100, p = P.find(q => t < q.b) || P.at(-1), f = t / spb % 1, off = (f + .5) % 1, up = p.fx === 'riser' ? (t - p.a) / (p.b - p.a) : 1, kick = Math.exp(-f * 5), hat = Math.exp(-off * 9) * .45;
      full[i] = 255 * Math.min(1, p.v * (.35 + .3 * up) + (p.low ? kick * .5 : 0) + hat * p.v * .6 + rnd() * .12 * p.v); bass[i] = p.low ? 235 * kick * p.low : 25 * p.v * rnd();
    }
    return { id, song, bpm, spb, len, P, full, bass };
  };
  const SONGS = [mk('demo1', 'Demo-Song 1', 126, [[8, 'breathe', 5, .45, 0], [8, 'drift', 6, .6, .5], [16, 'pulse', 4, .8, .9], [4, 'riser', 3, .8, 0], [16, 'alternate', 2, 1, 1], [8, 'djonly', 6, .5, 0], [4, 'riser', 3, .8, 0], [2, 'strobe', 0, 1, 1], [22, 'chase', 4, 1, 1], [8, 'breathe', 5, .4, 0]]),
    mk('demo2', 'Demo-Song 2', 132, [[8, 'drift', 3, .5, .3], [16, 'pulse', 2, .85, .9], [4, 'riser', 3, .8, 0], [2, 'beatstrobe', 0, 1, 1], [22, 'wave', 7, 1, 1], [8, 'breathe', 6, .45, 0], [16, 'chase', 5, 1, 1], [8, 'drift', 3, .5, .3]])];

  const st = { i: 0, t: 38, on: true, at: performance.now(), held: [], latched: null, color: null, bright: .85, tempo: 1, strobe: 4, manual: false, flash: 0 };
  const pos = () => { const n = performance.now(); if (st.on) st.t += (n - st.at) / 1000; st.at = n; if (st.t >= SONGS[st.i].len) { st.t = 0; st.i = (st.i + 1) % SONGS.length; } return st.t; };
  function snapshot() {
    const t = pos(), s = SONGS[st.i], k = s.P.findIndex(p => t < p.b), p = s.P[k], nx = s.P[k + 1], own = performance.now() - st.flash < 350 ? 'hit' : st.held.at(-1) || st.latched, fx = own || p.fx;
    const c = WHITE.includes(fx) ? 1 : st.color ?? p.c, left = nx ? Math.ceil((nx.a - t) / (4 * s.spb)) : 0;
    return { part: NAME[fx], note: '', song: s.song, artist: '', next: nx ? `Danach ${NAME[nx.fx]} · ${nx.bars} Takte` : '', cnt: nx ? { n: String(left).padStart(2, '0'), l: (left === 1 ? 'Takt' : 'Takte') + ' bis ' + (p.fx === 'riser' ? 'Drop' : NAME[nx.fx]) } : null,
      bpm: s.bpm, beat: t / s.spb, per: st.on ? s.spb : 1e9, glow: fx === 'blackout' ? '70,70,74' : COL[c][1], held: st.held, latched: st.latched, allAuto: !st.manual && st.color == null && !st.latched, player: { on: st.on }, color: st.color,
      bright: st.bright, tempo: st.tempo, strobe: st.strobe, src: 'Nicht verbunden', pads: PADS, colors: COL.map(([n, c]) => ({ n, c: `rgb(${c})` })),
      wave: { id: s.id, t, rate: st.on ? 1 : 0, len: s.len, spb: s.spb, first: 0, br: [], regs: s.P.map(r => ({ a: r.a, b: r.b, t: NAME[r.fx], c: r.fx === 'riser' ? '#ff9500' : WHITE.includes(r.fx) ? '#d1d1d6' : `rgb(${COL[r.c][1]})`, l: r.fx === 'riser' || WHITE.includes(r.fx) || [0, 1, 6, 7].includes(r.c) })) } };
  }
  function act({ a, id, v }) {
    if (a === 'press') { const p = PADS.flat().find(q => q.id === id); if (!p) return; if (p.latch) st.latched = st.latched === id ? null : id; else if (p.k === 'hit') st.flash = performance.now(); else if (!st.held.includes(id)) st.held.push(id); }
    if (a === 'release') { st.held = st.held.filter(x => x !== id); if (id === 'riser') drop(); }
    if (a === 'releaseAll') st.held = []; if (a === 'drop') drop();
    if (a === 'color') st.color = v; if (a === 'bright') st.bright = v; if (a === 'tempo' || a === 'strobe') { st[a] = v; st.manual = true; }
    if (a === 'auto') { st.manual = false; st.color = st.latched = null; st.tempo = 1; st.strobe = 4; }
    if (a === 'play') { pos(); st.on = !st.on; } if (a === 'next') { st.i = (st.i + 1) % SONGS.length; st.t = 0; } if (a === 'prev') { if (st.t < 4) st.i = (st.i + 1) % SONGS.length; st.t = 0; }
    push();
  }
  function drop() { st.latched = null; st.flash = performance.now(); }
  let live = null; const push = () => live?.onmessage?.({ data: JSON.stringify({ evt: 'state', s: snapshot() }) });
  setInterval(push, 250);
  const real = window.fetch.bind(window), json = o => new Response(JSON.stringify(o));
  window.fetch = async (u, o) => {
    u = String(u); if (!u.startsWith('/remote/')) return real(u, o);
    if (u === '/remote/me') return json({ paired: true });
    if (u.startsWith('/remote/wave')) { const s = SONGS.find(x => u.endsWith(x.id)); return new Response(new Blob([s.full, s.bass])); }
    if (u === '/remote/cmd') act(JSON.parse(o.body)); return json({ ok: true });
  };
  navigator.sendBeacon = (u, b) => { act(JSON.parse(b)); return true; };
  window.EventSource = class { constructor() { this.readyState = 1; live = this; setTimeout(push, 0); } close() { live = null; } };

  // ---------------------------------------------------------------- how to connect
  const el = id => document.getElementById(id), KEY = 'lightsMac';
  // only a Mac in the own network, never an address somewhere on the internet
  const clean = x => { const m = String(x || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').match(/^([a-z0-9-]+(?:\.local)?|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::(\d{2,5}))?$/); if (!m) return null; return (/\./.test(m[1]) ? m[1] : m[1] + '.local') + ':' + (m[2] || 8080); };
  let mac = clean(new URLSearchParams(location.hash.slice(1)).get('m')); if (mac) localStorage[KEY] = mac; else mac = clean(localStorage[KEY]);
  let typing = false, wait = 0;
  const reset = () => { clearTimeout(wait); el('cGo').disabled = false; el('cGo').textContent = 'Verbinden'; }; addEventListener('pageshow', reset);
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1, asApp = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  function paint() {
    const known = !!mac && !typing;
    el('cTitle').textContent = 'Nicht verbunden'; el('cText').textContent = known ? 'Lights muss auf ' + mac.replace(/(\.local)?:\d+$/, '') + ' offen sein, im selben WLAN oder Hotspot.' : typing ? 'Die Adresse steht am Mac unter dem QR-Code.' : 'Du siehst gerade die Demo. So steuerst du echte Lichter:';
    el('cSteps').hidden = known || typing; el('cForm').hidden = !typing; el('cGo').hidden = !known && !typing; el('cMan').textContent = typing ? 'Zurück' : known ? 'Anderer Mac' : 'Adresse eintippen'; el('cTip').hidden = !ios || asApp || typing; el('cErr').hidden = true;
  }
  const open = () => { typing = false; paint(); el('cover').hidden = false; }, close = () => el('cover').hidden = true;
  el('cX').onclick = close; el('cover').onclick = e => { if (e.target === el('cover')) close(); }; addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  el('cMan').onclick = () => { typing = !typing; paint(); if (typing) { el('cAddr').value = mac || ''; el('cAddr').focus(); } };
  el('cAddr').onkeydown = e => { if (e.key === 'Enter') el('cGo').click(); };
  el('cGo').onclick = () => {
    if (typing) { const m = clean(el('cAddr').value); if (!m) { el('cErr').textContent = 'Diese Adresse passt nicht. Sie sieht ungefähr so aus: MacBook-Pro.local:8080'; el('cErr').hidden = false; return; } mac = localStorage[KEY] = m; }
    // a sleeping Mac never answers: say so instead of waiting on an empty page
    const b = el('cGo'); b.disabled = true; b.textContent = 'Verbinde …'; el('cErr').hidden = true; clearTimeout(wait);
    wait = setTimeout(() => { window.stop(); reset(); el('cErr').textContent = 'Dein Mac antwortet nicht. Ist er aufgeklappt, Lights offen und das Handy im selben WLAN?'; el('cErr').hidden = false; }, 6000);
    location.href = 'http://' + mac + '/r?web';
  };
  el('src').onclick = el('conn').onclick = open;
  // closed with the X on the page of the Mac: straight to the demo, "Nicht verbunden" at the top opens the window again
  if (new URLSearchParams(location.hash.slice(1)).has('demo')) { paint(); history.replaceState(null, '', location.pathname + (mac ? '#m=' + mac : '')); } else open();
  if (location.protocol === 'https:' || location.hostname === 'localhost') navigator.serviceWorker?.register('sw.js').catch(() => {});
}
