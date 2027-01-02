import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogManifest, ChronologicalLogEntry, MonthlyLogPayload } from '../../src/contracts/types';
import { CatalogRepository, RAM_LIMIT_BYTES, type FetchLike } from '../../src/storage/catalogRepo';
import { closeAppDB, getAppDB } from '../../src/storage/db';
import { DiaryRepository } from '../../src/storage/diaryRepo';
import { DriveApiClient } from '../../src/sync/driveClient';
import { GisAuthService } from '../../src/sync/gisAuth';
import { SyncEngine } from '../../src/sync/syncEngine';

const catalogRoot = resolve(process.cwd(), 'public/catalog');

/** Serves public/catalog/* directly from disk to test the real 45,258-product sharded DB. */
const diskCatalogFetch: FetchLike = async (url) => {
  const rel = url.replace(/^\/catalog\//, '');
  const full = resolve(catalogRoot, rel);
  const text = readFileSync(full, 'utf8');
  return new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } });
};

/** Deterministic in-memory Google Drive API v3 simulator. */
class FakeDriveServer {
  private seq = 1;
  files = new Map<string, { id: string; name: string; mimeType: string; parents: string[]; content: string; modifiedTime: string }>();
  forceUnauthorized = false;

  findByName(name: string): { id: string; content: string } | undefined {
    for (const f of this.files.values()) {
      if (f.name === name) return f;
    }
    return undefined;
  }

  fetch: FetchLike = async (url, init = {}) => {
    const auth = new Headers(init.headers).get('Authorization') ?? '';
    if (this.forceUnauthorized || !auth.startsWith('Bearer ')) {
      return new Response('Unauthorized', { status: 401 });
    }
    const method = (init.method ?? 'GET').toUpperCase();
    const u = new URL(url);

    // Search/list files
    if (method === 'GET' && u.pathname.endsWith('/drive/v3/files') && u.searchParams.has('q')) {
      const q = u.searchParams.get('q') ?? '';
      const nameMatch = q.match(/name = '([^']+)'/);
      const parentMatch = q.match(/'([^']+)' in parents/);
      const mimeMatch = q.match(/mimeType = '([^']+)'/);
      const out = [...this.files.values()].filter((f) => {
        if (nameMatch && f.name !== nameMatch[1]) return false;
        if (parentMatch) {
          const want = parentMatch[1];
          if (want === 'root') {
            if (f.parents.length !== 0 && !f.parents.includes('root')) return false;
          } else if (!f.parents.includes(want)) return false;
        }
        if (mimeMatch && f.mimeType !== mimeMatch[1]) return false;
        return true;
      });
      return new Response(JSON.stringify({ files: out }), { status: 200 });
    }

    // Download media
    const fileIdMatch = u.pathname.match(/\/drive\/v3\/files\/([^/]+)$/);
    if (method === 'GET' && fileIdMatch && u.searchParams.get('alt') === 'media') {
      const f = this.files.get(fileIdMatch[1]);
      if (!f) return new Response('Not found', { status: 404 });
      return new Response(f.content, { status: 200 });
    }

    // Create folder (JSON metadata POST)
    if (method === 'POST' && u.pathname.endsWith('/drive/v3/files') && !u.pathname.includes('/upload/')) {
      const meta = JSON.parse(String(init.body ?? '{}')) as { name: string; mimeType: string; parents?: string[] };
      const id = `drv_${this.seq++}`;
      const rec = { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents ?? [], content: '', modifiedTime: new Date().toISOString() };
      this.files.set(id, rec);
      return new Response(JSON.stringify(rec), { status: 200 });
    }

    // Multipart upload POST
    if (method === 'POST' && u.pathname.includes('/upload/drive/v3/files')) {
      const ct = new Headers(init.headers).get('Content-Type') ?? '';
      const bm = ct.match(/boundary=([^\s;]+)/);
      const raw = String(init.body ?? '');
      const parts = raw.split(`--${bm?.[1]}`);
      const metaJson = parts[1]?.split('\r\n\r\n').slice(1).join('\r\n\r\n').trim() ?? '{}';
      const bodyJson = parts[2]?.split('\r\n\r\n').slice(1).join('\r\n\r\n').trim() ?? '{}';
      const meta = JSON.parse(metaJson) as { name: string; mimeType: string; parents?: string[] };
      const id = `drv_${this.seq++}`;
      const rec = { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents ?? [], content: bodyJson, modifiedTime: new Date().toISOString() };
      this.files.set(id, rec);
      return new Response(JSON.stringify(rec), { status: 200 });
    }

    // PATCH media update
    if (method === 'PATCH' && u.pathname.includes('/upload/drive/v3/files/')) {
      const id = u.pathname.split('/').pop()!;
      const cur = this.files.get(id);
      if (!cur) return new Response('Not found', { status: 404 });
      cur.content = String(init.body ?? '');
      cur.modifiedTime = new Date().toISOString();
      return new Response(JSON.stringify(cur), { status: 200 });
    }

    // PATCH moveFile (addParents / removeParents)
    if (method === 'PATCH' && fileIdMatch) {
      const cur = this.files.get(fileIdMatch[1]);
      if (!cur) return new Response('Not found', { status: 404 });
      const addP = u.searchParams.get('addParents');
      const remP = u.searchParams.get('removeParents');
      cur.parents = cur.parents.filter((p) => p !== remP);
      if (addP) cur.parents.push(addP);
      return new Response(JSON.stringify({ id: cur.id }), { status: 200 });
    }

    return new Response(`Unhandled ${method} ${url}`, { status: 500 });
  };
}

