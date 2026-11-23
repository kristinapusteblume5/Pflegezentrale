'use strict';
// Liest Name und Adresse aus einem Google-Maps-Link, damit man einen Arzt nicht abtippen muss.
// Telefon und Oeffnungszeiten stehen nicht im Link - die bleiben Handarbeit.

// Nur Google-Adressen. Ein Link auf etwas anderes wird nicht geoeffnet.
const HOST = /^(maps\.app\.goo\.gl|goo\.gl|maps\.google\.[a-z.]{2,8}|www\.google\.[a-z.]{2,8}|google\.[a-z.]{2,8})$/;

function okUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch (_) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!HOST.test(u.hostname)) return null;
  u.protocol = 'https:';
  return u;
}

const clean = (s) => String(s || '').replace(/\+/g, ' ').replace(/\s+/g, ' ').trim();

function decode(s) {
  try { return clean(decodeURIComponent(s)); } catch (_) { return clean(s); }
}

/** Zerlegt "Praxis Dr. Muster, Hauptstr. 1, 90402 Nürnberg" in Name und Adresse. */
function split(text) {
  const t = clean(text);
  if (!t) return null;
  const teile = t.split(/\s*,\s*/).filter(Boolean);
  if (teile.length < 2) return { n: t, adr: '' };
  // Eine Hausnummer oder eine Postleitzahl zeigt an, wo die Adresse anfaengt
  let i = teile.findIndex((x) => /\d/.test(x));
  if (i < 1) i = 1;
  return { n: teile.slice(0, i).join(', '), adr: teile.slice(i).join(', ') };
}

/** Holt Name und Adresse aus einem ausgeschriebenen Maps-Link. */
function parsePlace(raw) {
  const u = okUrl(raw);
  if (!u) return null;
  const m = u.pathname.match(/\/maps\/place\/([^/]+)/);
  if (m && !/^@/.test(m[1])) {
    const r = split(decode(m[1]));
    if (r && r.n) return r;
  }
  for (const k of ['q', 'query', 'destination']) {
    const v = u.searchParams.get(k);
    // "49.45,11.07" sind nur Koordinaten, daraus wird kein Kontakt
    if (v && !/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(v.trim())) {
      const r = split(decode(v));
      if (r && r.n) return r;
    }
  }
  return null;
}

/**
 * Folgt einem Kurzlink (maps.app.goo.gl) bis zur ausgeschriebenen Adresse.
 * Jeder Zwischenschritt muss wieder bei Google landen.
 */
async function resolve(raw, fetchImpl = globalThis.fetch, max = 6) {
  let u = okUrl(raw);
  if (!u) return null;
  for (let i = 0; i < max; i++) {
    const direkt = parsePlace(u.href);
    if (direkt) return direkt;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    let r;
    try {
      r = await fetchImpl(u.href, { redirect: 'manual', signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
    } catch (_) { return null; } finally { clearTimeout(t); }
    const loc = r && typeof r.headers?.get === 'function' ? r.headers.get('location') : null;
    if (!loc) return null;
    let next;
    try { next = okUrl(new URL(loc, u.href).href); } catch (_) { return null; }
    if (!next) return null;
    u = next;
  }
  return parsePlace(u.href);
}

module.exports = { parsePlace, resolve, okUrl, split };
