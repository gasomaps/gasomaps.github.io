import * as maplibregl from './lib/maplibre-gl.mjs';
import { estado } from './horario.js';
import { crearCarretera } from './carretera.js';
import { crearIndice, buscarTexto, crearPueblos, puebloExacto } from './buscador.js';

const $ = id => document.getElementById(id);
const CARBURANTES = { g95: 'Gasolina 95', g98: 'Gasolina 98', diesel: 'Diésel', dieselplus: 'Diésel premium' };
// Shown on the station card only when it sells them. The Ministry gives gas and hydrogen per kilo.
const OTROS = {
  dr: ['Diésel renovable', 'l'], gr: ['Gasolina renovable', 'l'], p95: ['Gasolina 95 premium', 'l'], e10: ['Gasolina 95 E10', 'l'], e25: ['Gasolina 95 E25', 'l'], e85: ['Gasolina 95 E85', 'l'],
  e98: ['Gasolina 98 E10', 'l'], bd: ['Biodiésel', 'l'], bet: ['Bioetanol', 'l'], glp: ['GLP (autogás)', 'l'], gnc: ['Gas natural (GNC)', 'kg'], gnl: ['Gas natural licuado (GNL)', 'kg'],
  bgc: ['Biogás comprimido', 'kg'], bgl: ['Biogás licuado', 'kg'], h2: ['Hidrógeno', 'kg'], gob: ['Gasóleo B (agrícola)', 'l'], adb: ['AdBlue', 'l']
};
const POR_PAGINA = 20;
const KM_MAX = 50;       // farthest station ever listed
const KM_OPCIONES = 25;  // best options stay within this, unless there is nothing
const DISTANCIAS = [5, 10, 25, 50];
const oscuro = matchMedia('(prefers-color-scheme: dark)');
const esOscuro = () => document.documentElement.dataset.tema === 'oscuro';
const ancho = matchMedia('(min-width: 900px)');
const esAndroid = /Android/i.test(navigator.userAgent);
const esApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// Only preferences are remembered. The location lives in `centro` and disappears on closing.
const ajustes = { carburante: '', modo: 'opciones', listaKm: 10, abiertas: true };
try { Object.assign(ajustes, JSON.parse(localStorage.getItem('ajustes') || '{}')); } catch { /* private mode */ }
if (!CARBURANTES[ajustes.carburante]) ajustes.carburante = '';
// The app always opens on the best options, with the last fuel used.
ajustes.modo = 'opciones';
if (!DISTANCIAS.includes(ajustes.listaKm)) ajustes.listaKm = 10;
delete ajustes.km;
const guardar = () => { try { localStorage.setItem('ajustes', JSON.stringify(ajustes)); } catch { /* private mode */ } };

let datos = null;       // { fecha, descargado, estaciones: [...] }
let centro = null;      // { lat, lon, esUsuario }: where distances are measured from
let yo = null;          // last known position of the phone
let siguiendo = true;   // the map moves with the user until they drag it
let carretera = null;   // driving distances; null when switched off
let config = {};        // config.json: address of the route server and contact email
let ubicando = false;
let errorUbicacion = '';
let errorDatos = false;
let mostradas = POR_PAGINA;
let elegida = null;
let mapa = null;
let puntoYo = null;
let opciones = [];      // best stations by distance, nearest first
let kmMinimo = 0;       // distance to the nearest station considered
let minimo = 0;         // cheapest price among the stations considered
let idOpcion = null;    // the one shown big
let aMano = false;      // the user picked it; otherwise it is always the nearest
let pines = [];
let idsPines = '';
let clavePines = '';
let aro = null;            // ring around the station whose card is open
let indice = null;         // text index, built on the first search
let pueblos = null;
let verBusqueda = 3;
let cortes = [0, 0];

const euros = p => p.toFixed(3).replace('.', ',');
const kms = d => `${d.toFixed(1).replace('.', ',')} km`;
const minutos = m => { const t = Math.max(1, Math.round(m)); return t < 60 ? `${t} min` : `${Math.floor(t / 60)} h ${t % 60} min`; };
const corto = x => (x.min === undefined ? kms(x.km) : minutos(x.min));
const lejos = x => (x.min === undefined ? `${kms(x.km)}${carretera ? ' en línea recta' : ''}` : `${minutos(x.min)} · ${kms(x.km)}`);
// Distance to one station: by road if known, otherwise in a straight line.
function medir(e) {
  const recta = distancia(centro, e);
  const r = carretera?.ruta(e, centro);
  return { recta, km: r ? r.km : recta, min: r ? r.min : undefined, coste: r ? r.min : recta, sinCamino: r === null };
}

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

