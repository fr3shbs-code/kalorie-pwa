import React, { useState } from 'react';
import type { ChronologicalLogEntry, MicroKey, UserProfile } from '../contracts/types';
import { sumTotals } from '../engines/culinary/engine';
import { EU_RWS, MICRO_LABELS_PL, microUnit } from '../engines/habits/habits';
import type { AuthState } from '../sync/gisAuth';
import type { SyncStatus } from '../sync/syncEngine';
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, SettingsIcon, TrendsIcon } from './Icons';

interface MacroHeaderProps {
  date: string;
  isToday: boolean;
  entries: ChronologicalLogEntry[];
  profile: UserProfile;
  authState: AuthState;
  syncStatus: SyncStatus;
  onShiftDate: (deltaDays: number) => void;
  onJumpToday: () => void;
  onQuickWater: (ml: number) => void;
  onQuickCaffeine: (mg: number, label: string) => void;
  onSyncPillClick: () => void;
  onOpenTrends: () => void;
  onOpenSettings: () => void;
}

const VITAMIN_KEYS: MicroKey[] = [
  'vitamin_a_ug',
  'vitamin_c_mg',
  'vitamin_d_ug',
  'vitamin_e_mg',
  'vitamin_k_ug',
  'vitamin_b1_mg',
  'vitamin_b2_mg',
  'vitamin_b3_mg',
  'vitamin_b5_mg',
  'vitamin_b6_mg',
  'vitamin_b7_ug',
  'vitamin_b9_ug',
  'vitamin_b12_ug',
];

const MINERAL_KEYS: MicroKey[] = [
  'potassium_mg',
  'sodium_mg',
  'calcium_mg',
  'magnesium_mg',
  'iron_mg',
  'zinc_mg',
  'phosphorus_mg',
  'selenium_ug',
  'copper_mg',
];

function formatDatePl(dateStr: string, isToday: boolean): string {
  if (isToday) return 'Dzisiaj';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
}

function syncLabel(s: SyncStatus, a: AuthState): string {
  if (s.state === 'syncing' || a.status === 'authenticating') return 'Sync...';
  if (s.state === 'offline') return s.pendingCount > 0 ? `Offline (${s.pendingCount})` : 'Offline';
  if (a.status === 'signed_in') {
    return s.pendingCount > 0 ? `Sync (${s.pendingCount})` : 'Drive OK';
  }
  if (a.clientId) {
    return s.pendingCount > 0 ? `Połącz (${s.pendingCount})` : 'Połącz Drive';
  }
  if (s.state === 'error') return 'Błąd sync';
  return 'Drive';
}

function syncClass(s: SyncStatus, a: AuthState): string {
  if (s.state === 'syncing' || a.status === 'authenticating') return 'syncing';
  if (s.state === 'offline') return 'offline';
  if (a.status === 'signed_in') return 'synced';
  if (a.clientId) return 'auth_required';
  return s.state;
}

const pct = (v: number, t: number) => (t > 0 ? Math.min(100, Math.round((v / t) * 100)) : 0);

