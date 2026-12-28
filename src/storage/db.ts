/**
 * IndexedDB layer (CalorieTrackerDB v1) via `idb`.
 *
 * Key guarantees:
 *  - Catalog shards live in `shard_cache` with explicit LRU eviction (<= 80 MB).
 *  - QuotaExceededError evicts oldest shards and retries — NEVER evicting
 *    diary entries, sync outbox, custom products, overrides, or composite meals.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  CatalogProduct,
  ChronologicalLogEntry,
  CompositeMeal,
  IntegrationPurchaseItem,
  ProductOverride,
} from '../contracts/types';

export const DEFAULT_DB_NAME = 'CalorieTrackerDB';
export const DB_VERSION = 1;
export const IDB_SHARD_CACHE_MAX_BYTES = 80 * 1024 * 1024; // 80 MB hard ceiling

export interface ShardCacheRecord {
  shardKey: string; // e.g. "search:idx_a_01", "details:d_000", "ean:e_5900", "meta:manifest"
  kind: 'search' | 'details' | 'ean' | 'meta';
  sha256: string;
  bytes: number;
  lastUsedAt: number;
  payload: unknown;
}

export interface SyncOutboxItem {
  op_id: string;
  target: 'monthly_log' | 'custom_products' | 'overrides' | 'composite_meals' | 'profile' | 'settings' | 'habits';
  /** For monthly_log: YYYY-MM */
  partition?: string;
  createdAtMs: number;
  attempts: number;
  nextRetryAtMs: number;
  lastError?: string;
}

export interface DiaryRecord extends ChronologicalLogEntry {
  month: string; // YYYY-MM index key
}

export interface CalorieTrackerSchema extends DBSchema {
  shard_cache: {
    key: string;
    value: ShardCacheRecord;
    indexes: { by_lastUsedAt: number; by_kind: string };
  };
  diary_entries: {
    key: string;
    value: DiaryRecord;
    indexes: { by_date: string; by_month: string; by_updatedAtMs: number };
  };
  custom_products: {
    key: string;
    value: CatalogProduct & { updatedAtMs: number; deletedAtMs?: number | null };
    indexes: { by_ean: string };
  };
  product_overrides: {
    key: string;
    value: ProductOverride;
  };
  composite_meals: {
    key: string;
    value: CompositeMeal;
  };
  sync_outbox: {
    key: string;
    value: SyncOutboxItem;
    indexes: { by_createdAtMs: number };
  };
  inbox_purchases: {
    key: string;
    value: IntegrationPurchaseItem & { consumed?: boolean };
    indexes: { by_purchasedAtMs: number };
  };
  kv_meta: {
    key: string;
    value: { key: string; value: unknown; updatedAtMs: number };
  };
}

export type AppDB = IDBPDatabase<CalorieTrackerSchema>;

const dbPromises = new Map<string, Promise<AppDB>>();

export function getAppDB(dbName = DEFAULT_DB_NAME): Promise<AppDB> {
  let p = dbPromises.get(dbName);
  if (!p) {
    p = openDB<CalorieTrackerSchema>(dbName, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('shard_cache')) {
          const s = db.createObjectStore('shard_cache', { keyPath: 'shardKey' });
          s.createIndex('by_lastUsedAt', 'lastUsedAt');
          s.createIndex('by_kind', 'kind');
        }
        if (!db.objectStoreNames.contains('diary_entries')) {
          const s = db.createObjectStore('diary_entries', { keyPath: 'entry_id' });
          s.createIndex('by_date', 'date');
          s.createIndex('by_month', 'month');
          s.createIndex('by_updatedAtMs', 'updatedAtMs');
        }
        if (!db.objectStoreNames.contains('custom_products')) {
          const s = db.createObjectStore('custom_products', { keyPath: 'product_id' });
          s.createIndex('by_ean', 'ean');
        }
        if (!db.objectStoreNames.contains('product_overrides')) {
          db.createObjectStore('product_overrides', { keyPath: 'product_id' });
        }
        if (!db.objectStoreNames.contains('composite_meals')) {
          db.createObjectStore('composite_meals', { keyPath: 'meal_id' });
        }
        if (!db.objectStoreNames.contains('sync_outbox')) {
          const s = db.createObjectStore('sync_outbox', { keyPath: 'op_id' });
          s.createIndex('by_createdAtMs', 'createdAtMs');
        }
        if (!db.objectStoreNames.contains('inbox_purchases')) {
          const s = db.createObjectStore('inbox_purchases', { keyPath: 'purchase_item_id' });
          s.createIndex('by_purchasedAtMs', 'purchasedAtMs');
        }
        if (!db.objectStoreNames.contains('kv_meta')) {
          db.createObjectStore('kv_meta', { keyPath: 'key' });
        }
      },
    });
    dbPromises.set(dbName, p);
  }
  return p;
}

