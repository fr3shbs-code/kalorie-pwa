# Project: Prywatny Licznik Kalorii, Makro i Mikroskładników (iPhone 14 Plus First PWA + Google Drive Backend)

> **Status**: Phase 1 Architecture & Plan Complete — Proceeding to Phase 2 Hard Execution Gate (Real ETL & Sharded Database Verification BEFORE any UI).
> **Authoritative Requirements**: `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`
> **Survey Evidence**:
> - Environment & Architecture: `/home/antigravity/.agents/teamwork/explorer_survey_1/handoff.md`
> - Nutrition ETL Sources & Culinary Physics: `/home/antigravity/.agents/teamwork/spec_miner_survey_2/handoff.md`
> - Requirements, Ecosystem & GIS/iPhone PWA Specs: `/home/antigravity/.agents/teamwork/spec_miner_survey_3/handoff.md`

---

## Hard Execution Gates (Non-Negotiable)
1. **Phase 2 ETL Before UI**: Milestone **M1** (real Python ETL pipeline generating and verifying a large sharded Polish retail + USDA nutrition catalog under `public/catalog/`) MUST pass full verification and Forensic Audit (`CLEAN`) **before** any frontend UI code (`M4`) is written.
2. **Zero Monolithic `database.json`**: No single monolithic catalog JSON file may ever be generated or loaded into browser RAM. All catalog data uses the 4-layer sharded architecture (`<= 350 KB` uncompressed per shard, on-demand IndexedDB + `<= 15 MB` JS LRU cache).
3. **Zero Custom Backend Server**: 100% Client-Side PWA communicating directly with Google Drive via Google Identity Services (GIS) + Google Drive REST API v3 using the user's private `Client ID`.
4. **Chronological Purity**: Strictly NO meal categories (`Śniadanie`, `Drugie śniadanie`, `Obiad`, `Podwieczorek`, `Kolacja`) anywhere in UI labels, grouping headers, or required data schemas.
5. **In-Memory OAuth Tokens Only**: OAuth access tokens (`cachedAccessToken`, `tokenExpiryTime` with 5-min buffer) live strictly in memory — NEVER persisted to `localStorage`, `sessionStorage`, IndexedDB, or cookies.

---

## Architecture

### System Overview (Pure Client-Side Offline-First PWA)
- **Build & Runtime Stack**:
  - Vite `^8.4.6` + React `^19.3.1` + TypeScript (`^5.8` or verified `^7.1.2`) + Tailwind CSS `^4.3.5` (`@tailwindcss/vite`) + Zustand `^5.1.1` + Zod `^4.6.7` + Lucide React `^1.96.0`.
  - PWA / Offline: `vite-plugin-pwa@^2.0.0` (Workbox 7) precaching **App Shell + `public/wasm/zxing_reader.wasm` + `public/catalog/catalog-manifest.json` ONLY** (never precaching all catalog shards into CacheStorage; `NetworkOnly` for GIS/Drive endpoints).
  - Local Persistence: IndexedDB (`CalorieTrackerDB`, v1) via `idb@^8.0.4` with explicit LRU eviction (`<= 80 MB` IDB shard cache; `<= 15 MB` in-memory JS heap LRU).
  - Barcode Scanning (iOS Safari compatible): `barcode-detector@^3.2.6` (`zxing-wasm@3.1.9`) with locally bundled `/wasm/zxing_reader.wasm` (100% offline), `<video playsInline muted autoPlay>` over `getUserMedia`, manual EAN numeric fallback, Polish variable-weight `20–29` prefix detection, and rate-limited (`15 req/min`) OpenFoodFacts API v2 live fallback.
  - Cloud Storage & Ecosystem: Google Identity Services (`https://accounts.google.com/gsi/client`, `https://www.googleapis.com/auth/drive.file`) + Google Drive REST API v3 directly from browser, supporting both `VITE_GOOGLE_CLIENT_ID` and runtime user-entered `Client ID` UI.
  - QA Toolchain: Vitest `^5.1.2` + `fake-indexeddb@^6.2.9` + `happy-dom@^21.0.4` + `@testing-library/react@^16.3.3` + **pinned `@playwright/test@1.65.2`** (uses pre-cached `/opt/ms-playwright` **`webkit-2388`** & **`chromium-1255`** for instant iPhone 14 Plus `428×926` `@3x` testing).

