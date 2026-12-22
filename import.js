/* Collectie importeren uit CSV-exports van andere apps (Decked Builder, Moxfield, Deckbox, ManaBox, Archidekt,
 * Delver Lens, TCGplayer, Dragon Shield, MTGGoldfish, deze app, of elke CSV met kaartnaam).
 * Eigen module: zoekt kaarten op bij Scryfall (/cards/collection, max 2 verzoeken per seconde) en voegt toe
 * via window.mtgCollection.addMany (app.js). Schrijft zelf niets in localStorage. */
'use strict';
{
const API = 'https://api.scryfall.com';
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const nf = n => new Intl.NumberFormat('nl-NL').format(n);
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const fold = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim();

/* ---------- CSV lezen ---------- */
function decode(buf) {
  let t = new TextDecoder('utf-8').decode(buf);
  if (t.includes('�')) t = new TextDecoder('windows-1252').decode(buf);   // oude Excel-exports
  return t.replace(/^﻿/, '');
}
function splitCsv(text, d) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"' && cell.trim() === '') { q = true; cell = ''; }
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
}

/* Kolomnamen (genormaliseerd) per veld, in volgorde van voorkeur. */
const ALIAS = {
  sid: ['scryfallid', 'scryfallcardid', 'scryfalluuid', 'scryfall'],
  mvid: ['mvid', 'multiverseid', 'multiverseids', 'multiverse', 'gathererid'],
  name: ['simplename', 'cardname', 'name', 'card', 'cardtitle', 'title', 'naam', 'kaart', 'kaartnaam'],
  setCode: ['setcode', 'editioncode', 'setid', 'expansioncode', 'setabbreviation', 'setabbr'],
  setName: ['setname', 'editionname', 'expansionname'],
  setAny: ['set', 'edition', 'expansion', 'sets', 'editie', 'uitbreiding'],
  cn: ['collectornumber', 'collectorsnumber', 'collectorno', 'cardnumber', 'number', 'cn', 'no', 'nr', 'nummer'],
  regQty: ['regqty', 'regularqty', 'nonfoilqty', 'normalqty', 'regularquantity', 'nonfoilquantity'],
  foilQty: ['foilqty', 'foilquantity', 'foilcount'],
  qty: ['quantity', 'count', 'qty', 'totalqty', 'quantityx', 'amount', 'copies', 'owned', 'have', 'totalquantity', 'aantal'],
  foil: ['foil', 'finish', 'printing', 'isfoil', 'foiled', 'foiling', 'finishes'],
  cond: ['condition', 'cond', 'cardcondition', 'conditie', 'staat'],
  lang: ['language', 'lang', 'cardlanguage', 'taal'],
};
function mapColumns(head, rows) {
  const h = head.map(norm), cols = {};
  for (const [f, names] of Object.entries(ALIAS)) for (const n of names) { const i = h.indexOf(n); if (i >= 0) { cols[f] = i; break; } }
  // Kolom "Set"/"Edition": setcode of setnaam? Kijk naar de waarden.
  if (cols.setAny != null) {
    const vals = rows.slice(0, 300).map(r => r[cols.setAny]).filter(Boolean);
    const codeLike = vals.filter(v => /^[A-Za-z0-9]{2,6}$/.test(v)).length;
    const isCode = vals.length && codeLike / vals.length >= .95;
    if (isCode && cols.setCode == null) cols.setCode = cols.setAny;
    else if (!isCode && cols.setName == null) cols.setName = cols.setAny;
  }
  delete cols.setAny;
  return cols;
}
function detectFormat(head) {
  const h = new Set(head.map(norm)), has = (...k) => k.every(x => h.has(x));
  if (has('regqty', 'foilqty')) return 'Decked Builder';
  if (h.has('manaboxid')) return 'ManaBox';
  if (h.has('foldername') || has('tradequantity', 'printing')) return 'Dragon Shield';
  if (has('tradelistcount') && (h.has('proxy') || h.has('alter') || h.has('lastmodified'))) return 'Moxfield';
  if (has('tradelistcount')) return 'Deckbox';
  if (h.has('quantityx') || h.has('delverlens')) return 'Delver Lens';
  if (h.has('editioncode') || has('finish', 'dateadded')) return 'Archidekt';
  if (h.has('productid') || h.has('simplename') || h.has('sku') || h.has('tcgplayerid')) return 'TCGplayer';
  if (has('setid', 'setname')) return 'MTGGoldfish';
  if (has('scryfallid', 'collectornumber') && (h.has('priceeur') || h.has('priceusd'))) return 'deze app';
  if (h.has('scryfallid')) return 'CSV met Scryfall-ID\'s';
  return 'CSV';
}

const COND_MAP = [[/^(m|mt|mint)$/, 'MT'], [/^(nm|nearmint|nearmintfoil|nmm|nmint)/, 'NM'], [/^(ex|excellent|ex\+)/, 'EX'],
  [/^(gd|good|vg|verygood)/, 'GD'], [/^(lp|lightlyplayed|lightplayed|slightlyplayed|sp)/, 'LP'],
  [/^(mp|moderatelyplayed|pl|played|hp|heavilyplayed)/, 'PL'], [/^(po|poor|dmg|damaged)/, 'PO']];
