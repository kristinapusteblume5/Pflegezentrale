'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot, client, shutdown, CODE, setEnv } = require('./helpers');

let ctx;
before(async () => { ctx = await boot(); });
after(async () => { await shutdown(ctx); });

test('Server ohne Konfiguration meldet "nicht fertig eingerichtet" statt Details', async () => {
  const saved = process.env.FAMILY_CODE; process.env.FAMILY_CODE = 'kurz';
  const r = await client(ctx.base).api('POST', '/api/login', { code: 'kurz' });
  process.env.FAMILY_CODE = saved;
  assert.equal(r.status, 500);
  assert.match(r.json.error, /nicht fertig eingerichtet/);
  // Nennt die fehlende Einstellung beim Namen, damit die Einrichtung nicht zum Ratespiel wird ...
  assert.deepEqual(r.json.fehlt, ['FAMILY_CODE ist kürzer als 10 Zeichen']);
  // ... verrät aber keine Werte und keinen Stacktrace.
  assert.doesNotMatch(JSON.stringify(r.json), /kurz|postgres:|at |Error:/);
});

test('geschützte Endpunkte verlangen Anmeldung', async () => {
  const c = client(ctx.base, 'Kristina');
  for (const [m, u, b] of [['GET', '/api/state'], ['PUT', '/api/item', { collection: 'tasks', id: 'a', data: {} }], ['DELETE', '/api/item?collection=tasks&id=a'], ['POST', '/api/log', { entries: ['x'] }], ['GET', '/api/photo'], ['GET', '/api/maps?u=https://maps.app.goo.gl/x']]) {
    const r = await c.api(m, u, b);
    assert.equal(r.status, 401, `${m} ${u}`);
  }
});

test('Login: falscher Code abgelehnt, richtiger setzt sicheres Cookie', async () => {
  const c = client(ctx.base);
  assert.equal((await c.login('falscher-code-xyz')).status, 401);
  const ok = await c.login();
  assert.equal(ok.status, 200);
  assert.match(ok.setCookie, /HttpOnly/);
  assert.match(ok.setCookie, /SameSite=Strict/);
  assert.doesNotMatch(ok.setCookie, /Secure/, 'lokal über http ohne Secure');
  const https = await client(ctx.base).api('POST', '/api/login', { code: CODE }, { 'x-forwarded-proto': 'https' });
  assert.match(https.setCookie, /Secure/, 'hinter https mit Secure');
});

test('Anfragen ohne X-Requested-With werden abgelehnt (CSRF-Schutz)', async () => {
  const r = await fetch(ctx.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: CODE }) });
  assert.equal(r.status, 403);
});

test('manipulierte oder abgelaufene Sitzung wird abgelehnt', async () => {
  const c = client(ctx.base, 'Kristina'); await c.login();
  const good = c.cookie;
  c.cookie = good.slice(0, -3) + 'abc';
  assert.equal((await c.api('GET', '/api/state')).status, 401);
  const { sign } = require('../api/_lib');
  c.cookie = 'pz_session=' + sign({ exp: Date.now() - 1000, v: 1 }, 'x'.repeat(40));
  assert.equal((await c.api('GET', '/api/state')).status, 401);
  c.cookie = 'pz_session=' + sign({ exp: Date.now() + 100000, v: 1 }, 'andere-geheimnis-andere-geheimnis-12');
  assert.equal((await c.api('GET', '/api/state')).status, 401, 'mit falschem Schlüssel signiert');
  c.cookie = good;
  assert.equal((await c.api('GET', '/api/state')).status, 200);
});

