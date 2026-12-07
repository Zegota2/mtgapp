/* Inloggen en synchroniseren tussen apparaten via Supabase. Eigen bestand, laadt vóór app.js.
   Werkt zonder login gewoon niet mee: dan blijft alles in localStorage op dit apparaat.

   Hoe het werkt
   - Gesynchroniseerd: mtg.collection.v1, mtg.decks.v1, mtg.settings.v1 (prijzen en kaartcache niet: die haalt elk apparaat zelf).
   - Elke sleutel is één rij in tabel user_data (user_id, key, value jsonb, updated_at); RLS: alleen je eigen rijen.
   - Lokale wijzigingen worden opgevangen door localStorage.setItem te omwikkelen, en na 1,5 s verstuurd.
   - Bij openen/terugkeren naar de app wordt opgehaald; is er iets nieuws van een ander apparaat, dan
     wordt localStorage bijgewerkt en de pagina herladen (app.js en decks.js lezen alleen bij het starten).
   - Bij een conflict wint de laatste wijziging. Bij de eerste login met gegevens op beide plekken kiest de gebruiker. */
(() => {
'use strict';
const KEYS = ['mtg.collection.v1', 'mtg.decks.v1', 'mtg.settings.v1'];
const META = 'mtg.sync.v1', FLASH = 'mtg.sync.flash';
const LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js';
const cfg = window.MTG_SYNC || {};
const configured = !!(cfg.url && cfg.anonKey);
const LS = window.localStorage;
const rawSet = Storage.prototype.setItem;

const getMeta = () => { try { return JSON.parse(LS.getItem(META)) || {}; } catch { return {}; } };
const setMeta = m => rawSet.call(LS, META, JSON.stringify(m));
const readKey = k => { try { return JSON.parse(LS.getItem(k)); } catch { return null; } };
const writeKey = k => v => rawSet.call(LS, k, JSON.stringify(v));

let sb = null, user = null, state = configured ? 'loading' : 'off', msg = '', pending = null, busy = false, timer = 0;

/* ---------- lokale wijzigingen opvangen ---------- */
Storage.prototype.setItem = function (k, v) {
  rawSet.call(this, k, v);
  if (this === LS && KEYS.includes(k)) {
    const m = getMeta();
    if (!m.user || !user || m.user !== user.id) return;
    (m.dirty ||= {})[k] = Date.now(); setMeta(m);
    schedulePush();
  }
};
function schedulePush(ms = 1500) { clearTimeout(timer); timer = setTimeout(() => sync(), ms); }

/* ---------- terugkomst van de inloglink (#access_token=...) vóór app.js de hash als tabblad leest ---------- */
let authHash = null;
if (/(^#|&)(access_token|error_description|error)=/.test(location.hash)) {
  authHash = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search + '#settings');
}

/* ---------- helpers ---------- */
const same = (a, b) => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => same(a[k], b[k]));
};
const hasData = (k, v) => v != null && (k === 'mtg.collection.v1' ? Array.isArray(v) && v.length > 0
  : k === 'mtg.decks.v1' ? !!v.decks?.length : false);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const errText = e => !navigator.onLine ? 'Geen internet: wijzigingen worden later verstuurd.' : 'Fout bij synchroniseren: ' + (e?.message || e);

function toast(t) {
  const el = document.getElementById('toast'); if (!el) return;
  el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 3000);
}
function reloadWith(text) { try { sessionStorage.setItem(FLASH, text); } catch {} location.reload(); }

/* Samenvoegen bij eerste login: niets gaat verloren. */
function merge(k, local, remote) {
  if (k === 'mtg.collection.v1') {
    const out = (remote || []).map(e => ({...e}));
    const cardKey = e => [e.sid, e.finish, e.cond, e.lang].join('|');
    for (const e of local || []) {
      const hit = out.find(x => x.id === e.id) || out.find(x => cardKey(x) === cardKey(e));
      if (hit) hit.qty = Math.max(hit.qty || 1, e.qty || 1); else out.push({...e});
    }
    return out;
  }
  if (k === 'mtg.decks.v1') {
    const decks = (remote?.decks || []).map(d => d);
    for (const d of local?.decks || []) {
      const i = decks.findIndex(x => x.id === d.id);
      if (i < 0) decks.push(d);
      else if ((d.updated || d.created || 0) > (decks[i].updated || decks[i].created || 0)) decks[i] = d;
    }
    return {...(local || {}), ...(remote || {}), decks};
  }
  return remote ?? local;   // instellingen: die van het account
}

/* ---------- Supabase ---------- */
async function pull() {
  const {data, error} = await sb.from('user_data').select('key,value,updated_at');
  if (error) throw error;
  return Object.fromEntries(data.map(r => [r.key, r]));
}
async function push(keys) {
  const start = Date.now();
  const rows = keys.map(k => ({user_id: user.id, key: k, value: readKey(k)})).filter(r => r.value != null);
  if (!rows.length) return;
  const {data, error} = await sb.from('user_data').upsert(rows, {onConflict: 'user_id,key'}).select('key,updated_at');
  if (error) throw error;
  const m = getMeta(); m.synced ||= {}; m.dirty ||= {};
  for (const r of data) { m.synced[r.key] = r.updated_at; if ((m.dirty[r.key] || 0) <= start) delete m.dirty[r.key]; }
  setMeta(m);
}

