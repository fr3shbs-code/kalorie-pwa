# GOOGLE_DRIVE_SETUP.md — Konfiguracja Google Drive (Zero Backendu) i Instalacja na iPhone 14 Plus

Aplikacja działa **w 100% po stronie klienta (Client-Side PWA)** — Twoje dane trafiają bezpośrednio z telefonu na Twój prywatny Google Drive (folder `/PersonalEcosystem/`), bez żadnego zewnętrznego serwera i bez płatnej weryfikacji Google.

---

## Krok 1: Utwórz projekt w Google Cloud Console

1. Otwórz [Google Cloud Console](https://console.cloud.google.com/?utm_source=antigravity) i zaloguj się na swoje prywatne konto Google (to samo, na którym masz 1 TB Google Drive).
2. Na górnym pasku kliknij selektor projektów → **New Project** (Nowy projekt).
3. Nazwij go np. `PersonalEcosystem` i kliknij **Create**.
4. Upewnij się, że nowy projekt jest wybrany na górnym pasku.

---

## Krok 2: Włącz Google Drive API

1. W menu bocznym przejdź do **APIs & Services → Library** (Biblioteka).
2. Wyszukaj **Google Drive API**.
3. Kliknij **Enable** (Włącz).

---

## Krok 3: Skonfiguruj ekran zgody OAuth w trybie testowym (prywatnie, bez weryfikacji)

1. Przejdź do **APIs & Services → OAuth consent screen** (lub **Google Auth Platform → Branding / Audience**).
2. Wybierz typ użytkowników **External** (Zewnętrzni) i kliknij **Create**.
3. Wypełnij minimalne pola:
   - **App name**: `PersonalEcosystem` (lub `Licznik Kalorii`)
   - **User support email**: Twój prywatny adres Gmail
   - **Developer contact email**: Twój prywatny adres Gmail
4. W sekcji **Scopes** (Zakresy) dodaj dokładnie jeden zakres:
   - `https://www.googleapis.com/auth/drive.file` *(najbezpieczniejszy — daje dostęp tylko do plików utworzonych przez tę aplikację w `/PersonalEcosystem/`)*.
5. W sekcji **Audience / Test users** (Użytkownicy testowi):
   - **Pozostaw aplikację w trybie `Testing` (NIE publikuj jej!)**.
   - Kliknij **+ Add users** i dodaj **swój prywatny adres Gmail**.
   - Dzięki trybowi `Testing` aplikacja działa natychmiast, za darmo, bez przechodzenia weryfikacji Google, a zalogować możesz się wyłącznie Ty.

---

## Krok 4: Wygeneruj OAuth `Client ID`

1. Przejdź do **APIs & Services → Credentials** (Dane logowania) → **+ Create Credentials → OAuth client ID**.
2. Wybierz **Application type**: **Web application** (Aplikacja internetowa).
3. Nazwij go np. `Kalorie PWA (iPhone)`.
4. W polu **Authorized JavaScript origins** dodaj adresy, pod którymi będziesz otwierać aplikację:
   - Do testów lokalnych: `http://localhost:5173` oraz `http://localhost:4173`
   - Do codziennego używania na iPhonie (HTTPS — np. GitHub Pages, Cloudflare Pages, Netlify lub własny hosting statyczny): `https://twoja-domena.pages.dev` *(bez ukośnika na końcu!)*.
   - **Authorized redirect URIs** pozostaw puste (Google Identity Services Token Client używa przepływu popup/JS bez redirect URI).
5. Kliknij **Create** i skopiuj wygenerowany **Client ID** (ma postać `1234567890-abcdefg.apps.googleusercontent.com`).
   - *Uwaga*: **Client Secret NIE jest potrzebny** i nigdy nie powinien być wpisywany w kodzie frontendowym.

---

## Krok 5: Wepnij `Client ID` do aplikacji

Masz dwie wygodne opcje:

### Opcja A — bezpośrednio w aplikacji (na telefonie)
1. Otwórz aplikację → kliknij ikonę koła zębatego (prawy górny róg).
2. Wklej swój `Client ID` w pole **Google OAuth Client ID (Web)** i kliknij **Zapisz**.
3. Kliknij **Połącz z Google Drive** → wybierz swoje konto Gmail → na ekranie trybu testowego kliknij **Kontynuuj** (Continue).
4. Aplikacja automatycznie utworzy strukturę `/PersonalEcosystem/` na Twoim Google Drive i rozpocznie synchronizację.

### Opcja B — zaszycie w buildzie (`.env.local`)
Przed zbudowaniem (`npm run build`) utwórz plik `.env.local` w katalogu głównym projektu:

```bash
VITE_GOOGLE_CLIENT_ID=1234567890-abcdefg.apps.googleusercontent.com
```

---

## Krok 6: Uruchomienie i instalacja na iPhone 14 Plus (PWA)

1. Zbuduj statyczny pakiet produkcyjny:
   ```bash
   npm install
   npm run build
   ```
2. Wdróż zawartość katalogu `dist/` na dowolny darmowy hosting statyczny HTTPS (np. Cloudflare Pages, GitHub Pages, Vercel lub Netlify) — **HTTPS jest wymagany przez iOS Safari do działania kamery (skaner EAN), Service Workera oraz logowania Google**.
   - Upewnij się, że katalog `dist/catalog/` (299 shardów + manifest) oraz `dist/wasm/zxing_reader.wasm` zostały wgrane razem z `dist/index.html`.
3. Otwórz swój adres HTTPS w przeglądarce **Safari** na iPhone 14 Plus.
4. Kliknij przycisk **Udostępnij** (ikona kwadratu ze strzałką w górę na dole Safari) → **Do ekranu początkowego** (*Add to Home Screen*) → **Dodaj**.
5. Od teraz uruchamiaj aplikację z ikony na ekranie głównym — działa na pełnym ekranie OLED z obsługą Safe Area, skanerem EAN offline oraz automatyczną synchronizacją z Google Drive.

---

## Bezpieczeństwo tokenów
- Token dostępowy OAuth żyje **wyłącznie w pamięci RAM przeglądarki** (nigdy nie trafia do `localStorage`, `sessionStorage`, IndexedDB ani ciasteczek).
- Po wygaśnięciu tokenu (domyślnie ok. 1 h) wszystkie nowe wpisy nadal zapisują się bezpiecznie offline w IndexedDB w kolejce `sync_outbox` — jedno tapnięcie **Połącz z Google Drive** synchronizuje zaległe wpisy bez utraty danych.