describe('Sharded Catalog Performance, RAM Budget & IndexedDB LRU Protection', () => {
  it('searches 45,258 products loading <= 3 shards/query and stays far under 15 MB RAM', async () => {
    const dbName = `test_catalog_perf_${Date.now()}`;
    const repo = new CatalogRepository({ fetchImpl: diskCatalogFetch, dbName, idbMaxBytes: 2_000_000 });
    const manifest: CatalogManifest = await repo.getManifest();
    expect(manifest.totalProducts).toBe(45258);

    const queries = [
      'rostbef', 'pierś z kurczaka', 'skyr lidl', 'drożdżówka z serem',
      'szamamm żabka', 'mleko biedronka', 'kabanosy', 'ziemniaki',
      'ryż biały', 'makaron', 'płatki owsiane', 'k-classic', 'pikok', 'vitanella', 'łosoś',
    ];
    const t0 = performance.now();
    for (const q of queries) {
      const res = await repo.search(q, { limit: 15 });
      expect(res.shardsLoaded.length).toBeLessThanOrEqual(3);
      expect(res.results.length).toBeGreaterThan(0);
    }
    const elapsedMs = performance.now() - t0;
    const avgMs = elapsedMs / queries.length;
    expect(avgMs).toBeLessThan(120);

    const stats = await repo.getMemoryStats();
    // Bounded in-memory LRU enforces <= 12 search shards and < 15 MB RAM
    expect(stats.inMemoryShards.search).toBeLessThanOrEqual(12);
    expect(stats.inMemoryBytes).toBeLessThan(RAM_LIMIT_BYTES);
    // IndexedDB LRU cap (2 MB here) evicted oldest shards cleanly
    expect(stats.idbShardBytes).toBeLessThanOrEqual(2_000_000);

    // Real EAN lookup loads ONLY 1 EAN shard + 1 detail shard
    const plEanMeta = manifest.eanShards.find((s) => s.prefix?.startsWith('590'))!;
    const eanSample = JSON.parse(readFileSync(resolve(catalogRoot, plEanMeta.path), 'utf8')) as Record<string, [string, string]>;
    const firstEan = Object.keys(eanSample)[0];
    const eanRes = await repo.lookupByEan(firstEan, false);
    expect(eanRes.status).toBe('found');
    if (eanRes.status === 'found') {
      expect(eanRes.source).toBe('local_shard');
      expect(eanRes.shardsLoaded).toBe(2);
    }

    // Scale barcode (20-29) & invalid checksum
    const scaleRes = await repo.lookupByEan('2101234005009', false);
    expect(scaleRes.status).toBe('scale_barcode');
    const badRes = await repo.lookupByEan('5900000000001', false);
    expect(badRes.status).toBe('invalid_checksum');

    // Non-destructive label override + revert
    if (eanRes.status === 'found') {
      const origKcal = eanRes.product.per_100g.kcal;
      await repo.saveOverride(eanRes.product.product_id, { per_100g: { kcal: 777 } });
      const overridden = await repo.getProductById(eanRes.product.product_id);
      expect(overridden?.hasOverride).toBe(true);
      expect(overridden?.product.per_100g.kcal).toBe(777);
      await repo.revertOverride(eanRes.product.product_id);
      const reverted = await repo.getProductById(eanRes.product.product_id);
      expect(reverted?.hasOverride).toBe(false);
      expect(reverted?.product.per_100g.kcal).toBe(origKcal);
    }

    await closeAppDB(dbName);
  });
});

