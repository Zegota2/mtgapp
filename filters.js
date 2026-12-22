/* Advanced search filters, shared by the collection tab (app.js, context 'add') and the deck builder (decks.js).
   Builds a Scryfall query from picklists; the "owned" filter is applied client-side from mtg.collection.v1.
   Public: window.MTGFilters = {button(ctx), bind(rootEl, ctx, onApply), query(ctx), owned(ctx), setOwned(ctx, mode), active(ctx), keep(ctx), collect(...)} */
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
const EMPTY = () => ({sets:[], c:[], cOp:'>=', id:[], idOp:'<=', prod:[], prodOp:'or', types:[], typeOp:'and', sub:'', r:[],
  mvOp:'=', mv:'', powOp:'=', pow:'', touOp:'=', tou:'', own:'all'});

/* contexts where the page itself has the collection / all cards switch, so it is not part of the filter sheet */
const PAGE_OWN = new Set(['add']);

let all = load(K, {});
const blank = ctx => Object.assign(EMPTY(), PAGE_OWN.has(ctx) ? {own: owned(ctx)} : {});
const st = ctx => {
  const o = all[ctx] || {};
  if (typeof o.set === 'string') { if (o.set && !o.sets) o.sets = [o.set.toLowerCase()]; delete o.set; }     // v1: one set
  if (typeof o.type === 'string') { if (o.type && !o.types) o.types = [o.type]; delete o.type; }             // v1: one type
  return (all[ctx] = Object.assign(EMPTY(), o));
};
const anyAll = (parts, op) => parts.length < 2 || op === 'and' ? parts.join(' ') : `(${parts.join(' or ')})`;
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
  p.push(anyAll(s.sets.map(x => 's:' + word(x.toLowerCase())), 'or'));
  p.push(colorPart('c', s.c, s.cOp), colorPart('id', s.id, s.idOp));
  if (s.prod.length) {
    const ps = s.prod.map(x => 'produces:' + x.toLowerCase());
    p.push(s.prodOp === 'and' || ps.length === 1 ? ps.join(' ') : `(${ps.join(' or ')})`);
  }
  const ts = [...s.types, ...s.sub.trim().split(/[\s,]+/).filter(Boolean)].map(w => 't:' + word(w.toLowerCase()));
  p.push(anyAll(ts, s.typeOp));
  if (s.r.length) p.push(s.r.length === 1 ? 'r:' + s.r[0] : `(${s.r.map(r => 'r:' + r).join(' or ')})`);
  for (const [k, q] of [['mv','mv'],['pow','pow'],['tou','tou']])
    if (String(s[k]).trim() !== '' && !isNaN(+s[k])) p.push(q + s[k + 'Op'] + (+s[k]));
  return p.filter(Boolean).join(' ');
}
const owned = ctx => st(ctx).own;
const setOwned = (ctx, mode) => { st(ctx).own = mode; persist(); };
const active = ctx => { const q = query(ctx); return (q ? q.split(/ (?![^(]*\))/).length : 0) + (owned(ctx) !== 'all' && !PAGE_OWN.has(ctx) ? 1 : 0); };

