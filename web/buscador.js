// Text search over the stations. Runs on the device: what people type is never sent anywhere.

// Other names people use for towns and brands. Left: how the Ministry writes it (normalised by `clave`).
const OTROS_NOMBRES = {
  getxo: 'guecho algorta areeta las arenas neguri romo', leioa: 'lejona', santurtzi: 'santurce', barakaldo: 'baracaldo',
  'gernika-lumo': 'guernica', mungia: 'munguia', plentzia: 'plencia', sopelana: 'sopela', lekeitio: 'lequeitio',
  galdakao: 'galdacano', zierbena: 'ciervana', bilbao: 'bilbo', errenteria: 'renteria orereta', hondarribia: 'fuenterrabia',
  zarautz: 'zarauz', zumaia: 'zumaya', zestoa: 'cestona', azkoitia: 'azcoitia', ordizia: 'ordicia', oñati: 'oñate',
  oiartzun: 'oyarzun', bergara: 'vergara', mutriku: 'motrico', deba: 'deva', laguardia: 'biasteri', labastida: 'bastida',
  llodio: 'laudio', markina: 'marquina', bakio: 'baquio', igorre: 'yurre',
  zeanuri: 'ceanuri', orozko: 'orozco', otxandio: 'ochandiano', karrantza: 'carranza',
  girona: 'gerona', lleida: 'lerida', figueres: 'figueras', terrassa: 'tarrasa', eivissa: 'ibiza', palma: 'mallorca',
  ourense: 'orense', sanxenxo: 'sangenjo', vilagarcía: 'villagarcia', maó: 'mahon', 'sant cugat': 'san cugat',
  moeve: 'cepsa', plenergy: 'plenoil'
};
// Shopping centres and similar, by station address.
const LUGARES = [[/^barrio peruri/i, 'artea centro comercial']];

// Same key for accents, capitals and Basque/Spanish spellings: Guecho = Getxo, Vergara = Bergara.
export function clave(t) {
  return t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/gu(?=[ei])/g, 'g').replace(/tx|ch/g, 'x').replace(/qu(?=[ei])/g, 'k')
    .replace(/tz|z|c(?=[ei])/g, 's').replace(/c/g, 'k').replace(/v/g, 'b').replace(/h/g, '').replace(/y/g, 'i')
    .replace(/([a-z])\1+/g, '$1');
}
const VACIAS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'en', 'y', 'gasolinera', 'gasolineras'].map(clave));
const palabras = t => clave(t).split(/[^a-z0-9]+/).filter(Boolean);
const alias = Object.entries(OTROS_NOMBRES).map(([k, v]) => [palabras(k), palabras(v)]);

export function crearIndice(estaciones) {
  return estaciones.map(e => {
    const nombre = `${e.rotulo} ${e.municipio} ${e.localidad || ''}`;
    const principales = palabras(nombre);
    for (const [n, extra] of alias) if (n.every(p => principales.includes(p))) principales.push(...extra);
    for (const [re, extra] of LUGARES) if (re.test(e.direccion)) principales.push(...palabras(extra));
    return { e, marca: palabras(e.rotulo), principales, calle: palabras(e.direccion) };
  });
}

const empieza = (lista, p) => lista.some(x => x.startsWith(p));

function filtrar(indice, ps) {
  const res = [];
  for (const x of indice) {
    let calle = 0;
    if (ps.every(p => empieza(x.principales, p) || (empieza(x.calle, p) && ++calle))) res.push({ e: x.e, calle });
  }
  return res;
}

// One letter wrong, missing, extra or two swapped.
function casiIgual(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
function corregir(indice, p) {
  if (p.length < 4 || indice.some(x => empieza(x.principales, p) || empieza(x.calle, p))) return p;
  const veces = new Map();
  for (const x of indice) for (const q of x.principales) if (casiIgual(p, q)) veces.set(q, (veces.get(q) || 0) + 1);
  return [...veces].sort((a, b) => b[1] - a[1])[0]?.[0] || p;
}

// Returns { resultados, falta }: `falta` is the typed word that had to be ignored to find something.
export function buscarTexto(indice, texto, km) {
  const escritas = texto.trim().split(/[\s,]+/).filter(t => clave(t) && !VACIAS.has(clave(t)));
  const ps = escritas.map(t => palabras(t)).filter(l => l.length);
  if (!ps.length) return { resultados: [], falta: '' };
  const grupos = ps.map(l => l.map(p => corregir(indice, p)));
  let res = filtrar(indice, grupos.flat());
  let falta = '';
  if (!res.length && grupos.length > 1) {
    // Keep the brand if there is one: "Eroski Pedernales" -> the nearest Eroski.
    const esMarca = grupos.map(g => indice.some(x => g.every(p => empieza(x.marca, p))));
    const orden = grupos.map((_, i) => i).sort((a, b) => esMarca[a] - esMarca[b] || b - a);
    for (const i of orden) {
      res = filtrar(indice, grupos.filter((_, n) => n !== i).flat());
      if (res.length) { falta = escritas[i]; break; }
    }
  }
  return {
    resultados: res.map(x => ({ ...x, km: km(x.e) }))
      .sort((a, b) => Math.sign(a.calle) - Math.sign(b.calle) || a.km - b.km || a.e.municipio.localeCompare(b.e.municipio, 'es')),
    falta
  };
}
