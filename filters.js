/* Advanced search filters, shared by Add (app.js) and the deck builder (decks.js).
   Builds a Scryfall query from picklists; the "owned" filter is applied client-side from mtg.collection.v1.
   Public: window.MTGFilters = {button(ctx), bind(rootEl, ctx, onApply), query(ctx), owned(ctx), active(ctx), keep(ctx), collect(...)} */
'use strict';
{
const K = 'mtg.filters.v1', K_SETS = 'mtg.sets.v1';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const key = n => String(n || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').trim();

const COLORS = [['W','White'],['U','Blue'],['B','Black'],['R','Red'],['G','Green'],['C','Colorless']];
const RARITIES = [['c','Common'],['u','Uncommon'],['r','Rare'],['m','Mythic']];
const TYPES = ['Creature','Instant','Sorcery','Artifact','Enchantment','Planeswalker','Land','Battle','Legendary','Basic','Snow','Kindred'];
const OPS = [['=','='],['<=','≤'],['>=','≥'],['<','<'],['>','>']];
const CMODES = [['>=','Including'],['=','Exactly'],['<=','At most']];
const EMPTY = () => ({set:'', c:[], cOp:'>=', id:[], idOp:'<=', prod:[], prodOp:'or', type:'', sub:'', r:[],
  mvOp:'=', mv:'', powOp:'=', pow:'', touOp:'=', tou:'', own:'all'});

let all = load(K, {});
const st = ctx => (all[ctx] = Object.assign(EMPTY(), all[ctx]));
const persist = () => save(K, all);

/* ---------- query ---------- */
const word = s => /^[\w-]+$/.test(s) ? s : `"${s.replace(/"/g, '')}"`;
function colorPart(prefix, sel, op) {
  if (!sel.length) return '';
  const cs = sel.filter(x => x !== 'C');
  return `${prefix}${op}${cs.length ? cs.join('').toLowerCase() : 'c'}`;
}
function query(ctx) {
  const s = st(ctx), p = [];
  if (s.set) p.push('s:' + word(s.set.toLowerCase()));
  p.push(colorPart('c', s.c, s.cOp), colorPart('id', s.id, s.idOp));
  if (s.prod.length) {
    const ps = s.prod.map(x => 'produces:' + x.toLowerCase());
    p.push(s.prodOp === 'and' || ps.length === 1 ? ps.join(' ') : `(${ps.join(' or ')})`);
  }
  if (s.type) p.push('t:' + s.type.toLowerCase());
  s.sub.trim().split(/\s+/).filter(Boolean).forEach(w => p.push('t:' + word(w.toLowerCase())));
  if (s.r.length) p.push(s.r.length === 1 ? 'r:' + s.r[0] : `(${s.r.map(r => 'r:' + r).join(' or ')})`);
  for (const [k, q] of [['mv','mv'],['pow','pow'],['tou','tou']])
    if (String(s[k]).trim() !== '' && !isNaN(+s[k])) p.push(q + s[k + 'Op'] + (+s[k]));
  return p.filter(Boolean).join(' ');
}
const owned = ctx => st(ctx).own;
const active = ctx => { const q = query(ctx); return (q ? q.split(/ (?![^(]*\))/).length : 0) + (owned(ctx) !== 'all' ? 1 : 0); };

/* owned check by card name (any printing counts) */
function ownedNames() {
  const set = new Set();
  for (const e of load('mtg.collection.v1', [])) if ((e.qty || 0) > 0 && e.name) { set.add(key(e.name)); if (e.name.includes(' // ')) set.add(key(e.name.split(' // ')[0])); }
  return set;
}
function keep(ctx) {
  const mode = owned(ctx); if (mode === 'all') return () => true;
  const names = ownedNames();
  return c => names.has(key(c.name)) === (mode === 'own');
}
/* fetch pages until `min` cards pass the owned filter, or `maxPages` pages were read.
   getPage(url|null) -> Scryfall list object. Returns {cards, next}. */
async function collect(ctx, getPage, startUrl, {min = 24, maxPages = 8} = {}) {
  const ok = keep(ctx), out = []; let url = startUrl, pages = 0, j;
  do {
    j = await getPage(url); pages++;
    out.push(...(j.data || []).filter(ok));
    url = j.has_more ? j.next_page : null;
  } while (url && out.length < min && pages < maxPages && owned(ctx) !== 'all');
  return {cards: out, next: url, raw: j};
}

/* ---------- sets (cached a week) ---------- */
let setsP = null;
function sets() {
  const c = load(K_SETS, null);
  if (c && Date.now() - c.at < 7 * 864e5) return Promise.resolve(c.list);
  return setsP ||= fetch('https://api.scryfall.com/sets', {headers: {Accept: 'application/json'}}).then(r => r.json()).then(j => {
    const list = (j.data || []).filter(s => !s.digital && s.card_count > 0 && !['token','memorabilia','minigame'].includes(s.set_type))
      .sort((a, b) => (b.released_at || '').localeCompare(a.released_at || ''))
      .map(s => [s.code, s.name, (s.released_at || '').slice(0, 4)]);
    save(K_SETS, {at: Date.now(), list}); return list;
  }).catch(() => (setsP = null, c?.list || []));
}

/* ---------- UI ---------- */
function button(ctx) {
  const n = active(ctx);
  return `<button type="button" class="btn ghost flt-btn" data-flt="${esc(ctx)}" aria-label="Filters">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18M6 12h12M10 19h4"/></svg><span class="lbl">Filters</span>${n ? `<span class="flt-n">${n}</span>` : ''}</button>`;
}
function summary(ctx) {
  const q = query(ctx), o = owned(ctx);
  const own = o === 'own' ? 'in collection' : o === 'not' ? 'not in collection' : '';
  if (!q && !own) return '';
  return `<p class="flt-sum"><code>${esc(q)}</code>${own ? ` <span class="chip">${own}</span>` : ''} <button type="button" class="flt-clear" data-flt-clear="${esc(ctx)}">Clear</button></p>`;
}
const chips = (name, list, sel, cls = '') => `<div class="flt-chips ${cls}">${list.map(([v, l]) =>
  `<label class="flt-chip"><input type="checkbox" name="${name}" value="${v}" ${sel.includes(v) ? 'checked' : ''}><span ${cls === 'mana' ? `class="pip p${v}"` : ''} title="${l}">${cls === 'mana' ? v : l}</span></label>`).join('')}</div>`;
const sel = (name, list, v, label) => `<select name="${name}" aria-label="${label}">${list.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const num = (k, s, label) => `<label>${label}<div class="flt-num">${sel(k + 'Op', OPS, s[k + 'Op'], label + ' comparison')}<input name="${k}" type="number" inputmode="numeric" min="0" step="1" value="${esc(s[k])}" placeholder="any"></div></label>`;

let dlg, curCtx, curApply;
function sheet() {
  if (dlg) return dlg;
  dlg = document.createElement('dialog'); dlg.id = 'fltDlg'; dlg.className = 'flt-dlg';
  document.body.appendChild(dlg);
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  return dlg;
}
function open(ctx, onApply) {
  curCtx = ctx; curApply = onApply;
  const s = st(ctx), d = sheet();
  d.innerHTML = `<form method="dialog" class="flt-form">
    <div class="flt-head"><h3>Filters</h3><button type="button" class="flt-x" data-close aria-label="Close">×</button></div>
    <div class="flt-body">
      <fieldset><legend>Collection</legend>
        <div class="flt-seg">${[['all','Both'],['own','In collection'],['not','Not in collection']].map(([v, l]) =>
          `<label><input type="radio" name="own" value="${v}" ${s.own === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></fieldset>
      <label>Set<input name="set" list="fltSets" value="${esc(s.set)}" placeholder="Any set (type a name or code)" autocomplete="off"></label>
      <datalist id="fltSets"></datalist>
      <fieldset><legend>Color ${sel('cOp', CMODES, s.cOp, 'Color mode')}</legend>${chips('c', COLORS, s.c, 'mana')}</fieldset>
      <fieldset><legend>Color identity ${sel('idOp', CMODES, s.idOp, 'Color identity mode')}</legend>${chips('id', COLORS, s.id, 'mana')}</fieldset>
      <fieldset><legend>Produces ${sel('prodOp', [['or','Any of'],['and','All of']], s.prodOp, 'Produces mode')}</legend>${chips('prod', COLORS, s.prod, 'mana')}</fieldset>
      <div class="two">
        <label>Type${sel('type', [['', 'Any type'], ...TYPES.map(t => [t, t])], s.type, 'Type')}</label>
        <label>Subtype / word<input name="sub" value="${esc(s.sub)}" placeholder="e.g. Dragon" autocomplete="off"></label>
      </div>
      <fieldset><legend>Rarity</legend>${chips('r', RARITIES, s.r)}</fieldset>
      <div class="flt-3">${num('mv', s, 'Cost (mana value)')}${num('pow', s, 'Power')}${num('tou', s, 'Toughness')}</div>
      <p class="flt-prev sub"></p>
    </div>
    <div class="flt-foot"><button type="button" class="btn ghost" data-reset>Reset</button><span class="grow"></span><button type="submit" class="btn">Show results</button></div>
  </form>`;
  const f = d.querySelector('form');
  const read = () => {
    const fd = new FormData(f), n = EMPTY();
    for (const k of ['set','cOp','idOp','prodOp','type','sub','mvOp','mv','powOp','pow','touOp','tou','own']) n[k] = (fd.get(k) ?? '').toString().trim();
    for (const k of ['c','id','prod','r']) n[k] = fd.getAll(k);
    const m = n.set.match(/\(([a-z0-9]{2,6})\)\s*$/i); if (m) n.set = m[1];          // "Name (CODE)" from the list
    all[ctx] = n;
  };
  const prev = () => { read(); const q = query(ctx); d.querySelector('.flt-prev').innerHTML = q ? 'Scryfall: <code>' + esc(q) + '</code>' : 'No card filters set.'; };
  f.addEventListener('input', prev); f.addEventListener('change', prev); prev();
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelector('[data-reset]').onclick = () => { all[ctx] = EMPTY(); persist(); open(ctx, onApply); };
  f.onsubmit = e => { e.preventDefault(); read(); persist(); d.close(); curApply?.(); };
  sets().then(list => {
    const dl = d.querySelector('#fltSets'); if (!dl) return;
    dl.innerHTML = list.map(([c, n, y]) => `<option value="${esc(n)} (${esc(c.toUpperCase())})">${esc(y)}</option>`).join('');
    const inp = f.elements.set; const hit = list.find(x => x[0] === s.set.toLowerCase());
    if (hit && document.activeElement !== inp) inp.value = `${hit[1]} (${hit[0].toUpperCase()})`;
  });
  if (!d.open) d.showModal();
}
/* bind every filter button / clear link inside rootEl */
function bind(rootEl, ctx, onApply) {
  rootEl.querySelectorAll(`[data-flt="${ctx}"]`).forEach(b => b.onclick = () => open(ctx, onApply));
  rootEl.querySelectorAll(`[data-flt-clear="${ctx}"]`).forEach(b => b.onclick = () => { all[ctx] = EMPTY(); persist(); onApply?.(); });
}

window.MTGFilters = {button, summary, bind, open, query, owned, active, keep, collect};
}
