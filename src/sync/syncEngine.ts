/**
 * Offline-First Google Drive Sync Engine & IntegrationInbox Reader.
 *
 * Responsibilities:
 *  - Durable `sync_outbox` queue in IndexedDB with exponential backoff (never loses local edits).
 *  - Monthly log partitioning (`logs-YYYY-MM.json`) with preflight fetch + UUID LWW merge
 *    + conflict snapshots archived in `/PersonalEcosystem/CalorieTracker/backups/conflict-*.json`.
 *  - Syncs `user-custom-products.json` & `user-overrides.json` into `/PersonalEcosystem/SharedCatalog/`.
 *  - Syncs `profile.json`, `settings.json`, `composite-meals.json`, `habits.json` & daily backups.
 *  - Reads `/PersonalEcosystem/IntegrationInbox/` (`recent-purchases.json`, `purchase-*.json`)
 *    and supports manual JSON import + full JSON export.
 */
import type {
  AppSettings,
  CatalogProduct,
  ChronologicalLogEntry,
  CompositeMeal,
  EcosystemEnvelope,
  IntegrationPurchaseItem,
  MonthlyLogPayload,
  ProductOverride,
  UserProfile,
} from '../contracts/types';
import { SCHEMA_VERSION } from '../contracts/types';
import { integrationInboxBatchSchema } from '../contracts/schemas';
import { buildHabitSnapshot, localDate } from '../engines/habits/habits';
import { prepareQuery, type SearchResult } from '../engines/search/search';
import { foldPolish, tokenize } from '../engines/search/text';
import { getAppDB, type AppDB, type DiaryRecord, type SyncOutboxItem } from '../storage/db';
import type { CatalogRepository } from '../storage/catalogRepo';
import type { DiaryRepository } from '../storage/diaryRepo';
import { DriveApiClient, DriveApiError, DriveAuthError, type EcosystemFolderIds } from './driveClient';
import {
  buildKalorieSignal,
  fetchActiveKalorieDirective,
  fetchPendingKalorieHubMeals,
  markKalorieHubMealsConsumed,
  publishKalorieSignal,
} from './ecosystemSignal';
import type { GisAuthService } from './gisAuth';

export type SyncStateKind = 'idle' | 'syncing' | 'synced' | 'offline' | 'auth_required' | 'error';

export interface SyncStatus {
  state: SyncStateKind;
  pendingCount: number;
  lastSyncedAtMs: number | null;
  lastError: string | null;
  lastConflictCount: number;
  inboxItemsLoaded: number;
}

type SyncListener = (status: SyncStatus) => void;

export class SyncEngine {
  private folders: EcosystemFolderIds | null = null;
  private syncing = false;
  private status: SyncStatus = {
    state: 'idle',
    pendingCount: 0,
    lastSyncedAtMs: null,
    lastError: null,
    lastConflictCount: 0,
    inboxItemsLoaded: 0,
  };
  private listeners = new Set<SyncListener>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly dbName: string;
  private readonly isOnline: () => boolean;