const cond = v => { const n = norm(v); if (!n) return null; for (const [re, c] of COND_MAP) if (re.test(n)) return c; return null; };
const LANGS = {english:'en', en:'en', german:'de', deutsch:'de', de:'de', french:'fr', francais:'fr', fr:'fr', italian:'it', italiano:'it', it:'it',
  spanish:'es', espanol:'es', es:'es', sp:'es', portuguese:'pt', portugues:'pt', pt:'pt', japanese:'ja', ja:'ja', jp:'ja', korean:'ko', ko:'ko', kr:'ko',
  russian:'ru', ru:'ru', chinesesimplified:'zhs', simplifiedchinese:'zhs', zhs:'zhs', cs:'zhs', zhcn:'zhs', chinese:'zhs',
  chinesetraditional:'zht', traditionalchinese:'zht', zht:'zht', ct:'zht', zhtw:'zht', dutch:'nl', nederlands:'nl', nl:'nl'};
const lang = v => LANGS[norm(fold(v))] || 'en';
function finishOf(v) {
  const n = norm(v);
  if (!n || /^(no|false|0|normal|nonfoil|regular|n|none)$/.test(n)) return 'nonfoil';
  if (n.includes('etched')) return 'etched';
  if (/foil|^(yes|true|1|y|x|f)$/.test(n)) return 'foil';
  return 'nonfoil';
}
const int = v => { const n = parseInt(String(v ?? '').replace(/[^\d-]/g, ''), 10); return Number.isFinite(n) ? n : null; };

/* Tekst -> {format, items, skipped}. Elk item is één regel per afwerking (normaal/foil). */
function parse(text) {
  text = text.replace(/^﻿/, '');
  let lines = text.split(/\r?\n/), delim = null;
  const sep = lines[0]?.match(/^"?sep=(.)"?\s*$/i);
  if (sep) { delim = sep[1]; text = lines.slice(1).join('\n'); lines = lines.slice(1); }
  if (!delim) {
    const first = lines.find(l => l.trim()) || '';
    const n = c => first.split(c).length - 1;
    delim = [',', ';', '\t', '|'].sort((a, b) => n(b) - n(a))[0];
  }
  const rows = splitCsv(text, delim);
  // Kopregel: eerste regel (van de eerste 10) met een herkenbare naam-, id- of multiverse-kolom.
  let hi = rows.slice(0, 10).findIndex(r => { const h = r.map(norm); return ['name', 'cardname', 'card', 'scryfallid', 'mvid', 'multiverseid', 'simplename', 'naam', 'kaart', 'kaartnaam'].some(k => h.includes(k)); });
  if (hi < 0) throw new Error('geen kolom met kaartnaam of Scryfall-ID gevonden');
  const head = rows[hi], body = rows.slice(hi + 1), cols = mapColumns(head, body);
  const get = (r, f) => cols[f] == null ? '' : (r[cols[f]] ?? '').trim();
  const items = []; let skipped = 0;
  body.forEach((r, i) => {
    const name = get(r, 'name').replace(/\s+/g, ' '), sid = get(r, 'sid').toLowerCase(), mvid = int(get(r, 'mvid'));
    if (!name && !/^[0-9a-f-]{36}$/.test(sid) && !mvid) { skipped++; return; }
    const base = {line: hi + i + 2, raw: r, name, sid: /^[0-9a-f-]{36}$/.test(sid) ? sid : '', mvid: mvid > 0 ? mvid : null,
      setCode: get(r, 'setCode').toLowerCase(), setName: get(r, 'setName'), cn: get(r, 'cn').replace(/^#/, ''),
      cond: cond(get(r, 'cond')), lang: lang(get(r, 'lang'))};
    if (cols.regQty != null || cols.foilQty != null) {
      const reg = int(get(r, 'regQty')) || 0, foil = int(get(r, 'foilQty')) || 0;
      let total = int(get(r, 'qty'));
      if (reg > 0) items.push({...base, qty: reg, finish: 'nonfoil'});
      if (foil > 0) items.push({...base, qty: foil, finish: 'foil'});
      if (!reg && !foil && total > 0) items.push({...base, qty: total, finish: 'nonfoil'});
      if (!reg && !foil && !(total > 0)) skipped++;
    } else {
      const q = cols.qty == null ? 1 : int(get(r, 'qty'));
      if (!(q > 0)) { skipped++; return; }
      items.push({...base, qty: q, finish: finishOf(get(r, 'foil'))});
    }
  });
  return {format: detectFormat(head), head, cols, items, skipped, delim};
}

/* ---------- Scryfall ---------- */
let last = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function sf(path, opts = {}, gap = 110, signal, onWait) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException('afgebroken', 'AbortError');
    const wait = Math.max(0, last + gap - Date.now()); last = Date.now() + wait;
    if (wait) await sleep(wait);
    let res;
    try {
      res = await fetch(API + path, {...opts, signal, headers: {'Accept': 'application/json', ...(opts.body ? {'Content-Type': 'application/json'} : {})}});
    } catch (e) {
      if (e.name === 'AbortError' || attempt >= 4) throw e;
      onWait?.('Geen verbinding, opnieuw proberen…'); await sleep(2000 * (attempt + 1)); continue;
    }
    if (res.status === 429) {                                 // te veel verzoeken: Scryfall blokkeert 30 s
      if (attempt >= 4) throw new Error('Scryfall vraagt om te wachten (HTTP 429)');
      onWait?.('Scryfall vraagt even pauze, 30 seconden wachten…'); await sleep(31000); last = Date.now(); continue;
    }
    if (res.status >= 500 && attempt < 4) { await sleep(2000 * (attempt + 1)); continue; }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(j.details || 'HTTP ' + res.status); e.status = res.status; throw e; }
    return j;
  }
}
const setKey = s => fold(s).replace(/\b(the|edition|set|core|magic)\b/g, '').replace(/[^a-z0-9]/g, '');
let setsMap = null;
async function loadSets(signal) {
  if (setsMap) return setsMap;
  const r = await sf('/sets', {}, 110, signal);
  const m = new Map();
  for (const s of r.data) { if (!m.has(norm(s.name))) m.set(norm(s.name), s.code); if (!m.has('k:' + setKey(s.name))) m.set('k:' + setKey(s.name), s.code); }
  return setsMap = m;
}
const codeForSetName = n => n && setsMap ? (setsMap.get(norm(n)) || setsMap.get('k:' + setKey(n)) || null) : null;

