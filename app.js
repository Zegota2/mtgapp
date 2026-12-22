/* Mijn MTG-collectie: plain JS, geen build-stap. Data via Scryfall (https://scryfall.com/docs/api). */
'use strict';
{
const API = 'https://api.scryfall.com';
const KEY_COL = 'mtg.collection.v1', KEY_PRICES = 'mtg.prices.v1', KEY_SET = 'mtg.settings.v1';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const COND = {MT:'Mint',NM:'Near Mint',EX:'Excellent',GD:'Good',LP:'Light Played',PL:'Played',PO:'Poor'};
const FIN = {nonfoil:'Normaal',foil:'Foil',etched:'Etched foil'};

const F = window.MTGFilters;

/* ---------- opslag ---------- */
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { toast('Opslaan mislukt: ' + e.message); return false; } };
/* Plaatjes-URL's zijn af te leiden uit het Scryfall-ID; niet opslaan scheelt ~40% ruimte (nodig voor grote collecties). */
const imgUrl = (sid, size) => `https://cards.scryfall.io/${size}/front/${sid[0]}/${sid[1]}/${sid}.jpg`;
const slim = e => { const o = {...e};
  if (o.sid && o.img?.split('?')[0] === imgUrl(o.sid, 'small')) delete o.img;
  if (o.sid && o.imgLarge?.split('?')[0] === imgUrl(o.sid, 'normal')) delete o.imgLarge;
  return o; };
const hydrate = e => { if (e?.sid && !('img' in e)) { e.img = imgUrl(e.sid, 'small'); e.imgLarge ||= imgUrl(e.sid, 'normal'); } return e; };
let col = load(KEY_COL, []).map(hydrate);
let prices = load(KEY_PRICES, {});
let settings = Object.assign({cur:'eur'}, load(KEY_SET, {}));
const persist = () => { const ok = save(KEY_COL, col.map(slim)); save(KEY_PRICES, prices); window.dispatchEvent(new CustomEvent('mtg:collection')); return ok; };
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

/* ---------- Scryfall (tempo en wachten: zie scryfall.js) ---------- */
async function sf(path, opts, wait) {
  const res = await scryFetch(path.startsWith('http') ? path : API + path, opts, wait);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(j.details || ('HTTP ' + res.status)); e.status = res.status; throw e; }
  return j;
}

/* ---------- helpers ---------- */
const img = (c, size = 'normal') => c.image_uris?.[size] || c.card_faces?.[0]?.image_uris?.[size] || '';
const priceOf = (p, finish, cur = settings.cur) => {
  if (!p) return null;
  const k = cur + (finish === 'foil' ? '_foil' : finish === 'etched' ? (cur === 'usd' ? '_etched' : '_foil') : '');
  const v = p[k] ?? (finish === 'etched' ? p[cur + '_foil'] : null);
  return v == null ? null : +v;
};
const pickPrices = c => { const p = {at: Date.now()};             // lege prijzen weglaten: scheelt opslag
  for (const k of ['eur', 'eur_foil', 'usd', 'usd_foil', 'usd_etched']) if (c.prices?.[k] != null) p[k] = c.prices[k];
  return p; };
const fmt = v => v == null ? 'geen prijs' : new Intl.NumberFormat('nl-NL', {style:'currency', currency: settings.cur.toUpperCase()}).format(v);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }
function ago(ts) {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 2) return 'prijzen net bijgewerkt';
  if (m < 60) return `prijzen ${m} min oud`;
  const h = Math.round(m / 60); if (h < 36) return `prijzen ${h} uur oud`;
  return `prijzen ${Math.round(h / 24)} dagen oud`;
}

/* ---------- tabs ---------- */
function show(view) {
  if (view === 'add') { view = 'collection'; setScope('all'); search(); }      // oude link: Toevoegen zit nu in Collectie
  document.querySelectorAll('.view').forEach(v => v.hidden = v.id !== 'view-' + view);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  if (location.hash.slice(1) !== view) history.replaceState(null, '', '#' + view);
  window.dispatchEvent(new CustomEvent('mtg:view', {detail: view}));
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => show(b.dataset.view));
window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'collection'));

/* ---------- collectie renderen ---------- */
const CHUNK = 120;                              // regels per keer tekenen; de rest volgt bij het scrollen
let colRows = [], drawn = 0, listKey = '';
function render() {
  const sort = $('#colSort').value;
  let total = 0, count = 0, oldest = Infinity;
  const rows = col.map(e => {
    const p = prices[e.sid]; const unit = priceOf(p, e.finish);
    if (p?.at) oldest = Math.min(oldest, p.at);
    total += (unit || 0) * e.qty; count += e.qty;
    return {e, unit, sum: unit == null ? null : unit * e.qty};
  });
  $('#totalValue').textContent = fmt(total);
  $('#countLine').textContent = `${count} ${count === 1 ? 'kaart' : 'kaarten'}, ${col.length} ${col.length === 1 ? 'regel' : 'regels'}`;
  $('#priceAge').textContent = col.length ? ago(oldest === Infinity ? 0 : oldest) : '';
  $('#colEmpty').hidden = col.length > 0 || scope() !== 'own';
  if (scope() !== 'own') { colRows = []; drawn = 0; listKey = ''; $('#colList').innerHTML = ''; markOwned(); return; }
  const w = wanted(), hits = w.remote ? ownHits(w.remote) : null, loc = F.local('add');
  const list = rows.filter(({e}) => loc.ok(e) && (!w.text || `${e.name} ${e.setName} ${e.set} ${e.cn}`.toLowerCase().includes(w.text))
    && (!hits || hits.oids.has(e.oid) || hits.names.has(e.name)));
  const by = {value: (a, b) => (b.sum ?? -1) - (a.sum ?? -1), unit: (a, b) => (b.unit ?? -1) - (a.unit ?? -1) || (b.sum ?? -1) - (a.sum ?? -1), name: (a, b) => a.e.name.localeCompare(b.e.name),
    added: (a, b) => b.e.added - a.e.added, set: (a, b) => a.e.setName.localeCompare(b.e.setName) || (parseInt(a.e.cn) - parseInt(b.e.cn))};
  list.sort(by[sort]);
  const key = [sort, w.text, w.remote, F.query('add')].join('|');
  const n = key === listKey ? Math.max(CHUNK, drawn) : CHUNK;       // zelfde lijst: scrollpositie houden
  colRows = list; listKey = key; drawn = Math.min(n, list.length);
  $('#colList').innerHTML = colRows.slice(0, drawn).map(rowHtml).join('') || (col.length && !hits?.busy ? '<li class="empty">Niets gevonden in je collectie.</li>' : '');
  ownHint(w, hits);
}
const rowHtml = ({e, unit, sum}) => `
    <li class="item" data-id="${esc(e.id)}" tabindex="0">
      ${e.img ? `<img src="${esc(e.img)}" alt="" loading="lazy">` : '<div class="ph">?</div>'}
      <div>
        <div class="nm"><span class="qty">${e.qty}×</span> ${esc(e.name)}</div>
        <div class="meta"><span>${esc(e.setName)} #${esc(e.cn)}</span>
          ${e.finish !== 'nonfoil' ? `<span class="tag foil">${esc(FIN[e.finish])}</span>` : ''}
          <span class="tag">${esc(e.cond)}</span>${e.lang !== 'en' ? `<span class="tag">${esc(e.lang.toUpperCase())}</span>` : ''}</div>
      </div>
      <div class="pr"><strong>${sum == null ? '<span>geen prijs</span>' : esc(fmt(sum))}</strong>${e.qty > 1 && unit != null ? `<span>${esc(fmt(unit))} p.st.</span>` : ''}</div>
    </li>`;