### 4-Layer Sharded Nutrition Catalog & Memory Budget
| Metric | Hard Ceiling | Target |
|---|---|---|
| Uncompressed single JSON shard | **`<= 350 KB`** | `100–280 KB` |
| Search shards loaded per query | **`<= 3` shards** | `1–2` shards |
| Shards loaded per barcode scan | **`1` EAN shard + `1` detail shard** | `< 350 KB` |
| In-memory JS LRU cache | **`<= 15 MB`** (`<= 12` search, `<= 16` detail, `<= 12` EAN shards) | `4–8 MB` |
| IndexedDB shard cache | **`<= 80 MB`** (LRU eviction on `lastUsedAt`, never evicting logs/outbox/custom products) | `10–30 MB` |
| Monolithic `database.json` | **FORBIDDEN (`0` bytes)** | Never exists |

```text
public/catalog/ (mirrored to /PersonalEcosystem/SharedCatalog/catalog/)
├── catalog-manifest.json          # Schema version, totals, per-chain stats, shard routing table & SHA-256
├── culinary-reference.json        # USDA Retention Factors Rel. 6 + Meat/Poultry Yields Rel. 2 + Bognár/IŻŻ tables
├── search/
│   ├── idx_09.json                # Numeric/symbol prefix bucket (auto-split idx_<k>_01.json if > 300 KB)
│   └── idx_a.json ... idx_z.json  # Polish diacritic-folded (ł→l + NFD) prefix buckets (<= 350 KB each)
├── details/
│   └── d_000.json ... d_NNN.json  # Deterministic full CatalogProduct chunks (~300–450 records, <= 350 KB each)
└── ean/
    ├── e_5900.json ... e_5909.json # Polish GS1 590 prefix sub-sharded (<= 350 KB each)
    └── e_<prefix>.json / e_other.json
```

### Real Data ETL Architecture (Phase 2 — Python 3.12 Stdlib, <100 MB RAM, ~2.5–3.5 min)
1. **USDA FoodData Central Bulk Backbone** (browser `User-Agent` required to pass Akamai WAF):
   - Primary: `https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_json_2021-10-28.zip` (11.98 MB, **7,793 foods**, 100% Energy `id=1008`/macros/water, 88–99% micronutrients, 96.7% household portions).
   - Selective merge: `https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_foundation_food_json_2026-04-30.zip` (0.45 MB, **395 foods**; Energy fallback `1008→2048→2047→1062/4.184`; never overwrite non-null SR Legacy vitamins).
   - Computes 25 USDA category median micronutrient profiles for `micros_source: "estimated"` enrichment + emits full raw/basic foods with curated Polish staple aliases (*rostbef wołowy*, *pierś z kurczaka*, *ćwiartka z kurczaka*, *schab wieprzowy*, *łosoś*, *dorsz*, *ziemniaki*, *ryż biały*, *makaron*, *kasza gryczana/jęczmienna/jaglana*, *jajko*, *masło*, *oliwa*, etc.).
2. **USDA Authoritative Culinary Physics CSVs** (Ag Data Commons Figshare, no WAF):
   - Nutrient Retention Factors Rel. 6: `https://ndownloader.figshare.com/files/44488754` (472 KB, 7,018 rows).
   - Meat & Poultry Cooking Yields Rel. 2: `https://api.figshare.com/v2/articles/24660864` (trimmed/collapsed CSV headers).