const nameVariants = n => { const f = fold(n); const parts = f.split(' // '); return [f, ...(parts.length > 1 ? parts : [])]; };
const cleanName = n => n.replace(/\s*\((?:[^()]*)\)\s*$/, '').replace(/\s*\[[^\]]*\]\s*$/, '').replace(/\s+-\s+(foil|etched|borderless|showcase|extended art).*$/i, '').trim();
const cardNames = c => [...new Set([c.name, c.flavor_name, c.printed_name, ...(c.card_faces || []).flatMap(f => [f.name, f.flavor_name])]
  .filter(Boolean).flatMap(nameVariants))];
const nameOk = (it, c) => !it.name || nameVariants(cleanName(it.name)).some(v => cardNames(c).includes(v)) || nameVariants(it.name).some(v => cardNames(c).includes(v));
const front = n => cleanName(n).split(' // ')[0].trim();

/* Opzoekstappen per item, van precies naar ruim. approx = druk is een gok. */
function strategies(it) {
  const s = [], code = it.setCode || codeForSetName(it.setName);
  if (it.sid) s.push({id: {id: it.sid}, key: 'id:' + it.sid});
  if (it.mvid) s.push({id: {multiverse_id: it.mvid}, key: 'mv:' + it.mvid, check: nameOk});
  if (code && it.cn) s.push({id: {set: code, collector_number: it.cn}, key: `sc:${code}|${it.cn.toLowerCase()}`, check: nameOk});
  if (code && it.name) s.push({id: {name: front(it.name), set: code}, key: `ns:${fold(front(it.name))}|${code}`});
  if (it.name) s.push({id: {name: front(it.name)}, key: 'n:' + fold(front(it.name)), approx: true});
  return s;
}
function keysOf(c) {
  const k = ['id:' + c.id, `sc:${c.set}|${c.collector_number.toLowerCase()}`];
  (c.multiverse_ids || []).forEach(m => k.push('mv:' + m));
  cardNames(c).forEach(n => { k.push(`ns:${n}|${c.set}`); k.push('n:' + n); });
  return k;
}
function pickFinish(c, want) {
  const f = c.finishes?.length ? c.finishes : ['nonfoil'];
  if (f.includes(want)) return want;
  if (want === 'etched' && f.includes('foil')) return 'foil';
  if (want !== 'nonfoil') return f.find(x => x !== 'nonfoil') || f[0];
  return f[0];
}
async function resolve(items, {signal, onProgress, onWait} = {}) {
  if (items.some(it => !it.setCode && it.setName)) { try { await loadSets(signal); } catch (e) { if (e.name === 'AbortError') throw e; } }
  const plan = items.map(it => ({it, steps: strategies(it), i: 0}));
  const total = items.length; let done = 0, requests = 0;
  const finish = p => { done++; };
  // Scryfall weigert een heel verzoek als één identifier ongeldig is (HTTP 400/422). Noemt de melding de plek, dan
  // gaat alleen die eruit; anders gaan alle regels uit dit verzoek door naar hun volgende opzoekstap (bv. naam + set).
  const lookup = async ids => {
    try { requests++; return (await sf('/cards/collection', {method: 'POST', body: JSON.stringify({identifiers: ids})}, 550, signal, onWait)).data || []; }
    catch (e) {
      if (!(e.status >= 400 && e.status < 500 && e.status !== 429)) throw e;
      const at = +(/index\D{0,3}(\d+)/i.exec(e.message)?.[1] ?? -1);
      if (ids.length > 1 && at >= 0 && at < ids.length) { rejected.push({id: ids[at], why: e.message}); return lookup(ids.filter((_, i) => i !== at)); }
      rejected.push({id: ids.length === 1 ? ids[0] : ids.length + ' zoekopdrachten', why: e.message}); return [];
    }
  };
  const rejected = [];
  plan.filter(p => !p.steps.length).forEach(p => { p.miss = true; finish(p); });
  for (let round = 0; ; round++) {
    const open = plan.filter(p => !p.card && !p.miss);
    if (!open.length) break;
    const byKey = new Map();
    for (const p of open) { const st = p.steps[p.i]; (byKey.get(st.key) || byKey.set(st.key, {st, ps: []}).get(st.key)).ps.push(p); }
    const groups = [...byKey.values()];
    for (let b = 0; b < groups.length; b += 75) {
      const batch = groups.slice(b, b + 75), want = new Map(batch.map(g => [g.st.key, g]));
      const data = await lookup(batch.map(g => g.st.id));
      for (const c of data) for (const k of keysOf(c)) {
        const g = want.get(k); if (!g) continue;
        for (const p of g.ps) if (!p.card && (!g.st.check || g.st.check(p.it, c))) { p.card = c; p.approx = !!g.st.approx; p.via = g.st.key.split(':')[0]; finish(p); }
      }
      for (const g of batch) for (const p of g.ps) if (!p.card) { p.i++; if (p.i >= p.steps.length) { p.miss = true; finish(p); } }
      onProgress?.(done, total, round, requests);
    }
  }
  if (rejected.length) console.warn('Scryfall weigerde deze zoekopdrachten:', rejected);
  // Gevonden druk heeft niet de afwerking uit het bestand (bv. normale kaart, maar een druk die alleen foil bestaat)?
  // Zoek dan een druk met die afwerking: zelfde set als die bekend is, anders de meest recente. Max. 150 opzoekingen.
  const fixes = new Map();
  for (const p of plan) if (p.card && pickFinish(p.card, p.it.finish) !== p.it.finish && p.it.name) {
    const code = p.it.setCode || codeForSetName(p.it.setName) || '';
    const k = `${fold(front(p.it.name))}|${code}|${p.it.finish}`;
    (fixes.get(k) || fixes.set(k, {name: front(p.it.name), code, fin: p.it.finish, ps: []}).get(k)).ps.push(p);
  }
  let fx = 0;
  for (const f of [...fixes.values()].slice(0, 150)) {
    onProgress?.(done, total, 'finish', requests, ++fx, Math.min(fixes.size, 150));
    const q = `!"${f.name.replace(/"/g, '')}" game:paper is:${f.fin}`;
    for (const extra of f.code ? [` e:${f.code}`, ''] : ['']) {
      try {
        requests++;
        const r = await sf('/cards/search?unique=prints&order=released&q=' + encodeURIComponent(q + extra), {}, 550, signal, onWait);
        const c = r.data?.find(x => (x.finishes || []).includes(f.fin));
        if (c) { f.ps.forEach(p => { p.card = c; p.refined = true; }); break; }
      } catch (e) { if (e.name === 'AbortError' || !(e.status >= 400 && e.status < 500)) throw e; }
    }
  }
  const out = plan.map(p => p.card ? {...p.it, card: p.card, finish: pickFinish(p.card, p.it.finish), finish0: p.it.finish, approx: p.approx, via: p.via, refined: !!p.refined} : {...p.it, card: null});
  out.rejected = rejected;
  return out;
}

