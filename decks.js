/* Deckbouwer voor de MTG-app. Eigen bestand; leest mtg.collection.v1, mtg.prices.v1, mtg.settings.v1 alleen uit.
   Schrijft mtg.decks.v1 (decks) en mtg.deckcards.v1 (cache van Scryfall-kaartgegevens). */
{
const API = 'https://api.scryfall.com';
const K_DECKS = 'mtg.decks.v1', K_CARDS = 'mtg.deckcards.v1';
const DAY = 864e5;

/* ---------- formaten ---------- */
const FORMATS = {
  standard:{label:'Standard',min:60},
  pioneer:{label:'Pioneer',min:60},
  modern:{label:'Modern',min:60},
  legacy:{label:'Legacy',min:60},
  vintage:{label:'Vintage',min:60},
  pauper:{label:'Pauper',min:60},
  commander:{label:'Commander',exact:100,single:true,cmdr:true,noSide:true},
  brawl:{label:'Brawl',exact:100,single:true,cmdr:true,noSide:true},
  standardbrawl:{label:'Standard Brawl',exact:60,single:true,cmdr:true,noSide:true},
  historic:{label:'Historic (Arena)',min:60},
  timeless:{label:'Timeless (Arena)',min:60},
  premodern:{label:'Premodern',min:60},
  casual:{label:'Casual (geen regels)',min:0,free:true}
};
const TYPES = ['Creature','Planeswalker','Battle','Instant','Sorcery','Artifact','Enchantment','Land'];
const TYPE_NL = {Commander:'Commander',Creature:'Wezens',Planeswalker:'Planeswalkers',Battle:'Battles',Instant:'Instants',Sorcery:'Sorceries',Artifact:'Artefacten',Enchantment:'Enchantments',Land:'Landen',Other:'Overig',side:'Sideboard'};
const COLORS = ['W','U','B','R','G','C'];
const COLOR_NL = {W:'Wit',U:'Blauw',B:'Zwart',R:'Rood',G:'Groen',C:'Kleurloos'};

/* ---------- helpers ---------- */
const $ = (s, r=document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) { toast('Opslaan mislukt: opslag vol?') } };
const key = n => String(n||'').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').trim();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,7);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastCall = 0;
async function sf(path, opts) {
  const wait = lastCall + 110 - Date.now(); if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  const r = await fetch(API + path, {headers:{Accept:'application/json', ...(opts?.body ? {'Content-Type':'application/json'} : {})}, ...opts});
  const j = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 404) throw new Error(j.details || ('Scryfall fout ' + r.status));
  return j;
}
function toast(msg) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 4000);
}
const cur = () => load('mtg.settings.v1', {}).cur === 'usd' ? 'usd' : 'eur';
const money = v => v == null || isNaN(v) ? '–' : (cur() === 'usd' ? '$ ' : '€ ') + Number(v).toFixed(2).replace('.', cur()==='usd' ? '.' : ',');
function sym(s) {
  return String(s || '').replace(/\{([^}]+)\}/g, (m, x) => {
    let c = x.toLowerCase().replace(/\//g, '');
    if (c === 't') c = 'tap'; if (c === 'q') c = 'untap'; if (c === '∞') c = 'infinity'; if (c === '½') c = '1-2';
    return `<i class="ms ms-${esc(c)} ms-cost" title="${esc(m)}"></i>`;
  });
}

/* ---------- kaartcache ---------- */
let cards = load(K_CARDS, {}); // key(name) -> compacte kaart
function compact(c) {
  const f = c.card_faces || [];
  const img = c.image_uris || f[0]?.image_uris || {};
  const mana = c.mana_cost ?? f.map(x => x.mana_cost).filter(Boolean).join(' // ');
  return {
    id: c.id, oid: c.oracle_id || f[0]?.oracle_id, name: c.name, mana: mana || '', cmc: c.cmc || 0,
    type: c.type_line || f.map(x => x.type_line).join(' // '),
    text: c.oracle_text ?? f.map(x => x.oracle_text || '').join('\n—\n'),
    colors: c.colors ?? f[0]?.colors ?? [], ci: c.color_identity || [], prod: c.produced_mana || [],
    legal: c.legalities || {}, eur: c.prices?.eur ? +c.prices.eur : null, usd: c.prices?.usd ? +c.prices.usd : null,
    img: img.small || '', imgN: img.normal || '', uri: c.scryfall_uri || '', set: c.set || '',
    pt: c.power != null ? c.power + '/' + c.toughness : (f[0]?.power != null ? f[0].power + '/' + f[0].toughness : ''),
    at: Date.now()
  };
}
function remember(list) { for (const c of list) { const k = compact(c); cards[key(k.name)] = k; if (k.name.includes(' // ')) cards[key(k.name.split(' // ')[0])] = k; } save(K_CARDS, cards); }
const card = n => cards[key(n)];
async function fetchNames(names) {
  const todo = [...new Set(names)];
  const missing = [];
  for (let i = 0; i < todo.length; i += 75) {
    const ids = todo.slice(i, i + 75).map(name => ({name}));
    const j = await sf('/cards/collection', {method:'POST', body: JSON.stringify({identifiers: ids})});
    remember(j.data || []);
    for (const nf of j.not_found || []) missing.push(nf.name);
  }
  return missing;
}
async function ensureCards(force) {
  const d = deck(); if (!d) return;
  const need = d.cards.filter(e => { const c = card(e.n); return !c || force || Date.now() - c.at > DAY; }).map(e => e.n);
  if (!need.length) return;
  try { await fetchNames(need); render(); } catch (e) { toast('Kaartgegevens ophalen mislukt (offline?)'); }
}