function drawMore() {
  if (drawn >= colRows.length) return;
  const from = drawn; drawn = Math.min(drawn + CHUNK, colRows.length);
  $('#colList').insertAdjacentHTML('beforeend', colRows.slice(from, drawn).map(rowHtml).join(''));
}
window.addEventListener('scroll', () => { if (!$('#view-collection').hidden && innerHeight + scrollY > document.documentElement.scrollHeight - 1500) drawMore(); }, {passive: true});
$('#colSort').onchange = () => { settings.sort = $('#colSort').value; save(KEY_SET, settings); render(); };
const openItem = ev => { const li = ev.target.closest('.item'); if (li) openEdit(col.find(e => e.id === li.dataset.id)); };
$('#colList').onclick = openItem;
$('#colList').onkeydown = ev => { if (ev.key === 'Enter') openItem(ev); };

/* ---------- prijzen verversen (75 per verzoek) ---------- */
const olderThan = ms => [...new Set(col.map(e => e.sid))].filter(id => !(Date.now() - prices[id]?.at < ms));
/* Haalt alleen prijzen op die ouder zijn dan maxAge en bewaart tussendoor, zodat een onderbroken ronde later verdergaat. */
async function refreshPrices(quiet, maxAge) {
  const ids = olderThan(maxAge);
  if (!ids.length) { if (!quiet && col.length) toast('Prijzen zijn al bijgewerkt'); return; }
  const btn = $('#refreshPrices'); btn.disabled = true;
  let done = 0, error = null;
  try {
    while (done < ids.length) {
      const batch = ids.slice(done, done + 75);
      btn.textContent = `Bezig… ${done + batch.length}/${ids.length}`;
      const r = await sf('/cards/collection', {method: 'POST', body: JSON.stringify({identifiers: batch.map(id => ({id}))})},
        {patient: true, onWait: msg => btn.textContent = msg});
      r.data.forEach(c => prices[c.id] = pickPrices(c));
      done += batch.length;
      if (done % 750 === 0) save(KEY_PRICES, prices);
    }
  } catch (e) { error = e; }
  btn.disabled = false; btn.textContent = 'Prijzen verversen';
  if (done) { save(KEY_PRICES, prices); window.dispatchEvent(new CustomEvent('mtg:collection')); render(); }
  if (error) toast(`Prijzen ophalen gestopt bij ${done} van ${ids.length}: ${error.message}`);
  else if (!quiet) toast('Prijzen bijgewerkt');
}
$('#refreshPrices').onclick = () => refreshPrices(false, 3600e3);

/* ---------- zoeken: één zoekbalk voor je collectie en voor alle kaarten ---------- */
let next = null, acSel = -1, acTimer, searchNo = 0;
const q = $('#q'), ac = $('#ac');
function scope() { return F.owned('add'); }     // own = mijn collectie, all = alle kaarten, not = niet in collectie
function setScope(v) {
  F.setOwned('add', v);
  $(`#scope input[value=${v}]`).checked = true;
  $('#colTools').hidden = v !== 'own';
  $('#searchAll').hidden = true;
  q.placeholder = v === 'own' ? 'Zoek in je collectie' : 'Kaartnaam, of setcode + nummer';
  clearTimeout(acTimer); ac.hidden = true;
}
$('#scope').onchange = ev => { setScope(ev.target.value); search(); };
$('#searchAll').onclick = () => { setScope('all'); search(); scrollTo(0, 0); };
$('#addMore').onclick = () => { const r = $('#bulkRow'); r.hidden = !r.hidden; $('#addMore').setAttribute('aria-expanded', !r.hidden); };
function showCollection() { q.value = ''; setScope('own'); search(); show('collection'); }

/* Zoeken in je collectie gebeurt op het apparaat. Alleen voor filters die niet in de collectie staan (kleur, type, kosten)
   en voor Scryfall-zoektermen (t:dragon) halen we bij Scryfall op welke kaarten voldoen. */
const isSyntax = t => /(^|[\s(-])[a-z]+(:|[<>!]?=|[<>])\S/i.test(t);
let submitted = '';                             // Scryfall-zoektermen pas opzoeken na Zoek/Enter, niet bij elke letter
function wanted() {
  const t = q.value.trim(), syn = isSyntax(t), loc = F.local('add');
  const term = syn && submitted === t ? t : '';
  return {pending: syn && !term, text: syn ? '' : t.toLowerCase(), remote: loc.rest || term ? [term, F.query('add'), 'game:paper'].filter(Boolean).join(' ') : ''};
}
let hitsNow = null;
function ownHits(query) {
  if (hitsNow?.query === query && !hitsNow.error) return hitsNow;
  const h = hitsNow = {query, oids: new Set(), names: new Set(), busy: true, part: ''};
  (async () => {
    let url = '/cards/search?unique=cards&order=name&q=' + encodeURIComponent(query), page = 0;
    try {
      while (url && hitsNow === h && scope() === 'own') {
        const r = await sf(url);
        for (const c of r.data) { if (c.oracle_id) h.oids.add(c.oracle_id); h.names.add(c.name); }
        page++; url = r.has_more ? r.next_page : null;
        if (url) { h.part = ` ${page}/${Math.ceil(r.total_cards / 175)}`; if (hitsNow === h && scope() === 'own') render(); await new Promise(x => setTimeout(x, 500)); }   // Scryfall: max 2 zoekopdrachten per seconde
      }
    } catch (e) { if (e.status !== 404) h.error = e.message; }
    h.busy = false;
    if (hitsNow !== h) return;
    if (scope() !== 'own') { if (url) hitsNow = null; return; }
    if (h.error) { $('#searchHint').textContent = 'Zoeken mislukt: ' + h.error; $('#colList').innerHTML = ''; colRows = []; drawn = 0; }
    else render();
  })();
  return h;
}
function ownHint(w, hits) {
  const n = colRows.reduce((s, r) => s + r.e.qty, 0), on = w.text || w.remote || F.query('add');
  $('#searchHint').textContent = w.pending ? 'Tik op Zoek om deze zoekopdracht uit te voeren.' : !on ? '' : hits?.busy ? `Zoeken…${hits.part}` : `${n} ${n === 1 ? 'kaart' : 'kaarten'} gevonden in je collectie.`;
  $('#searchAll').hidden = !on;
  $('#searchAll').textContent = q.value.trim() ? `Zoek “${q.value.trim()}” in alle kaarten` : 'Zoek met deze filters in alle kaarten';
}

q.oninput = () => {
  clearTimeout(acTimer); const v = q.value.trim();
  if (scope() === 'own') { acTimer = setTimeout(render, 150); return; }
  if (v.length < 2 || /^\w{2,6}\s+\S+$/.test(v) && /\d/.test(v)) { ac.hidden = true; return; }
  acTimer = setTimeout(async () => {
    try {
      const r = await sf('/cards/autocomplete?q=' + encodeURIComponent(v));
      if (q.value.trim() !== v || scope() === 'own') return;
      acSel = -1;
      ac.innerHTML = r.data.slice(0, 10).map(n => `<li>${esc(n)}</li>`).join('');
      ac.hidden = !r.data.length;
    } catch { ac.hidden = true; }
  }, 220);
};
q.onkeydown = ev => {
  const items = [...ac.children]; if (ac.hidden || !items.length) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault(); acSel = (acSel + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('on', i === acSel));
  } else if (ev.key === 'Enter' && acSel >= 0) { ev.preventDefault(); q.value = items[acSel].textContent; ac.hidden = true; search(); }
  else if (ev.key === 'Escape') ac.hidden = true;
};
ac.onclick = ev => { const li = ev.target.closest('li'); if (li) { q.value = li.textContent; ac.hidden = true; search(true); } };
document.addEventListener('click', ev => { if (!ev.target.closest('.ac-wrap')) ac.hidden = true; });
$('#searchForm').onsubmit = ev => { ev.preventDefault(); clearTimeout(acTimer); ac.hidden = true; q.blur(); search(); };

