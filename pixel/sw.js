// Lights opened from the Dock while its server is not running yet: show a start page that wakes the
// Lights app (lights:// link) and reloads as soon as the server answers.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
const START = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Lights</title><style>
html,body{margin:0;height:100%;background:#000;color:#fff;font:15px -apple-system,system-ui,sans-serif;display:grid;place-items:center;text-align:center}
.l{display:flex;flex-direction:column;gap:7px;width:60px;margin:0 auto 22px}.l i{height:8px;border-radius:4px;background:#40bfff;box-shadow:0 0 14px #40bfff;animation:p 1.2s ease-in-out infinite}
.l i:nth-child(2){animation-delay:.15s;opacity:.7}.l i:nth-child(3){animation-delay:.3s;opacity:.45}@keyframes p{50%{filter:brightness(.4)}}
a{display:inline-block;margin-top:18px;padding:10px 18px;border-radius:10px;background:#40bfff;color:#000;font-weight:600;text-decoration:none}p{color:#999;max-width:320px}
</style></head><body><div><div class="l"><i></i><i></i><i></i></div><b style="font-size:20px">Lights startet …</b>
<p>Falls Chrome fragt, ob „Lights“ geöffnet werden darf: erlauben (und „immer“ anhaken).</p><a href="lights://start">Lights starten</a></div>
<script>setTimeout(()=>location.href='lights://start',300);
setInterval(async()=>{try{if((await fetch('/status',{cache:'no-store'})).ok)location.reload()}catch{}},1000);</script></body></html>`;
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(START, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
