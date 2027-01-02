import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogProduct, CompositeMeal, ProductOverride } from '../../src/contracts/types';
import { SCHEMA_VERSION } from '../../src/contracts/types';
import { CatalogRepository } from '../../src/storage/catalogRepo';
import { closeAppDB, getAppDB } from '../../src/storage/db';
import { DiaryRepository } from '../../src/storage/diaryRepo';
import { DriveApiClient, type EcosystemFolderIds } from '../../src/sync/driveClient';
import { GisAuthService } from '../../src/sync/gisAuth';
import { SyncEngine } from '../../src/sync/syncEngine';

const CLIENT_ID_KEY = 'kalorie_gis_client_id_v1';

const STALE_FOLDERS: EcosystemFolderIds = {
  root: 'stale_root',
  sharedCatalog: 'stale_sc',
  calorieTracker: 'stale_ct',
  logs: 'stale_logs',
  backups: 'stale_backups',
  integrationInbox: 'stale_inbox',
  inboxProcessed: 'stale_proc',
};

const FRESH_FOLDERS: EcosystemFolderIds = {
  root: 'fresh_root',
  sharedCatalog: 'fresh_sc',
  calorieTracker: 'fresh_ct',
  logs: 'fresh_logs',
  backups: 'fresh_backups',
  integrationInbox: 'fresh_inbox',
  inboxProcessed: 'fresh_proc',
};

function makeCustomProduct(id: string, name: string): CatalogProduct {
  return {
    product_id: id,
    id,
    ean: null,
    name,
    brand: null,
    store: null,
    store_tags: [],
    category: 'custom',
    cooking_category: 'non_cookable',
    package_weight_g: 100,
    last_known_price_pln: null,
    per_100g: {
      kcal: 200,
      protein_g: 10,
      carbs_g: 20,
      sugars_g: 2,
      fiber_g: 3,
      fat_g: 8,
      saturated_fat_g: 1,
      salt_g: 0.5,
    },
    micronutrients: {},
    micros_source: 'label',
    common_portions: [{ label: '100g', grams: 100, unit: 'g', isDefault: true }],
    source: 'custom',
    is_raw_cookable: false,
    default_unit: 'g',
  };
}

