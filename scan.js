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
  // Deel buiten het beeld: alleen het zichtbare stuk tekenen, op de juiste plek (rest blijft wit).
  const cx0 = Math.max(0, sx), cy0 = Math.max(0, sy), cx1 = Math.min(sw, sx + w), cy1 = Math.min(sh, sy + h);
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  if (cx1 > cx0 && cy1 > cy0) g.drawImage(src, cx0, cy0, cx1 - cx0, cy1 - cy0, (cx0 - sx) * scale, (cy0 - sy) * scale, (cx1 - cx0) * scale, (cy1 - cy0) * scale);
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

/* ---------- kaart zoeken in het beeld (randdetectie) ----------
 * Zoekt rond het kader (met ruime marge) naar een rechthoek met kaartverhouding: de vier randen van de kaart
 * tegen de tafel. Zo hoeft de kaart niet precies in het kader te liggen: de stroken voor de tekstherkenning
 * worden uit de gevonden kaart gesneden. Geeft {x,y,w,h} in beeldpixels, of null als er niets duidelijks is.
 */
const DET_H = 320, CLIP = 48;
function detectCard(src, sw, sh, guide) {
  const mx = guide.w * 0.35, my = guide.h * 0.22;
  const ax = Math.max(0, guide.x - mx), ay = Math.max(0, guide.y - my);
  const aw = Math.min(sw, guide.x + guide.w + mx) - ax, ah = Math.min(sh, guide.y + guide.h + my) - ay;
  if (aw < 40 || ah < 40) return null;
  const s = DET_H / ah, W = Math.max(8, Math.round(aw * s)), H = DET_H;
  const cv = detectCard.cv ||= document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', {willReadFrequently: true});
  g.drawImage(src, ax, ay, aw, ah, 0, 0, W, H);
  const p = g.getImageData(0, 0, W, H).data, gray = new Uint8Array(W * H);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000;
  // Randsterkte per pixel, alleen in de eigen richting, afgekapt: een lange rechte rand wint van drukke plaatjes.
  const ex = new Uint8Array(W * H), ey = new Uint8Array(W * H), colP = new Float32Array(W), rowP = new Float32Array(H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    const gx = Math.abs(gray[i + 1 - W] + 2 * gray[i + 1] + gray[i + 1 + W] - gray[i - 1 - W] - 2 * gray[i - 1] - gray[i - 1 + W]) / 4;
    const gy = Math.abs(gray[i + W - 1] + 2 * gray[i + W] + gray[i + W + 1] - gray[i - W - 1] - 2 * gray[i - W] - gray[i - W + 1]) / 4;
    if (gx > gy * 1.2) { ex[i] = Math.min(CLIP, gx); colP[x] += ex[i]; }
    else if (gy > gx * 1.2) { ey[i] = Math.min(CLIP, gy); rowP[y] += ey[i]; }
  }
  // Kandidaten: de sterkste pieken in elke helft.
  const peaks = (prof, lo, hi) => {
    const out = [];
    for (let i = Math.max(2, Math.round(lo)); i < Math.min(prof.length - 2, hi); i++) {
      const v = prof[i - 1] + 2 * prof[i] + prof[i + 1];
      if (v >= prof[i - 2] + 2 * prof[i - 1] + prof[i] && v > prof[i] + 2 * prof[i + 1] + prof[i + 2]) out.push({i, v});
    }
    return out.sort((a, b) => b.v - a.v).slice(0, 6).map(o => o.i);
  };
  const Ls = peaks(colP, 0, W * 0.5), Rs = peaks(colP, W * 0.5, W), Ts = peaks(rowP, 0, H * 0.5), Bs = peaks(rowP, H * 0.5, H);
  // Hoeveel van een lijnstuk is echt rand? (0..1; per rij/kolom het beste binnen ±5 px, voor licht scheve kaarten)
  const vSup = (x, y0, y1) => { let t = 0; for (let y = y0; y < y1; y++) { let m = 0; for (let d = -5; d <= 5; d++) { const xx = x + d; if (xx > 0 && xx < W - 1 && ex[y * W + xx] > m) m = ex[y * W + xx]; } t += m; } return t / CLIP / Math.max(1, y1 - y0); };
  const hSup = (y, x0, x1) => { let t = 0; for (let x = x0; x < x1; x++) { let m = 0; for (let d = -5; d <= 5; d++) { const yy = y + d; if (yy > 0 && yy < H - 1 && ey[yy * W + x] > m) m = ey[yy * W + x]; } t += m; } return t / CLIP / Math.max(1, x1 - x0); };
  const minH = guide.h * s * 0.5;
  const all = [];
  for (const t of Ts) for (const b of Bs) {
    const h = b - t; if (h < minH) continue;
    for (const l of Ls) for (const r of Rs) {
      const w = r - l, dev = Math.abs(w / h / CARD_AR - 1);
      if (dev > 0.14) continue;
      const pad = 0.12;                                          // hoeken niet meetellen (afgerond)
      const sl = vSup(l, t + h * pad | 0, b - h * pad | 0), sr = vSup(r, t + h * pad | 0, b - h * pad | 0);
      const st = hSup(t, l + w * pad | 0, r - w * pad | 0), sb = hSup(b, l + w * pad | 0, r - w * pad | 0);
      const mn = Math.min(sl, sr, st, sb);
      if (mn < 0.22) continue;
      const score = (sl + sr + st + sb) / 4 * (1 - dev * 2) * (0.7 + 0.3 * h / H);     // voorkeur voor de buitenste rechthoek
      all.push({score, l, r, t, b, dev});
    }
  }
  let best = all.reduce((a, c) => !a || c.score > a.score ? c : a, null);
  if (!best || best.score < 0.32) return null;
  // Rand van de kaart en binnenkader liggen vlak bij elkaar en lijken op elkaar: neem de buitenste die er goed genoeg uitziet.
  for (const c of all) if (c.score >= best.score * 0.8 && c.l <= best.l && c.r >= best.r && c.t <= best.t && c.b >= best.b &&
    (c.r - c.l) * (c.b - c.t) > (best.r - best.l) * (best.b - best.t) && c.dev < 0.08 &&
    (c.r - c.l) < (best.r - best.l) * 1.15 && (c.b - c.t) < (best.b - best.t) * 1.15) best = c;
  let {l, r, t, b} = best;
  // Zwarte rand op een donkere tafel is onzichtbaar: dan is de binnenrand (het gekleurde kader) gevonden.
  // Herkenbaar aan een donkere, egale band er direct omheen en een lichtere band erbinnen: dan oprekken tot de kaartrand.
  const band = (out) => {
    const w = r - l, h = b - t, dx = Math.max(2, w * 0.045 | 0), dy = Math.max(2, h * 0.033 | 0);
    let n = 0, sum = 0, sq = 0;
    const add = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const v = gray[y * W + x]; n++; sum += v; sq += v * v; };
    for (let y = t + dy; y < b - dy; y += 2) for (let k = 2; k < dx; k++) { add(out ? l - k : l + k, y); add(out ? r + k : r - k, y); }
    for (let x = l + dx; x < r - dx; x += 2) for (let k = 2; k < dy; k++) { add(x, out ? t - k : t + k); add(x, out ? b + k : b - k); }
    const m = sum / Math.max(1, n); return {m, sd: Math.sqrt(Math.max(0, sq / Math.max(1, n) - m * m)), n};
  };
  const o = band(true), i = band(false), whiteBorder = i.m > 170 && i.sd < 15;
  const grown = o.n > 20 && o.m < 70 && o.sd < 28 && i.m > o.m + 30 && !whiteBorder;
  const box = {x: ax + l / s, y: ay + t / s, w: (r - l) / s, h: (b - t) / s, score: best.score, grown};
  return grown ? {...growFrame(box), raw: box} : box;
}
// Van binnenkader naar kaartrand (moderne kaarten: zijranden ~4,5%, boven ~3,3%, onder ~7,5% met de setregel erin).
function growFrame(b) {
  const w = b.w / 0.91, h = b.h / 0.892;
  return {...b, x: b.x - w * 0.045, y: b.y - h * 0.033, w, h};
}

