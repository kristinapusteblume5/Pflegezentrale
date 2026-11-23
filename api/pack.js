'use strict';
const L = require('./_lib');

// Die Packliste ist der einzige Teil der App, den jemand ohne Familiencode sehen darf:
// Wer den Link hat, sieht die Liste und darf abhaken - mehr nicht. Anlegen, Umbenennen
// und Loeschen bleibt in der App hinter dem Code.
function allowed(req, cfg) {
  const t = new URL(req.url, 'http://x').searchParams.get('t');
  if (t !== null) { if (!L.packOk(t, cfg)) throw new L.HttpError(401, 'Dieser Link gilt nicht mehr'); return 'Link'; }
  L.requireAuth(req, cfg);
  return L.person(req, cfg) || 'Familie';
}

module.exports = L.route(['GET', 'POST'], async (req, res, cfg) => {
  const who = allowed(req, cfg);
  await L.ensureSchema(cfg);
  const db = L.pool(cfg);

  if (req.method === 'GET') {
    const q = await db.query("SELECT id, data FROM items WHERE collection='pack' AND deleted_at IS NULL ORDER BY created_at");
    const tr = await db.query("SELECT data FROM items WHERE collection='trip' AND id='trip' AND deleted_at IS NULL");
    const t = tr.rows[0] ? tr.rows[0].data : {};
    return L.send(res, 200, {
      careName: cfg.careName,
      from: t.from || '', to: t.to || '', grund: String(t.grund || '').trim(),
      items: q.rows.map((r) => ({ id: r.id, t: String(r.data.t || ''), done: !!r.data.done, k: String(r.data.k || 'son') })),
    });
  }

  const body = await L.readBody(req);
  const id = String(body.id || '');
  if (!L.ID_RE.test(id)) throw new L.HttpError(400, 'Ungueltige Angaben');
  const cur = await db.query("SELECT data FROM items WHERE collection='pack' AND id=$1 AND deleted_at IS NULL", [id]);
  if (!cur.rowCount) throw new L.HttpError(404, 'Nicht gefunden');
  const data = { ...cur.rows[0].data, done: !!body.done };
  await db.query("UPDATE items SET data=$2, rev=nextval('rev_seq'), updated_at=now(), updated_by=$3 WHERE collection='pack' AND id=$1", [id, data, who]);
  await L.logActivity(db, who, `${data.done ? 'Eingepackt' : 'Wieder offen'}: ${String(data.t || '').slice(0, 60)}`, 'pack', id);
  L.send(res, 200, { ok: true });
});
