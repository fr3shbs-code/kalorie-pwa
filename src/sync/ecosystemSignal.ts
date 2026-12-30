/**
 * Lightweight background publisher for the PersonalEcosystem v2.0.0 signal contract
 * at `/PersonalEcosystem/00_CORE/signals/kalorie.json` and `localStorage['eco_signal_kalorie']`.
 */
import type { ChronologicalLogEntry, UserProfile } from '../contracts/types';
import { sumTotals } from '../engines/culinary/engine';
import { computeConsumptionProfile } from '../engines/habits/habits';
import type { DriveApiClient } from './driveClient';
import type { GisAuthService } from './gisAuth';

export const KALORIE_SIGNAL_STORAGE_KEY = 'eco_signal_kalorie';
export const KALORIE_SIGNAL_FILENAME = 'kalorie.json';

export interface TopFoodHabit {
  name: string;
  timesPerWeek: number;
  productId?: string | null;
  ean?: string | null;
}

export interface KalorieSignal {
  schemaVersion: '2.0.0';
  producer: 'kalorie-pwa';
  date: string;
  updatedAtMs: number;
  ttlHours: number;
  kcalConsumed: number;
  baseKcalGoal: number;
  proteinG: number;
  baseProteinGoal: number;
  carbsG: number;
  fatG: number;
  fiberG: number;
  waterL: number;
  baseWaterL: number;
  caffeineMg: number;
  lastCaffeineHour: number | null;
  lastMealHour: number | null;
  microDeficits: string[];
  avgKcal7d: number | null;
  avgProtein7d: number | null;
  topFoods: TopFoodHabit[];
}

const PURE_DRINK_IDS = new Set([
  'sys_water',
  'quick_water',
  'sys_caffeine',
  'quick_caffeine',
  'pl_woda',
  'pl_kawa_czarna',
  'pl_herbata',
]);

const DRINK_NAME_RE =
  /\b(woda|wody|kawa|kawy|espresso|latte|cappuccino|americano|herbata|herbaty|napar|izotonik|sok|kompot|koktajl|mleko|cola|zero)\b/i;

function isSignalDrinkEntry(e: ChronologicalLogEntry): boolean {
  return PURE_DRINK_IDS.has(e.product_id) || DRINK_NAME_RE.test(e.name);
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.min(max, Math.max(min, val));
}

function roundTo(val: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function entryHour(e: ChronologicalLogEntry): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(e.time ?? '');
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h >= 0 && h < 24 && min >= 0 && min < 60) {
      return roundTo(h + min / 60, 2);
    }
  }
  if (Number.isFinite(e.consumedAtMs)) {
    const d = new Date(e.consumedAtMs);
    return roundTo(d.getHours() + d.getMinutes() / 60, 2);
  }
  return null;
}

/**
 * Builds a `KalorieSignal` directly from logged entries, user profile targets,
 * and habit/consumption stats.
 */
