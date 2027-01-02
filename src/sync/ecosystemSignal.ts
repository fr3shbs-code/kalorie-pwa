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

export const DRINK_NAME_RE =
  /\b(woda|wody|kawa|kawy|espresso|latte|cappuccino|americano|herbata|herbaty|napar|nap[oó]j|izotonik|sok|kompot|koktajl|cola|pepsi|sprite|fanta|mleko(?!\s+(?:zag[eę]szczon|skondensowan|w\s+proszku)))\b/i;

const NON_DRINK_NAME_RE =
  /\b(d[zż]em|konfitur\w*|baton\w*|czekolad\w*|cukierk\w*|ciast\w*|wafel\w*|lody|lod[oó]w|kisiel|budy[nń]|galaretk\w*|jogurt\w*|serek|ser|sos|majonez|ketchup|krem|syrop|proszek|proszku|zag[eę]szczon\w*|skondensowan\w*|o\s+smaku)\b/i;

export function isDrinkName(name: string): boolean {
  const n = name.trim();
  if (!n || NON_DRINK_NAME_RE.test(n)) return false;
  return DRINK_NAME_RE.test(n);
}

function isSignalDrinkEntry(e: ChronologicalLogEntry): boolean {
  return PURE_DRINK_IDS.has(e.product_id) || isDrinkName(e.name);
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

export const ACTIVE_DIRECTIVES_STORAGE_KEY = 'eco_active_directives';
export const ACTIVE_DIRECTIVES_FILENAME = 'active-directives.json';
const DIRECTIVE_MAX_AGE_MS = 36 * 60 * 60 * 1000;

export interface KalorieHubDirective {
  computedAtMs: number;
  gentleMode: boolean;
  kcalDelta: number;
  carbsDeltaG: number;
  proteinFloorG: number;
  waterTargetL: number;
  caffeineCutoffHour: string;
  quickMealBoost: boolean;
  budgetMealBoost: boolean;
  banner: string;
}

export function parseKalorieDirective(raw: unknown, nowMs = Date.now()): KalorieHubDirective | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const root = raw as Record<string, unknown>;
  const computedAtMs = typeof root.computedAtMs === 'number' && Number.isFinite(root.computedAtMs)
    ? root.computedAtMs
    : 0;
  if (computedAtMs > 0 && nowMs - computedAtMs > DIRECTIVE_MAX_AGE_MS) return null;

  const k = root.kalorie;
  if (!k || typeof k !== 'object' || Array.isArray(k)) return null;
  const ko = k as Record<string, unknown>;
  const kcalDelta = typeof ko.kcalDelta === 'number' && Number.isFinite(ko.kcalDelta)
    ? clamp(Math.round(ko.kcalDelta), -600, 900)
    : 0;
  const carbsDeltaG = typeof ko.carbsDeltaG === 'number' && Number.isFinite(ko.carbsDeltaG)
    ? clamp(Math.round(ko.carbsDeltaG), -150, 200)
    : 0;
  const proteinFloorG = typeof ko.proteinFloorG === 'number' && Number.isFinite(ko.proteinFloorG)
    ? clamp(Math.round(ko.proteinFloorG), 30, 350)
    : 0;
  const waterTargetL = typeof ko.waterTargetL === 'number' && Number.isFinite(ko.waterTargetL)
    ? clamp(roundTo(ko.waterTargetL, 1), 1, 8)
    : 2.5;

  return {
    computedAtMs: computedAtMs || nowMs,
    gentleMode: Boolean(root.gentleMode),
    kcalDelta,
    carbsDeltaG,
    proteinFloorG,
    waterTargetL,
    caffeineCutoffHour: typeof ko.caffeineCutoffHour === 'string' ? ko.caffeineCutoffHour : '',
    quickMealBoost: Boolean(ko.quickMealBoost),
    budgetMealBoost: Boolean(ko.budgetMealBoost),
    banner: typeof ko.banner === 'string' ? ko.banner : '',
  };
}

export function loadLocalKalorieDirective(nowMs = Date.now()): KalorieHubDirective | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(ACTIVE_DIRECTIVES_STORAGE_KEY);
    if (!raw) return null;
    return parseKalorieDirective(JSON.parse(raw), nowMs);
  } catch {
    return null;
  }
}

let cachedCoreFolderId: string | null = null;
let cachedDirectivesFileId: string | null = null;

export async function fetchActiveKalorieDirective(opts: {
  auth?: GisAuthService;
  drive?: DriveApiClient;
  rootFolderId?: string;
}): Promise<KalorieHubDirective | null> {
  if (!opts.auth || !opts.drive) return loadLocalKalorieDirective();
  if (typeof navigator !== 'undefined' && !navigator.onLine) return loadLocalKalorieDirective();
  if (!opts.auth.getValidAccessToken()) return loadLocalKalorieDirective();

  try {
    if (!cachedCoreFolderId) {
      const rootId = opts.rootFolderId ?? (await opts.drive.ensureFolder('PersonalEcosystem'));
      cachedCoreFolderId = await opts.drive.ensureFolder('00_CORE', rootId);
    }
    if (!cachedDirectivesFileId) {
      const meta = await opts.drive.findFile(ACTIVE_DIRECTIVES_FILENAME, cachedCoreFolderId);
      if (!meta) return loadLocalKalorieDirective();
      cachedDirectivesFileId = meta.id;
    }
    const raw = await opts.drive.downloadJson<unknown>(cachedDirectivesFileId);
    const parsed = parseKalorieDirective(raw);
    if (parsed && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(ACTIVE_DIRECTIVES_STORAGE_KEY, JSON.stringify(raw));
      } catch {
        // ignore quota errors
      }
    }
    return parsed ?? loadLocalKalorieDirective();
  } catch {
    cachedCoreFolderId = null;
    cachedDirectivesFileId = null;
    return loadLocalKalorieDirective();
  }
}

