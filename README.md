# Mijn MTG-collectie (PWA)

Webapp om je Magic: The Gathering collectie te beheren, met kaartgegevens en prijzen van Scryfall.
Geen build-stap: gewoon statische bestanden. Draai lokaal met `python -m http.server` en open http://localhost:8000.

- `index.html`, `style.css`, `app.js`: collectie, zoeken/toevoegen, prijzen, back-up.
- `decks.js`, `decks.css`: deckbouwer (aparte module).
- `sync.js`, `sync-config.js`: optioneel inloggen en synchroniseren tussen apparaten via Supabase. Instellen: zie `SUPABASE.md`.
- `sw.js`, `manifest.webmanifest`, `icons/`: installeerbaar op Android/pc, app-schil werkt offline.

Opslag: localStorage op het apparaat (`mtg.collection.v1`, `mtg.prices.v1`, `mtg.settings.v1`). Gebruik Exporteer/Importeer om over te zetten, of log in (zie `SUPABASE.md`): dan worden collectie, decks en instellingen gesynchroniseerd.
- `scan.js`, `scan.css`: kaarten scannen met de camera. Tesseract.js (van jsDelivr, pas geladen bij eerste scan) leest setcode + nummer onderaan en de naam bovenaan; daarna opzoeken bij Scryfall. Voegt toe via `window.mtgCollection` uit `app.js`. Met `?scandebug` in de adresbalk zie je wat er gelezen wordt.
- `import.js`, `import.css`: collectie importeren uit CSV-exports (Decked Builder, Moxfield, Deckbox, ManaBox, Archidekt, Delver Lens, TCGplayer, Dragon Shield, MTGGoldfish, of elke CSV met kaartnaam). Herkent het formaat aan de kolomnamen, zoekt kaarten op bij Scryfall (Scryfall-ID, multiverse-ID, set+nummer, naam+set, en als laatste alleen naam) met max. 2 verzoeken per seconde, en voegt toe via `window.mtgCollection.addMany`.
- `filters.js`, `filters.css`: uitgebreid zoeken met filters (sets en types met meerdere keuzes, kleur, color identity, produces, type, rarity, mana value, power, toughness, wel/niet in collectie). Gebruikt in Toevoegen en in de deckbouwer; bouwt een Scryfall-zoekopdracht, het collectie-filter gebeurt in de browser. Filterinstellingen in `mtg.filters.v1`, setlijst gecachet in `mtg.sets.v1`.
- `sw.js`, `manifest.webmanifest`, `icons/`: installeerbaar op Android/pc, app-schil werkt offline.

Opslag: localStorage op het apparaat (`mtg.collection.v1`, `mtg.prices.v1`, `mtg.settings.v1`). Gebruik Exporteer/Importeer om over te zetten. Plaatjes-URL's worden niet opgeslagen maar afgeleid uit het Scryfall-ID, zodat ook een collectie van ruim 10.000 regels binnen de opslaglimiet van de browser (~5 MB) past.
Kaartgegevens en plaatjes: Scryfall. Niet verbonden aan Wizards of the Coast.
