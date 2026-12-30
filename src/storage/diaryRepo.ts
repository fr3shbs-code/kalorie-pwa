/**
 * Diary, Profile, Settings, Composite Meals & IntegrationInbox repository (IndexedDB).
 * Strictly chronological — zero meal category fields anywhere.
 */
import type {
  AppSettings,
  ChronologicalLogEntry,
  CompositeMeal,
  IntegrationPurchaseItem,
  UserProfile,
} from '../contracts/types';
import { SCHEMA_VERSION } from '../contracts/types';
import { getAppDB, type AppDB, type DiaryRecord } from './db';

export const DEFAULT_USER_PROFILE: UserProfile = {
  schemaVersion: SCHEMA_VERSION,
  targets: {
    kcal: 2400,
    protein_g: 160,
    carbs_g: 260,
    fat_g: 80,
    fiber_g: 30,
    water_ml: 2500,
    caffeine_max_mg: 400,
    sodium_max_mg: 2000,
  },
  updatedAtMs: 0,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: SCHEMA_VERSION,
  autoSync: true,
  backupRetentionDays: 30,
  inboxCursorMs: 0,
  updatedAtMs: 0,
};

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function dateTimeToMs(date: string, time: string): number {
  const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec((date ?? '').trim());
  if (!dm) return Date.now();
  const y = Number(dm[1]);
  const m = Number(dm[2]);
  const d = Number(dm[3]);
  const tm = /^(\d{1,2}):(\d{1,2})$/.exec((time ?? '').trim());
  const hh = tm ? Math.min(23, Math.max(0, Number(tm[1]))) : 12;
  const mm = tm ? Math.min(59, Math.max(0, Number(tm[2]))) : 0;
  const ms = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
  return Number.isFinite(ms) ? ms : Date.now();
}

export function nowDateAndTime(now = new Date()): { date: string; time: string } {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return { date, time };
}

export interface ConflictRecord {
  entry_id: string;
  local: ChronologicalLogEntry;
  remote: ChronologicalLogEntry;
  winner: 'local' | 'remote';
}

export class DiaryRepository {
  private readonly dbName: string;

  constructor(dbName = 'CalorieTrackerDB') {
    this.dbName = dbName;
  }

  private async db(): Promise<AppDB> {
    return getAppDB(this.dbName);
  }

  async getDeviceId(): Promise<string> {
    const db = await this.db();
    const rec = await db.get('kv_meta', 'device_id');
    if (rec?.value && typeof rec.value === 'string') return rec.value;
    const id = `dev_${generateUuid().slice(0, 12)}`;
    await db.put('kv_meta', { key: 'device_id', value: id, updatedAtMs: Date.now() });
    return id;
  }

  async addEntry(
    entry: Omit<ChronologicalLogEntry, 'entry_id' | 'schemaVersion' | 'createdAtMs' | 'updatedAtMs' | 'deviceId' | 'consumedAtMs'> & {
      entry_id?: string;
      consumedAtMs?: number;
    },
  ): Promise<ChronologicalLogEntry> {
    const db = await this.db();
    const now = Date.now();
    const deviceId = await this.getDeviceId();
    const full: DiaryRecord = {
      ...entry,
      entry_id: entry.entry_id ?? generateUuid(),
      schemaVersion: SCHEMA_VERSION,
      consumedAtMs: entry.consumedAtMs ?? dateTimeToMs(entry.date, entry.time),
      createdAtMs: now,
      updatedAtMs: now,
      deletedAtMs: null,
      deviceId,
      month: entry.date.slice(0, 7),
    };
    await db.put('diary_entries', full);
    return stripMonth(full);
  }

  async updateEntry(entryId: string, patch: Partial<ChronologicalLogEntry>): Promise<ChronologicalLogEntry | null> {
    const db = await this.db();
    const cur = await db.get('diary_entries', entryId);
    if (!cur) return null;
    const date = patch.date ?? cur.date;
    const time = patch.time ?? cur.time;
    const updated: DiaryRecord = {
      ...cur,
      ...patch,
      entry_id: cur.entry_id,
      date,
      time,
      consumedAtMs: patch.consumedAtMs ?? dateTimeToMs(date, time),
      updatedAtMs: Date.now(),
      month: date.slice(0, 7),
    };
    await db.put('diary_entries', updated);
    return stripMonth(updated);
  }

  async softDeleteEntry(entryId: string): Promise<ChronologicalLogEntry | null> {
    const db = await this.db();
    const cur = await db.get('diary_entries', entryId);
    if (!cur) return null;
    const now = Date.now();
    const updated: DiaryRecord = { ...cur, deletedAtMs: now, updatedAtMs: now };
    await db.put('diary_entries', updated);
    return stripMonth(updated);
  }

  async restoreEntry(entryId: string): Promise<ChronologicalLogEntry | null> {
    const db = await this.db();
    const cur = await db.get('diary_entries', entryId);
    if (!cur) return null;
    const updated: DiaryRecord = { ...cur, deletedAtMs: null, updatedAtMs: Date.now() };
    await db.put('diary_entries', updated);
    return stripMonth(updated);
  }