/* the filters that a collection row can answer by itself; rest = are there filters that need Scryfall? */
function local(ctx) {
  const s = st(ctx), sets = new Set(s.sets.map(x => x.toLowerCase()));
  const other = s.c.length || s.id.length || s.prod.length || s.types.length || s.sub.trim() || ['mv','pow','tou'].some(k => String(s[k]).trim() !== '');
  return {rest: !!other, ok: e => (!sets.size || sets.has(e.set)) && (!s.r.length || s.r.includes((e.rarity || '')[0]))};
}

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
  const q = query(ctx), o = PAGE_OWN.has(ctx) ? 'all' : owned(ctx);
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
      ${PAGE_OWN.has(ctx) ? '' : `<fieldset><legend>Collection</legend>
        <div class="flt-seg">${[['all','Both'],['own','In collection'],['not','Not in collection']].map(([v, l]) =>
          `<label><input type="radio" name="own" value="${v}" ${s.own === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></fieldset>`}
      <fieldset class="flt-sets"><legend>Set <span class="sub">any of</span></legend>
        <div class="flt-picked"></div>
        <input type="search" class="flt-setq" placeholder="Search sets by name or code" autocomplete="off" aria-label="Search sets">
        <div class="flt-setlist" role="group" aria-label="Sets"><p class="sub">Loading sets…</p></div></fieldset>
      <fieldset><legend>Color ${sel('cOp', CMODES, s.cOp, 'Color mode')}</legend>${chips('c', COLORS, s.c, 'mana')}</fieldset>
      <fieldset><legend>Color identity ${sel('idOp', CMODES, s.idOp, 'Color identity mode')}</legend>${chips('id', COLORS, s.id, 'mana')}</fieldset>
      <fieldset><legend>Produces ${sel('prodOp', [['or','Any of'],['and','All of']], s.prodOp, 'Produces mode')}</legend>${chips('prod', COLORS, s.prod, 'mana')}</fieldset>
      <fieldset><legend>Type ${sel('typeOp', [['and','And (all of)'],['or','Or (any of)']], s.typeOp, 'Type mode')}</legend>
        ${chips('types', TYPES.map(t => [t, t]), s.types)}
        <label>Subtypes / words<input name="sub" value="${esc(s.sub)}" placeholder="e.g. Dragon Angel" autocomplete="off"></label></fieldset>
      <fieldset><legend>Rarity</legend>${chips('r', RARITIES, s.r)}</fieldset>
      <div class="flt-3">${num('mv', s, 'Cost (mana value)')}${num('pow', s, 'Power')}${num('tou', s, 'Toughness')}</div>
      <p class="flt-prev sub"></p>
    </div>
    <div class="flt-foot"><button type="button" class="btn ghost" data-reset>Reset</button><span class="grow"></span><button type="submit" class="btn">Show results</button></div>
  </form>`;
  const f = d.querySelector('form');
  const picked = new Set(s.sets.map(x => x.toLowerCase()));
  const read = () => {
    const fd = new FormData(f), n = blank(ctx);
    for (const k of ['cOp','idOp','prodOp','typeOp','sub','mvOp','mv','powOp','pow','touOp','tou']) n[k] = (fd.get(k) ?? '').toString().trim();
    for (const k of ['c','id','prod','r','types']) n[k] = fd.getAll(k);
    if (fd.has('own')) n.own = fd.get('own');
    n.sets = [...picked];
    all[ctx] = n;
  };
  const prev = () => { read(); const q = query(ctx); d.querySelector('.flt-prev').innerHTML = q ? 'Scryfall: <code>' + esc(q) + '</code>' : 'No card filters set.'; };
  f.addEventListener('input', prev); f.addEventListener('change', prev); prev();
  d.querySelector('[data-close]').onclick = () => d.close();
  d.querySelector('[data-reset]').onclick = () => { all[ctx] = blank(ctx); persist(); open(ctx, onApply); };
  f.onsubmit = e => { e.preventDefault(); read(); persist(); d.close(); curApply?.(); };
  /* set picker: search box + checkbox list; picked sets stay on top and as removable chips */
  let setList = [];
  const box = d.querySelector('.flt-setlist'), sq = d.querySelector('.flt-setq'), pk = d.querySelector('.flt-picked');
  const nameOf = c => setList.find(x => x[0] === c)?.[1] || c.toUpperCase();
  const drawPicked = () => { pk.innerHTML = [...picked].map(c => `<button type="button" class="chip flt-un" data-un="${esc(c)}">${esc(nameOf(c))} <b aria-hidden="true">×</b><span class="sr">remove</span></button>`).join(''); };
  const drawSets = () => {
    const t = key(sq.value);
    const hits = setList.filter(([c, n]) => !t || c.includes(t) || key(n).includes(t));
    const top = hits.filter(x => picked.has(x[0])), rest = hits.filter(x => !picked.has(x[0])).slice(0, t ? 80 : 40);
    box.innerHTML = [...top, ...rest].map(([c, n, y]) => `<label class="flt-set"><input type="checkbox" value="${esc(c)}" ${picked.has(c) ? 'checked' : ''}><span>${esc(n)}</span><small>${esc(c.toUpperCase())} · ${esc(y)}</small></label>`).join('')
      || `<p class="sub">${setList.length ? 'No sets match.' : 'Set list unavailable (offline?).'}</p>`;
  };
  box.addEventListener('change', e => { const c = e.target.value; e.target.checked ? picked.add(c) : picked.delete(c); drawPicked(); prev(); e.stopPropagation(); });
  pk.addEventListener('click', e => { const b = e.target.closest('[data-un]'); if (!b) return; picked.delete(b.dataset.un); drawPicked(); drawSets(); prev(); });
  sq.addEventListener('input', e => { e.stopPropagation(); drawSets(); });
  sq.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  drawPicked();
  sets().then(list => { setList = list; drawSets(); drawPicked(); });
  if (!d.open) d.showModal();
}
/* bind every filter button / clear link inside rootEl */
function bind(rootEl, ctx, onApply) {
  rootEl.querySelectorAll(`[data-flt="${ctx}"]`).forEach(b => b.onclick = () => open(ctx, onApply));
  rootEl.querySelectorAll(`[data-flt-clear="${ctx}"]`).forEach(b => b.onclick = () => { all[ctx] = blank(ctx); persist(); onApply?.(); });
}

window.MTGFilters = {button, summary, bind, open, query, local, owned, setOwned, active, keep, collect};
}
