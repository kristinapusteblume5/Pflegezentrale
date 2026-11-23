'use strict';
const L = require('./_lib');
const M = require('./_maps');

// Nimmt einen geteilten Google-Maps-Link entgegen und gibt Name und Adresse zurueck.
// Nur fuer angemeldete Familienmitglieder, damit der Server nicht fuer Fremde Links aufruft.
module.exports = L.route('GET', async (req, res, cfg) => {
  L.requireAuth(req, cfg);
  const u = new URL(req.url, 'http://x').searchParams.get('u') || '';
  if (u.length > 2000) throw new L.HttpError(400, 'Der Link ist zu lang');
  if (!M.okUrl(u)) throw new L.HttpError(400, 'Das sieht nicht nach einem Google-Maps-Link aus');
  const r = await M.resolve(u);
  if (!r || !r.n) throw new L.HttpError(422, 'Aus diesem Link lässt sich kein Name lesen');
  res.setHeader('Cache-Control', 'no-store');
  L.send(res, 200, { n: r.n.slice(0, 120), adr: (r.adr || '').slice(0, 200) });
});