  async getEntriesByDate(date: string): Promise<ChronologicalLogEntry[]> {
    const db = await this.db();
    const list = await db.getAllFromIndex('diary_entries', 'by_date', date);
    return list
      .filter((e) => !e.deletedAtMs)
      .sort((a, b) => a.consumedAtMs - b.consumedAtMs || a.createdAtMs - b.createdAtMs)
      .map(stripMonth);
  }

  async copyEntriesToDate(entries: ChronologicalLogEntry[], targetDate: string): Promise<ChronologicalLogEntry[]> {
    const copied: ChronologicalLogEntry[] = [];
    for (const entry of entries) {
      if (entry.deletedAtMs) continue;
      const created = await this.addEntry({
        date: targetDate,
        time: entry.time,
        product_id: entry.product_id,
        ean: entry.ean,
        name: entry.name,
        brand: entry.brand,
        store: entry.store,
        entered_weight_g: entry.entered_weight_g,
        eaten_weight_g: entry.eaten_weight_g,
        portion_label: entry.portion_label,
        cooking: entry.cooking ? { ...entry.cooking } : undefined,
        totals: { ...entry.totals, micros: { ...(entry.totals.micros ?? {}) } },
        micros_source: entry.micros_source,
        composite_meal_id: entry.composite_meal_id,
        note: entry.note,
        source: 'duplicate',
      });
      copied.push(created);
    }
    return copied;
  }

  async getEntriesByMonth(month: string, includeDeleted = false): Promise<ChronologicalLogEntry[]> {
    const db = await this.db();
    const list = await db.getAllFromIndex('diary_entries', 'by_month', month);
    return (includeDeleted ? list : list.filter((e) => !e.deletedAtMs))
      .sort((a, b) => a.consumedAtMs - b.consumedAtMs)
      .map(stripMonth);
  }

  async getAllActiveEntries(): Promise<ChronologicalLogEntry[]> {
    return this.getAllEntries(false);
  }

  async getAllEntries(includeDeleted = false): Promise<ChronologicalLogEntry[]> {
    const db = await this.db();
    const list = await db.getAll('diary_entries');
    return (includeDeleted ? list : list.filter((e) => !e.deletedAtMs))
      .sort((a, b) => a.consumedAtMs - b.consumedAtMs)
      .map(stripMonth);
  }

  async getDistinctMonths(): Promise<string[]> {
    const db = await this.db();
    const list = await db.getAll('diary_entries');
    return [...new Set(list.map((e) => e.month))].sort();
  }

  /**
   * Entry-level LWW merge on `updatedAtMs` (with tombstones `deletedAtMs`).
   * Records true same-entry divergence (different devices modified the same entry)
   * so SyncEngine can archive a pre-merge conflict snapshot on Drive.
   */
  async mergeRemoteMonthEntries(
    remoteEntries: Record<string, ChronologicalLogEntry>,
  ): Promise<{ mergedCount: number; conflicts: ConflictRecord[] }> {
    const db = await this.db();
    const conflicts: ConflictRecord[] = [];
    let mergedCount = 0;
    const tx = db.transaction('diary_entries', 'readwrite');
    for (const [id, remote] of Object.entries(remoteEntries)) {
      const local = await tx.store.get(id);
      if (!local) {
        await tx.store.put({ ...remote, month: remote.date.slice(0, 7) });
        mergedCount++;
        continue;
      }
      if (local.updatedAtMs === remote.updatedAtMs) continue;
      if (local.deviceId !== remote.deviceId) {
        conflicts.push({
          entry_id: id,
          local: stripMonth(local),
          remote,
          winner: remote.updatedAtMs > local.updatedAtMs ? 'remote' : 'local',
        });
      }
      if (remote.updatedAtMs > local.updatedAtMs) {
        await tx.store.put({ ...remote, month: remote.date.slice(0, 7) });
        mergedCount++;
      }
    }
    await tx.done;
    return { mergedCount, conflicts };
  }

  /* Quick hydration & caffeine entries (first-class chronological entries) */

  async logQuickWater(ml: number, date?: string, time?: string): Promise<ChronologicalLogEntry> {
    const dt = nowDateAndTime();
    return this.addEntry({
      date: date ?? dt.date,
      time: time ?? dt.time,
      product_id: 'sys_water',
      ean: null,
      name: `Woda (${ml} ml)`,
      brand: null,
      store: null,
      entered_weight_g: ml,
      eaten_weight_g: ml,
      portion_label: `${ml} ml`,
      totals: {
        kcal: 0,
        protein_g: 0,
        carbs_g: 0,
        sugars_g: 0,
        fiber_g: 0,
        fat_g: 0,
        saturated_fat_g: 0,
        salt_g: 0,
        micros: { water_g: ml },
      },
      micros_source: 'label',
      source: 'quick',
    });
  }

