import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CatalogProduct, ChronologicalLogEntry, UserProfile } from '../../src/contracts/types';
import { SCHEMA_VERSION } from '../../src/contracts/types';
import {
  availableMethods,
  calculateCookedNutrition,
  isBreadableCategory,
  isLikelyBonelessName,
  type CulinaryReference,
} from '../../src/engines/culinary/engine';
import {
  computeConsumptionProfile,
  computeTemporalSuggestions,
  EU_RWS,
} from '../../src/engines/habits/habits';
import { isMultiIngredientDescription, parsePolishMealDescription } from '../../src/engines/nlp/mealParser';
import { parsePolishNaturalLanguage } from '../../src/engines/nlp/parser';

const culinaryRef: CulinaryReference = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/catalog/culinary-reference.json'), 'utf8'),
);

const eggRaw: CatalogProduct = {
  product_id: 'pl_jajko',
  id: 'pl_jajko',
  ean: null,
  name: 'Jajko kurze (M)',
  brand: null,
  store: null,
  store_tags: [],
  category: 'eggs',
  cooking_category: 'eggs',
  package_weight_g: null,
  per_100g: { kcal: 143, protein_g: 12.6, carbs_g: 0.7, sugars_g: 0.4, fiber_g: 0, fat_g: 9.5, saturated_fat_g: 3.1, salt_g: 0.35 },
  micronutrients: { vitamin_d_ug: 2.0, vitamin_b12_ug: 0.9, iron_mg: 1.75 },
  micros_source: 'label',
  common_portions: [{ label: '1 jajko', grams: 56, unit: 'g', isDefault: true }],
  source: 'usda_fdc',
  is_raw_cookable: true,
};

const riceRaw: CatalogProduct = {
  ...eggRaw,
  product_id: 'pl_ryz_bialy',
  id: 'pl_ryz_bialy',
  name: 'Ryż biały (suchy)',
  category: 'grains_rice_pasta',
  cooking_category: 'rice_white',
  micronutrients: { potassium_mg: 115 },
};

