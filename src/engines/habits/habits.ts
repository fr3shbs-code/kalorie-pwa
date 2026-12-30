/**
 * Habit & Prediction Engine — fully local, recomputed on every log / app open.
 *
 *  1. Temporal ranking: recency-decayed (21-day half-life) frequency weighted by
 *     circular time-of-day similarity (Gaussian, σ = 75 min, midnight-safe) and
 *     day-of-week match → 1-tap suggestions on top of the screen.
 *  2. Co-occurrence (basket analysis): pairs logged within 15 minutes; support,
 *     confidence (≥ 0.25) and lift (≥ 1.1) → "add the usual companion" chip.
 *  3. Consumption profile: 7/30-day averages (days < 500 kcal treated as incomplete),
 *     deficiency/excess alerts vs EU RWS (Reg. 1169/2011 Annex XIII), recurring store
 *     products, preferred grams & cooking presets per product.
 */
import type {
  ChronologicalLogEntry,
  CookingPreset,
  IntegrationPurchaseItem,
  MicroKey,
  UserProfile,
} from '../../contracts/types';

export const HALF_LIFE_DAYS = 21;
export const TIME_SIGMA_MIN = 75;
export const COOCCURRENCE_WINDOW_MS = 15 * 60 * 1000;
export const MIN_CONFIDENCE = 0.25;
export const MIN_LIFT = 1.1;
export const INCOMPLETE_DAY_KCAL = 500;
const DAY_MS = 86_400_000;

/** Modern Polish/EFSA/EU reference intakes (adults; Vit D 15 µg, Potassium 3500 mg). */
export const EU_RWS: Partial<Record<MicroKey | 'fiber_g' | 'protein_g', number>> = {
  vitamin_a_ug: 800,
  vitamin_d_ug: 15,
  vitamin_e_mg: 12,
  vitamin_k_ug: 75,
  vitamin_c_mg: 80,
  vitamin_b1_mg: 1.1,
  vitamin_b2_mg: 1.4,
  vitamin_b3_mg: 16,
  vitamin_b6_mg: 1.4,
  vitamin_b9_ug: 200,
  vitamin_b12_ug: 2.5,
  vitamin_b7_ug: 50,
  vitamin_b5_mg: 6,
  potassium_mg: 3500,
  calcium_mg: 800,
  phosphorus_mg: 700,
  magnesium_mg: 375,
  iron_mg: 14,
  zinc_mg: 10,
  copper_mg: 1,
  selenium_ug: 55,
  fiber_g: 25,
};

const isNonFoodHabitId = (pid: string) =>
  pid === 'sys_water' || pid === 'sys_caffeine' || pid.startsWith('meal_desc_') || pid === 'meal_described';

export const MICRO_LABELS_PL: Record<MicroKey, string> = {
  vitamin_a_ug: 'Witamina A',
  vitamin_c_mg: 'Witamina C',
  vitamin_d_ug: 'Witamina D',
  vitamin_e_mg: 'Witamina E',
  vitamin_k_ug: 'Witamina K',
  vitamin_b1_mg: 'Witamina B1',
  vitamin_b2_mg: 'Witamina B2',
  vitamin_b3_mg: 'Witamina B3 (PP)',
  vitamin_b5_mg: 'Witamina B5',
  vitamin_b6_mg: 'Witamina B6',
  vitamin_b7_ug: 'Biotyna (B7)',
  vitamin_b9_ug: 'Foliany (B9)',
  vitamin_b12_ug: 'Witamina B12',
  calcium_mg: 'Wapń',
  iron_mg: 'Żelazo',
  magnesium_mg: 'Magnez',
  potassium_mg: 'Potas',
  sodium_mg: 'Sód',
  zinc_mg: 'Cynk',
  phosphorus_mg: 'Fosfor',
  selenium_ug: 'Selen',
  copper_mg: 'Miedź',
  water_g: 'Woda',
  caffeine_mg: 'Kofeina',
};