export const MacroHeader: React.FC<MacroHeaderProps> = ({
  date,
  isToday,
  entries,
  profile,
  authState,
  syncStatus,
  onShiftDate,
  onJumpToday,
  onQuickWater,
  onQuickCaffeine,
  onSyncPillClick,
  onOpenTrends,
  onOpenSettings,
}) => {
  const [expanded, setExpanded] = useState(false);

  const totals = sumTotals(entries.map((e) => e.totals));
  const t = profile.targets;
  const waterMl = Math.round(totals.micros.water_g ?? 0);
  const caffeineMg = Math.round(totals.micros.caffeine_mg ?? 0);
  const estimatedCount = entries.filter((e) => e.micros_source !== 'label').length;

  return (
    <header className="top-header">
      <div className="top-row">
        <div className="date-nav">
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Poprzedni dzień" onClick={() => onShiftDate(-1)}>
            <ChevronLeftIcon />
          </button>
          <button type="button" className="date-label-btn" onClick={onJumpToday} title="Wróć do dzisiaj">
            {formatDatePl(date, isToday)}
          </button>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Następny dzień" onClick={() => onShiftDate(1)}>
            <ChevronRightIcon />
          </button>
        </div>

        <div className="top-actions">
          <button
            type="button"
            className={`sync-pill ${syncClass(syncStatus, authState)}`}
            onClick={onSyncPillClick}
            aria-label="Status synchronizacji Google Drive"
            data-testid="sync-pill"
          >
            <span className="sync-dot" />
            {syncLabel(syncStatus, authState)}
          </button>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Trendy 7 i 30 dni" onClick={onOpenTrends} data-testid="btn-trends">
            <TrendsIcon />
          </button>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Ustawienia i Google Drive" onClick={onOpenSettings} data-testid="btn-settings">
            <SettingsIcon />
          </button>
        </div>
      </div>

      <button
        type="button"
        className="macro-card"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        data-testid="macro-summary-toggle"
      >
        <div className="kcal-row">
          <div className="kcal-hero-block">
            <div className="kcal-hero-line">
              <span className="kcal-main" data-testid="total-kcal">{Math.round(totals.kcal)}</span>
              <span className="kcal-target"> / {t.kcal} kcal</span>
            </div>
            {(() => {
              const rem = Math.round(t.kcal - totals.kcal);
              return (
                <span className={`kcal-remaining ${rem < 0 ? 'over' : ''}`}>
                  {rem >= 0 ? `Zostało ${rem.toLocaleString('pl-PL')} kcal` : `Ponad cel o ${Math.abs(rem).toLocaleString('pl-PL')} kcal`}
                </span>
              );
            })()}
          </div>
          <span className="kcal-expand-hint">
            Mikro
            <span style={{ display: 'inline-flex', transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>
              <ChevronDownIcon />
            </span>
          </span>
        </div>

        <div className="bar-track bar-track-lg">
          <div
            className="bar-fill"
            style={{
              width: `${pct(totals.kcal, t.kcal)}%`,
              background: totals.kcal > t.kcal * 1.05 ? 'var(--carbs)' : 'var(--kcal)',
            }}
          />
        </div>

        <div className="macros-grid">
          <div className="macro-mini">
            <div className="macro-mini-head">
              <strong style={{ color: 'var(--protein)' }}>B {Math.round(totals.protein_g)}g</strong>
              <span>/{t.protein_g}</span>
            </div>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${pct(totals.protein_g, t.protein_g)}%`, background: 'var(--protein)' }} />
            </div>
          </div>

          <div className="macro-mini">
            <div className="macro-mini-head">
              <strong style={{ color: 'var(--carbs)' }}>W {Math.round(totals.carbs_g)}g</strong>
              <span>/{t.carbs_g}</span>
            </div>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${pct(totals.carbs_g, t.carbs_g)}%`, background: 'var(--carbs)' }} />
            </div>
          </div>

          <div className="macro-mini">
            <div className="macro-mini-head">
              <strong style={{ color: 'var(--fat)' }}>T {Math.round(totals.fat_g)}g</strong>
              <span>/{t.fat_g}</span>
            </div>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${pct(totals.fat_g, t.fat_g)}%`, background: 'var(--fat)' }} />
            </div>
          </div>
        </div>
      </button>

      {expanded && (
        <section className="micro-panel" aria-label="Panel mikroskładników" data-testid="micro-panel">
          <div className="quick-hydra-row">
            <button type="button" className="hydra-pill" onClick={() => onQuickWater(250)} data-testid="quick-water-250">
              +250 ml
            </button>
            <button type="button" className="hydra-pill" onClick={() => onQuickWater(500)}>
              +500 ml
            </button>
            <button type="button" className="hydra-pill" onClick={() => onQuickCaffeine(80, 'Espresso')} data-testid="quick-caffeine-80">
              +Espresso
            </button>
          </div>

          <div className="micro-grid">
            <div className="micro-item">
              <div className="micro-item-top">
                <span>Woda</span>
                <span className="micro-item-val">{waterMl} / {t.water_ml} ml</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${pct(waterMl, t.water_ml)}%`, background: 'var(--water)' }} />
              </div>
            </div>
            <div className="micro-item">
              <div className="micro-item-top">
                <span>Kofeina</span>
                <span className="micro-item-val">{caffeineMg} / {t.caffeine_max_mg} mg</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${pct(caffeineMg, t.caffeine_max_mg)}%`, background: caffeineMg > t.caffeine_max_mg ? 'var(--danger)' : 'var(--caffeine)' }} />
              </div>
            </div>
            <div className="micro-item">
              <div className="micro-item-top">
                <span>Błonnik</span>
                <span className="micro-item-val">{Math.round(totals.fiber_g * 10) / 10} / {t.fiber_g} g</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${pct(totals.fiber_g, t.fiber_g)}%`, background: 'var(--kcal)' }} />
              </div>
            </div>
            <div className="micro-item">
              <div className="micro-item-top">
                <span>Cukry / Nas.</span>
                <span className="micro-item-val">{Math.round(totals.sugars_g)}g / {Math.round(totals.saturated_fat_g)}g</span>
              </div>
            </div>
          </div>

          <div className="micro-section-title">Minerały (RWS)</div>
          <div className="micro-grid">
            {MINERAL_KEYS.map((k) => {
              const val = totals.micros[k] ?? 0;
              const ref = k === 'sodium_mg' ? t.sodium_max_mg : (EU_RWS[k] ?? 0);
              const p = ref > 0 ? pct(val, ref) : 0;
              const over = k === 'sodium_mg' && val > ref;
              const reached = k !== 'sodium_mg' && ref > 0 && val / ref >= 0.8;
              return (
                <div key={k} className="micro-item">
                  <div className="micro-item-top">
                    <span>{MICRO_LABELS_PL[k]}</span>
                    <span className="micro-item-val">
                      {val >= 10 ? Math.round(val) : Math.round(val * 10) / 10} {microUnit(k)} {ref > 0 ? `· ${Math.round((val / ref) * 100)}%` : ''}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${p}%`,
                        background: over ? 'var(--danger)' : reached ? 'var(--kcal)' : 'rgba(142, 149, 163, 0.55)',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="micro-section-title">Witaminy (RWS)</div>
          <div className="micro-grid">
            {VITAMIN_KEYS.map((k) => {
              const val = totals.micros[k] ?? 0;
              const ref = EU_RWS[k] ?? 0;
              const p = ref > 0 ? pct(val, ref) : 0;
              const reached = ref > 0 && val / ref >= 0.8;
              return (
                <div key={k} className="micro-item">
                  <div className="micro-item-top">
                    <span>{MICRO_LABELS_PL[k]}</span>
                    <span className="micro-item-val">
                      {val >= 10 ? Math.round(val) : Math.round(val * 10) / 10} {microUnit(k)} {ref > 0 ? `· ${Math.round((val / ref) * 100)}%` : ''}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill"
                      style={{
                        width: `${p}%`,
                        background: reached ? 'var(--kcal)' : 'rgba(142, 149, 163, 0.55)',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {estimatedCount > 0 && (
            <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: '12px 0 0' }}>
              {estimatedCount} z {entries.length} wpisów używa szacowanych mikroskładników z bazy USDA.
            </p>
          )}
        </section>
      )}
    </header>
  );
};
