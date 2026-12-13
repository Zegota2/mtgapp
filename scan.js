/* Kaarten scannen met de camera.
 * Werkwijze: camerabeeld -> tekstherkenning (Tesseract.js, in de browser) op twee stroken van de kaart:
 *   1. onderaan links: verzamelnummer + setcode (+ taal), bv. "0123 R / MH3 • EN"  -> geeft de exacte druk
 *   2. bovenaan: de kaartnaam -> terugval via Scryfall fuzzy zoeken (oude kaarten, slecht leesbare onderkant)
 * Toevoegen loopt via window.mtgCollection (app.js). Eigen opslag: alleen mtg.scan.sets.v1 (cache van setcodes).
 */
'use strict';
{
const API = 'https://api.scryfall.com';
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
const KEY_SETS = 'mtg.scan.sets.v1';
const CARD_AR = 63 / 88;                                       // breedte / hoogte van een kaart
// Stroken als fractie van de kaart (x0, y0, x1, y1), met wat speling voor scheef houden.
const R_NAME = [0.05, 0.025, 0.80, 0.11];
const R_INFO = [0.03, 0.895, 0.60, 0.985];
const CONF = {I:'1L', L:'I1', '1':'IL', O:'0DQ', '0':'OD', D:'O0', Q:'O0', S:'5', '5':'S', B:'8', '8':'B', Z:'2', '2':'Z', G:'6', '6':'G'};
const LANGS = {EN:'en', NL:'nl', DE:'de', FR:'fr', IT:'it', ES:'es', SP:'es', PT:'pt', JP:'ja', JA:'ja', KO:'ko', KR:'ko', RU:'ru', CS:'zhs', CT:'zht', PH:'ph'};
const FIN = {nonfoil:'Normaal', foil:'Foil', etched:'Etched'};

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const img = (c, size = 'normal') => c.image_uris?.[size] || c.card_faces?.[0]?.image_uris?.[size] || '';
const cur = () => { try { return JSON.parse(localStorage.getItem('mtg.settings.v1'))?.cur || 'eur'; } catch { return 'eur'; } };
function price(c, finish) {
  const k = cur(), p = c.prices || {};
  const v = finish === 'foil' ? p[k + '_foil'] : finish === 'etched' ? (p[k + '_etched'] ?? p[k + '_foil']) : p[k];
  return v == null ? 'geen prijs' : new Intl.NumberFormat('nl-NL', {style:'currency', currency:k.toUpperCase()}).format(+v);
}

/* ---------- Scryfall (rustig aan: max ~8 verzoeken per seconde) ---------- */
let lastCall = 0;
const lookups = new Map();                                     // zelfde vraag niet twee keer stellen
async function sf(path) {
  if (lookups.has(path)) return lookups.get(path);
  const p = (async () => {
    const wait = Math.max(0, lastCall + 125 - Date.now()); lastCall = Date.now() + wait;
    if (wait) await sleep(wait);
    const res = await fetch(API + path, {headers: {Accept: 'application/json'}});
    if (res.status === 404) return null;
    if (!res.ok) { lookups.delete(path); throw new Error('Scryfall ' + res.status); }
    return res.json();
  })();
  lookups.set(path, p);
  p.catch(() => lookups.delete(path));
  return p;
}
let setCodes = null;                                           // Set met alle bekende setcodes (hoofdletters)
async function loadSets() {
  if (setCodes) return setCodes;
  try {
    const c = JSON.parse(localStorage.getItem(KEY_SETS));
    if (c && Date.now() - c.at < 7 * 864e5) return setCodes = new Set(c.codes);
  } catch { /* opnieuw ophalen */ }
  try {
    const r = await sf('/sets');
    const codes = r.data.map(s => s.code.toUpperCase());
    localStorage.setItem(KEY_SETS, JSON.stringify({at: Date.now(), codes}));
    return setCodes = new Set(codes);
  } catch { return setCodes = new Set(); }                     // zonder lijst: dan alleen op naam
}

/* ---------- tekst uitlezen ---------- */
function norm(s) { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim(); }
function similar(a, b) {                                       // 0..1, 1 = gelijk (Levenshtein)
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  const m = a.length, n = b.length; let prev = Array.from({length: n + 1}, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const row = [i];
    for (let j = 1; j <= n; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[n] / Math.max(m, n);
}
const nameMatch = (c, txt) => Math.max(similar(c.name, txt), ...(c.card_faces || []).map(f => similar(f.name, txt)),
  c.printed_name ? similar(c.printed_name, txt) : 0);

// Kaartnaam: alleen letters en de tekens die in namen voorkomen; losse ruis aan de randen weg.
function cleanName(t) {
  const line = t.split('\n').map(l => l.trim()).sort((x, y) => y.replace(/[^A-Za-z]/g, '').length - x.replace(/[^A-Za-z]/g, '').length)[0] || '';
  let s = line.replace(/[^A-Za-zÀ-ÿ',\- ]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.split(' ').filter((w, i, a) => !((i === 0 || i === a.length - 1) && w.length < 2 && !/^[AIO]$/.test(w))).join(' ');
  return s.replace(/^[^A-Za-zÀ-ÿ]+|[^A-Za-zÀ-ÿ]+$/g, '');
}

// Onderkant: zoek setcodes (gecontroleerd tegen de lijst van Scryfall), verzamelnummers en taal.
function parseInfo(t, codes) {
  const up = t.toUpperCase().replace(/[|]/g, 'I');
  const sets = [], nums = [];
  let lang = null;
  // Setcode, ook als de tekstherkenning letters en cijfers verwart (MH3 gelezen als MHI enz.).
  const add = (code, exact) => { if (!sets.some(x => x.code === code)) sets.push({code, exact}); };
  const variants = w => {
    const out = [w];
    [...w].forEach((ch, i) => (CONF[ch] || '').split('').forEach(alt => {
      const v = w.slice(0, i) + alt + w.slice(i + 1); out.push(v);
      [...v].forEach((ch2, j) => j > i && (CONF[ch2] || '').split('').forEach(a2 => out.push(v.slice(0, j) + a2 + v.slice(j + 1))));
    }));
    return out;
  };
  const tryWord = (w, withLang) => {
    if (/^\d+$/.test(w)) return;
    variants(w).forEach((v, i) => { if (codes.has(v) && (withLang || i === 0)) add(v, i === 0); });
  };
  // "MH3 • EN" (de punt wordt vaak als *, +, -, e of « gelezen)
  for (const m of up.matchAll(/\b([A-Z0-9]{3,5})\s*[^A-Z0-9\n]{0,3}\s*(EN|NL|DE|FR|IT|ES|SP|PT|JP|JA|KO|KR|RU|CS|CT|PH)\b/g)) {
    tryWord(m[1], true); lang = lang || LANGS[m[2]];
  }
  for (const m of up.matchAll(/\b([A-Z0-9]{3,5})\b/g)) tryWord(m[1], false);
  // Nummers: "123/280", "0123", "R 0123", "U 0042". Cijfers die bij een setcode horen tellen niet.
  const addN = (n, score) => { n = n.replace(/^0+(?=\d)/, ''); if (+n > 0 && +n < 2000) { const f = nums.find(x => x.n === n); if (f) f.s += score; else nums.push({n, s: score}); } };
  for (const m of up.matchAll(/(?<![A-Z0-9])(\d{1,4})\s*\/\s*\d{1,4}/g)) addN(m[1], 3);
  for (const m of up.matchAll(/(?<![A-Z0-9])(0\d{2,3})(?![A-Z0-9\/])/g)) addN(m[1], 3);          // nieuwe stijl met voorloopnul
  for (const m of up.matchAll(/\b[CURMSLTP]\s+(\d{1,4})\b|\b(\d{1,4})\s+[CURMSLTP]\b/g)) addN(m[1] || m[2], 2);
  for (const m of up.matchAll(/(?<![A-Z0-9\/])(\d{1,4})(?![A-Z0-9\/])/g)) addN(m[1], 1);
  nums.sort((a, b) => b.s - a.s);
  sets.sort((x, y) => y.exact - x.exact);
  return {sets: sets.slice(0, 4), nums: nums.slice(0, 3).map(x => x.n), lang};
}

/* ---------- Tesseract ---------- */
let workerP = null;
function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => fail(new Error('laden mislukt')); document.head.append(s); });
}
function getWorker(onProgress) {
  if (!workerP) workerP = (async () => {
    if (!window.Tesseract) await loadScript(TESS);
    const w = await Tesseract.createWorker('eng', 1, {logger: m => m.status && onProgress?.(m)});
    await w.setParameters({preserve_interword_spaces: '1'});
    return w;
  })().catch(e => { workerP = null; throw e; });
  return workerP;
}

// Snijd een strook van de kaart uit het camerabeeld, maak hem grijs, contrastrijk en donkere tekst op licht.
function crop(src, sw, sh, box, region, targetW) {
  const [x0, y0, x1, y1] = region;
  const sx = box.x + x0 * box.w, sy = box.y + y0 * box.h, w = (x1 - x0) * box.w, h = (y1 - y0) * box.h;
  const scale = Math.min(6, Math.max(1, targetW / w));
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
  const g = cv.getContext('2d', {willReadFrequently: true});
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, Math.max(0, sx), Math.max(0, sy), Math.min(w, sw - sx), Math.min(h, sh - sy), 0, 0, cv.width, cv.height);
  const d = g.getImageData(0, 0, cv.width, cv.height), p = d.data, hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < p.length; i += 4) { const v = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000 | 0; p[i] = v; hist[v]++; sum += v; }
  const n = p.length / 4, inv = sum / n < 110;                 // donkere rand (meeste kaarten): omkeren
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.02) { hi = v; break; } }
  const span = Math.max(30, hi - lo);
  for (let i = 0; i < p.length; i += 4) {
    let v = Math.min(255, Math.max(0, (p[i] - lo) * 255 / span)); if (inv) v = 255 - v;
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  g.putImageData(d, 0, 0);
  if (debug) (window.__scanCrops ||= []).push(cv.toDataURL());
  return cv;
}
async function ocr(canvas, psm) {
  const w = await getWorker();
  await w.setParameters({tessedit_pageseg_mode: psm});
  const r = await w.recognize(canvas);
  return r.data.text || '';
}