let ultimaCarga = 0;
async function cargarDatos() {
  ultimaCarga = Date.now();
  errorDatos = false;
  const primera = !datos;
  try {
    const r = await fetch('datos/precios.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    while (dedo) await new Promise(ok => setTimeout(ok, 200));   // never change the screen under a finger
    // Same prices as before, or an older saved copy: keep what is on screen.
    if (!datos || Date.parse(j.descargado) > Date.parse(datos.descargado)) {
      const campos = j.campos.split(',');
      indice = null;
      datos = { ...j, estaciones: j.estaciones.map(f => Object.fromEntries(campos.map((c, i) => [c, f[i]]))) };
      // The open card must show the new prices too.
      if (elegida) elegida = datos.estaciones.find(e => e.id === elegida.id) || elegida;
    }
  } catch (e) {
    console.error('No se pudieron cargar los precios', e);
    errorDatos = !datos;   // keep showing the prices we already have
  }
  pintarFecha();
  actualizar();
  pintarBusqueda();
  if (primera) encuadrar();
}

// New prices are published every quarter of an hour, sometimes in between too. Look for them every five
// minutes; every minute when they are due, and straight away when coming back to the app.
// If nothing changed the server answers with a few bytes.
function revisarPrecios(alVolver) {
  if (document.hidden) return;
  const min = 60000;
  const edad = datos ? Date.now() - Date.parse(datos.descargado) : 15 * min;
  const toca = edad >= 15 * min && edad < 30 * min;
  if (Date.now() - ultimaCarga >= (alVolver || toca ? 0.8 : 4.8) * min) cargarDatos();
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
  const cerca = [];
  for (const e of datos.estaciones) {
    if (!e[c] || Math.abs(e.lat - centro.lat) > KM_MAX / 110) continue;
    const m = medir(e);
    if (m.recta <= KM_MAX) cerca.push({ e, ...m, st: estado(e.horario, e.provincia) });
  }
  return cerca;
}

// Which stations to ask the route server about, chosen by straight line: the ten nearest, those with
// few cheaper ones closer than them, and the ones the price list is showing.
function candidatas(cerca) {
  const c = ajustes.carburante;
  const orden = cerca.filter(x => x.st.tipo !== 'cerrada' && x.e.dudosa !== 2).sort((a, b) => a.recta - b.recta);
  const cercanas = orden.some(x => x.recta <= KM_OPCIONES) ? orden.filter(x => x.recta <= KM_OPCIONES) : orden;
  const baratas = [];       // the four lowest prices seen so far
  const buenas = cercanas.filter((x, i) => {
    const entra = i < 10 || baratas.length < 4 || x.e[c] < baratas[3];
    baratas.push(x.e[c]);
    baratas.sort((a, b) => a - b).splice(4);
    return entra;
  }).slice(0, 45);
  const lista = ajustes.modo !== 'precio' ? [] : cerca.filter(x => x.recta <= ajustes.listaKm && !(ajustes.abiertas && x.st.tipo === 'cerrada'))
    .sort((a, b) => a.e[c] - b.e[c] || a.recta - b.recta).slice(0, 34);
  return [...new Set([...(elegida ? [elegida] : []), ...buenas.map(x => x.e), ...lista.map(x => x.e)])];
}

// From the nearest outwards, keep a station only if it is clearly cheaper than the previous one.
function mejores(cerca) {
  const mil = x => Math.round(x.e[ajustes.carburante] * 1000);
  cerca = cerca.filter(x => x.e.dudosa !== 2 && !x.sinCamino);
  let abiertas = cerca.filter(x => x.st.tipo === 'abierta');
  if (!abiertas.length) abiertas = cerca.filter(x => x.st.tipo !== 'cerrada');
  if (abiertas.some(x => x.recta <= KM_OPCIONES)) abiertas = abiertas.filter(x => x.recta <= KM_OPCIONES);
  // By road, compare only stations with a known time; minutes and straight kilometres do not mix.
  const porCarretera = abiertas.some(x => x.min !== undefined);
  if (porCarretera) abiertas = abiertas.filter(x => x.min !== undefined);
  const poco = porCarretera ? 2 : 1;       // 2 minutes or 1 km
  abiertas.sort((a, b) => a.coste - b.coste || mil(a) - mil(b));
  minimo = Math.min(...abiertas.map(mil));
  kmMinimo = abiertas[0]?.coste ?? 0;
  for (let salto = 30; ; salto += 10) {        // thousandths of a euro: 3 cents, more if there are too many
    const pasos = [];
    for (const x of abiertas) if (!pasos.length || mil(pasos[pasos.length - 1]) - mil(x) >= salto) pasos.push(x);
    // Barely further for a better price: the nearer one adds nothing.
    const buenas = pasos.filter((x, i) => !pasos[i + 1] || pasos[i + 1].coste - x.coste >= poco);
    if (buenas.length > 5) continue;
    // If the very cheapest is just a bit further than the last one, show it instead.
    const ultima = buenas[buenas.length - 1];
    const ganga = abiertas.find(x => mil(x) === minimo);
    if (buenas.length > 1 && mil(ultima) > minimo && ganga.coste - ultima.coste <= poco * 2) buenas[buenas.length - 1] = ganga;
    return buenas;
  }
}
function rutas(e) {
  // When the official position looks wrong, let the maps app find the address instead.
  const d = e.dudosa ? encodeURIComponent(`gasolinera ${marca(e.rotulo)}, ${bonito(e.direccion)}, ${e.municipio}`) : `${e.lat},${e.lon}`;
  return el('div', { className: 'rutas' }, el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${d}&travelmode=driving`, target: '_blank', rel: 'noopener', textContent: 'Cómo llegar' }));
}

function tarjetaVacia(titulo, texto, ...botones) {
  return el('div', { className: 'vacio' }, el('h1', { textContent: titulo }), texto ? el('p', { textContent: texto }) : null, ...botones);
}
const boton = (texto, onclick, className = 'principal') => el('button', { type: 'button', className, textContent: texto, onclick });
const botonMapa = () => boton('Elegir zona en el mapa', () => irA('mapa'), 'secundario');

// The big price rolls like a petrol pump when it changes.
const quieto = matchMedia('(prefers-reduced-motion: reduce)');
let cifra = null, precioCifra = '';
function pintarCifra(precio) {
  if (cifra && precio === precioCifra) return cifra;     // same price: do not cut a roll in progress
  const antes = quieto.matches ? '' : precioCifra;
  precioCifra = precio;
  cifra = el('div', { className: 'cifra' }, ...[...precio].map((n, i) => {
    const a = antes[i];
    if (!a || a === n || n === ',') return n;
    const paso = n > a ? 1 : -1;
    const tira = el('span', { className: 'tira' });
    for (let d = +a; d !== +n + paso; d += paso) tira.append(el('span', { textContent: d }));
    tira.setAttribute('aria-hidden', 'true');
    const hueco = el('span', { className: 'rueda' }, el('span', { className: 'fija', textContent: n }), tira);
    tira.animate([{ transform: 'none' }, { transform: `translateY(-${Math.abs(n - a)}em)` }],
      { duration: 450, easing: 'cubic-bezier(.2, .7, .2, 1)', fill: 'forwards' }).onfinish = () => hueco.replaceWith(n);
    return hueco;
  }), el('small', { textContent: ' €/l' }));
  return cifra;
}

function pintarLista() {
  listaDesde = centro;
  ultimaLista = Date.now();
  const cerca = buscar();
  const caja = $('resultado');
  const c = ajustes.carburante;
  const porPrecio = ajustes.modo === 'precio';
  opciones = cerca ? mejores(cerca) : [];
  if (!aMano || !opciones.some(x => x.e.id === idOpcion)) { aMano = false; idOpcion = opciones[0]?.e.id ?? null; }
  if (cerca?.length) carretera?.pedir(centro, candidatas(cerca), [ajustes.carburante, ajustes.modo, ajustes.listaKm, ajustes.abiertas, elegida?.id].join());
  pintarCarretera();
  marcarOpciones();
  $('lista').replaceChildren();
  $('lista').className = porPrecio ? 'filas' : 'filas opciones';
  $('mas').hidden = true;
  $('guia').hidden = true;
  document.querySelector('.modos').hidden = !cerca;
  document.body.classList.toggle('sin-sitio', !centro);   // nothing else can be used without a location
  $('filtros').hidden = !cerca || !porPrecio;

  if (errorDatos) return caja.replaceChildren(tarjetaVacia('No se han podido cargar los precios', 'Comprueba tu conexión e inténtalo otra vez.', boton('Reintentar', cargarDatos)));
  if (!datos) return caja.replaceChildren(tarjetaVacia('Cargando precios…', ''));
  if (!c) return caja.replaceChildren(tarjetaVacia('¿Qué carburante usas?', 'Podrás cambiarlo arriba cuando quieras.',
    el('div', { className: 'elegir' }, ...Object.entries(CARBURANTES).map(([k, nombre]) => boton(nombre, () => elegirCarburante(k))))));
  if (ubicando) return caja.replaceChildren(tarjetaVacia('Buscando dónde estás…', ''));
  if (!centro) {
    if (errorUbicacion === 'permiso') {
      return caja.replaceChildren(tarjetaVacia('Gasomaps necesita tu ubicación', 'Sin ella no puede decirte qué gasolineras tienes cerca. No se guarda, y no se envía a nadie sin preguntarte.',
        el('p', { className: 'como', textContent: 'Para activarla:' }), el('ol', {}, ...pasosPermiso().map(t => el('li', { textContent: t }))), boton('Ya la he activado', ubicar)));
    }
    return caja.replaceChildren(errorUbicacion
      ? tarjetaVacia('No encuentro dónde estás', errorUbicacion, boton('Reintentar', ubicar))
      : tarjetaVacia('Activa tu ubicación', 'Gasomaps la necesita para decirte qué gasolineras tienes cerca. No se guarda, y no se envía a nadie sin preguntarte.', boton('Activar ubicación', ubicar)));
  }
  if (!cerca.length) return caja.replaceChildren(tarjetaVacia(`No hay ${CARBURANTES[c].toLowerCase()} a menos de ${KM_MAX} km`, 'Prueba con otro carburante u otra zona.', botonMapa()));
  return porPrecio ? pintarPorPrecio(cerca) : pintarOpciones();
}

function etiqueta(i, corta) {
  const ultima = i === opciones.length - 1;
  const esMinimo = Math.round(opciones[i].e[ajustes.carburante] * 1000) === minimo;
  const cercana = opciones[0].coste - kmMinimo < 0.2 ? 'La más cercana' : 'La más cercana de estas';
  const texto = !i ? (!ultima ? cercana : esMinimo ? 'La más barata de la zona' : cercana)
    : ultima ? (esMinimo ? 'La más barata' : 'La más barata de estas') : '';
  // Inside the list, "of these" is understood.
  return texto ? el('span', { className: 'etiqueta', textContent: corta ? (i ? 'Más barata' : 'Más cercana') : texto }) : null;
}

function pintarOpciones() {
  const c = ajustes.carburante;
  if (!opciones.length) {
    return $('resultado').replaceChildren(tarjetaVacia('Todas están cerradas ahora', 'Puedes verlas igualmente en la lista por precio.',
      boton('Ver lista por precio', () => { ajustes.abiertas = false; cambiarModo('precio'); })));
  }
  const i = opciones.findIndex(x => x.e.id === idOpcion);
  const { e, st } = opciones[i];
  const ultima = opciones[opciones.length - 1];
  const centimos = (a, b) => String(Math.round((a.e[c] - b.e[c]) * 1000) / 10).replace('.', ',');
  const nota = i ? `${centimos(opciones[0], opciones[i])} céntimos por litro menos que la de ${corto(opciones[0])}`
    : opciones.length > 1 ? `A ${corto(ultima)} hay otra ${centimos(opciones[0], ultima)} céntimos más barata` : '';
  $('resultado').replaceChildren(el('article', { className: 'mejor' },
    etiqueta(i),
    el('h1', { textContent: marca(e.rotulo) }),
    pintarCifra(euros(e[c])),
    nota ? el('p', { className: 'ahorro', textContent: nota }) : null,
    el('p', {}, `A ${lejos(opciones[i])} · `, el('span', { className: st.tipo, textContent: st.texto })),
    el('p', { textContent: `${bonito(e.direccion)}, ${e.municipio}` }),
    rutas(e)));
  if (opciones.length < 2) return;
  $('guia').hidden = false;
  $('lista').append(...opciones.map((o, n) => {
    const b = el('button', { type: 'button', onclick: () => { elegirOpcion(o.e.id); $('cerca').scrollTo({ top: 0, behavior: quieto.matches ? 'auto' : 'smooth' }); } },
      el('b', {}, `A ${corto(o)}`, etiqueta(n, true)),
      el('span', { className: 'precio', textContent: euros(o.e[c]) }),
      el('span', { className: 'detalle', textContent: `${o.min === undefined ? '' : `${kms(o.km)} · `}${marca(o.e.rotulo)} · ${o.e.municipio}` }));
    b.setAttribute('aria-pressed', o.e.id === idOpcion);
    return el('li', {}, b);
  }));
}

function pintarPorPrecio(cerca) {
  const c = ajustes.carburante;
  const enRadio = cerca.filter(x => x.km <= ajustes.listaKm);
  const visibles = (ajustes.abiertas ? enRadio.filter(x => x.st.tipo !== 'cerrada') : enRadio).sort((a, b) => a.e[c] - b.e[c] || a.km - b.km);
  if (!visibles.length) {
    return $('resultado').replaceChildren(tarjetaVacia(
      enRadio.length ? 'Todas están cerradas ahora' : `No hay ninguna a menos de ${ajustes.listaKm} km`, 'Elige una distancia mayor para ver más gasolineras.'));
  }
  $('resultado').replaceChildren();
  $('lista').append(...visibles.slice(0, mostradas).map(({ e, st, ...m }) => el('li', {},
    el('button', { type: 'button', onclick: () => { irA('mapa'); abrirFicha(e, true); } },
      el('b', { textContent: marca(e.rotulo) }),
      el('span', { className: 'precio', textContent: euros(e[c]) }),
      el('span', { className: 'detalle' }, `${lejos(m)} · ${e.municipio} · `, el('span', { className: st.tipo, textContent: st.texto }))))));
  $('mas').hidden = visibles.length <= mostradas;
}

function elegirOpcion(id) {
  idOpcion = id;
  aMano = true;
  pintarLista();
}
function cambiarModo(modo) {
  ajustes.modo = modo;
  mostradas = POR_PAGINA;
  guardar();
  pintarControles();
  pintarLista();
}
// ---------- Location ----------
const pasosPermiso = () => (esApple
  ? ['Abre Ajustes en el iPhone y entra en Privacidad y seguridad, Localización.', 'Comprueba que Localización está activada.', 'Entra en «Sitios web de Safari» y marca «Al usar la app».', 'Vuelve a Gasomaps. Si no cambia nada, ciérrala del todo y ábrela otra vez.']
  : esAndroid ? ['Comprueba que la ubicación del móvil está encendida.', 'En Chrome, toca el icono que hay a la izquierda de la dirección y entra en Permisos.', 'Activa Ubicación y vuelve aquí.']
    : ['Pulsa el icono que hay a la izquierda de la dirección de esta página.', 'Permite la ubicación.', 'Vuelve aquí.']);
function ubicar() {
  if (!navigator.geolocation) { errorUbicacion = 'Este navegador no permite conocer tu ubicación. Abre Gasomaps en otro navegador.'; return pintarLista(); }
  siguiendo = true;
  if (yo && vigia !== null) return fijarCentro(yo.lat, yo.lon, true);
  ubicando = true;
  errorUbicacion = '';
  pintarLista();
  vigilar();
}

// The phone reports every movement while the app is on screen; nothing is stored.
let vigia = null, ultimoAviso = 0;
function vigilar() {
  dejarDeVigilar();
  vigia = navigator.geolocation.watchPosition(nuevaPosicion, err => {
    if (yo && err.code !== 1) return;      // a tunnel, for example: keep the last position
    dejarDeVigilar();
    if (centro) return;
    ubicando = false;
    errorUbicacion = err.code === 1 ? 'permiso' : 'Comprueba que la ubicación del móvil está encendida e inténtalo de nuevo. En interiores puede tardar un poco.';
    irA('cerca');
    pintarLista();
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
}
function dejarDeVigilar() {
  if (vigia !== null) navigator.geolocation.clearWatch(vigia);
  vigia = null;
}
function nuevaPosicion({ coords }) {
  const n = { lat: coords.latitude, lon: coords.longitude };
  // A vague fix (from phone masts) that agrees with the last good one would only make the dot jump.
  if (yo && coords.accuracy > 500 && distancia(yo, n) < coords.accuracy / 1000) return;
  yo = n;
  if (ubicando || !centro) { ubicando = false; return fijarCentro(n.lat, n.lon, true); }
  moverPunto();
  if (!centro.esUsuario) return;           // looking at another area on purpose
  centro = { ...n, esUsuario: true };
  if (distancia(listaDesde, centro) >= 0.05) programarLista();
}

// The list follows the user too, at most every 3 seconds and never under a finger that is tapping it.
let listaDesde = null, ultimaLista = 0, relojLista = 0, dedo = false;
addEventListener('pointerdown', () => { dedo = true; }, true);
for (const f of ['pointerup', 'pointercancel']) addEventListener(f, () => { dedo = false; }, true);
function programarLista() {
  if (relojLista) return;
  relojLista = setTimeout(() => {
    relojLista = 0;
    if (dedo) return programarLista();
    refrescar();
  }, Math.max(300, ultimaLista + 3000 - Date.now()));
}
function refrescar() {
  if (!centro) return;
  pintarLista();
  pintarBusqueda();
  if (elegida && $('ficha-km')) $('ficha-km').textContent = ` · a ${lejos(medir(elegida))}`;
}

function fijarCentro(lat, lon, esUsuario) {
  centro = { lat, lon, esUsuario };
  idOpcion = null;
  aMano = false;
  mostradas = POR_PAGINA;
  cerrarFicha();
  actualizar();
  encuadrar();
  pintarSeguir();
}

// Towns are only used to search near one, as in "Eroski Pedernales".
let cargando = null;
function cargarPueblos() {
  if (pueblos || !datos) return Promise.resolve();
  return cargando ||= fetch('pueblos.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(l => { pueblos = crearPueblos(l, datos.estaciones); }).catch(e => console.warn('Sin lista de pueblos', e)).finally(() => { cargando = null; });
}

// ---------- Driving distances ----------
// Asking for a route means sending the position to another server, so nothing is sent until the user says yes.
function ponerCarretera(si) {
  ajustes.carretera = si;
  guardar();
  prepararCarretera();
  refrescar();
}
function prepararCarretera() {
  carretera?.parar();
  carretera = config.rutas && config.contacto && ajustes.carretera ? crearCarretera(config.rutas, distancia, refrescar) : null;
}
let claveCarretera = '';
function pintarCarretera() {
  const hay = !!(config.rutas && config.contacto);
  const clave = [hay, !!centro, ajustes.carretera].join();
  if (clave === claveCarretera) return;
  claveCarretera = clave;
  const caja = $('carretera');
  caja.hidden = !hay || !centro;
  caja.className = ajustes.carretera === undefined ? 'vacio' : '';
  caja.replaceChildren(...(ajustes.carretera === undefined
    ? [el('h1', { textContent: '¿Calcular el tiempo en coche?' }),
      el('p', { textContent: 'Para saber cuánto se tarda por carretera hay que enviar tu posición a un servicio de rutas de FOSSGIS, una asociación alemana de OpenStreetMap, que la guarda en su registro. Si dices que no, verás distancias en línea recta.' }),
      boton('Sí, por carretera', () => ponerCarretera(true)), boton('No, en línea recta', () => ponerCarretera(false), 'secundario')]
    : [el('label', {}, el('input', { type: 'checkbox', checked: ajustes.carretera, onchange: ev => ponerCarretera(ev.target.checked) }), ' Calcular el tiempo en coche')]));
  const activa = hay && ajustes.carretera;
  $('nota-distancias').textContent = activa ? 'Tiempos y distancias por carretera, sin contar el tráfico.' : 'Distancias en línea recta.';
  $('nota-ubicacion').replaceChildren(...(activa
    ? ['Tu ubicación no se guarda en Gasomaps. Para calcular rutas se envía a FOSSGIS (routing.openstreetmap.de). Datos © ', el('a', { href: 'https://www.openstreetmap.org/copyright', textContent: 'OpenStreetMap' }), ' (ODbL), ',
      el('a', { href: 'https://www.openstreetmap.org/fixthemap', textContent: 'avisar de un error en el mapa' }), `. Contacto: ${config.contacto}`]
    : ['Tu ubicación se usa solo en este dispositivo: no se guarda ni se envía.']));
}
fetch('config.json', { cache: 'no-cache' }).then(r => r.json()).then(c => { config = c; prepararCarretera(); pintarLista(); }).catch(() => {});

// ---------- Map ----------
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
const estiloMapa = () => `https://tiles.openfreemap.org/styles/${esOscuro() ? 'dark' : 'positron'}`;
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
  mapa.addSource('gasolineras', { type: 'geojson', data: puntosMapa() });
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
    id: 'precios', type: 'symbol', source: 'gasolineras', minzoom: 11, filter: sinPines(),
    layout: { 'text-field': ['get', 't'], 'text-font': ['Noto Sans Regular'], 'text-size': 14, 'text-offset': [0, 1], 'text-anchor': 'top', 'symbol-sort-key': ['get', 'p'] },
    paint: { 'text-color': color('--texto'), 'text-halo-color': color('--caja'), 'text-halo-width': 2 }
  });
  pintarLeyenda();
}

