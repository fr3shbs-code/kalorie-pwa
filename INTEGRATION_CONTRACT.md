# INTEGRATION_CONTRACT.md — PersonalEcosystem v1.0.0

Kontrakt wymiany danych między aplikacją **Licznik Kalorii (CalorieTracker PWA)** a przyszłą aplikacją do **śledzenia wydatków, zakupów i promocji sklepowych (ShoppingApp)**.

- **Wersja schematu**: `1.0.0` (semver; kompatybilność wsteczna w ramach `1.x`, nieznane pola opcjonalne należy zachować/ignorować).
- **Wspólny magazyn**: prywatny Google Drive użytkownika (brak serwera pośredniczącego).
- **Wspólny OAuth Client ID (ważne przy `drive.file`)**: Ponieważ zakres `https://www.googleapis.com/auth/drive.file` daje dostęp wyłącznie do plików i folderów utworzonych/otwartych przez **ten sam projekt Google Cloud (ten sam Client ID)**, obie aplikacje (CalorieTracker oraz przyszła ShoppingApp) powinny korzystać z **tego samego projektu GCP i tego samego Web OAuth Client ID** (dodając oba adresy origin w Authorized JavaScript Origins).

---

## 1. Struktura folderów na Google Drive

```text
/PersonalEcosystem/
├── SharedCatalog/
│   ├── catalog-manifest.json          # Metadane katalogu (wersja, shardy, statystyki)
│   ├── user-custom-products.json      # Produkty dodane ręcznie przez użytkownika
│   ├── user-overrides.json            # Niedestrukcyjne poprawki etykiet użytkownika
│   ├── search/                        # (Opcjonalnie) shardy indeksów wyszukiwania (<= 350 KB)
│   ├── details/                       # (Opcjonalnie) shardy pełnych rekordów produktów (<= 350 KB)
│   └── ean/                           # (Opcjonalnie) shardy indeksów EAN (<= 350 KB)
│
├── CalorieTracker/
│   ├── profile.json                   # Cele dzienne (kcal, makro, błonnik, woda, kofeina, sód)
│   ├── settings.json                  # Preferencje aplikacji i kursor skrzynki
│   ├── composite-meals.json           # Zapisane posiłki złożone (wieloskładnikowe)
│   ├── habits.json                    # Snapshot modelu nawyków i zestawów (co-occurrence)
│   ├── logs/
│   │   └── logs-YYYY-MM.json          # Dzienniki chronologiczne partycjonowane miesięcznie
│   └── backups/
│       ├── backup-daily-YYYY-MM-DD.json
│       └── conflict-YYYY-MM-<ts>.json # Migawki konfliktów LWW przed scaleniem
│
└── IntegrationInbox/
    ├── recent-purchases.json          # Nadpisywana przez ShoppingApp lista ostatnich zakupów
    ├── purchase-<batch_id>.json       # (Opcjonalnie) niezmienne paczki paragonowe (jednorazowe)
    └── processed/                     # Archiwum przetworzonych plików purchase-*.json
```

---

## 2. Kanoniczna identyfikacja produktów (`SharedCatalog`)

Wszystkie rekordy w `details/d_*.json` oraz `user-custom-products.json` stosują poniższy kontrakt:

| Pole | Typ | Opis |
|---|---|---|
| `product_id` | `string` | Unikalny klucz: `off_<ean>` (OpenFoodFacts PL), `usda_<fdcId>` (USDA), `custom_<uuid12>` (własny) |
| `id` | `string` | Alias równy `product_id` |
| `ean` | `string \| null` | Znormalizowany kod GTIN-8 / UPC-12 / EAN-13 (cyfry bez spacji, zweryfikowana suma kontrolna, bez kodów wagowych `20–29`) |
| `name` | `string` | Nazwa wyświetlana produktu |
| `brand` | `string \| null` | Marka (np. `Pilos`, `Pikok`, `K-Classic`, `Mleczna Dolina`) |
| `store` | `string \| null` | Główna sieć handlowa (pierwszy element `store_tags`) |
| `store_tags` | `string[]` | Kanoniczne nazwy sieci: `Biedronka`, `Lidl`, `Żabka`, `Kaufland`, `Intermarché`, `Auchan`, `Dino`, `Carrefour` |
| `category` | `string` | Kanoniczna kategoria (np. `dairy`, `beef`, `poultry`, `bakery`, `ready_meals`, `beverages`) |
| `cooking_category` | `string` | Kategoria silnika obróbki termicznej (np. `beef_steak`, `poultry_breast`, `potato`, `non_cookable`) |
| `package_weight_g` | `number \| null` | Waga/objętość pojedynczego opakowania w gramach/ml |
| `last_known_price_pln` | `number \| null` | Pole zewnętrzne/opcjonalne — może być uzupełniane przez aplikację zakupową |
| `per_100g` | `object` | `{ kcal, protein_g, carbs_g, sugars_g, fiber_g, fat_g, saturated_fat_g, salt_g }` |
| `micronutrients` | `object` | Witaminy (`vitamin_a_ug`..`vitamin_b12_ug`), minerały (`calcium_mg`..`copper_mg`), `water_g`, `caffeine_mg` |
| `micros_source` | `"label" \| "estimated" \| "mixed"` | Źródło profilu mikroskładników |
| `common_portions` | `Array<{ label, grams, unit?, isDefault? }>` | Typowe opakowania i porcje |