export async function closeAppDB(dbName = DEFAULT_DB_NAME): Promise<void> {
  const p = dbPromises.get(dbName);
  if (p) {
    const db = await p;
    db.close();
    dbPromises.delete(dbName);
  }
}

const dbShardSizes = new WeakMap<AppDB, Map<string, number>>();

async function getShardSizeMap(db: AppDB): Promise<Map<string, number>> {
  let map = dbShardSizes.get(db);
  if (!map) {
    map = new Map<string, number>();
    const tx = db.transaction('shard_cache', 'readonly');
    let cur = await tx.store.openCursor();
    while (cur) {
      if (cur.value.kind !== 'meta') map.set(cur.value.shardKey, cur.value.bytes);
      cur = await cur.continue();
    }
    await tx.done;
    dbShardSizes.set(db, map);
  }
  return map;
}

/**
 * Stores a shard record into `shard_cache`, enforcing the 80 MB LRU budget
 * and recovering gracefully from `QuotaExceededError`.
 */
export async function putShardWithLru(
  db: AppDB,
  record: ShardCacheRecord,
  maxBytes = IDB_SHARD_CACHE_MAX_BYTES,
): Promise<{ evictedCount: number }> {
  let evictedCount = 0;
  try {
    await db.put('shard_cache', record);
  } catch (err) {
    const name = (err as { name?: string })?.name ?? '';
    if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
      evictedCount += await evictOldestShards(db, Math.max(record.bytes * 4, 2 * 1024 * 1024), record.shardKey);
      await db.put('shard_cache', record);
    } else {
      throw err;
    }
  }
  const sizes = await getShardSizeMap(db);
  if (record.kind !== 'meta') sizes.set(record.shardKey, record.bytes);
  let total = 0;
  for (const b of sizes.values()) total += b;
  if (total > maxBytes) {
    evictedCount += await enforceIdbShardBudget(db, maxBytes, record.shardKey);
  }
  return { evictedCount };
}

export async function enforceIdbShardBudget(
  db: AppDB,
  maxBytes = IDB_SHARD_CACHE_MAX_BYTES,
  protectedKey?: string,
): Promise<number> {
  const sizes = await getShardSizeMap(db);
  const tx = db.transaction('shard_cache', 'readwrite');
  const idx = tx.store.index('by_lastUsedAt');
  let total = 0;
  for (const b of sizes.values()) total += b;
  let evicted = 0;
  let cursor = await idx.openCursor();
  while (cursor && total > maxBytes) {
    const val = cursor.value;
    if (val.kind !== 'meta' && val.shardKey !== protectedKey) {
      await cursor.delete();
      total -= val.bytes;
      sizes.delete(val.shardKey);
      evicted++;
    }
    cursor = await cursor.continue();
  }
  await tx.done;
  return evicted;
}

async function evictOldestShards(db: AppDB, bytesToFree: number, protectedKey?: string): Promise<number> {
  const sizes = await getShardSizeMap(db);
  const tx = db.transaction('shard_cache', 'readwrite');
  const idx = tx.store.index('by_lastUsedAt');
  let freed = 0;
  let evicted = 0;
  let cursor = await idx.openCursor();
  while (cursor && freed < bytesToFree) {
    const val = cursor.value;
    if (val.kind !== 'meta' && val.shardKey !== protectedKey) {
      await cursor.delete();
      freed += val.bytes;
      sizes.delete(val.shardKey);
      evicted++;
    }
    cursor = await cursor.continue();
  }
  await tx.done;
  return evicted;
}

export async function getIdbShardStats(db: AppDB): Promise<{ count: number; bytes: number }> {
  const sizes = await getShardSizeMap(db);
  let bytes = 0;
  for (const b of sizes.values()) bytes += b;
  return { count: sizes.size, bytes };
}
