import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CatalogProduct } from '../../src/contracts/types';
import {
  calculateCookedNutrition,
  type CulinaryReference,
} from '../../src/engines/culinary/engine';

const culinaryRef: CulinaryReference = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/catalog/culinary-reference.json'), 'utf8'),
);

const rostbefRaw: CatalogProduct = {
  product_id: 'usda_174002',
  id: 'usda_174002',
  ean: null,
  name: 'Rostbef wołowy (stek, surowy)',
  brand: null,
  store: null,
  store_tags: [],
  category: 'beef',
  cooking_category: 'beef_steak',
  package_weight_g: null,
  per_100g: {
    kcal: 143,
    protein_g: 23.1,
    carbs_g: 0,
    sugars_g: 0,
    fiber_g: 0,
    fat_g: 5.7,
    saturated_fat_g: 2.2,
    salt_g: 0.14,
  },
  micronutrients: {
    vitamin_b1_mg: 0.08,
    vitamin_b6_mg: 0.62,
    vitamin_b12_ug: 1.5,
    iron_mg: 2.0,
    zinc_mg: 4.2,
    potassium_mg: 340,
    water_g: 70.5,
  },
  micros_source: 'label',
  common_portions: [{ label: '1 stek', grams: 250, unit: 'g', isDefault: true }],
  source: 'usda_fdc',
  is_raw_cookable: true,
};

const chickenQuarterRaw: CatalogProduct = {
  ...rostbefRaw,
  product_id: 'usda_quarter',
  id: 'usda_quarter',
  name: 'Ćwiartka z kurczaka ze skórą (surowa)',
  category: 'poultry',
  cooking_category: 'poultry_thigh_quarter',
  per_100g: { kcal: 211, protein_g: 17.3, carbs_g: 0, sugars_g: 0, fiber_g: 0, fat_g: 15.3, saturated_fat_g: 4.3, salt_g: 0.18 },
};

const porkLoinRaw: CatalogProduct = {
  ...rostbefRaw,
  product_id: 'usda_pork',
  id: 'usda_pork',
  name: 'Schab wieprzowy (surowy)',
  category: 'pork',
  cooking_category: 'pork_loin',
  per_100g: { kcal: 143, protein_g: 21.4, carbs_g: 0, sugars_g: 0, fiber_g: 0, fat_g: 5.7, saturated_fat_g: 2.0, salt_g: 0.13 },
};

const whiteRiceRaw: CatalogProduct = {
  ...rostbefRaw,
  product_id: 'usda_rice',
  id: 'usda_rice',
  name: 'Ryż biały (suchy)',
  category: 'grains_rice_pasta',
  cooking_category: 'rice_white',
  per_100g: { kcal: 365, protein_g: 7.1, carbs_g: 80.0, sugars_g: 0.1, fiber_g: 1.3, fat_g: 0.7, saturated_fat_g: 0.2, salt_g: 0.01 },
  micronutrients: { potassium_mg: 115, magnesium_mg: 25, vitamin_b1_mg: 0.07, water_g: 11.6 },
};

