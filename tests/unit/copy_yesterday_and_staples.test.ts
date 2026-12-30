import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CulinaryReference } from '../../src/engines/culinary/engine';
import { foldPolish } from '../../src/engines/search/text';
import { DiaryRepository } from '../../src/storage/diaryRepo';
import { POLISH_STAPLE_PRODUCTS, POLISH_STAPLE_SEARCH_ENTRIES } from '../../src/storage/polishStaples';

const culinaryRef: CulinaryReference = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/catalog/culinary-reference.json'), 'utf8'),
);

describe('polishStaples integrity and new staples', () => {
  it('has unique IDs, no duplicate folded aliases, valid cooking categories, and ml units for liquids', () => {
    const ids = new Set<string>();
    const aliases = new Map<string, string>();
    const validCooking = new Set([...Object.keys(culinaryRef.yieldFactors), 'non_cookable']);

    for (const [id, prod] of POLISH_STAPLE_PRODUCTS.entries()) {
      expect(ids.has(id), `duplicate id ${id}`).toBe(false);
      ids.add(id);

      expect(validCooking.has(prod.cooking_category), `invalid cooking_category on ${id}`).toBe(true);
      expect(prod.common_portions.some((p) => p.isDefault), `missing default portion on ${id}`).toBe(true);

      for (const alias of prod.aliases ?? []) {
        const fa = foldPolish(alias);
        expect(
          aliases.has(fa) && aliases.get(fa) !== id,
          `duplicate alias "${alias}" (${fa}): ${aliases.get(fa)} vs ${id}`,
        ).toBe(false);
        aliases.set(fa, id);
      }

      if (prod.category === 'beverages') {
        expect(prod.default_unit, `expected ml unit for beverage ${id}`).toBe('ml');
      }
      for (const pt of prod.common_portions) {
        if (/\d+\s*ml\b/i.test(pt.label)) {
          expect(pt.unit, `expected ml portion unit on ${id} (${pt.label})`).toBe('ml');
        }
      }
    }

    expect(POLISH_STAPLE_SEARCH_ENTRIES.length).toBe(POLISH_STAPLE_PRODUCTS.size);
  });

  it('includes key newly added Polish staples with accurate metadata', () => {
    const woda = POLISH_STAPLE_PRODUCTS.get('pl_woda');
    expect(woda).toBeDefined();
    expect(woda!.per_100g.kcal).toBe(0);
    expect(woda!.micronutrients.water_g).toBe(100);
    expect(woda!.default_unit).toBe('ml');

    const ziemniaki = POLISH_STAPLE_PRODUCTS.get('pl_ziemniaki');
    expect(ziemniaki).toBeDefined();
    expect(ziemniaki!.cooking_category).toBe('potato');
    expect(ziemniaki!.aliases).toContain('pyry');
    expect(ziemniaki!.aliases).toContain('kartofle');

    expect(POLISH_STAPLE_PRODUCTS.get('pl_kasza_gryczana')?.cooking_category).toBe('groats_buckwheat');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_kasza_jaglana')?.cooking_category).toBe('groats_millet');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_kasza_peczak')?.cooking_category).toBe('groats_barley');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_ryz_brazowy')?.cooking_category).toBe('rice_brown');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_losos')?.cooking_category).toBe('fish_fatty');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_dorsz')?.cooking_category).toBe('fish_lean');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_piers_indyka')?.cooking_category).toBe('turkey_breast');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_udo_kurczaka')?.cooking_category).toBe('poultry_thigh_quarter');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_schab')?.cooking_category).toBe('pork_loin');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_wolowina_mielona')?.cooking_category).toBe('beef_ground_medium');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_mleko_32')?.default_unit).toBe('ml');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_mleko_15')?.default_unit).toBe('ml');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_sok_pomaranczowy')?.default_unit).toBe('ml');
    expect(POLISH_STAPLE_PRODUCTS.get('pl_napoj_owsiany')?.default_unit).toBe('ml');
  });
});

describe('DiaryRepository.copyEntriesToDate', () => {
  it('copies entries preserving time, macros, micros, cooking, note, with fresh IDs and skips deleted', async () => {
    const repo = new DiaryRepository(`test_copy_${Date.now()}_${Math.random()}`);
    const e1 = await repo.addEntry({
      date: '2026-12-29',
      time: '08:15',
      product_id: 'pl_platki_owsiane',
      ean: null,
      name: 'Płatki owsiane (górskie)',
      brand: null,
      store: null,
      entered_weight_g: 60,
      eaten_weight_g: 60,
      portion_label: '1 porcja (60g)',
      note: 'z cynamonem',
      totals: {
        kcal: 227.4,
        protein_g: 7.9,
        carbs_g: 40.6,
        sugars_g: 0.6,
        fiber_g: 6.1,
        fat_g: 3.9,
        saturated_fat_g: 0.7,
        salt_g: 0.01,
        micros: { magnesium_mg: 82.8 },
      },
      micros_source: 'label',
      source: 'search',
    });
    const e2 = await repo.addEntry({
      date: '2026-12-29',
      time: '13:30',
      product_id: 'pl_piers_kurczaka',
      ean: null,
      name: 'Pierś z kurczaka (surowa)',
      brand: null,
      store: null,
      entered_weight_g: 200,
      eaten_weight_g: 150,
      cooking: {
        method: 'pan_fry',
        fatType: 'olive_oil',
        breaded: false,
        weightMode: 'raw',
        rawWeightG: 200,
        cookedWeightG: 150,
        absorbedFatG: 5,
        breadingG: 0,
      },
      totals: {
        kcal: 272,
        protein_g: 43,
        carbs_g: 0,
        sugars_g: 0,
        fiber_g: 0,
        fat_g: 10.2,
        saturated_fat_g: 2.1,
        salt_g: 0.26,
        micros: { potassium_mg: 550 },
      },
      micros_source: 'label',
      source: 'search',
    });
    await repo.softDeleteEntry(e2.entry_id);

    const prevEntries = await repo.getEntriesByDate('2026-12-29');
    expect(prevEntries).toHaveLength(1);

    const copied = await repo.copyEntriesToDate(prevEntries, '2026-12-30');
    expect(copied).toHaveLength(1);
    expect(copied[0].entry_id).not.toBe(e1.entry_id);
    expect(copied[0].date).toBe('2026-12-30');
    expect(copied[0].time).toBe('08:15');
    expect(copied[0].note).toBe('z cynamonem');
    expect(copied[0].totals.kcal).toBe(227.4);
    expect(copied[0].totals.micros.magnesium_mg).toBe(82.8);
    expect(copied[0].source).toBe('duplicate');

    const todayEntries = await repo.getEntriesByDate('2026-12-30');
    expect(todayEntries).toHaveLength(1);
  });
});