async function sync() {
  if (!sb || !user || busy) return;
  if (!navigator.onLine) { state = 'in'; msg = errText(); render(); return; }
  busy = true; msg = 'Bezig met synchroniseren…'; render();
  try {
    const m = getMeta();
    const remote = await pull();
    if (m.user !== user.id) { await firstLogin(remote); return; }
    m.synced ||= {}; m.dirty ||= {};
    const toPush = [], applied = [];
    for (const k of KEYS) {
      const r = remote[k], dirty = m.dirty[k];
      if (r && r.updated_at !== m.synced[k]) {                         // nieuw van een ander apparaat
        if (dirty && dirty > Date.parse(r.updated_at)) { toPush.push(k); continue; }
        if (!same(readKey(k), r.value)) { writeKey(k)(r.value); applied.push(k); }
        m.synced[k] = r.updated_at; delete m.dirty[k];
      } else if (dirty || (!r && LS.getItem(k) != null)) toPush.push(k);
    }
    setMeta(m);
    if (toPush.length) await push(toPush);
    if (applied.length) { reloadWith('Bijgewerkt met wijzigingen van een ander apparaat'); return; }
    msg = 'Alles is gesynchroniseerd.';
  } catch (e) { msg = errText(e); console.warn('[sync]', e); }
  finally { busy = false; render(); }
  if (Object.keys(getMeta().dirty || {}).length && navigator.onLine && !/^Fout/.test(msg)) schedulePush();
}

async function firstLogin(remote) {
  const remoteHas = KEYS.some(k => hasData(k, remote[k]?.value));
  const localHas = KEYS.some(k => hasData(k, readKey(k)));
  if (remoteHas && localHas) { pending = remote; msg = ''; return; }   // gebruiker kiest (zie render)
  await adopt(remoteHas ? 'account' : 'device', remote);
}

/* Kies hoe de gegevens van dit apparaat en het account samenkomen. */
async function adopt(how, remote) {
  const m = {user: user.id, synced: {}, dirty: {}};
  let changed = false;
  for (const k of KEYS) {
    const local = readKey(k), r = remote[k]?.value;
    const v = how === 'device' ? (local ?? r) : how === 'account' ? (r ?? local) : merge(k, local, r);
    if (v != null && !same(v, local)) { writeKey(k)(v); changed = true; }
    if (v != null && !(remote[k] && same(v, r))) m.dirty[k] = Date.now();
    else if (remote[k]) m.synced[k] = remote[k].updated_at;
  }
  setMeta(m); pending = null;
  const keys = Object.keys(m.dirty);
  if (keys.length) await push(keys);
  if (changed) { reloadWith('Je collectie en decks zijn gekoppeld aan je account'); return; }
  msg = keys.length ? 'Je collectie en decks staan nu in je account.' : 'Alles is gesynchroniseerd.';
}

function onUser(u) {
  const was = user?.id; user = u || null;
  state = user ? 'in' : 'out';
  if (!user) pending = null;
  render();
  if (user && user.id !== was) sync();
}

async function start() {
  try {
    await new Promise((ok, fail) => {
      if (window.supabase?.createClient) return ok();
      const s = document.createElement('script'); s.src = LIB; s.onload = ok; s.onerror = () => fail(new Error('kon de inlogcode niet laden'));
      document.head.appendChild(s);
    });
    sb = window.supabase.createClient(cfg.url, cfg.anonKey, {auth: {
      flowType: 'implicit', detectSessionInUrl: false, persistSession: true, autoRefreshToken: true, storageKey: 'mtg.auth'}});
    if (authHash?.get('access_token')) {
      const {error} = await sb.auth.setSession({access_token: authHash.get('access_token'), refresh_token: authHash.get('refresh_token')});
      if (error) msg = 'Inloggen mislukt: ' + error.message;
    } else if (authHash) msg = 'Inloggen mislukt: ' + (authHash.get('error_description') || authHash.get('error'));
    const {data} = await sb.auth.getSession();
    onUser(data.session?.user);
    sb.auth.onAuthStateChange((ev, session) => setTimeout(() => onUser(session?.user), 0));
  } catch (e) { state = 'error'; msg = navigator.onLine ? 'Synchroniseren is niet beschikbaar: ' + e.message : 'Geen internet: inloggen kan nu niet.'; render(); }
}

/* ---------- acties ---------- */
async function loginEmail(email) {
  msg = 'Bezig…'; render();
  const {error} = await sb.auth.signInWithOtp({email, options: {emailRedirectTo: location.origin + location.pathname}});
  state = error ? 'out' : 'sent';
  msg = error ? 'Versturen mislukt: ' + error.message : `We hebben een inloglink gestuurd naar ${email}. Open die mail op dit apparaat en tik op de link.`;
  render();
}
async function loginGoogle() {
  const {error} = await sb.auth.signInWithOAuth({provider: 'google', options: {redirectTo: location.origin + location.pathname}});
  if (error) { msg = 'Inloggen met Google mislukt: ' + error.message; render(); }
}
async function logout() {
  if (Object.keys(getMeta().dirty || {}).length) { try { await sync(); } catch {} }
  await sb.auth.signOut({scope: 'local'});   // alleen dit apparaat
  setMeta({}); msg = 'Uitgelogd. Je collectie blijft op dit apparaat staan.'; onUser(null);
}

