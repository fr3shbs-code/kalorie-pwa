/**
 * Sharded Catalog Repository — never loads a monolithic database.json.
 *
 * Read path:
 *   1. In-memory bounded LRU cache (<= 15 MB total; <=12 search, <=16 detail, <=12 EAN shards)
 *   2. IndexedDB `shard_cache` (<= 80 MB LRU)
 *   3. HTTP fetch from `/catalog/<path>` (or injected fetchImpl / Drive catalog)
 *
 * Transparently merges user custom products and non-destructive label overrides.
 */
import type {
  CatalogManifest,
  CatalogProduct,
  DetailShard,
  EanShard,
  ProductOverride,
  SearchIndexEntry,
} from '../contracts/types';
import { SCHEMA_VERSION } from '../contracts/types';
import type { CulinaryReference } from '../engines/culinary/engine';
import {
  buildRoutingTable,
  rankEntries,
  prepareQuery,
  routeQueryShards,
  type RoutingTable,
  type SearchOptions,
  type SearchResult,
} from '../engines/search/search';
import { foldPolish } from '../engines/search/text';
import {
  getAppDB,
  getIdbShardStats,
  IDB_SHARD_CACHE_MAX_BYTES,
  putShardWithLru,
  type AppDB,
} from './db';
import { BoundedLruCache } from './lru';
import { POLISH_STAPLE_PRODUCTS, POLISH_STAPLE_SEARCH_ENTRIES } from './polishStaples';

export const RAM_LIMIT_BYTES = 15 * 1024 * 1024; // 15 MB hard ceiling

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CatalogMemoryStats {
  inMemoryBytes: number;
  maxRamBytes: number;
  inMemoryShards: { search: number; details: number; ean: number };
  loadedShardIds: { search: string[]; details: string[]; ean: string[] };
  networkFetches: { search: number; details: number; ean: number };
  idbShardCount: number;
  idbShardBytes: number;
  maxIdbBytes: number;
}

export type BarcodeLookupResult =
  | { status: 'found'; product: CatalogProduct; hasOverride: boolean; source: 'custom' | 'local_shard' | 'openfoodfacts_live'; shardsLoaded: number }
  | { status: 'scale_barcode'; ean: string; prefix: string; note: string }
  | { status: 'invalid_checksum'; ean: string }
  | { status: 'rate_limited'; ean: string; retryAfterMs: number }
  | { status: 'offline'; ean: string }
  | { status: 'network_error'; ean: string }
  | { status: 'not_found'; ean: string };

