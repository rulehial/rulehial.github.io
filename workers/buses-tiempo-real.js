// =====================================================================
// Cloudflare Worker: buses en tiempo real de Copiapó para Rutas_Buses.html
// ---------------------------------------------------------------------
// El servidor de la app Red Regional (DTPR – Subsecretaría de Transportes)
// no permite que una página web lea sus respuestas (no envía CORS). Este
// Worker hace de intermediario:
//   - solo acepta dos consultas, y solo para la zona de Copiapó;
//   - valida cada parámetro (no sirve para consultar otra cosa);
//   - guarda cada respuesta CACHE_SEG segundos: si muchas personas miran el
//     mismo paradero, la DTPR recibe una sola consulta;
//   - solo responde a la página del Atlas (y al servidor local de pruebas).
// No usa claves ni datos personales.
//
// Rutas:
//   GET /parada?codigo=PF-189                      → próximos buses del paradero
//   GET /linea?ruta=L8&sentido=R&paradero=PF-189   → buses en ruta de una línea y sentido
//
// Datos: app Red Regional, DTPR – Subsecretaría de Transportes.
// =====================================================================

const SERVIDOR = 'https://phone.dtpr.transapp.cl/v7/phone';
const ZONA_COPIAPO = 'cc2cad83-5786-4525-b9e4-4d0d12a23de0';
const CACHE_SEG = 30;

// Páginas que pueden usar este Worker: el sitio publicado y cualquier servidor local de pruebas
// (127.0.0.1 o localhost, en cualquier puerto: Live Server usa el 5500)
const SITIO = 'https://rulehial.github.io';
const esOrigenPermitido = o => o === SITIO || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);

const PARADERO = /^P[A-Z]-\d{3}$/;      // PS-001, PF-189, PR-065…
const LINEA = /^L\d{1,2}$/;             // L1 … L12
const SENTIDO = /^[IR]$/;               // I = ida, R = regreso

function cabecerasCors(origen) {
  return {
    'Access-Control-Allow-Origin': esOrigenPermitido(origen) ? origen : SITIO,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function respuesta(cuerpo, estado, origen, extra = {}) {
  return new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), {
    status: estado,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cabecerasCors(origen), ...extra }
  });
}

export default {
  async fetch(request, env, ctx) {
    const origen = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cabecerasCors(origen) });
    if (request.method !== 'GET') return respuesta({ error: 'Método no permitido' }, 405, origen);
    // Desde un navegador, solo la página del Atlas
    if (origen && !esOrigenPermitido(origen)) return respuesta({ error: 'Origen no permitido' }, 403, origen);

    const url = new URL(request.url);
    let destino;
    if (url.pathname === '/parada') {
      const codigo = (url.searchParams.get('codigo') || '').toUpperCase();
      if (!PARADERO.test(codigo)) return respuesta({ error: 'Código de paradero no válido' }, 400, origen);
      destino = `${SERVIDOR}/${ZONA_COPIAPO}/stopInfo?stopCode=${codigo}&mode=3`;
    } else if (url.pathname === '/linea') {
      const ruta = (url.searchParams.get('ruta') || '').toUpperCase();
      const sentido = (url.searchParams.get('sentido') || '').toUpperCase();
      const paradero = (url.searchParams.get('paradero') || '').toUpperCase();
      if (!LINEA.test(ruta) || !SENTIDO.test(sentido) || !PARADERO.test(paradero))
        return respuesta({ error: 'Parámetros no válidos' }, 400, origen);
      destino = `${SERVIDOR}/${ZONA_COPIAPO}/synoptic/machines?route=${ruta}&direction=${sentido}&stopCode=${paradero}`;
    } else {
      return respuesta({ error: 'Ruta no encontrada', rutas: ['/parada?codigo=PF-189', '/linea?ruta=L8&sentido=R&paradero=PF-189'] }, 404, origen);
    }

    // Caché compartida: la misma consulta dentro de CACHE_SEG segundos no vuelve a la DTPR
    const cache = caches.default;
    const clave = new Request(destino, { method: 'GET' });
    let datos = await cache.match(clave);
    if (!datos) {
      let r;
      try {
        r = await fetch(destino, { headers: { 'Accept': 'application/json' }, cf: { cacheTtl: 0 } });
      } catch (e) {
        return respuesta({ error: 'No se pudo consultar el servidor de la DTPR' }, 502, origen);
      }
      if (!r.ok) return respuesta({ error: `El servidor de la DTPR respondió ${r.status}` }, 502, origen);
      datos = new Response(await r.text(), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${CACHE_SEG}` } });
      ctx.waitUntil(cache.put(clave, datos.clone()));
    }
    return respuesta(await datos.text(), 200, origen, { 'Cache-Control': `public, max-age=${CACHE_SEG}` });
  }
};