// The best options get a yellow pin with their price, so their small label is hidden.
const sinPines = () => ['!', ['in', ['to-string', ['get', 'id']], ['literal', idsPines.split(',')]]];
function marcarOpciones() {
  if (!mapa) return;
  // While driving this runs often: leave the pins alone unless something changed.
  const clave = opciones.map(x => `${x.e.id}:${x.e[ajustes.carburante]}`).join() + `/${idOpcion}`;
  if (clave === clavePines) return;
  clavePines = clave;
  for (const p of pines) p.remove();
  pines = opciones.map(({ e }) => {
    const precio = euros(e[ajustes.carburante]);
    // Taps arrive through the map's own click; this one is only for the keyboard.
    const pin = el('button', { type: 'button', className: `marca-mejor${e.id === idOpcion ? ' activa' : ''}`, textContent: precio, onclick: ev => { if (!ev.detail) { ev.stopPropagation(); tocarPin(e.id); } } });
    pin.dataset.id = e.id;
    const m = new maplibregl.Marker({ element: pin, anchor: 'bottom' }).setLngLat([e.lon, e.lat]).addTo(mapa);
    pin.setAttribute('aria-label', `Opción: ${marca(e.rotulo)}, ${precio} euros por litro`);
    return m;
  });
  const ids = opciones.map(x => x.e.id).join(',');
  if (ids === idsPines) return;
  idsPines = ids;
  if (mapa.getLayer('precios')) mapa.setFilter('precios', sinPines());
}
function tocarPin(id) {
  const x = opciones.find(o => String(o.e.id) === String(id));
  if (!x) return;
  elegirOpcion(x.e.id);
  tocar(x.e);
}
function tocar(e) {
  abrirFicha(e);
  // If the card covers the station just tapped, slide the map up.
  const p = mapa.project([e.lon, e.lat]);
  const f = $('ficha');
  const tapado = p.y - (f.offsetTop - 45);
  if (tapado > 0 && p.x < f.offsetLeft + f.offsetWidth) mapa.panBy([0, tapado], { duration: 250 });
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
  // One finger moves the map away; two are only zooming.
  mapa.on('dragstart', ev => { if (ev.originalEvent?.touches?.length > 1) return; siguiendo = false; pintarSeguir(); });
  mapa.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  mapa.on('error', e => {
    console.warn('Mapa:', e.error?.message);
    if (!mapa.getSource('gasolineras')) $('sin-mapa').hidden = false;
  });
  mapa.on('style.load', () => { $('sin-mapa').hidden = true; capas(); });
  if (!navigator.onLine) $('sin-mapa').hidden = false;
  mapa.on('click', ev => {
    if (!mapa.getLayer('puntos')) return;
    const pin = ev.originalEvent.target.closest?.('.marca-mejor');
    if (pin) return tocarPin(pin.dataset.id);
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
    tocar(datos.estaciones.find(s => s.id === mejor.properties.id));
  });
  mapa.on('mousemove', ev => {
    if (mapa.getLayer('puntos')) mapa.getCanvas().style.cursor = mapa.queryRenderedFeatures(ev.point, { layers: ['puntos'] }).length ? 'pointer' : '';
  });
}

