// =====================================================================
// Paraderos, horarios y trazados oficiales de buses — Copiapó (DTPR)
// ---------------------------------------------------------------------
// Lee las tablas limpias de la app Red Regional (DTPR – Subsecretaría de
// Transportes), descargadas en el proyecto RutasRedRegional, y genera:
//   - paraderos con las líneas y sentidos que pasan por cada uno;
//   - horario de operación (primer y último bus) por línea, sentido y tipo
//     de día, con el calendario y sus feriados;
//   - los trazados oficiales, y una comparación con los trazados propios
//     (inputs/RutaBusesV2.geojson);
//   - la distancia de cada manzana del Atlas al paradero más cercano.
// La flota de Copiapó es 100 % eléctrica.
//
// Uso (desde la raíz del repositorio):
//   node scripts/paraderos.mjs
// Entradas:
//   ../RutasRedRegional/datos/copiapo/*.csv (fuera de este repositorio)
//   inputs/RutaBusesV2.geojson, inputs/manzanas_3d.geojson
// Salidas:
//   inputs/paraderos.geojson         (647 paraderos)
//   inputs/horarios_buses.json       (horarios, calendario, feriados, comparación de trazados)
//   inputs/trazados_dtpr.geojson     (24 trazados oficiales)
//   inputs/recorridos_oficiales.geojson (los trazados oficiales con el formato de RutaBusesV2:
//                                       linea, direccion = sentido oficial, de, a y frecuencia; los usa Rutas_Buses.html)
//   inputs/paraderos_manzanas.json   (por manzana del Atlas: distancia al paradero más cercano)
// =====================================================================

import fs from 'node:fs';

const ORIGEN = '../RutasRedRegional/datos/copiapo';
const leerCSV = f => {
  const t = fs.readFileSync(`${ORIGEN}/${f}`, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
  const cab = t[0].split(';');
  return t.slice(1).map(l => { const a = l.split(';'); return Object.fromEntries(cab.map((k, i) => [k, (a[i] || '').trim()])); });
};
const nombreLinea = l => 'Línea ' + l.replace(/^L/, '');               // L10 → Línea 10
const SENTIDO = { I: 'Ida', R: 'Regreso' };

// Proyección local en metros
const R = 6371008.8, COS = Math.cos(-27.38 * Math.PI / 180);
const aM = ([lon, lat]) => [R * lon * Math.PI / 180 * COS, R * lat * Math.PI / 180];
const distSeg = ([px, py], [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const distALinea = (p, pts) => { let d = Infinity; for (let i = 1; i < pts.length; i++) d = Math.min(d, distSeg(p, pts[i - 1], pts[i])); return d; };
const red6 = v => Math.round(v * 1e6) / 1e6;

// ---------------------------------------------------------------------
// Paraderos y qué recorridos pasan por cada uno
// ---------------------------------------------------------------------
const paraderos = leerCSV('paraderos.csv');
const porParadero = {};
for (const r of leerCSV('recorrido_paraderos.csv')) {
  (porParadero[r.codigo_paradero] ||= new Set()).add(`${r.linea}|${r.sentido}`);
}
const featuresParaderos = paraderos.map(p => ({
  type: 'Feature',
  properties: {
    c: p.codigo, n: p.nombre,
    // recorridos que se detienen aquí: "L1|Ida", "L12|Regreso"…
    r: [...(porParadero[p.codigo] || [])].sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)) || a.localeCompare(b))
  },
  geometry: { type: 'Point', coordinates: [red6(+p.longitud), red6(+p.latitud)] }
}));

