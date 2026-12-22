// Driving distance and time from an OSRM server (address in config.json).
// The straight line picks the candidates before asking, and is the fallback when there is no answer.
// The server allows one request per second and no heavy use, so this asks far less than that.
const PAUSA = 30000;        // while moving
const PAUSA_CORTA = 3000;   // when the fuel or the area changes
const KM_NUEVA = 0.5;       // distance moved before asking again
const KM_VALE = 3;          // beyond this, an old answer is no longer used
const MAXIMO = 80;          // stations per request

export function crearCarretera(url, distancia, alLlegar) {
  let base = null;          // { lat, lon, clave, rutas: Map(id -> { km, min, recta } or null when unreachable) }
  let ultima = -Infinity, ocupada = false, fallos = 0, reloj = 0;

  // Between two answers, the change in straight line is added to the last known road distance.
  function ruta(e, desde) {
    if (!base || distancia(base, desde) > KM_VALE) return undefined;
    const v = base.rutas.get(e.id);
    if (!v) return v;
    const recta = distancia(desde, e);
    const km = Math.max(recta, v.km + recta - v.recta);
    return { km, min: km > v.km ? v.min + (km - v.km) * 1.2 : v.min * km / v.km };
  }

  async function pedir(desde, estaciones, clave) {
    clearTimeout(reloj);
    if (ocupada || !navigator.onLine || document.hidden || !estaciones.length) return;
    const movido = base ? distancia(base, desde) : Infinity;
    const mismoSitio = movido < 0.05;
    const nueva = !base || base.clave !== clave || movido > KM_VALE;
    if (!nueva && movido < KM_NUEVA) return;
    const lista = (mismoSitio ? estaciones.filter(e => !base.rutas.has(e.id)) : estaciones).slice(0, MAXIMO);
    if (!lista.length) { base.clave = clave; return; }
    const espera = ultima + (fallos ? Math.min(60000 * fallos, 300000) : nueva ? PAUSA_CORTA : PAUSA) - Date.now();
    if (espera > 0) { reloj = setTimeout(alLlegar, espera); return; }

    ocupada = true;
    ultima = Date.now();
    const corte = new AbortController();
    const limite = setTimeout(() => corte.abort(), 8000);
    try {
      const puntos = [desde, ...lista].map(p => `${p.lon.toFixed(4)},${p.lat.toFixed(4)}`).join(';');
      const r = await fetch(`${url}/table/v1/driving/${puntos}?sources=0&annotations=duration,distance`, { signal: corte.signal, credentials: 'omit' });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      if (j.code !== 'Ok') throw new Error(j.code);
      const rutas = mismoSitio ? new Map(base.rutas) : new Map();
      lista.forEach((e, i) => {
        const s = j.durations[0][i + 1], m = j.distances[0][i + 1];
        rutas.set(e.id, s === null || m === null ? null : { km: Math.max(m / 1000, 0.05), min: s / 60, recta: distancia(desde, e) });
      });
      base = { lat: desde.lat, lon: desde.lon, clave, rutas };
      fallos = 0;
    } catch (e) {
      fallos++;
      console.warn('Sin distancias por carretera:', e.message);
    } finally {
      clearTimeout(limite);
      ocupada = false;
    }
    alLlegar();
  }

  return { ruta, pedir, parar: () => clearTimeout(reloj) };
}