function pintarMapa() {
  if (!mapa) return;
  if (yo && !puntoYo) moverPunto();
  if (!mapa.getSource('gasolineras')) return;
  // Rebuilding 11,000 points is slow, so only do it when prices or fuel change.
  if (pintado.datos === datos && pintado.carburante === ajustes.carburante) return;
  mapa.getSource('gasolineras').setData(puntosMapa());
  mapa.setPaintProperty('puntos', 'circle-color', colorPrecio());
  pintarLeyenda();
}

// The dot glides from one position to the next, and the map with it.
let cuadro = 0, enMarcha = false, encuadradoEn = null;
function moverPunto() {
  if (!mapa) return;
  const ahora = performance.now();
  const pasado = ahora - ultimoAviso;
  ultimoAviso = ahora;
  cancelAnimationFrame(cuadro);
  const nuevo = !puntoYo;
  puntoYo ||= new maplibregl.Marker({ element: el('div', { className: 'punto-yo', title: 'Estás aquí' }) }).setLngLat([yo.lon, yo.lat]).addTo(mapa);
  const a = puntoYo.getLngLat(), b = yo;
  const seVe = ancho.matches || document.body.dataset.vista === 'mapa';
  const dura = nuevo || !seVe || quieto.matches || distancia({ lat: a.lat, lon: a.lng }, b) > 2 ? 0 : Math.min(1500, Math.max(300, pasado));
  const paso = t => {
    const k = dura ? Math.min(1, (t - ahora) / dura) : 1;
    puntoYo.setLngLat([a.lng + (b.lon - a.lng) * Math.max(0, k), a.lat + (b.lat - a.lat) * Math.max(0, k)]);
    if (k < 1) cuadro = requestAnimationFrame(paso);
  };
  paso(ahora);
  if (!enMarcha && encuadradoEn && distancia(encuadradoEn, b) > 0.03) enMarcha = 'empieza';
  if (!siguiendo || !enMarcha || elegida || dedo || mapa.isZooming()) return;
  const camara = { center: [b.lon, b.lat] };
  if (enMarcha === 'empieza') camara.zoom = Math.max(mapa.getZoom(), 14);
  enMarcha = true;
  mapa.easeTo({ ...camara, duration: dura, easing: t => t, essential: true });
}
// After dragging the map or opening a station, the button offers the way back.
function pintarSeguir() {
  const parado = !!yo && (!siguiendo || !!elegida || !centro?.esUsuario);
  $('ubicar').textContent = parado ? 'Volver a mi ubicación' : 'Mi ubicación';
  $('ubicar').classList.toggle('volver', parado);
}
function volverAMi() {
  if (!yo || vigia === null || !centro?.esUsuario) return ubicar();
  siguiendo = true;
  enMarcha = true;
  cerrarFicha();
  mapa?.easeTo({ center: [yo.lon, yo.lat], zoom: Math.max(mapa.getZoom(), 14), duration: quieto.matches ? 0 : 400 });
}

