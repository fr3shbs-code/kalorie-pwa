/**
 * Zod runtime validation schemas for PersonalEcosystem v1.0.0 files.
 * Used at trust boundaries: Google Drive reads, IntegrationInbox imports,
 * manual JSON backup imports, and custom product forms.
 */
import { z } from 'zod';
import { MICRO_KEYS, SCHEMA_VERSION } from './types';

export const macroPer100gSchema = z.object({
  kcal: z.number().min(0).max(950),
  protein_g: z.number().min(0).max(100),
  carbs_g: z.number().min(0).max(100),
  sugars_g: z.number().min(0).max(100).default(0),
  fiber_g: z.number().min(0).max(100).default(0),
  fat_g: z.number().min(0).max(100),
  saturated_fat_g: z.number().min(0).max(100).default(0),
  salt_g: z.number().min(0).max(100).default(0),
});

const microShape: Record<string, z.ZodOptional<z.ZodNumber>> = {};
for (const k of MICRO_KEYS) {
  microShape[k] = z.number().min(0).optional();
}
export const micronutrientsSchema = z.object(microShape).catchall(z.number().min(0).optional());

export const commonPortionSchema = z.object({
  label: z.string().min(1).max(80),
  grams: z.number().positive().max(10000),
  unit: z.string().max(16).optional(),
  isDefault: z.boolean().optional(),
});

export const catalogProductSchema = z.object({
  product_id: z.string().min(1),
  id: z.string().min(1),
  ean: z.string().nullable(),
  name: z.string().min(1).max(200),
  brand: z.string().nullable(),
  store: z.string().nullable(),
  store_tags: z.array(z.string()),
  category: z.string().min(1),
  cooking_category: z.string().min(1),
  package_weight_g: z.number().positive().nullable(),
  last_known_price_pln: z.number().nonnegative().nullable().optional(),
  per_100g: macroPer100gSchema,
  micronutrients: micronutrientsSchema,
  micros_source: z.enum(['label', 'estimated', 'mixed']),
  common_portions: z.array(commonPortionSchema),
  source: z.string().min(1),
  is_raw_cookable: z.boolean(),
  default_unit: z.enum(['g', 'ml']).optional(),
});

export const nutrientTotalsSchema = z.object({
  kcal: z.number().min(0),
  protein_g: z.number().min(0),
  carbs_g: z.number().min(0),
  sugars_g: z.number().min(0),
  fiber_g: z.number().min(0),
  fat_g: z.number().min(0),
  saturated_fat_g: z.number().min(0),
  salt_g: z.number().min(0),
  micros: micronutrientsSchema,
});

export const cookingPresetSchema = z.object({
  method: z.enum(['none', 'pan_fry', 'air_fryer', 'oven_bake', 'boil', 'steam', 'grill']),
  fatType: z.enum(['none', 'oil', 'olive_oil', 'butter', 'lard', 'spray']),
  doneness: z.enum(['rare', 'medium_rare', 'medium', 'well_done']).optional(),
  breaded: z.boolean(),
  weightMode: z.enum(['raw', 'cooked']),
  boneIn: z.boolean().optional(),
  customFatG: z.number().nonnegative().optional(),
});

export const chronologicalLogEntrySchema = z.object({
  entry_id: z.string().min(1),
  schemaVersion: z.string().default(SCHEMA_VERSION),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  consumedAtMs: z.number().int(),
  product_id: z.string().min(1),
  ean: z.string().nullable(),
  name: z.string().min(1),
  brand: z.string().nullable(),
  store: z.string().nullable(),
  entered_weight_g: z.number().positive(),
  eaten_weight_g: z.number().positive(),
  portion_label: z.string().optional(),
  cooking: cookingPresetSchema
    .extend({
      rawWeightG: z.number().nonnegative(),
      cookedWeightG: z.number().nonnegative(),
      absorbedFatG: z.number().nonnegative(),
      breadingG: z.number().nonnegative(),
    })
    .optional(),
  totals: nutrientTotalsSchema,
  micros_source: z.enum(['label', 'estimated', 'mixed']),
  composite_meal_id: z.string().optional(),
  source: z.enum(['search', 'barcode', 'nl', 'habit', 'cooccurrence', 'fridge', 'quick', 'composite', 'duplicate']),
  note: z.string().optional(),
  createdAtMs: z.number().int(),
  updatedAtMs: z.number().int(),
  deletedAtMs: z.number().int().nullable().optional(),
  deviceId: z.string().min(1),
});

export const monthlyLogPayloadSchema = z.object({
  schemaVersion: z.string(),
  kind: z.literal('calorie-tracker/monthly-log'),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  updatedAtMs: z.number().int(),
  entries: z.record(z.string(), chronologicalLogEntrySchema),
});

export const integrationPurchaseItemSchema = z.object({
  purchase_item_id: z.string().min(1),
  product_id: z.string().nullable().optional(),
  ean: z.string().nullable().optional(),
  name: z.string().min(1),
  brand: z.string().nullable().optional(),
  store: z.string().min(1),
  package_weight_g: z.number().positive().nullable().optional(),
  quantity: z.number().positive().default(1),
  price_pln: z.number().nonnegative().nullable().optional(),
  promo: z.boolean().optional(),
  purchasedAtMs: z.number().int(),
  expectedConsumedByMs: z.number().int().nullable().optional(),
});

export const integrationInboxBatchSchema = z.object({
  schemaVersion: z.string().default(SCHEMA_VERSION),
  kind: z.literal('shopping-app/purchases').default('shopping-app/purchases'),
  batch_id: z.string().min(1),
  producer: z.string().min(1).default('shopping-app'),
  createdAtMs: z.number().int(),
  items: z.array(integrationPurchaseItemSchema),
});

export const userProfileSchema = z.object({
  schemaVersion: z.string().default(SCHEMA_VERSION),
  targets: z.object({
    kcal: z.number().min(800).max(10000),
    protein_g: z.number().min(20).max(500),
    carbs_g: z.number().min(0).max(1200),
    fat_g: z.number().min(10).max(400),
    fiber_g: z.number().min(5).max(120),
    water_ml: z.number().min(500).max(10000),
    caffeine_max_mg: z.number().min(0).max(1000),
    sodium_max_mg: z.number().min(500).max(6000),
  }),
  updatedAtMs: z.number().int(),
});