/* ---------- herkennen: één frame -> kaart (of null) ---------- */
async function identify(src, sw, sh, box) {
  const codes = await loadSets();
  const infoTxt = await ocr(crop(src, sw, sh, box, R_INFO, 1600), '6');
  const info = parseInfo(infoTxt, codes);
  const nameTxt = cleanName(await ocr(crop(src, sw, sh, box, R_NAME, 1100), '7'));
  dbg(`naam: "${nameTxt}" · onder: ${infoTxt.replace(/\s+/g, ' ').trim()} → ${info.sets.map(x => x.code).join('/') || '?'} #${info.nums.join('/') || '?'} ${info.lang || ''}`);
  // 1. setcode + nummer: precies de goede druk. Altijd controleren met de naam als die leesbaar is.
  let tries = 0;
  const hasName = nameTxt.replace(/[^A-Za-z]/g, '').length >= 3;
  for (const set of info.sets) for (const num of info.nums) {
    if (++tries > 6) break;
    try {
      const c = await sf(`/cards/${set.code.toLowerCase()}/${encodeURIComponent(num)}`);
      if (!c) continue;
      let sim = hasName ? nameMatch(c, nameTxt) : 0;
      if (hasName && sim < 0.55 && info.lang && info.lang !== 'en') {     // anderstalige kaart: vergelijk met de gedrukte naam
        const loc = await sf(`/cards/${set.code.toLowerCase()}/${encodeURIComponent(num)}/${info.lang}`).catch(() => null);
        if (loc) sim = nameMatch(loc, nameTxt);
      }
      if (sim >= 0.55) return {card: c, lang: info.lang, sure: true, how: 'set'};
      // Naam onleesbaar: alleen als de setcode letterlijk zo gelezen is, en dan pas na een tweede gelijk frame.
      if (!hasName && set.exact) return {card: c, lang: info.lang, sure: false, how: 'set'};
    } catch (e) { if (!navigator.onLine) throw e; }
  }
  // 2. op naam (fuzzy), zo mogelijk binnen de gevonden set
  if (nameTxt.replace(/[^A-Za-z]/g, '').length >= 4) {
    for (const set of [...info.sets.slice(0, 2).map(x => x.code), null]) {
      const c = await sf('/cards/named?fuzzy=' + encodeURIComponent(nameTxt) + (set ? '&set=' + set.toLowerCase() : ''));
      if (!c) continue;
      const sim = nameMatch(c, nameTxt);
      if (sim < 0.5) continue;
      // Naam gevonden maar setcode onleesbaar: zoek de druk met het gelezen verzamelnummer.
      if (!set && info.nums.length) {
        const q = `!"${c.name}" (${info.nums.map(n => 'cn:' + n).join(' or ')}) game:paper`;
        const r = await sf('/cards/search?unique=prints&q=' + encodeURIComponent(q)).catch(() => null);
        const pick = r?.data?.length === 1 ? r.data[0] : r?.data?.find(x => info.sets.some(s => s.code === x.set.toUpperCase()));
        if (pick) return {card: pick, lang: info.lang, sure: sim >= 0.8, how: 'naam+nummer'};
      }
      return {card: c, lang: info.lang, sure: sim >= 0.8, how: set ? 'naam+set' : 'naam'};
    }
  }
  return null;
}