function encuadrar() {
  if (!mapa || !centro) return;
  enMarcha = false;
  encuadradoEn = centro.esUsuario ? { ...centro } : null;
  mapa.resize();         // the bottom bar has just appeared
  const xs = [centro.lon, ...opciones.map(o => o.e.lon)], ys = [centro.lat, ...opciones.map(o => o.e.lat)];
  mapa.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]],
    { padding: { top: 140, bottom: 80, left: 44, right: 60 }, maxZoom: 14, duration: 0 });
}
function abrirFicha(e, mover) {
  if (!e) return;
  elegida = e;
  if (mapa) {
    aro ||= new maplibregl.Marker({ element: el('div', { className: 'aro' }) });
    aro.setLngLat([e.lon, e.lat]).addTo(mapa);
  }
  const st = estado(e.horario, e.provincia);
  const precios = el('dl');
  for (const [k, nombre] of Object.entries(CARBURANTES)) {
    if (!e[k]) continue;
    const cl = k === ajustes.carburante ? 'elegido' : '';
    precios.append(el('dt', { className: cl, textContent: nombre }), el('dd', { className: cl, textContent: `${euros(e[k])} €/l` }));
  }
  for (const par of (e.otros || '').split(';')) {
    const [k, p] = par.split(':');
    if (OTROS[k]) precios.append(el('dt', { textContent: OTROS[k][0] }), el('dd', { textContent: `${euros(+p)} €/${OTROS[k][1]}` }));
  }
  const cerrar = el('button', { type: 'button', className: 'cerrar', textContent: '×', onclick: cerrarFicha });
  cerrar.setAttribute('aria-label', 'Cerrar');
  $('ficha').replaceChildren(
    el('header', {}, el('h2', { textContent: marca(e.rotulo) }), cerrar),
    el('p', { textContent: `${bonito(e.direccion)}, ${e.municipio}` }),
    el('p', {}, el('span', { className: st.tipo, textContent: st.texto }), el('span', { id: 'ficha-km', textContent: centro ? ` · a ${lejos(medir(e))}` : '' })),
    ...(e.dudosa ? [el('p', { className: 'dudosa', textContent: 'Posición sin confirmar en el mapa. Guíate por la dirección.' })] : []),
    el('p', { textContent: `Horario oficial: ${e.horario || 'sin indicar'}` }),
    precios, rutas(e));
  $('ficha').hidden = false;
  $('leyenda').hidden = true;
  pintarSeguir();
  if (carretera && centro && medir(e).min === undefined) programarLista();   // asks for this route
  if (mover && mapa) mapa.jumpTo({ center: [e.lon, e.lat], zoom: Math.max(mapa.getZoom(), 14), padding: { bottom: ancho.matches ? 0 : 200, top: 0, left: 0, right: 0 } });
}
function cerrarFicha() {
  elegida = null;
  aro?.remove();
  $('ficha').hidden = true;
  $('leyenda').hidden = false;
  pintarSeguir();
  mapa?.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
}