describe('Offline-First Queue, Google Drive GIS Sync, LWW Conflict Backup & IntegrationInbox', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('queues offline edits, syncs to /PersonalEcosystem/, resolves conflicts with backup, ingests inbox, and handles 401', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));

    const dbName = `test_sync_${Date.now()}`;
    const fakeDrive = new FakeDriveServer();
    let online = false;

    const auth = new GisAuthService({ initialClientId: 'test-client.apps.googleusercontent.com' });
    auth.setTokenForTesting('fake_in_memory_token', 3600);
    // Token MUST NOT exist in localStorage or sessionStorage
    expect(JSON.stringify(localStorage)).not.toContain('fake_in_memory_token');
    expect(JSON.stringify(sessionStorage)).not.toContain('fake_in_memory_token');

    const catalog = new CatalogRepository({ fetchImpl: diskCatalogFetch, dbName });
    const diary = new DiaryRepository(dbName);
    const drive = new DriveApiClient({
      fetchImpl: fakeDrive.fetch,
      getToken: () => auth.getValidAccessToken(),
      onUnauthorized: () => auth.clearAccessToken(),
    });
    const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => online });

    // 1. Add diary entry while OFFLINE
    const e1 = await diary.addEntry({
      date: '2026-12-28',
      time: '12:30',
      product_id: 'usda_174002',
      ean: null,
      name: 'Rostbef wołowy',
      brand: null,
      store: null,
      entered_weight_g: 220,
      eaten_weight_g: 220,
      totals: { kcal: 400, protein_g: 60, carbs_g: 0, sugars_g: 0, fiber_g: 0, fat_g: 17, saturated_fat_g: 8, salt_g: 0.4, micros: {} },
      micros_source: 'label',
      source: 'nl',
    });
    await sync.enqueueMutation('monthly_log', '2026-12', false);
    const stOffline = await sync.syncNow();
    expect(stOffline.state).toBe('offline');
    expect(stOffline.pendingCount).toBe(1);

    // 2. Come ONLINE -> full sync creates /PersonalEcosystem/ tree & uploads monthly log + daily backup
    online = true;
    const stOnline = await sync.syncNow();
    expect(stOnline.state).toBe('synced');
    expect(stOnline.pendingCount).toBe(0);
    const remoteLog = fakeDrive.findByName('logs-2026-12.json');
    expect(remoteLog).toBeDefined();
    const parsedLog = JSON.parse(remoteLog!.content) as MonthlyLogPayload;
    expect(parsedLog.entries[e1.entry_id]?.name).toBe('Rostbef wołowy');
    const dNow = new Date();
    const todayStr = `${dNow.getFullYear()}-${String(dNow.getMonth() + 1).padStart(2, '0')}-${String(dNow.getDate()).padStart(2, '0')}`;
    expect(fakeDrive.findByName(`backup-daily-${todayStr}.json`)).toBeDefined();

    // 3. Simulate another device editing the SAME entry with a newer timestamp + adding a second entry
    const remoteNewer: ChronologicalLogEntry = {
      ...e1,
      eaten_weight_g: 260,
      totals: { ...e1.totals, kcal: 472 },
      updatedAtMs: e1.updatedAtMs + 5000,
      deviceId: 'dev_ipad_other',
    };
    const remoteExtra: ChronologicalLogEntry = {
      ...e1,
      entry_id: 'remote_only_entry_1',
      time: '18:00',
      name: 'Skyr Lidl',
      deviceId: 'dev_ipad_other',
    };
    const fRec = fakeDrive.files.get(remoteLog!.id)!;
    fRec.content = JSON.stringify({
      ...parsedLog,
      entries: { [e1.entry_id]: remoteNewer, [remoteExtra.entry_id]: remoteExtra },
    });

    // Local device also made a slightly older edit -> triggers conflict snapshot + LWW remote win
    await diary.updateEntry(e1.entry_id, { note: 'local note' });
    // Ensure remote wins timestamp comparison for deterministic conflict test
    const db = await getAppDB(dbName);
    const locRec = await db.get('diary_entries', e1.entry_id);
    if (locRec) {
      locRec.updatedAtMs = e1.updatedAtMs + 1000;
      await db.put('diary_entries', locRec);
    }

    const stMerge = await sync.syncNow();
    expect(stMerge.state).toBe('synced');
    expect(stMerge.lastConflictCount).toBe(1);
    const mergedDay = await diary.getEntriesByDate('2026-12-28');
    expect(mergedDay.length).toBe(2);
    expect(mergedDay.find((x) => x.entry_id === e1.entry_id)?.totals.kcal).toBe(472);
    // Conflict snapshot archived in backups/
    const conflictFile = [...fakeDrive.files.values()].find((f) => f.name.startsWith('conflict-2026-12-'));
    expect(conflictFile).toBeDefined();

    // 4. IntegrationInbox ingestion (shopping app drops purchase-001.json)
    const folders = await sync.ensureFolders();
    fakeDrive.files.set('drv_inbox_1', {
      id: 'drv_inbox_1',
      name: 'purchase-001.json',
      mimeType: 'application/json',
      parents: [folders.integrationInbox],
      modifiedTime: new Date().toISOString(),
      content: JSON.stringify({
        schemaVersion: '1.0.0',
        kind: 'shopping-app/purchases',
        batch_id: '001',
        producer: 'shopping-app',
        createdAtMs: Date.now(),
        items: [
          {
            purchase_item_id: 'pur_1',
            name: 'Skyr Pilos',
            brand: 'Pilos',
            store: 'Lidl',
            package_weight_g: 150,
            quantity: 3,
            price_pln: 2.99,
            promo: true,
            purchasedAtMs: Date.now(),
          },
        ],
      }),
    });

    const stInbox = await sync.syncNow();
    expect(stInbox.inboxItemsLoaded).toBe(1);
    // purchase-001.json was moved to processed/
    expect(fakeDrive.files.get('drv_inbox_1')?.parents).toContain(folders.inboxProcessed);
    const fridge = await diary.getActiveInboxPurchases();
    expect(fridge.length).toBe(1);
    expect(fridge[0].product_id).toBeTruthy(); // matched against real sharded catalog!

    // 5. HTTP 401 clears in-memory token and transitions to auth_required
    fakeDrive.forceUnauthorized = true;
    await sync.enqueueMutation('profile', undefined, false);
    const st401 = await sync.syncNow();
    expect(st401.state).toBe('auth_required');
    expect(auth.getValidAccessToken()).toBeNull();

    await closeAppDB(dbName);
  });
});