/* ---------- scherm ---------- */
let el, video, stream, track, running = false, paused = false, current = null, last = null, session = [];
let finish = 'nonfoil', debug = /[?&#]scandebug/.test(location.href);
function dbg(t) { if (debug && el) el.querySelector('.sc-dbg').textContent = t; }

function build() {
  el = document.createElement('div');
  el.className = 'scan'; el.hidden = true;
  el.innerHTML = `
    <div class="sc-cam">
      <video playsinline muted></video>
      <div class="sc-frame"><span class="sc-l sc-name">naam</span><span class="sc-l sc-info">set + nummer</span></div>
      <div class="sc-top">
        <button class="sc-ic" data-a="close" aria-label="Sluiten">✕</button>
        <span class="sc-count" hidden></span>
        <button class="sc-ic" data-a="torch" aria-label="Lamp" hidden>🔦</button>
      </div>
      <p class="sc-msg">Camera starten…</p>
      <p class="sc-dbg" ${debug ? '' : 'hidden'}></p>
    </div>
    <div class="sc-res" hidden>
      <img alt="">
      <div class="sc-info-box">
        <strong class="sc-nm"></strong>
        <span class="sc-st"></span>
        <span class="sc-pr"></span>
        <div class="sc-fin" role="group" aria-label="Afwerking"></div>
      </div>
      <div class="sc-btns">
        <button class="btn ghost" data-a="wrong">Niet goed</button>
        <button class="btn ghost" data-a="more">Andere druk…</button>
        <button class="btn" data-a="add">Toevoegen</button>
      </div>
    </div>
    <input type="file" accept="image/*" capture="environment" hidden>`;
  document.body.append(el);
  video = el.querySelector('video');
  el.addEventListener('click', ev => {
    const b = ev.target.closest('[data-a],[data-fin]'); if (!b) return;
    if (b.dataset.fin) { finish = b.dataset.fin; showResult(); return; }
    ({close, torch: toggleTorch, wrong: reject, more: details, add: addCurrent, photo: () => el.querySelector('input[type=file]').click()})[b.dataset.a]?.();
  });
  el.querySelector('input[type=file]').onchange = ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) fromPhoto(f); };
}
const msg = (t, html) => { const m = el.querySelector('.sc-msg'); if (html) m.innerHTML = t; else m.textContent = t; m.hidden = !t; };