test('Fehlversuche werden begrenzt und der richtige Code wird dann nicht angenommen', async () => {
  setEnv();
  const c = client(ctx.base);
  const hdr = { 'x-forwarded-for': '203.0.113.9' };
  for (let i = 0; i < 5; i++) assert.equal((await c.api('POST', '/api/login', { code: 'nope-nope-nope-1' }, hdr)).status, 401);
  assert.equal((await c.api('POST', '/api/login', { code: CODE }, hdr)).status, 429);
  // andere Adresse bleibt unberührt
  assert.equal((await c.api('POST', '/api/login', { code: CODE }, { 'x-forwarded-for': '203.0.113.10' })).status, 200);
  const raw = await ctx.direct.query('SELECT ip_hash FROM login_attempts');
  assert.ok(raw.rows.every((r) => !r.ip_hash.includes('203.0.113')), 'IP wird nur als Hash gespeichert');
});

test('State: Vorlagen werden einmalig angelegt, Konfiguration kommt erst nach Login', async () => {
  const c = client(ctx.base, 'Kristina'); await c.login();
  const s = (await c.api('GET', '/api/state')).json;
  assert.deepEqual(s.config.people, ['Kristina', 'Stefan']);
  assert.equal(s.config.careName, 'Dieter');
  assert.match(s.config.feed, /^\/api\/ics\?feed=/);
  assert.equal(s.items.tpls.length, 3);
  assert.equal(s.items.tpls[0].data.n, 'Pflegedienst');
  assert.equal(s.items.tpls[0].data.to, '', 'keine erfundenen Empfänger');
  const again = (await c.api('GET', '/api/state')).json;
  assert.equal(again.items.tpls.length, 3, 'nicht doppelt angelegt');
  const unchanged = (await c.api('GET', '/api/state?rev=' + encodeURIComponent(s.rev))).json;
  assert.equal(unchanged.unchanged, true);
});

test('Anlegen, Lesen, Ändern mit Versionsprüfung, Löschen', async () => {
  const a = client(ctx.base, 'Kristina'); await a.login();
  const b = client(ctx.base, 'Stefan'); await b.login();
  const put = await a.api('PUT', '/api/item', { collection: 'tasks', id: 't-1', data: { t: 'Test', st: 0 }, baseRev: null });
  assert.equal(put.status, 200);
  const s1 = (await b.api('GET', '/api/state')).json;
  const item = s1.items.tasks.find((x) => x.id === 't-1');
  assert.equal(item.data.t, 'Test');
  // doppelte Neuanlage
  assert.equal((await b.api('PUT', '/api/item', { collection: 'tasks', id: 't-1', data: { t: 'Doppelt' }, baseRev: null })).status, 409);
  // Stefan ändert mit aktueller Version
  const up = await b.api('PUT', '/api/item', { collection: 'tasks', id: 't-1', data: { t: 'Test 2', st: 1 }, baseRev: item.rev });
  assert.equal(up.status, 200);
  // Kristina ändert mit veralteter Version -> Konflikt
  const stale = await a.api('PUT', '/api/item', { collection: 'tasks', id: 't-1', data: { t: 'Überschrieben' }, baseRev: put.json.rev });
  assert.equal(stale.status, 409);
  const cur = (await a.api('GET', '/api/state')).json.items.tasks.find((x) => x.id === 't-1');
  assert.equal(cur.data.t, 'Test 2');
  const who = await ctx.direct.query("SELECT created_by, updated_by FROM items WHERE id='t-1'");
  assert.deepEqual(who.rows[0], { created_by: 'Kristina', updated_by: 'Stefan' });
  // Löschen: unsichtbar, Datensatz bleibt erhalten, Änderung wird erkannt
  const before = (await a.api('GET', '/api/state')).json.rev;
  assert.equal((await a.api('DELETE', '/api/item?collection=tasks&id=t-1')).status, 200);
  const after = (await a.api('GET', '/api/state?rev=' + encodeURIComponent(before))).json;
  assert.notEqual(after.unchanged, true, 'Löschung ändert den Stand');
  assert.ok(!after.items.tasks.some((x) => x.id === 't-1'));
  const kept = await ctx.direct.query("SELECT deleted_at FROM items WHERE id='t-1'");
  assert.ok(kept.rows[0].deleted_at, 'Soft-Delete');
  assert.equal((await a.api('DELETE', '/api/item?collection=tasks&id=t-1')).status, 404);
  // Veraltete Änderung an gelöschtem Eintrag -> Konflikt
  assert.equal((await b.api('PUT', '/api/item', { collection: 'tasks', id: 't-1', data: { t: 'Zombie' }, baseRev: up.json.rev })).status, 409);
});

