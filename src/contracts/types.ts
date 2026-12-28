/**
 * PersonalEcosystem data contracts — schemaVersion 1.0.0
 *
 * These interfaces are the single source of truth shared between:
 *  - the ETL-generated sharded catalog (public/catalog/**),
 *  - the CalorieTracker PWA (engines, IndexedDB, Drive sync),
 *  - the future shopping / promotions app (via /PersonalEcosystem/SharedCatalog and IntegrationInbox).
 *
 * See INTEGRATION_CONTRACT.md for the human-readable specification.
 */

export const SCHEMA_VERSION = '1.0.0' as const;

export const POLISH_CHAINS = [
  'Biedronka',
  'Lidl',
  'Żabka',
  'Kaufland',
  'Intermarché',
  'Auchan',
  'Dino',
  'Carrefour',
] as const;
export type PolishChain = (typeof POLISH_CHAINS)[number];

/* ------------------------------------------------------------------ */
/* Nutrition                                                           */
/* ------------------------------------------------------------------ */

export interface MacroPer100g {
  kcal: number;
  protein_g: number;
  carbs_g: number;
  sugars_g: number;
  fiber_g: number;
  fat_g: number;
  saturated_fat_g: number;
  salt_g: number;
}

export const MICRO_KEYS = [
  'vitamin_a_ug',
  'vitamin_c_mg',
  'vitamin_d_ug',
  'vitamin_e_mg',
  'vitamin_k_ug',
  'vitamin_b1_mg',
  'vitamin_b2_mg',
  'vitamin_b3_mg',
  'vitamin_b5_mg',
  'vitamin_b6_mg',
  'vitamin_b7_ug',
  'vitamin_b9_ug',
  'vitamin_b12_ug',
  'calcium_mg',
  'iron_mg',
  'magnesium_mg',
  'potassium_mg',
  'sodium_mg',
  'zinc_mg',
  'phosphorus_mg',
  'selenium_ug',
  'copper_mg',
  'water_g',
  'caffeine_mg',
] as const;
export type MicroKey = (typeof MICRO_KEYS)[number];
export type Micronutrients = Partial<Record<MicroKey, number>>;

export const MACRO_KEYS = [
  'kcal',
  'protein_g',
  'carbs_g',
  'sugars_g',
  'fiber_g',
  'fat_g',
  'saturated_fat_g',
  'salt_g',
] as const;
export type MacroKey = (typeof MACRO_KEYS)[number];

export type MicrosSource = 'label' | 'estimated' | 'mixed';

export interface CommonPortion {
  label: string;
  grams: number;
  unit?: 'g' | 'ml' | 'szt' | string;
  isDefault?: boolean;
}

export type CookingCategory =
  | 'beef_steak'
  | 'beef_roast'
  | 'beef_ground_lean'
  | 'beef_ground_medium'
  | 'poultry_breast'
  | 'poultry_thigh_quarter'
  | 'turkey_breast'
  | 'pork_loin'
  | 'pork_tenderloin'
  | 'pork_shoulder'
  | 'fish_lean'
  | 'fish_fatty'
  | 'potato'
  | 'rice_white'
  | 'rice_brown'
  | 'pasta'
  | 'groats_buckwheat'
  | 'groats_barley'
  | 'groats_millet'
  | 'oats'
  | 'veg_firm'
  | 'veg_leafy'
  | 'eggs'
  | 'non_cookable';

/** Full product record — stored in details/d_*.json shards, SharedCatalog and IndexedDB. */
export interface CatalogProduct {
  product_id: string;
  /** Alias of product_id (kept for strict compliance with the original spec). */
  id: string;
  ean: string | null;
  name: string;
  brand: string | null;
  /** Primary store (first of store_tags) or null. */
  store: string | null;
  store_tags: string[];
  category: string;
  cooking_category: CookingCategory | string;
  package_weight_g: number | null;
  /** External / optional — filled by the shopping app via IntegrationInbox. */
  last_known_price_pln?: number | null;
  per_100g: MacroPer100g;
  micronutrients: Micronutrients;
  micros_source: MicrosSource;
  common_portions: CommonPortion[];
  source: 'openfoodfacts' | 'usda_sr_legacy' | 'usda_foundation' | 'custom' | 'openfoodfacts_live' | string;
  is_raw_cookable: boolean;
  default_unit?: 'g' | 'ml';
  aliases?: string[];
}

/** Compact entry stored in search/idx_*.json shards. */
export interface SearchIndexEntry {
  id: string;
  n: string; // display name
  nf: string; // folded name (ł→l + NFKD, lowercase, alnum tokens)
  b?: string; // brand
  s: string[]; // store tags
  c: string; // category
  k: number; // kcal / 100 g
  p: number; // protein
  cb: number; // carbs
  f: number; // fat
  d: string; // detail shard id
  e?: string; // EAN
  pw?: number; // package weight g
  a?: string[]; // folded aliases (curated staples)
}

export interface ShardMeta {
  id: string;
  path: string;
  prefix?: string;
  prefixes?: string[];
  minPrefix?: string;
  maxPrefix?: string;
  count: number;
  bytes: number;
  sha256: string;
}