// ---------- Search ----------
let avisado = false;      // the list of towns is asked for once, on the first search
function pintarBusqueda() {
  if ($('buscador').hidden) return;
  const texto = $('texto').value.trim();
  const nota = $('nota-busqueda');
  $('encontradas').replaceChildren();
  $('mas-encontradas').hidden = true;
  if (!datos) { nota.textContent = 'Cargando precios…'; return; }
  if (texto.length < 2) { nota.textContent = ''; return; }
  indice ||= crearIndice(datos.estaciones);
  if (!pueblos && !avisado) { avisado = true; cargarPueblos().then(pintarBusqueda); }
  const { resultados, falta, sitio } = buscarTexto(indice, texto, e => (centro ? distancia(centro, e) : 0), t => {
    const p = pueblos && puebloExacto(pueblos, t);
    return p && { nombre: p.nombre, km: e => distancia(p, e) };
  });
  const orden = centro ? 'de más cerca a más lejos' : 'sin ordenar por cercanía';
  nota.textContent = !resultados.length ? `No encuentro ninguna gasolinera con «${texto}». Prueba con la marca o el pueblo.`
    : sitio ? `No hay ninguna en ${sitio.nombre}. Estas son las más cercanas a ${sitio.nombre}:`
    : falta ? `No hay ninguna que coincida con «${texto}». Sin «${falta}» salen estas, ${orden}:`
      : `${resultados.length === 1 ? '1 gasolinera' : `${resultados.length} gasolineras`}${resultados.length > 1 ? `, ${orden}` : ''}:`;
  const c = ajustes.carburante;
  $('encontradas').append(...resultados.slice(0, verBusqueda).map(({ e, km }) => {
    const st = estado(e.horario, e.provincia);
    return el('li', {}, el('button', { type: 'button', onclick: () => { $('texto').blur(); irA('mapa'); abrirFicha(e, true); } },
      el('b', { textContent: marca(e.rotulo) }),
      el('span', { className: 'precio', textContent: c ? (e[c] ? euros(e[c]) : '–') : '' }),
      el('span', { className: 'detalle' }, `${sitio ? `a ${kms(km)} de ${sitio.nombre} · ` : centro ? `${lejos(medir(e))} · ` : ''}${e.municipio} · ${bonito(e.direccion)} · `, el('span', { className: st.tipo, textContent: st.texto }))));
  }));
  $('mas-encontradas').hidden = resultados.length <= verBusqueda;
}
function abrirBuscador(abrir) {
  $('buscador').hidden = !abrir;
  $('lupa').setAttribute('aria-expanded', abrir);
  if (!abrir) return;
  verBusqueda = 3;
  $('texto').focus();
  $('texto').select();
  pintarBusqueda();
}

