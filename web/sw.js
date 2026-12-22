// Lets the app open without a connection. The network always goes first, so nothing gets stuck on an old version.
const COPIA = 'gasomaps-1';
const BASE = ['./', 'estilo.css', 'app.js', 'horario.js', 'buscador.js', 'carretera.js', 'config.json', 'pueblos.json', 'manifest.json', 'icono.svg', 'iconos/icono-192.png',
  'lib/maplibre-gl.css', 'lib/maplibre-gl.mjs', 'lib/maplibre-gl-worker.mjs', 'datos/precios.json'];
const ESPERA = 5000;      // with a very poor signal, use the saved copy after this time

self.addEventListener('install', ev => {
  ev.waitUntil(caches.open(COPIA).then(c => c.addAll(BASE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', ev => {
  ev.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('gasomaps-') && k !== COPIA).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', ev => {
  const url = new URL(ev.request.url);
  // Only the app's own files. Map tiles are left to the browser.
  if (ev.request.method !== 'GET' || url.origin !== location.origin) return;
  const clave = ev.request.mode === 'navigate' ? new URL('./', location).href : url.origin + url.pathname;
  // Always check for a newer version; otherwise GitHub lets the phone keep the old one for ten minutes.
  const red = (url.pathname.includes('/lib/') ? fetch(ev.request) : fetch(ev.request, { cache: 'no-cache' })).then(async r => {
    if (r.ok) {
      const copia = r.clone();
      const c = await caches.open(COPIA);
      ev.waitUntil(c.put(clave, copia).catch(() => {}));
    }
    return r;
  });
  ev.waitUntil(red.catch(() => {}));
  ev.respondWith((async () => {
    const guardada = await caches.match(clave);
    if (!guardada) return red;
    const lenta = new Promise(ok => setTimeout(ok, ESPERA, guardada));
    return Promise.race([red.then(r => (r.ok ? r : guardada), () => guardada), lenta]);
  })());
});
