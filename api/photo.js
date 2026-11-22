'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./_lib');

// Das Foto liegt in der Datenbank, damit es aus der App heraus austauschbar ist.
// Solange keines hochgeladen wurde, gilt das mitgelieferte Bild aus private/.
const MAX_B64 = 3 * 1024 * 1024; // entspricht gut 2 MB Bilddaten
const DATA_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const POS_RE = /^\d{1,3}% \d{1,3}%$/;

async function readMeta(db, keys) {
  const q = await db.query('SELECT key, value FROM meta WHERE key = ANY($1)', [keys]);
  return Object.fromEntries(q.rows.map((r) => [r.key, r.value]));
}
async function setMeta(db, key, value) {
  await db.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
}
// Zählt hoch, damit der Browser das neue Bild holt statt das zwischengespeicherte zu zeigen
async function bumpRev(db) {
  await db.query("INSERT INTO meta (key, value) VALUES ('photo_rev', '1') ON CONFLICT (key) DO UPDATE SET value = ((meta.value)::bigint + 1)::text");
}

module.exports = L.route(['GET', 'POST', 'DELETE'], async (req, res, cfg) => {
  L.requireAuth(req, cfg);
  await L.ensureSchema(cfg);
  const db = L.pool(cfg);

  if (req.method === 'GET') {
    const m = await readMeta(db, ['photo', 'photo_type']);
    let buf;
    let type;
    if (m.photo) {
      buf = Buffer.from(m.photo, 'base64');
      type = DATA_RE.test(`data:${m.photo_type};base64,AA==`) ? m.photo_type : 'image/jpeg';
    } else {
      try { buf = fs.readFileSync(path.join(__dirname, '..', 'private', 'dieter.jpg')); type = 'image/jpeg'; }
      catch (_) { throw new L.HttpError(404, 'Kein Foto hinterlegt'); }
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    return res.end(buf);
  }

  const who = L.requirePerson(req, cfg);

  if (req.method === 'DELETE') {
    await db.query("DELETE FROM meta WHERE key IN ('photo', 'photo_type')");
    await bumpRev(db);
    await L.logActivity(db, who, 'Foto zurückgesetzt');
    return L.send(res, 200, { ok: true });
  }

  const body = await L.readBody(req, 5 * 1024 * 1024);
  const hasImage = body.data !== undefined && body.data !== null;
  if (hasImage) {
    const m = DATA_RE.exec(String(body.data));
    if (!m) throw new L.HttpError(400, 'Ungueltiges Bild');
    if (m[2].length > MAX_B64) throw new L.HttpError(413, 'Bild zu gross');
    await setMeta(db, 'photo', m[2]);
    await setMeta(db, 'photo_type', m[1]);
  }
  if (POS_RE.test(String(body.pos || ''))) await setMeta(db, 'photo_pos', String(body.pos));
  else if (!hasImage) throw new L.HttpError(400, 'Ungueltige Angaben');
  await bumpRev(db);
  await L.logActivity(db, who, hasImage ? 'Foto geändert' : 'Bildausschnitt geändert');
  L.send(res, 200, { ok: true });
});