function drawFilterUi() {
  $('#fltBtnAdd').innerHTML = F.button('add'); $('#fltSumAdd').innerHTML = F.summary('add');
  F.bind($('#searchForm'), 'add', () => { drawFilterUi(); search(); }); F.bind($('#fltSumAdd'), 'add', () => { drawFilterUi(); search(); });
}
drawFilterUi();

async function getPage(url) { return sf(url); }
async function search(exactName) {
  const v = q.value.trim(), fq = F.query('add'), own = scope(), no = ++searchNo;
  const grid = $('#results'), hint = $('#searchHint');
  submitted = v; next = null; resultsCache = []; grid.innerHTML = ''; $('#moreResults').hidden = true;
  render();
  if (own === 'own') return;
  if (!v && !fq) {
    hint.innerHTML = 'Typ een naam, bijvoorbeeld <code>Lightning Bolt</code>, een setcode met nummer zoals <code>woe 12</code>, of een Scryfall-zoekopdracht zoals <code>t:dragon c:r</code>.'; return;
  }
  hint.textContent = 'Zoeken…';
  try {
    const m = !fq && own === 'all' && v.match(/^([a-z0-9]{2,6})\s+([0-9]+[a-z★†]*)$/i);
    if (m) {                                    // setcode + verzamelnummer: direct openen
      const c = await sf(`/cards/${m[1].toLowerCase()}/${encodeURIComponent(m[2])}`);
      if (no !== searchNo) return;
      hint.textContent = ''; resultsCache = [c]; drawResults([c], false); openAdd(c, {plus: true}); return;
    }
    const text = exactName ? `!"${v}"` : v;
    const full = [text, fq, 'game:paper'].filter(Boolean).join(' ');
    const r = await F.collect('add', getPage, '/cards/search?unique=prints&order=released&q=' + encodeURIComponent(full));
    if (no !== searchNo) return;                // intussen is er iets anders gezocht
    resultsCache = r.cards; next = r.next;
    if (!r.cards.length && !next) throw Object.assign(new Error('Geen kaarten'), {status: 404});
    drawResults(r.cards, false);
    hint.textContent = own === 'all'
      ? `${r.raw.total_cards} drukken gevonden. Tik op een kaart om toe te voegen.`
      : `${r.cards.length}${next ? '+' : ''} drukken die niet in je collectie zitten. Tik op een kaart om toe te voegen.`;
  } catch (e) {
    if (no === searchNo) hint.textContent = e.status === 404 ? 'Geen kaarten gevonden.' : 'Zoeken mislukt: ' + e.message;
  }
}
let resultsCache = [];
function drawResults(cards, append) {
  const html = cards.map(c => {
    const pr = priceOf(pickPrices(c), 'nonfoil') ?? priceOf(pickPrices(c), 'foil');
    return `<button class="res" data-id="${esc(c.id)}">
      ${img(c) ? `<img src="${esc(img(c))}" alt="${esc(c.name)}" loading="lazy">` : `<div class="ph">${esc(c.name)}</div>`}
      <div class="cap"><span>${esc(c.set.toUpperCase())} #${esc(c.collector_number)}</span><span>${pr == null ? '' : esc(fmt(pr))}</span></div>
    </button>`;
  }).join('');
  const grid = $('#results');
  if (append) grid.insertAdjacentHTML('beforeend', html); else grid.innerHTML = html;
  $('#moreResults').hidden = !next;
  markOwned();
}
function markOwned() {                          // zoekresultaten: laat zien hoeveel je er van deze druk al hebt
  const cells = document.querySelectorAll('#results .res'); if (!cells.length) return;
  const have = new Map(); col.forEach(e => have.set(e.sid, (have.get(e.sid) || 0) + e.qty));
  cells.forEach(b => {
    const n = have.get(b.dataset.id); let t = b.querySelector('.have');
    if (!n) { t?.remove(); return; }
    if (!t) { t = document.createElement('span'); t.className = 'have'; b.append(t); }
    t.textContent = `${n}×`; t.title = 'In je collectie';
  });
}
$('#results').onclick = ev => { const b = ev.target.closest('.res'); if (b) openAdd(resultsCache.find(c => c.id === b.dataset.id)); };
$('#moreResults').onclick = async () => {
  if (!next) return;
  const no = searchNo;
  try { const r = await F.collect('add', getPage, next); if (no !== searchNo) return; next = r.next; resultsCache.push(...r.cards); drawResults(r.cards, true); }
  catch (e) { toast('Laden mislukt: ' + e.message); }
};

/* ---------- dialoog: kaart bekijken, aantallen aanpassen, bladeren door drukken ----------
   Een 'plek' is druk + conditie + taal. De tellers tonen per afwerking wat je op die plek hebt.
   Wijzigingen staan in dlgDraft tot je opslaat, zodat je tussendoor naar andere drukken kunt bladeren. */
