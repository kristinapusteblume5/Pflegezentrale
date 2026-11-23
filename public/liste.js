// Papas Packliste: ohne Anmeldung, nur Abhaken. Der Link im Adressfeld ist der Schluessel.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const T = new URL(location.href).searchParams.get('t') || '';
const CAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4M12 13v5M9.5 15.5L12 18l2.5-2.5"/></svg>';
const KAT = [['an', 'Anziehsachen'], ['tech', 'Technik'], ['kos', 'Kosmetik'], ['son', 'Sonstiges']];
const katOf = (i) => (KAT.some((k) => k[0] === i.k) ? i.k : 'son');
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';

let items = [];
let care = '';
let from = '';
let to = '';
let grund = '';
let flashT = null;

const fmt = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(d + 'T00:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '');

function flash(msg) {
  const e = $('#flash');
  e.textContent = msg;
  e.classList.add('on');
  clearTimeout(flashT);
  flashT = setTimeout(() => e.classList.remove('on'), 1800);
}

function message(title, text) {
  $('#v').innerHTML = `<div class="msg"><b>${esc(title)}</b>${esc(text)}</div>`;
}

function render() {
  const done = items.filter((i) => i.done).length;
  const span = from && to ? `${fmt(from)} bis ${fmt(to)}` : '';
  $('#v').innerHTML = `
    <h1>Packliste</h1>
    ${grund ? `<div class="sub grund">${esc(grund)}</div>` : ''}
    <div class="sub">${span ? esc(span) : 'Für die Reise'}</div>
    ${span ? `<a class="cal" href="/api/reise?t=${encodeURIComponent(T)}">${CAL}Reise in meinen Kalender</a>` : ''}
    ${items.length ? `<div class="bar"><i style="width:${Math.round((done / items.length) * 100)}%"></i></div>
    <div class="sub">${done} von ${items.length} eingepackt</div>` : ''}
    ${KAT.map(([k, label]) => {
      const l = items.filter((i) => katOf(i) === k);
      if (!l.length) return '';
      return `<h2>${label}</h2>
      <ul>${l.map((i) => `<li><button class="row${i.done ? ' on' : ''}" data-id="${esc(i.id)}" aria-pressed="${i.done}">
        <span class="box">${CHECK}</span><span class="t">${esc(i.t)}</span></button></li>`).join('')}</ul>`;
    }).join('')}
    <div class="note">${items.length ? 'Tippe an, was eingepackt ist. Es wird sofort gespeichert.' : 'Auf der Liste steht noch nichts. Sobald etwas eingetragen ist, erscheint es hier.'}</div>`;
}

async function toggle(id) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  const vorher = it.done;
  it.done = !vorher; // sofort anzeigen, damit sich das Antippen nicht zaeh anfuehlt
  render();
  try {
    const r = await fetch(`/api/pack?t=${encodeURIComponent(T)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pz' },
      body: JSON.stringify({ id, done: it.done }),
    });
    if (!r.ok) throw new Error('nicht gespeichert');
    flash(it.done ? 'Eingepackt' : 'Wieder offen');
  } catch (_) {
    it.done = vorher;
    render();
    flash('Nicht gespeichert. Noch einmal versuchen.');
  }
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('button.row');
  if (b) toggle(b.dataset.id);
});

async function load() {
  if (!T) return message('Dieser Link ist unvollständig', 'Bitte den Link noch einmal aus der Nachricht öffnen.');
  try {
    const r = await fetch(`/api/pack?t=${encodeURIComponent(T)}`, { headers: { 'X-Requested-With': 'pz' } });
    if (r.status === 401) return message('Dieser Link gilt nicht mehr', 'Bitte in der Familie nach einem neuen Link fragen.');
    if (!r.ok) throw new Error('Fehler');
    const d = await r.json();
    items = d.items || [];
    care = d.careName || '';
    from = d.from || '';
    to = d.to || '';
    grund = d.grund || '';
    document.title = 'Club Hentze';
    render();
  } catch (_) {
    message('Die Liste konnte nicht geladen werden', 'Prüfe die Verbindung und lade die Seite neu.');
  }
}

load();
// Beim Zurueckkehren auf die Seite den neuesten Stand holen
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