3. **OpenFoodFacts Poland Retail Stream**:
   - Stream-decompress `https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz` (~1.5 GB, ~13 MB/s, <20 MB RAM via Python stdlib `urllib`/`curl` + `zlib`/`gzip` + `csv.DictReader`).
   - Inclusion: `en:poland` in `countries_tags` OR valid non-dummy `590*` EAN-13 OR Polish-chain explicit `stores` / private-label `brands_tags` across all 8 chains (**Biedronka, Lidl, Żabka, Kaufland, Intermarché, Auchan, Dino, Carrefour** — including Pilos, Pikok, K-Classic, Mleczna Dolina, Kraina Mięs, Fruvita, Chef Select, Go Active, Go Vege, Vitanella, Solevita, Milbona, Alesto, Kania, Tastino, Saguaro, Madero, Szamamm, Tomcio Paluch, Dobra Karma, etc.).
   - **Mandatory Unit Conversion**: All OFF CSV micronutrients are in `g/100g` → convert `×1000` (mg) / `×1e6` (µg); read `energy-kcal_100g` first, fallback `energy-kj_100g / 4.184` or `energy_100g / 4.184`.
   - **EU 1169/2011 + USDA Calorie-Macro Validation**: Physical bounds (`0 <= P,C,F <= 100`, `P+C+F+Fib <= 105`, `kcal <= 920`), kJ-in-kcal auto-repair, missing kcal imputation, consistency check against `min(|E - (4P+4C+9F)|, |E - E_ext|)` with fiber (`2 kcal/g`), alcohol (`7 kcal/g`), and polyol exemptions; normalize 15–25% drift, drop >25% corrupt entries.
   - Deduplicate by EAN/canonical ID keeping highest completeness; enrich missing micros via USDA category profile (`micros_source: "label" | "estimated" | "mixed"`).

### Google Drive Folder Tree (`/PersonalEcosystem/`)
```text
/PersonalEcosystem/
├── SharedCatalog/
│   ├── catalog-manifest.json
│   ├── user-custom-products.json     # User-added custom products
│   ├── user-overrides.json           # Non-destructive label error overrides
│   ├── search/                       # Optional synced search shards
│   ├── details/                      # Optional synced detail shards
│   └── ean/                          # Optional synced EAN prefix shards
├── CalorieTracker/
│   ├── profile.json                  # Daily kcal/macro/micro/water/caffeine targets
│   ├── settings.json                 # UI preferences, backup retention, inbox cursor
│   ├── composite-meals.json          # Reusable multi-ingredient meals
│   ├── habits.json                   # Persisted habit & co-occurrence model snapshot
│   ├── logs/
│   │   └── logs-YYYY-MM.json         # Monthly partitioned chronological logs (keyed by UUID)
│   └── backups/
│       ├── backup-daily-YYYY-MM-DD.json
│       └── conflict-*.json           # Pre-merge snapshots on same-entry collisions
└── IntegrationInbox/
    ├── recent-purchases.json         # Rolling export from future Shopping/Promo app
    ├── purchase-*.json               # Optional immutable purchase batches
    └── processed/                    # Processed batch archive
```

---

## Feature Inventory
Every Survey feature is assigned a Milestone (zero unassigned).

