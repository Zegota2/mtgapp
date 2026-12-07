# Inloggen en synchroniseren instellen (Supabase)

De app werkt ook zonder dit. Met een (gratis) Supabase-project kun je inloggen, en staan je collectie en decks
op je telefoon en pc gelijk. Iedereen die inlogt ziet alleen zijn eigen gegevens.

## 1. Project aanmaken (5 minuten)
1. Ga naar https://supabase.com, klik **Start your project** en log in (bijvoorbeeld met je GitHub-account).
2. Klik **New project**. Naam: `mtgapp`. Kies een databasewachtwoord (bewaar het ergens, je hebt het verder niet nodig).
   Regio: **Central EU (Frankfurt)** of **West EU**. Plan: **Free**. Klik **Create new project** en wacht even.

## 2. Tabel aanmaken
Open links **SQL Editor**, plak onderstaande tekst en klik **Run**. Je moet "Success" zien.

```sql
create table if not exists public.user_data (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  key text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.user_data enable row level security;
create policy "eigen rijen lezen"     on public.user_data for select using (auth.uid() = user_id);
create policy "eigen rijen toevoegen" on public.user_data for insert with check (auth.uid() = user_id);
create policy "eigen rijen wijzigen"  on public.user_data for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "eigen rijen wissen"    on public.user_data for delete using (auth.uid() = user_id);
create or replace function public.user_data_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger user_data_touch before insert or update on public.user_data
  for each row execute function public.user_data_touch();
```

## 3. Adres van de app doorgeven
Ga naar **Authentication > URL Configuration**:
- **Site URL**: `https://zegota2.github.io/mtgapp/`
- **Redirect URLs**: voeg `https://zegota2.github.io/mtgapp/` toe (en eventueel `http://localhost:8000/` om lokaal te testen).

Klik **Save**. Inloggen met een link per e-mail werkt nu al.

## 4. Sleutels in de app zetten
Ga naar **Project Settings > API Keys** (of **Data API**) en kopieer:
- de **Project URL** (zoiets als `https://abcdefgh.supabase.co`)
- de **publishable** of **anon public** sleutel (de geheime *service_role* / *secret* sleutel NOOIT gebruiken)

Zet ze in `sync-config.js` bij `url` en `anonKey`. Deze twee mogen openbaar zijn: de regels uit stap 2 zorgen
dat niemand bij andermans gegevens kan.

## 5. (Optioneel) Inloggen met Google
1. Ga naar https://console.cloud.google.com, maak een project, open **APIs & Services > OAuth consent screen**
   en vul de app-naam en je e-mail in (type **External**), en publiceer.
2. **Credentials > Create credentials > OAuth client ID**, type **Web application**.
   Bij **Authorized redirect URIs**: de callback-URL die Supabase toont onder
   **Authentication > Sign In / Providers > Google** (iets als `https://abcdefgh.supabase.co/auth/v1/callback`).
3. Kopieer Client ID en Client secret naar die Google-pagina in Supabase, zet Google **aan** en sla op.
4. Zet in `sync-config.js` `google: true`.

## Goed om te weten
- Het gratis pakket geeft 500 MB; een collectie van 10.000 kaarten is ongeveer 1 MB.
- Een gratis project wordt gepauzeerd na een week zonder gebruik. In het Supabase-dashboard klik je dan op **Restore**.
- Gratis e-mail van Supabase is beperkt tot een paar inloglinks per uur. Je blijft daarna ingelogd, dus dat is meestal genoeg.