// ---------- Controls ----------
function irA(vista) {
  abrirBuscador(false);
  document.body.dataset.vista = vista;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-current', b.dataset.ir === vista);
}
function pintarControles() {
  for (const b of document.querySelectorAll('[data-carburante]')) b.setAttribute('aria-pressed', b.dataset.carburante === ajustes.carburante);
  for (const b of document.querySelectorAll('[data-modo]')) b.setAttribute('aria-pressed', b.dataset.modo === ajustes.modo);
  $('km').value = ajustes.listaKm;
  $('abiertas').checked = ajustes.abiertas;
}
function actualizar() {
  pintarControles();
  pintarLista();
  pintarBusqueda();
  pintarMapa();
  if (elegida) abrirFicha(elegida);
}
function elegirCarburante(c) {
  ajustes.carburante = c;
  mostradas = POR_PAGINA;
  idOpcion = null;
  guardar();
  actualizar();
  if (!centro && !ubicando) ubicar();
  else if (!elegida) encuadrar();
}
document.querySelectorAll('[data-carburante]').forEach(b => b.addEventListener('click', () => elegirCarburante(b.dataset.carburante)));
document.querySelectorAll('[data-modo]').forEach(b => b.addEventListener('click', () => cambiarModo(b.dataset.modo)));
$('km').addEventListener('change', e => { ajustes.listaKm = Number(e.target.value); mostradas = POR_PAGINA; guardar(); pintarLista(); });
$('abiertas').addEventListener('change', e => { ajustes.abiertas = e.target.checked; guardar(); pintarLista(); });
$('mas').addEventListener('click', () => { mostradas += POR_PAGINA; pintarLista(); });
// Light or dark. `ponerTema` lives in index.html because it has to run before the first paint.
function pintarTema() {
  const antes = esOscuro();
  ponerTema();
  if (ajustes.tema) document.documentElement.dataset.tema = ajustes.tema;   // also when nothing can be saved
  $('tema').setAttribute('aria-label', esOscuro() ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
  if (mapa && antes !== esOscuro()) mapa.setStyle(estiloMapa(), { diff: false });
}
$('tema').addEventListener('click', () => { ajustes.tema = esOscuro() ? 'claro' : 'oscuro'; guardar(); pintarTema(); });
oscuro.addEventListener('change', pintarTema);
$('lupa').addEventListener('click', () => abrirBuscador($('buscador').hidden));
$('cerrar-buscador').addEventListener('click', () => { abrirBuscador(false); $('lupa').focus(); });
$('buscador').addEventListener('keydown', e => { if (e.key === 'Escape') { abrirBuscador(false); $('lupa').focus(); } });
$('texto').addEventListener('input', () => { verBusqueda = 3; pintarBusqueda(); });
$('form-buscar').addEventListener('submit', e => { e.preventDefault(); $('texto').blur(); });
$('mas-encontradas').addEventListener('click', () => { verBusqueda += POR_PAGINA; pintarBusqueda(); });
$('ubicar').addEventListener('click', () => (siguiendo && !elegida ? ubicar() : volverAMi()));
$('aqui').addEventListener('click', () => {
  if (!mapa) return;
  const c = mapa.getCenter();
  errorUbicacion = '';
  siguiendo = false;
  fijarCentro(c.lat, c.lng, false);
  irA('cerca');
});
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => irA(b.dataset.ir)));
// Coming back to the app later: refresh prices and opening status.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (yo) dejarDeVigilar(); return; }   // no tracking in the background
  if (yo) vigilar();
  pintarLista();
  revisarPrecios(true);
  if (!centro && errorUbicacion && !ubicando) ubicar();   // back from changing the permission
});