describe('P3 sync, backup rollback & auth', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    localStorage.removeItem(CLIENT_ID_KEY);
  });

  describe('GisAuthService VITE_GOOGLE_CLIENT_ID fallback', () => {
    it('uses VITE_GOOGLE_CLIENT_ID when no initialClientId or stored Client ID exists', () => {
      vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'env-fallback-id.apps.googleusercontent.com');
      const auth = new GisAuthService({ persistSession: false });
      const state = auth.getAuthState();
      expect(state.clientId).toBe('env-fallback-id.apps.googleusercontent.com');
      expect(state.status).toBe('signed_out');
    });

    it('prefers stored Client ID and initialClientId over VITE_GOOGLE_CLIENT_ID', () => {
      vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'env-fallback-id.apps.googleusercontent.com');
      localStorage.setItem(CLIENT_ID_KEY, 'stored-id.apps.googleusercontent.com');

      const fromStorage = new GisAuthService({ persistSession: true });
      expect(fromStorage.getAuthState().clientId).toBe('stored-id.apps.googleusercontent.com');

      const fromInitial = new GisAuthService({
        persistSession: true,
        initialClientId: 'explicit-id.apps.googleusercontent.com',
      });
      expect(fromInitial.getAuthState().clientId).toBe('explicit-id.apps.googleusercontent.com');
    });

    it('stays unconfigured when VITE_GOOGLE_CLIENT_ID is empty and no Client ID is given', () => {
      vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '   ');
      const auth = new GisAuthService({ persistSession: false });
      expect(auth.getAuthState().clientId).toBe('');
      expect(auth.getAuthState().status).toBe('unconfigured');
    });
  });

  describe('importFullBackupJson atomic rollback in replace mode', () => {
    it('preserves all existing records when a backup contains a corrupted record in replace mode', async () => {
      const dbName = `test_backup_rollback_corrupt_${Date.now()}`;
      const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
      const drive = new DriveApiClient({ getToken: () => null });
      const diary = new DiaryRepository(dbName);
      const catalog = new CatalogRepository({ dbName });
      const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => false });

      const existingEntry = await diary.addEntry({
        date: '2026-12-20',
        time: '09:00',
        product_id: 'pl_existing',
        ean: null,
        name: 'Istniejące śniadanie',
        brand: null,
        store: null,
        entered_weight_g: 200,
        eaten_weight_g: 200,
        totals: {
          kcal: 450,
          protein_g: 30,
          carbs_g: 45,
          sugars_g: 5,
          fiber_g: 6,
          fat_g: 15,
          saturated_fat_g: 3,
          salt_g: 0.8,
          micros: {},
        },
        micros_source: 'label',
        source: 'search',
      });
      await catalog.saveCustomProduct(makeCustomProduct('custom_keep', 'Własny produkt do zachowania'));
      const existingOverride: ProductOverride = {
        product_id: 'pl_override_keep',
        schemaVersion: SCHEMA_VERSION,
        patch: { per_100g: { kcal: 123 } },
        updatedAtMs: 1000,
      };
      await catalog.saveOverride(existingOverride.product_id, existingOverride.patch);
      const existingMeal: CompositeMeal = {
        meal_id: 'meal_keep',
        schemaVersion: SCHEMA_VERSION,
        name: 'Ulubiony zestaw',
        ingredients: [],
        total_weight_g: 300,
        totals: existingEntry.totals,
        createdAtMs: 1000,
        updatedAtMs: 1000,
      };
      await diary.saveCompositeMeal(existingMeal);

      const corruptedCases = [
        {
          entries: [existingEntry, { entry_id: 'broken_no_totals', date: '2026-12-21', time: '10:00' }],
        },
        {
          entries: [existingEntry],
          customProducts: [{ product_id: 123, name: 'Bad ID' }],
        },
        {
          entries: [existingEntry],
          overrides: [{ patch: { kcal: 50 } }],
        },
        {
          entries: [existingEntry],
          compositeMeals: [{ name: 'Brak meal_id' }],
        },
      ];

      for (const badPayload of corruptedCases) {
        const json = JSON.stringify({
          schemaVersion: SCHEMA_VERSION,
          kind: 'calorie-tracker/full-backup',
          ...badPayload,
        });
        await expect(sync.importFullBackupJson(json, 'replace')).rejects.toThrow();
      }

      expect((await diary.getAllActiveEntries()).map((e) => e.entry_id)).toEqual([existingEntry.entry_id]);
      expect((await catalog.getCustomProducts(true)).map((p) => p.product_id)).toEqual(['custom_keep']);
      expect((await catalog.getAllOverrides(true)).map((o) => o.product_id)).toEqual(['pl_override_keep']);
      expect((await diary.getCompositeMeals(true)).map((m) => m.meal_id)).toEqual(['meal_keep']);

      await closeAppDB(dbName);
    });

    it('rolls back clear() atomically if a write fails mid-transaction in replace mode', async () => {
      const dbName = `test_backup_rollback_tx_${Date.now()}`;
      const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
      const drive = new DriveApiClient({ getToken: () => null });
      const diary = new DiaryRepository(dbName);
      const catalog = new CatalogRepository({ dbName });
      const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => false });

      const existingEntry = await diary.addEntry({
        date: '2026-12-22',
        time: '12:00',
        product_id: 'pl_keep_tx',
        ean: null,
        name: 'Obiad do zachowania',
        brand: null,
        store: null,
        entered_weight_g: 300,
        eaten_weight_g: 300,
        totals: {
          kcal: 600,
          protein_g: 40,
          carbs_g: 60,
          sugars_g: 4,
          fiber_g: 7,
          fat_g: 20,
          saturated_fat_g: 5,
          salt_g: 1.2,
          micros: {},
        },
        micros_source: 'label',
        source: 'search',
      });
      await catalog.saveCustomProduct(makeCustomProduct('custom_keep_tx', 'Zostaje po rollbacku'));

      const backupJson = JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        kind: 'calorie-tracker/full-backup',
        entries: [
          { ...existingEntry, entry_id: 'new_1', name: 'Nowy 1' },
          { ...existingEntry, entry_id: 'new_2', name: 'Nowy 2' },
        ],
        customProducts: [makeCustomProduct('custom_new', 'Nowy produkt')],
      });

      const origPut = IDBObjectStore.prototype.put;
      let putCalls = 0;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ) {
        if (this.name === 'diary_entries') {
          putCalls++;
          if (putCalls === 2) {
            throw new Error('Simulated mid-transaction IndexedDB failure');
          }
        }
        return origPut.call(this, value, key);
      });

      await expect(sync.importFullBackupJson(backupJson, 'replace')).rejects.toThrow(
        'Simulated mid-transaction IndexedDB failure',
      );

      // Transaction aborted -> clear() and first put() were both rolled back!
      const afterEntries = await diary.getAllActiveEntries();
      expect(afterEntries.map((e) => e.entry_id)).toEqual([existingEntry.entry_id]);
      expect(afterEntries[0].name).toBe('Obiad do zachowania');
      const afterCustom = await catalog.getCustomProducts(true);
      expect(afterCustom.map((p) => p.product_id)).toEqual(['custom_keep_tx']);

      await closeAppDB(dbName);
    });
  });

  describe('SyncEngine 404 cached folder recovery', () => {
    it('clears stale kv_meta drive_folders on HTTP 404, recreates folders once, and succeeds', async () => {
      const dbName = `test_folder_404_recover_${Date.now()}`;
      const db = await getAppDB(dbName);
      await db.put('kv_meta', { key: 'drive_folders', value: STALE_FOLDERS, updatedAtMs: Date.now() });

      const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
      auth.setTokenForTesting('tok', 3600);

      let staleCalls = 0;
      const drive = new DriveApiClient({
        getToken: () => 'tok',
        fetchImpl: async (url) => {
          const u = new URL(url);
          const q = u.searchParams.get('q') ?? '';
          if (Object.values(STALE_FOLDERS).some((id) => q.includes(`'${id}'`))) {
            staleCalls++;
            return new Response(JSON.stringify({ error: { code: 404, message: 'Folder not found' } }), { status: 404 });
          }
          if (u.pathname.endsWith('/drive/v3/files') && q) {
            return new Response(JSON.stringify({ files: [] }), { status: 200 });
          }
          if (u.pathname.includes('/upload/drive/v3/files')) {
            return new Response(JSON.stringify({ id: 'uploaded_id', name: 'ok.json' }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'ok', name: 'ok' }), { status: 200 });
        },
      });
      const ensureSpy = vi.spyOn(drive, 'ensureEcosystemFolders').mockResolvedValue(FRESH_FOLDERS);

      const diary = new DiaryRepository(dbName);
      const catalog = new CatalogRepository({ dbName });
      const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => true });

      const entry = await diary.addEntry({
        date: '2026-12-28',
        time: '08:00',
        product_id: 'pl_test',
        ean: null,
        name: 'Test wpis',
        brand: null,
        store: null,
        entered_weight_g: 100,
        eaten_weight_g: 100,
        totals: {
          kcal: 100,
          protein_g: 10,
          carbs_g: 10,
          sugars_g: 1,
          fiber_g: 1,
          fat_g: 2,
          saturated_fat_g: 0.5,
          salt_g: 0.1,
          micros: {},
        },
        micros_source: 'label',
        source: 'search',
      });
      await sync.enqueueMutation('monthly_log', entry.date.slice(0, 7), false);

      const status = await sync.syncNow();
      expect(status.state).toBe('synced');
      expect(status.pendingCount).toBe(0);
      expect(staleCalls).toBeGreaterThan(0);
      expect(ensureSpy).toHaveBeenCalledTimes(1);

      const cachedAfter = await db.get('kv_meta', 'drive_folders');
      expect(cachedAfter?.value).toEqual(FRESH_FOLDERS);

      await closeAppDB(dbName);
    });

    it('recovers once when an empty-outbox pull hits 404 on a stale cached folder', async () => {
      const dbName = `test_folder_404_pull_${Date.now()}`;
      const db = await getAppDB(dbName);
      await db.put('kv_meta', { key: 'drive_folders', value: STALE_FOLDERS, updatedAtMs: Date.now() });

      const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
      auth.setTokenForTesting('tok', 3600);

      const drive = new DriveApiClient({
        getToken: () => 'tok',
        fetchImpl: async (url) => {
          const u = new URL(url);
          const q = u.searchParams.get('q') ?? '';
          if (Object.values(STALE_FOLDERS).some((id) => q.includes(`'${id}'`))) {
            return new Response(JSON.stringify({ error: { code: 404, message: 'Deleted folder' } }), { status: 404 });
          }
          if (u.pathname.endsWith('/drive/v3/files') && q) {
            return new Response(JSON.stringify({ files: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ id: 'ok', name: 'ok.json' }), { status: 200 });
        },
      });
      const ensureSpy = vi.spyOn(drive, 'ensureEcosystemFolders').mockResolvedValue(FRESH_FOLDERS);

      const diary = new DiaryRepository(dbName);
      const catalog = new CatalogRepository({ dbName });
      const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => true });

      const status = await sync.syncNow();
      expect(status.state).toBe('synced');
      expect(ensureSpy).toHaveBeenCalledTimes(1);

      const cachedAfter = await db.get('kv_meta', 'drive_folders');
      expect(cachedAfter?.value).toEqual(FRESH_FOLDERS);

      await closeAppDB(dbName);
    });

    it('attempts folder recovery only once when HTTP 404 persists', async () => {
      const dbName = `test_folder_404_persistent_${Date.now()}`;
      const db = await getAppDB(dbName);
      await db.put('kv_meta', { key: 'drive_folders', value: STALE_FOLDERS, updatedAtMs: Date.now() });

      const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
      auth.setTokenForTesting('tok', 3600);

      const drive = new DriveApiClient({
        getToken: () => 'tok',
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { code: 404, message: 'Still missing' } }), { status: 404 }),
      });
      const ensureSpy = vi.spyOn(drive, 'ensureEcosystemFolders').mockResolvedValue(FRESH_FOLDERS);

      const diary = new DiaryRepository(dbName);
      const catalog = new CatalogRepository({ dbName });
      const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => true });

      const status = await sync.syncNow();
      expect(status.state).toBe('error');
      expect(ensureSpy).toHaveBeenCalledTimes(1);

      await closeAppDB(dbName);
    });
  });
});