/* ---------- scherm ---------- */
let dlg, parsed = null, results = null, ctrl = null, wake = null, fileName = '';
const settingsCur = () => { try { return JSON.parse(localStorage.getItem('mtg.settings.v1'))?.cur || 'eur'; } catch { return 'eur'; } };
const money = v => new Intl.NumberFormat('nl-NL', {style: 'currency', currency: settingsCur().toUpperCase()}).format(v);
function unitPrice(c, finish) {
  const cur = settingsCur(), p = c.prices || {};
  const k = cur + (finish === 'nonfoil' ? '' : finish === 'etched' && cur === 'usd' ? '_etched' : '_foil');
  const v = p[k] ?? (finish === 'etched' ? p[cur + '_foil'] : null);
  return v == null ? 0 : +v;
}
function build() {
  dlg = document.createElement('dialog');
  dlg.id = 'imp';
  dlg.innerHTML = `<form method="dialog" class="imp">
    <h3>Collectie importeren</h3>
    <p class="imp-err" id="impErr" role="alert" hidden></p>
    <div data-step="pick">
      <p class="hint">Kies een CSV-export uit je oude app of van een website. Herkend worden onder meer Decked Builder, Moxfield, Deckbox, ManaBox, Archidekt, Delver Lens, TCGplayer, Dragon Shield, MTGGoldfish en exports van deze app. Elke andere CSV met een kolom voor de kaartnaam werkt meestal ook.</p>
      <label class="imp-drop"><input type="file" id="impFile" accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"><span>Kies CSV-bestand</span></label>
    </div>
    <div data-step="check" hidden>
      <p id="impInfo"></p>
      <ul class="plist small" id="impSample"></ul>
      <p class="hint">De kaarten worden opgezocht bij Scryfall, de bron van plaatjes en prijzen. Dat gaat met twee verzoeken per seconde, dus een grote collectie duurt een paar minuten. Houd het scherm aan.</p>
    </div>
    <div data-step="busy" hidden>
      <p id="impBusy">Kaarten opzoeken…</p>
      <progress id="impBar" max="1" value="0"></progress>
      <p class="hint" id="impWait"></p>
    </div>
    <div data-step="done" hidden>
      <p id="impSum"></p>
      <details id="impMissBox"><summary id="impMissHead"></summary><ul class="plist small" id="impMiss"></ul>
        <div class="btnrow"><button type="button" class="btn ghost" id="impMissCopy">Kopieer als lijst</button><button type="button" class="btn ghost" id="impMissCsv">Download als CSV</button></div></details>
      <details id="impApproxBox"><summary id="impApproxHead"></summary><p class="hint">Voor deze regels stond er geen bruikbare set of nummer in het bestand, of die gaf geen resultaat. Ze zijn op naam gevonden; de druk kan dus anders zijn. Je kunt de druk later per kaart aanpassen.</p><ul class="plist small" id="impApprox"></ul></details>
      <fieldset class="imp-mode"><legend>Wat moet er met je huidige collectie gebeuren?</legend>
        <label class="row"><input type="radio" name="impMode" value="merge" checked> <span><b>Samenvoegen</b>, aantallen optellen bij wat er al staat</span></label>
        <label class="row"><input type="radio" name="impMode" value="replace"> <span><b>Vervangen</b>, huidige collectie eerst leegmaken</span></label>
      </fieldset>
      <p class="hint" id="impNow"></p>
      <label>Conditie als het bestand die niet noemt
        <select id="impCond"><option value="MT">Mint</option><option value="NM" selected>Near Mint</option><option value="EX">Excellent</option><option value="GD">Good</option><option value="LP">Light Played</option><option value="PL">Played</option><option value="PO">Poor</option></select>
      </label>
    </div>
    <div data-step="after" hidden>
      <p id="impAfterSum"></p>
      <details id="impAfterMissBox" open><summary id="impAfterMissHead"></summary>
        <ul class="plist small" id="impAfterList"></ul>
        <p class="hint">Met <b>Kopieer als lijst</b> kun je ze later toevoegen via <i>Lijst plakken</i>, na de namen of sets te verbeteren.</p>
        <div class="btnrow"><button type="button" class="btn ghost" id="impAfterCopy">Kopieer als lijst</button><button type="button" class="btn ghost" id="impAfterCsv">Download als CSV</button></div></details>
      <details id="impCheckBox" open><summary id="impCheckHead"></summary>
        <p class="hint">Bij deze kaarten kon de app de druk niet zeker bepalen. Tik op een kaart om hem te bekijken en zo nodig een andere druk of afwerking te kiezen.</p>
        <ul class="plist small imp-check" id="impCheckList"></ul></details>
      <p class="hint">Dit overzicht vind je later terug onder <i>Meer</i>.</p>
      <div class="btnrow"><button type="button" class="btn ghost" id="impUndo" hidden>Import ongedaan maken</button></div>
    </div>
    <div class="dlg-foot">
      <button type="button" class="btn ghost" id="impBack" hidden>Ander bestand</button>
      <span class="grow"></span>
      <button type="button" class="btn ghost" id="impClose">Sluiten</button>
      <button type="button" class="btn" id="impGo" hidden>Kaarten opzoeken</button>
      <button type="button" class="btn" id="impApply" hidden>Importeren</button>
    </div>
  </form>`;
  document.body.appendChild(dlg);
  $('#impFile', dlg).onchange = ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) readFile(f); };
  $('#impClose', dlg).onclick = () => { ctrl?.abort(); dlg.close(); };
  dlg.addEventListener('close', () => { ctrl?.abort(); releaseWake(); });
  $('#impBack', dlg).onclick = () => step('pick');
  $('#impGo', dlg).onclick = run;
  $('#impApply', dlg).onclick = apply;
  $('#impMissCopy', dlg).onclick = copyMissing;
  $('#impMissCsv', dlg).onclick = downloadMissing;
  $('#impAfterCopy', dlg).onclick = copyMissing;
  $('#impAfterCsv', dlg).onclick = downloadMissing;
  dlg.querySelectorAll('input[name=impMode]').forEach(r => r.onchange = drawNow);
}
function showError(msg) { const p = $('#impErr', dlg); p.textContent = msg; p.hidden = !msg; }
function step(s) {
  if (s !== 'pick' && s !== 'check') showError('');
  dlg.querySelectorAll('[data-step]').forEach(d => d.hidden = d.dataset.step !== s);
  $('#impBack', dlg).hidden = !(s === 'check' || s === 'done');
  $('#impGo', dlg).hidden = s !== 'check';
  $('#impApply', dlg).hidden = s !== 'done';
  $('#impClose', dlg).textContent = s === 'busy' ? 'Stoppen' : s === 'after' ? 'Klaar' : 'Sluiten';
}
async function readFile(file) {
  fileName = file.name; showError('');
  try {
    parsed = parse(decode(await file.arrayBuffer()));
    if (!parsed.items.length) throw new Error('geen kaarten gevonden in het bestand');
  } catch (e) { showError('Bestand lezen mislukt: ' + e.message); step('pick'); return; }
  const {items, format, skipped} = parsed;
  const cards = items.reduce((s, x) => s + x.qty, 0), foil = items.filter(x => x.finish !== 'nonfoil').reduce((s, x) => s + x.qty, 0);
  const rows = new Set(items.map(x => x.line)).size;
  const used = Object.keys(parsed.cols).filter(k => !['qty', 'foilQty'].includes(k));
  const lbl = {regQty: 'aantal normaal/foil', sid: 'Scryfall-ID', mvid: 'multiverse-ID', name: 'naam', setCode: 'setcode', setName: 'setnaam', cn: 'nummer', foil: 'foil', cond: 'conditie', lang: 'taal'};
  $('#impInfo', dlg).innerHTML = `<b>${esc(fileName)}</b><br>Formaat: <b>${esc(format)}</b>. ${nf(rows)} regels, ${nf(cards)} kaarten` +
    (foil ? ` (waarvan ${nf(foil)} foil)` : '') + '.' + (skipped ? ` ${nf(skipped)} lege regels of regels met aantal 0 overgeslagen.` : '') +
    `<br><span class="sub">Gebruikt: ${esc(used.map(k => lbl[k]).filter(Boolean).join(', '))}.</span>`;
  $('#impSample', dlg).innerHTML = items.slice(0, 5).map(x => `<li><span>${x.qty}× ${esc(x.name || x.sid || 'mv ' + x.mvid)}${x.finish !== 'nonfoil' ? ' <span class="d">foil</span>' : ''}</span><span class="d">${esc(x.setCode.toUpperCase() || x.setName)}${x.cn ? ' #' + esc(x.cn) : ''}</span></li>`).join('') +
    (items.length > 5 ? '<li class="d">…</li>' : '');
  step('check');
}
async function grabWake() { try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; } }
function releaseWake() { try { wake?.release(); } catch {} wake = null; }
async function run() {
  step('busy'); ctrl = new AbortController(); await grabWake();
  const bar = $('#impBar', dlg), busy = $('#impBusy', dlg), waitEl = $('#impWait', dlg);
  bar.max = parsed.items.length; bar.value = 0; waitEl.textContent = '';
  const t0 = Date.now();
  busy.textContent = `Kaarten opzoeken bij Scryfall… 0 van ${nf(parsed.items.length)}`;
  try {
    results = await resolve(parsed.items, {signal: ctrl.signal,
      onWait: m => waitEl.textContent = m,
      onProgress: (done, total, round, req, fx, fxTotal) => {
        if (round === 'finish') { bar.max = fxTotal; bar.value = fx; busy.textContent = `Juiste afwerking (normaal/foil) zoeken… ${nf(fx)} van ${nf(fxTotal)}`; return; }
        bar.value = done; waitEl.textContent = '';
        const left = done > 50 ? Math.round((Date.now() - t0) / done * (total - done) / 1000) : null;
        busy.textContent = `Kaarten opzoeken bij Scryfall… ${nf(done)} van ${nf(total)}` + (left > 5 ? `, nog ongeveer ${left > 90 ? Math.ceil(left / 60) + ' min' : left + ' s'}` : '');
      }});
  } catch (e) {
    releaseWake();
    if (e.name === 'AbortError') return;
    showError('Opzoeken mislukt: ' + e.message + '. Probeer het opnieuw; wat al gevonden was moet dan opnieuw opgezocht worden.'); step('check'); return;
  }
  releaseWake(); drawDone();
}
function drawDone() {
  const ok = results.filter(x => x.card), miss = results.filter(x => !x.card), approx = ok.filter(x => x.approx);
  const n = ok.reduce((s, x) => s + x.qty, 0), value = ok.reduce((s, x) => s + unitPrice(x.card, x.finish) * x.qty, 0);
  $('#impSum', dlg).innerHTML = `<b>${nf(n)} kaarten gevonden</b>, waarde ${esc(money(value))}.` +
    (miss.length ? `<br>${nf(miss.length)} regels niet gevonden; die worden overgeslagen.` : '<br>Alles is gevonden.') +
    (results.rejected?.length ? `<br><span class="sub">Scryfall weigerde ${nf(results.rejected.length)} keer een zoekopdracht; die kaarten zijn daarna op naam en set geprobeerd. Melding: ${esc(results.rejected[0].why)} (${esc(JSON.stringify(results.rejected[0].id))})</span>` : '');
  missing = {head: parsed.head, rows: miss};
  $('#impMissBox', dlg).hidden = !miss.length;
  $('#impMissHead', dlg).textContent = `Niet gevonden (${nf(miss.length)})`;
  $('#impMiss', dlg).innerHTML = miss.slice(0, 500).map(x => `<li class="miss"><span>${x.qty}× ${esc(x.name || x.sid || 'mv ' + x.mvid)}</span><span class="d">${esc(x.setCode.toUpperCase() || x.setName)} · regel ${x.line}</span></li>`).join('');
  $('#impApproxBox', dlg).hidden = !approx.length;
  $('#impApproxHead', dlg).textContent = `Op naam gevonden, druk onzeker (${nf(approx.length)})`;
  $('#impApprox', dlg).innerHTML = approx.slice(0, 500).map(x => `<li><span>${x.qty}× ${esc(x.card.name)}</span><span class="d">bestand: ${esc(x.setCode.toUpperCase() || x.setName || '?')} → ${esc(x.card.set.toUpperCase())} #${esc(x.card.collector_number)}</span></li>`).join('');
  $('#impApply', dlg).textContent = `${nf(n)} kaarten importeren`; $('#impApply', dlg).disabled = !ok.length;
  drawNow(); step('done');
}
function drawNow() {
  const c = window.mtgCollection?.count?.() || {cards: 0, rows: 0};
  const rep = $('input[name=impMode]:checked', dlg).value === 'replace';
  $('#impNow', dlg).textContent = !c.rows ? 'Je collectie is nu leeg.' : rep
    ? `Let op: je huidige ${nf(c.cards)} kaarten worden vervangen. Direct na het importeren kun je dit nog ongedaan maken.`
    : `Je hebt nu ${nf(c.cards)} kaarten; dezelfde druk, afwerking, conditie en taal worden bij elkaar opgeteld.`;
}
/* Overzicht van wat niet gelukt is: na het importeren, en later terug te zien via Meer. */
const KEY_LAST = 'mtg.import.last.v1';
let missing = {head: [], rows: []};
const loadReport = () => { try { return JSON.parse(localStorage.getItem(KEY_LAST)); } catch { return null; } };
function saveReport(r) { try { localStorage.setItem(KEY_LAST, JSON.stringify(r)); } catch { try { localStorage.setItem(KEY_LAST, JSON.stringify({...r, miss: r.miss.slice(0, 300).map(x => ({...x, raw: undefined})), check: (r.check || []).slice(0, 500)})); } catch {} } }
const REASON = {n: 'alleen op naam gevonden', ns: 'op naam in deze set gevonden, kan een andere versie zijn', fin: 'afwerking uit het bestand bestaat niet bij deze druk', ref: 'andere druk gekozen vanwege foil/normaal'};
function drawAfter(r, undo) {
  missing = {head: r.head, rows: r.miss};
  const check = r.check || [];
  const when = new Date(r.at).toLocaleString('nl-NL', {dateStyle: 'medium', timeStyle: 'short'});
  $('#impAfterSum', dlg).innerHTML = `<b>${nf(r.imported)} kaarten geïmporteerd</b> uit ${esc(r.file)} (${esc(when)}).<br>` +
    (r.miss.length ? `${nf(r.miss.length)} regels zijn niet gelukt en niet toegevoegd.` : 'Alle regels zijn gelukt.') +
    (check.length ? ` ${nf(check.length)} kaarten om na te kijken.` : ' Er zijn geen kaarten om na te kijken.');
  $('#impAfterMissBox', dlg).hidden = !r.miss.length;
  $('#impAfterMissHead', dlg).textContent = `Niet gelukt (${nf(r.miss.length)})`;
  $('#impAfterList', dlg).innerHTML = r.miss.map(x => `<li class="miss"><span>${x.qty}× ${esc(x.name || 'mv ' + (x.mvid || '?'))}${x.finish !== 'nonfoil' ? ' (foil)' : ''}</span><span class="d">${esc((x.setCode || '').toUpperCase() || x.setName || '')}${x.cn ? ' #' + esc(x.cn) : ''} · regel ${x.line}</span></li>`).join('');
  $('#impCheckBox', dlg).hidden = !check.length;
  $('#impCheckHead', dlg).textContent = `Nakijken (${nf(check.length)})`;
  $('#impCheckList', dlg).innerHTML = check.map((x, i) => `<li><button type="button" data-i="${i}">
      <span><b>${x.qty}× ${esc(x.cardName)}</b>${x.checked ? ' <span class="ok">✓ bekeken</span>' : ''}<br>
        <span class="d">Bestand: ${esc((x.setCode || '').toUpperCase() || x.setName || 'geen set')}${x.cn ? ' #' + esc(x.cn) : ''}${x.want !== 'nonfoil' ? ' · foil' : ''}</span><br>
        <span class="d">Nu: ${esc(x.set.toUpperCase())} #${esc(x.found)} · ${x.finish === 'nonfoil' ? 'normaal' : esc(x.finish)}</span><br>
        <span class="why">${esc(REASON[x.why] || '')}</span></span><span class="d">›</span></button></li>`).join('');
  $('#impCheckList', dlg).onclick = ev => {
    const b = ev.target.closest('button[data-i]'); if (!b) return;
    const x = check[+b.dataset.i];
    const ok = window.mtgCollection.edit?.({sid: x.sid, finish: x.finish, cond: x.cond, lang: x.lang}, (changed, e) => {
      x.checked = true; if (changed && e) Object.assign(x, {sid: e.sid, set: e.set, found: e.cn, finish: e.finish, cond: e.cond, lang: e.lang});
      saveReport(r); drawAfter(r, $('#impUndo', dlg).hidden ? null : undo);
    });
    if (!ok) toast('Deze kaart staat niet meer zo in je collectie (al aangepast of verwijderd).');
  };
  const u = $('#impUndo', dlg); u.hidden = !undo;
  u.onclick = () => { undo(); u.hidden = true; $('#impAfterSum', dlg).insertAdjacentHTML('beforeend', '<br><b>De import is ongedaan gemaakt.</b>'); };
  step('after');
}
function openReport() {
  const r = loadReport(); if (!r) return;
  if (!dlg) build();
  if (!dlg.open) dlg.showModal();
  showError(''); drawAfter(r, null);
}
function apply() {
  const cond = $('#impCond', dlg).value, replace = $('input[name=impMode]:checked', dlg).value === 'replace';
  const list = results.filter(x => x.card).map(x => ({card: x.card, qty: x.qty, finish: x.finish, cond: x.cond || cond, lang: x.lang || 'en'}));
  let undo;
  try { undo = window.mtgCollection.addMany(list, {replace}); }
  catch (e) { showError(e.message); return; }
  const n = list.reduce((s, x) => s + x.qty, 0);
  const miss = results.filter(x => !x.card).map(({qty, name, setCode, setName, cn, finish, line, mvid, raw}) => ({qty, name, setCode, setName, cn, finish, line, mvid, raw}));
  const check = results.filter(x => x.card && (x.approx || x.via === 'ns' || x.refined || x.finish !== x.finish0)).map(x => ({
    qty: x.qty, cardName: x.card.name, setCode: x.setCode, setName: x.setName, cn: x.cn, want: x.finish0, line: x.line,
    sid: x.card.id, set: x.card.set, found: x.card.collector_number, finish: x.finish, cond: x.cond || cond, lang: x.lang || 'en',
    why: x.approx ? 'n' : x.finish !== x.finish0 ? 'fin' : x.refined ? 'ref' : 'ns'}))
    .sort((a, b) => 'n fin ref ns'.indexOf(a.why) - 'n fin ref ns'.indexOf(b.why) || a.line - b.line).slice(0, 1000);
  const r = {at: Date.now(), file: fileName, imported: n, head: parsed.head, miss, check};
  saveReport(r); addButtons();
  window.mtgCollection.show();
  drawAfter(r, undo);
}
const missText = () => missing.rows.map(x => `${x.qty} ${x.name}${x.setCode ? ` (${x.setCode.toUpperCase()})${x.cn ? ' ' + x.cn : ''}` : ''}${x.finish !== 'nonfoil' ? ' *F*' : ''}`).join('\n');
async function copyMissing() { try { await navigator.clipboard.writeText(missText()); toast('Lijst gekopieerd. Plak hem later via Lijst plakken.'); } catch { toast('Kopiëren lukte niet'); } }
function downloadMissing() {
  const cell = v => /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const lines = new Set(), out = [missing.head.map(cell).join(',')];
  missing.rows.filter(x => x.raw).forEach(x => { if (!lines.has(x.line)) { lines.add(x.line); out.push(x.raw.map(cell).join(',')); } });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([out.join('\n')], {type: 'text/csv'})); a.download = 'niet-gevonden.csv';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function toast(msg) { const t = $('#toast'); if (!t) return; t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3200); }
