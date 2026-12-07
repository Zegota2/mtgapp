# Mijn MTG-collectie (PWA)

Webapp om je Magic: The Gathering collectie te beheren, met kaartgegevens en prijzen van Scryfall.
Geen build-stap: gewoon statische bestanden. Draai lokaal met `python -m http.server` en open http://localhost:8000.

- `index.html`, `style.css`, `app.js`: collectie, zoeken/toevoegen, prijzen, back-up.
- `decks.js`, `decks.css`: deckbouwer (aparte module).
- `scan.js`, `scan.css`: kaarten scannen met de camera. Tesseract.js (van jsDelivr, pas geladen bij eerste scan) leest setcode + nummer onderaan en de naam bovenaan; daarna opzoeken bij Scryfall. Voegt toe via `window.mtgCollection` uit `app.js`. Met `?scandebug` in de adresbalk zie je wat er gelezen wordt.
- `sw.js`, `manifest.webmanifest`, `icons/`: installeerbaar op Android/pc, app-schil werkt offline.

Opslag: localStorage op het apparaat (`mtg.collection.v1`, `mtg.prices.v1`, `mtg.settings.v1`). Gebruik Exporteer/Importeer om over te zetten.
Kaartgegevens en plaatjes: Scryfall. Niet verbonden aan Wizards of the Coast.
