import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { SearchIndexEntry } from '../../src/contracts/types';
import { CatalogRepository } from '../../src/storage/catalogRepo';
import { closeAppDB } from '../../src/storage/db';
import { DiaryRepository } from '../../src/storage/diaryRepo';
import { DriveApiClient } from '../../src/sync/driveClient';
import { CONSUMED_HUB_EVENTS_KEY, HUB_INBOX_LOCAL_KEY, isDrinkName } from '../../src/sync/ecosystemSignal';
import { GisAuthService } from '../../src/sync/gisAuth';
import { isSafeAutoFuzzyMatch, SyncEngine } from '../../src/sync/syncEngine';

describe('P1/P2/P3 regressions', () => {
  it('narrowed DRINK_NAME_RE / isDrinkName excludes non-drink foods and keeps real drinks', () => {
    expect(isDrinkName('Dżem zero cukru')).toBe(false);
    expect(isDrinkName('Baton proteinowy zero')).toBe(false);
    expect(isDrinkName('Mleko zagęszczone słodzone')).toBe(false);
    expect(isDrinkName('Mleko skondensowane')).toBe(false);
    expect(isDrinkName('Mleko w proszku')).toBe(false);
    expect(isDrinkName('Jogurt naturalny zero')).toBe(false);

    expect(isDrinkName('Woda (250 ml)')).toBe(true);
    expect(isDrinkName('Coca-Cola Zero')).toBe(true);
    expect(isDrinkName('Pepsi Max Zero')).toBe(true);
    expect(isDrinkName('Kawa latte')).toBe(true);
    expect(isDrinkName('Mleko 2%')).toBe(true);
    expect(isDrinkName('Herbata zielona')).toBe(true);
    expect(isDrinkName('Sok pomarańczowy')).toBe(true);
  });

  it('isSafeAutoFuzzyMatch rejects weak prefix + store bonus and accepts exact/inflected matches', () => {
    const whey: SearchIndexEntry = {
      id: 'off_1',
      n: 'Serwatka białkowa',
      nf: 'serwatka bialkowa',
      s: ['Lidl'],
      c: 'other',
      k: 380,
      p: 80,
      cb: 5,
      f: 3,
      d: 'd_000',
    };
    // "Ser" -> "Serwatka" with +10 Lidl boost produces score 22+ but is only a weak prefix match
    expect(isSafeAutoFuzzyMatch('Ser', { entry: whey, score: 22, matchedTokens: 1 }, 'Lidl')).toBe(false);

    const skyr: SearchIndexEntry = {
      id: 'off_2',
      n: 'Skyr naturalny',
      nf: 'skyr naturalny pilos lidl',
      b: 'Pilos',
      s: ['Lidl'],
      c: 'dairy',
      k: 64,
      p: 12,
      cb: 4,
      f: 0,
      d: 'd_000',
    };
    expect(isSafeAutoFuzzyMatch('Skyr Pilos', { entry: skyr, score: 42, matchedTokens: 2 }, 'Lidl')).toBe(true);
  });

  it('ingestHubInboxMeals uses deterministic hub_${eventId} entry_id and never duplicates after >300 cache reset', async () => {
    const dbName = `test_hub_dedup_${Date.now()}`;
    const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
    const drive = new DriveApiClient({ getToken: () => null });
    const diary = new DiaryRepository(dbName);
    const catalog = new CatalogRepository({ dbName });
    const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => false });

    const payload = {
      events: [
        {
          id: 'ev_12345',
          targetApp: 'kalorie-pwa',
          kind: 'meal_entry',
          targetDate: '2026-12-28',
          payload: { description: 'Owsianka z Hubu', time: '08:15', kcal: 420, proteinG: 28, carbsG: 52, fatG: 10 },
        },
      ],
    };
    localStorage.setItem(HUB_INBOX_LOCAL_KEY, JSON.stringify(payload));
    localStorage.removeItem(CONSUMED_HUB_EVENTS_KEY);

    const first = await sync.ingestHubInboxMeals();
    expect(first).toBe(1);

    // Simulate >300 events rotating out of CONSUMED_HUB_EVENTS_KEY or second device sync
    localStorage.removeItem(CONSUMED_HUB_EVENTS_KEY);
    const second = await sync.ingestHubInboxMeals();
    expect(second).toBe(0);

    const entries = await diary.getEntriesByDate('2026-12-28');
    expect(entries).toHaveLength(1);
    expect(entries[0].entry_id).toBe('hub_ev_12345');

    localStorage.removeItem(HUB_INBOX_LOCAL_KEY);
    localStorage.removeItem(CONSUMED_HUB_EVENTS_KEY);
    await closeAppDB(dbName);
  });

  it('ingestIntegrationInbox reads 02_EVENTS/recent-purchases.json and deduplicates by purchase_item_id', async () => {
    const dbName = `test_mirror_dedup_${Date.now()}`;
    const auth = new GisAuthService({ initialClientId: 'test.apps.googleusercontent.com' });
    auth.setTokenForTesting('tok', 3600);

    const nowMs = Date.now();
    const sharedItem = {
      purchase_item_id: 'dup_pur_1',
      product_id: 'pl_skyr_naturalny',
      name: 'Skyr naturalny',
      store: 'Lidl',
      purchasedAtMs: nowMs,
    };
    const mirrorOnlyItem = {
      purchase_item_id: 'mirror_pur_2',
      product_id: 'pl_mleko_2',
      name: 'Mleko 2%',
      store: 'Biedronka',
      purchasedAtMs: nowMs,
    };

    const drive = new DriveApiClient({
      getToken: () => 'tok',
      fetchImpl: async (url) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/drive/v3/files') && u.searchParams.has('q')) {
          const q = u.searchParams.get('q') ?? '';
          if (q.includes("'inbox_id' in parents")) {
            return new Response(
              JSON.stringify({ files: [{ id: 'f_legacy', name: 'recent-purchases.json', mimeType: 'application/json' }] }),
              { status: 200 },
            );
          }
          if (q.includes("name = '02_EVENTS'")) {
            return new Response(
              JSON.stringify({ files: [{ id: 'ev_dir', name: '02_EVENTS', mimeType: 'application/vnd.google-apps.folder' }] }),
              { status: 200 },
            );
          }
          if (q.includes("name = 'recent-purchases.json'") && q.includes("'ev_dir' in parents")) {
            return new Response(
              JSON.stringify({ files: [{ id: 'f_mirror', name: 'recent-purchases.json', mimeType: 'application/json' }] }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ files: [] }), { status: 200 });
        }
        if (u.pathname.endsWith('/f_legacy')) {
          return new Response(
            JSON.stringify({ batch_id: 'b1', createdAtMs: nowMs, items: [sharedItem] }),
            { status: 200 },
          );
        }
        if (u.pathname.endsWith('/f_mirror')) {
          return new Response(
            JSON.stringify({ batch_id: 'b2', createdAtMs: nowMs, items: [sharedItem, mirrorOnlyItem] }),
            { status: 200 },
          );
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const diary = new DiaryRepository(dbName);
    const catalog = new CatalogRepository({ dbName });
    const sync = new SyncEngine(auth, drive, diary, catalog, { dbName, isOnline: () => true });

    const folders = {
      root: 'root_id',
      sharedCatalog: 'sc_id',
      calorieTracker: 'ct_id',
      logs: 'logs_id',
      backups: 'bk_id',
      integrationInbox: 'inbox_id',
      inboxProcessed: 'proc_id',
    };

    const importedFirst = await sync.ingestIntegrationInbox(folders);
    expect(importedFirst).toBe(2);

    const importedSecond = await sync.ingestIntegrationInbox(folders);
    expect(importedSecond).toBe(0);

    const active = await diary.getActiveInboxPurchases(nowMs);
    expect(active.map((x) => x.purchase_item_id).sort()).toEqual(['dup_pur_1', 'mirror_pur_2']);

    await closeAppDB(dbName);
  });
});