| # | Feature | Description | Milestone | Source |
|---|---|---|---|---|
| 1 | Real OpenFoodFacts Poland ETL Stream | Stream-extract & clean Polish retail products across Biedronka, Lidl, Żabka, Kaufland, Intermarché, Auchan, Dino, Carrefour (explicit `stores` + private-label brand mapper) with `g→mg/µg` micro conversion | M1 | survey_2 |
| 2 | Real USDA FoodData Central ETL Backbone | Fetch SR Legacy (7,793 foods) + selective Foundation Foods (395 foods), compute 25 category micro imputation profiles, emit raw foods with Polish staple aliases | M1 | survey_2 |
| 3 | Calorie-Macro Consistency Validator & Auto-Repair | Validate physical bounds, auto-repair kJ-as-kcal & missing kcal, check EU 1169/2011 (`4P+4C+9F+2Fib+7Alc`) + USDA Atwater consistency, drop corrupt records | M1 | survey_2, survey_3 |
| 4 | 4-Layer Sharded Catalog Builder & Verifier | Emit `catalog-manifest.json`, `search/idx_*.json`, `details/d_*.json`, `ean/e_*.json` (all `<= 350 KB`, zero `database.json`), plus `culinary-reference.json` from USDA Rel. 6/Rel. 2 CSVs & automated `etl/verify_catalog.py` gate | M1 | survey_1, survey_2 |
| 5 | Versioned `PersonalEcosystem` v1.0.0 Contracts | TypeScript interfaces + Zod schemas for `EcosystemEnvelope`, `CatalogProduct`, `SearchIndexEntry`, `ProductOverride`, `CompositeMeal`, `ChronologicalLogEntry`, `MonthlyLogPayload`, `IntegrationInboxBatch`, `UserProfile`, `HabitProfile` | M2 | survey_1, survey_3 |
| 6 | Cooking Yield & Absorption Engine | Bidirectional `raw ↔ cooked` calculator (`Y_eff = Y_base + b_cooked + f_abs * w_fat_solids`), beef rare/medium/well-done, bone-in refuse, pan-fry fats (oil/olive/butter/lard/spray/none + butter water evaporation), Air Fryer, oven, boil, steam, grill, Polish 3-stage breading (5%/15%/15% + 8% oil), USDA Rel. 6 micro retention | M2 | survey_2, survey_3 |
| 7 | Polish Diacritic Folding & Sharded Fuzzy Search | Explicit `ł→l`/`Ł→L` pre-NFD folding, colloquial synonym dictionary (`biedra`, `cycek`, `ziemniory`, etc.), typo-tolerant scoring over compact search shards (`<= 3` shards/query, `< 100ms`) | M2 | survey_1, survey_3 |
| 8 | Polish Natural Language Entry Parser | Deterministic multi-pass parser extracting store hint, weight/unit (comma decimals), cooking method, fat type, doneness, breading, raw/cooked mode (passes all 3 verbatim prompt examples) | M2 | survey_3 |
| 9 | Habit & Prediction Engine — Temporal Ranking | Recency-decayed (21d half-life), day-of-week weighted, circular time-of-day (`σ=75m`, midnight-safe) 1-tap suggestion ranker + IntegrationInbox fridge boost | M2 | survey_3 |
| 10 | Habit & Prediction Engine — 15-Min Co-Occurrence | Epoch-ms 15-minute rolling basket analysis computing support, confidence (`>=0.25`), and lift (`>=1.1`) for immediate 1-tap companion suggestions | M2 | survey_3 |
| 11 | Habit & Prediction Engine — Consumption Profile & Trends | Recurring store products, 7-day & 30-day macro/micro averages (excluding `<500 kcal` incomplete days), deficiency (`<70%`/`<75%` RWS) & excess (Na/caffeine) alerts, learned preferred weights & cooking methods | M2 | survey_3 |
| 12 | IndexedDB Sharded Storage & Bounded LRU Cache | `CalorieTrackerDB` (`idb`) with 9 stores, bounded `<= 15 MB` in-memory JS LRU + `<= 80 MB` IDB shard cache with `QuotaExceededError` eviction protecting user logs/outbox/custom items | M3 | survey_1, survey_3 |
| 13 | Custom Products, Composite Meals & Label Overrides | CRUD repository for user custom products, multi-ingredient composite meals, and non-destructive Drive-backed label overrides (`Przywróć oryginał`) applied over base catalog reads | M3 | survey_3 |
| 14 | Offline WASM EAN Barcode Engine & OFF v2 Fallback | `barcode-detector` (`zxing-wasm` with locally bundled `/wasm/zxing_reader.wasm`), iOS `getUserMedia` controller, EAN-13/8 checksum & Polish `20–29` scale barcode detector, 3-tier lookup (custom → sharded EAN → rate-limited 15 req/min OFF v2) | M3 | survey_1, survey_3 |
| 15 | Client-Side GIS OAuth (`drive.file`, In-Memory Token) | Browser-only `google.accounts.oauth2.initTokenClient` with runtime Client ID + `VITE_GOOGLE_CLIENT_ID`, synchronous tap handler for iOS Safari, strictly in-memory token cache (5-min buffer), `401` auto-clear & re-auth prompt | M3 | survey_1, survey_3 |
| 16 | Google Drive API v3 Offline-First Sync & LWW Merge | Idempotent `/PersonalEcosystem/` folder tree resolver, RFC 2387 multipart upload/PATCH, offline `sync_outbox` with exponential backoff, preflight `modifiedTime`/`version` check + UUID entry-level LWW merge with `deletedAtMs` tombstones, monthly log files, automatic daily/conflict backups | M3 | survey_1, survey_3 |
| 17 | IntegrationInbox Reader ("Co masz w lodówce") | Reads `/PersonalEcosystem/IntegrationInbox/` (`recent-purchases.json`, `purchase-*.json`) + manual JSON import fallback, maps purchases to catalog via `product_id`/`ean`/fuzzy match, feeds fridge suggestions | M3 | survey_3 |
| 18 | Ecosystem & Setup Documentation | Complete `INTEGRATION_CONTRACT.md` (versioned JSON Schema, Drive paths, Inbox protocol, shared Client ID guidance) and `GOOGLE_DRIVE_SETUP.md` (GCP Console, Drive API, Testing mode, Client ID, iPhone PWA install) | M3 | survey_3 |
| 19 | Chronological-Only Timeline & Day Switcher UI | Flat chronological entry timeline (`HH:mm`), date navigation & time edit, zero meal categories anywhere in DOM, compact cooking badge per entry | M4 | survey_3 |
| 20 | Compact Macro Bar & Expandable Micronutrient/Water/Caffeine Panel | Sticky OLED top bar (kcal, P, C, F) expanding into full EU 1169/2011 RWS vitamins (A, C, D, E, K, B1–B12), minerals (Ca, Fe, Mg, K, Na, Zn, P, Se, Cu), fiber, sodium, potassium, water (ml), caffeine (mg) + `label`/`estimated` indicator + 1-tap water/caffeine buttons | M4 | survey_3 |
| 21 | Bottom Thumb-Zone Control Bar & 1–3 Tap Logging Sheet | Bottom-anchored search/NL bar + `+` + barcode scanner (`>= 44×44 pt`, `font-size >= 16px`), instant fuzzy/NL results, portion chips, Habit/Co-occurrence/In-Fridge 1-tap chips, `visualViewport` keyboard awareness | M4 | survey_1, survey_3 |
| 22 | Cooking Yield UI Configurator & Collapsible Breakdown | Single Raw/Cooked toggle, method/fat/doneness/breading/bone-in selectors (hiding incompatible combos), transparent collapsible breakdown ("Szczegóły przeliczenia") | M4 | survey_2, survey_3 |
| 23 | Camera Barcode Scanner Modal & Manual Keypad | Live rear-camera `<video playsInline muted autoPlay>` scanner + instant manual numeric EAN keypad fallback + Polish `20–29` scale code alert + OFF fallback prefill | M4 | survey_1, survey_3 |
| 24 | Custom Product, Composite Meal, Override & Trends UI | Clean secondary sheets for creating custom products, building composite meals, quick "Popraw etykietę" override editing, and viewing 7/30-day macro/micro trends & deficiencies without cluttering home | M4 | survey_3 |
| 25 | Swipe Gestures, Micro-Interactions & OLED iPhone 14 Plus PWA | Swipe-left delete (with 5s Undo), swipe-right duplicate to now, vertical scroll lock, visual micro-interactions + guarded `vibrate`, pure `#000000` OLED dark theme, `manifest.json`, iOS meta tags, `safe-area-inset`, App Shell Service Worker | M4 | survey_1, survey_3 |
| 26 | Google Sign-In & Client ID Configuration Screen | Clean `.gsi-material-button` sign-in, runtime Client ID input, sync status pill (`Zsynchronizowano`/`Offline (N)`/`Wymaga logowania`), manual sync/backup/JSON export & inbox import controls | M4 | survey_3 |
| 27 | Opaque-Box E2E Test Suite (Tiers 1–4) | Independent requirement-driven E2E test infrastructure & 4-tier test suite covering all 30+ features, boundaries, pairwise interactions, and real-world Polish user scenarios + `TEST_READY.md` | E2E | survey_1, survey_3 |
| 28 | Final Milestone QA: 100% E2E Pass (Tiers 1–4) + Tier 5 Adversarial Hardening | Pass 100% of unit, integration, culinary physics, sharded RAM/perf (`<=3` shards/query, zero `database.json`), offline/Drive sync simulation, and iPhone 14 Plus (`428×926`) WebKit & Chromium E2E tests, followed by white-box Tier 5 Challenger hardening | M5 | survey_1, survey_3 |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|---|---|---|---|
| M1 | Phase 2: Real ETL Pipeline & Verified Sharded Nutrition DB (HARD GATE) | `etl/*`, `public/catalog/*` (real OFF Poland + USDA SR Legacy/Foundation + USDA Retention/Yields CSVs; verified counts, shard sizes `<=350KB`, zero `database.json`, calorie-macro consistency) | none | IN_PROGRESS (`379122da82fe6ab7c29a1d52487ef34b`) |
| M2 | Phase 3A: Project Scaffold, Contracts & Core Domain Engines | `package.json`, build/test configs, `public/wasm/zxing_reader.wasm`, `src/contracts/*`, `src/engines/culinary-physics/*`, `src/engines/search/*`, `src/engines/nlp/*`, `src/engines/habits/*`, `tests/unit/*` | M1 | PLANNED |
| M3 | Phase 3B: Sharded IndexedDB, Barcode Engine, Google Drive GIS Sync & Docs | `src/storage/*`, `src/scanner/*`, `src/sync/*`, `INTEGRATION_CONTRACT.md`, `GOOGLE_DRIVE_SETUP.md`, `tests/integration/*` (sharded memory/perf + offline/Drive sync simulation) | M1, M2 | PLANNED |
| E2E | E2E Testing Track (Parallel Opaque-Box Test Suite) | `TEST_INFRA.md`, `tests/e2e-suite/*` (Tiers 1–4 requirement-driven opaque-box tests), `TEST_READY.md` | M2 (Playwright/Vitest harness) | PLANNED |
| M4 | Phase 4: iPhone 14 Plus Chronological OLED PWA Frontend | `index.html`, `public/manifest.json`, `public/icons/*`, `src/main.tsx`, `src/App.tsx`, `src/styles/*`, `src/store/*`, `src/ui/*`, `vite.config.ts` PWA config | M1, M2, M3 | PLANNED |
| M5 | Phase 5: Final Milestone (100% E2E Tiers 1–4 + Tier 5 Adversarial Hardening) | Phase 1: Sequential Tiers 1→2→3→4 E2E pass (100% on WebKit & Chromium iPhone 14 Plus `428×926` + full Vitest suite); Phase 2: White-box Tier 5 Challenger adversarial hardening loop | M4, E2E | PLANNED |