// Als er geen kaart gevonden wordt: elke poging een iets ander stuk rond het kader proberen.
const VARIANTS = [[1, 0, 0], [0.9, 0, 0], [1, 0, -0.04], [1, 0, 0.04], [0.8, 0, 0], [1.08, 0, 0], [0.9, -0.05, 0], [0.9, 0.05, 0]];
function variantBox(g, k) {
  const [sc, dx, dy] = VARIANTS[k % VARIANTS.length], w = g.w * sc, h = g.h * sc;
  return {x: g.x + (g.w - w) / 2 + dx * g.w, y: g.y + (g.h - h) / 2 + dy * g.h, w, h};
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
      <div class="sc-det" hidden></div>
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
    msg(HINT);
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

// Omgekeerd: een vak in beeldpixels naar schermcoördinaten (voor de groene omlijning).
function showDet(b) {
  const d = el.querySelector('.sc-det'), f = el.querySelector('.sc-frame');
  f.classList.toggle('got', !!b);
  if (!b) { d.hidden = true; return; }
  const vw = video.videoWidth, vh = video.videoHeight, vr = video.getBoundingClientRect(), cr = el.querySelector('.sc-cam').getBoundingClientRect();
  const s = Math.max(vr.width / vw, vr.height / vh), ox = (vr.width - vw * s) / 2 + vr.left - cr.left, oy = (vr.height - vh * s) / 2 + vr.top - cr.top;
  Object.assign(d.style, {left: ox + b.x * s + 'px', top: oy + b.y * s + 'px', width: b.w * s + 'px', height: b.h * s + 'px'});
  d.hidden = false;
}

const HINT = 'Houd de kaart in beeld, plat en goed belicht. Hij hoeft niet precies in het kader.';
const TIPS = ['Kom iets dichterbij, zodat de kaart het kader ongeveer vult.',
  'Schittering? Kantel de kaart een klein beetje of zet de lamp uit/aan.',
  'Leg de kaart op een egale, lichte of donkere ondergrond.',
  'Houd de telefoon recht boven de kaart en even stil.'];
async function loop() {
  if (running) return; running = true;
  let k = 0, misses = 0, seen = 0;
  while (running) {
    if (paused || current || !video.videoWidth) { await sleep(250); continue; }
    try {
      await getWorker();
      const vw = video.videoWidth, vh = video.videoHeight, guide = frameBox();
      const det = detectCard(video, vw, vh, guide);
      seen = det ? seen + 1 : 0;
      showDet(det);
      // Kaart gevonden: daaruit lezen; om de paar keer (en altijd zonder kaart) een ander stuk rond het kader.
      // Bij twijfel ook de iets grotere kaart proberen (zwarte rand niet gezien, of witte rand).
      const phase = k % 3, useDet = det && (phase !== 2 || misses < 2);
      const box = !useDet ? variantBox(guide, k++) : phase === 1 && misses >= 1 ? det.raw || growFrame(det) : det;
      if (det && det.w < guide.w * 0.55) msg('Kaart gezien. Kom iets dichterbij.');
      else if (det) msg('Kaart gezien, lezen…');
      else if (misses >= 3) msg(TIPS[(misses >> 1) % TIPS.length]);
      else msg(HINT);
      const hit = await identify(video, vw, vh, box);
      if (!running || current) continue;
      if (hit && !rejected(hit.card.id)) {
        misses = 0;
        // Twijfelgeval: pas tonen als het volgende frame hetzelfde oplevert.
        if (hit.sure || last?.card.id === hit.card.id) { found(hit); last = null; showDet(null); }
        else { last = hit; msg(`Bijna: ${hit.card.name}? Even stil houden…`); }
      } else { last = null; misses++; if (useDet) k++; }
    } catch (e) {
      msg(navigator.onLine ? 'Er ging iets mis: ' + e.message : 'Geen internet: scannen heeft Scryfall nodig.');
      await sleep(2000);
    }
    await sleep(120);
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
function resume() { current = null; el.querySelector('.sc-res').hidden = true; msg(HINT); }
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
    // Eerst de kaart in de foto zoeken; lukt dat niet, dan een paar uitsneden rond het midden proberen.
    const det = detectCard(bmp, bmp.width, bmp.height, variantBox(box, 1));
    const boxes = [...(det ? [det] : []), box, variantBox(box, 1), variantBox(box, 4)];
    let hit = null;
    for (const b of boxes) if ((hit = await identify(bmp, bmp.width, bmp.height, b))) break;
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
window.mtgScan = {open, close, parseInfo: t => parseInfo(t, setCodes || new Set()), cleanName, identify, loadSets, similar, detectCard, variantBox};
}
