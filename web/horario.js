// Turns the Ministry's opening-hours text into "open now / closed / unclear".
const DIAS = 'LMXJVSD';
const NOMBRES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const DIA = 1440;
const SEMANA = 7 * DIA;

// Returns merged [start, end] minutes counted from Monday 00:00, or null if the text is unclear.
export function leerHorario(texto) {
  const tramos = [];
  const vistos = new Set();
  for (const parte of (texto || '').split(';')) {
    const m = parte.trim().match(/^([LMXJVSD])(?:-([LMXJVSD]))?:\s*(.+)$/);
    if (!m) return null;
    const desde = DIAS.indexOf(m[1]);
    const hasta = m[2] ? DIAS.indexOf(m[2]) : desde;
    const horas = [];
    for (const h of m[3].split(/\s+y\s+/)) {
      if (/^24\s*H$/i.test(h.trim())) { horas.push([0, DIA]); continue; }
      const r = h.trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
      if (!r) return null;
      const ini = +r[1] * 60 + +r[2];
      let fin = +r[3] * 60 + +r[4];
      if (fin === DIA - 1) fin = DIA;          // 23:59 means midnight
      if (fin <= ini) fin += DIA;              // closes after midnight
      horas.push([ini, fin]);
    }
    for (let d = desde; ; d = (d + 1) % 7) {
      vistos.add(d);
      for (const [a, b] of horas) tramos.push([d * DIA + a, d * DIA + b]);
      if (d === hasta) break;
    }
  }
  // "L: 24H" literally means Mondays only; it is almost surely a form filled in halfway.
  if (vistos.size === 1 && vistos.has(0)) return null;
  // Three copies of the week, so that ranges crossing Sunday midnight join up.
  const todos = [0, 1, 2].flatMap(s => tramos.map(([a, b]) => [a + s * SEMANA, b + s * SEMANA]));
  todos.sort((x, y) => x[0] - y[0]);
  const unidos = [];
  for (const [a, b] of todos) {
    const ult = unidos[unidos.length - 1];
    if (ult && a <= ult[1]) ult[1] = Math.max(ult[1], b);
    else unidos.push([a, b]);
  }
  return unidos;
}

const relojes = {};
// Minute of the week right now where the station is (the Canary Islands are one hour behind).
export function minutoSemana(provincia, fecha = new Date()) {
  const zona = provincia === '35' || provincia === '38' ? 'Atlantic/Canary' : 'Europe/Madrid';
  relojes[zona] ||= new Intl.DateTimeFormat('en-GB', { timeZone: zona, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(relojes[zona].formatToParts(fecha).map(x => [x.type, x.value]));
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) * DIA + +p.hour * 60 + +p.minute;
}

const hora = min => `${Math.floor((min % DIA) / 60)}:${String(min % 60).padStart(2, '0')}`;

export function estado(texto, provincia, fecha) {
  const tramos = leerHorario(texto);
  if (!tramos) return { tipo: 'duda', texto: 'Horario dudoso' };
  const t = minutoSemana(provincia, fecha) + SEMANA;
  const actual = tramos.find(([a, b]) => a <= t && t < b);
  if (actual) {
    if (actual[1] - actual[0] >= SEMANA) return { tipo: 'abierta', texto: 'Abierta 24 h' };
    return { tipo: 'abierta', texto: `Abierta hasta las ${hora(actual[1])}` };
  }
  const prox = tramos.find(([a]) => a > t);
  const dias = Math.floor(prox[0] / DIA) - Math.floor(t / DIA);
  const cuando = dias === 0 ? '' : dias === 1 ? 'mañana ' : `el ${NOMBRES[Math.floor(prox[0] / DIA) % 7]} `;
  return { tipo: 'cerrada', texto: `Cerrada, abre ${cuando}a las ${hora(prox[0])}` };
}