export function microUnit(k: MicroKey): string {
  if (k.endsWith('_ug')) return 'µg';
  if (k.endsWith('_mg')) return 'mg';
  if (k === 'water_g') return 'ml';
  return 'g';
}

const active = (logs: ChronologicalLogEntry[]) => logs.filter((e) => !e.deletedAtMs);

export function minutesOfDay(ms: number): number {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
}

/** Circular distance in minutes (0..720), midnight-safe. */
export function circularMinuteDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 1440;
  return Math.min(diff, 1440 - diff);
}

export function recencyWeight(ageMs: number, halfLifeDays = HALF_LIFE_DAYS): number {
  if (ageMs <= 0) return 1;
  return Math.pow(0.5, ageMs / (halfLifeDays * DAY_MS));
}

export function timeOfDayWeight(entryMinute: number, nowMinute: number, sigma = TIME_SIGMA_MIN): number {
  const d = circularMinuteDistance(entryMinute, nowMinute);
  return Math.exp(-(d * d) / (2 * sigma * sigma));
}

/* ------------------------------------------------------------------ */
/* Preferences per product (grams + cooking preset)                    */
/* ------------------------------------------------------------------ */

export interface ProductPreference {
  product_id: string;
  name: string;
  brand: string | null;
  store: string | null;
  count: number;
  preferredGrams: number;
  preferredPortionLabel?: string;
  preferredCooking?: CookingPreset;
  lastLoggedAtMs: number;
}

function mode<T>(values: T[], key: (v: T) => string): T | undefined {
  const counts = new Map<string, { v: T; n: number }>();
  for (const v of values) {
    const k = key(v);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { v, n: 1 });
  }
  let best: { v: T; n: number } | undefined;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  return best?.v;
}

