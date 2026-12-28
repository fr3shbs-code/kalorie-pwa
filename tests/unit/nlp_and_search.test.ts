import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CatalogManifest, SearchIndexEntry } from '../../src/contracts/types';
import { parsePolishNaturalLanguage } from '../../src/engines/nlp/parser';
import { buildRoutingTable, routeQueryShards, searchCatalog } from '../../src/engines/search/search';
import { foldPolish } from '../../src/engines/search/text';

const manifest: CatalogManifest = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/catalog/catalog-manifest.json'), 'utf8'),
);
const table = buildRoutingTable(manifest.searchShards);
const shardPathById = new Map(manifest.searchShards.map((s) => [s.id, s.path]));

const fsShardLoader = async (shardId: string): Promise<SearchIndexEntry[]> => {
  const rel = shardPathById.get(shardId);
  if (!rel) return [];
  return JSON.parse(readFileSync(resolve(process.cwd(), 'public/catalog', rel), 'utf8'));
};

describe('Polish Natural Language Parser', () => {
  it('parses prompt example 1: "stek rostbef 250g usmażony na maśle"', () => {
    const r = parsePolishNaturalLanguage('stek rostbef 250g usmażony na maśle');
    expect(r.weightG).toBe(250);
    expect(r.method).toBe('pan_fry');
    expect(r.fatType).toBe('butter');
    expect(r.weightMode).toBe('cooked');
    expect(r.normalizedQuery).toContain('rostbef');
  });

  it('parses prompt example 2: "ćwiartka z kurczaka z air fryera 300g"', () => {
    const r = parsePolishNaturalLanguage('ćwiartka z kurczaka z air fryera 300g');
    expect(r.weightG).toBe(300);
    expect(r.method).toBe('air_fryer');
    expect(r.boneIn).toBe(true);
    expect(r.weightMode).toBe('cooked');
    expect(r.normalizedQuery).toContain('cwiartka');
  });

  it('parses prompt example 3: "drożdżówka z serem Lidl"', () => {
    const r = parsePolishNaturalLanguage('drożdżówka z serem Lidl');
    expect(r.storeHint).toBe('Lidl');
    expect(r.method).toBe('none');
    expect(r.normalizedQuery).toContain('drozdzowka');
    expect(r.normalizedQuery).toContain('serem');
  });

  it('handles comma decimals, doneness, breading, raw mode, and standalone fat products', () => {
    const r1 = parsePolishNaturalLanguage('pierś z kurczaka 1,5 kg pieczona');
    expect(r1.weightG).toBe(1500);
    expect(r1.method).toBe('oven_bake');

    const r2 = parsePolishNaturalLanguage('kotlet schabowy panierowany 180g po usmażeniu');
    expect(r2.weightG).toBe(180);
    expect(r2.breaded).toBe(true);
    expect(r2.method).toBe('pan_fry');
    expect(r2.fatType).toBe('oil');
    expect(r2.weightMode).toBe('cooked');

    const r3 = parsePolishNaturalLanguage('ryż 80 g na sucho');
    expect(r3.weightG).toBe(80);
    expect(r3.weightMode).toBe('raw');

    const r4 = parsePolishNaturalLanguage('masło 10g');
    expect(r4.weightG).toBe(10);
    expect(r4.method).toBe('none');
    expect(r4.normalizedQuery).toContain('maslo');

    const r5 = parsePolishNaturalLanguage('stek wołowy 220g średnio wysmażony na oliwie');
    expect(r5.doneness).toBe('medium');
    expect(r5.fatType).toBe('olive_oil');
  });
});

describe('Polish Folding & Sharded Fuzzy Search against REAL 45,258-product catalog', () => {
  it('folds explicit ł/Ł and all Polish diacritics cleanly', () => {
    expect(foldPolish('Żółć gęślą jaźń ŁÓDŹ')).toBe('zolc gesla jazn lodz');
  });

  it('never routes more than 3 shards across 20 real Polish queries and returns accurate hits', async () => {
    const queries = [
      'rostbef',
      'pierś z kurczaka',
      'cycek', // colloquial synonym -> pierś kurczaka
      'skyr pilos lidl',
      'drożdżówka z serem',
      'ziemniory', // colloquial synonym -> ziemniaki
      'mleko biedra',
      'kabanosy',
      'szamamm',
      'k-classic',
      'pikok',
      'vitanella',
      'jogurt naturalny',
      'płatki owsiane',
      'chleb żytni',
      'rostbefe', // typo tolerance
      'łosoś',
      'schab',
      'coca cola zero',
      'jajko',
    ];
    for (const q of queries) {
      const shards = routeQueryShards(q, table);
      expect(shards.length).toBeLessThanOrEqual(3);
      const res = await searchCatalog(q, table, fsShardLoader, { limit: 10 });
      expect(res.shardsLoaded.length).toBeLessThanOrEqual(3);
      expect(res.results.length, `Expected results for "${q}"`).toBeGreaterThan(0);
    }
  });
});