test('Eingaben werden geprüft: Sammlung, ID, Größe, Person', async () => {
  const c = client(ctx.base, 'Kristina'); await c.login();
  const put = (body) => c.api('PUT', '/api/item', body);
  assert.equal((await put({ collection: 'users', id: 'a', data: {} })).status, 400);
  assert.equal((await put({ collection: 'dx', id: 'a', data: {} })).status, 400, 'keine Diagnosen-Sammlung');
  assert.equal((await put({ collection: 'meds', id: 'a', data: {} })).status, 400, 'keine Medikamenten-Sammlung');
  assert.equal((await put({ collection: 'tasks', id: "a'; DROP TABLE items;--", data: {} })).status, 400);
  assert.equal((await put({ collection: 'tasks', id: 'a', data: 'text' })).status, 400);
  assert.equal((await put({ collection: 'tasks', id: 'a', data: [1] })).status, 400);
  assert.equal((await put({ collection: 'tasks', id: 'a', data: { t: 'x'.repeat(9000) } })).status, 400);
  assert.equal((await put({ collection: 'tasks', id: 'a', data: { blob: 'y'.repeat(7000).repeat(20).split('').slice(0, 0).join('') || 'ok', arr: Array(2500).fill(1) } })).status, 400);
  assert.equal((await put({ collection: 'trip', id: 'anders', data: {} })).status, 400);
  const nobody = client(ctx.base); nobody.cookie = c.cookie;
  assert.equal((await nobody.api('PUT', '/api/item', { collection: 'tasks', id: 'p', data: { t: 'x' }, baseRev: null })).status, 400, 'ohne Person');
  const fake = client(ctx.base, 'Mallory'); fake.cookie = c.cookie;
  assert.equal((await fake.api('PUT', '/api/item', { collection: 'tasks', id: 'p', data: { t: 'x' }, baseRev: null })).status, 400, 'unbekannte Person');
  const t = await ctx.direct.query("SELECT to_regclass('public.items') AS t");
  assert.ok(t.rows[0].t, 'Tabelle noch vorhanden');
});

test('Aktivitätsprotokoll: Einträge mit Person, nicht änderbar, Löschung wird automatisch protokolliert', async () => {
  const c = client(ctx.base, 'Stefan'); await c.login();
  assert.equal((await c.api('POST', '/api/log', { entries: ['Aufgabe angelegt: Test', 5, ''] })).status, 200);
  const s = (await c.api('GET', '/api/state')).json;
  assert.ok(s.activity.some((a) => a.actor === 'Stefan' && a.summary === 'Aufgabe angelegt: Test'));
  assert.ok(s.activity.some((a) => /gelöscht/.test(a.summary)), 'automatischer Löscheintrag');
  await assert.rejects(ctx.direct.query("UPDATE activity SET summary='x'"), /append-only/);
  await assert.rejects(ctx.direct.query('DELETE FROM activity'), /append-only/);
  await assert.rejects(ctx.direct.query('TRUNCATE activity'), /append-only/);
});

test('Foto nur nach Anmeldung; ohne Datei sauberes 404', async () => {
  const c = client(ctx.base, 'Kristina'); await c.login();
  const f = path.join(__dirname, '..', 'private', 'dieter.jpg');
  const had = fs.existsSync(f);
  const bak = had ? fs.readFileSync(f) : null;
  if (had) fs.unlinkSync(f);
  assert.equal((await c.api('GET', '/api/photo')).status, 404);
  fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const r = await c.api('GET', '/api/photo');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.match(r.headers.get('cache-control'), /private/);
  if (bak) fs.writeFileSync(f, bak); else fs.unlinkSync(f);
});

