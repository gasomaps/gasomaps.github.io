import * as maplibregl from './lib/maplibre-gl.mjs';
import { estado } from './horario.js';

const $ = id => document.getElementById(id);
const CARBURANTES = { g95: 'Gasolina 95', g98: 'Gasolina 98', diesel: 'Diésel', dieselplus: 'Diésel premium' };
const POR_PAGINA = 20;
const oscuro = matchMedia('(prefers-color-scheme: dark)');
const ancho = matchMedia('(min-width: 900px)');
const esAndroid = /Android/i.test(navigator.userAgent);

// Only preferences are remembered. The location lives in `centro` and disappears on closing.
const ajustes = { carburante: '', km: 10, abiertas: true };
try { Object.assign(ajustes, JSON.parse(localStorage.getItem('ajustes') || '{}')); } catch { /* private mode */ }
if (!CARBURANTES[ajustes.carburante]) ajustes.carburante = '';
ajustes.km = limitarKm(ajustes.km);
const guardar = () => { try { localStorage.setItem('ajustes', JSON.stringify(ajustes)); } catch { /* private mode */ } };

let datos = null;       // { fecha, descargado, estaciones: [...] }
let centro = null;      // { lat, lon, esUsuario }
let ubicando = false;
let errorUbicacion = '';
let errorDatos = false;
let mostradas = POR_PAGINA;
let elegida = null;
let mapa = null;
let puntoYo = null;
let cortes = [0, 0];

function limitarKm(v) { return Math.min(100, Math.max(1, Math.round(Number(v)) || 10)); }
const euros = p => p.toFixed(3).replace('.', ',');
const kms = d => `${d.toFixed(1).replace('.', ',')} km`;

// All station text goes through textContent, never as HTML.
function el(etiqueta, props = {}, ...hijos) {
  const n = Object.assign(document.createElement(etiqueta), props);
  n.append(...hijos.filter(h => h !== null && h !== undefined));
  return n;
}