async function open() {
  if (!el) build();
  el.hidden = false; document.body.classList.add('scanning');
  history.pushState({scan: 1}, '');                            // terugknop van Android sluit de scanner
  current = null; last = null; el.querySelector('.sc-res').hidden = true; updateCount();
  msg('Camera starten…');
  getWorker(m => { if (/load|init/i.test(m.status) && !running) msg('Tekstherkenning laden… (eenmalig, een paar MB)'); }).catch(() => {});
  loadSets();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('geen camera-toegang in deze browser');
    stream = await navigator.mediaDevices.getUserMedia({audio: false, video: {
      facingMode: {ideal: 'environment'}, width: {ideal: 1920}, height: {ideal: 1080}, advanced: [{focusMode: 'continuous'}]}});
    if (el.hidden) { stopCam(); return; }
    video.srcObject = stream; await video.play();
    track = stream.getVideoTracks()[0];
    el.querySelector('[data-a=torch]').hidden = !track.getCapabilities?.().torch;
    msg('Houd de kaart in het kader, plat en goed belicht.');
    loop();
  } catch (e) {
    msg(`Camera lukt niet (${esc(e.name === 'NotAllowedError' ? 'geen toestemming gegeven' : e.message || e.name)}).<br>
      <button class="btn" data-a="photo">Maak of kies een foto</button>`, true);
  }
}
function stopCam() { running = false; stream?.getTracks().forEach(t => t.stop()); stream = null; track = null; }
function close(fromPop) {
  if (!el || el.hidden) return;
  stopCam(); el.hidden = true; document.body.classList.remove('scanning');
  if (!fromPop && history.state?.scan) history.back();
}
addEventListener('popstate', () => close(true));
async function toggleTorch() {
  if (!track) return;
  const on = !track.getSettings().torch;
  try { await track.applyConstraints({advanced: [{torch: on}]}); el.querySelector('[data-a=torch]').classList.toggle('on', on); } catch { /* niet ondersteund */ }
}