export function buildKalorieSignal(opts: {
  date: string;
  allEntries: ChronologicalLogEntry[];
  profile: UserProfile;
  nowMs?: number;
}): KalorieSignal {
  const nowMs = opts.nowMs ?? Date.now();
  const activeAll = opts.allEntries.filter((e) => !e.deletedAtMs);
  const dayEntries = activeAll
    .filter((e) => e.date === opts.date)
    .sort((a, b) => a.consumedAtMs - b.consumedAtMs || a.createdAtMs - b.createdAtMs);

  const totals = sumTotals(dayEntries.map((e) => e.totals));
  const consumption = computeConsumptionProfile(activeAll, opts.profile, nowMs);

  let drunkWaterMl = 0;
  let lastCaffeineHour: number | null = null;
  let lastMealHour: number | null = null;
  for (const e of dayEntries) {
    if (isSignalDrinkEntry(e)) {
      drunkWaterMl += e.totals.micros.water_g ?? 0;
    }
    const h = entryHour(e);
    if (h === null) continue;
    const isCaffeine =
      e.product_id === 'sys_caffeine' ||
      e.product_id === 'quick_caffeine' ||
      (e.totals.micros.caffeine_mg ?? 0) > 0;
    if (isCaffeine && (lastCaffeineHour === null || h > lastCaffeineHour)) {
      lastCaffeineHour = h;
    }
    const isMeal = !PURE_DRINK_IDS.has(e.product_id) && e.totals.kcal > 0;
    if (isMeal && (lastMealHour === null || h > lastMealHour)) {
      lastMealHour = h;
    }
  }

  // Compute 30-day counts & EAN map for accurate TopFoodHabit objects
  const since30d = nowMs - 30 * 86_400_000;
  const recentCounts = new Map<string, number>();
  const eanByPid = new Map<string, string>();
  for (const e of activeAll) {
    if (e.ean && !eanByPid.has(e.product_id)) eanByPid.set(e.product_id, e.ean);
    if (e.consumedAtMs >= since30d && e.consumedAtMs <= nowMs) {
      recentCounts.set(e.product_id, (recentCounts.get(e.product_id) ?? 0) + 1);
    }
  }

  const topFoods: TopFoodHabit[] = consumption.topProducts.slice(0, 8).map((p) => {
    const count30 = recentCounts.get(p.product_id) ?? 0;
    const timesPerWeek = clamp(roundTo((count30 / 30) * 7, 1), 0, 50);
    return {
      name: p.name,
      timesPerWeek,
      productId: p.product_id,
      ean: eanByPid.get(p.product_id) ?? null,
    };
  });

  return {
    schemaVersion: '2.0.0',
    producer: 'kalorie-pwa',
    date: opts.date,
    updatedAtMs: nowMs,
    ttlHours: 18,
    kcalConsumed: Math.max(0, Math.round(totals.kcal)),
    baseKcalGoal: clamp(Math.round(opts.profile.targets.kcal), 800, 8000),
    proteinG: Math.max(0, roundTo(totals.protein_g, 1)),
    baseProteinGoal: clamp(Math.round(opts.profile.targets.protein_g), 30, 400),
    carbsG: Math.max(0, roundTo(totals.carbs_g, 1)),
    fatG: Math.max(0, roundTo(totals.fat_g, 1)),
    fiberG: Math.max(0, roundTo(totals.fiber_g, 1)),
    waterL: clamp(roundTo(drunkWaterMl / 1000, 2), 0, 20),
    baseWaterL: clamp(roundTo(opts.profile.targets.water_ml / 1000, 2), 0.5, 10),
    caffeineMg: clamp(Math.round(totals.micros.caffeine_mg ?? 0), 0, 2000),
    lastCaffeineHour,
    lastMealHour,
    microDeficits: consumption.alerts
      .filter((a) => a.kind === 'deficiency')
      .map((a) => a.key)
      .slice(0, 12),
    avgKcal7d: consumption.days7.avg ? Math.round(consumption.days7.avg.kcal) : null,
    avgProtein7d: consumption.days7.avg ? roundTo(consumption.days7.avg.protein_g, 1) : null,
    topFoods,
  };
}

/** Always persists the latest signal locally; never throws in restricted storage modes. */
export function saveLocalKalorieSignal(signal: KalorieSignal): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(KALORIE_SIGNAL_STORAGE_KEY, JSON.stringify(signal));
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

let cachedSignalsFolderId: string | null = null;
let cachedSignalFileId: string | null = null;
let publishInFlight = false;

/**
 * Saves the signal to `localStorage` and, when online and Google Drive is authenticated,
 * silently upserts `/PersonalEcosystem/00_CORE/signals/kalorie.json`.
 */
export async function publishKalorieSignal(opts: {
  signal: KalorieSignal;
  auth?: GisAuthService;
  drive?: DriveApiClient;
  rootFolderId?: string;
}): Promise<boolean> {
  saveLocalKalorieSignal(opts.signal);

  if (!opts.auth || !opts.drive) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  if (!opts.auth.getValidAccessToken()) return false;
  if (publishInFlight) return false;

  publishInFlight = true;
  try {
    if (!cachedSignalsFolderId) {
      const rootId = opts.rootFolderId ?? (await opts.drive.ensureFolder('PersonalEcosystem'));
      const coreId = await opts.drive.ensureFolder('00_CORE', rootId);
      cachedSignalsFolderId = await opts.drive.ensureFolder('signals', coreId);
    }
    const meta = await opts.drive.upsertJsonFile(
      cachedSignalsFolderId,
      KALORIE_SIGNAL_FILENAME,
      opts.signal,
      cachedSignalFileId ?? undefined,
    );
    cachedSignalFileId = meta.id;
    return true;
  } catch {
    // Clear cached IDs in case a folder/file was moved or deleted, and fail silently offline
    cachedSignalsFolderId = null;
    cachedSignalFileId = null;
    return false;
  } finally {
    publishInFlight = false;
  }
}