const MENORES = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'en', 'a', 'al', 'km', 'da', 'do', 'dos', 'das', 'i']);
function bonito(t) {
  return t.toLowerCase().split(/\s+/).map((p, i) => {
    if (/\d/.test(p)) return p.toUpperCase();
    if (/^s\/n/.test(p)) return p;
    if (i && MENORES.has(p.replace(/[.,]/g, ''))) return p;
    return p.replace(/(^|[-/(.'’])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  }).join(' ');
}
const marca = t => (t.length <= 3 ? t : bonito(t)) || 'Sin nombre';

function distancia(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

async function cargarDatos() {
  errorDatos = false;
  try {
    const r = await fetch('datos/precios.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    const campos = j.campos.split(',');
    datos = { ...j, estaciones: j.estaciones.map(f => Object.fromEntries(campos.map((c, i) => [c, f[i]]))) };
  } catch (e) {
    console.error('No se pudieron cargar los precios', e);
    errorDatos = true;
  }
  pintarFecha();
  actualizar();
}

function pintarFecha() {
  if (!datos) return;
  const horas = (Date.now() - Date.parse(datos.descargado)) / 36e5;
  const [dia, h] = datos.fecha.split(' ');
  const cuando = `${dia} a las ${h.split(':').slice(0, 2).join(':')}`;
  $('fecha').textContent = `Precios del ${cuando} (hora peninsular).`;
  $('aviso').hidden = horas < 6;
  $('aviso').textContent = `No hay precios más recientes. Estos son los últimos guardados: ${cuando}.`;
}

// ---------- Nearby stations ----------
function buscar() {
  const c = ajustes.carburante;
  if (!datos || !centro || !c) return null;
  const enRadio = [];
  for (const e of datos.estaciones) {
    if (!e[c] || Math.abs(e.lat - centro.lat) > ajustes.km / 110) continue;
    const km = distancia(centro, e);
    if (km <= ajustes.km) enRadio.push({ e, km, st: estado(e.horario, e.provincia) });
  }
  enRadio.sort((a, b) => a.e[c] - b.e[c] || a.km - b.km);
  const visibles = ajustes.abiertas ? enRadio.filter(x => x.st.tipo !== 'cerrada') : enRadio;
  const media = enRadio.reduce((s, x) => s + x.e[c], 0) / enRadio.length;
  // The big card needs certainty: prefer a station that is surely open.
  const mejor = visibles.find(x => x.st.tipo === 'abierta') || visibles[0];
  return { enRadio, visibles, media, mejor };
}

function rutas(e) {
  const d = `${e.lat},${e.lon}`;
  const enlace = (href, texto) => el('a', { href, target: '_blank', rel: 'noopener', textContent: texto });
  const google = enlace(`https://www.google.com/maps/dir/?api=1&destination=${d}&travelmode=driving`, esAndroid ? 'Cómo llegar' : 'Google Maps');
  const apple = esAndroid ? null : enlace(`https://maps.apple.com/?daddr=${d}&dirflg=d`, 'Apple Maps');
  return el('div', { className: 'rutas' }, apple, google);
}

function tarjetaVacia(titulo, texto, ...botones) {
  return el('div', { className: 'vacio' }, el('h1', { textContent: titulo }), texto ? el('p', { textContent: texto }) : null, ...botones);
}
const boton = (texto, onclick, className = 'principal') => el('button', { type: 'button', className, textContent: texto, onclick });
const botonMapa = () => boton('Elegir zona en el mapa', () => irA('mapa'), 'secundario');

function pintarLista() {
  const res = buscar();
  const caja = $('resultado');
  const c = ajustes.carburante;
  $('lista').replaceChildren();
  $('mas').hidden = true;
  document.querySelector('.opcion').hidden = !res || !res.enRadio.length;

  if (errorDatos) return caja.replaceChildren(tarjetaVacia('No se han podido cargar los precios', 'Comprueba tu conexión e inténtalo otra vez.', boton('Reintentar', cargarDatos)));
  if (!datos) return caja.replaceChildren(tarjetaVacia('Cargando precios…', ''));
  if (!c) return caja.replaceChildren(tarjetaVacia('¿Qué carburante usas?', 'Elígelo arriba. Solo tendrás que hacerlo una vez.'));
  if (ubicando) return caja.replaceChildren(tarjetaVacia('Buscando dónde estás…', ''));
  if (!centro) {
    return caja.replaceChildren(errorUbicacion
      ? tarjetaVacia('No sé dónde estás', errorUbicacion, boton('Reintentar', ubicar), botonMapa())
      : tarjetaVacia('Las más baratas cerca de ti', 'Tu ubicación se usa solo en este dispositivo.', boton('Usar mi ubicación', ubicar), botonMapa()));
  }
  if (!res.visibles.length) {
    const cerradas = res.enRadio.length;
    return caja.replaceChildren(tarjetaVacia(
      cerradas ? 'Todas están cerradas ahora' : `No hay ${CARBURANTES[c].toLowerCase()} a menos de ${ajustes.km} km`,
      cerradas ? `Hay ${cerradas} en tu radio. Amplíalo o muestra también las cerradas.` : 'Amplía el radio para ver más gasolineras.',
      ajustes.km < 100 ? boton(`Ampliar a ${Math.min(100, ajustes.km * 2)} km`, () => cambiarKm(ajustes.km * 2)) : null));
  }

  const { mejor, visibles, media, enRadio } = res;
  const dif = Math.round((media - mejor.e[c]) * 1000) / 10;
  caja.replaceChildren(el('article', { className: 'mejor' },
    el('h1', { textContent: marca(mejor.e.rotulo) }),
    el('div', { className: 'cifra' }, euros(mejor.e[c]), el('small', { textContent: ' €/l' })),
    enRadio.length > 1 && dif >= 0.1 ? el('p', { className: 'ahorro', textContent: `${String(dif).replace('.', ',')} céntimos por litro menos que la media de la zona` }) : null,
    el('p', {}, `A ${kms(mejor.km)} · `, el('span', { className: mejor.st.tipo, textContent: mejor.st.texto })),
    el('p', { textContent: `${bonito(mejor.e.direccion)}, ${mejor.e.municipio}` }),
    rutas(mejor.e)));

  const resto = visibles.filter(x => x !== mejor);
  $('lista').append(...resto.slice(0, mostradas).map(({ e, km, st }) => el('li', {},
    el('button', { type: 'button', onclick: () => { irA('mapa'); abrirFicha(e, true); } },
      el('b', { textContent: marca(e.rotulo) }),
      el('span', { className: 'precio', textContent: euros(e[c]) }),
      el('span', { className: 'detalle' }, `${kms(km)} · ${e.municipio} · `, el('span', { className: st.tipo, textContent: st.texto }))))));
  $('mas').hidden = resto.length <= mostradas;
}

// ---------- Location ----------
function ubicar() {
  if (!navigator.geolocation) { errorUbicacion = 'Este navegador no permite conocer tu ubicación. Elige una zona en el mapa.'; return pintarLista(); }
  ubicando = true;
  errorUbicacion = '';
  pintarLista();
  navigator.geolocation.getCurrentPosition(p => {
    ubicando = false;
    fijarCentro(p.coords.latitude, p.coords.longitude, true);
  }, err => {
    ubicando = false;
    errorUbicacion = err.code === 1
      ? 'El permiso de ubicación está desactivado. Actívalo en los ajustes del navegador o elige una zona en el mapa.'
      : 'No se ha podido obtener tu ubicación. Inténtalo de nuevo o elige una zona en el mapa.';
    irA('cerca');
    pintarLista();
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

function fijarCentro(lat, lon, esUsuario) {
  centro = { lat, lon, esUsuario };
  mostradas = POR_PAGINA;
  cerrarFicha();
  actualizar();
  encuadrar();
}

// ---------- Map ----------
function circulo() {
  if (!centro) return { type: 'FeatureCollection', features: [] };
  const puntos = [];
  const dLat = ajustes.km / 111.195;
  const dLon = dLat / Math.cos(centro.lat * Math.PI / 180);
  for (let i = 0; i <= 72; i++) {
    const a = i * Math.PI / 36;
    puntos.push([centro.lon + dLon * Math.cos(a), centro.lat + dLat * Math.sin(a)]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [puntos] } };
}

let pintado = {};       // what the map currently shows
function puntosMapa() {
  pintado = { datos, carburante: ajustes.carburante };
  const c = ajustes.carburante || 'g95';
  const features = [];
  for (const e of datos?.estaciones || []) {
    if (!e[c]) continue;
    features.push({ type: 'Feature', id: e.id, geometry: { type: 'Point', coordinates: [e.lon, e.lat] }, properties: { id: e.id, p: e[c], t: euros(e[c]) } });
  }
  const orden = features.map(f => f.properties.p).sort((a, b) => a - b);
  cortes = orden.length ? [orden[Math.floor(orden.length / 3)], orden[Math.floor(orden.length * 2 / 3)]] : [1, 2];
  return { type: 'FeatureCollection', features };
}

const color = nombre => getComputedStyle(document.documentElement).getPropertyValue(nombre).trim();
const estiloMapa = () => `https://tiles.openfreemap.org/styles/${oscuro.matches ? 'dark' : 'positron'}`;
const colorPrecio = () => ['step', ['get', 'p'], color('--barato'), cortes[0], color('--medio'), cortes[1], color('--caro')];

function capas() {
  if (mapa.getSource('gasolineras')) return;
  // Countries and seas in Spanish; towns with their local name (Leioa, not Lejona).
  for (const l of mapa.getStyle().layers) {
    if (l.type === 'symbol' && JSON.stringify(l.layout?.['text-field'] || '').includes('name')) {
      const local = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
      mapa.setLayoutProperty(l.id, 'text-field', /country|water_name/.test(l.id) ? ['coalesce', ['get', 'name:es'], local] : local);
    }
  }
  mapa.addSource('radio', { type: 'geojson', data: circulo() });
  mapa.addSource('gasolineras', { type: 'geojson', data: puntosMapa() });
  mapa.addLayer({ id: 'radio-fondo', type: 'fill', source: 'radio', paint: { 'fill-color': color('--marca'), 'fill-opacity': 0.08 } });
  mapa.addLayer({ id: 'radio-borde', type: 'line', source: 'radio', paint: { 'line-color': color('--marca'), 'line-width': 2 } });
  mapa.addLayer({
    id: 'puntos', type: 'circle', source: 'gasolineras',
    layout: { 'circle-sort-key': ['-', 0, ['get', 'p']] },
    paint: {
      'circle-color': colorPrecio(),
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 1.8, 8, 4, 12, 8, 16, 11],
      'circle-stroke-color': color('--caja'),
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, 0, 9, 1, 13, 2]
    }
  });
  mapa.addLayer({
    id: 'precios', type: 'symbol', source: 'gasolineras', minzoom: 11,
    layout: { 'text-field': ['get', 't'], 'text-font': ['Noto Sans Regular'], 'text-size': 14, 'text-offset': [0, 1], 'text-anchor': 'top', 'symbol-sort-key': ['get', 'p'] },
    paint: { 'text-color': color('--texto'), 'text-halo-color': color('--caja'), 'text-halo-width': 2 }
  });
  pintarLeyenda();
}

function pintarLeyenda() {
  const tramo = (v, t) => { const i = el('i'); i.style.background = `var(${v})`; return el('span', {}, i, t); };
  $('leyenda').replaceChildren(
    tramo('--barato', `< ${euros(cortes[0])}`), tramo('--medio', 'medio'), tramo('--caro', `≥ ${euros(cortes[1])}`));
}

function crearMapa() {
  try {
    mapa = new maplibregl.Map({
      container: 'mapa', style: estiloMapa(), bounds: [[-9.6, 35.8], [4.4, 43.9]], fitBoundsOptions: { padding: 10 },
      locale: { 'NavigationControl.ZoomIn': 'Acercar', 'NavigationControl.ZoomOut': 'Alejar', 'AttributionControl.ToggleAttribution': 'Créditos del mapa', 'Map.Title': 'Mapa' },
      attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, touchPitch: false
    });
  } catch (e) {
    console.error('Mapa no disponible', e);
    $('mapa').textContent = 'Este dispositivo no puede mostrar el mapa.';
    return;
  }
  mapa.touchZoomRotate.disableRotation();
  mapa.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  mapa.on('error', e => console.warn('Mapa:', e.error?.message));
  mapa.on('style.load', capas);
  mapa.on('click', ev => {
    if (!mapa.getLayer('puntos')) return;
    // A generous square around the finger; the nearest station wins.
    const { x, y } = ev.point;
    const cerca = mapa.queryRenderedFeatures([[x - 14, y - 14], [x + 14, y + 14]], { layers: ['puntos', 'precios'] });
    let mejor = null, min = Infinity;
    for (const f of cerca) {
      const p = mapa.project(f.geometry.coordinates);
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < min) { min = d; mejor = f; }
    }
    if (!mejor) return cerrarFicha();
    const e = datos.estaciones.find(s => s.id === mejor.properties.id);
    abrirFicha(e);
    // If the card covers the station just tapped, slide the map up.
    const p = mapa.project([e.lon, e.lat]);
    const f = $('ficha');
    const tapado = p.y - (f.offsetTop - 45);
    if (tapado > 0 && p.x < f.offsetLeft + f.offsetWidth) mapa.panBy([0, tapado], { duration: 250 });
  });
  mapa.on('mousemove', ev => {
    if (mapa.getLayer('puntos')) mapa.getCanvas().style.cursor = mapa.queryRenderedFeatures(ev.point, { layers: ['puntos'] }).length ? 'pointer' : '';
  });
  oscuro.addEventListener('change', () => mapa.setStyle(estiloMapa(), { diff: false }));
}

function pintarMapa() {
  if (!mapa) return;
  if (centro?.esUsuario) {
    puntoYo ||= new maplibregl.Marker({ element: el('div', { className: 'punto-yo', title: 'Estás aquí' }) });
    puntoYo.setLngLat([centro.lon, centro.lat]).addTo(mapa);
  }
  if (!mapa.getSource('gasolineras')) return;
  mapa.getSource('radio').setData(circulo());
  // Rebuilding 11,000 points is slow, so only do it when prices or fuel change.
  if (pintado.datos === datos && pintado.carburante === ajustes.carburante) return;
  mapa.getSource('gasolineras').setData(puntosMapa());
  mapa.setPaintProperty('puntos', 'circle-color', colorPrecio());
  pintarLeyenda();
}

function encuadrar() {
  if (!mapa || !centro) return;
  const c = circulo().geometry.coordinates[0];
  const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
  mapa.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 24, duration: 0 });
}

function abrirFicha(e, mover) {
  if (!e) return;
  elegida = e;
  const st = estado(e.horario, e.provincia);
  const precios = el('dl');
  for (const [k, nombre] of Object.entries(CARBURANTES)) {
    if (!e[k]) continue;
    const cl = k === ajustes.carburante ? 'elegido' : '';
    precios.append(el('dt', { className: cl, textContent: nombre }), el('dd', { className: cl, textContent: `${euros(e[k])} €/l` }));
  }
  const cerrar = el('button', { type: 'button', className: 'cerrar', textContent: '×', onclick: cerrarFicha });
  cerrar.setAttribute('aria-label', 'Cerrar');
  $('ficha').replaceChildren(
    el('header', {}, el('h2', { textContent: marca(e.rotulo) }), cerrar),
    el('p', { textContent: `${bonito(e.direccion)}, ${e.municipio}` }),
    el('p', {}, el('span', { className: st.tipo, textContent: st.texto }), centro ? ` · a ${kms(distancia(centro, e))}` : ''),
    el('p', { textContent: `Horario oficial: ${e.horario || 'sin indicar'}` }),
    precios, rutas(e));
  $('ficha').hidden = false;
  $('leyenda').hidden = true;
  if (mover && mapa) mapa.jumpTo({ center: [e.lon, e.lat], zoom: Math.max(mapa.getZoom(), 14), padding: { bottom: ancho.matches ? 0 : 200, top: 0, left: 0, right: 0 } });
}
function cerrarFicha() {
  elegida = null;
  $('ficha').hidden = true;
  $('leyenda').hidden = false;
  mapa?.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
}

// ---------- Controls ----------
function irA(vista) {
  document.body.dataset.vista = vista;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-current', b.dataset.ir === vista);
}
function pintarControles() {
  for (const b of document.querySelectorAll('[data-carburante]')) b.setAttribute('aria-pressed', b.dataset.carburante === ajustes.carburante);
  $('radio').value = $('km').value = ajustes.km;
  $('abiertas').checked = ajustes.abiertas;
}
function actualizar() {
  pintarControles();
  pintarLista();
  pintarMapa();
  if (elegida) abrirFicha(elegida);
}
function cambiarKm(v) {
  ajustes.km = limitarKm(v);
  mostradas = POR_PAGINA;
  guardar();
  pintarControles();
  pintarLista();
  mapa?.getSource('radio')?.setData(circulo());
  encuadrar();
}

document.querySelectorAll('[data-carburante]').forEach(b => b.addEventListener('click', () => {
  ajustes.carburante = b.dataset.carburante;
  mostradas = POR_PAGINA;
  guardar();
  actualizar();
}));
$('radio').addEventListener('input', e => cambiarKm(e.target.value));
$('km').addEventListener('change', e => cambiarKm(e.target.value));
$('abiertas').addEventListener('change', e => { ajustes.abiertas = e.target.checked; guardar(); pintarLista(); });
$('mas').addEventListener('click', () => { mostradas += POR_PAGINA; pintarLista(); });
$('ubicar').addEventListener('click', ubicar);
$('aqui').addEventListener('click', () => {
  if (!mapa) return;
  const c = mapa.getCenter();
  errorUbicacion = '';
  fijarCentro(c.lat, c.lng, false);
  irA('cerca');
});
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => irA(b.dataset.ir)));
// Coming back to the app later: refresh prices and opening status.
let ultimaCarga = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (Date.now() - ultimaCarga > 30 * 60000) { ultimaCarga = Date.now(); cargarDatos(); } else pintarLista();
});

irA('cerca');
pintarControles();
pintarLista();
crearMapa();
cargarDatos();
// If permission was already granted, go straight to the answer.
navigator.permissions?.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted' && !centro) ubicar(); }).catch(() => {});