// Waar ligt het kader in het camerabeeld? (video staat op object-fit: cover)
function frameBox() {
  const vw = video.videoWidth, vh = video.videoHeight, vr = video.getBoundingClientRect(), fr = el.querySelector('.sc-frame').getBoundingClientRect();
  const s = Math.max(vr.width / vw, vr.height / vh), ox = (vr.width - vw * s) / 2, oy = (vr.height - vh * s) / 2;
  return {x: (fr.left - vr.left - ox) / s, y: (fr.top - vr.top - oy) / s, w: fr.width / s, h: fr.height / s};
}

async function loop() {
  if (running) return; running = true;
  let busyMsg = false;
  while (running) {
    if (paused || current || !video.videoWidth) { await sleep(250); continue; }
    try {
      await getWorker();
      if (!busyMsg) { msg('Houd de kaart in het kader, plat en goed belicht.'); busyMsg = true; }
      const hit = await identify(video, video.videoWidth, video.videoHeight, frameBox());
      if (!running || current) continue;
      if (hit && !rejected(hit.card.id)) {
        // Twijfelgeval: pas tonen als het volgende frame hetzelfde oplevert.
        if (hit.sure || last?.card.id === hit.card.id) { found(hit); last = null; }
        else last = hit;
      } else last = null;
    } catch (e) {
      msg(navigator.onLine ? 'Er ging iets mis: ' + e.message : 'Geen internet: scannen heeft Scryfall nodig.');
      await sleep(2000);
    }
    await sleep(150);
  }
}
const rejectedIds = new Map();
const rejected = id => (rejectedIds.get(id) || 0) > Date.now();