---

## Interface Contracts

### 1. Catalog & Sharding Contract (`M1` ↔ `M2` ↔ `M3`)
- **Manifest** (`public/catalog/catalog-manifest.json`):
  ```json
  {
    "schemaVersion": "1.0.0",
    "generatedAt": "ISO-8601",
    "totalProducts": 30000,
    "sources": { "openfoodfacts_pl": 23000, "usda_sr_legacy": 7000, "usda_foundation": 300 },
    "storeCounts": { "Biedronka": 0, "Lidl": 0, "Żabka": 0, "Kaufland": 0, "Intermarché": 0, "Auchan": 0, "Dino": 0, "Carrefour": 0 },
    "maxShardBytes": 350000,
    "searchShards": [{ "id": "idx_a", "path": "search/idx_a.json", "prefix": "a", "count": 0, "bytes": 0, "sha256": "..." }],
    "detailShards": [{ "id": "d_000", "path": "details/d_000.json", "count": 0, "bytes": 0, "sha256": "..." }],
    "eanShards": [{ "id": "e_5900", "path": "ean/e_5900.json", "prefix": "5900", "count": 0, "bytes": 0, "sha256": "..." }]
  }
  ```
- **Search Index Shard** (`public/catalog/search/idx_*.json`): Array of compact `SearchIndexEntry`:
  `{ id, n, nf, b?, s, c, k, p, cb, f, d, e?, pw? }` where `nf` uses explicit `ł→l` + NFD diacritic folding, `s` = `store_tags`, `d` = `detail_shard_id`, `pw` = `package_weight_g`.
