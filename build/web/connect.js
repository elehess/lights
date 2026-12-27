'use strict';
// Start page of the phone app: always the demo, and how to connect.
window.LIGHTS_HOSTED = true;
{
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
  const open = () => { typing = false; paint(); openSheet(el('cover')); }, close = () => closeSheet(el('cover'));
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
  window.lightsConnect = open;                    // the page opens this window from the chip and from "Info"
  // closed with the X on the page of the Mac: straight to the demo, "Nicht verbunden" at the top opens the window again
  if (new URLSearchParams(location.hash.slice(1)).has('demo')) { paint(); history.replaceState(null, '', location.pathname + (mac ? '#m=' + mac : '')); } else { paint(); if (!asApp) addEventListener('DOMContentLoaded', open); }
  if (location.protocol === 'https:' || location.hostname === 'localhost') {
    const sw = navigator.serviceWorker, had = !!sw?.controller; let used = false; addEventListener('pointerdown', () => used = true, { once: true });
    sw?.addEventListener('controllerchange', () => { if (had && !used) location.reload(); });      // a newer page has arrived: take it now, unless somebody is already playing
    sw?.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
}