function found(hit) {
  current = hit;
  const fins = hit.card.finishes?.length ? hit.card.finishes.filter(f => FIN[f]) : ['nonfoil'];
  finish = fins.includes('nonfoil') ? 'nonfoil' : fins[0];
  navigator.vibrate?.(60);
  showResult();
}
function showResult() {
  const c = current.card, r = el.querySelector('.sc-res');
  const fins = c.finishes?.length ? c.finishes.filter(f => FIN[f]) : ['nonfoil'];
  r.querySelector('img').src = img(c, 'normal'); r.querySelector('img').alt = c.name;
  r.querySelector('.sc-nm').textContent = c.name;
  r.querySelector('.sc-st').textContent = `${c.set_name} (${c.set.toUpperCase()}) #${c.collector_number}` + (current.lang && current.lang !== 'en' ? ` · taal: ${current.lang.toUpperCase()}` : '')
    + (current.how === 'naam' ? ' · druk geraden, check of hij klopt' : '');
  r.querySelector('.sc-pr').textContent = price(c, finish);
  r.querySelector('.sc-fin').innerHTML = fins.length > 1 ? fins.map(f => `<button type="button" data-fin="${f}" class="${f === finish ? 'on' : ''}">${FIN[f]}</button>`).join('') : '';
  r.hidden = false; msg('');
}
function resume() { current = null; el.querySelector('.sc-res').hidden = true; msg('Houd de kaart in het kader, plat en goed belicht.'); }
function reject() { if (current) rejectedIds.set(current.card.id, Date.now() + 6000); resume(); }
function addCurrent() {
  const c = current.card;
  const undo = window.mtgCollection.add(c, {qty: 1, finish, lang: current.lang || 'en'});
  session.push({name: c.name, undo}); updateCount();
  toastUndo(`${c.name} toegevoegd`);
  rejectedIds.set(c.id, Date.now() + 2500);                    // niet meteen dezelfde kaart nog eens
  resume();
}
function details() {
  const c = current.card, lang = current.lang;
  paused = true;
  window.mtgCollection.openAdd(c, {finish, lang: lang || 'en'}, ok => {
    paused = false;
    if (ok) { session.push({name: c.name, undo: null}); updateCount(); rejectedIds.set(c.id, Date.now() + 2500); }
    resume();
  });
}
function updateCount() {
  const s = el.querySelector('.sc-count'), n = session.length;
  s.hidden = !n; s.textContent = `${n} gescand`;
}
function toastUndo(text) {
  let t = el.querySelector('.sc-toast');
  if (!t) { t = document.createElement('div'); t.className = 'sc-toast'; el.querySelector('.sc-cam').append(t); }
  t.innerHTML = `<span>${esc(text)}</span><button type="button">Ongedaan</button>`;
  t.querySelector('button').onclick = () => {
    const s = session.pop(); s?.undo?.(); updateCount(); t.classList.remove('show');
  };
  t.classList.add('show'); clearTimeout(toastUndo.t); toastUndo.t = setTimeout(() => t.classList.remove('show'), 3500);
}

// Terugval zonder live camera: één foto herkennen. Hele foto = kaart (de gebruiker fotografeert de kaart).
async function fromPhoto(file) {
  msg('Foto lezen…');
  try {
    const bmp = await createImageBitmap(file);
    let box = {x: 0, y: 0, w: bmp.width, h: bmp.height};
    if (box.w / box.h > CARD_AR) { const w = box.h * CARD_AR; box = {x: (box.w - w) / 2, y: 0, w, h: box.h}; }
    else { const h = box.w / CARD_AR; box = {x: 0, y: (box.h - h) / 2, w: box.w, h}; }
    const hit = await identify(bmp, bmp.width, bmp.height, box);
    if (hit) found(hit);
    else msg('Kaart niet herkend. Fotografeer de kaart van dichtbij, recht van boven, zonder schittering.<br><button class="btn" data-a="photo">Nog een foto</button>', true);
  } catch (e) { msg('Foto lezen mislukt: ' + esc(e.message) + '<br><button class="btn" data-a="photo">Nog een foto</button>', true); }
}

/* ---------- knop op het Toevoegen-scherm ---------- */
function mountButton() {
  const view = $('#view-add'); if (!view || $('#scanOpen')) return;
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'scanOpen'; b.className = 'btn scan-open';
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><rect x="8.5" y="7" width="7" height="10" rx="1"/></svg>Scan een kaart met de camera';
  b.onclick = open;
  view.insertBefore(b, view.querySelector('.bulkrow') || view.firstChild);
}
mountButton();

// Voor testen: window.mtgScan.parseInfo(tekst) enz.
window.mtgScan = {open, close, parseInfo: t => parseInfo(t, setCodes || new Set()), cleanName, identify, loadSets, similar};
}
