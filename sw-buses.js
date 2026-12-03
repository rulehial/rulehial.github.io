// Service worker de la app "Buses Copiapó" (Rutas_Buses.html instalada como PWA).
// Alcance: solo /Rutas_Buses (se registra con ese scope); no toca el portafolio ni el Atlas.
//
// Qué guarda y cómo:
//   - La página: primero la red (así cada publicación se ve al tiro); sin conexión, la última guardada.
//   - Datos fijos (inputs/), imágenes y librerías (Leaflet, Turf, Font Awesome, Inter): se sirven de la
//     copia guardada y se actualizan por detrás (stale-while-revalidate).
//   - Nunca se guarda: el tiempo real (Worker de buses), la búsqueda de calles, las caminatas ni los
//     mosaicos del mapa. Siempre van directo a la red.
// Al cambiar algo de esta lista, subir VERSION para que se borre la copia anterior.

const VERSION = 'buses-v1';
const PAGINA = '/Rutas_Buses';
const PRECARGA = [
  PAGINA,
  '/rutas-buses.webmanifest',
  '/images/app-buses/icono-192.png',
  '/images/app-buses/icono-512.png'
];
const EXTERNOS_GUARDABLES = ['unpkg.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(PRECARGA)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(claves => Promise.all(claves.filter(k => k.startsWith('buses-') && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const propio = url.origin === self.location.origin;

  // La página: red primero, copia guardada si no hay conexión
  if (req.mode === 'navigate' && propio) {
    e.respondWith(
      fetch(req)
        .then(r => { const copia = r.clone(); caches.open(VERSION).then(c => c.put(PAGINA, copia)); return r; })
        .catch(() => caches.match(PAGINA))
    );
    return;
  }

  // Archivos propios (datos, imágenes, manifiesto) y librerías conocidas: copia guardada y actualización por detrás
  const guardable = (propio && /^\/(inputs|images)\/|\.webmanifest$/.test(url.pathname)) ||
    EXTERNOS_GUARDABLES.includes(url.hostname);
  if (!guardable) return;                        // tiempo real, búsquedas, caminatas, mosaicos: siempre a la red

  e.respondWith(
    caches.open(VERSION).then(async c => {
      const guardada = await c.match(req);
      const deRed = fetch(req).then(r => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }).catch(() => guardada);
      return guardada || deRed;
    })
  );
});