function undoToast(msg, undo) {
  const t = $('#toast'); t.innerHTML = `${esc(msg)} · <u style="pointer-events:auto;cursor:pointer">Ongedaan maken</u>`;
  t.classList.add('show'); clearTimeout(toast.t);
  t.querySelector('u').onclick = () => { undo(); t.classList.remove('show'); };
  toast.t = setTimeout(() => t.classList.remove('show'), 10000);
}
function open(file) {
  if (!dlg) build();
  parsed = results = null; step('pick'); showError('');
  if (!dlg.open) dlg.showModal();
  if (file) readFile(file);
}

/* Knoppen: in Collectie naast "Lijst plakken", en in Meer > Back-up. */
function addButtons() {
  const row = $('#view-collection .bulkrow');
  if (row && !$('#openImport')) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost'; b.id = 'openImport'; b.textContent = 'Collectie importeren';
    b.onclick = () => open(); row.appendChild(b);
  }
  const box = $('#exportJson')?.closest('.card-box');
  if (box) {
    let p = $('#impHint');
    if (!p) { p = document.createElement('p'); p.className = 'hint'; p.id = 'impHint'; box.appendChild(p); }
    const r = loadReport();
    p.innerHTML = 'Overstappen van een andere app? <a href="#" id="impLink">Importeer een CSV-export</a> van bijvoorbeeld Decked Builder, Moxfield, Deckbox, ManaBox of Archidekt.' +
      (r ? `<br>Laatste import: ${nf(r.imported)} kaarten${r.miss?.length ? `, ${nf(r.miss.length)} niet gelukt` : ''}${r.check?.length ? `, ${nf(r.check.length)} om na te kijken` : ''}. <a href="#" id="impReport">Bekijk overzicht</a>` : '');
    $('#impLink').onclick = ev => { ev.preventDefault(); open(); };
    if (r) $('#impReport').onclick = ev => { ev.preventDefault(); openReport(); };
  }
}
addButtons();
window.mtgImport = {open, parse, resolve, detectFormat, _setsMap: m => setsMap = m};
}
