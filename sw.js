// Copia sin conexión de Pesito. Solo toca sus propios archivos (las otras apps comparten dominio).
const PREFIJO = 'pesito-';
const CACHE = PREFIJO + 'v12';
const ARCHIVOS = ['./', './index.html', './manifest.json', './css/styles.css', './js/app.js', './js/api.js',
  './js/offline.js', './js/config.js', './icons/icon-180.png', './icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(ARCHIVOS.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.startsWith(PREFIJO) && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function responder(req) {
  const cache = await caches.open(CACHE);
  const guardada = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }))
    || (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
  const red = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async (r) => {
    // Safari no acepta respuestas redirigidas
    const limpia = r.redirected ? new Response(await r.blob(), { status: r.status, headers: r.headers }) : r;
    if (limpia.ok) await cache.put(req.url, limpia.clone());
    else if (guardada) return guardada;
    return limpia;
  });
  if (!guardada) return red;
  // Con red lenta o sin salida, abre con lo guardado a los 4 segundos
  const espera = new Promise((ok) => setTimeout(() => ok(guardada), 4000));
  return Promise.race([red.catch(() => guardada), espera]);
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('version.json')) return;
  e.respondWith(responder(e.request));
});