export const HUB_INBOX_LOCAL_KEY = 'eco_hub_inbox';
export const CONSUMED_HUB_EVENTS_KEY = 'eco_consumed_hub_events';

export interface PendingKalorieHubMeal {
  eventId: string;
  targetDate: string;
  time: string;
  description: string;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

function readConsumedHubIds(): Set<string> {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const raw = localStorage.getItem(CONSUMED_HUB_EVENTS_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((x): x is string => typeof x === 'string'));
  } catch {
    return new Set();
  }
}

export function markKalorieHubMealsConsumed(ids: string[]): void {
  if (!ids.length) return;
  try {
    if (typeof localStorage === 'undefined') return;
    const set = readConsumedHubIds();
    for (const id of ids) set.add(id);
    localStorage.setItem(CONSUMED_HUB_EVENTS_KEY, JSON.stringify(Array.from(set).slice(-300)));
  } catch {
    // ignore quota errors
  }
}

function extractKalorieHubMeals(raw: unknown): PendingKalorieHubMeal[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { events?: unknown }).events)
      ? (raw as { events: unknown[] }).events
      : [];
  const consumed = readConsumedHubIds();
  const out: PendingKalorieHubMeal[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const ev = item as Record<string, unknown>;
    if (typeof ev.id !== 'string' || !ev.id || consumed.has(ev.id)) continue;
    if (ev.targetApp !== 'kalorie-pwa' || ev.kind !== 'meal_entry') continue;
    if (typeof ev.targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ev.targetDate)) continue;
    if (!ev.payload || typeof ev.payload !== 'object') continue;
    const p = ev.payload as Record<string, unknown>;
    const description = typeof p.description === 'string' ? p.description.trim() : '';
    if (!description) continue;
    const time = typeof p.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time) ? p.time : '12:00';
    const kcal = typeof p.kcal === 'number' && Number.isFinite(p.kcal) ? clamp(Math.round(p.kcal), 0, 8000) : 0;
    const proteinG = typeof p.proteinG === 'number' && Number.isFinite(p.proteinG) ? clamp(roundTo(p.proteinG, 1), 0, 500) : 0;
    const carbsG = typeof p.carbsG === 'number' && Number.isFinite(p.carbsG) ? clamp(roundTo(p.carbsG, 1), 0, 1000) : 0;
    const fatG = typeof p.fatG === 'number' && Number.isFinite(p.fatG) ? clamp(roundTo(p.fatG, 1), 0, 500) : 0;
    out.push({
      eventId: ev.id,
      targetDate: ev.targetDate,
      time,
      description,
      kcal,
      proteinG,
      carbsG,
      fatG,
    });
  }
  return out;
}

let cachedEventsFolderId: string | null = null;
let cachedHubInboxFileId: string | null = null;

export async function fetchPendingKalorieHubMeals(opts: {
  auth?: GisAuthService;
  drive?: DriveApiClient;
  rootFolderId?: string;
}): Promise<PendingKalorieHubMeal[]> {
  const byId = new Map<string, PendingKalorieHubMeal>();

  try {
    if (typeof localStorage !== 'undefined') {
      const localRaw = localStorage.getItem(HUB_INBOX_LOCAL_KEY);
      if (localRaw) {
        for (const m of extractKalorieHubMeals(JSON.parse(localRaw))) {
          byId.set(m.eventId, m);
        }
      }
    }
  } catch {
    // ignore malformed local cache
  }

  if (
    opts.auth &&
    opts.drive &&
    opts.auth.getValidAccessToken() &&
    (typeof navigator === 'undefined' || navigator.onLine)
  ) {
    try {
      if (!cachedEventsFolderId) {
        const rootId = opts.rootFolderId ?? (await opts.drive.ensureFolder('PersonalEcosystem'));
        cachedEventsFolderId = await opts.drive.ensureFolder('02_EVENTS', rootId);
      }
      if (!cachedHubInboxFileId) {
        const meta = await opts.drive.findFile('hub-inbox.json', cachedEventsFolderId);
        if (meta) cachedHubInboxFileId = meta.id;
      }
      if (cachedHubInboxFileId) {
        const raw = await opts.drive.downloadJson<unknown>(cachedHubInboxFileId);
        for (const m of extractKalorieHubMeals(raw)) {
          byId.set(m.eventId, m);
        }
      }
    } catch {
      cachedEventsFolderId = null;
      cachedHubInboxFileId = null;
    }
  }

  return Array.from(byId.values());
}