test('Logout beendet die Sitzung im Browser', async () => {
  const c = client(ctx.base, 'Kristina'); await c.login();
  const r = await c.api('POST', '/api/logout', {});
  assert.match(r.setCookie, /Max-Age=0/);
  assert.equal((await c.api('GET', '/api/state')).status, 401);
});

test('Die öffentliche Seite enthält keine Daten und kein Foto', async () => {
  const r = await fetch(ctx.base + '/');
  const t = r.status === 200 ? await r.text() : '';
  assert.doesNotMatch(t, /data:image\/jpeg;base64/);
  assert.doesNotMatch(t, /Dieter|Kristina|Stefan/);
});

test('Foto: hochladen, ausliefern, Ausschnitt merken, zurücksetzen', async () => {
  const c = client(ctx.base, 'Kristina');
  await c.login();
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  // Ohne Upload liefert die App weiter das mitgelieferte Bild aus
  const vorher = await c.api('GET', '/api/photo');
  assert.equal(vorher.status, 200);
  assert.match(vorher.headers.get('content-type'), /image\/jpeg/);

  // Was kein Bild ist, kommt nicht in die Datenbank
  assert.equal((await c.api('POST', '/api/photo', { data: 'nicht-wirklich-ein-bild' })).status, 400);
  assert.equal((await c.api('POST', '/api/photo', { data: 'data:text/html;base64,' + PNG })).status, 400);

  const up = await c.api('POST', '/api/photo', { data: 'data:image/png;base64,' + PNG, pos: '40% 18%' });
  assert.equal(up.status, 200);
  const nachher = await c.api('GET', '/api/photo');
  assert.match(nachher.headers.get('content-type'), /image\/png/);
  assert.equal(nachher.json.toString('base64'), PNG, 'genau das hochgeladene Bild');

  const st = await c.api('GET', '/api/state');
  assert.equal(st.json.config.photoPos, '40% 18%');
  assert.ok(Number(st.json.config.photoRev) > 0, 'Version zaehlt hoch, damit der Browser neu laedt');
  assert.ok(st.json.activity.some((a) => /Foto geändert/.test(a.summary)), 'steht im Protokoll');

  // Ausschnitt allein verschieben, ohne neues Bild
  await c.api('POST', '/api/photo', { pos: '55% 60%' });
  const st2 = await c.api('GET', '/api/state');
  assert.equal(st2.json.config.photoPos, '55% 60%');
  assert.ok(Number(st2.json.config.photoRev) > Number(st.json.config.photoRev));

  // Zuruecksetzen bringt das mitgelieferte Bild zurueck
  assert.equal((await c.api('DELETE', '/api/photo')).status, 200);
  assert.match((await c.api('GET', '/api/photo')).headers.get('content-type'), /image\/jpeg/);
});