- **Detail Shard** (`public/catalog/details/d_*.json`): Record map `{ [product_id: string]: CatalogProduct }`:
  - `product_id` (and alias `id` = same string for convenience/strict compliance), `ean`, `name`, `brand`, `store` (primary store), `store_tags`, `category`, `cooking_category`, `package_weight_g`, `last_known_price_pln` (optional/null), `per_100g` (`kcal`, `protein_g`, `carbs_g`, `sugars_g`, `fiber_g`, `fat_g`, `saturated_fat_g`, `salt_g`), `micronutrients` (`vitamin_a_ug`, `vitamin_c_mg`, `vitamin_d_ug`, `vitamin_e_mg`, `vitamin_k_ug`, `vitamin_b1_mg`, `vitamin_b2_mg`, `vitamin_b3_mg`, `vitamin_b5_mg`, `vitamin_b6_mg`, `vitamin_b7_ug`, `vitamin_b9_ug`, `vitamin_b12_ug`, `calcium_mg`, `iron_mg`, `magnesium_mg`, `potassium_mg`, `sodium_mg`, `zinc_mg`, `phosphorus_mg`, `selenium_ug`, `copper_mg`, `water_g`, `caffeine_mg`), `micros_source: "label" | "estimated" | "mixed"`, `common_portions: [{ label, grams, unit? }]`, `source`, `is_raw_cookable`.