const dlg = $('#dlg');
let dlgCard = null, dlgPrints = [], dlgRun = 0;
let dlgDraft = new Map();     // plek|afwerking -> {card, finish, cond, lang, qty}
let dlgPlus = null;           // afwerking waarvan er alvast 1 bij staat (scanner, setcode + nummer); reist mee tot je een teller aanraakt
let dlgOrigin = null;         // plek waarmee de popup openging, voor 'hierheen verplaatsen'
let dlgSaved = null;          // regel in de collectie na opslaan
const finishesOf = c => { const f = (c.finishes || []).filter(x => FIN[x]); return f.length ? f : ['nonfoil']; };
const dlgKey = (sid, finish, cond, lang) => [sid, finish, cond, lang].join('|');
const entryKey = e => dlgKey(e.sid, e.finish, e.cond, e.lang);
const ownedQty = key => col.reduce((n, e) => e.sid === key.slice(0, e.sid.length) && entryKey(e) === key ? n + e.qty : n, 0);
const dlgPlace = () => ({card: dlgCard, cond: $('#dlgCond').value, lang: $('#dlgLang').value});
const samePlace = (a, b) => a.card.id === b.card.id && a.cond === b.cond && a.lang === b.lang;
const plusFinish = () => { const fs = finishesOf(dlgCard); return fs.includes(dlgPlus) ? dlgPlus : fs[0]; };
function dlgQty(p, finish) {
  const key = dlgKey(p.card.id, finish, p.cond, p.lang);
  return (dlgDraft.get(key)?.qty ?? ownedQty(key)) + (dlgPlus && samePlace(p, dlgPlace()) && plusFinish() === finish ? 1 : 0);
}
function setQty(p, finish, qty) { dlgDraft.set(dlgKey(p.card.id, finish, p.cond, p.lang), {...p, finish, qty: Math.max(0, qty)}); }
function settlePlus() { if (dlgPlus) { const p = dlgPlace(), f = plusFinish(), n = dlgQty(p, f); dlgPlus = null; setQty(p, f, n); } }
const placeFinishes = p => Object.keys(FIN).filter(f => finishesOf(p.card).includes(f) || dlgQty(p, f) > 0);

function drawCounts() {
  const p = dlgPlace(), pr = p.card.prices || {};
  $('#dlgCounts').innerHTML = placeFinishes(p).map(f => `
    <div class="kp-count${f === 'nonfoil' ? '' : ' foil'}" data-fin="${f}">
      <div class="kp-lbl"><b>${esc(FIN[f])}</b><span>${esc(fmt(priceOf(pr, f)))}</span></div>
      <div class="stepper">
        <button type="button" data-step="-1" aria-label="${esc(FIN[f])}: één minder">−</button>
        <input type="number" min="0" value="${dlgQty(p, f)}" inputmode="numeric" aria-label="Aantal ${esc(FIN[f].toLowerCase())}">
        <button type="button" data-step="1" aria-label="${esc(FIN[f])}: één meer">+</button>
      </div>
    </div>`).join('');
  drawState();
}
function drawState() {
  const p = dlgPlace();
  document.querySelectorAll('#dlgCounts .kp-count').forEach(d => d.querySelector('[data-step="-1"]').disabled = !dlgQty(p, d.dataset.fin));
  // Hele stapel naar deze druk/conditie/taal overzetten (bijvoorbeeld verkeerde druk geïmporteerd)
  const o = dlgOrigin, n = o && !samePlace(o, p) ? placeFinishes(o).reduce((s, f) => s + dlgQty(o, f), 0) : 0;
  $('#dlgMove').hidden = !n;
  if (n) $('#dlgMove').textContent = `Verplaats mijn ${n}× ${o.card.set.toUpperCase()} #${o.card.collector_number} (${COND[o.cond] || o.cond}, ${o.lang.toUpperCase()}) hierheen`;
  // Zelfde druk, maar in een andere conditie of taal
  const also = col.filter(e => e.sid === p.card.id && (e.cond !== p.cond || e.lang !== p.lang));
  $('#dlgAlso').hidden = !also.length;
  $('#dlgAlso').textContent = 'Van deze druk heb je ook: ' + also.map(e => `${e.qty}× ${FIN[e.finish].toLowerCase()}, ${COND[e.cond] || e.cond}, ${e.lang.toUpperCase()}`).join(' · ');
  const ch = dlgChanges(), delta = ch.reduce((s, x) => s + x.qty - x.was, 0);
  $('#dlgSave').disabled = !ch.length;
  $('#dlgSave').textContent = ch.length && ch.every(x => x.qty > x.was) ? `${delta} toevoegen` : ch.length && ch.every(x => !x.qty) ? 'Verwijderen' : 'Opslaan';
  $('#dlgCancel').textContent = ch.length ? 'Annuleer' : 'Sluiten';
}
function dlgChanges() {
  const all = new Map(dlgDraft);
  if (dlgPlus) { const p = dlgPlace(), finish = plusFinish(); all.set(dlgKey(p.card.id, finish, p.cond, p.lang), {...p, finish, qty: dlgQty(p, finish)}); }
  return [...all].map(([key, d]) => ({...d, key, was: ownedQty(key)})).filter(d => d.qty !== d.was);
}

