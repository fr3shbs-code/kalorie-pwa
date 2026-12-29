/**
 * Cooking Yield & Absorption Engine (Culinary Physics).
 *
 * Model (USDA Cooking Yields Rel. 2 + USDA Nutrient Retention Factors Rel. 6 +
 * FAO Bognár 2002 fat uptake + Polish 3-stage breading standard):
 *
 *   Y_eff = Y_base + b_cooked + f_abs * w_fat_solids
 *   raw  -> cooked :  W_cooked = W_raw * Y_eff
 *   cooked -> raw  :  W_raw    = W_cooked / Y_eff
 *
 *   m_fat     = W_raw * f_abs                (grams of cooking fat product absorbed)
 *   m_bread_j = W_raw * u_j                  (flour 5 %, egg 15 %, crumbs 15 % of raw weight)
 *   ΔF_render = W_raw * intrinsicFatChangePct/100  (≤ 0, clamped so base fat ≥ 0)
 *
 *   Macro_total = base(W_raw) [+ ΔF_render on fat, 9·ΔF_render on kcal] + fat(m_fat) + Σ bread_j
 *   Micro_k     = base_k(W_raw) · R_k + fat_k(m_fat) + Σ bread_jk · R_k
 *   Water       = base_water(W_raw) + W_raw·(Y_base − 1) − ΔF_render  (+ fat/bread water)
 *
 * The product's per_100g values are interpreted as RAW values for cookable categories.
 * Bone-in (e.g. chicken quarter): boneRefusePct of the weighed mass is inedible.
 */
import type {
  CatalogProduct,
  CookingFatType,
  CookingMethod,
  MacroPer100g,
  MeatDoneness,
  MicroKey,
  Micronutrients,
  NutrientTotals,
  WeightMode,
} from '../../contracts/types';
import { MACRO_KEYS, MICRO_KEYS } from '../../contracts/types';

/* ------------------------------------------------------------------ */
/* Reference data shape (public/catalog/culinary-reference.json)       */
/* ------------------------------------------------------------------ */

export interface MethodYield {
  yieldBase: number;
  moistureChangePct: number;
  intrinsicFatChangePct: number;
  retnCode: string;
  breadedRetnCode?: string;
}

export interface MethodEntry extends Partial<MethodYield> {
  byDoneness?: Record<MeatDoneness, MethodYield>;
  defaultDoneness?: MeatDoneness;
}

export interface YieldCategory {
  labelPl: string;
  foodFatClass: 'lean_meat' | 'fatty_meat' | 'potato' | 'vegetable' | 'grain' | string;
  supportsDoneness: boolean;
  boneRefusePct: number;
  methods: Partial<Record<Exclude<CookingMethod, 'none'>, MethodEntry>>;
}

export interface FatProfile {
  labelPl: string;
  usdaFdcId: number | null;
  solidsFraction: number;
  per_100g: MacroPer100g;
  micronutrients: Micronutrients;
}

export interface BreadingComponent {
  id: string;
  labelPl: string;
  rawUptakeFraction: number;
  usdaFdcId: number;
  per_100g: MacroPer100g;
  micronutrients: Micronutrients;
}