// ---------------------------------------------------------------------
// Horarios por línea y sentido
// ---------------------------------------------------------------------
const lineas = {};
for (const h of leerCSV('recorridos_horarios.csv')) {
  const L = lineas[nombreLinea(h.linea)] ||= { codigo: h.linea, color: h.color, sentidos: {} };
  const s = L.sentidos[h.sentido] ||= { destino: h.destino, paraderos: +h.n_paraderos, trazado: h.trazado_id, horario: {} };
  s.horario[h.tipo_dia_cod] = [h.hora_inicio, h.hora_fin];
}
const calendario = leerCSV('calendario.csv').map(c => ({ cod: c.tipo_dia_cod, nombre: c.tipo_dia, desde: c.desde, hasta: c.hasta,
  dias: ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'].filter(d => c[d] === '1') }));
const excepciones = leerCSV('calendario_excepciones.csv').map(e => ({ cod: e.tipo_dia_cod, fecha: e.fecha, tipo: e.tipo_excepcion }));

// ---------------------------------------------------------------------
// Trazados oficiales
// ---------------------------------------------------------------------
const puntos = {};
for (const t of leerCSV('trazados.csv')) (puntos[t.trazado_id] ||= []).push([+t.orden, red6(+t.longitud), red6(+t.latitud)]);
const trazados = Object.entries(puntos).map(([id, pts]) => {
  const [l, s] = id.split('_');
  return { type: 'Feature', properties: { id, linea: nombreLinea(l), sentido: SENTIDO[s] || s },
    geometry: { type: 'LineString', coordinates: pts.sort((a, b) => a[0] - b[0]).map(([, x, y]) => [x, y]) } };
});

// ---------------------------------------------------------------------
// Comparación con los trazados propios (RutaBusesV2)
// Para cada recorrido propio se busca el oficial de la misma línea que mejor calza
// (resuelve diferencias de nombre de sentido, como A/B en la Línea 6).
// ---------------------------------------------------------------------
const propios = JSON.parse(fs.readFileSync('inputs/RutaBusesV2.geojson', 'utf8')).features;
const lineasDe = g => g.type === 'LineString' ? [g.coordinates] : g.coordinates;
const paraderoPorCodigo = Object.fromEntries(featuresParaderos.map(f => [f.properties.c, aM(f.geometry.coordinates)]));
const paraderosDeRecorrido = {};
for (const r of leerCSV('recorrido_paraderos.csv')) (paraderosDeRecorrido[`${r.linea}|${r.sentido}`] ||= []).push(r.codigo_paradero);
const comparacion = [];
for (const f of propios) {
  const ptsPropio = lineasDe(f.geometry).flatMap(l => l).map(aM);
  const oficiales = trazados.filter(t => t.properties.linea === f.properties.linea);
  let mejor = null;
  for (const t of oficiales) {
    const ptsOf = t.geometry.coordinates.map(aM);
    // % del trazado propio que queda a menos de 40 m del oficial
    const cerca = ptsPropio.filter(p => distALinea(p, ptsOf) <= 40).length / ptsPropio.length;
    // Paraderos oficiales de ese recorrido que quedan lejos (más de 40 m) del trazado propio
    const codigos = paraderosDeRecorrido[`${t.properties.id.split('_')[0]}|${t.properties.sentido}`] || [];
    const lejos = codigos.filter(c => paraderoPorCodigo[c] && distALinea(paraderoPorCodigo[c], ptsPropio) > 40);
    const maxDesvio = Math.max(...ptsPropio.map(p => distALinea(p, ptsOf)));
    if (!mejor || cerca > mejor.coincide) mejor = { oficial: t.properties.id, sentido_oficial: t.properties.sentido, coincide: cerca, paraderos: codigos.length, paraderos_lejos: lejos.length, desvio_max_m: Math.round(maxDesvio) };
  }
  comparacion.push({ linea: f.properties.linea, sentido_propio: f.properties.direccion, ...mejor, coincide: Math.round(100 * mejor.coincide) });
}

// ---------------------------------------------------------------------
// Recorridos oficiales con el formato de RutaBusesV2 (para Rutas_Buses.html)
// Geometría y sentido: DTPR. Desde / hasta y frecuencia: del recorrido propio equivalente
// (según la comparación); si no hay, desde / hasta salen de los destinos oficiales.
// ---------------------------------------------------------------------
const recorridosOficiales = trazados.map(t => {
  const { id, linea, sentido } = t.properties;
  const eq = comparacion.filter(c => c.oficial === id).sort((a, b) => b.coincide - a.coincide)[0];
  const propio = eq && propios.find(f => f.properties.linea === linea && f.properties.direccion === eq.sentido_propio);
  const sentidos = (lineas[linea] || {}).sentidos || {};
  const otro = sentido === 'Ida' ? 'Regreso' : 'Ida';
  const pp = propio ? propio.properties : {};
  return { type: 'Feature', properties: {
      id, linea, direccion: sentido,
      de: pp.de || (sentidos[otro] || {}).destino || '', a: pp.a || (sentidos[sentido] || {}).destino || '',
      frecuencia: pp.frecuencia || '', fuente: 'DTPR' },
    geometry: t.geometry };
});

// ---------------------------------------------------------------------
// Distancia de cada manzana del Atlas al paradero más cercano
// ---------------------------------------------------------------------
function centro(g) {
  const polis = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  let mejor = null, mejorA = -1;
  for (const p of polis) {
    const r = p[0]; let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const f = r[j][0] * r[i][1] - r[i][0] * r[j][1]; a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f; }
    if (Math.abs(a) > mejorA) { mejorA = Math.abs(a); mejor = a ? [cx / (3 * a), cy / (3 * a)] : r[0]; }
  }
  return mejor;
}
const ptsParaderos = featuresParaderos.map(f => ({ c: f.properties.c, p: aM(f.geometry.coordinates) }));
const manzanasAtlas = JSON.parse(fs.readFileSync('inputs/manzanas_3d.geojson', 'utf8')).features.filter(f => !f.properties.sinPoblacion);
const porManzana = {}, bandas = { menos_200: 0, entre_200_400: 0, mas_400: 0, poblacion: 0, tp_lejos_400: 0 };
for (const f of manzanasAtlas) {
  const c = aM(centro(f.geometry));
  let d = Infinity, cod = null;
  for (const q of ptsParaderos) { const x = Math.hypot(c[0] - q.p[0], c[1] - q.p[1]); if (x < d) { d = x; cod = q.c; } }
  porManzana[f.properties.id] = [Math.round(d), cod];
  const per = f.properties.per || 0;
  bandas.poblacion += per;
  bandas[d < 200 ? 'menos_200' : d <= 400 ? 'entre_200_400' : 'mas_400'] += per;
}

// ---------------------------------------------------------------------
// Salidas
// ---------------------------------------------------------------------
const fuente = 'Datos: app Red Regional, DTPR – Subsecretaría de Transportes. Calendario vigente del ' +
  `${calendario[0].desde.replace(/(\d{4})(\d\d)(\d\d)/, '$3-$2-$1')} al ${calendario[0].hasta.replace(/(\d{4})(\d\d)(\d\d)/, '$3-$2-$1')}.`;
fs.writeFileSync('inputs/paraderos.geojson', JSON.stringify({ type: 'FeatureCollection', metadata: { fuente }, features: featuresParaderos }));
fs.writeFileSync('inputs/trazados_dtpr.geojson', JSON.stringify({ type: 'FeatureCollection', metadata: { fuente }, features: trazados }));
fs.writeFileSync('inputs/recorridos_oficiales.geojson', JSON.stringify({ type: 'FeatureCollection', metadata: { fuente }, features: recorridosOficiales }));
fs.writeFileSync('inputs/horarios_buses.json', JSON.stringify({
  fuente, flota: 'Flota 100 % eléctrica', generado: new Date().toISOString().slice(0, 10),
  calendario, excepciones, lineas, comparacion_trazados: comparacion
}));
fs.writeFileSync('inputs/paraderos_manzanas.json', JSON.stringify({ manzanas: porManzana, totales: { CP: bandas } }));

// Reporte
console.log(`Paraderos: ${featuresParaderos.length} · sin recorrido asignado: ${featuresParaderos.filter(f => !f.properties.r.length).length}`);
console.log(`Líneas: ${Object.keys(lineas).length} · trazados oficiales: ${trazados.length}`);
console.log('\nComparación de trazados (propio frente a oficial DTPR):');
console.table(comparacion.map(c => ({ línea: c.linea, propio: c.sentido_propio, oficial: c.oficial, 'coincide %': c.coincide, 'desvío máx. m': c.desvio_max_m, 'paraderos lejos': `${c.paraderos_lejos} de ${c.paraderos}` })));
const pct = k => (100 * bandas[k] / bandas.poblacion).toFixed(1) + ' %';
console.log(`\nDistancia al paradero (Copiapó, ${bandas.poblacion} personas): < 200 m ${pct('menos_200')} · 200–400 m ${pct('entre_200_400')} · > 400 m ${pct('mas_400')}`);
console.log('\nRecorridos oficiales (formato RutaBusesV2):');
console.table(recorridosOficiales.map(f => ({ línea: f.properties.linea, sentido: f.properties.direccion, desde: f.properties.de, hasta: f.properties.a, frecuencia: f.properties.frecuencia })));
for (const f of ['paraderos.geojson', 'trazados_dtpr.geojson', 'recorridos_oficiales.geojson', 'horarios_buses.json', 'paraderos_manzanas.json'])
  console.log(`Generado: inputs/${f} (${Math.round(fs.statSync('inputs/' + f).size / 1024)} KB)`);