  async logQuickCaffeine(mg: number, label = 'Espresso / kawa', ml = 60, date?: string, time?: string): Promise<ChronologicalLogEntry> {
    const dt = nowDateAndTime();
    return this.addEntry({
      date: date ?? dt.date,
      time: time ?? dt.time,
      product_id: 'sys_caffeine',
      ean: null,
      name: `${label} (${mg} mg kofeiny)`,
      brand: null,
      store: null,
      entered_weight_g: ml,
      eaten_weight_g: ml,
      portion_label: `${mg} mg`,
      totals: {
        kcal: 2,
        protein_g: 0.1,
        carbs_g: 0,
        sugars_g: 0,
        fiber_g: 0,
        fat_g: 0,
        saturated_fat_g: 0,
        salt_g: 0,
        micros: { water_g: ml, caffeine_mg: mg },
      },
      micros_source: 'label',
      source: 'quick',
    });
  }

  /* Composite meals */

  async saveCompositeMeal(meal: Omit<CompositeMeal, 'meal_id' | 'schemaVersion' | 'createdAtMs' | 'updatedAtMs'> & { meal_id?: string }): Promise<CompositeMeal> {
    const db = await this.db();
    const now = Date.now();
    const existing = meal.meal_id ? await db.get('composite_meals', meal.meal_id) : undefined;
    const full: CompositeMeal = {
      ...meal,
      meal_id: meal.meal_id ?? `meal_${generateUuid().slice(0, 12)}`,
      schemaVersion: SCHEMA_VERSION,
      createdAtMs: existing?.createdAtMs ?? now,
      updatedAtMs: now,
      deletedAtMs: null,
    };
    await db.put('composite_meals', full);
    return full;
  }

  async deleteCompositeMeal(mealId: string): Promise<void> {
    const db = await this.db();
    const cur = await db.get('composite_meals', mealId);
    if (cur) await db.put('composite_meals', { ...cur, deletedAtMs: Date.now(), updatedAtMs: Date.now() });
  }

  async getCompositeMeals(includeDeleted = false): Promise<CompositeMeal[]> {
    const db = await this.db();
    const all = await db.getAll('composite_meals');
    return includeDeleted ? all : all.filter((m) => !m.deletedAtMs);
  }

  /* Profile & settings */

  async getProfile(): Promise<UserProfile> {
    const db = await this.db();
    const rec = await db.get('kv_meta', 'profile');
    if (rec?.value) return rec.value as UserProfile;
    return { ...DEFAULT_USER_PROFILE };
  }

  async saveProfile(profile: UserProfile, preserveTimestamp = false): Promise<UserProfile> {
    const db = await this.db();
    const next: UserProfile = {
      ...profile,
      schemaVersion: SCHEMA_VERSION,
      updatedAtMs: preserveTimestamp && Number.isFinite(profile.updatedAtMs) ? profile.updatedAtMs : Date.now(),
    };
    await db.put('kv_meta', { key: 'profile', value: next, updatedAtMs: next.updatedAtMs });
    return next;
  }

  async getSettings(): Promise<AppSettings> {
    const db = await this.db();
    const rec = await db.get('kv_meta', 'settings');
    if (rec?.value) return { ...DEFAULT_APP_SETTINGS, ...(rec.value as Partial<AppSettings>) };
    return { ...DEFAULT_APP_SETTINGS };
  }

  async saveSettings(patch: Partial<AppSettings>, preserveTimestamp = false): Promise<AppSettings> {
    const cur = await this.getSettings();
    const ts = preserveTimestamp && typeof patch.updatedAtMs === 'number' ? patch.updatedAtMs : Date.now();
    const next: AppSettings = { ...cur, ...patch, schemaVersion: SCHEMA_VERSION, updatedAtMs: ts };
    const db = await this.db();
    await db.put('kv_meta', { key: 'settings', value: next, updatedAtMs: next.updatedAtMs });
    return next;
  }

  /* IntegrationInbox purchases ("Co masz w lodówce") */

  async saveInboxPurchases(items: IntegrationPurchaseItem[]): Promise<number> {
    const db = await this.db();
    const tx = db.transaction('inbox_purchases', 'readwrite');
    let added = 0;
    for (const item of items) {
      const existing = await tx.store.get(item.purchase_item_id);
      if (!existing) added++;
      await tx.store.put({ ...item, consumed: existing?.consumed ?? false });
    }
    await tx.done;
    return added;
  }

  async getActiveInboxPurchases(nowMs = Date.now(), maxAgeDays = 14): Promise<IntegrationPurchaseItem[]> {
    const db = await this.db();
    const all = await db.getAll('inbox_purchases');
    const cutoff = nowMs - maxAgeDays * 86_400_000;
    return all
      .filter((i) => !i.consumed && i.purchasedAtMs >= cutoff && (!i.expectedConsumedByMs || i.expectedConsumedByMs >= nowMs))
      .sort((a, b) => b.purchasedAtMs - a.purchasedAtMs);
  }

  async dismissInboxPurchase(purchaseItemId: string): Promise<void> {
    const db = await this.db();
    const cur = await db.get('inbox_purchases', purchaseItemId);
    if (cur) await db.put('inbox_purchases', { ...cur, consumed: true });
  }
}

function stripMonth(r: DiaryRecord): ChronologicalLogEntry {
  const { month: _m, ...rest } = r;
  void _m;
  return rest;
}