const calm = matchMedia('(prefers-reduced-motion: reduce)');
function showImage(c, dir) {
  const el = $('#dlgImg'), urls = [img(c, 'large'), img(c, 'normal')].filter(Boolean);
  el.alt = c.name; el.style.transform = '';
  if (el.dataset.src === urls[0]) return;
  el.dataset.src = urls[0] || '';
  el.classList.add('loading');                                    // vorige druk niet laten staan terwijl de nieuwe laadt
  el.onload = () => {
    el.classList.remove('loading');
    if (dir && !calm.matches) el.animate([{transform: `translateX(${dir * 70}px)`, opacity: 0}, {transform: 'none', opacity: 1}], {duration: 180, easing: 'ease-out'});
  };
  let i = 0;
  el.onerror = () => { if (++i < urls.length) el.src = urls[i]; };
  if (urls.length) el.src = urls[0]; else el.removeAttribute('src');
}
function fillDialog(c, dir = 0) {
  dlgCard = c;
  showImage(c, dir);
  $('#dlgName').textContent = c.name;
  $('#dlgSet').textContent = `${c.set.toUpperCase()} #${c.collector_number}${c.rarity ? ' · ' + c.rarity : ''}`;
  $('#dlgLink').href = c.scryfall_uri?.startsWith('https://') ? c.scryfall_uri : 'https://scryfall.com';
  drawCounts(); drawPosition();
}
function drawPosition() {
  const i = dlgPrints.findIndex(x => x.id === dlgCard.id);
  $('#dlgPrint').value = dlgCard.id;
  $('#dlgPos').textContent = dlgPrints.length > 1 ? `${i + 1} van ${dlgPrints.length}` : '';
  $('#dlgPrev').hidden = $('#dlgNext').hidden = dlgPrints.length < 2;
  const had = document.activeElement;
  $('#dlgPrev').disabled = i <= 0; $('#dlgNext').disabled = i >= dlgPrints.length - 1;
  if (had?.disabled) $(had.id === 'dlgNext' ? '#dlgPrev' : '#dlgNext').focus();     // anders raken de pijltjestoetsen hun focus kwijt
  for (const x of [dlgPrints[i - 1], dlgPrints[i + 1]]) if (x && dlgPrints.length > 1) new Image().src = img(x, 'large');   // buren alvast laden
}
function drawPrints() {
  $('#dlgPrint').innerHTML = dlgPrints.map(x => { const p = priceOf(x.prices, 'nonfoil') ?? priceOf(x.prices, 'foil');
    return `<option value="${esc(x.id)}">${esc(x.set_name)} (${esc(x.set.toUpperCase())}) #${esc(x.collector_number)}${p == null ? '' : ' · ' + esc(fmt(p))}</option>`; }).join('');
  drawPosition();
}
async function loadPrints(c, run) {
  try {
    let url = c.prints_search_uri || `/cards/search?unique=prints&order=released&q=oracleid:${c.oracle_id}`, all = [];
    while (url) {                                                 // basislanden hebben honderden drukken, dus meerdere pagina's
      const r = await sf(url);
      if (run !== dlgRun) return;
      all = all.concat(r.data.filter(x => x.games?.includes('paper') ?? true));
      dlgPrints = all.some(x => x.id === dlgCard.id) ? all : [dlgCard, ...all];
      drawPrints();
      url = r.has_more ? r.next_page : null;
      if (url) await new Promise(ok => setTimeout(ok, 500));      // zoeken mag bij Scryfall max 2x per seconde
      if (run !== dlgRun) return;
    }
  } catch { /* alleen de drukken die al geladen zijn */ }
}
function goPrint(dir) {
  const i = dlgPrints.findIndex(x => x.id === dlgCard.id), c = i < 0 ? null : dlgPrints[i + dir];
  if (c) fillDialog(c, dir);
  return !!c;
}
function openCard(c, {cond, lang, plus = null}) {
  const run = ++dlgRun;
  dlgDraft = new Map(); dlgPlus = plus; dlgOrigin = null; dlgSaved = null; dlgPrints = [c];
  for (const [id, v] of [['#dlgCond', cond], ['#dlgLang', lang]]) {
    if (![...$(id).options].some(o => o.value === v)) $(id).add(new Option(v, v));      // taal of conditie uit een import die niet in de lijst staat
    $(id).value = v;
  }
  $('#dlgImg').dataset.src = '';
  fillDialog(c); drawPrints();
  if (!plus && placeFinishes(dlgPlace()).some(f => dlgQty(dlgPlace(), f))) dlgOrigin = dlgPlace();
  if (!dlg.open) dlg.showModal();
  $('#dlgForm').scrollTop = 0;
  (plus ? $('#dlgSave') : $('#dlgClose')).focus({preventScroll: true});
  return run;
}
// plus: afwerking waarvan er alvast 1 bij geteld wordt (true = normaal)
function openAdd(c, {plus = null, lang} = {}) {
  if (!c) return;
  const mine = col.filter(e => e.sid === c.id);
  const e = lang || plus ? null : mine.find(e => e.cond === 'NM' && e.lang === 'en') || mine[0];
  loadPrints(c, openCard(c, {cond: e?.cond || 'NM', lang: lang || e?.lang || 'en', plus: plus === true ? 'nonfoil' : plus}));
}
async function openEdit(e) {
  if (!e) return;
  const p = prices[e.sid] || {}, has = f => col.some(x => x.sid === e.sid && x.finish === f);
  const fins = [(p.eur ?? p.usd) != null || has('nonfoil') ? 'nonfoil' : '', (p.eur_foil ?? p.usd_foil) != null || has('foil') ? 'foil' : '', has('etched') ? 'etched' : ''].filter(Boolean);
  const stub = {id: e.sid, oracle_id: e.oid, name: e.name, set: e.set, set_name: e.setName, collector_number: e.cn,
    rarity: e.rarity || '', finishes: fins, image_uris: {small: e.img, normal: e.imgLarge || e.img, large: imgUrl(e.sid, 'large')}, prices: p};
  const run = openCard(stub, {cond: e.cond, lang: e.lang});
  try {
    const c = await sf('/cards/' + e.sid); if (run !== dlgRun) return;
    prices[c.id] = pickPrices(c); dlgPrints = [c]; fillDialog(c); drawPrints(); loadPrints(c, run);
  } catch { /* offline: stub blijft staan */ }
}

$('#dlgPrint').onchange = () => { const c = dlgPrints.find(x => x.id === $('#dlgPrint').value); if (c) fillDialog(c); };
$('#dlgCond').onchange = $('#dlgLang').onchange = drawCounts;
$('#dlgPrev').onclick = () => goPrint(-1);
$('#dlgNext').onclick = () => goPrint(1);
$('#dlgCounts').onclick = ev => {
  const b = ev.target.closest('[data-step]'); if (!b) return;
  settlePlus();
  const box = b.closest('.kp-count'), p = dlgPlace(), f = box.dataset.fin;
  setQty(p, f, dlgQty(p, f) + +b.dataset.step);
  box.querySelector('input').value = dlgQty(p, f); drawState();
};
$('#dlgCounts').oninput = ev => { settlePlus(); setQty(dlgPlace(), ev.target.closest('.kp-count').dataset.fin, parseInt(ev.target.value) || 0); drawState(); };
$('#dlgCounts').addEventListener('focusin', ev => { if (ev.target.matches('input')) ev.target.select(); });
$('#dlgMove').onclick = () => {
  const o = dlgOrigin, p = dlgPlace(), to = finishesOf(p.card);
  for (const f of placeFinishes(o)) {
    const n = dlgQty(o, f); if (!n) continue;
    const t = to.includes(f) ? f : f === 'nonfoil' ? to[0] : to.find(x => x !== 'nonfoil') || to[0];
    setQty(p, t, dlgQty(p, t) + n); setQty(o, f, 0);
  }
  drawCounts();
};
$('#dlgCancel').onclick = $('#dlgClose').onclick = () => dlg.close();
dlg.addEventListener('close', () => { if (!dlg.open) dlgRun++; });
dlg.addEventListener('keydown', ev => {
  if (ev.target.matches('input,select') || ev.altKey || ev.ctrlKey || ev.metaKey) return;
  if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); goPrint(ev.key === 'ArrowLeft' ? -1 : 1); }
});
/* swipen: de kaart volgt je vinger; naar links = volgende druk. Verticaal blijft gewoon scrollen. */
let swipe = null;
const swipeEnd = ok => {
  const s = swipe; swipe = null; if (!s?.on) return;
  if (!(ok && Math.abs(s.dx) > 50 && goPrint(s.dx < 0 ? 1 : -1))) $('#dlgImg').style.transform = '';
};
$('#dlgForm').addEventListener('touchstart', ev => {
  if (swipe?.on) swipeEnd(false);
  const t = ev.touches[0];
  swipe = ev.touches.length > 1 ? null : {x: t.clientX, y: t.clientY, dx: 0, on: false};
}, {passive: true});
$('#dlgForm').addEventListener('touchmove', ev => {
  if (!swipe) return;
  const t = ev.touches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
  if (!swipe.on) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    if (Math.abs(dy) >= Math.abs(dx)) { swipe = null; return; }
    swipe.on = true;
  }
  swipe.dx = dx;
  const edge = (dx < 0 ? $('#dlgNext') : $('#dlgPrev')), stuck = edge.disabled || edge.hidden;
  $('#dlgImg').style.transform = `translateX(${stuck ? dx / 5 : dx}px)`;
}, {passive: true});
$('#dlgForm').addEventListener('touchend', () => swipeEnd(true));
$('#dlgForm').addEventListener('touchcancel', () => swipeEnd(false));

