import { describe, expect, it } from 'vitest';
import type { ChronologicalLogEntry, UserProfile } from '../../src/contracts/types';
import {
  circularMinuteDistance,
  computeConsumptionProfile,
  computeCoOccurrenceSuggestions,
  computeTemporalSuggestions,
} from '../../src/engines/habits/habits';

function makeEntry(overrides: Partial<ChronologicalLogEntry> & { date: string; time: string; product_id: string; name: string }): ChronologicalLogEntry {
  const [y, m, d] = overrides.date.split('-').map(Number);
  const [hh, mm] = overrides.time.split(':').map(Number);
  const ts = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
  return {
    entry_id: `${overrides.product_id}_${overrides.date}_${overrides.time}_${Math.random()}`,
    schemaVersion: '1.0.0',
    consumedAtMs: ts,
    ean: null,
    brand: null,
    store: null,
    entered_weight_g: 150,
    eaten_weight_g: 150,
    totals: {
      kcal: 250,
      protein_g: 20,
      carbs_g: 25,
      sugars_g: 5,
      fiber_g: 4,
      fat_g: 8,
      saturated_fat_g: 2,
      salt_g: 0.5,
      micros: { potassium_mg: 300, sodium_mg: 200, caffeine_mg: 0 },
    },
    micros_source: 'label',
    source: 'search',
    createdAtMs: ts,
    updatedAtMs: ts,
    deviceId: 'dev_test',
    ...overrides,
  };
}

describe('Habit & Prediction Engine', () => {
  it('computes midnight-safe circular minute distance', () => {
    expect(circularMinuteDistance(23 * 60 + 50, 10)).toBe(20);
    expect(circularMinuteDistance(10, 23 * 60 + 50)).toBe(20);
    expect(circularMinuteDistance(12 * 60, 13 * 60)).toBe(60);
  });

  it('ranks time-of-day habits accurately (16:00 product surfaces at 16:00, not 08:00)', () => {
    const logs: ChronologicalLogEntry[] = [];
    for (let day = 1; day <= 6; day++) {
      const date = `2026-12-${String(20 + day).padStart(2, '0')}`;
      logs.push(makeEntry({ date, time: '08:15', product_id: 'oats', name: 'Owsianka', entered_weight_g: 80 }));
      logs.push(makeEntry({ date, time: '16:00', product_id: 'skyr', name: 'Skyr Pilos', store: 'Lidl', entered_weight_g: 150 }));
    }
    const at16 = new Date(2026, 11, 28, 16, 5).getTime();
    const s16 = computeTemporalSuggestions(logs, at16);
    expect(s16[0]?.product_id).toBe('skyr');
    expect(s16[0]?.preferredGrams).toBe(150);

    const at08 = new Date(2026, 11, 28, 8, 10).getTime();
    const s08 = computeTemporalSuggestions(logs, at08);
    expect(s08[0]?.product_id).toBe('oats');
  });

  it('detects 15-minute co-occurrence companions and excludes items > 15 min apart', () => {
    const logs: ChronologicalLogEntry[] = [];
    for (let day = 1; day <= 5; day++) {
      const date = `2026-12-${String(10 + day).padStart(2, '0')}`;
      // Always pair coffee + banana within 6 min
      logs.push(makeEntry({ date, time: '09:00', product_id: 'coffee', name: 'Espresso' }));
      logs.push(makeEntry({ date, time: '09:06', product_id: 'banana', name: 'Banan', entered_weight_g: 120 }));
      // Separate meal hours later
      logs.push(makeEntry({ date, time: '14:00', product_id: 'steak', name: 'Rostbef', entered_weight_g: 250 }));
      logs.push(makeEntry({ date, time: '20:00', product_id: 'cottage', name: 'Serek wiejski' }));
    }
    const now = new Date(2026, 11, 28, 9, 2).getTime();
    // User just logged coffee today at 09:00
    logs.push(makeEntry({ date: '2026-12-28', time: '09:00', product_id: 'coffee', name: 'Espresso' }));

    const co = computeCoOccurrenceSuggestions(logs, 'coffee', now);
    expect(co.length).toBeGreaterThan(0);
    expect(co[0].consequent).toBe('banana');
    expect(co[0].confidence).toBeGreaterThanOrEqual(0.8);
    expect(co[0].lift).toBeGreaterThan(1.1);
  });

  it('computes 7d averages excluding <500 kcal incomplete days and flags deficiencies/excess', () => {
    const logs: ChronologicalLogEntry[] = [];
    // 4 complete days (low potassium, high sodium) + 1 incomplete day (200 kcal)
    for (let d = 23; d <= 26; d++) {
      const date = `2026-12-${d}`;
      logs.push(
        makeEntry({
          date,
          time: '13:00',
          product_id: 'lidl_ham',
          name: 'Szynka Pikok',
          store: 'Lidl',
          totals: {
            kcal: 1800,
            protein_g: 90,
            carbs_g: 180,
            sugars_g: 20,
            fiber_g: 10,
            fat_g: 70,
            saturated_fat_g: 20,
            salt_g: 7.5,
            micros: { potassium_mg: 600, sodium_mg: 3000, caffeine_mg: 500 },
          },
        }),
      );
    }
    // Incomplete day (< 500 kcal) — must be excluded from averages!
    logs.push(makeEntry({ date: '2026-12-27', time: '09:00', product_id: 'snack', name: 'Jabłko', totals: { kcal: 120, protein_g: 0, carbs_g: 30, sugars_g: 20, fiber_g: 4, fat_g: 0, saturated_fat_g: 0, salt_g: 0, micros: {} } }));

    const target: UserProfile = {
      schemaVersion: '1.0.0',
      targets: { kcal: 2400, protein_g: 160, carbs_g: 260, fat_g: 80, fiber_g: 30, water_ml: 2500, caffeine_max_mg: 400, sodium_max_mg: 2000 },
      updatedAtMs: 0,
    };
    const now = new Date(2026, 11, 28, 12, 0).getTime();
    const prof = computeConsumptionProfile(logs, target, now);

    expect(prof.days7.completeDays).toBe(4);
    expect(prof.days7.avg?.kcal).toBeCloseTo(1800, 0);
    expect(prof.alerts.some((a) => a.key === 'potassium_mg' && a.kind === 'deficiency')).toBe(true);
    expect(prof.alerts.some((a) => a.key === 'sodium_mg' && a.kind === 'excess')).toBe(true);
    expect(prof.alerts.some((a) => a.key === 'caffeine_mg' && a.kind === 'excess')).toBe(true);
    expect(prof.recurringStoreProducts[0]?.store).toBe('Lidl');
    expect(prof.recurringStoreProducts[0]?.count30d).toBe(4);
  });
});
