// Runs in Frankfurt: the Ministry's server does not answer GitHub's machines in the USA.
// It only ever asks for this fixed address, so nobody can use it to reach other sites.
import { gzipSync } from 'node:zlib';

const MINISTERIO = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  try {
    const r = await fetch(MINISTERIO, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(40000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const datos = Buffer.from(await r.arrayBuffer());
    // Compressed (12 MB -> about 1 MB) to stay under the response size limit.
    res.setHeader('Content-Type', 'application/gzip');
    // Repeated visits get the same copy for 15 minutes instead of asking the Ministry again.
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=900');
    res.status(200).send(gzipSync(datos));
  } catch (e) {
    console.error('Ministerio no disponible:', e);
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ error: 'El Ministerio no responde' });
  }
}