export function computePreferences(logs: ChronologicalLogEntry[]): Map<string, ProductPreference> {
  const by = new Map<string, ChronologicalLogEntry[]>();
  for (const e of active(logs)) {
    if (isNonFoodHabitId(e.product_id)) continue;
    if (!by.has(e.product_id)) by.set(e.product_id, []);
    by.get(e.product_id)!.push(e);
  }
  const out = new Map<string, ProductPreference>();
  for (const [pid, list] of by) {
    list.sort((a, b) => a.consumedAtMs - b.consumedAtMs);
    const recent = list.slice(-20);
    const grams = mode(recent, (e) => String(Math.round(e.entered_weight_g)))!.entered_weight_g;
    const cookingEntry = mode(
      recent.filter((e) => e.cooking),
      (e) =>
        `${e.cooking!.method}|${e.cooking!.fatType}|${e.cooking!.doneness ?? ''}|${e.cooking!.breaded}|${e.cooking!.weightMode}|${!!e.cooking!.boneIn}|${e.cooking!.customFatG ?? ''}`,
    );
    const last = list[list.length - 1];
    out.set(pid, {
      product_id: pid,
      name: last.name,
      brand: last.brand,
      store: last.store,
      count: list.length,
      preferredGrams: grams,
      preferredPortionLabel: mode(recent, (e) => e.portion_label ?? '')?.portion_label,
      preferredCooking: cookingEntry?.cooking
        ? {
            method: cookingEntry.cooking.method,
            fatType: cookingEntry.cooking.fatType,
            doneness: cookingEntry.cooking.doneness,
            breaded: cookingEntry.cooking.breaded,
            weightMode: cookingEntry.cooking.weightMode,
            boneIn: cookingEntry.cooking.boneIn,
            customFatG: cookingEntry.cooking.customFatG,
          }
        : undefined,
      lastLoggedAtMs: last.consumedAtMs,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 1. Temporal suggestions                                             */
/* ------------------------------------------------------------------ */

export interface TemporalSuggestion {
  product_id: string;
  name: string;
  brand: string | null;
  score: number;
  reason: 'habit' | 'fridge';
  preferredGrams: number;
  preferredPortionLabel?: string;
  preferredCooking?: CookingPreset;
  typicalTime: string; // HH:mm
  count: number;
}

export function computeTemporalSuggestions(
  logs: ChronologicalLogEntry[],
  nowMs: number,
  inboxItems: IntegrationPurchaseItem[] = [],
  limit = 6,
): TemporalSuggestion[] {
  const nowMin = minutesOfDay(nowMs);
  const nowDow = new Date(nowMs).getDay();
  const nowIsWeekend = nowDow === 0 || nowDow === 6;
  const todayStr = localDate(nowMs);
  const scores = new Map<string, { score: number; minutes: number[] }>();
  const loggedToday = new Set<string>();
  const recentlyLoggedSet = new Set<string>();
  const activeLogs = active(logs);

  for (const e of activeLogs) {
    if (isNonFoodHabitId(e.product_id)) continue;
    if (e.consumedAtMs > nowMs) continue;
    if (e.date === todayStr) loggedToday.add(e.product_id);
    const age = nowMs - e.consumedAtMs;
    if (age < 90 * 60_000) recentlyLoggedSet.add(e.product_id);
    if (age > 120 * DAY_MS) continue;
    const m = minutesOfDay(e.consumedAtMs);
    const dow = new Date(e.consumedAtMs).getDay();
    const isWeekend = dow === 0 || dow === 6;
    // Match weekday vs weekend normalized (~2.5x balance for weekend scarcity)
    const dayTypeBoost = isWeekend === nowIsWeekend ? (nowIsWeekend ? 2.2 : 1.35) : 0.75;
    const w = recencyWeight(age) * timeOfDayWeight(m, nowMin) * dayTypeBoost;
    const s = scores.get(e.product_id) ?? { score: 0, minutes: [] };
    s.score += w;
    s.minutes.push(m);
    scores.set(e.product_id, s);
  }

  const prefs = computePreferences(logs);
  const out: TemporalSuggestion[] = [];
  for (const [pid, s] of scores) {
    const pref = prefs.get(pid);
    if (!pref) continue;
    if (pref.count < 2 && s.score < 0.5) continue;
    let score = s.score * (recentlyLoggedSet.has(pid) ? 0.2 : 1) * (loggedToday.has(pid) ? 0.8 : 1);
    if (inboxItems.some((i) => i.product_id === pid)) score *= 1.3;
    if (score < 0.15) continue;
    out.push({
      product_id: pid,
      name: pref.name,
      brand: pref.brand,
      score: Math.round(score * 1000) / 1000,
      reason: 'habit',
      preferredGrams: pref.preferredGrams,
      preferredPortionLabel: pref.preferredPortionLabel,
      preferredCooking: pref.preferredCooking,
      typicalTime: hhmm(circularMeanMinute(s.minutes)),
      count: pref.count,
    });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

export function circularMeanMinute(minutes: number[]): number {
  if (!minutes.length) return 0;
  let sx = 0;
  let sy = 0;
  for (const m of minutes) {
    const a = (m / 1440) * 2 * Math.PI;
    sx += Math.cos(a);
    sy += Math.sin(a);
  }
  let ang = Math.atan2(sy, sx);
  if (ang < 0) ang += 2 * Math.PI;
  return Math.round((ang / (2 * Math.PI)) * 1440) % 1440;
}

/* ------------------------------------------------------------------ */
/* 2. Co-occurrence                                                    */
/* ------------------------------------------------------------------ */

export interface CoOccurrenceRule {
  antecedent: string;
  consequent: string;
  consequentName: string;
  pairCount: number;
  support: number;
  confidence: number;
  lift: number;
  preferredGrams: number;
  preferredCooking?: CookingPreset;
}

/** Groups entries into baskets: consecutive entries within 15 min of the basket start. */
export function buildBaskets(logs: ChronologicalLogEntry[], windowMs = COOCCURRENCE_WINDOW_MS): Set<string>[] {
  const sorted = [...active(logs)].sort((a, b) => a.consumedAtMs - b.consumedAtMs);
  const baskets: Set<string>[] = [];
  let cur: Set<string> | null = null;
  let start = 0;
  for (const e of sorted) {
    if (!cur || e.consumedAtMs - start > windowMs) {
      cur = new Set();
      baskets.push(cur);
      start = e.consumedAtMs;
    }
    cur.add(e.product_id);
  }
  return baskets;
}

export function computeCoOccurrenceRules(logs: ChronologicalLogEntry[]): CoOccurrenceRule[] {
  const foodLogs = logs.filter((e) => !isNonFoodHabitId(e.product_id));
  const baskets = buildBaskets(foodLogs);
  const n = baskets.length;
  if (!n) return [];
  const single = new Map<string, number>();
  const pair = new Map<string, number>();
  for (const b of baskets) {
    const items = [...b];
    for (const i of items) single.set(i, (single.get(i) ?? 0) + 1);
    for (const a of items) for (const c of items) if (a !== c) pair.set(`${a}\u0000${c}`, (pair.get(`${a}\u0000${c}`) ?? 0) + 1);
  }
  const prefs = computePreferences(logs);
  const rules: CoOccurrenceRule[] = [];
  for (const [key, cnt] of pair) {
    if (cnt < 2) continue;
    const [a, c] = key.split('\u0000');
    const confidence = cnt / (single.get(a) ?? 1);
    const lift = confidence / ((single.get(c) ?? 1) / n);
    if (confidence < MIN_CONFIDENCE || lift < MIN_LIFT) continue;
    const pc = prefs.get(c);
    rules.push({
      antecedent: a,
      consequent: c,
      consequentName: pc?.name ?? c,
      pairCount: cnt,
      support: Math.round((cnt / n) * 1000) / 1000,
      confidence: Math.round(confidence * 1000) / 1000,
      lift: Math.round(lift * 100) / 100,
      preferredGrams: pc?.preferredGrams ?? 100,
      preferredCooking: pc?.preferredCooking,
    });
  }
  rules.sort((x, y) => y.confidence - x.confidence || y.lift - x.lift);
  return rules;
}

export function computeCoOccurrenceSuggestions(
  logs: ChronologicalLogEntry[],
  justLoggedProductId: string,
  nowMs: number,
  limit = 3,
): CoOccurrenceRule[] {
  const rules = computeCoOccurrenceRules(logs).filter((r) => r.antecedent === justLoggedProductId);
  // Skip companions already logged within the current 15-min window
  const recent = new Set(
    active(logs)
      .filter((e) => Math.abs(nowMs - e.consumedAtMs) <= COOCCURRENCE_WINDOW_MS)
      .map((e) => e.product_id),
  );
  return rules.filter((r) => !recent.has(r.consequent)).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 3. Consumption profile & trends                                     */
/* ------------------------------------------------------------------ */

export interface DailyTotals {
  date: string;
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number;
  micros: Partial<Record<MicroKey, number>>;
  entries: number;
}

export interface NutrientAlert {
  key: MicroKey | 'fiber_g' | 'protein_g';
  label: string;
  kind: 'deficiency' | 'excess';
  averagePerDay: number;
  reference: number;
  percent: number;
  window: 7 | 30;
}

export interface ConsumptionProfile {
  days7: { completeDays: number; avg: Omit<DailyTotals, 'date' | 'entries'> | null };
  days30: { completeDays: number; avg: Omit<DailyTotals, 'date' | 'entries'> | null };
  alerts: NutrientAlert[];
  recurringStoreProducts: { product_id: string; name: string; store: string; count30d: number; perWeek: number }[];
  storeShare30d: Record<string, number>;
  topProducts: ProductPreference[];
  preferences: Map<string, ProductPreference>;
}

export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function hhmm(minute: number): string {
  const m = ((Math.round(minute) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function dailyTotals(logs: ChronologicalLogEntry[]): Map<string, DailyTotals> {
  const out = new Map<string, DailyTotals>();
  for (const e of active(logs)) {
    let d = out.get(e.date);
    if (!d) {
      d = { date: e.date, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, micros: {}, entries: 0 };
      out.set(e.date, d);
    }
    d.kcal += e.totals.kcal;
    d.protein_g += e.totals.protein_g;
    d.carbs_g += e.totals.carbs_g;
    d.fat_g += e.totals.fat_g;
    d.fiber_g += e.totals.fiber_g;
    d.entries++;
    for (const [k, v] of Object.entries(e.totals.micros ?? {})) {
      if (typeof v === 'number') d.micros[k as MicroKey] = (d.micros[k as MicroKey] ?? 0) + v;
    }
  }
  return out;
}

function averageWindow(daily: Map<string, DailyTotals>, nowMs: number, days: number) {
  const today = localDate(nowMs);
  const complete: DailyTotals[] = [];
  for (let i = 1; i <= days; i++) {
    // exclude today (still in progress); windows are the previous N full days
    const ds = localDate(nowMs - i * DAY_MS);
    const d = daily.get(ds);
    if (d && d.kcal >= INCOMPLETE_DAY_KCAL && ds !== today) complete.push(d);
  }
  if (!complete.length) return { completeDays: 0, avg: null };
  const n = complete.length;
  const avg = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, micros: {} as Partial<Record<MicroKey, number>> };
  for (const d of complete) {
    avg.kcal += d.kcal / n;
    avg.protein_g += d.protein_g / n;
    avg.carbs_g += d.carbs_g / n;
    avg.fat_g += d.fat_g / n;
    avg.fiber_g += d.fiber_g / n;
    for (const [k, v] of Object.entries(d.micros)) avg.micros[k as MicroKey] = (avg.micros[k as MicroKey] ?? 0) + (v as number) / n;
  }
  return { completeDays: n, avg };
}

export function computeConsumptionProfile(
  logs: ChronologicalLogEntry[],
  profile: UserProfile | null,
  nowMs: number,
): ConsumptionProfile {
  const daily = dailyTotals(logs);
  const days7 = averageWindow(daily, nowMs, 7);
  const days30 = averageWindow(daily, nowMs, 30);
  const alerts: NutrientAlert[] = [];

  const evalWindow = (w: typeof days7, window: 7 | 30, threshold: number) => {
    if (!w.avg || w.completeDays < (window === 7 ? 3 : 10)) return;
    for (const [key, refVal] of Object.entries(EU_RWS)) {
      if (key === 'protein_g') continue;
      const ref = key === 'fiber_g' ? (profile?.targets.fiber_g ?? refVal) : refVal;
      if (!ref) continue;
      let v: number;
      if (key === 'fiber_g') v = w.avg.fiber_g;
      else v = w.avg.micros[key as MicroKey] ?? 0;
      const pct = (v / ref) * 100;
      if (pct < threshold) {
        alerts.push({
          key: key as NutrientAlert['key'],
          label: key === 'fiber_g' ? 'Błonnik' : MICRO_LABELS_PL[key as MicroKey],
          kind: 'deficiency',
          averagePerDay: Math.round(v * 10) / 10,
          reference: ref,
          percent: Math.round(pct),
          window,
        });
      }
    }
    if (profile && profile.targets.protein_g > 0) {
      const p = w.avg.protein_g;
      const pct = (p / profile.targets.protein_g) * 100;
      if (pct < threshold) {
        alerts.push({ key: 'protein_g', label: 'Białko', kind: 'deficiency', averagePerDay: Math.round(p), reference: profile.targets.protein_g, percent: Math.round(pct), window });
      }
    }
    const naMax = profile?.targets.sodium_max_mg ?? 2000;
    const na = w.avg.micros.sodium_mg ?? 0;
    if (naMax > 0 && na > naMax) {
      alerts.push({ key: 'sodium_mg', label: 'Sód', kind: 'excess', averagePerDay: Math.round(na), reference: naMax, percent: Math.round((na / naMax) * 100), window });
    }
    const cafMax = profile?.targets.caffeine_max_mg ?? 400;
    const caf = w.avg.micros.caffeine_mg ?? 0;
    if (cafMax > 0 && caf > cafMax) {
      alerts.push({ key: 'caffeine_mg', label: 'Kofeina', kind: 'excess', averagePerDay: Math.round(caf), reference: cafMax, percent: Math.round((caf / cafMax) * 100), window });
    }
  };
  evalWindow(days7, 7, 70);
  evalWindow(days30, 30, 75);

  // Deduplicate same nutrient keeping the 30d window if present, and prioritize excess + protein/fiber first!
  const byKey = new Map<string, NutrientAlert>();
  for (const a of alerts) {
    const prev = byKey.get(a.key);
    if (!prev || a.window === 30) byKey.set(a.key, a);
  }
  const priorityOf = (a: NutrientAlert) => {
    if (a.kind === 'excess') return 0;
    if (a.key === 'protein_g' || a.key === 'fiber_g') return 1;
    if (a.key === 'potassium_mg' || a.key === 'vitamin_d_ug' || a.key === 'iron_mg' || a.key === 'magnesium_mg') return 2;
    return 3;
  };
  const prioritizedAlerts = [...byKey.values()].sort(
    (a, b) => priorityOf(a) - priorityOf(b) || a.percent - b.percent,
  );

  // Recurring store products & store share (last 30 days)
  const since = nowMs - 30 * DAY_MS;
  const storeCounts = new Map<string, { name: string; store: string; n: number }>();
  const storeShare: Record<string, number> = {};
  let withStore = 0;
  for (const e of active(logs)) {
    if (e.consumedAtMs < since || e.consumedAtMs > nowMs || !e.store) continue;
    withStore++;
    storeShare[e.store] = (storeShare[e.store] ?? 0) + 1;
    const s = storeCounts.get(e.product_id) ?? { name: e.name, store: e.store, n: 0 };
    s.n++;
    storeCounts.set(e.product_id, s);
  }
  for (const k of Object.keys(storeShare)) storeShare[k] = Math.round((storeShare[k] / withStore) * 100);
  const recurring = [...storeCounts.entries()]
    .filter(([, v]) => v.n >= 3)
    .map(([pid, v]) => ({ product_id: pid, name: v.name, store: v.store, count30d: v.n, perWeek: Math.round((v.n / 30) * 7 * 10) / 10 }))
    .sort((a, b) => b.count30d - a.count30d);

  const preferences = computePreferences(logs);
  const topProducts = [...preferences.values()].sort((a, b) => b.count - a.count).slice(0, 10);

  return { days7, days30, alerts: prioritizedAlerts, recurringStoreProducts: recurring, storeShare30d: storeShare, topProducts, preferences };
}

/** Product → boost map used to personalise search ranking. */
export function personalBoostMap(logs: ChronologicalLogEntry[], nowMs: number): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of active(logs)) {
    if (isNonFoodHabitId(e.product_id)) continue;
    const age = nowMs - e.consumedAtMs;
    if (age < 0) continue;
    const w = recencyWeight(age) * 1.5;
    m.set(e.product_id, (m.get(e.product_id) ?? 0) + w);
  }
  return m;
}

/** Snapshot persisted to /CalorieTracker/habits.json for transparency & cross-device warm start. */
export interface HabitSnapshot {
  schemaVersion: string;
  kind: 'calorie-tracker/habits';
  updatedAtMs: number;
  preferences: ProductPreference[];
  coOccurrence: CoOccurrenceRule[];
  temporalTop: TemporalSuggestion[];
}

export function buildHabitSnapshot(logs: ChronologicalLogEntry[], nowMs: number): HabitSnapshot {
  return {
    schemaVersion: '1.0.0',
    kind: 'calorie-tracker/habits',
    updatedAtMs: nowMs,
    preferences: [...computePreferences(logs).values()].sort((a, b) => b.count - a.count).slice(0, 300),
    coOccurrence: computeCoOccurrenceRules(logs).slice(0, 200),
    temporalTop: computeTemporalSuggestions(logs, nowMs, [], 20),
  };
}
