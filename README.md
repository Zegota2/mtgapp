# Mijn MTG-collectie (PWA)

Webapp om je Magic: The Gathering collectie te beheren, met kaartgegevens en prijzen van Scryfall.
Geen build-stap: gewoon statische bestanden. Draai lokaal met `python -m http.server` en open http://localhost:8000.

- `index.html`, `style.css`, `app.js`: collectie, zoeken/toevoegen, prijzen, back-up.
- `decks.js`, `decks.css`: deckbouwer (aparte module).
- `sync.js`, `sync-config.js`: optioneel inloggen en synchroniseren tussen apparaten via Supabase. Instellen: zie `SUPABASE.md`.
- `sw.js`, `manifest.webmanifest`, `icons/`: installeerbaar op Android/pc, app-schil werkt offline.

Opslag: localStorage op het apparaat (`mtg.collection.v1`, `mtg.prices.v1`, `mtg.settings.v1`). Gebruik Exporteer/Importeer om over te zetten, of log in (zie `SUPABASE.md`): dan worden collectie, decks en instellingen gesynchroniseerd.
Kaartgegevens en plaatjes: Scryfall. Niet verbonden aan Wizards of the Coast.