/* ---------- collectie ---------- */
function owned() {
  const col = load('mtg.collection.v1', []);
  const byO = {}, byN = {};
  for (const e of Array.isArray(col) ? col : []) {
    const q = +e.qty || 0; if (!q) continue;
    if (e.oid) byO[e.oid] = (byO[e.oid] || 0) + q;
    const n = key(e.name); byN[n] = (byN[n] || 0) + q;
    if (e.name && e.name.includes(' // ')) { const a = key(e.name.split(' // ')[0]); byN[a] = (byN[a] || 0) + q; }
  }
  return {has: col.length > 0, of: name => { const c = card(name); return (c?.oid && byO[c.oid]) || byN[key(name)] || 0; }};
}

/* ---------- decks ---------- */
let store = load(K_DECKS, null);
if (!store || !Array.isArray(store.decks)) store = {decks: [], cur: null};
const deck = () => store.decks.find(d => d.id === store.cur) || null;
function persist() { const d = deck(); if (d) d.updated = Date.now(); save(K_DECKS, store); }
let undo = null;
function setQty(name, zone, delta) {
  const d = deck(); if (!d) return;
  let e = d.cards.find(x => key(x.n) === key(name) && x.z === zone);
  if (!e) { if (delta <= 0) return; e = {n: card(name)?.name || name, q: 0, z: zone}; d.cards.push(e); }
  e.q = Math.max(0, e.q + delta);
  if (!e.q) d.cards = d.cards.filter(x => x !== e);
  persist(); render();
}
function moveCard(name, from, to, all) {
  const d = deck(); const e = d.cards.find(x => key(x.n) === key(name) && x.z === from); if (!e) return;
  const n = all ? e.q : 1; setQty(name, from, -n); setQty(name, to, n);
}

