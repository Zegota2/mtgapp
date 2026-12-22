/* Eén loket voor alle verzoeken aan de Scryfall-API, gedeeld door alle onderdelen van de app.
   Scryfall (https://scryfall.com/docs/api/rate-limits) staat 2 verzoeken/s toe voor search, named, random en collection
   en 10/s voor de rest. Wie eroverheen gaat krijgt HTTP 429 en is 30 s geblokkeerd. De browser kan zo'n weigering ook
   als netwerkfout ('Failed to fetch') tonen, dus na een herhaalde netwerkfout wachten we net zo lang.
   scryFetch(url, opts, {patient, onWait}) geeft een Response. patient: wachten en opnieuw proberen (voor lange klussen);
   zonder patient volgt meteen een duidelijke fout, zodat zoeken niet minutenlang blijft hangen. */
'use strict';
{
const GAP = 110, GAP_SLOW = 550, PAUSE = 31000, TRIES = 5;
const SLOW = /\/cards\/(search|named|random|collection)\b/;
let nextAny = 0, nextSlow = 0, pausedUntil = 0;

const sleep = (ms, signal) => new Promise((ok, fail) => {
  const stop = () => { clearTimeout(t); fail(new DOMException('afgebroken', 'AbortError')); };
  if (signal?.aborted) return fail(new DOMException('afgebroken', 'AbortError'));
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); ok(); }, ms);
  signal?.addEventListener('abort', stop, {once: true});
});
const busy = () => new Error(`Scryfall vraagt even pauze, probeer het over ${Math.max(1, Math.ceil((pausedUntil - Date.now()) / 1000))} seconden opnieuw`);

/* Timers lopen achter als de pagina druk is (grote lijst tekenen); reken daarom vanaf het echte vertrek en het antwoord. */
const space = () => { nextSlow = Math.max(nextSlow, Date.now() + GAP_SLOW); };

async function turn(slow, patient, signal, onWait) {
  for (;;) {
    const pause = pausedUntil - Date.now();
    if (pause > 0) {
      if (!patient) throw busy();
      onWait?.('Scryfall vraagt even pauze, 30 seconden wachten…'); await sleep(pause, signal); continue;
    }
    const now = Date.now(), at = Math.max(now, nextAny, slow ? nextSlow : 0);
    nextAny = at + GAP; if (slow) nextSlow = at + GAP_SLOW;
    if (at > now) await sleep(at - now, signal);
    if (pausedUntil > Date.now()) continue;                    // pauze begonnen terwijl we in de rij stonden
    if (slow) space();
    return;
  }
}

window.scryFetch = async (url, opts = {}, {patient = false, onWait} = {}) => {
  const {signal} = opts, slow = SLOW.test(url), headers = {Accept: 'application/json', ...(opts.body ? {'Content-Type': 'application/json'} : {})};
  for (let attempt = 1; ; attempt++) {
    await turn(slow, patient, signal, onWait);
    const again = patient && attempt < TRIES;
    let res;
    try { res = await fetch(url, {...opts, headers}); }
    catch (e) {
      if (e.name === 'AbortError') throw e;
      if (!again) throw new Error('geen verbinding met Scryfall');
      if (attempt === 1) { onWait?.('Geen verbinding, opnieuw proberen…'); await sleep(3000, signal); }
      else pausedUntil = Date.now() + PAUSE;
      continue;
    }
    if (slow) space();
    if (res.status === 429) { pausedUntil = Date.now() + PAUSE; if (again) continue; throw busy(); }
    if (res.status >= 500 && again) { await sleep(2000 * attempt, signal); continue; }
    return res;
  }
};
}