$('#dlgForm').onsubmit = ev => {
  ev.preventDefault();
  const ch = dlgChanges(); if (!ch.length) return;
  const before = col.map(e => ({...e})), p = dlgPlace(), name = p.card.name, plus = !!dlgPlus;
  const free = [];                                                // leeggemaakte regels hergebruiken: bij verplaatsen blijft de toevoegdatum staan
  for (const d of ch.filter(d => !d.qty)) { free.push(...col.filter(e => entryKey(e) === d.key)); col = col.filter(e => entryKey(e) !== d.key); }
  for (const d of ch.filter(d => d.qty)) {
    const c = d.card, [first, ...rest] = col.filter(e => entryKey(e) === d.key);
    if (c.prices && Object.keys(c.prices).length) prices[c.id] = c.prices.at ? c.prices : pickPrices(c);
    if (first) { first.qty = d.qty; if (rest.length) col = col.filter(e => !rest.includes(e)); continue; }
    col.push(Object.assign(free.shift() || {id: uid(), added: Date.now()}, {sid: c.id, oid: c.oracle_id, name: c.name, set: c.set, setName: c.set_name,
      cn: c.collector_number, rarity: c.rarity, finish: d.finish, cond: d.cond, lang: d.lang, qty: d.qty, img: img(c, 'small'), imgLarge: img(c, 'normal')}));
  }
  if (!persist()) { col = before; persist(); render(); return; }
  dlgSaved = col.find(e => e.sid === p.card.id && e.cond === p.cond && e.lang === p.lang) || col.find(e => ch.some(d => d.key === entryKey(e))) || null;
  render(); dlg.close();
  const n = ch.reduce((s, d) => s + d.qty - d.was, 0);
  undoToast(n > 0 ? `${n}× ${name} toegevoegd` : n < 0 ? `${-n}× ${name} verwijderd` : `${name} opgeslagen`, () => { col = before; persist(); render(); });
  if (plus && /^[a-z0-9]{2,6}\s+\d/i.test(q.value.trim())) q.select();
};
function undoToast(msg, undo) {
  const t = $('#toast'); t.innerHTML = `${esc(msg)} · <u style="pointer-events:auto;cursor:pointer">Ongedaan maken</u>`;
  t.classList.add('show'); clearTimeout(toast.t);
  t.querySelector('u').onclick = () => { undo(); t.classList.remove('show'); };
  toast.t = setTimeout(() => t.classList.remove('show'), 6000);
}