// The app can stay open for hours: prices change without closing it.
setInterval(revisarPrecios, 60000);

// Back online: fetch new prices, and the map if it could not be shown.
window.addEventListener('online', () => {
  cargarDatos();
  if (mapa && !mapa.getSource('gasolineras')) mapa.setStyle(estiloMapa(), { diff: false });
});

// ---------- Install on the home screen ----------
let avisoInstalar = null;
function pintarInstalar() {
  const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('instalar').hidden = instalada || !(esApple || esAndroid || avisoInstalar);
  const pasos = (...t) => el('ol', {}, ...t.map(x => el('li', { textContent: x })));
  $('pasos').replaceChildren(
    avisoInstalar ? boton('Instalar Gasomaps', async () => { const a = avisoInstalar; avisoInstalar = null; await a.prompt(); pintarInstalar(); })
      : esApple ? pasos('Abre esta página en Safari.', 'Toca Compartir, el cuadrado con una flecha hacia arriba. Si no lo ves, toca antes los tres puntos.', 'Elige «Añadir a pantalla de inicio» y toca «Añadir».')
      : pasos('Abre esta página en Chrome.', 'Toca los tres puntos de arriba a la derecha.', 'Elige «Añadir a pantalla de inicio» o «Instalar aplicación».'));
}
window.addEventListener('beforeinstallprompt', ev => { ev.preventDefault(); avisoInstalar = ev; pintarInstalar(); });
window.addEventListener('appinstalled', () => { avisoInstalar = null; $('instalar').hidden = true; });
navigator.serviceWorker?.register('sw.js').catch(e => console.warn('Sin modo sin conexión:', e.message));

irA('cerca');
pintarTema();
pintarInstalar();
pintarControles();
pintarLista();
crearMapa();
cargarDatos();
// Ask for the location straight away; the very first time, after choosing the fuel.
if (ajustes.carburante) ubicar();