### Kolejność dopasowania produktu przy imporcie z ShoppingApp:
1. Dokładne dopasowanie po `product_id` (jeśli ShoppingApp zna `product_id` ze `SharedCatalog`).
2. Dokładne dopasowanie po `ean` (wyszukiwanie w 1 shardzie `ean/e_<prefix>.json` + `user-custom-products.json`).
3. Fuzzy matching po `name` + `brand` z podbiciem dla `store` (`storeHint`).

---

## 3. Protokół `/PersonalEcosystem/IntegrationInbox/`

Aplikacja zakupowa przekazuje do Licznika Kalorii kupione produkty (do podpowiedzi **„Co masz w lodówce”** i podbicia rankingu nawyków) poprzez:
- **Tryb rolling**: nadpisywanie pliku `/PersonalEcosystem/IntegrationInbox/recent-purchases.json` (np. zakupy z ostatnich 14 dni), **lub**
- **Tryb batch**: zapis nowego pliku `purchase-<batch_id>.json` (po wczytaniu CalorieTracker przenosi go do `IntegrationInbox/processed/`).

### Schemat JSON (`IntegrationInboxBatch`)

```json
{
  "schemaVersion": "1.0.0",
  "kind": "shopping-app/purchases",
  "batch_id": "2026-12-28-lidl-001",
  "producer": "shopping-promo-tracker",
  "createdAtMs": 1766930400000,
  "items": [
    {
      "purchase_item_id": "pur_8f3a1c20",
      "product_id": "off_4056489123456",
      "ean": "4056489123456",
      "name": "Skyr naturalny Pilos",
      "brand": "Pilos",
      "store": "Lidl",
      "package_weight_g": 150,
      "quantity": 4,
      "price_pln": 2.99,
      "promo": true,
      "purchasedAtMs": 1766926800000,
      "expectedConsumedByMs": 1767531600000
    }
  ]
}
```

### Walidacja (Zod — `src/contracts/schemas.ts`):
- `schemaVersion`: string (`"1.0.0"`)
- `kind`: musi wynosić `"shopping-app/purchases"`
- `batch_id`: niepusty identyfikator paczki
- `items[].purchase_item_id`: unikalny identyfikator pozycji (idempotentny przy wielokrotnym odczycie `recent-purchases.json`)
- `items[].name` i `items[].store`: wymagane; `product_id`, `ean`, `package_weight_g`, `price_pln`, `promo`, `expectedConsumedByMs`: opcjonalne.

---

## 4. Kontrakt dzienników chronologicznych (`logs-YYYY-MM.json`)

Dzienniki są partycjonowane po miesiącu kalendarzowym i indeksowane mapą `entry_id -> ChronologicalLogEntry` (brak kategorii posiłków typu Śniadanie/Obiad — wyłącznie `date`, `time`, `consumedAtMs`):

```json
{
  "schemaVersion": "1.0.0",
  "kind": "calorie-tracker/monthly-log",
  "month": "2026-12",
  "updatedAtMs": 1766935000000,
  "entries": {
    "550e8400-e29b-41d4-a716-446655440000": {
      "entry_id": "550e8400-e29b-41d4-a716-446655440000",
      "schemaVersion": "1.0.0",
      "date": "2026-12-28",
      "time": "17:10",
      "consumedAtMs": 1766938200000,
      "product_id": "usda_174002",
      "ean": null,
      "name": "Rostbef wołowy (stek, surowy)",
      "brand": null,
      "store": null,
      "entered_weight_g": 220,
      "eaten_weight_g": 220,
      "cooking": {
        "method": "pan_fry",
        "fatType": "butter",
        "doneness": "medium",
        "breaded": false,
        "weightMode": "cooked",
        "rawWeightG": 266.8,
        "cookedWeightG": 220,
        "absorbedFatG": 8.0,
        "breadingG": 0
      },
      "totals": {
        "kcal": 403.5,
        "protein_g": 61.7,
        "carbs_g": 0,
        "sugars_g": 0,
        "fiber_g": 0,
        "fat_g": 17.7,
        "saturated_fat_g": 8.9,
        "salt_g": 0.4,
        "micros": { "potassium_mg": 720, "iron_mg": 5.9, "vitamin_b12_ug": 5.2 }
      },
      "micros_source": "label",
      "source": "nl",
      "createdAtMs": 1766938200000,
      "updatedAtMs": 1766938200000,
      "deletedAtMs": null,
      "deviceId": "dev_iphone14plus"
    }
  }
}
```

### Zasady scalania (LWW — Last-Write-Wins)
- Jednostką scalania jest pojedynczy `entry_id` (UUID v4), nie cały plik miesięczny.
- Wygrywa wersja o większym `updatedAtMs`.
- Usunięcia są propagowane przez miękki znacznik (`deletedAtMs` ≠ `null`).
- Jeśli dwa różne `deviceId` zmodyfikowały ten sam `entry_id`, przed nadpisaniem na Drive zapisywana jest kopia w `/PersonalEcosystem/CalorieTracker/backups/conflict-YYYY-MM-<ts>.json`.
