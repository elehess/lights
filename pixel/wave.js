'use strict';
// The live waveform: on top the music running past the playhead, below it the whole song. Used by the Mac page and by the phone remote.
// Long pieces of the waveform are painted once and then only moved, so a frame costs next to nothing.
function WaveView(cv, opt) {
  const ctx = cv.getContext('2d'), CH = 8, HEAD = .3;                  // seconds per painted piece, place of the playhead
  let G = null, P = null, I = null, C = opt.colors(), strips = new Map(), ov = null, last = '';
  const rr = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, Math.max(0, w), h, Math.min(r, Math.max(0, w) / 2)); };
  const reset = () => { strips.clear(); ov = null; last = ''; };
  const level = (a, t0, t1) => { const n = a.length, c0 = Math.max(0, t0 * P.rate), c1 = t1 * P.rate; if (c0 >= n) return 0; if (c1 - c0 < 1) { const i = Math.floor(c0), f = c0 - i; return (a[i] * (1 - f) + (a[i + 1] ?? 0) * f) / 255; } let m = 0; for (let c = Math.floor(c0); c < c1 && c < n; c++) if (a[c] > m) m = a[c]; return m / 255; };
  function bars(g, w, h, t0, t1) {
    const mid = h / 2, k = (t1 - t0) / w;
    for (const [a, col, amp] of [[P.full, C.wave, 1], [P.low, C.low, .92]]) { g.fillStyle = col; g.beginPath(); for (let x = 0; x < w; x++) { const v = level(a, t0 + x * k, t0 + (x + 1) * k); if (v > .004) { const b = v * amp * (mid - 1); g.rect(x, mid - b, 1, b * 2); } } g.fill(); }
  }
  function strip(k, w, h) {
    let s = strips.get(k); if (s) return s;
    s = document.createElement('canvas'); s.width = w; s.height = h; bars(s.getContext('2d'), w, h, k * CH, (k + 1) * CH);
    if (strips.size > 7) strips.delete(strips.keys().next().value); strips.set(k, s); return s;
  }
  function lane(g, X, y, h, d, names, W) {
    for (const r of I.regs) {
      const x0 = X(r.a), x1 = X(r.b); if (x1 < 0 || x0 > W) continue;
      g.fillStyle = r.c; rr(g, x0 + .5 * d, y, x1 - x0 - d, h, 4 * d); g.fill();
      if (names && x1 - x0 > 40 * d) { g.save(); g.beginPath(); g.rect(x0, y, x1 - x0 - 5 * d, h); g.clip(); g.fillStyle = r.l ? 'rgba(0,0,0,.8)' : '#fff'; g.font = `600 ${10 * d}px -apple-system, system-ui, sans-serif`; g.textBaseline = 'middle'; g.fillText(r.t, Math.max(x0, 0) + 6 * d, y + h / 2 + .5 * d); g.restore(); }
    }
  }
  return {
    peaks(p) { if (p !== P) { P = p; reset(); } },
    info(i, key) { if (key !== I?.key) { I = i && { ...i, key }; ov = null; last = ''; } },
    at(x, y) { if (!G?.len) return null; const whole = y * G.d >= G.oy - 3 * G.d; return { whole, t: whole ? x * G.d / G.W * G.len : G.t + (x * G.d - Math.round(G.W * HEAD)) / G.pps }; },     // song time under a point
    recolor() { C = opt.colors(); reset(); },
    paint(t) {
      const d = Math.min(3, devicePixelRatio || 1), r = cv.getBoundingClientRect(), W = Math.round(r.width * d), H = Math.round(r.height * d); if (!W || !H) return;
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; reset(); }
      const run = t != null && I?.len, pps = Math.round(opt.pps * d), key = (t == null ? '-' : Math.round(t * pps)) + '|' + (I?.key ?? ''); if (key === last) return; last = key;
      const oh = run ? Math.round(opt.ov * d) : H, oy = H - oh, zh = oy - Math.round(6 * d), lh = I?.regs.length ? Math.round(opt.lane * d) : 0;
      if (!ov || ov.height !== oh) {
        ov = document.createElement('canvas'); ov.width = W; ov.height = oh; const g = ov.getContext('2d'); g.fillStyle = C.track; rr(g, 0, 0, W, oh, 6 * d); g.fill();
        if (I?.len) {
          const X = s => s / I.len * W, bh = Math.round((run ? 4 : 6) * d);
          if (P) { g.save(); rr(g, 0, 0, W, oh, 6 * d); g.clip(); g.translate(0, d); bars(g, W, oh - (I.regs.length ? bh : 0) - 2 * d, 0, I.len); g.restore(); }
          for (const b of I.br) { g.fillStyle = C.brk; g.fillRect(X(b), 0, 1.5 * d, oh); }
          lane(g, X, oh - bh, bh, d, false, W);
        } else { g.fillStyle = C.text; g.font = `${12 * d}px -apple-system, system-ui, sans-serif`; g.textBaseline = 'middle'; g.fillText(I?.text || '', 10 * d, oh / 2); }
      }
      ctx.clearRect(0, 0, W, H); ctx.drawImage(ov, 0, oy);
      G = { W, d, oy: run ? oy : -1, t, pps, len: I?.len || 0 };
      if (!run) return;
      { const x = t / I.len * W; ctx.fillStyle = C.shade; rr(ctx, 0, oy, x, oh, 6 * d); ctx.fill(); ctx.fillStyle = C.head; ctx.fillRect(Math.round(x - d), oy, 2 * d, oh); }
      const hx = Math.round(W * HEAD), t0 = t - hx / pps, X = s => (s - t0) * pps, wh = zh - (lh ? lh + Math.round(3 * d) : 0);
      ctx.save(); rr(ctx, 0, 0, W, zh, 6 * d); ctx.clip(); ctx.fillStyle = C.track; ctx.fillRect(0, 0, W, zh);
      if (I.spb) { const b0 = Math.max(0, Math.ceil((t0 - I.first) / I.spb)), b1 = Math.floor((t0 + W / pps - I.first) / I.spb); for (let b = b0; b <= b1; b++) { ctx.fillStyle = b % 4 ? C.beat : C.bar; ctx.fillRect(Math.round(X(I.first + b * I.spb)), 0, d, wh); } }
      if (P) for (let k = Math.max(0, Math.floor(t0 / CH)); k * CH < t0 + W / pps && k * CH < I.len; k++) ctx.drawImage(strip(k, CH * pps, wh), X(k * CH), 0);
      for (const b of I.br) { const x = X(b); if (x > -2 && x < W) { ctx.fillStyle = C.brk; ctx.fillRect(x, 0, 1.5 * d, wh); } }
      if (lh) lane(ctx, X, zh - lh, lh, d, true, W);
      ctx.fillStyle = C.shade; ctx.fillRect(0, 0, hx, wh);
      ctx.fillStyle = C.head; ctx.fillRect(hx - d, 0, 2 * d, zh); ctx.restore();
    },
  };
}