export interface CulinaryReference {
  schemaVersion: string;
  yieldFactors: Record<string, YieldCategory>;
  fatAbsorption: {
    dryMethods: string[];
    sprayFraction: number;
    sprayCapGPerServing: number;
    panFryUnbreaded: Record<string, number>;
    panFryBreaded: number;
    airFryerNoFat: number;
    airFryerWithFat: number;
    airFryerBreadedWithFat: number;
    ovenBakeWithFat: number;
    customFatPanEfficiency: number;
  };
  cookingFats: Record<CookingFatType, FatProfile>;
  breading: {
    labelPl: string;
    rawPickupFraction: number;
    cookedCrustFactor: number;
    oilAbsorptionFraction: number;
    components: BreadingComponent[];
  };
  retentionFactors: Record<string, { retnDesc: string; factors: Partial<Record<MicroKey, number>> }>;
  unlistedNutrientRetentionDefaults: Record<'dry_or_fry' | 'boil_drained' | 'steam', Partial<Record<MicroKey, number>>>;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export interface CookingInput {
  product: Pick<CatalogProduct, 'per_100g' | 'micronutrients' | 'cooking_category' | 'is_raw_cookable' | 'name'>;
  enteredWeightG: number;
  weightMode: WeightMode;
  method: CookingMethod;
  fatType: CookingFatType;
  doneness?: MeatDoneness;
  breaded: boolean;
  boneIn?: boolean;
  /** Explicit grams of fat put into the pan (overrides the absorption table). */
  customFatG?: number;
}

export interface CookingCalculationResult {
  applied: boolean;
  category: string | null;
  categoryLabel: string | null;
  method: CookingMethod;
  doneness: MeatDoneness | null;
  rawWeightG: number;
  cookedWeightG: number;
  /** Weighed mass including bone (if boneIn). */
  weighedWeightG: number;
  edibleRawWeightG: number;
  boneRefuseG: number;
  yieldFactorBase: number;
  yieldFactorEffective: number;
  waterDeltaG: number;
  intrinsicFatRenderedG: number;
  absorbedFatG: number;
  absorbedFatKcal: number;
  absorbedFatLabel: string | null;
  breadingRawG: number;
  breadingCookedG: number;
  breadingKcal: number;
  baseKcal: number;
  finalMacros: MacroPer100g;
  finalMicros: Micronutrients;
  /** Nutrients per 100 g of the cooked dish (useful for display). */
  per100gCooked: MacroPer100g;
  retentionCode: string | null;
  retentionDescription: string | null;
  retentionFactorsApplied: Partial<Record<MicroKey, number>>;
  notes: string[];
}

export const METHOD_LABELS_PL: Record<CookingMethod, string> = {
  none: 'Bez obróbki',
  pan_fry: 'Patelnia',
  air_fryer: 'Air Fryer',
  oven_bake: 'Piekarnik',
  boil: 'Gotowanie',
  steam: 'Na parze',
  grill: 'Grill',
};

export const FAT_LABELS_PL: Record<CookingFatType, string> = {
  none: 'Bez tłuszczu',
  oil: 'Olej',
  olive_oil: 'Oliwa',
  butter: 'Masło',
  lard: 'Smalec',
  spray: 'Spray',
};

export const DONENESS_LABELS_PL: Record<MeatDoneness, string> = {
  rare: 'Krwisty',
  medium_rare: 'Medium rare',
  medium: 'Medium',
  well_done: 'Wysmażony',
};

const round = (v: number, d = 1) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

function emptyMacros(): MacroPer100g {
  return { kcal: 0, protein_g: 0, carbs_g: 0, sugars_g: 0, fiber_g: 0, fat_g: 0, saturated_fat_g: 0, salt_g: 0 };
}

function addScaled(target: MacroPer100g, src: MacroPer100g, grams: number) {
  const k = grams / 100;
  for (const key of MACRO_KEYS) target[key] += (src[key] ?? 0) * k;
}

function addMicrosScaled(target: Micronutrients, src: Micronutrients, grams: number, retention?: (k: MicroKey) => number) {
  const f = grams / 100;
  for (const key of MICRO_KEYS) {
    const v = src[key];
    if (v === undefined || v === null) continue;
    const r = retention ? retention(key) : 1;
    target[key] = (target[key] ?? 0) + v * f * r;
  }
}

function methodGroup(method: CookingMethod): 'dry_or_fry' | 'boil_drained' | 'steam' {
  if (method === 'boil') return 'boil_drained';
  if (method === 'steam') return 'steam';
  return 'dry_or_fry';
}

export function isCookableCategory(ref: CulinaryReference, cat: string | null | undefined): boolean {
  return !!cat && cat !== 'non_cookable' && !!ref.yieldFactors[cat];
}

export function availableMethods(ref: CulinaryReference, cat: string | null | undefined): CookingMethod[] {
  if (!isCookableCategory(ref, cat)) return ['none'];
  return ['none', ...(Object.keys(ref.yieldFactors[cat!].methods) as CookingMethod[])];
}

export function isLikelyBonelessName(name: string): boolean {
  return /\b(?:b\/k|bez\s+kosci|bez\s+kości|filet|piers|pierś|polędwicz|poledwicz)\b/i.test(name);
}

const BREADABLE_CATEGORIES = new Set([
  'poultry_breast',
  'poultry_thigh_quarter',
  'pork_loin',
  'pork_chop',
  'beef_steak',
  'fish_lean',
  'fish_fatty',
  'veg_firm',
]);

export function isBreadableCategory(cat: string | null | undefined): boolean {
  return !!cat && BREADABLE_CATEGORIES.has(cat);
}

export function resolveMethodYield(
  ref: CulinaryReference,
  cat: string,
  method: Exclude<CookingMethod, 'none'>,
  doneness?: MeatDoneness,
): { y: MethodYield; doneness: MeatDoneness | null } | null {
  const entry = ref.yieldFactors[cat]?.methods[method];
  if (!entry) return null;
  if (entry.byDoneness) {
    const d = doneness && entry.byDoneness[doneness] ? doneness : entry.defaultDoneness ?? 'medium';
    return { y: entry.byDoneness[d], doneness: d };
  }
  if (entry.yieldBase === undefined) return null;
  return {
    y: {
      yieldBase: entry.yieldBase,
      moistureChangePct: entry.moistureChangePct ?? 0,
      intrinsicFatChangePct: entry.intrinsicFatChangePct ?? 0,
      retnCode: entry.retnCode ?? '',
      breadedRetnCode: entry.breadedRetnCode,
    },
    doneness: null,
  };
}

/** Fraction of cooking-fat product absorbed per gram of raw food. */
export function fatAbsorptionFraction(
  ref: CulinaryReference,
  foodFatClass: string,
  method: CookingMethod,
  fatType: CookingFatType,
  breaded: boolean,
): number {
  const fa = ref.fatAbsorption;
  if (fatType === 'none') return 0;
  if (fatType === 'spray') {
    return method === 'boil' || method === 'steam' ? 0 : fa.sprayFraction;
  }
  switch (method) {
    case 'pan_fry':
      return breaded ? fa.panFryBreaded : fa.panFryUnbreaded[foodFatClass] ?? fa.panFryUnbreaded.default;
    case 'air_fryer':
      return breaded ? fa.airFryerBreadedWithFat : fa.airFryerWithFat;
    case 'oven_bake':
      return fa.ovenBakeWithFat;
    case 'grill':
      // brushing the grill/meat with fat — same light coating as oven
      return fa.ovenBakeWithFat;
    case 'boil':
    case 'steam':
    case 'none':
    default:
      return 0;
  }
}

export function calculateCookedNutrition(ref: CulinaryReference, input: CookingInput): CookingCalculationResult {
  const notes: string[] = [];
  const weighed = Math.max(0, Number.isFinite(input.enteredWeightG) ? input.enteredWeightG : 0);
  const p = input.product;
  const cat = String(p.cooking_category ?? '');
  const cookable = isCookableCategory(ref, cat) && input.method !== 'none';

  if (!cookable) {
    const macros = emptyMacros();
    addScaled(macros, p.per_100g, weighed);
    const micros: Micronutrients = {};
    addMicrosScaled(micros, p.micronutrients ?? {}, weighed);
    if (input.method !== 'none' && !isCookableCategory(ref, cat)) {
      notes.push('Produkt gotowy do spożycia — obróbka nie zmienia wartości (etykieta dotyczy produktu w tej postaci).');
    }
    return finalize({
      applied: false,
      category: isCookableCategory(ref, cat) ? cat : null,
      categoryLabel: isCookableCategory(ref, cat) ? ref.yieldFactors[cat].labelPl : null,
      method: 'none',
      doneness: null,
      rawWeightG: weighed,
      cookedWeightG: weighed,
      weighedWeightG: weighed,
      edibleRawWeightG: weighed,
      boneRefuseG: 0,
      yieldFactorBase: 1,
      yieldFactorEffective: 1,
      waterDeltaG: 0,
      intrinsicFatRenderedG: 0,
      absorbedFatG: 0,
      absorbedFatKcal: 0,
      absorbedFatLabel: null,
      breadingRawG: 0,
      breadingCookedG: 0,
      breadingKcal: 0,
      baseKcal: macros.kcal,
      finalMacros: macros,
      finalMicros: micros,
      retentionCode: null,
      retentionDescription: null,
      retentionFactorsApplied: {},
      notes,
    });
  }

  const yc = ref.yieldFactors[cat];
  const resolved = resolveMethodYield(ref, cat, input.method as Exclude<CookingMethod, 'none'>, input.doneness);
  if (!resolved) throw new Error(`Brak współczynnika dla ${cat}/${input.method}`);
  const { y, doneness } = resolved;

  const breaded = !!input.breaded;
  const fatProfile = ref.cookingFats[input.fatType] ?? ref.cookingFats.none;
  const solids = fatProfile.solidsFraction ?? 1;
  const fAbsTable = fatAbsorptionFraction(ref, yc.foodFatClass, input.method, input.fatType, breaded);
  const bCooked = breaded ? ref.breading.cookedCrustFactor : 0;

  // Bone refuse
  const boneFrac = input.boneIn && yc.boneRefusePct > 0 ? yc.boneRefusePct / 100 : 0;
  if (input.boneIn && yc.boneRefusePct <= 0) notes.push('Ta kategoria nie ma kości — zignorowano opcję „z kością”.');
  const edibleWeighed = weighed * (1 - boneFrac);
  const boneRefuseG = weighed - edibleWeighed;

  // Custom fat (grams put in the pan) -> 0 explicitly disables table fat absorption!
  const customFat =
    input.customFatG !== undefined && Number.isFinite(input.customFatG) && input.customFatG >= 0 && input.fatType !== 'none'
      ? input.customFatG
      : undefined;

  let rawW: number;
  let mFat: number;
  let yEff: number;
  if (customFat !== undefined) {
    // Eggs (scrambled/omelette) and spray are effectively 100% consumed; meats leave fat in the pan (0.65)
    const eff = cat === 'eggs' || input.fatType === 'spray' ? 1 : ref.fatAbsorption.customFatPanEfficiency;
    mFat = customFat * eff;
    if (input.weightMode === 'raw') {
      rawW = edibleWeighed;
    } else {
      // cooked = raw*(Y_base + b) + mFat*solids  ->  raw = (cooked - mFat*solids) / (Y_base + b)
      rawW = Math.max(0, (edibleWeighed - mFat * solids) / (y.yieldBase + bCooked));
    }
    yEff = rawW > 0 ? y.yieldBase + bCooked + (mFat * solids) / rawW : y.yieldBase + bCooked;
  } else {
    yEff = y.yieldBase + bCooked + fAbsTable * solids;
    rawW = input.weightMode === 'raw' ? edibleWeighed : edibleWeighed / yEff;
    mFat = rawW * fAbsTable;
    if (input.fatType === 'spray' && mFat > ref.fatAbsorption.sprayCapGPerServing) {
      mFat = ref.fatAbsorption.sprayCapGPerServing;
      // recompute with the cap: Y_eff depends on rawW
      if (input.weightMode === 'cooked') {
        rawW = Math.max(0, (edibleWeighed - mFat * solids) / (y.yieldBase + bCooked));
      }
      yEff = rawW > 0 ? y.yieldBase + bCooked + (mFat * solids) / rawW : yEff;
      notes.push(`Spray: limit ${ref.fatAbsorption.sprayCapGPerServing} g tłuszczu na porcję.`);
    }
  }
  const cookedW = rawW * yEff;

  // Intrinsic fat rendering (g per 100 g raw), clamped so that base fat >= 0
  const baseFatG = (p.per_100g.fat_g * rawW) / 100;
  let rendered = (rawW * Math.min(0, y.intrinsicFatChangePct)) / 100; // <= 0
  if (-rendered > baseFatG) rendered = -baseFatG;
  const satRatio = p.per_100g.fat_g > 0 ? p.per_100g.saturated_fat_g / p.per_100g.fat_g : 0;

  // Retention (prefer breadedRetnCode when breaded and available)
  const effectiveRetnCode = breaded && y.breadedRetnCode && ref.retentionFactors[y.breadedRetnCode]
    ? y.breadedRetnCode
    : y.retnCode;
  const retn = ref.retentionFactors[effectiveRetnCode];
  const defaults = ref.unlistedNutrientRetentionDefaults[methodGroup(input.method)] ?? {};
  const retentionApplied: Partial<Record<MicroKey, number>> = {};
  const retention = (k: MicroKey): number => {
    if (k === 'water_g' || k === 'caffeine_mg') return 1;
    const r = retn?.factors[k] ?? defaults[k] ?? 1;
    retentionApplied[k] = r;
    return r;
  };

  // Base food
  const macros = emptyMacros();
  addScaled(macros, p.per_100g, rawW);
  macros.fat_g += rendered;
  macros.saturated_fat_g += rendered * satRatio;
  macros.kcal += 9 * rendered;
  const baseKcal = macros.kcal;
  const micros: Micronutrients = {};
  addMicrosScaled(micros, p.micronutrients ?? {}, rawW, retention);

  // Water balance of the base food (do NOT fabricate water_g if base product has none)
  const waterDelta = rawW * (y.yieldBase - 1) - rendered;
  const hasBaseWater = typeof p.micronutrients?.water_g === 'number';
  if (hasBaseWater) {
    const rawWater = (p.micronutrients!.water_g! * rawW) / 100;
    micros.water_g = Math.max(0, rawWater + waterDelta);
  }

  // Absorbed cooking fat (its own water evaporates -> only lipid solids stay)
  let absorbedFatKcal = 0;
  if (mFat > 0) {
    const before = macros.kcal;
    addScaled(macros, fatProfile.per_100g, mFat);
    absorbedFatKcal = macros.kcal - before;
    const fatMicros = { ...fatProfile.micronutrients, water_g: 0 };
    addMicrosScaled(micros, fatMicros, mFat);
  }

  // Breading
  let breadingRawG = 0;
  let breadingKcal = 0;
  if (breaded) {
    const before = macros.kcal;
    for (const comp of ref.breading.components) {
      const g = rawW * comp.rawUptakeFraction;
      breadingRawG += g;
      addScaled(macros, comp.per_100g, g);
      const compMicros = { ...comp.micronutrients };
      // egg water mostly evaporates during frying: the crust keeps b_cooked * raw mass in total
      delete compMicros.water_g;
      addMicrosScaled(micros, compMicros, g, retention);
    }
    breadingKcal = macros.kcal - before;
    micros.water_g = (micros.water_g ?? 0) + Math.max(0, rawW * bCooked - breadingSolids(ref, rawW));
  }

  if (breaded && input.fatType === 'none' && input.method === 'pan_fry') {
    notes.push('Panierka bez tłuszczu na patelni — przyjęto brak wchłoniętego tłuszczu.');
  }
  if (input.weightMode === 'cooked') {
    notes.push(`Waga po obróbce ${round(weighed)} g → surowa masa jadalna ≈ ${round(rawW)} g.`);
  } else {
    notes.push(`Waga surowa ${round(weighed)} g → na talerzu ≈ ${round(cookedW)} g.`);
  }

  return finalize({
    applied: true,
    category: cat,
    categoryLabel: yc.labelPl,
    method: input.method,
    doneness,
    rawWeightG: rawW + (input.weightMode === 'raw' ? boneRefuseG : 0),
    cookedWeightG: cookedW,
    weighedWeightG: weighed,
    edibleRawWeightG: rawW,
    boneRefuseG,
    yieldFactorBase: y.yieldBase,
    yieldFactorEffective: yEff,
    waterDeltaG: waterDelta,
    intrinsicFatRenderedG: rendered,
    absorbedFatG: mFat,
    absorbedFatKcal,
    absorbedFatLabel: mFat > 0 ? fatProfile.labelPl : null,
    breadingRawG,
    breadingCookedG: rawW * bCooked,
    breadingKcal,
    baseKcal,
    finalMacros: macros,
    finalMicros: micros,
    retentionCode: y.retnCode || null,
    retentionDescription: retn?.retnDesc ?? null,
    retentionFactorsApplied: retentionApplied,
    notes,
  });
}

function breadingSolids(ref: CulinaryReference, rawW: number): number {
  let solids = 0;
  for (const c of ref.breading.components) {
    const water = c.micronutrients.water_g ?? 0;
    solids += rawW * c.rawUptakeFraction * (1 - water / 100);
  }
  return solids;
}

function finalize(r: Omit<CookingCalculationResult, 'per100gCooked'>): CookingCalculationResult {
  const m = r.finalMacros;
  for (const k of MACRO_KEYS) m[k] = Math.max(0, round(m[k], k === 'kcal' ? 1 : 2));
  for (const k of MICRO_KEYS) {
    const v = r.finalMicros[k];
    if (v !== undefined) r.finalMicros[k] = Math.max(0, round(v, 3));
  }
  const per100: MacroPer100g = emptyMacros();
  if (r.cookedWeightG > 0) for (const k of MACRO_KEYS) per100[k] = round((m[k] / r.cookedWeightG) * 100, 2);
  return {
    ...r,
    rawWeightG: round(r.rawWeightG, 1),
    cookedWeightG: round(r.cookedWeightG, 1),
    edibleRawWeightG: round(r.edibleRawWeightG, 1),
    boneRefuseG: round(r.boneRefuseG, 1),
    yieldFactorEffective: round(r.yieldFactorEffective, 4),
    waterDeltaG: round(r.waterDeltaG, 1),
    intrinsicFatRenderedG: round(r.intrinsicFatRenderedG, 2),
    absorbedFatG: round(r.absorbedFatG, 2),
    absorbedFatKcal: round(r.absorbedFatKcal, 1),
    breadingRawG: round(r.breadingRawG, 1),
    breadingCookedG: round(r.breadingCookedG, 1),
    breadingKcal: round(r.breadingKcal, 1),
    baseKcal: round(r.baseKcal, 1),
    per100gCooked: per100,
  };
}

/** Converts a cooking result into frozen diary totals. */
export function toNutrientTotals(r: CookingCalculationResult): NutrientTotals {
  return { ...r.finalMacros, micros: { ...r.finalMicros } };
}

/** Simple non-cooked scaling helper (used for ready-to-eat products & composite meals). */
export function scaleProduct(
  product: Pick<CatalogProduct, 'per_100g' | 'micronutrients'>,
  grams: number,
): NutrientTotals {
  const m = emptyMacros();
  addScaled(m, product.per_100g, grams);
  const micros: Micronutrients = {};
  addMicrosScaled(micros, product.micronutrients ?? {}, grams);
  for (const k of MACRO_KEYS) m[k] = round(m[k], k === 'kcal' ? 1 : 2);
  for (const k of MICRO_KEYS) if (micros[k] !== undefined) micros[k] = round(micros[k]!, 3);
  return { ...m, micros };
}

export function sumTotals(list: NutrientTotals[]): NutrientTotals {
  const m = emptyMacros();
  const micros: Micronutrients = {};
  for (const t of list) {
    for (const k of MACRO_KEYS) m[k] += t[k] ?? 0;
    for (const k of MICRO_KEYS) {
      const v = t.micros?.[k];
      if (v !== undefined) micros[k] = (micros[k] ?? 0) + v;
    }
  }
  for (const k of MACRO_KEYS) m[k] = round(m[k], k === 'kcal' ? 1 : 2);
  for (const k of MICRO_KEYS) if (micros[k] !== undefined) micros[k] = round(micros[k]!, 3);
  return { ...m, micros };
}