  constructor(
    private readonly auth: GisAuthService,
    private readonly drive: DriveApiClient,
    private readonly diary: DiaryRepository,
    private readonly catalog: CatalogRepository,
    opts: { dbName?: string; isOnline?: () => boolean } = {},
  ) {
    this.dbName = opts.dbName ?? 'CalorieTrackerDB';
    this.isOnline = opts.isOnline ?? (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  }

  private async db(): Promise<AppDB> {
    return getAppDB(this.dbName);
  }

  subscribe(fn: SyncListener): () => void {
    this.listeners.add(fn);
    fn({ ...this.status });
    return () => this.listeners.delete(fn);
  }

  getSyncStatus(): SyncStatus {
    return { ...this.status };
  }

  private emit(patch: Partial<SyncStatus> = {}): void {
    this.status = { ...this.status, ...patch };
    const snap = { ...this.status };
    for (const fn of this.listeners) fn(snap);
  }

  async refreshPendingCount(): Promise<number> {
    const db = await this.db();
    const count = await db.count('sync_outbox');
    const online = this.isOnline();
    this.emit({
      pendingCount: count,
      state: !online ? 'offline' : this.status.state,
    });
    return count;
  }

  /**
   * Enqueues a durable local mutation in IndexedDB and schedules a debounced background sync.
   * Deduplicates by (target, partition) so rapid edits coalesce cleanly.
   */
  async enqueueMutation(
    target: SyncOutboxItem['target'],
    partition?: string,
    autoSchedule = true,
  ): Promise<void> {
    const db = await this.db();
    const opId = partition ? `${target}:${partition}` : target;
    const item: SyncOutboxItem = {
      op_id: opId,
      target,
      partition,
      createdAtMs: Date.now(),
      attempts: 0,
      nextRetryAtMs: 0,
    };
    await db.put('sync_outbox', item);
    const pendingCount = await db.count('sync_outbox');
    this.emit({
      pendingCount,
      state: !this.isOnline()
        ? 'offline'
        : this.auth.getValidAccessToken()
          ? this.status.state
          : 'auth_required',
    });
    if (autoSchedule) this.scheduleBackgroundSync();
  }

  scheduleBackgroundSync(delayMs = 2500): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.isOnline() && this.auth.getValidAccessToken()) {
        void this.syncNow().catch(() => {});
      }
    }, delayMs);
  }

  async ensureFolders(): Promise<EcosystemFolderIds> {
    if (this.folders) return this.folders;
    const db = await this.db();
    const cached = await db.get('kv_meta', 'drive_folders');
    if (cached?.value) {
      this.folders = cached.value as EcosystemFolderIds;
      return this.folders;
    }
    this.folders = await this.drive.ensureEcosystemFolders();
    await db.put('kv_meta', { key: 'drive_folders', value: this.folders, updatedAtMs: Date.now() });
    return this.folders;
  }

  clearCachedFolders(): void {
    this.folders = null;
    void this.db()
      .then((db) => db.delete('kv_meta', 'drive_folders'))
      .catch(() => {});
  }

  private async refreshFoldersAfterNotFound(): Promise<EcosystemFolderIds> {
    this.folders = null;
    const db = await this.db();
    await db.delete('kv_meta', 'drive_folders');
    const fresh = await this.drive.ensureEcosystemFolders();
    this.folders = fresh;
    await db.put('kv_meta', { key: 'drive_folders', value: fresh, updatedAtMs: Date.now() });
    return fresh;
  }

  /**
   * Processes the offline outbox, merges remote changes (entry-level LWW),
   * checks IntegrationInbox, and ensures a daily backup exists.
   */
  async syncNow(opts: { forceRetry?: boolean; pullAllMonths?: boolean } = {}): Promise<SyncStatus> {
    if (this.syncing) return this.getSyncStatus();
    const db = await this.db();
    const pendingCount = await db.count('sync_outbox');
    if (!this.isOnline()) {
      this.emit({ state: 'offline', pendingCount, lastError: null });
      return this.getSyncStatus();
    }
    if (!this.auth.getValidAccessToken()) {
      this.emit({ state: 'auth_required', pendingCount });
      return this.getSyncStatus();
    }

    this.syncing = true;
    this.emit({ state: 'syncing', pendingCount, lastError: null });
    let conflictsTotal = 0;

    try {
      let folders = await this.ensureFolders();
      let folderRecoveryAttempted = false;
      const withFolderRetry = async <T>(fn: (f: EcosystemFolderIds) => Promise<T>): Promise<T> => {
        try {
          return await fn(folders);
        } catch (err) {
          if (err instanceof DriveApiError && err.status === 404 && !folderRecoveryAttempted) {
            folderRecoveryAttempted = true;
            folders = await this.refreshFoldersAfterNotFound();
            return await fn(folders);
          }
          throw err;
        }
      };

      const now = Date.now();
      const outbox = await db.getAllFromIndex('sync_outbox', 'by_createdAtMs');
      const syncedMonths = new Set<string>();
      let firstOpError: string | null = null;

      for (const op of outbox) {
        if (!opts.forceRetry && op.nextRetryAtMs > now) continue;
        try {
          await withFolderRetry(async (activeFolders) => {
            if (op.target === 'monthly_log' && op.partition) {
              conflictsTotal += await this.syncMonth(activeFolders, op.partition);
              syncedMonths.add(op.partition);
            } else if (op.target === 'custom_products') {
              await this.syncCustomProducts(activeFolders);
            } else if (op.target === 'overrides') {
              await this.syncOverrides(activeFolders);
            } else if (op.target === 'composite_meals') {
              await this.syncCompositeMeals(activeFolders);
            } else if (op.target === 'profile') {
              await this.syncProfile(activeFolders);
            } else if (op.target === 'settings') {
              await this.syncSettings(activeFolders);
            } else if (op.target === 'habits') {
              await this.pushHabitsSnapshot(activeFolders);
            }
          });
          // Conditional delete: keep item queued if user edited it again while uploading
          const latest = await db.get('sync_outbox', op.op_id);
          if (latest && latest.createdAtMs === op.createdAtMs) {
            await db.delete('sync_outbox', op.op_id);
          }
        } catch (err) {
          if (err instanceof DriveAuthError) throw err;
          const msg = err instanceof Error ? err.message : String(err);
          if (!firstOpError) firstOpError = msg;
          const attempts = op.attempts + 1;
          const backoffMs = Math.min(5 * 60_000, 2000 * Math.pow(2, attempts - 1));
          const latest = await db.get('sync_outbox', op.op_id);
          if (latest && latest.createdAtMs === op.createdAtMs) {
            await db.put('sync_outbox', {
              ...latest,
              attempts,
              nextRetryAtMs: Date.now() + backoffMs,
              lastError: msg,
            });
          }
        }
      }

      // Always pull current month (and previous month on rollover/reconnect) if not already merged
      const currentMonth = localDate(now).slice(0, 7);
      const prevDate = new Date(now);
      prevDate.setDate(1);
      prevDate.setMonth(prevDate.getMonth() - 1);
      const prevMonth = localDate(prevDate.getTime()).slice(0, 7);
      if (!syncedMonths.has(currentMonth)) {
        conflictsTotal += await withFolderRetry((f) => this.syncMonth(f, currentMonth));
        syncedMonths.add(currentMonth);
      }
      const lastSyncedRec = await db.get('kv_meta', 'last_synced_at');
      const lastSyncedMonth = typeof lastSyncedRec?.value === 'number' ? localDate(lastSyncedRec.value).slice(0, 7) : null;
      if ((opts.pullAllMonths || (lastSyncedMonth && lastSyncedMonth !== currentMonth)) && !syncedMonths.has(prevMonth)) {
        conflictsTotal += await withFolderRetry((f) => this.syncMonth(f, prevMonth));
        syncedMonths.add(prevMonth);
      }

      // Optionally pull all remote months (e.g. first login on a fresh device)
      if (opts.pullAllMonths) {
        const remoteLogFiles = await withFolderRetry((f) => this.drive.listFolder(f.logs));
        for (const f of remoteLogFiles) {
          const m = f.name.match(/^logs-(\d{4}-\d{2})\.json$/);
          if (m && !syncedMonths.has(m[1])) {
            conflictsTotal += await withFolderRetry((af) => this.syncMonth(af, m[1]));
          }
        }
        await withFolderRetry((f) => this.syncCustomProducts(f));
        await withFolderRetry((f) => this.syncOverrides(f));
        await withFolderRetry((f) => this.syncCompositeMeals(f));
        await withFolderRetry((f) => this.syncProfile(f));
        await withFolderRetry((f) => this.syncSettings(f));
      }

      // Check IntegrationInbox from future shopping app + Hub quick-dispatch inbox
      const inboxCount = await withFolderRetry((f) => this.ingestIntegrationInbox(f));
      const hubMealsCount = await this.ingestHubInboxMeals(folders.root);

      // Daily backup check (at most once per calendar day) + retention pruning
      await withFolderRetry((f) => this.maybeCreateDailyBackup(f, now));

      // Quietly publish today's ecosystem signal (non-blocking, errors swallowed)
      void this.publishEcosystemSignal(folders.root, now);

      const remaining = await db.count('sync_outbox');
      if (!firstOpError) {
        await db.put('kv_meta', { key: 'last_synced_at', value: Date.now(), updatedAtMs: Date.now() });
      }
      const nextState: SyncStateKind = !this.isOnline()
        ? 'offline'
        : firstOpError
          ? 'error'
          : remaining > 0
            ? 'error'
            : 'synced';
      this.emit({
        state: nextState,
        pendingCount: remaining,
        lastSyncedAtMs: firstOpError ? this.status.lastSyncedAtMs : Date.now(),
        lastError: firstOpError ?? (remaining > 0 ? 'Część zmian czeka na ponowną próbę wysyłki.' : null),
        lastConflictCount: conflictsTotal,
        inboxItemsLoaded: inboxCount + hubMealsCount,
      });
    } catch (err) {
      const remaining = await db.count('sync_outbox');
      if (err instanceof DriveAuthError) {
        this.emit({
          state: 'auth_required',
          pendingCount: remaining,
          lastError: err.message,
        });
      } else {
        this.emit({
          state: this.isOnline() ? 'error' : 'offline',
          pendingCount: remaining,
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      this.syncing = false;
    }
    return this.getSyncStatus();
  }

  private async syncMonth(folders: EcosystemFolderIds, month: string): Promise<number> {
    const fileName = `logs-${month}.json`;
    const existing = await this.drive.findFile(fileName, folders.logs);
    let conflictsCount = 0;

    if (existing) {
      const remote = await this.drive.downloadJson<MonthlyLogPayload>(existing.id);
      if (remote && remote.entries && typeof remote.entries === 'object') {
        const { conflicts } = await this.diary.mergeRemoteMonthEntries(remote.entries);
        conflictsCount = conflicts.length;
        if (conflicts.length > 0) {
          // Archive pre-merge snapshot before overwriting remote
          const snapName = `conflict-${month}-${Date.now()}.json`;
          await this.drive.upsertJsonFile(folders.backups, snapName, {
            schemaVersion: SCHEMA_VERSION,
            kind: 'calorie-tracker/conflict-snapshot',
            month,
            createdAtMs: Date.now(),
            conflicts,
          });
        }
      }
    }

    const mergedLocal = await this.diary.getEntriesByMonth(month, true);
    const entriesMap: Record<string, ChronologicalLogEntry> = {};
    for (const e of mergedLocal) entriesMap[e.entry_id] = e;

    const payload: MonthlyLogPayload = {
      schemaVersion: SCHEMA_VERSION,
      kind: 'calorie-tracker/monthly-log',
      month,
      updatedAtMs: Date.now(),
      entries: entriesMap,
    };

    if (existing || mergedLocal.length > 0) {
      await this.drive.upsertJsonFile(folders.logs, fileName, payload, existing?.id);
    }
    return conflictsCount;
  }

  private async syncCustomProducts(folders: EcosystemFolderIds): Promise<void> {
    const fileName = 'user-custom-products.json';
    const existing = await this.drive.findFile(fileName, folders.sharedCatalog);
    const db = await this.db();
    if (existing) {
      const remote = await this.drive.downloadJson<EcosystemEnvelope<(CatalogProduct & { updatedAtMs?: number; deletedAtMs?: number | null })[]>>(existing.id);
      const list = Array.isArray(remote?.data) ? remote.data : [];
      let changed = false;
      for (const r of list) {
        const local = await db.get('custom_products', r.product_id);
        const rTs = r.updatedAtMs ?? 0;
        if (!local || rTs > (local.updatedAtMs ?? 0)) {
          await db.put('custom_products', { ...r, id: r.product_id, updatedAtMs: rTs });
          changed = true;
        }
      }
      if (changed) this.catalog.invalidateUserCatalogCache();
    }
    const all = await this.catalog.getCustomProducts(true);
    const envelope: EcosystemEnvelope<typeof all> = {
      schemaVersion: SCHEMA_VERSION,
      kind: 'shared-catalog/custom-products',
      producer: 'calorie-tracker-pwa',
      updatedAtMs: Date.now(),
      data: all,
    };
    await this.drive.upsertJsonFile(folders.sharedCatalog, fileName, envelope, existing?.id);
  }

  private async syncOverrides(folders: EcosystemFolderIds): Promise<void> {
    const fileName = 'user-overrides.json';
    const existing = await this.drive.findFile(fileName, folders.sharedCatalog);
    const db = await this.db();
    if (existing) {
      const remote = await this.drive.downloadJson<EcosystemEnvelope<ProductOverride[]>>(existing.id);
      const list = Array.isArray(remote?.data) ? remote.data : [];
      let changed = false;
      for (const r of list) {
        const local = await db.get('product_overrides', r.product_id);
        if (!local || r.updatedAtMs > local.updatedAtMs) {
          await db.put('product_overrides', r);
          changed = true;
        }
      }
      if (changed) this.catalog.invalidateUserCatalogCache();
    }
    const all = await this.catalog.getAllOverrides(true);
    const envelope: EcosystemEnvelope<ProductOverride[]> = {
      schemaVersion: SCHEMA_VERSION,
      kind: 'shared-catalog/product-overrides',
      producer: 'calorie-tracker-pwa',
      updatedAtMs: Date.now(),
      data: all,
    };
    await this.drive.upsertJsonFile(folders.sharedCatalog, fileName, envelope, existing?.id);
  }

  private async syncCompositeMeals(folders: EcosystemFolderIds): Promise<void> {
    const fileName = 'composite-meals.json';
    const existing = await this.drive.findFile(fileName, folders.calorieTracker);
    const db = await this.db();
    if (existing) {
      const remote = await this.drive.downloadJson<EcosystemEnvelope<CompositeMeal[]>>(existing.id);
      const list = Array.isArray(remote?.data) ? remote.data : [];
      for (const r of list) {
        const local = await db.get('composite_meals', r.meal_id);
        if (!local || r.updatedAtMs > local.updatedAtMs) {
          await db.put('composite_meals', r);
        }
      }
    }
    const all = await this.diary.getCompositeMeals(true);
    const envelope: EcosystemEnvelope<CompositeMeal[]> = {
      schemaVersion: SCHEMA_VERSION,
      kind: 'calorie-tracker/composite-meals',
      producer: 'calorie-tracker-pwa',
      updatedAtMs: Date.now(),
      data: all,
    };
    await this.drive.upsertJsonFile(folders.calorieTracker, fileName, envelope, existing?.id);
  }

  private async syncProfile(folders: EcosystemFolderIds): Promise<void> {
    const fileName = 'profile.json';
    const existing = await this.drive.findFile(fileName, folders.calorieTracker);
    let local = await this.diary.getProfile();
    if (existing) {
      const remote = await this.drive.downloadJson<EcosystemEnvelope<UserProfile>>(existing.id);
      if (remote?.data && remote.data.updatedAtMs > local.updatedAtMs) {
        local = await this.diary.saveProfile(remote.data, true);
      }
    }
    const envelope: EcosystemEnvelope<UserProfile> = {
      schemaVersion: SCHEMA_VERSION,
      kind: 'calorie-tracker/profile',
      producer: 'calorie-tracker-pwa',
      updatedAtMs: Date.now(),
      data: local,
    };
    await this.drive.upsertJsonFile(folders.calorieTracker, fileName, envelope, existing?.id);
  }

  private async syncSettings(folders: EcosystemFolderIds): Promise<void> {
    const fileName = 'settings.json';
    const existing = await this.drive.findFile(fileName, folders.calorieTracker);
    let local = await this.diary.getSettings();
    if (existing) {
      const remote = await this.drive.downloadJson<EcosystemEnvelope<AppSettings>>(existing.id);
      if (remote?.data && (remote.data.updatedAtMs ?? 0) > (local.updatedAtMs ?? 0)) {
        local = await this.diary.saveSettings(remote.data, true);
      }
    }
    // Never store OAuth access tokens here — only user preferences & public SPA Client ID.
    const envelope: EcosystemEnvelope<AppSettings> = {
      schemaVersion: SCHEMA_VERSION,
      kind: 'calorie-tracker/settings',
      producer: 'calorie-tracker-pwa',
      updatedAtMs: Date.now(),
      data: local,
    };
    await this.drive.upsertJsonFile(folders.calorieTracker, fileName, envelope, existing?.id);
  }

  private async pushHabitsSnapshot(folders: EcosystemFolderIds): Promise<void> {
    const all = await this.diary.getAllActiveEntries();
    const snap = buildHabitSnapshot(all, Date.now());
    await this.drive.upsertJsonFile(folders.calorieTracker, 'habits.json', snap);
  }

  private async publishEcosystemSignal(rootFolderId: string, nowMs: number): Promise<void> {
    try {
      const [allEntries, profile] = await Promise.all([
        this.diary.getAllActiveEntries(),
        this.diary.getProfile(),
      ]);
      const signal = buildKalorieSignal({
        date: localDate(nowMs),
        allEntries,
        profile,
        nowMs,
      });
      await publishKalorieSignal({
        signal,
        auth: this.auth,
        drive: this.drive,
        rootFolderId,
      });
      await fetchActiveKalorieDirective({
        auth: this.auth,
        drive: this.drive,
        rootFolderId,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('eco-directives-updated'));
      }
    } catch {
      // Never break diary sync due to background ecosystem signal publishing
    }
  }

  async ingestIntegrationInbox(foldersArg?: EcosystemFolderIds): Promise<number> {
    const folders = foldersArg ?? (await this.ensureFolders());
    const db = await this.db();
    const existingKeys = new Set<string>(
      (await db.getAllKeys('inbox_purchases')).map((k) => String(k)),
    );
    const seenBatchIds = new Set<string>();
    let totalImported = 0;

    const processRawInbox = async (raw: unknown): Promise<void> => {
      const imported = await this.importInboxObject(raw, { existingKeys, seenBatchIds });
      totalImported += imported;
    };

    // 1. Legacy /PersonalEcosystem/IntegrationInbox/
    const files = await this.drive.listFolder(folders.integrationInbox);
    for (const f of files) {
      if (f.mimeType === 'application/vnd.google-apps.folder') continue;
      if (!f.name.endsWith('.json')) continue;
      if (f.name !== 'recent-purchases.json' && !f.name.startsWith('purchase-')) continue;
      try {
        const raw = await this.drive.downloadJson<unknown>(f.id);
        await processRawInbox(raw);
        if (f.name.startsWith('purchase-')) {
          await this.drive.moveFile(f.id, folders.integrationInbox, folders.inboxProcessed);
        }
      } catch {
        // Malformed external file should never break diary sync
      }
    }

    // 2. Ecosystem mirror /PersonalEcosystem/02_EVENTS/recent-purchases.json (read-only, never moved)
    try {
      const eventsFolder = await this.drive.findFile(
        '02_EVENTS',
        folders.root,
        'application/vnd.google-apps.folder',
      );
      if (eventsFolder) {
        const mirrorFile = await this.drive.findFile('recent-purchases.json', eventsFolder.id);
        if (mirrorFile) {
          const raw = await this.drive.downloadJson<unknown>(mirrorFile.id);
          await processRawInbox(raw);
        }
      }
    } catch {
      // Missing or malformed 02_EVENTS mirror should never break diary sync
    }

    return totalImported;
  }

  async ingestHubInboxMeals(rootFolderId?: string): Promise<number> {
    try {
      const pending = await fetchPendingKalorieHubMeals({
        auth: this.auth,
        drive: this.drive,
        rootFolderId,
      });
      if (pending.length === 0) return 0;

      const db = await this.db();
      const affectedMonths = new Set<string>();
      const consumedIds: string[] = [];
      let insertedCount = 0;

      for (const m of pending) {
        const entryId = `hub_${m.eventId}`;
        const existing = await db.get('diary_entries', entryId);
        if (!existing) {
          const totals = {
            kcal: m.kcal,
            protein_g: m.proteinG,
            carbs_g: m.carbsG,
            sugars_g: 0,
            fiber_g: 0,
            fat_g: m.fatG,
            saturated_fat_g: 0,
            salt_g: 0,
            micros: {},
          };
          await this.diary.addEntry({
            entry_id: entryId,
            date: m.targetDate,
            time: m.time,
            product_id: entryId,
            ean: null,
            name: m.description,
            brand: 'Hub',
            store: null,
            entered_weight_g: 100,
            eaten_weight_g: 100,
            portion_label: 'Wpis z Hubu',
            totals,
            micros_source: 'estimated',
            source: 'quick',
            note: 'Zaimportowano z Centrum Ekosystemu (hub-inbox.json)',
          });
          affectedMonths.add(m.targetDate.slice(0, 7));
          insertedCount++;
        }
        consumedIds.push(m.eventId);
      }

      markKalorieHubMealsConsumed(consumedIds);
      for (const month of affectedMonths) {
        await this.enqueueMutation('monthly_log', month, false);
      }
      return insertedCount;
    } catch {
      return 0;
    }
  }

  /** Manual JSON import fallback for IntegrationInbox batches (works 100% offline). */
  async importInboxJson(jsonText: string): Promise<{ imported: number; resolvedCount: number }> {
    const raw = JSON.parse(jsonText) as unknown;
    return this.importInboxObjectDetailed(raw);
  }

  private async importInboxObject(
    raw: unknown,
    dedup?: { existingKeys: Set<string>; seenBatchIds: Set<string> },
  ): Promise<number> {
    const res = await this.importInboxObjectDetailed(raw, dedup);
    return res.imported;
  }

  private async importInboxObjectDetailed(
    raw: unknown,
    dedup?: { existingKeys: Set<string>; seenBatchIds: Set<string> },
  ): Promise<{ imported: number; resolvedCount: number }> {
    const parsed = integrationInboxBatchSchema.parse(raw);
    let resolvedCount = 0;
    const enriched: IntegrationPurchaseItem[] = [];
    for (const item of parsed.items) {
      if (dedup) {
        if (dedup.seenBatchIds.has(item.purchase_item_id) || dedup.existingKeys.has(item.purchase_item_id)) {
          continue;
        }
        dedup.seenBatchIds.add(item.purchase_item_id);
      }
      let pid = item.product_id ?? null;
      if (!pid && item.ean) {
        const found = await this.catalog.lookupByEan(item.ean, false);
        if (found.status === 'found') pid = found.product.product_id;
      }
      if (!pid) {
        const q = `${item.name} ${item.brand ?? ''}`.trim();
        const search = await this.catalog.search(q, { limit: 1, storeHint: item.store });
        if (search.results.length > 0 && isSafeAutoFuzzyMatch(q, search.results[0], item.store)) {
          pid = search.results[0].entry.id;
        }
      }
      if (pid) resolvedCount++;
      enriched.push({ ...item, product_id: pid });
    }
    if (enriched.length === 0) return { imported: 0, resolvedCount: 0 };
    const imported = await this.diary.saveInboxPurchases(enriched);
    if (dedup) {
      for (const item of enriched) dedup.existingKeys.add(item.purchase_item_id);
    }
    return { imported, resolvedCount };
  }

  private async maybeCreateDailyBackup(folders: EcosystemFolderIds, nowMs: number): Promise<void> {
    const today = localDate(nowMs);
    const db = await this.db();
    const lastBackup = await db.get('kv_meta', 'last_daily_backup_date');
    if (lastBackup?.value === today) return;
    await this.createBackup(folders, today);
    await db.put('kv_meta', { key: 'last_daily_backup_date', value: today, updatedAtMs: nowMs });
    await this.pruneOldDailyBackups(folders, nowMs).catch(() => {});
  }

  private async pruneOldDailyBackups(folders: EcosystemFolderIds, nowMs: number): Promise<void> {
    const settings = await this.diary.getSettings();
    const retentionDays = Math.max(7, Math.min(365, settings.backupRetentionDays || 30));
    const cutoffDate = localDate(nowMs - retentionDays * 86_400_000);
    const files = await this.drive.listFolder(folders.backups);
    const daily = files
      .filter((f) => /^backup-daily-(\d{4}-\d{2}-\d{2})\.json$/.test(f.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    // Always keep at least the 7 most recent daily backups regardless of date gap
    for (let i = 7; i < daily.length; i++) {
      const m = daily[i].name.match(/^backup-daily-(\d{4}-\d{2}-\d{2})\.json$/);
      if (m && m[1] < cutoffDate) {
        await this.drive.trashFile(daily[i].id).catch(() => {});
      }
    }
  }

  async createBackup(foldersArg?: EcosystemFolderIds, dateLabel = localDate(Date.now())): Promise<void> {
    const folders = foldersArg ?? (await this.ensureFolders());
    const bundle = await this.exportAllData({ includeDeleted: true });
    try {
      await this.drive.upsertJsonFile(folders.backups, `backup-daily-${dateLabel}.json`, bundle);
    } catch (err) {
      if (!foldersArg && err instanceof DriveApiError && err.status === 404) {
        const fresh = await this.refreshFoldersAfterNotFound();
        await this.drive.upsertJsonFile(fresh.backups, `backup-daily-${dateLabel}.json`, bundle);
        return;
      }
      throw err;
    }
  }

  async exportAllData(opts: { includeDeleted?: boolean } = {}): Promise<Record<string, unknown>> {
    const includeDeleted = opts.includeDeleted ?? true;
    const [entries, customProducts, overrides, compositeMeals, profile, settings, inbox] = await Promise.all([
      this.diary.getAllEntries(includeDeleted),
      this.catalog.getCustomProducts(includeDeleted),
      this.catalog.getAllOverrides(includeDeleted),
      this.diary.getCompositeMeals(includeDeleted),
      this.diary.getProfile(),
      this.diary.getSettings(),
      this.diary.getActiveInboxPurchases(),
    ]);
    return {
      schemaVersion: SCHEMA_VERSION,
      kind: 'calorie-tracker/full-backup',
      exportedAtMs: Date.now(),
      profile,
      settings,
      entries,
      customProducts,
      overrides,
      compositeMeals,
      inbox,
    };
  }

  async importFullBackupJson(
    jsonText: string,
    mode: 'merge' | 'replace' = 'merge',
  ): Promise<{ entries: number; customProducts: number; overrides: number; compositeMeals: number }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error('Plik nie jest poprawnym formatem JSON.');
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Nieprawidłowa struktura kopii zapasowej.');
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.kind !== 'calorie-tracker/full-backup' && !Array.isArray(obj.entries)) {
      throw new Error('Ten plik nie wygląda na kopię zapasową aplikacji Kalorie.');
    }
    if (obj.entries !== undefined && !Array.isArray(obj.entries)) {
      throw new Error('Kopia zawiera nieprawidłową listę wpisów dziennika — import przerwany.');
    }
    if (obj.customProducts !== undefined && !Array.isArray(obj.customProducts)) {
      throw new Error('Kopia zawiera nieprawidłową listę produktów własnych — import przerwany.');
    }
    if (obj.overrides !== undefined && !Array.isArray(obj.overrides)) {
      throw new Error('Kopia zawiera nieprawidłową listę korekt produktów — import przerwany.');
    }
    if (obj.compositeMeals !== undefined && !Array.isArray(obj.compositeMeals)) {
      throw new Error('Kopia zawiera nieprawidłową listę zestawów/posiłków — import przerwany.');
    }

    const entries = (obj.entries ?? []) as ChronologicalLogEntry[];
    const customProducts = (obj.customProducts ?? []) as Array<
      CatalogProduct & { updatedAtMs?: number; deletedAtMs?: number | null }
    >;
    const overrides = (obj.overrides ?? []) as ProductOverride[];
    const compositeMeals = (obj.compositeMeals ?? []) as CompositeMeal[];

    const nowMs = Date.now();
    const preparedEntries: DiaryRecord[] = [];
    for (const e of entries) {
      if (!e || typeof e.entry_id !== 'string' || typeof e.date !== 'string' || typeof e.time !== 'string' || !e.totals) {
        throw new Error('Kopia zawiera uszkodzony wpis dziennika — import przerwany.');
      }
      preparedEntries.push({ ...e, month: e.date.slice(0, 7) });
    }

    const preparedCustom: Array<CatalogProduct & { updatedAtMs: number; deletedAtMs?: number | null }> = [];
    for (const p of customProducts) {
      if (!p || typeof p !== 'object' || typeof p.product_id !== 'string') {
        throw new Error('Kopia zawiera uszkodzony produkt własny — import przerwany.');
      }
      preparedCustom.push({ ...p, id: p.product_id, updatedAtMs: p.updatedAtMs ?? nowMs });
    }

    const preparedOverrides: ProductOverride[] = [];
    for (const o of overrides) {
      if (!o || typeof o !== 'object' || typeof o.product_id !== 'string') {
        throw new Error('Kopia zawiera uszkodzoną korektę produktu — import przerwany.');
      }
      preparedOverrides.push(o);
    }

    const preparedMeals: CompositeMeal[] = [];
    for (const m of compositeMeals) {
      if (!m || typeof m !== 'object' || typeof m.meal_id !== 'string') {
        throw new Error('Kopia zawiera uszkodzony zestaw/posiłek — import przerwany.');
      }
      preparedMeals.push(m);
    }

    const db = await this.db();
    const affectedMonths = new Set<string>();
    let importedEntries = 0;
    let importedCustom = 0;
    let importedOverrides = 0;
    let importedMeals = 0;

    const tx = db.transaction(
      ['diary_entries', 'custom_products', 'product_overrides', 'composite_meals'],
      'readwrite',
    );
    const diaryStore = tx.objectStore('diary_entries');
    const customStore = tx.objectStore('custom_products');
    const overrideStore = tx.objectStore('product_overrides');
    const mealStore = tx.objectStore('composite_meals');

    try {
      if (mode === 'replace') {
        await Promise.all([
          diaryStore.clear(),
          customStore.clear(),
          overrideStore.clear(),
          mealStore.clear(),
        ]);
      }

      for (const e of preparedEntries) {
        const existing = mode === 'merge' ? await diaryStore.get(e.entry_id) : undefined;
        if (!existing || (e.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
          await diaryStore.put(e);
          affectedMonths.add(e.month);
          importedEntries++;
        }
      }

      for (const p of preparedCustom) {
        const existing = mode === 'merge' ? await customStore.get(p.product_id) : undefined;
        if (!existing || (p.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
          await customStore.put(p);
          importedCustom++;
        }
      }

      for (const o of preparedOverrides) {
        const existing = mode === 'merge' ? await overrideStore.get(o.product_id) : undefined;
        if (!existing || (o.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
          await overrideStore.put(o);
          importedOverrides++;
        }
      }

      for (const m of preparedMeals) {
        const existing = mode === 'merge' ? await mealStore.get(m.meal_id) : undefined;
        if (!existing || (m.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
          await mealStore.put(m);
          importedMeals++;
        }
      }

      await tx.done;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // transaction may already be aborted
      }
      void tx.done.catch(() => {});
      throw err;
    }

    if (obj.profile && typeof obj.profile === 'object') {
      const remoteProfile = obj.profile as UserProfile;
      const curProfile = await this.diary.getProfile();
      if (mode === 'replace' || (remoteProfile.updatedAtMs ?? 0) > (curProfile.updatedAtMs ?? 0)) {
        await this.diary.saveProfile(remoteProfile, true);
        await this.enqueueMutation('profile', undefined, false);
      }
    }
    if (obj.settings && typeof obj.settings === 'object') {
      const remoteSettings = obj.settings as AppSettings;
      const curSettings = await this.diary.getSettings();
      if (mode === 'replace' || (remoteSettings.updatedAtMs ?? 0) > (curSettings.updatedAtMs ?? 0)) {
        await this.diary.saveSettings(remoteSettings, true);
        await this.enqueueMutation('settings', undefined, false);
      }
    }

    for (const month of affectedMonths) {
      await this.enqueueMutation('monthly_log', month, false);
    }
    if (mode === 'replace' || importedCustom > 0 || importedOverrides > 0) {
      this.catalog.invalidateUserCatalogCache();
    }
    if (importedCustom > 0) await this.enqueueMutation('custom_products', undefined, false);
    if (importedOverrides > 0) await this.enqueueMutation('overrides', undefined, false);
    if (importedMeals > 0) await this.enqueueMutation('composite_meals', undefined, false);
    this.scheduleBackgroundSync(500);

    return {
      entries: importedEntries,
      customProducts: importedCustom,
      overrides: importedOverrides,
      compositeMeals: importedMeals,
    };
  }
}

function isStrongTokenMatch(queryTok: string, entryToks: string[]): boolean {
  for (const t of entryToks) {
    if (t === queryTok) return true;
    if (queryTok.length >= 5 && t.length >= 5) {
      let common = 0;
      const lim = Math.min(queryTok.length, t.length);
      while (common < lim && queryTok.charCodeAt(common) === t.charCodeAt(common)) common++;
      const minLen = Math.min(queryTok.length, t.length);
      if (common >= 5 && minLen - common <= 1 && Math.max(queryTok.length, t.length) - common <= 3) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Guards automatic IntegrationInbox fuzzy linking so a weak prefix/typo plus
 * the +10 store boost can never auto-link to an unrelated product.
 */
export function isSafeAutoFuzzyMatch(
  query: string,
  result: SearchResult,
  storeHint?: string | null,
): boolean {
  const prepared = prepareQuery(query);
  const qTokens = prepared.tokens;
  if (qTokens.length === 0) return false;
  const requiredMatches = qTokens.length <= 2 ? qTokens.length : Math.ceil(qTokens.length * 0.75);
  if (result.matchedTokens < requiredMatches) return false;

  const storeMatched = Boolean(storeHint && result.entry.s.includes(storeHint));
  const scoreWithoutStore = result.score - (storeMatched ? 10 : 0);
  if (scoreWithoutStore < 12) return false;

  const entryToks = tokenize(result.entry.nf);
  if (result.entry.b) entryToks.push(...tokenize(foldPolish(result.entry.b)));
  let strongCount = 0;
  for (const qt of qTokens) {
    if (isStrongTokenMatch(qt, entryToks)) strongCount++;
  }
  return strongCount >= requiredMatches;
}