test('Packliste: Link zum Abhaken ohne Konto, aber nicht zum Ändern', async () => {
  const c = client(ctx.base, 'Kristina');
  await c.login();
  await c.api('PUT', '/api/item', { collection: 'pack', id: 'pk1', data: { t: 'Lesebrille', done: false } });
  await c.api('PUT', '/api/item', { collection: 'pack', id: 'pk2', data: { t: 'Medikamentenbox', done: false } });
  const link = (await c.api('GET', '/api/state')).json.config.packLink;
  assert.match(link, /^\/liste\?t=/);
  const token = new URL('http://x' + link).searchParams.get('t');

  // Papa: kein Cookie, nur der Link
  const papa = client(ctx.base);
  const liste = await papa.api('GET', `/api/pack?t=${encodeURIComponent(token)}`);
  assert.equal(liste.status, 200);
  assert.deepEqual(liste.json.items.map((i) => [i.t, i.done]), [['Lesebrille', false], ['Medikamentenbox', false]]);

  assert.equal((await papa.api('POST', `/api/pack?t=${encodeURIComponent(token)}`, { id: 'pk1', done: true })).status, 200);
  const nachher = await papa.api('GET', `/api/pack?t=${encodeURIComponent(token)}`);
  assert.deepEqual(nachher.json.items.map((i) => i.done), [true, false]);

  // Falscher Link oeffnet nichts
  assert.equal((await papa.api('GET', '/api/pack?t=falsch')).status, 401);
  // Der Link gilt nur fuer die Packliste
  assert.equal((await papa.api('GET', `/api/state?t=${encodeURIComponent(token)}`)).status, 401);
  assert.equal((await papa.api('DELETE', '/api/item?collection=pack&id=pk1')).status, 401);
  assert.equal((await papa.api('PUT', '/api/item', { collection: 'pack', id: 'pk3', data: { t: 'X' } })).status, 401);
  // Was es nicht gibt, laesst sich auch nicht abhaken
  assert.equal((await papa.api('POST', `/api/pack?t=${encodeURIComponent(token)}`, { id: 'gibtsnicht', done: true })).status, 404);

  // Das Abhaken steht im Protokoll
  const act = (await c.api('GET', '/api/state')).json.activity;
  assert.ok(act.some((a) => /Eingepackt: Lesebrille/.test(a.summary)));
});

test('Reise als Kalendereintrag, auch über den Packlisten-Link', async () => {
  const c = client(ctx.base, 'Kristina');
  await c.login();
  await c.api('PUT', '/api/item', { collection: 'trip', id: 'trip', data: { from: '2027-03-05', to: '2027-03-12', grund: 'Kur in Bad Beispiel' } });
  const token = new URL('http://x' + (await c.api('GET', '/api/state')).json.config.packLink).searchParams.get('t');

  const r = await c.api('GET', '/api/reise');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/calendar/);
  const ics = r.json.toString('utf8').replace(/\r\n /g, '');
  assert.match(ics, /SUMMARY:Kur in Bad Beispiel/);
  assert.match(ics, /DTSTART;VALUE=DATE:20270305/);
  assert.match(ics, /DTEND;VALUE=DATE:20270313/, 'Kalender-Ende ist der Tag danach, sonst fehlt der letzte Reisetag');
  assert.match(ics, /DESCRIPTION:8 Tage/);

  // Dieter kommt mit dem Packlisten-Link an denselben Eintrag
  const papa = client(ctx.base);
  assert.equal((await papa.api('GET', `/api/reise?t=${encodeURIComponent(token)}`)).status, 200);
  assert.equal((await papa.api('GET', '/api/reise')).status, 401);
  assert.equal((await papa.api('GET', '/api/reise?t=falsch')).status, 401);
  // Grund und Zeitraum stehen auch auf seiner Packlisten-Seite
  const liste = (await papa.api('GET', `/api/pack?t=${encodeURIComponent(token)}`)).json;
  assert.equal(liste.grund, 'Kur in Bad Beispiel');
  assert.equal(liste.from, '2027-03-05');
});

test('Google-Maps-Link: der Server ruft nur Google auf', async () => {
  const c = client(ctx.base, 'Kristina');
  await c.login();
  for (const u of ['https://example.com/maps/place/X', 'http://127.0.0.1:5432/', 'file:///etc/passwd', '']) {
    const r = await c.api('GET', '/api/maps?u=' + encodeURIComponent(u));
    assert.equal(r.status, 400, u);
    assert.match(r.json.error, /Google-Maps-Link/);
  }
  // Ein ausgeschriebener Link braucht gar keinen Aufruf nach draußen
  const ok = await c.api('GET', '/api/maps?u=' + encodeURIComponent(
    'https://www.google.com/maps/place/Praxis+Beispiel,+Musterweg+9,+90402+N%C3%BCrnberg/@49,11,17z'));
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { n: 'Praxis Beispiel', adr: 'Musterweg 9, 90402 Nürnberg' });
});