- **EAN Prefix Shard** (`public/catalog/ean/e_*.json`): `{ [ean: string]: [product_id: string, detail_shard_id: string] }`.
- **Culinary Reference Data** (`public/catalog/culinary-reference.json`): Extracted USDA Retention Factors Rel. 6 + USDA Meat/Poultry Cooking Yields Rel. 2 + SR Legacy dry-matter yields + USDA fat & breading nutrient profiles.

### 2. Core Engines Contract (`M2` ↔ `M3` ↔ `M4`)
- `calculateCookedNutrition(input: CookingInput): CookingCalculationResult`:
  - Input: `{ product: CatalogProduct, enteredWeightG: number, weightMode: 'raw' | 'cooked', method: CookingMethod, fatType: CookingFatType, doneness?: MeatDoneness, breaded: boolean, boneIn?: boolean, customFatG?: number }`.
  - Output: `{ rawWeightG, cookedWeightG, edibleRawWeightG, yieldFactorBase, yieldFactorEffective, waterDeltaG, intrinsicFatRenderedG, absorbedFatG, absorbedFatKcal, breadingG, breadingKcal, finalMacros, finalMicros, retentionFactorsApplied, notes }`.
- `parsePolishNaturalLanguage(input: string): ParsedNLEntry`:
  - Output: `{ rawInput, searchQuery, normalizedQuery, storeHint?, weightG?, unit?, portionMultiplier?, portionUnit?, weightMode?, method, fatType, doneness?, breaded, confidence }`.
- `searchShards(query: string, shardLoader, options): Promise<SearchResult[]>`:
  - Must fetch **`<= 3`** search shards per query, never loading all shards.
- `HabitEngine`:
  - `computeTemporalSuggestions(logs, now, inboxItems, limit)`
  - `computeCoOccurrenceSuggestions(logs, justLoggedProductId, now, limit)`
  - `computeConsumptionProfile(logs, profileTargets, now)` (7d/30d averages excluding `<500 kcal` incomplete days, deficiencies `<70%`/`<75%` RWS, Na/caffeine excess, recurring store products, per-product preferred weight & cooking preset).

### 3. Storage & Google Drive Sync Contract (`M3` ↔ `M4`)
- `CatalogRepository`: `getManifest()`, `search(query, opts)`, `getProductById(id)` (merges `ProductOverride` transparently), `lookupByEan(ean)` (3-tier: custom → sharded EAN → rate-limited OFF v2), `saveCustomProduct()`, `saveOverride()`, `revertOverride()`, `getMemoryStats()` (exposes loaded shard counts & estimated bytes for QA verification!).
- `DiaryRepository`: `addEntry()`, `updateEntry()`, `softDeleteEntry()`, `restoreEntry()`, `getEntriesByDate(yyyyMmDd)`, `getEntriesByMonth(yyyyMm)`, `getAllActiveEntries()`, `saveCompositeMeal()`, `getCompositeMeals()`.
- `GisAuthService`: `init(clientId)`, `requestAccessTokenSync()` (MUST be callable synchronously from click handler), `getValidAccessToken()`, `clearAccessToken()`, `revoke()`, `getAuthState()`.
- `SyncEngine`: `ensureEcosystemFolders()`, `syncNow()`, `enqueueMutation()`, `ingestIntegrationInbox()`, `importInboxJson(json)`, `createBackup()`, `exportAllJson()`, `getSyncStatus()`.
- **Mandatory Transport Injection**: `DriveApiClient` accepts injectable `fetchImpl` so Vitest integration tests and Playwright E2E tests can run deterministic offline/sync/conflict/401 simulations without real Google credentials.