/* ---------- precon of geplakte lijst in één keer toevoegen ---------- */
const MTGJSON = 'https://mtgjson.com/api/v5/';
const bulk = $('#bulk');
let deckList = null, bulkItems = [], bulkSource = '';
const bulkStep = step => {
  $('#bulkPick').hidden = step !== 'pick'; $('#bulkPaste').hidden = step !== 'paste'; $('#bulkPreview').hidden = step !== 'preview';
  $('#bulkAdd').hidden = step !== 'preview'; $('#bulkBack').hidden = step !== 'preview';
};
$('#bulkCancel').onclick = () => bulk.close();
$('#bulkBack').onclick = () => bulkStep(bulkSource === 'paste' ? 'paste' : 'pick');
$('#openPaste').onclick = () => { bulkSource = 'paste'; $('#bulkTitle').textContent = 'Lijst plakken'; bulkStep('paste'); bulk.showModal(); };
$('#openPrecon').onclick = async () => {
  bulkSource = 'precon'; $('#bulkTitle').textContent = 'Precon toevoegen'; bulkStep('pick'); bulk.showModal();
  if (deckList) return drawPrecons();
  try {
    const r = await fetch(MTGJSON + 'DeckList.json'); if (!r.ok) throw new Error('HTTP ' + r.status);
    deckList = (await r.json()).data.sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
    const types = [...new Set(deckList.map(d => d.type).filter(Boolean))].sort();
    $('#preconType').innerHTML = '<option value="">Alle soorten</option>' + types.map(t => `<option>${esc(t)}</option>`).join('');
    if (types.includes('Commander Deck')) $('#preconType').value = 'Commander Deck';
    drawPrecons(); $('#preconQ').focus();
  } catch (e) {
    $('#preconList').innerHTML = `<li class="hint">De precon-lijst van MTGJSON kon niet geladen worden (${esc(e.message)}). Gebruik <b>Lijst plakken</b> met de decklijst van de precon.</li>`;
  }
};
function drawPrecons() {
  const f = $('#preconQ').value.trim().toLowerCase(), t = $('#preconType').value;
  const list = deckList.filter(d => (!t || d.type === t) && (!f || (d.name + ' ' + d.code).toLowerCase().includes(f))).slice(0, 150);
  $('#preconList').innerHTML = list.map(d => `<li><button type="button" data-file="${esc(d.fileName)}">
    <span>${esc(d.name)} <span class="d">${esc(d.code)}</span></span><span class="d">${esc((d.releaseDate || '').slice(0, 4))}</span></button></li>`).join('')
    || '<li class="hint">Geen precons gevonden.</li>';
}
$('#preconQ').oninput = () => deckList && drawPrecons();
$('#preconType').onchange = () => deckList && drawPrecons();
$('#preconList').onclick = async ev => {
  const b = ev.target.closest('button[data-file]'); if (!b) return;
  b.querySelector('.d').textContent = 'laden…';
  try {
    const r = await fetch(MTGJSON + 'decks/' + encodeURIComponent(b.dataset.file) + '.json'); if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = (await r.json()).data;
    const items = [];
    for (const board of ['commander', 'mainBoard', 'sideBoard'])
      (d[board] || []).forEach(c => items.push({qty: c.count || 1, foil: !!c.isFoil, sid: c.identifiers?.scryfallId, set: c.setCode, cn: c.number, name: c.name}));
    await resolveBulk(items, d.name);
  } catch (e) { toast('Precon laden mislukt: ' + e.message); drawPrecons(); }
};
function parseList(text) {
  const items = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || /^(\/\/|#)/.test(line) || /^(deck|commander|sideboard|companion|maybeboard|about|name)\b:?$/i.test(line)) continue;
    let foil = /\*(F|E)\*|\(foil\)/i.test(line); line = line.replace(/\*(F|E)\*|\(foil\)|\[[^\]]*\]|\^[^^]*\^/gi, '').trim();
    const m = line.match(/^(\d+)\s*x?\s+(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+(\S+))?)?$/) || line.match(/^()(.+?)(?:\s+\(([A-Za-z0-9]{2,6})\)(?:\s+(\S+))?)?$/);
    if (!m) continue;
    items.push({qty: parseInt(m[1]) || 1, foil, name: m[2].trim(), set: m[3]?.toLowerCase(), cn: m[4]});
  }
  return items;
}
$('#pasteParse').onclick = async () => {
  const items = parseList($('#pasteText').value);
  if (!items.length) return toast('Geen kaarten herkend in de lijst');
  const btn = $('#pasteParse'); btn.disabled = true;
  try { await resolveBulk(items, 'Geplakte lijst'); } finally { btn.disabled = false; }
};
async function resolveBulk(items, title) {
  const ident = it => it.sid ? {id: it.sid} : it.set && it.cn ? {set: it.set.toLowerCase(), collector_number: String(it.cn)} : it.set ? {name: it.name, set: it.set.toLowerCase()} : {name: it.name};
  const key = o => o.id ? 'id:' + o.id : o.collector_number ? `sc:${o.set}|${o.collector_number}`.toLowerCase() : 'n:' + o.name.toLowerCase();
  const uniq = new Map(); items.forEach(it => { const o = ident(it); it.key = key(o); uniq.set(it.key, o); });
  const found = new Map(), list = [...uniq.values()];
  for (let i = 0; i < list.length; i += 75) {
    toast(`Kaarten opzoeken… ${Math.min(i + 75, list.length)}/${list.length}`);
    const r = await sf('/cards/collection', {method: 'POST', body: JSON.stringify({identifiers: list.slice(i, i + 75)})}, {patient: true, onWait: toast});
    for (const c of r.data) {
      prices[c.id] = pickPrices(c);
      const names = [c.name, ...(c.card_faces || []).map(f => f.name)].map(n => n.toLowerCase());
      for (const o of list.slice(i, i + 75)) {
        const k = key(o);
        if (found.has(k)) continue;
        if (o.id ? o.id === c.id : o.collector_number ? (o.set === c.set && String(o.collector_number).toLowerCase() === c.collector_number.toLowerCase())
          : names.includes(o.name.toLowerCase()) && (!o.set || o.set === c.set)) found.set(k, c);
      }
    }
  }
  bulkItems = items.map(it => {
    const c = found.get(it.key);
    if (!c) return {...it, card: null};
    const fins = c.finishes?.length ? c.finishes : ['nonfoil'];
    const finish = it.foil ? (fins.includes('foil') ? 'foil' : fins.includes('etched') ? 'etched' : fins[0]) : (fins.includes('nonfoil') ? 'nonfoil' : fins[0]);
    return {...it, card: c, finish};
  });
  drawBulk(title);
}
function drawBulk(title) {
  const ok = bulkItems.filter(x => x.card), miss = bulkItems.filter(x => !x.card);
  let total = 0; ok.forEach(x => total += (priceOf(prices[x.card.id], x.finish) || 0) * x.qty);
  const n = ok.reduce((s, x) => s + x.qty, 0);
  $('#bulkTitle').textContent = title;
  $('#bulkSummary').textContent = `${n} kaarten, waarde ${fmt(total)}` + (miss.length ? `. ${miss.length} regel(s) niet gevonden, die worden overgeslagen.` : '.');
  $('#bulkCards').innerHTML = [...miss, ...ok].map(x => x.card
    ? `<li><span>${x.qty}× ${esc(x.card.name)} <span class="d">${esc(x.card.set.toUpperCase())} #${esc(x.card.collector_number)}${x.finish !== 'nonfoil' ? ' · ' + esc(FIN[x.finish]) : ''}</span></span><span class="pr">${esc(fmt(priceOf(prices[x.card.id], x.finish)))}</span></li>`
    : `<li class="miss"><span>${x.qty}× ${esc(x.name)}</span><span>niet gevonden</span></li>`).join('');
  $('#bulkAdd').textContent = `${n} kaarten toevoegen`; $('#bulkAdd').disabled = !ok.length;
  bulkStep('preview');
}
$('#bulkAdd').onclick = () => {
  const times = Math.max(1, parseInt($('#bulkTimes').value) || 1), cond = $('#bulkCond').value;
  const before = JSON.stringify(col); let n = 0;
  for (const x of bulkItems.filter(x => x.card)) {
    const c = x.card, qty = x.qty * times; n += qty;
    const same = col.find(e => e.sid === c.id && e.finish === x.finish && e.cond === cond && e.lang === 'en');
    if (same) same.qty += qty;
    else col.push({id: uid(), sid: c.id, oid: c.oracle_id, name: c.name, set: c.set, setName: c.set_name, cn: c.collector_number, rarity: c.rarity,
      finish: x.finish, cond, lang: 'en', qty, img: img(c, 'small'), imgLarge: img(c, 'normal'), added: Date.now()});
  }
  persist(); bulk.close(); showCollection();
  undoToast(`${n} kaarten toegevoegd`, () => { col = JSON.parse(before); persist(); render(); });
};