/** Mirror of etl/common.py::is_valid_gtin_checksum */
export function isValidGtinChecksum(digits: string): boolean {
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return false;
  const check = Number(digits[digits.length - 1]);
  let sum = 0;
  for (let i = 0; i < digits.length - 1; i++) {
    const d = Number(digits[digits.length - 2 - i]);
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === check;
}

export function isPolishScaleBarcode(digits: string): boolean {
  return /^2[0-9]{12}$/.test(digits);
}

/** Mirror of etl/common.py::resolve_ean_shard_id */
export function resolveEanShardId(ean: string, eanPrefixMap: Map<string, string>): string | null {
  for (const len of [5, 4, 3]) {
    if (ean.length >= len) {
      const sid = eanPrefixMap.get(ean.slice(0, len));
      if (sid) return sid;
    }
  }
  return eanPrefixMap.get('other') ?? null;
}

export function applyProductOverride(base: CatalogProduct, ov: ProductOverride | null | undefined): CatalogProduct {
  if (!ov || ov.deletedAtMs) return base;
  const p = ov.patch;
  return {
    ...base,
    name: p.name ?? base.name,
    brand: p.brand !== undefined ? p.brand : base.brand,
    store_tags: p.store_tags ?? base.store_tags,
    store: p.store_tags ? p.store_tags[0] ?? null : base.store,
    package_weight_g: p.package_weight_g !== undefined ? p.package_weight_g : base.package_weight_g,
    common_portions: p.common_portions ?? base.common_portions,
    category: p.category ?? base.category,
    cooking_category: p.cooking_category ?? base.cooking_category,
    per_100g: p.per_100g ? { ...base.per_100g, ...p.per_100g } : base.per_100g,
    micronutrients: p.micronutrients ? { ...base.micronutrients, ...p.micronutrients } : base.micronutrients,
  };
}

export class CatalogRepository {
  private manifest: CatalogManifest | null = null;
  private culinaryRef: CulinaryReference | null = null;
  private manifestPromise: Promise<CatalogManifest> | null = null;
  private culinaryRefPromise: Promise<CulinaryReference> | null = null;
  private readonly searchInFlight = new Map<string, Promise<SearchIndexEntry[]>>();
  private readonly detailInFlight = new Map<string, Promise<DetailShard>>();
  private readonly eanInFlight = new Map<string, Promise<EanShard>>();
  private customProductsCache: (CatalogProduct & { updatedAtMs: number; deletedAtMs?: number | null })[] | null = null;
  private overridesCache: ProductOverride[] | null = null;
  private routingTable: RoutingTable | null = null;
  private eanPrefixMap = new Map<string, string>();
  private searchMetaById = new Map<string, { path: string; sha256: string; bytes: number }>();
  private detailMetaById = new Map<string, { path: string; sha256: string; bytes: number }>();
  private eanMetaById = new Map<string, { path: string; sha256: string; bytes: number }>();

  // Hard RAM budget split across the 3 shard layers (sum <= 15 MB)
  private readonly searchLru = new BoundedLruCache<SearchIndexEntry[]>(12, 5 * 1024 * 1024);
  private readonly detailLru = new BoundedLruCache<DetailShard>(16, 6 * 1024 * 1024);
  private readonly eanLru = new BoundedLruCache<EanShard>(12, 3 * 1024 * 1024);

  // Small bounded helper index (<=2000 entries): product_id -> detailShardId
  private readonly knownDetailShard = new Map<string, string>();
  private readonly networkFetches = { search: 0, details: 0, ean: 0 };

  invalidateUserCatalogCache(): void {
    this.customProductsCache = null;
    this.overridesCache = null;
  }

  private async fetchWithTimeout(url: string, timeoutMs = 10_000): Promise<Response> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      return await this.fetchImpl(url, controller ? { signal: controller.signal } : undefined);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private rememberDetailShard(productId: string, shardId: string): void {
    if (this.knownDetailShard.has(productId)) this.knownDetailShard.delete(productId);
    this.knownDetailShard.set(productId, shardId);
    if (this.knownDetailShard.size > 2000) {
      const oldest = this.knownDetailShard.keys().next().value;
      if (oldest !== undefined) this.knownDetailShard.delete(oldest);
    }
  }

  private async touchShardLastUsed(db: AppDB, key: string): Promise<void> {
    try {
      const tx = db.transaction('shard_cache', 'readwrite');
      const existing = await tx.store.get(key);
      if (existing) {
        existing.lastUsedAt = Date.now();
        await tx.store.put(existing);
      }
      await tx.done;
    } catch {
      // ignore non-critical LRU timestamp refresh failures
    }
  }

  // Rate limiter for OpenFoodFacts live fallback: max 15 req / 60s
  private readonly offRequestTimestamps: number[] = [];

  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly dbName: string;
  private readonly idbMaxBytes: number;

  constructor(opts: { baseUrl?: string; fetchImpl?: FetchLike; dbName?: string; idbMaxBytes?: number } = {}) {
    const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) ? import.meta.env.BASE_URL : '/';
    const defaultCatalogUrl = `${base.replace(/\/$/, '')}/catalog`;
    this.baseUrl = (opts.baseUrl ?? defaultCatalogUrl).replace(/\/$/, '');
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.dbName = opts.dbName ?? 'CalorieTrackerDB';
    this.idbMaxBytes = opts.idbMaxBytes ?? IDB_SHARD_CACHE_MAX_BYTES;
  }

  private async db(): Promise<AppDB> {
    return getAppDB(this.dbName);
  }

  async getManifest(): Promise<CatalogManifest> {
    if (this.manifest) return this.manifest;
    if (this.manifestPromise) return this.manifestPromise;
    this.manifestPromise = (async () => {
      const db = await this.db();
      const cached = await db.get('shard_cache', 'meta:manifest');
      let m: CatalogManifest | null = null;
      try {
        const res = await this.fetchWithTimeout(`${this.baseUrl}/catalog-manifest.json`, 10_000);
        if (res.ok) {
          m = (await res.json()) as CatalogManifest;
          const bytes = new TextEncoder().encode(JSON.stringify(m)).byteLength;
          await putShardWithLru(
            db,
            { shardKey: 'meta:manifest', kind: 'meta', sha256: m.generatedAt, bytes, lastUsedAt: Date.now(), payload: m },
            this.idbMaxBytes,
          );
        }
      } catch {
        // offline / timeout fallback below
      }
      if (!m && cached?.payload) m = cached.payload as CatalogManifest;
      if (!m) throw new Error('Nie można załadować manifestu katalogu produktów.');
      this.indexManifest(m);
      return m;
    })();
    try {
      return await this.manifestPromise;
    } finally {
      this.manifestPromise = null;
    }
  }

  private indexManifest(m: CatalogManifest): void {
    this.manifest = m;
    this.routingTable = buildRoutingTable(m.searchShards);
    this.searchMetaById.clear();
    this.detailMetaById.clear();
    this.eanMetaById.clear();
    this.eanPrefixMap.clear();
    for (const s of m.searchShards) this.searchMetaById.set(s.id, { path: s.path, sha256: s.sha256, bytes: s.bytes });
    for (const d of m.detailShards) this.detailMetaById.set(d.id, { path: d.path, sha256: d.sha256, bytes: d.bytes });
    for (const e of m.eanShards) {
      this.eanMetaById.set(e.id, { path: e.path, sha256: e.sha256, bytes: e.bytes });
      if (e.prefix) this.eanPrefixMap.set(e.prefix, e.id);
    }
  }

  async getCulinaryReference(): Promise<CulinaryReference> {
    if (this.culinaryRef) return this.culinaryRef;
    if (this.culinaryRefPromise) return this.culinaryRefPromise;
    this.culinaryRefPromise = (async () => {
      const db = await this.db();
      const cached = await db.get('shard_cache', 'meta:culinary');
      let ref: CulinaryReference | null = null;
      try {
        const res = await this.fetchWithTimeout(`${this.baseUrl}/culinary-reference.json`, 10_000);
        if (res.ok) {
          ref = (await res.json()) as CulinaryReference;
          const bytes = new TextEncoder().encode(JSON.stringify(ref)).byteLength;
          await putShardWithLru(
            db,
            { shardKey: 'meta:culinary', kind: 'meta', sha256: ref.schemaVersion, bytes, lastUsedAt: Date.now(), payload: ref },
            this.idbMaxBytes,
          );
        }
      } catch {
        // offline / timeout fallback
      }
      if (!ref && cached?.payload) ref = cached.payload as CulinaryReference;
      if (!ref) throw new Error('Nie można załadować tabel obróbki termicznej.');
      this.culinaryRef = ref;
      return ref;
    })();
    try {
      return await this.culinaryRefPromise;
    } finally {
      this.culinaryRefPromise = null;
    }
  }

  private loadSearchShard(shardId: string): Promise<SearchIndexEntry[]> {
    const hit = this.searchLru.get(shardId);
    if (hit) return Promise.resolve(hit);
    const pending = this.searchInFlight.get(shardId);
    if (pending) return pending;
    const p = (async () => {
      await this.getManifest();
      const meta = this.searchMetaById.get(shardId);
      if (!meta) return [];
      const key = `search:${shardId}`;
      const db = await this.db();
      const cached = await db.get('shard_cache', key);
      if (cached && cached.sha256 === meta.sha256) {
        const entries = cached.payload as SearchIndexEntry[];
        void this.touchShardLastUsed(db, key);
        this.searchLru.set(shardId, entries, meta.bytes);
        for (const e of entries) this.rememberDetailShard(e.id, e.d);
        return entries;
      }
      const res = await this.fetchImpl(`${this.baseUrl}/${meta.path}`);
      if (!res.ok) throw new Error(`Błąd ładowania shardu wyszukiwania ${shardId}: HTTP ${res.status}`);
      this.networkFetches.search++;
      const entries = (await res.json()) as SearchIndexEntry[];
      this.searchLru.set(shardId, entries, meta.bytes);
      for (const e of entries) this.rememberDetailShard(e.id, e.d);
      await putShardWithLru(
        db,
        { shardKey: key, kind: 'search', sha256: meta.sha256, bytes: meta.bytes, lastUsedAt: Date.now(), payload: entries },
        this.idbMaxBytes,
      );
      return entries;
    })().finally(() => {
      this.searchInFlight.delete(shardId);
    });
    this.searchInFlight.set(shardId, p);
    return p;
  }

  private loadDetailShard(shardId: string): Promise<DetailShard> {
    const hit = this.detailLru.get(shardId);
    if (hit) return Promise.resolve(hit);
    const pending = this.detailInFlight.get(shardId);
    if (pending) return pending;
    const p = (async () => {
      await this.getManifest();
      const meta = this.detailMetaById.get(shardId);
      if (!meta) return {};
      const key = `details:${shardId}`;
      const db = await this.db();
      const cached = await db.get('shard_cache', key);
      if (cached && cached.sha256 === meta.sha256) {
        const data = cached.payload as DetailShard;
        void this.touchShardLastUsed(db, key);
        this.detailLru.set(shardId, data, meta.bytes);
        return data;
      }
      const res = await this.fetchImpl(`${this.baseUrl}/${meta.path}`);
      if (!res.ok) throw new Error(`Błąd ładowania shardu detali ${shardId}: HTTP ${res.status}`);
      this.networkFetches.details++;
      const data = (await res.json()) as DetailShard;
      this.detailLru.set(shardId, data, meta.bytes);
      await putShardWithLru(
        db,
        { shardKey: key, kind: 'details', sha256: meta.sha256, bytes: meta.bytes, lastUsedAt: Date.now(), payload: data },
        this.idbMaxBytes,
      );
      return data;
    })().finally(() => {
      this.detailInFlight.delete(shardId);
    });
    this.detailInFlight.set(shardId, p);
    return p;
  }

  private loadEanShard(shardId: string): Promise<EanShard> {
    const hit = this.eanLru.get(shardId);
    if (hit) return Promise.resolve(hit);
    const pending = this.eanInFlight.get(shardId);
    if (pending) return pending;
    const p = (async () => {
      await this.getManifest();
      const meta = this.eanMetaById.get(shardId);
      if (!meta) return {};
      const key = `ean:${shardId}`;
      const db = await this.db();
      const cached = await db.get('shard_cache', key);
      if (cached && cached.sha256 === meta.sha256) {
        const data = cached.payload as EanShard;
        void this.touchShardLastUsed(db, key);
        this.eanLru.set(shardId, data, meta.bytes);
        return data;
      }
      const res = await this.fetchImpl(`${this.baseUrl}/${meta.path}`);
      if (!res.ok) throw new Error(`Błąd ładowania shardu EAN ${shardId}: HTTP ${res.status}`);
      this.networkFetches.ean++;
      const data = (await res.json()) as EanShard;
      this.eanLru.set(shardId, data, meta.bytes);
      await putShardWithLru(
        db,
        { shardKey: key, kind: 'ean', sha256: meta.sha256, bytes: meta.bytes, lastUsedAt: Date.now(), payload: data },
        this.idbMaxBytes,
      );
      return data;
    })().finally(() => {
      this.eanInFlight.delete(shardId);
    });
    this.eanInFlight.set(shardId, p);
    return p;
  }

  private applyOverrideToSearchEntry(e: SearchIndexEntry, ov: ProductOverride | undefined): SearchIndexEntry {
    if (!ov || ov.deletedAtMs) return e;
    const p = ov.patch;
    const name = p.name ?? e.n;
    const brand = p.brand !== undefined ? (p.brand ?? undefined) : e.b;
    const stores = p.store_tags ?? e.s;
    return {
      ...e,
      n: name,
      nf: foldPolish(`${name} ${brand ?? ''} ${stores.join(' ')}`),
      b: brand,
      s: stores,
      c: p.category ?? e.c,
      pw: p.package_weight_g !== undefined ? (p.package_weight_g ?? undefined) : e.pw,
      k: p.per_100g?.kcal ?? e.k,
      p: p.per_100g?.protein_g ?? e.p,
      cb: p.per_100g?.carbs_g ?? e.cb,
      f: p.per_100g?.fat_g ?? e.f,
    };
  }

  async search(
    query: string,
    opts: SearchOptions = {},
  ): Promise<{ results: SearchResult[]; shardsLoaded: string[]; storeHint?: string }> {
    await this.getManifest();
    const prepared = prepareQuery(query);
    const storeHint = opts.storeHint ?? prepared.storeHint;

    const customProducts = await this.getCustomProducts();
    const overrides = await this.getAllOverridesMap();
    const customEntries: SearchIndexEntry[] = customProducts.map((p) => {
      const base: SearchIndexEntry = {
        id: p.product_id,
        n: p.name,
        nf: foldPolish(`${p.name} ${p.brand ?? ''} ${p.store_tags.join(' ')}`),
        b: p.brand ?? undefined,
        s: p.store_tags,
        c: p.category,
        k: p.per_100g.kcal,
        p: p.per_100g.protein_g,
        cb: p.per_100g.carbs_g,
        f: p.per_100g.fat_g,
        d: '__custom__',
        e: p.ean ?? undefined,
        pw: p.package_weight_g ?? undefined,
      };
      return this.applyOverrideToSearchEntry(base, overrides.get(p.product_id));
    });

    if (!prepared.tokens.length) {
      if (storeHint) {
        const t = foldPolish(storeHint);
        const shardIds = routeQueryShards(t, this.routingTable!);
        const shards = await Promise.all(shardIds.map((sid) => this.loadSearchShard(sid)));
        const merged = [...customEntries, ...POLISH_STAPLE_SEARCH_ENTRIES, ...shards.flat()].map((e) =>
          this.applyOverrideToSearchEntry(e, overrides.get(e.id)),
        );
        const results = rankEntries([t], merged, { ...opts, storeHint });
        return { results, shardsLoaded: shardIds, storeHint };
      }
      return { results: [], shardsLoaded: [] };
    }

    const shardIds = routeQueryShards(prepared.routingQuery, this.routingTable!);
    const shards = await Promise.all(shardIds.map((sid) => this.loadSearchShard(sid)));
    const allEntries = [...customEntries, ...POLISH_STAPLE_SEARCH_ENTRIES, ...shards.flat()].map((e) =>
      this.applyOverrideToSearchEntry(e, overrides.get(e.id)),
    );
    const results = rankEntries(prepared.tokens, allEntries, { ...opts, storeHint });
    return { results, shardsLoaded: shardIds, storeHint };
  }

  async getProductById(
    productId: string,
    detailShardHint?: string,
  ): Promise<{ product: CatalogProduct; hasOverride: boolean } | null> {
    const db = await this.db();
    const ov = await db.get('product_overrides', productId);
    const hasOverride = !!(ov && !ov.deletedAtMs);

    // 1. Custom products (apply overrides if present!)
    const custom = await db.get('custom_products', productId);
    if (custom && !custom.deletedAtMs) {
      return { product: applyProductOverride(custom, ov), hasOverride };
    }

    // 2. Curated Polish fresh staples
    const staple = POLISH_STAPLE_PRODUCTS.get(productId);
    if (staple) {
      return { product: applyProductOverride(staple, ov), hasOverride };
    }

    // 3. Determine detail shard
    const shardId = detailShardHint && detailShardHint !== '__custom__' && detailShardHint !== '__staple__'
      ? detailShardHint
      : this.knownDetailShard.get(productId);

    let base: CatalogProduct | undefined;
    if (shardId) {
      const shard = await this.loadDetailShard(shardId);
      base = shard[productId];
    } else {
      // Fallback: check already-cached in-memory shards first, then IDB cached detail shards
      for (const sid of this.detailLru.keys()) {
        const s = this.detailLru.get(sid);
        if (s && s[productId]) {
          base = s[productId];
          this.knownDetailShard.set(productId, sid);
          break;
        }
      }
      if (!base) {
        // Check IDB detail shards before ever scanning network
        const tx = db.transaction('shard_cache', 'readonly');
        const idx = tx.store.index('by_kind');
        let cur = await idx.openCursor('details');
        while (cur) {
          const rec = cur.value.payload as DetailShard;
          if (rec[productId]) {
            base = rec[productId];
            this.knownDetailShard.set(productId, cur.value.shardKey.replace(/^details:/, ''));
            break;
          }
          cur = await cur.continue();
        }
        await tx.done;
      }
      if (!base && productId.startsWith('off_')) {
        // Resolve via EAN shard in O(1) (only 1 EAN shard + 1 detail shard!)
        const maybeEan = productId.slice(4);
        if (/^\d{8,13}$/.test(maybeEan)) {
          await this.getManifest();
          const esid = resolveEanShardId(maybeEan, this.eanPrefixMap);
          if (esid) {
            const es = await this.loadEanShard(esid);
            const hit = es[maybeEan];
            if (hit && hit[0] === productId) {
              const ds = await this.loadDetailShard(hit[1]);
              base = ds[productId];
              this.knownDetailShard.set(productId, hit[1]);
            }
          }
        }
      }
    }
    if (!base) return null;
    return { product: applyProductOverride(base, ov), hasOverride };
  }

  /**
   * 3-tier EAN lookup:
   *  1. Custom products in IDB
   *  2. Local sharded EAN index (1 EAN shard + 1 detail shard)
   *  3. Rate-limited (15 req/min) OpenFoodFacts API v2 live fallback
   */
  async lookupByEan(rawCode: string, allowNetworkFallback = true): Promise<BarcodeLookupResult> {
    let ean = rawCode.replace(/[\s\-_]+/g, '').trim();
    if (ean.length === 14 && ean.startsWith('0')) ean = ean.slice(1);
    if (isPolishScaleBarcode(ean)) {
      return {
        status: 'scale_barcode',
        ean,
        prefix: ean.slice(0, 2),
        note: 'Kod wagowy ze sklepu (prefix 20–29) — zeskanuj produkt z bazy po nazwie i wpisz wagę z etykiety.',
      };
    }
    if (!isValidGtinChecksum(ean)) {
      return { status: 'invalid_checksum', ean };
    }

    // Tier 1: Custom products (check ALL matches for EAN, apply overrides!)
    const db = await this.db();
    const customMatches = (await db.getAllFromIndex('custom_products', 'by_ean', ean)).filter((p) => !p.deletedAtMs);
    if (customMatches.length > 0) {
      customMatches.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
      const match = customMatches[0];
      const ov = await db.get('product_overrides', match.product_id);
      const hasOverride = !!(ov && !ov.deletedAtMs);
      return {
        status: 'found',
        product: applyProductOverride(match, ov),
        hasOverride,
        source: 'custom',
        shardsLoaded: 0,
      };
    }

    // Tier 2: Local sharded EAN index (1 EAN shard + 1 detail shard)
    await this.getManifest();
    const eanShardId = resolveEanShardId(ean, this.eanPrefixMap);
    if (eanShardId) {
      const shard = await this.loadEanShard(eanShardId);
      const mapping = shard[ean];
      if (mapping) {
        const [pid, detailShardId] = mapping;
        this.rememberDetailShard(pid, detailShardId);
        const found = await this.getProductById(pid, detailShardId);
        if (found) {
          return {
            status: 'found',
            product: found.product,
            hasOverride: found.hasOverride,
            source: 'local_shard',
            shardsLoaded: 2,
          };
        }
      }
    }

    if (!allowNetworkFallback) return { status: 'not_found', ean };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { status: 'offline', ean };
    }

    // Tier 3: OpenFoodFacts API v2 live fallback (15 req/min, 6s timeout)
    const now = Date.now();
    while (this.offRequestTimestamps.length && now - this.offRequestTimestamps[0] > 60_000) {
      this.offRequestTimestamps.shift();
    }
    if (this.offRequestTimestamps.length >= 15) {
      return { status: 'rate_limited', ean, retryAfterMs: 60_000 - (now - this.offRequestTimestamps[0]) };
    }
    this.offRequestTimestamps.push(now);

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
    try {
      const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=code,product_name,product_name_pl,brands,stores,quantity,nutriments,categories_tags`;
      const res = await this.fetchImpl(url, controller ? { signal: controller.signal } : undefined);
      if (!res.ok) return { status: res.status >= 500 ? 'network_error' : 'not_found', ean };
      const json = (await res.json()) as { status?: number; product?: Record<string, unknown> };
      if (json.status !== 1 || !json.product) return { status: 'not_found', ean };
      const mapped = mapOffLiveProduct(ean, json.product);
      if (!mapped) return { status: 'not_found', ean };
      return { status: 'found', product: mapped, hasOverride: false, source: 'openfoodfacts_live', shardsLoaded: 0 };
    } catch {
      return { status: 'network_error', ean };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* Custom products & overrides */

  async saveCustomProduct(product: CatalogProduct): Promise<CatalogProduct> {
    const db = await this.db();
    const cleanEan = product.ean ? product.ean.replace(/[\s\-_]+/g, '').trim() || null : null;
    const normalized: CatalogProduct & { updatedAtMs: number; deletedAtMs: null } = {
      ...product,
      ean: cleanEan,
      id: product.product_id,
      source: product.source || 'custom',
      updatedAtMs: Date.now(),
      deletedAtMs: null,
    };
    await db.put('custom_products', normalized);
    this.customProductsCache = null;
    return normalized;
  }

  async deleteCustomProduct(productId: string): Promise<void> {
    const db = await this.db();
    const existing = await db.get('custom_products', productId);
    if (existing) {
      await db.put('custom_products', { ...existing, updatedAtMs: Date.now(), deletedAtMs: Date.now() });
      this.customProductsCache = null;
    }
  }

  async getCustomProducts(includeDeleted = false): Promise<(CatalogProduct & { updatedAtMs: number; deletedAtMs?: number | null })[]> {
    if (!this.customProductsCache) {
      const db = await this.db();
      this.customProductsCache = await db.getAll('custom_products');
    }
    return includeDeleted ? [...this.customProductsCache] : this.customProductsCache.filter((p) => !p.deletedAtMs);
  }

  async saveOverride(productId: string, patch: ProductOverride['patch']): Promise<ProductOverride> {
    const db = await this.db();
    const existing = await db.get('product_overrides', productId);
    const mergedPatch: ProductOverride['patch'] = existing && !existing.deletedAtMs
      ? {
          ...existing.patch,
          ...patch,
          per_100g: patch.per_100g ? { ...existing.patch.per_100g, ...patch.per_100g } : existing.patch.per_100g,
          micronutrients: patch.micronutrients
            ? { ...existing.patch.micronutrients, ...patch.micronutrients }
            : existing.patch.micronutrients,
        }
      : patch;
    const ov: ProductOverride = {
      product_id: productId,
      schemaVersion: SCHEMA_VERSION,
      patch: mergedPatch,
      updatedAtMs: Date.now(),
      deletedAtMs: null,
    };
    await db.put('product_overrides', ov);
    this.overridesCache = null;
    return ov;
  }

  async revertOverride(productId: string): Promise<void> {
    const db = await this.db();
    const existing = await db.get('product_overrides', productId);
    if (existing) {
      await db.put('product_overrides', { ...existing, updatedAtMs: Date.now(), deletedAtMs: Date.now() });
      this.overridesCache = null;
    }
  }

  async getAllOverrides(includeDeleted = false): Promise<ProductOverride[]> {
    if (!this.overridesCache) {
      const db = await this.db();
      this.overridesCache = await db.getAll('product_overrides');
    }
    return includeDeleted ? [...this.overridesCache] : this.overridesCache.filter((o) => !o.deletedAtMs);
  }

  private async getAllOverridesMap(): Promise<Map<string, ProductOverride>> {
    const list = await this.getAllOverrides(false);
    return new Map(list.map((o) => [o.product_id, o]));
  }

  async getMemoryStats(): Promise<CatalogMemoryStats> {
    const db = await this.db();
    const idb = await getIdbShardStats(db);
    return {
      inMemoryBytes: this.searchLru.bytes + this.detailLru.bytes + this.eanLru.bytes,
      maxRamBytes: RAM_LIMIT_BYTES,
      inMemoryShards: {
        search: this.searchLru.size,
        details: this.detailLru.size,
        ean: this.eanLru.size,
      },
      loadedShardIds: {
        search: this.searchLru.keys(),
        details: this.detailLru.keys(),
        ean: this.eanLru.keys(),
      },
      networkFetches: { ...this.networkFetches },
      idbShardCount: idb.count,
      idbShardBytes: idb.bytes,
      maxIdbBytes: this.idbMaxBytes,
    };
  }
}

function mapOffLiveProduct(ean: string, raw: Record<string, unknown>): CatalogProduct | null {
  const name = String(raw.product_name_pl || raw.product_name || '').trim();
  if (!name) return null;
  const n = (raw.nutriments as Record<string, unknown>) || {};
  const num = (k: string): number | undefined => {
    const v = Number(n[k]);
    return Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  const p = num('proteins_100g') ?? 0;
  const c = num('carbohydrates_100g') ?? 0;
  const f = num('fat_100g') ?? 0;
  const fib = num('fiber_100g') ?? 0;
  let kcal = num('energy-kcal_100g');
  if (kcal === undefined) {
    const kj = num('energy-kj_100g') ?? num('energy_100g');
    kcal = kj !== undefined ? Math.round((kj / 4.184) * 10) / 10 : Math.round((4 * p + 4 * c + 9 * f + 2 * fib) * 10) / 10;
  }
  const salt = num('salt_100g') ?? (num('sodium_100g') !== undefined ? num('sodium_100g')! * 2.5 : 0);
  const sodiumMg = num('sodium_100g') !== undefined ? Math.round(num('sodium_100g')! * 1000) : Math.round((salt / 2.5) * 1000);
  const qtyMatch = String(raw.quantity ?? '').match(/(\d+(?:[.,]\d+)?)\s*(g|ml|kg|l)\b/i);
  let pkgG: number | null = null;
  if (qtyMatch) {
    const qv = parseFloat(qtyMatch[1].replace(',', '.'));
    const qu = qtyMatch[2].toLowerCase();
    pkgG = qu === 'kg' || qu === 'l' ? qv * 1000 : qv;
  }
  const pid = `off_${ean}`;
  return {
    product_id: pid,
    id: pid,
    ean,
    name,
    brand: raw.brands ? String(raw.brands).split(',')[0].trim() : null,
    store: null,
    store_tags: [],
    category: 'other',
    cooking_category: 'non_cookable',
    package_weight_g: pkgG,
    last_known_price_pln: null,
    per_100g: {
      kcal: Math.min(920, kcal),
      protein_g: Math.min(100, p),
      carbs_g: Math.min(100, c),
      sugars_g: Math.min(100, num('sugars_100g') ?? 0),
      fiber_g: Math.min(100, fib),
      fat_g: Math.min(100, f),
      saturated_fat_g: Math.min(100, num('saturated-fat_100g') ?? 0),
      salt_g: Math.min(100, Math.round(salt * 100) / 100),
    },
    micronutrients: {
      sodium_mg: sodiumMg,
      ...(num('calcium_100g') !== undefined ? { calcium_mg: Math.round(num('calcium_100g')! * 1000) } : {}),
      ...(num('iron_100g') !== undefined ? { iron_mg: Math.round(num('iron_100g')! * 10000) / 10 } : {}),
      ...(num('potassium_100g') !== undefined ? { potassium_mg: Math.round(num('potassium_100g')! * 1000) } : {}),
      ...(num('vitamin-c_100g') !== undefined ? { vitamin_c_mg: Math.round(num('vitamin-c_100g')! * 10000) / 10 } : {}),
    },
    micros_source: 'label',
    common_portions: pkgG ? [{ label: `1 opakowanie (${pkgG}g)`, grams: pkgG, unit: 'g', isDefault: true }] : [{ label: '100g', grams: 100, unit: 'g', isDefault: true }],
    source: 'openfoodfacts_live',
    is_raw_cookable: false,
    default_unit: 'g',
  };
}