/* ---------- regels / analyse ---------- */
const isLand = c => /\bLand\b/.test((c?.type || '').split(' // ')[0]);
const mainType = c => { const t = (c?.type || '').split(' // ')[0]; return TYPES.find(x => t.includes(x)) || 'Other'; };
function copyLimit(c, f) {
  if (!c) return f.single ? 1 : 4;
  if (/\bBasic\b/.test(c.type)) return Infinity;
  if (/A deck can have any number of cards named/i.test(c.text)) return Infinity;
  const m = c.text.match(/A deck can have up to (\w+) cards named/i);
  if (m) return {seven:7, nine:9}[m[1].toLowerCase()] || +m[1] || 4;
  return f.single ? 1 : 4;
}
function analyse(d) {
  const f = FORMATS[d.format] || FORMATS.casual;
  const zone = z => d.cards.filter(e => e.z === z);
  const main = zone('main'), side = zone('side'), cmd = zone('cmdr');
  const count = l => l.reduce((s, e) => s + e.q, 0);
  const nMain = count(main) + count(cmd), nSide = count(side);
  const issues = [];
  if (!f.free) {
    if (f.exact && nMain !== f.exact) issues.push(`Het deck heeft ${nMain} kaarten; ${f.label} vraagt er precies ${f.exact}.`);
    if (f.min && !f.exact && nMain < f.min) issues.push(`Het deck heeft ${nMain} kaarten; minimaal ${f.min}.`);
    if (!f.noSide && nSide > 15) issues.push(`Sideboard heeft ${nSide} kaarten; maximaal 15.`);
    if (f.noSide && nSide) issues.push(`${f.label} heeft geen sideboard; ${nSide} kaart(en) staan er nog in.`);
    const tot = {};
    for (const e of d.cards) tot[key(e.n)] = (tot[key(e.n)] || 0) + e.q;
    for (const [k, q] of Object.entries(tot)) {
      const c = cards[k]; const nm = c?.name || k;
      if (!c) { issues.push(`${nm}: geen kaartgegevens (nog niet geladen of onbekende naam).`); continue; }
      const st = c.legal[d.format];
      if (st === 'banned') issues.push(`${nm} is verboden in ${f.label}.`);
      else if (st === 'not_legal') issues.push(`${nm} is niet legaal in ${f.label}.`);
      else if (st === 'restricted' && q > 1) issues.push(`${nm} is restricted: maximaal 1 exemplaar.`);
      const lim = copyLimit(c, f);
      if (q > lim) issues.push(`${q}× ${nm}: maximaal ${lim}.`);
    }
    if (f.cmdr) {
      const cc = cmd.map(e => card(e.n)).filter(Boolean);
      if (!cmd.length) issues.push('Kies een commander (open een kaart en tik "Maak commander").');
      if (cmd.length > 2) issues.push('Meer dan twee commanders.');
      if (cmd.length === 2 && !cc.every(c => /Partner|Choose a Background|Friends forever|Doctor's companion/i.test(c.text) || /Background/.test(c.type)))
        issues.push('Twee commanders mag alleen met Partner, Background of vergelijkbaar.');
      for (const c of cc) if (!/Legendary/.test(c.type) || !/Creature|Planeswalker/.test(c.type)) if (!/can be your commander/i.test(c.text) && !/Background/.test(c.type)) issues.push(`${c.name} kan geen commander zijn.`);
      const ci = new Set(cc.flatMap(c => c.ci));
      if (cc.length) for (const e of main) { const c = card(e.n); if (c && c.ci.some(x => !ci.has(x))) issues.push(`${c.name} valt buiten de kleuridentiteit van je commander.`); }
    }
  }
  // curve, kleuren, types
  const curve = Array.from({length: 8}, () => ({}));
  const pips = {}, srcs = {}, types = {};
  let mvSum = 0, mvN = 0, lands = 0, price = 0, missingPrice = 0, unpriced = 0;
  const own = owned(), missing = [];
  for (const e of [...cmd, ...main]) {
    const c = card(e.n); if (!c) continue;
    const t = mainType(c); types[t] = (types[t] || 0) + e.q;
    if (isLand(c)) { lands += e.q; for (const p of c.prod) srcs[p] = (srcs[p] || 0) + e.q; }
    else {
      const b = Math.min(7, Math.floor(c.cmc)); const col = c.colors.length > 1 ? 'M' : (c.colors[0] || 'C');
      curve[b][col] = (curve[b][col] || 0) + e.q; mvSum += c.cmc * e.q; mvN += e.q;
      for (const m of (c.mana.split(' // ')[0].match(/\{[^}]+\}/g) || [])) for (const x of COLORS.slice(0, 5)) if (m.includes(x)) pips[x] = (pips[x] || 0) + e.q;
      if (c.prod.length && !isLand(c)) for (const p of c.prod) srcs[p] = (srcs[p] || 0) + e.q * .5; // rocks/dorks tellen half
    }
  }
  for (const e of d.cards) {
    const c = card(e.n); const p = c?.[cur()];
    if (p == null) { unpriced += e.q; } else price += p * e.q;
  }
  const seen = {};
  for (const e of d.cards) seen[key(e.n)] = (seen[key(e.n)] || 0) + e.q;
  for (const [k, q] of Object.entries(seen)) {
    const c = cards[k]; const nm = c?.name || k; const have = own.of(nm);
    if (have < q) { const n = q - have; missing.push({n: nm, q: n}); if (c?.[cur()] != null) missingPrice += c[cur()] * n; }
  }
  return {f, nMain, nSide, issues, curve, pips, srcs, types, avg: mvN ? mvSum / mvN : 0, lands, price, missingPrice, unpriced, missing, own};
}

/* ---------- UI ---------- */
let root, pane = 'list', results = [], nextPage = null, lastQuery = '';
function shell() {
  root.innerHTML = `
  <div class="dk-bar">
    <select id="dkPick" aria-label="Kies een deck"></select>
    <button class="btn ghost" id="dkMenu" aria-label="Deck-acties">Beheer</button>
    <button class="btn" id="dkNew">Nieuw</button>
  </div>
  <div id="dkBody"></div>
  <div class="dk-ov" id="dkOv" hidden><div class="dk-sheet" id="dkSheet" role="dialog" aria-modal="true"></div></div>`;
  $('#dkNew', root).onclick = () => editDeck(null);
  $('#dkMenu', root).onclick = () => deck() ? manage() : editDeck(null);
  $('#dkPick', root).onchange = e => { store.cur = e.target.value; save(K_DECKS, store); render(); ensureCards(); };
  $('#dkOv', root).onclick = e => { if (e.target.id === 'dkOv') closeSheet(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
}
function render() {
  if (!root) return;
  const pick = $('#dkPick', root);
  pick.innerHTML = store.decks.length ? store.decks.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0))
    .map(d => `<option value="${esc(d.id)}"${d.id === store.cur ? ' selected' : ''}>${esc(d.name)} · ${esc(FORMATS[d.format]?.label || d.format)}</option>`).join('')
    : '<option>Nog geen decks</option>';
  pick.disabled = !store.decks.length;
  const d = deck(), body = $('#dkBody', root);
  if (!d) {
    body.innerHTML = `<div class="dk-empty"><p><strong>Nog geen deck.</strong></p><p>Maak een nieuw deck, of plak een decklijst van Arena, Moxfield of MTGO.</p>
      <div class="btnrow" style="justify-content:center"><button class="btn" data-a="new">Nieuw deck</button><button class="btn ghost" data-a="imp">Decklijst plakken</button></div></div>`;
    body.querySelector('[data-a=new]').onclick = () => editDeck(null);
    body.querySelector('[data-a=imp]').onclick = () => importDeck(true);
    return;
  }
  const a = analyse(d);
  const target = a.f.exact || a.f.min || 0;
  body.innerHTML = `
  <div class="dk-head">
    <h2>${esc(d.name)}</h2><div class="price" title="Totale waarde van het deck">${money(a.price)}</div>
    <div class="meta">
      <span class="chip fmt">${esc(a.f.label)}</span>
      <span>${a.nMain}${target ? ' / ' + target : ''} kaarten${a.nSide ? ' · sideboard ' + a.nSide : ''}</span>
      ${a.f.free ? '' : a.issues.length ? `<button class="chip bad" data-go="stats">${a.issues.length} ${a.issues.length === 1 ? 'probleem' : 'problemen'}</button>` : '<span class="chip ok">Legaal</span>'}
      ${a.own.has ? `<span>${a.missing.length ? 'Nog te kopen: ' + money(a.missingPrice) : 'Alles in bezit'}</span>` : ''}
    </div>
  </div>
  <div class="dk-seg" role="tablist">
    ${[['list','Lijst'],['search','Zoeken'],['stats','Analyse']].map(([k, l]) => `<button data-pane="${k}" class="${pane === k ? 'on' : ''}" role="tab">${l}</button>`).join('')}
  </div>
  <div class="dk-cols">
    <div class="dk-pane list" ${pane === 'list' ? '' : 'hidden'}>${listHtml(d, a)}</div>
    <div class="dk-pane search dk-search" ${pane === 'search' ? '' : 'hidden'}>${searchHtml(d)}</div>
    <div class="dk-pane stats" ${pane === 'stats' ? '' : 'hidden'}>${statsHtml(d, a)}</div>
  </div>`;
  const top = document.querySelector('header.top'); if (top) root.style.setProperty('--dk-top', top.offsetHeight + 'px');
  bind(d);
}
function rowHtml(e, own, hasCol, zone) {
  const c = card(e.n);
  const have = own.of(e.n);
  const ow = !hasCol ? '' : have >= e.q ? `<span class="own full">in bezit</span>` : have ? `<span class="own part">${have}/${e.q} in bezit</span>` : `<span class="own none">niet in bezit</span>`;
  const p = c?.[cur()];
  return `<div class="dk-row" data-n="${esc(e.n)}" data-z="${zone}">
    ${c?.img ? `<img src="${esc(c.img)}" alt="" loading="lazy" data-open>` : '<div class="ph" data-open></div>'}
    <div><div class="nm" data-open>${esc(e.n)}</div><div class="sub2"><span class="cost">${sym(c?.mana)}</span>${ow}</div></div>
    <div class="pr">${p != null ? money(p * e.q) : ''}</div>
    <div class="step"><button data-q="-1" aria-label="Eén minder">−</button><span>${e.q}</span><button data-q="1" aria-label="Eén meer">+</button></div>
  </div>`;
}
function listHtml(d, a) {
  if (!d.cards.length) return `<div class="dk-empty"><p><strong>Dit deck is nog leeg.</strong></p><p>Zoek kaarten bij <em>Zoeken</em>, of plak een decklijst via <em>Beheer</em>.</p></div>`;
  const groups = {};
  for (const e of d.cards) {
    const g = e.z === 'cmdr' ? 'Commander' : e.z === 'side' ? 'side' : mainType(card(e.n));
    (groups[g] = groups[g] || []).push(e);
  }
  const order = ['Commander', ...TYPES, 'Other', 'side'];
  return order.filter(g => groups[g]).map(g => {
    const l = groups[g].sort((x, y) => (card(x.n)?.cmc ?? 99) - (card(y.n)?.cmc ?? 99) || x.n.localeCompare(y.n));
    return `<div class="dk-group"><span>${TYPE_NL[g]}</span><span>${l.reduce((s, e) => s + e.q, 0)}</span></div>` +
      l.map(e => rowHtml(e, a.own, a.own.has, e.z)).join('');
  }).join('');
}
function searchHtml(d) {
  const f = FORMATS[d.format];
  return `<form id="dkSearch"><input type="search" id="dkQ" placeholder="Kaartnaam of Scryfall-zoekopdracht" enterkeyhint="search" value="${esc(lastQuery)}" autocomplete="off">${window.MTGFilters ? MTGFilters.button('deck') : ''}<button class="btn" type="submit">Zoek</button></form>
  ${window.MTGFilters ? MTGFilters.summary('deck') : ''}
  <div class="opts">
    ${f.free ? '' : `<label><input type="checkbox" id="dkLegal" ${d.optLegal !== false ? 'checked' : ''}> Alleen legaal in ${esc(f.label)}</label>`}
    ${f.cmdr ? `<label><input type="checkbox" id="dkCi" ${d.optCi !== false ? 'checked' : ''}> Binnen kleuren van commander</label>` : ''}
  </div>
  <p class="dk-note">Voorbeelden: <code>t:creature c:g mv&lt;=2</code>, <code>o:"draw a card" c:u</code>, <code>t:land id:wu</code>.</p>
  <div class="dk-res" id="dkRes">${resultsHtml(d)}</div>
  ${nextPage ? '<button class="btn ghost wide" id="dkMore">Meer resultaten</button>' : ''}`;
}
function resultsHtml(d) {
  if (!results.length) return lastQuery || hasFilters() ? `<p class="dk-note">${nextPage ? 'Nog niets gevonden, kijk verder met Meer resultaten.' : 'Geen kaarten gevonden.'}</p>` : '';
  const inDeck = {}; for (const e of d.cards) inDeck[key(e.n)] = (inDeck[key(e.n)] || 0) + e.q;
  const sideOk = !FORMATS[d.format].noSide;
  return results.map(c => {
    const n = inDeck[key(c.name)];
    return `<div class="dk-card" data-n="${esc(c.name)}">
      ${c.img ? `<img src="${esc(c.imgN || c.img)}" alt="${esc(c.name)}" loading="lazy" data-open>` : `<div class="ph" data-open>${esc(c.name)}</div>`}
      ${n ? `<span class="inDeck">${n}×</span>` : ''}
      <div class="add"><button data-add="main" aria-label="Voeg ${esc(c.name)} toe">+</button>${sideOk ? `<button class="sb" data-add="side" aria-label="Naar sideboard">SB</button>` : ''}</div>
      <div class="cap"><span>${esc(c.name)}</span><b>${money(c[cur()])}</b></div>
    </div>`;
  }).join('');
}
function bar(pct, color) { return `<b style="width:${Math.max(0, Math.min(100, pct)).toFixed(1)}%;background:${color}"></b>`; }
function statsHtml(d, a) {
  const tot = a.curve.map(b => Object.values(b).reduce((s, x) => s + x, 0));
  const max = Math.max(1, ...tot);
  const cOrder = ['W','U','B','R','G','M','C'];
  const curve = `<div class="curve">${a.curve.map((b, i) => `<div class="col"><div class="bar" style="height:${(tot[i] / max * 100).toFixed(1)}%">${cOrder.filter(k => b[k]).map(k => `<i style="flex:${b[k]};background:var(--c${k})"></i>`).join('')}</div>${tot[i] ? `<span class="n" style="bottom:${(tot[i] / max * 100).toFixed(1)}%">${tot[i]}</span>` : ''}</div>`).join('')}</div>
    <div class="curve-x">${['0','1','2','3','4','5','6','7+'].map(x => `<span>${x}</span>`).join('')}</div>`;
  const pipT = Object.values(a.pips).reduce((s, x) => s + x, 0) || 1;
  const srcMax = Math.max(1, ...Object.values(a.srcs));
  const colRows = COLORS.filter(x => a.pips[x] || a.srcs[x]).map(x => `
    <div class="crow"><i class="ms ms-${x.toLowerCase()} ms-cost" title="${COLOR_NL[x]}"></i>
      <div><div class="trk">${bar((a.pips[x] || 0) / pipT * 100, `var(--c${x})`)}</div><div class="trk src" style="margin-top:3px">${bar((a.srcs[x] || 0) / srcMax * 100, `var(--c${x})`)}</div></div>
      <span class="v">${Math.round((a.pips[x] || 0) / pipT * 100)}% · ${Math.round(a.srcs[x] || 0)}</span></div>`).join('');
  const tMax = Math.max(1, ...Object.values(a.types));
  const typeRows = [...TYPES, 'Other'].filter(t => a.types[t]).map(t => `<div class="crow" style="grid-template-columns:7.5em minmax(0,1fr) 2.5em"><span>${TYPE_NL[t]}</span><div class="trk">${bar(a.types[t] / tMax * 100, 'var(--accent)')}</div><span class="v">${a.types[t]}</span></div>`).join('');
  const landPct = a.nMain ? Math.round(a.lands / a.nMain * 100) : 0;
  return `
  <div class="panel"><h3>Mana curve <span>zonder landen</span></h3>${curve}
    <div class="legend">${cOrder.map(k => `<span><i style="background:var(--c${k})"></i>${k === 'M' ? 'Meerkleurig' : COLOR_NL[k]}</span>`).join('')}</div></div>
  <div class="panel"><div class="kv">
    <div><b>${a.avg.toFixed(2)}</b><span>gem. mana value</span></div>
    <div><b>${a.lands}</b><span>landen (${landPct}%)</span></div>
    <div><b>${money(a.price)}</b><span>waarde${a.unpriced ? `, ${a.unpriced} zonder prijs` : ''}</span></div>
    ${a.own.has ? `<div><b>${money(a.missingPrice)}</b><span>nog te kopen</span></div>` : ''}
  </div></div>
  ${a.f.free ? '' : `<div class="panel"><h3>Legaliteit <span>${esc(a.f.label)}</span></h3>${a.issues.length ? `<ul class="issues">${a.issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : '<p class="dk-note" style="color:var(--ok)">Geen problemen gevonden.</p>'}</div>`}
  <div class="panel"><h3>Kleuren <span>bovenste balk: symbolen in kosten · onderste: bronnen</span></h3>${colRows || '<p class="dk-note">Nog geen gekleurde kaarten.</p>'}</div>
  <div class="panel"><h3>Types</h3>${typeRows || '<p class="dk-note">Nog leeg.</p>'}</div>
  <div class="panel"><h3>Starthand <span>7 willekeurige kaarten</span></h3><button class="btn ghost" id="dkHand">Trek een hand</button><div class="hand" id="dkHandOut"></div></div>
  ${a.own.has && a.missing.length ? `<div class="panel"><h3>Ontbrekend <span>${a.missing.reduce((s, m) => s + m.q, 0)} kaarten</span></h3>
    <p class="dk-note">${a.missing.slice(0, 12).map(m => esc(m.q + ' ' + m.n)).join('<br>')}${a.missing.length > 12 ? '<br>…' : ''}</p>
    <button class="btn ghost" id="dkCopyMissing">Kopieer als kooplijst</button></div>` : ''}`;
}
function bind(d) {
  const body = $('#dkBody', root);
  body.querySelectorAll('[data-pane]').forEach(b => b.onclick = () => { pane = b.dataset.pane; render(); });
  body.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { pane = b.dataset.go; render(); if (innerWidth >= 980) $('.dk-pane.stats', root)?.scrollIntoView({behavior:'smooth'}); });
  body.querySelectorAll('.dk-row').forEach(r => {
    r.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { if (r.dataset.z === 'cmdr' && +b.dataset.q > 0) return; setQty(r.dataset.n, r.dataset.z, +b.dataset.q); });
    r.querySelectorAll('[data-open]').forEach(x => x.onclick = () => showCard(r.dataset.n, r.dataset.z));
  });
  const form = $('#dkSearch', root);
  if (form) form.onsubmit = e => { e.preventDefault(); search($('#dkQ', root).value); };
  const opt = (id, k) => { const el = $(id, root); if (el) el.onchange = () => { d[k] = el.checked; persist(); if (lastQuery || hasFilters()) search(lastQuery); }; };
  opt('#dkLegal', 'optLegal'); opt('#dkCi', 'optCi');
  if (window.MTGFilters) MTGFilters.bind(body, 'deck', () => search($('#dkQ', root)?.value ?? lastQuery));
  $('#dkMore', root)?.addEventListener('click', () => search(lastQuery, true));
  body.querySelectorAll('.dk-card').forEach(el => {
    el.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { setQty(el.dataset.n, b.dataset.add, 1); toast(`${el.dataset.n} toegevoegd`); });
    el.querySelector('[data-open]').onclick = () => showCard(el.dataset.n, null);
  });
  $('#dkHand', root)?.addEventListener('click', drawHand);
  $('#dkCopyMissing', root)?.addEventListener('click', () => copy(analyse(d).missing.map(m => m.q + ' ' + m.n).join('\n'), 'Kooplijst gekopieerd'));
}

/* ---------- zoeken ---------- */
let searching = 0;
const hasFilters = () => !!window.MTGFilters?.query('deck');
async function getPage(url) {
  if (!url.startsWith('http')) return sf(url);
  const w = lastCall + 110 - Date.now(); if (w > 0) await sleep(w); lastCall = Date.now();
  return (await fetch(url)).json();
}
async function search(q, more) {
  const d = deck(); q = q.trim(); lastQuery = q;
  const F = window.MTGFilters, fq = F ? F.query('deck') : '';
  if (!q && !fq) { results = []; nextPage = null; render(); if (F && F.owned('deck') !== 'all') toast('Typ ook een naam of kies een filter'); return; }
  const f = FORMATS[d.format];
  let full = [q, fq].filter(Boolean).join(' ');
  if (!f.free && d.optLegal !== false) full += ` legal:${d.format}`;
  if (f.cmdr && d.optCi !== false) {
    const ci = [...new Set(d.cards.filter(e => e.z === 'cmdr').flatMap(e => card(e.n)?.ci || []))];
    if (d.cards.some(e => e.z === 'cmdr')) full += ` id<=${ci.length ? ci.join('').toLowerCase() : 'c'}`;
  }
  const my = ++searching;
  try {
    const start = more && nextPage ? nextPage : '/cards/search?' + new URLSearchParams({q: full, unique: 'cards', order: 'name'});
    const r = F ? await F.collect('deck', getPage, start) : await getPage(start).then(j => ({cards: j.data || [], next: j.has_more ? j.next_page : null, raw: j}));
    if (my !== searching) return;
    remember(r.cards);
    const list = r.cards.map(c => card(c.name));
    results = more ? results.concat(list) : list;
    nextPage = r.next;
    if (r.raw?.object === 'error' && !more) results = [];
    render();
    if (!more) $('#dkQ', root)?.blur();
  } catch (e) { toast(e.message || 'Zoeken mislukt'); }
}

/* ---------- kaartdetail ---------- */
function sheet(html) { $('#dkSheet', root).innerHTML = html; $('#dkOv', root).hidden = false; }
function closeSheet() { const o = root && $('#dkOv', root); if (o) o.hidden = true; }
function showCard(name, zone) {
  const c = card(name), d = deck(); if (!c) return;
  const f = FORMATS[d.format];
  const inZ = z => d.cards.find(e => key(e.n) === key(name) && e.z === z)?.q || 0;
  const LEG = ['standard','pioneer','modern','legacy','vintage','pauper','commander'];
  const have = owned().of(c.name);
  sheet(`<div class="cv">
    ${c.imgN ? `<img src="${esc(c.imgN)}" alt="${esc(c.name)}">` : '<div class="ph"></div>'}
    <div><h3>${esc(c.name)}</h3><div class="cost">${sym(c.mana)}</div>
      <div class="sub">${esc(c.type)}${c.pt ? ' · ' + esc(c.pt) : ''}</div>
      <div class="ot">${sym(esc(c.text))}</div>
      <div class="sub">Prijs: ${money(c.eur)} (EUR) · ${c.usd != null ? '$ ' + c.usd.toFixed(2) : '–'} (USD) · in collectie: ${have}</div>
      <div class="lg">${LEG.map(k => `<span class="chip ${c.legal[k] === 'legal' ? 'ok' : c.legal[k] === 'restricted' ? '' : 'bad'}">${FORMATS[k].label}${c.legal[k] === 'restricted' ? ' (R)' : ''}</span>`).join('')}</div>
      ${/^https:\/\//.test(c.uri) ? `<p><a href="${esc(c.uri)}" target="_blank" rel="noopener">Bekijk op Scryfall</a></p>` : ''}
    </div></div>
    <div class="foot">
      <span class="sub grow">Main ${inZ('main')}${f.noSide ? '' : ' · Side ' + inZ('side')}${f.cmdr ? ' · Commander ' + inZ('cmdr') : ''}</span>
      ${f.cmdr && zone !== 'cmdr' ? '<button class="btn ghost" data-x="cmdr">Maak commander</button>' : ''}
      ${zone === 'main' && !f.noSide ? '<button class="btn ghost" data-x="toSide">Naar sideboard</button>' : ''}
      ${zone === 'side' ? '<button class="btn ghost" data-x="toMain">Naar main</button>' : ''}
      ${zone ? '<button class="btn danger" data-x="del">Verwijder</button>' : ''}
      <button class="btn" data-x="add">+1 main</button>
      <button class="btn ghost" data-x="close">Sluit</button>
    </div>`);
  const S = $('#dkSheet', root);
  S.querySelectorAll('[data-x]').forEach(b => b.onclick = () => {
    const x = b.dataset.x;
    if (x === 'add') setQty(c.name, 'main', 1);
    if (x === 'cmdr') { const q = inZ('main'); if (q) setQty(c.name, 'main', -q); if (!inZ('cmdr')) setQty(c.name, 'cmdr', 1); }
    if (x === 'toSide') moveCard(c.name, 'main', 'side', false);
    if (x === 'toMain') moveCard(c.name, 'side', 'main', false);
    if (x === 'del') { const q = inZ(zone); undo = {n: c.name, z: zone, q}; setQty(c.name, zone, -q); toastUndo(c.name); }
    if (x === 'close' || x === 'del' || x === 'cmdr') closeSheet(); else showCard(c.name, zone || 'main');
  });
}
function toastUndo(n) {
  toast(`${n} verwijderd. Tik hier om te herstellen.`);
  const t = $('#toast'); if (!t) return;
  t.style.pointerEvents = 'auto'; t.style.cursor = 'pointer';
  const off = () => { t.onclick = null; t.style.pointerEvents = ''; t.style.cursor = ''; };
  setTimeout(off, 4000);
  t.onclick = () => { if (undo) { setQty(undo.n, undo.z, undo.q); undo = null; t.classList.remove('show'); } off(); };
}

/* ---------- decks beheren ---------- */
function fmtOptions(sel) { return Object.entries(FORMATS).map(([k, f]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(f.label)}</option>`).join(''); }
function editDeck(d) {
  sheet(`<h3>${d ? 'Deck bewerken' : 'Nieuw deck'}</h3>
    <label for="dkName">Naam</label><input id="dkName" value="${esc(d?.name || '')}" placeholder="Bijv. Mono-rood aggro" maxlength="60">
    <label for="dkFmt">Formaat</label><select id="dkFmt">${fmtOptions(d?.format || 'modern')}</select>
    <div class="foot"><button class="btn ghost" data-x="close">Annuleer</button><button class="btn" data-x="ok">${d ? 'Opslaan' : 'Maak deck'}</button></div>`);
  const S = $('#dkSheet', root);
  $('#dkName', S).focus();
  S.querySelector('[data-x=close]').onclick = closeSheet;
  S.querySelector('[data-x=ok]').onclick = () => {
    const name = $('#dkName', S).value.trim() || 'Naamloos deck', format = $('#dkFmt', S).value;
    if (d) { d.name = name; d.format = format; }
    else { const nd = {id: uid(), name, format, cards: [], created: Date.now(), updated: Date.now()}; store.decks.push(nd); store.cur = nd.id; pane = 'search'; results = []; lastQuery = ''; }
    persist(); closeSheet(); render();
  };
}
function manage() {
  const d = deck();
  sheet(`<h3>${esc(d.name)}</h3>
    <div class="btnrow">
      <button class="btn ghost" data-x="edit">Naam / formaat</button>
      <button class="btn ghost" data-x="imp">Decklijst plakken</button>
      <button class="btn ghost" data-x="exp">Kopieer decklijst</button>
      <button class="btn ghost" data-x="dup">Dupliceer</button>
      <button class="btn ghost" data-x="ref">Prijzen verversen</button>
      <button class="btn danger" data-x="del">Verwijder deck</button>
    </div>
    <p class="dk-note">Decks worden op dit apparaat bewaard. Kopieer de decklijst om hem op een ander apparaat te plakken.</p>
    <div class="foot"><button class="btn" data-x="close">Sluit</button></div>`);
  const S = $('#dkSheet', root);
  S.querySelectorAll('[data-x]').forEach(b => b.onclick = async () => {
    const x = b.dataset.x;
    if (x === 'close') closeSheet();
    if (x === 'edit') editDeck(d);
    if (x === 'imp') importDeck(false);
    if (x === 'exp') { copy(exportText(d), 'Decklijst gekopieerd'); }
    if (x === 'dup') { const nd = JSON.parse(JSON.stringify(d)); nd.id = uid(); nd.name += ' (kopie)'; store.decks.push(nd); store.cur = nd.id; persist(); closeSheet(); render(); }
    if (x === 'ref') { closeSheet(); toast('Prijzen worden ververst…'); await ensureCards(true); toast('Prijzen ververst'); }
    if (x === 'del') {
      b.textContent = 'Zeker weten? Tik nogmaals'; b.dataset.x = 'del2';
      b.onclick = () => { store.decks = store.decks.filter(z => z !== d); store.cur = store.decks[0]?.id || null; save(K_DECKS, store); closeSheet(); render(); toast('Deck verwijderd'); };
    }
  });
}
function exportText(d) {
  const z = n => d.cards.filter(e => e.z === n).map(e => `${e.q} ${e.n}`);
  const out = [];
  if (z('cmdr').length) out.push('Commander', ...z('cmdr'), '');
  out.push('Deck', ...z('main'));
  if (z('side').length) out.push('', 'Sideboard', ...z('side'));
  return out.join('\n');
}
function parseList(txt) {
  const out = []; let zone = 'main';
  for (let line of txt.split(/\r?\n/)) {
    line = line.trim();
    if (!line) { if (out.length && zone === 'main' && out.some(e => e.z === 'main')) zone = 'side'; continue; }
    if (/^(\/\/\s*)?(deck|main ?deck|mainboard)\s*:?$/i.test(line)) { zone = 'main'; continue; }
    if (/^(\/\/\s*)?(sideboard|side)\s*:?$/i.test(line)) { zone = 'side'; continue; }
    if (/^(\/\/\s*)?(commander|commanders)\s*:?$/i.test(line)) { zone = 'cmdr'; continue; }
    if (/^(\/\/\s*)?companion\s*:?$/i.test(line)) { zone = 'side'; continue; }
    if (/^(about|name\s)/i.test(line)) continue;
    let z = zone; if (/^SB:\s*/i.test(line)) { z = 'side'; line = line.replace(/^SB:\s*/i, ''); }
    const m = line.match(/^(\d+)\s*x?\s+(.+)$/i); if (!m) continue;
    let name = m[2].replace(/\s+\([A-Za-z0-9]{2,6}\)\s*[\w★-]*\s*$/, '').replace(/\s+\*F\*$/, '').replace(/\s+#.*$/, '').trim();
    if (name.includes(' / ') && !name.includes(' // ')) name = name.replace(' / ', ' // ');
    if (z === 'cmdr' && zone !== 'cmdr') z = 'cmdr';
    out.push({n: name, q: +m[1], z});
  }
  return out;
}
function importDeck(asNew) {
  const d = deck();
  sheet(`<h3>Decklijst plakken</h3>
    <p class="dk-note">Eén kaart per regel, zoals <code>4 Lightning Bolt</code>. Kopjes <code>Commander</code> en <code>Sideboard</code> (of een lege regel) worden herkend. Werkt met exports van Arena, MTGO, Moxfield en Archidekt.</p>
    ${asNew || !d ? `<label for="dkName">Naam</label><input id="dkName" placeholder="Geïmporteerd deck"><label for="dkFmt">Formaat</label><select id="dkFmt">${fmtOptions('modern')}</select>` : ''}
    <label for="dkTa">Lijst</label><textarea class="dk-ta" id="dkTa" placeholder="4 Lightning Bolt&#10;4 Monastery Swiftspear&#10;20 Mountain&#10;&#10;Sideboard&#10;2 Smash to Smithereens"></textarea>
    ${!asNew && d ? '<label class="row" style="font-weight:400"><input type="checkbox" id="dkRepl" checked style="width:20px;height:20px"> Vervang de huidige kaarten</label>' : ''}
    <div class="foot"><span class="sub grow" id="dkImpMsg"></span><button class="btn ghost" data-x="close">Annuleer</button><button class="btn" data-x="ok">Importeer</button></div>`);
  const S = $('#dkSheet', root);
  S.querySelector('[data-x=close]').onclick = closeSheet;
  S.querySelector('[data-x=ok]').onclick = async e => {
    const list = parseList($('#dkTa', S).value);
    if (!list.length) { $('#dkImpMsg', S).textContent = 'Geen regels herkend.'; return; }
    e.target.disabled = true; $('#dkImpMsg', S).textContent = 'Kaarten opzoeken bij Scryfall…';
    let missing = [];
    try { missing = await fetchNames(list.filter(x => !card(x.n)).map(x => x.n)); }
    catch (err) { $('#dkImpMsg', S).textContent = 'Scryfall niet bereikbaar.'; e.target.disabled = false; return; }
    let target = d;
    if (asNew || !d) {
      target = {id: uid(), name: $('#dkName', S).value.trim() || 'Geïmporteerd deck', format: $('#dkFmt', S).value, cards: [], created: Date.now()};
      store.decks.push(target); store.cur = target.id;
    } else if ($('#dkRepl', S)?.checked) target.cards = [];
    for (const x of list) {
      if (missing.includes(x.n)) continue;
      const nm = card(x.n)?.name || x.n;
      const ex = target.cards.find(e => key(e.n) === key(nm) && e.z === x.z);
      if (ex) ex.q += x.q; else target.cards.push({n: nm, q: x.q, z: x.z});
    }
    persist(); pane = 'list'; render();
    if (missing.length) { $('#dkImpMsg', S).textContent = `Niet gevonden: ${missing.join(', ')}`; e.target.disabled = false; e.target.textContent = 'Klaar'; e.target.onclick = closeSheet; }
    else { closeSheet(); toast(`${list.reduce((s, x) => s + x.q, 0)} kaarten geïmporteerd`); }
  };
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { sheet(`<h3>Kopieer handmatig</h3><textarea class="dk-ta" readonly>${esc(text)}</textarea><div class="foot"><button class="btn" data-x="close">Sluit</button></div>`); $('#dkSheet [data-x=close]', root).onclick = closeSheet; }
}
function drawHand() {
  const d = deck(); const lib = [];
  for (const e of d.cards) if (e.z === 'main') for (let i = 0; i < e.q; i++) lib.push(e.n);
  for (let i = lib.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [lib[i], lib[j]] = [lib[j], lib[i]]; }
  const hand = lib.slice(0, 7);
  const lands = hand.filter(n => isLand(card(n))).length;
  $('#dkHandOut', root).innerHTML = hand.map(n => { const c = card(n); return c?.img ? `<img src="${esc(c.img)}" alt="${esc(n)}" title="${esc(n)}">` : `<div class="ph">${esc(n)}</div>`; }).join('') +
    `<p class="dk-note" style="grid-column:1/-1">${lands} ${lands === 1 ? 'land' : 'landen'} in deze hand.</p>`;
}

/* ---------- opstarten ---------- */
function start() {
  root = document.getElementById('view-decks');
  if (!root) { root = document.createElement('section'); root.id = 'view-decks'; root.className = 'view'; (document.querySelector('main') || document.body).appendChild(root); }
  if (!document.querySelector('link[href*="mana-font"]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://cdn.jsdelivr.net/npm/mana-font@1.18.0/css/mana.min.css'; document.head.appendChild(l);
  }
  shell(); render();
  addEventListener('mtg:view', e => { if (e.detail === 'decks') { render(); ensureCards(); } });
  addEventListener('mtg:collection', () => render());
  addEventListener('mtg:settings', () => render());
  addEventListener('storage', e => { if (e.key === K_DECKS) { store = load(K_DECKS, store); render(); } });
  if (!root.hidden) ensureCards();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}