describe('v8 regressions (Packages A, B, C)', () => {
  it('supports customFatG = 0 explicitly and uses eff = 1 for eggs & spray', () => {
    const zeroFat = calculateCookedNutrition(culinaryRef, {
      product: eggRaw,
      enteredWeightG: 112,
      weightMode: 'raw',
      method: 'pan_fry',
      fatType: 'butter',
      breaded: false,
      customFatG: 0,
    });
    expect(zeroFat.absorbedFatG).toBe(0);

    const eggButter = calculateCookedNutrition(culinaryRef, {
      product: eggRaw,
      enteredWeightG: 112,
      weightMode: 'raw',
      method: 'pan_fry',
      fatType: 'butter',
      breaded: false,
      customFatG: 10,
    });
    expect(eggButter.absorbedFatG).toBeCloseTo(10, 1);
    expect(eggButter.retentionCode).toBe('EGG_COOK');
    // Does not fabricate negative/bogus water_g when base product lacks it
    expect(eggButter.finalMicros.water_g ?? 0).toBe(0);
  });

  it('removes dry-heat methods from dry grains and detects breadable/boneless properly', () => {
    const riceMethods = availableMethods(culinaryRef, 'rice_white');
    expect(riceMethods).toContain('boil');
    expect(riceMethods).not.toContain('air_fryer');
    expect(riceMethods).not.toContain('grill');
    expect(isBreadableCategory('pork_loin')).toBe(true);
    expect(isBreadableCategory('eggs')).toBe(false);
    expect(isBreadableCategory('rice_white')).toBe(false);
    expect(isLikelyBonelessName('Filet z uda kurczaka bez kości')).toBe(true);
    expect(isLikelyBonelessName('Ćwiartka z kurczaka z kością')).toBe(false);
  });

  it('parses decimal units without space, oblique Polish numerals, and avoids false pan_fry on cold dishes', () => {
    const d1 = parsePolishNaturalLanguage('kurczak 1,5kg');
    expect(d1.weightG).toBe(1500);

    const d2 = parsePolishNaturalLanguage('kanapka z masłem');
    expect(d2.method).toBe('none');

    const d3 = parsePolishNaturalLanguage('sałatka z oliwą');
    expect(d3.method).toBe('none');
  });

  it('keeps single cooked steak out of multi-ingredient hijack and parses coffee milk/tost', () => {
    expect(isMultiIngredientDescription('stek rostbef 250g usmażony na maśle')).toBe(false);
    expect(isMultiIngredientDescription('kanapka z 2 plastrami szynki sopockiej i masłem')).toBe(true);

    const coffee = parsePolishMealDescription('kawa z mlekiem');
    const milk = coffee.ingredients.find((i) => i.searchQuery.includes('mleko'));
    expect(milk).toBeDefined();
    expect(milk!.inferredGrams).toBeLessThanOrEqual(60);

    const toast = parsePolishMealDescription('2 tosty z masłem i szynką');
    expect(toast.ingredients.some((i) => i.searchQuery.includes('tost'))).toBe(true);
  });

  it('updates EU_RWS and excludes sys_water / sys_caffeine / meal_desc_* from habit suggestions', () => {
    expect(EU_RWS.vitamin_d_ug).toBe(15);
    expect(EU_RWS.potassium_mg).toBe(3500);

    const now = new Date(2026, 11, 28, 12, 0, 0).getTime();
    const base = {
      schemaVersion: SCHEMA_VERSION,
      date: '2026-12-27',
      time: '12:00',
      consumedAtMs: now - 86_400_000,
      createdAtMs: now - 86_400_000,
      updatedAtMs: now - 86_400_000,
      deletedAtMs: null,
      deviceId: 'test',
      ean: null,
      brand: null,
      store: null,
      entered_weight_g: 250,
      eaten_weight_g: 250,
      micros_source: 'label' as const,
      source: 'quick' as const,
      totals: {
        kcal: 0,
        protein_g: 0,
        carbs_g: 0,
        sugars_g: 0,
        fiber_g: 0,
        fat_g: 0,
        saturated_fat_g: 0,
        salt_g: 0,
        micros: { water_g: 250 },
      },
    };
    const entries: ChronologicalLogEntry[] = [
      { ...base, entry_id: 'w1', product_id: 'sys_water', name: 'Woda (250 ml)' },
      { ...base, entry_id: 'c1', product_id: 'sys_caffeine', name: 'Espresso (80 mg)' },
      { ...base, entry_id: 'm1', product_id: 'meal_desc_123', name: 'Kanapka' },
    ];
    const sug = computeTemporalSuggestions(entries, now, [], 5);
    expect(sug).toHaveLength(0);

    const profile: UserProfile = {
      schemaVersion: SCHEMA_VERSION,
      targets: {
        kcal: 2400,
        protein_g: 160,
        carbs_g: 260,
        fat_g: 80,
        fiber_g: 42,
        water_ml: 2500,
        caffeine_max_mg: 400,
        sodium_max_mg: 2000,
      },
      updatedAtMs: 0,
    };
    const threeDays: ChronologicalLogEntry[] = ['2026-12-25', '2026-12-26', '2026-12-27'].map((d, idx) => ({
      ...base,
      entry_id: `f_${idx}`,
      date: d,
      consumedAtMs: now - (idx + 1) * 86_400_000,
      product_id: 'pl_ryz_bialy',
      name: riceRaw.name,
      totals: { kcal: 900, protein_g: 40, carbs_g: 120, sugars_g: 2, fiber_g: 10, fat_g: 20, saturated_fat_g: 5, salt_g: 1, micros: { potassium_mg: 900 } },
    }));
    const prof = computeConsumptionProfile(threeDays, profile, now);
    const fiberAlert = prof.alerts.find((a) => a.key === 'fiber_g');
    expect(fiberAlert?.reference).toBe(42);
  });
});
