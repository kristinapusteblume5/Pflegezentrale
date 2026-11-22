'use strict';
const L = require('./_lib');
const ICS = require('./_ics');

// Die Reise selbst als Kalendereintrag: ganztaegig von Reisebeginn bis Reiseende.
// Mit Anmeldung fuer die Familie, mit dem Packlisten-Link auch fuer Dieter.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function plusOneDay(d) {
  const x = new Date(d + 'T00:00:00');
  x.setDate(x.getDate() + 1);
  return `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, '0')}${String(x.getDate()).padStart(2, '0')}`;
}

module.exports = L.route('GET', async (req, res, cfg) => {
  const t = new URL(req.url, 'http://x').searchParams.get('t');
  if (t !== null) { if (!L.packOk(t, cfg)) throw new L.HttpError(401, 'Dieser Link gilt nicht mehr'); }
  else L.requireAuth(req, cfg);

  await L.ensureSchema(cfg);
  const db = L.pool(cfg);
  const q = await db.query("SELECT data, rev::text AS rev, updated_at AS updated FROM items WHERE collection='trip' AND id='trip' AND deleted_at IS NULL");
  const trip = q.rows[0] ? q.rows[0].data : {};
  if (!DAY.test(trip.from || '') || !DAY.test(trip.to || '') || trip.to < trip.from) {
    throw new L.HttpError(404, 'Kein gueltiger Reisezeitraum hinterlegt');
  }

  const grund = String(trip.grund || '').trim();
  const now = new Date();
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Club Hentze//DE', 'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${ICS.esc('Reise')}`,
    'BEGIN:VEVENT',
    `UID:reise-${trip.from}-${trip.to}@club-hentze`,
    `DTSTAMP:${ICS.utc(now)}`,
  ];
  if (q.rows[0] && q.rows[0].updated) lines.push(`LAST-MODIFIED:${ICS.utc(new Date(q.rows[0].updated))}`);
  if (q.rows[0] && q.rows[0].rev) lines.push(`SEQUENCE:${Number(q.rows[0].rev) % 1000000}`);
  lines.push(
    `SUMMARY:${ICS.esc(grund || 'Reise')}`,
    `DTSTART;VALUE=DATE:${trip.from.replace(/-/g, '')}`,
    `DTEND;VALUE=DATE:${plusOneDay(trip.to)}`, // im Kalender ist das Ende ausschliesslich
    'TRANSP:TRANSPARENT',
  );
  const tage = Math.round((new Date(trip.to) - new Date(trip.from)) / 864e5) + 1;
  lines.push(`DESCRIPTION:${ICS.esc(`${tage} Tage${grund ? ` · ${grund}` : ''}`)}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="reise.ics"');
  res.setHeader('Cache-Control', 'no-store');
  res.end(lines.map(ICS.fold).join('\r\n') + '\r\n');
});