---

## Code Layout & Exclusive Write Ownership

```text
/home/antigravity/
├── PROJECT.md                        # Orchestrator living single-source-of-truth
├── TEST_INFRA.md                     # E2E Track test infrastructure spec
├── TEST_READY.md                     # E2E Track completion signal
├── INTEGRATION_CONTRACT.md           # [M3] Versioned PersonalEcosystem contract for shopping app
├── GOOGLE_DRIVE_SETUP.md             # [M3] Step-by-step GCP Console & iPhone PWA setup guide
├── etl/                              # [M1] Python 3.12 ETL scripts, configs, verifier
│   ├── config/
│   │   ├── polish_chains.json
│   │   └── usda_category_map.json
│   ├── fetch_usda_fdc.py
│   ├── fetch_openfoodfacts_pl.py
│   ├── build_sharded_catalog.py
│   ├── verify_catalog.py
│   └── run_etl.py
├── public/
│   ├── catalog/                      # [M1] Generated sharded catalog + manifest + culinary-reference.json
│   ├── wasm/                         # [M2] Locally bundled zxing_reader.wasm
│   ├── icons/                        # [M4] PWA icons (180, 192, 512 any & maskable)
│   └── manifest.json                 # [M4] iPhone 14 Plus standalone OLED dark manifest
├── index.html                        # [M4] viewport-fit=cover, iOS meta, GIS script
├── package.json                      # [M2] (M3/M4 may only add needed deps sequentially)
├── tsconfig.json                     # [M2]
├── vite.config.ts                    # [M2 base, M4 PWA plugin config]
├── vitest.config.ts                  # [M2]
├── playwright.config.ts              # [M2] iPhone 14 Plus (428x926) WebKit & Chromium projects
├── src/
│   ├── contracts/                    # [M2] Shared v1.0.0 TS + Zod schemas
│   ├── engines/
│   │   ├── culinary-physics/         # [M2]
│   │   ├── nlp/                      # [M2]
│   │   ├── search/                   # [M2]
│   │   └── habits/                   # [M2]
│   ├── storage/                      # [M3] IndexedDB (idb), LRU cache, repos
│   ├── scanner/                      # [M3] barcode-detector WASM, camera controller, OFF v2 fallback
│   ├── sync/                         # [M3] GIS auth, Drive API v3, sync engine, inbox reader
│   ├── styles/                       # [M4] OLED dark tokens, safe-area utilities, >=16px inputs
│   ├── store/                        # [M4] Zustand UI store
│   ├── ui/                           # [M4] Layout, Timeline, Logging, Micros, Products, Settings
│   ├── App.tsx                       # [M4]
│   └── main.tsx                      # [M4]
└── tests/
    ├── unit/                         # [M2] Unit tests for culinary physics, NLP, search, habits, contracts
    ├── integration/                  # [M3] Sharded RAM/perf tests + Drive sync/conflict/offline simulations
    └── e2e-suite/                    # [E2E Track] Requirement-driven opaque-box Tiers 1–4 (+ Tier 5 in M5)
```

---

## Feature Inventory Cross-Check
- Total features enumerated: **28** (consolidating all 30 features + 17 edge cases + 13 ETL/culinary capabilities from Survey 1, 2, 3).
- Unassigned features: **0** (every row assigned to M1, M2, M3, M4, E2E, or M5).
- Hard Execution Gate verified: M1 runs FIRST with zero frontend files created until M1 passes verification & Forensic Audit CLEAN.