/* ---------- weergave in het tabblad Meer ---------- */
let box = null;
function render() {
  if (!box) return;
  const head = '<h2>Account en synchroniseren</h2>';
  const note = msg ? `<p class="hint sync-msg">${esc(msg)}</p>` : '';
  if (state === 'off') {
    box.innerHTML = head + '<p class="hint">Inloggen is nog niet ingesteld. Je collectie en decks staan alleen op dit apparaat; gebruik Back-up om ze over te zetten.</p>';
  } else if (state === 'loading') {
    box.innerHTML = head + '<p class="hint">Laden…</p>';
  } else if (state === 'error') {
    box.innerHTML = head + note + '<div class="btnrow"><button class="btn ghost" data-a="retry">Opnieuw proberen</button></div>';
  } else if (state === 'out' || state === 'sent') {
    box.innerHTML = head + '<p class="hint">Log in om je collectie en decks op je telefoon en pc gelijk te houden. Zonder account werkt de app gewoon op dit apparaat.</p>'
      + (cfg.google ? '<div class="btnrow"><button class="btn" data-a="google">Inloggen met Google</button></div><p class="hint sync-or">of met een inloglink per e-mail</p>' : '')
      + `<form class="sync-mail" data-a="mail"><input type="email" required autocomplete="email" placeholder="jouw@email.nl" aria-label="E-mailadres">`
      + `<button class="btn${cfg.google ? ' ghost' : ''}" type="submit">Stuur inloglink</button></form>` + note;
  } else if (pending) {
    box.innerHTML = head + `<p class="hint">Ingelogd als <strong>${esc(user.email)}</strong>. Er staan al kaarten of decks in je account én op dit apparaat. Wat wil je doen?</p>
      <div class="sync-choice">
        <button class="btn" data-a="merge">Samenvoegen</button><p class="hint">Alles van beide plekken bewaren (aanbevolen).</p>
        <button class="btn ghost" data-a="account">Account gebruiken</button><p class="hint">Dit apparaat neemt de collectie uit je account over.</p>
        <button class="btn ghost" data-a="device">Dit apparaat gebruiken</button><p class="hint">Je account krijgt de collectie van dit apparaat.</p>
      </div>`;
  } else {
    box.innerHTML = head + `<p class="hint">Ingelogd als <strong>${esc(user.email || user.user_metadata?.full_name)}</strong>.</p>` + note
      + '<div class="btnrow"><button class="btn ghost" data-a="sync">Nu synchroniseren</button><button class="btn ghost" data-a="logout">Uitloggen</button></div>';
  }
  box.querySelectorAll('button').forEach(b => b.disabled = busy && !!b.dataset.a);
}

function mount() {
  const view = document.getElementById('view-settings'); if (!view) return;
  const st = document.createElement('style');
  st.textContent = `.sync-mail{display:flex;gap:8px;flex-wrap:wrap}.sync-mail input{flex:1;min-width:200px}
    .sync-or{margin:10px 0 8px}.sync-msg{margin-top:12px}.sync-choice{display:grid;gap:4px}.sync-choice .btn{justify-self:start}
    .sync-choice .hint{margin:0 0 10px}`;
  document.head.appendChild(st);
  box = document.createElement('div'); box.className = 'card-box'; box.id = 'syncBox';
  view.prepend(box);
  box.addEventListener('click', async ev => {
    const a = ev.target.closest('button[data-a]')?.dataset.a; if (!a) return;
    try {
      if (a === 'google') await loginGoogle();
      else if (a === 'sync') await sync();
      else if (a === 'logout') await logout();
      else if (a === 'retry') { state = 'loading'; msg = ''; render(); await start(); }
      else if (['merge', 'account', 'device'].includes(a) && pending) {
        busy = true; render();
        try { await adopt(a, pending); } finally { busy = false; render(); }
      }
    } catch (e) { msg = errText(e); render(); }
  });
  box.addEventListener('submit', ev => {
    ev.preventDefault(); const email = ev.target.querySelector('input').value.trim();
    if (email) loginEmail(email).catch(e => { msg = errText(e); render(); });
  });
  render();
  let flash = null; try { flash = sessionStorage.getItem(FLASH); sessionStorage.removeItem(FLASH); } catch {}
  if (flash) setTimeout(() => toast(flash), 300);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
if (configured) {
  start();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync();
    else if (Object.keys(getMeta().dirty || {}).length) { clearTimeout(timer); sync(); }
  });
  addEventListener('online', () => sync());
}
window.mtgSync = {sync: () => sync(), state: () => ({state, user: user?.email, msg, meta: getMeta()})};
})();