describe('Cooking Yield & Absorption Engine (USDA Rel. 6 + Rel. 2)', () => {
  it('computes user worked example: 220g cooked rostbef pan-fried in butter (medium)', () => {
    const res = calculateCookedNutrition(culinaryRef, {
      product: rostbefRaw,
      enteredWeightG: 220,
      weightMode: 'cooked',
      method: 'pan_fry',
      fatType: 'butter',
      doneness: 'medium',
      breaded: false,
    });

    expect(res.applied).toBe(true);
    // Y_eff = 0.80 + 0.03 * 0.82 = 0.8246 -> raw = 220 / 0.8246 = 266.8 g
    expect(res.yieldFactorEffective).toBeCloseTo(0.8246, 3);
    expect(res.rawWeightG).toBeCloseTo(266.8, 0);
    expect(res.cookedWeightG).toBeCloseTo(220, 0);
    expect(res.waterDeltaG).toBeLessThan(-40);
    expect(res.absorbedFatG).toBeCloseTo(8.0, 0);
    expect(res.absorbedFatKcal).toBeGreaterThan(50);
    expect(res.finalMacros.protein_g).toBeCloseTo(61.7, 0);
    expect(res.finalMacros.kcal).toBeGreaterThan(380);
    expect(res.finalMacros.kcal).toBeLessThan(430);
    // USDA Rel. 6 code 604 retention applied
    expect(res.retentionCode).toBe('604');
    expect(res.retentionFactorsApplied.vitamin_b1_mg).toBeCloseTo(0.7, 2);
    expect(res.retentionFactorsApplied.vitamin_b6_mg).toBeCloseTo(0.6, 2);
    expect(res.retentionFactorsApplied.iron_mg).toBeCloseTo(0.95, 2);
    // Butter adds Vitamin A
    expect(res.finalMicros.vitamin_a_ug).toBeGreaterThan(50);
  });

  it('is bidirectionally invertible (raw -> cooked -> raw) across methods & doneness', () => {
    const cases = [
      { product: rostbefRaw, method: 'pan_fry' as const, fatType: 'butter' as const, doneness: 'rare' as const, breaded: false },
      { product: rostbefRaw, method: 'grill' as const, fatType: 'none' as const, doneness: 'well_done' as const, breaded: false },
      { product: porkLoinRaw, method: 'pan_fry' as const, fatType: 'oil' as const, breaded: true },
      { product: whiteRiceRaw, method: 'boil' as const, fatType: 'none' as const, breaded: false },
    ];
    for (const c of cases) {
      const fwd = calculateCookedNutrition(culinaryRef, { ...c, enteredWeightG: 200, weightMode: 'raw' });
      const rev = calculateCookedNutrition(culinaryRef, { ...c, enteredWeightG: fwd.cookedWeightG, weightMode: 'cooked' });
      expect(rev.rawWeightG).toBeCloseTo(200, 0);
      expect(rev.finalMacros.kcal).toBeCloseTo(fwd.finalMacros.kcal, 0);
      expect(rev.finalMacros.protein_g).toBeCloseTo(fwd.finalMacros.protein_g, 0);
    }
  });

  it('orders beef steak yields monotonically by doneness (rare > medium_rare > medium > well_done)', () => {
    const doneness = ['rare', 'medium_rare', 'medium', 'well_done'] as const;
    const cookedWeights = doneness.map(
      (d) =>
        calculateCookedNutrition(culinaryRef, {
          product: rostbefRaw,
          enteredWeightG: 250,
          weightMode: 'raw',
          method: 'grill',
          fatType: 'none',
          doneness: d,
          breaded: false,
        }).cookedWeightG,
    );
    expect(cookedWeights[0]).toBeGreaterThan(cookedWeights[1]);
    expect(cookedWeights[1]).toBeGreaterThan(cookedWeights[2]);
    expect(cookedWeights[2]).toBeGreaterThan(cookedWeights[3]);
  });

  it('applies Polish 3-stage breading (flour+egg+crumbs) + 8% oil uptake for kotlet schabowy', () => {
    const res = calculateCookedNutrition(culinaryRef, {
      product: porkLoinRaw,
      enteredWeightG: 100,
      weightMode: 'raw',
      method: 'pan_fry',
      fatType: 'oil',
      breaded: true,
    });
    // 100g raw -> ~78g meat + 25g crust + 8g oil = ~111g cooked
    expect(res.cookedWeightG).toBeGreaterThan(105);
    expect(res.cookedWeightG).toBeLessThan(120);
    expect(res.breadingKcal).toBeGreaterThan(90);
    expect(res.absorbedFatG).toBeCloseTo(8.0, 1);
    expect(res.finalMacros.carbs_g).toBeGreaterThan(13);
  });

  it('handles bone-in chicken leg quarter in Air Fryer (28% refuse)', () => {
    const boneIn = calculateCookedNutrition(culinaryRef, {
      product: chickenQuarterRaw,
      enteredWeightG: 300,
      weightMode: 'cooked',
      method: 'air_fryer',
      fatType: 'none',
      breaded: false,
      boneIn: true,
    });
    const boneless = calculateCookedNutrition(culinaryRef, {
      product: chickenQuarterRaw,
      enteredWeightG: 300,
      weightMode: 'cooked',
      method: 'air_fryer',
      fatType: 'none',
      breaded: false,
      boneIn: false,
    });
    expect(boneIn.boneRefuseG).toBeCloseTo(84, 0);
    expect(boneIn.finalMacros.kcal).toBeLessThan(boneless.finalMacros.kcal * 0.75);
  });

  it('hydrates dry white rice (~2.8x weight gain, carbs conserved)', () => {
    const res = calculateCookedNutrition(culinaryRef, {
      product: whiteRiceRaw,
      enteredWeightG: 100,
      weightMode: 'raw',
      method: 'boil',
      fatType: 'none',
      breaded: false,
    });
    expect(res.cookedWeightG).toBeCloseTo(280, 0);
    expect(res.waterDeltaG).toBeCloseTo(180, 0);
    expect(res.finalMacros.carbs_g).toBeCloseTo(80, 0);
  });

  it('caps cooking spray fat at 3g per serving and supports custom pan fat override', () => {
    const sprayHuge = calculateCookedNutrition(culinaryRef, {
      product: rostbefRaw,
      enteredWeightG: 800,
      weightMode: 'raw',
      method: 'pan_fry',
      fatType: 'spray',
      doneness: 'medium',
      breaded: false,
    });
    expect(sprayHuge.absorbedFatG).toBeLessThanOrEqual(3.0);

    const custom = calculateCookedNutrition(culinaryRef, {
      product: rostbefRaw,
      enteredWeightG: 200,
      weightMode: 'raw',
      method: 'pan_fry',
      fatType: 'olive_oil',
      doneness: 'medium',
      breaded: false,
      customFatG: 20,
    });
    // 20g * 0.65 efficiency = 13g absorbed
    expect(custom.absorbedFatG).toBeCloseTo(13, 1);
  });

  it('leaves non-cookable packaged products unchanged', () => {
    const skyr: CatalogProduct = {
      ...rostbefRaw,
      product_id: 'off_skyr',
      id: 'off_skyr',
      name: 'Skyr naturalny',
      cooking_category: 'non_cookable',
      is_raw_cookable: false,
      per_100g: { kcal: 64, protein_g: 12, carbs_g: 4, sugars_g: 4, fiber_g: 0, fat_g: 0, saturated_fat_g: 0, salt_g: 0.1 },
    };
    const res = calculateCookedNutrition(culinaryRef, {
      product: skyr,
      enteredWeightG: 150,
      weightMode: 'raw',
      method: 'pan_fry',
      fatType: 'oil',
      breaded: false,
    });
    expect(res.applied).toBe(false);
    expect(res.finalMacros.kcal).toBeCloseTo(96, 1);
  });
});
