# Mijn MTG-collectie (PWA)

Webapp om je Magic: The Gathering collectie te beheren, met kaartgegevens en prijzen van Scryfall.
Geen build-stap: gewoon statische bestanden. Draai lokaal met `python -m http.server` en open http://localhost:8000.

- `index.html`, `style.css`, `app.js`: collectie, zoeken/toevoegen, prijzen, back-up.
- `decks.js`, `decks.css`: deckbouwer (aparte module).
- `scan.js`, `scan.css`: kaarten scannen met de camera. Tesseract.js (van jsDelivr, pas geladen bij eerste scan) leest setcode + nummer onderaan en de naam bovenaan; daarna opzoeken bij Scryfall. Voegt toe via `window.mtgCollection` uit `app.js`. Met `?scandebug` in de adresbalk zie je wat er gelezen wordt.
- `filters.js`, `filters.css`: uitgebreid zoeken met filters (sets en types met meerdere keuzes, kleur, color identity, produces, type, rarity, mana value, power, toughness, wel/niet in collectie). Gebruikt in Toevoegen en in de deckbouwer; bouwt een Scryfall-zoekopdracht, het collectie-filter gebeurt in de browser. Filterinstellingen in `mtg.filters.v1`, setlijst gecachet in `mtg.sets.v1`.
- `sw.js`, `manifest.webmanifest`, `icons/`: installeerbaar op Android/pc, app-schil werkt offline.

Opslag: localStorage op het apparaat (`mtg.collection.v1`, `mtg.prices.v1`, `mtg.settings.v1`). Gebruik Exporteer/Importeer om over te zetten.
Kaartgegevens en plaatjes: Scryfall. Niet verbonden aan Wizards of the Coast.
