'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../api/_maps');

test('Google-Maps-Link: Name und Adresse werden getrennt', () => {
  assert.deepEqual(
    M.parsePlace('https://www.google.com/maps/place/Zahnarztpraxis+Dr.+M%C3%BCller,+Hauptstra%C3%9Fe+1,+90402+N%C3%BCrnberg/@49.45,11.07,17z/data=!3m1'),
    { n: 'Zahnarztpraxis Dr. Müller', adr: 'Hauptstraße 1, 90402 Nürnberg' });
  assert.deepEqual(M.parsePlace('https://www.google.com/maps/place/Praxis+am+Markt/@49.45,11.07,17z'),
    { n: 'Praxis am Markt', adr: '' }, 'ohne Adresse bleibt wenigstens der Name');
  assert.deepEqual(M.parsePlace('https://maps.google.de/maps?q=Apotheke+Beispiel,+Beispielweg+22,+90402+N%C3%BCrnberg'),
    { n: 'Apotheke Beispiel', adr: 'Beispielweg 22, 90402 Nürnberg' });
  // Eine Praxis mit Komma im Namen: die Hausnummer zeigt, wo die Adresse anfängt
  assert.deepEqual(M.parsePlace('https://www.google.com/maps/place/Dres.+med.+Muster,+Probe+und+Kollegen,+Beispielstr.+3,+90402+N%C3%BCrnberg/@49,11,17z'),
    { n: 'Dres. med. Muster, Probe und Kollegen', adr: 'Beispielstr. 3, 90402 Nürnberg' });
});

test('Google-Maps-Link: nur Google, und nur echte Orte', () => {
  for (const bad of [
    'https://example.com/maps/place/Boeser+Link',
    'http://localhost/maps/place/X',
    'https://maps.app.goo.gl.angreifer.test/x',
    'file:///etc/passwd',
    'nicht mal eine adresse',
  ]) assert.equal(M.okUrl(bad), null, bad);
  assert.ok(M.okUrl('https://maps.app.goo.gl/abc123'), 'Kurzlinks sind erlaubt');
  assert.equal(M.parsePlace('https://www.google.com/maps/search/?api=1&query=49.45,11.07'), null,
    'reine Koordinaten ergeben keinen Kontakt');
});

test('Kurzlink wird verfolgt, aber nur bis zu einer Google-Adresse', async () => {
  const antwort = (loc) => ({ headers: { get: () => loc } });
  const ziel = 'https://www.google.com/maps/place/Praxis+Beispiel,+Musterweg+9,+90402+N%C3%BCrnberg/@49,11,17z';
  let gerufen = [];
  const fake = async (u) => { gerufen.push(u); return antwort(ziel); };
  assert.deepEqual(await M.resolve('https://maps.app.goo.gl/abc123', fake),
    { n: 'Praxis Beispiel', adr: 'Musterweg 9, 90402 Nürnberg' });
  assert.deepEqual(gerufen, ['https://maps.app.goo.gl/abc123'], 'genau ein Aufruf');

  // Umleitung weg von Google wird nicht verfolgt
  assert.equal(await M.resolve('https://maps.app.goo.gl/abc', async () => antwort('https://angreifer.test/geheim')), null);
  // Endlose Umleitung läuft nicht ewig
  let n = 0;
  assert.equal(await M.resolve('https://maps.app.goo.gl/abc', async () => { n++; return antwort('https://maps.app.goo.gl/x' + n); }), null);
  assert.ok(n <= 6, 'höchstens sechs Schritte, tatsächlich ' + n);
  // Ein Server, der nicht antwortet, führt nicht zu einem Absturz
  assert.equal(await M.resolve('https://maps.app.goo.gl/abc', async () => { throw new Error('offline'); }), null);
});