export interface CatalogManifest {
  schemaVersion: string;
  generatedAt: string;
  totalProducts: number;
  sources: Record<string, number>;
  storeCounts: Record<string, number>;
  maxShardBytes: number;
  targetShardBytes?: number;
  searchRouting?: Record<string, unknown>;
  culinaryReference?: { path: string; bytes: number; sha256: string };
  searchShards: ShardMeta[];
  detailShards: ShardMeta[];
  eanShards: ShardMeta[];
}

/** ean/e_*.json — { [ean]: [product_id, detail_shard_id] } */
export type EanShard = Record<string, [string, string]>;
/** details/d_*.json — { [product_id]: CatalogProduct } */
export type DetailShard = Record<string, CatalogProduct>;

/* ------------------------------------------------------------------ */
/* Cooking                                                             */
/* ------------------------------------------------------------------ */

export type CookingMethod = 'none' | 'pan_fry' | 'air_fryer' | 'oven_bake' | 'boil' | 'steam' | 'grill';
export type CookingFatType = 'none' | 'oil' | 'olive_oil' | 'butter' | 'lard' | 'spray';
export type MeatDoneness = 'rare' | 'medium_rare' | 'medium' | 'well_done';
export type WeightMode = 'raw' | 'cooked';

export interface CookingPreset {
  method: CookingMethod;
  fatType: CookingFatType;
  doneness?: MeatDoneness;
  breaded: boolean;
  weightMode: WeightMode;
  boneIn?: boolean;
  customFatG?: number;
}

/* ------------------------------------------------------------------ */
/* Diary                                                               */
/* ------------------------------------------------------------------ */

export interface NutrientTotals extends MacroPer100g {
  micros: Micronutrients;
}

/**
 * One chronological diary entry. There are intentionally NO meal categories.
 * Time is the only ordering dimension.
 */
export interface ChronologicalLogEntry {
  entry_id: string; // UUID v4
  schemaVersion: string;
  /** Local calendar day YYYY-MM-DD. */
  date: string;
  /** Local time HH:mm. */
  time: string;
  /** Epoch ms of the consumption moment (local date+time). */
  consumedAtMs: number;
  product_id: string;
  ean: string | null;
  name: string;
  brand: string | null;
  store: string | null;
  /** Weight as entered by the user (raw or cooked, see cooking.weightMode). */
  entered_weight_g: number;
  /** Total grams eaten (on the plate). */
  eaten_weight_g: number;
  portion_label?: string;
  cooking?: CookingPreset & {
    rawWeightG: number;
    cookedWeightG: number;
    absorbedFatG: number;
    breadingG: number;
  };
  /** Frozen nutrient totals of this entry at logging time. */
  totals: NutrientTotals;
  micros_source: MicrosSource;
  composite_meal_id?: string;
  source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge' | 'quick' | 'composite' | 'duplicate';
  note?: string;
  createdAtMs: number;
  updatedAtMs: number;
  deletedAtMs?: number | null;
  deviceId: string;
}

export interface MonthlyLogPayload {
  schemaVersion: string;
  kind: 'calorie-tracker/monthly-log';
  month: string; // YYYY-MM
  updatedAtMs: number;
  entries: Record<string, ChronologicalLogEntry>;
}

export interface CompositeMealIngredient {
  product_id: string;
  name: string;
  grams: number;
  cooking?: CookingPreset;
  totals: NutrientTotals;
}

export interface CompositeMeal {
  meal_id: string;
  schemaVersion: string;
  name: string;
  ingredients: CompositeMealIngredient[];
  total_weight_g: number;
  totals: NutrientTotals;
  createdAtMs: number;
  updatedAtMs: number;
  deletedAtMs?: number | null;
}

export interface ProductOverride {
  product_id: string;
  schemaVersion: string;
  patch: Partial<Pick<CatalogProduct, 'name' | 'brand' | 'store_tags' | 'package_weight_g' | 'common_portions' | 'category' | 'cooking_category'>> & {
    per_100g?: Partial<MacroPer100g>;
    micronutrients?: Micronutrients;
  };
  updatedAtMs: number;
  deletedAtMs?: number | null;
}

export interface UserProfile {
  schemaVersion: string;
  targets: {
    kcal: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    fiber_g: number;
    water_ml: number;
    caffeine_max_mg: number;
    sodium_max_mg: number;
  };
  updatedAtMs: number;
}

export interface AppSettings {
  schemaVersion: string;
  googleClientId?: string;
  autoSync: boolean;
  backupRetentionDays: number;
  inboxCursorMs: number;
  updatedAtMs: number;
}

/* ------------------------------------------------------------------ */
/* Integration Inbox (written by the future shopping app)              */
/* ------------------------------------------------------------------ */

export interface IntegrationPurchaseItem {
  purchase_item_id: string;
  product_id?: string | null;
  ean?: string | null;
  name: string;
  brand?: string | null;
  store: string;
  package_weight_g?: number | null;
  quantity: number;
  price_pln?: number | null;
  promo?: boolean;
  purchasedAtMs: number;
  /** Optional estimate of when the item will be finished. */
  expectedConsumedByMs?: number | null;
}

export interface IntegrationInboxBatch {
  schemaVersion: string;
  kind: 'shopping-app/purchases';
  batch_id: string;
  producer: string;
  createdAtMs: number;
  items: IntegrationPurchaseItem[];
}

/** Generic envelope used for every JSON file stored in /PersonalEcosystem. */
export interface EcosystemEnvelope<T> {
  schemaVersion: string;
  kind: string;
  producer: string;
  updatedAtMs: number;
  data: T;
}