/* ---------- export / import ---------- */
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
function toCsv() {
  const head = ['name','set','collector_number','quantity','foil','condition','language','scryfall_id','price_' + settings.cur];
  return [head.join(','), ...col.map(e => [e.name, e.set, e.cn, e.qty, e.finish === 'nonfoil' ? '' : e.finish, e.cond, e.lang, e.sid,
    priceOf(prices[e.sid], e.finish) ?? ''].map(csvCell).join(','))].join('\n');
}
$('#exportJson').onclick = () => download(`mtg-collectie-${today()}.json`, JSON.stringify({version: 1, exported: Date.now(), collection: col}, null, 1), 'application/json');
$('#exportCsv').onclick = () => download(`mtg-collectie-${today()}.csv`, toCsv(), 'text/csv');
$('#copyList').onclick = async () => {
  const sum = {}; col.forEach(e => sum[e.name] = (sum[e.name] || 0) + e.qty);
  const text = Object.entries(sum).sort((a, b) => a[0].localeCompare(b[0])).map(([n, k]) => `${k} ${n}`).join('\n');
  try { await navigator.clipboard.writeText(text); toast('Lijst gekopieerd'); } catch { toast('Kopiëren lukte niet'); }
};
$('#importFile').onchange = async ev => {
  const file = ev.target.files[0]; ev.target.value = ''; if (!file) return;
  const text = await file.text();
  try {
    let entries = [];
    if (/^\s*[{[]/.test(text)) {
      const j = JSON.parse(text); entries = (Array.isArray(j) ? j : j.collection || []).filter(e => e && e.sid && e.name);
      entries.forEach(e => { e.id = e.id || uid(); e.qty = Math.max(1, +e.qty || 1); e.finish = FIN[e.finish] ? e.finish : 'nonfoil'; e.cond = COND[e.cond] ? e.cond : 'NM'; e.lang = e.lang || 'en'; e.added = e.added || Date.now(); hydrate(e); });
    } else if (window.mtgImport) { window.mtgImport.open(file); return; }    // CSV: import.js (alle bekende formaten)
    else throw new Error('CSV-import is niet geladen');
    if (!entries.length) throw new Error('geen kaarten gevonden in het bestand');
    const before = col.length;
    entries.forEach(n => { const same = col.find(e => e.sid === n.sid && e.finish === n.finish && e.cond === n.cond && e.lang === n.lang);
      if (same) same.qty += n.qty; else col.push(n); });
    persist(); render(); toast(`${entries.length} regels geïmporteerd (${col.length - before} nieuw)`);
  } catch (e) { toast('Importeren mislukt: ' + e.message); }
};

/* ---------- instellingen ---------- */
document.querySelectorAll('input[name=cur]').forEach(r => {
  r.checked = r.value === settings.cur;
  r.onchange = () => { settings.cur = r.value; save(KEY_SET, settings); render(); window.dispatchEvent(new CustomEvent('mtg:settings', {detail: settings})); };
});
if (settings.sort) $('#colSort').value = settings.sort;
async function storageInfo() {
  try { const e = await navigator.storage?.estimate?.(); const p = await navigator.storage?.persisted?.();
    $('#storageInfo').textContent = `Opslag: ${col.length} regels op dit apparaat${p ? ', beschermd tegen automatisch opruimen' : ''}.`; } catch {}
}

/* ---------- start ---------- */
/* ---------- versie: geladen versie tonen en kijken of er een nieuwere live staat ---------- */
async function versionInfo() {
  const el = $('#versionInfo'), v = self.MTG_VERSION || {};
  const d = s => s ? new Date(s).toLocaleString('nl-NL', {day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'}) : '';
  el.textContent = `Versie ${v.nr ?? '?'} (${v.datum ?? '?'})`;
  try {
    const r = await fetch('version.js', {cache: 'no-store'});
    const live = +(/nr:\s*(\d+)/.exec(await r.text()) || [])[1];
    const pub = r.headers.get('last-modified');
    if (pub) el.textContent += ` · gepubliceerd ${d(pub)}`;
    if (live > v.nr) {
      el.append(' · ');
      const b = document.createElement('button');
      b.className = 'btn'; b.textContent = `Versie ${live} staat klaar, herladen`;
      b.onclick = async () => {                                     // browsercache omzeilen, zodat echt alles nieuw binnenkomt
        b.disabled = true; b.textContent = 'Bezig...';
        const urls = ['./', ...[...document.querySelectorAll('script[src], link[rel=stylesheet]')].map(n => n.src || n.href).filter(u => u.startsWith(location.origin))];
        await Promise.allSettled(urls.map(u => fetch(u, {cache: 'reload'})));
        await (await navigator.serviceWorker?.getRegistration())?.update().catch(() => {});
        location.reload();
      };
      el.append(b);
      if (!versionInfo.told) toast(`Nieuwe versie ${live} beschikbaar, zie Meer`);
      versionInfo.told = true;
    }
  } catch {}
}
window.addEventListener('mtg:view', e => { if (e.detail === 'settings') versionInfo(); });
setScope(col.length ? 'own' : 'all'); search(); storageInfo(); versionInfo();
/* ---------- koppeling voor andere modules (scan.js) ---------- */
window.mtgCollection = {
  show: showCollection,                         // naar het Collectie-scherm, zonder zoekterm
  // Voeg een Scryfall-kaart direct toe; geeft een functie terug die het weer ongedaan maakt.
  add(c, {qty = 1, finish = 'nonfoil', cond = 'NM', lang = 'en'} = {}) {
    prices[c.id] = pickPrices(c);
    let e = col.find(x => x.sid === c.id && x.finish === finish && x.cond === cond && x.lang === lang);
    if (e) e.qty += qty;
    else col.push(e = {id: uid(), sid: c.id, oid: c.oracle_id, name: c.name, set: c.set, setName: c.set_name, cn: c.collector_number,
      rarity: c.rarity, finish, cond, lang, qty, img: img(c, 'small'), imgLarge: img(c, 'normal'), added: Date.now()});
    persist(); render();
    return () => { e.qty -= qty; if (e.qty <= 0) col = col.filter(x => x !== e); persist(); render(); };
  },
  // Veel kaarten tegelijk (import.js): list = [{card, qty, finish, cond, lang}]. replace = collectie eerst leegmaken.
  // Gooit een fout (en verandert niets) als het niet past in de opslag. Geeft een ongedaan-maak-functie terug.
  addMany(list, {replace = false} = {}) {
    const before = col, beforePrices = {...prices}, now = Date.now();
    const next = replace ? [] : col.map(e => ({...e}));
    const idx = new Map(next.map(e => [`${e.sid}|${e.finish}|${e.cond}|${e.lang}`, e]));
    for (const {card: c, qty, finish = 'nonfoil', cond = 'NM', lang = 'en'} of list) {
      prices[c.id] = pickPrices(c);
      const k = `${c.id}|${finish}|${cond}|${lang}`, e = idx.get(k);
      if (e) { e.qty += qty; continue; }
      const n = {id: uid(), sid: c.id, oid: c.oracle_id, name: c.name, set: c.set, setName: c.set_name, cn: c.collector_number,
        rarity: c.rarity, finish, cond, lang, qty, img: img(c, 'small'), imgLarge: img(c, 'normal'), added: now};
      idx.set(k, n); next.push(n);
    }
    col = next;
    if (!persist()) {
      col = before; prices = beforePrices; persist(); render();
      throw new Error('Importeren mislukt: niet genoeg opslagruimte in de browser op dit apparaat.');
    }
    render();
    return () => { col = before; persist(); render(); };
  },
  count: () => ({rows: col.length, cards: col.reduce((s, e) => s + e.qty, 0)}),
  // Open de kaartpopup voor een regel uit de collectie (import.js: nakijken). done(true) als er iets veranderd is.
  edit({sid, finish, cond, lang}, done) {
    const e = col.find(x => x.sid === sid && (!finish || x.finish === finish) && (!cond || x.cond === cond) && (!lang || x.lang === lang))
      || col.find(x => x.sid === sid);
    if (!e) return false;
    openEdit(e);
    dlg.addEventListener('close', () => done?.(!!dlgSaved || !col.includes(e), dlgSaved || e), {once: true});
    return true;
  },
  // Open de kaartpopup met alvast 1 exemplaar erbij geteld; done(true) als er iets is toegevoegd.
  openAdd(c, {finish, lang} = {}, done) {
    const n = col.reduce((s, e) => s + e.qty, 0);
    openAdd(c, {plus: finish || true, lang});
    dlg.addEventListener('close', () => done?.(col.reduce((s, e) => s + e.qty, 0) !== n), {once: true});
  }
};
show(location.hash.slice(1) || 'collection');
if (navigator.onLine) refreshPrices(true, 12 * 3600e3);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
