import React, { useState } from 'react';
import type { ChronologicalLogEntry, MicroKey, UserProfile } from '../contracts/types';
import { sumTotals } from '../engines/culinary/engine';
import { EU_RWS, MICRO_LABELS_PL, microUnit } from '../engines/habits/habits';
import { isDrinkName, type KalorieHubDirective } from '../sync/ecosystemSignal';
import type { AuthState } from '../sync/gisAuth';
import type { SyncStatus } from '../sync/syncEngine';
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, SettingsIcon, TrendsIcon } from './Icons';
import { EcoAppSwitcher } from './EcoAppSwitcher';

interface MacroHeaderProps {
  date: string;
  today: string;
  isToday: boolean;
  entries: ChronologicalLogEntry[];
  profile: UserProfile;
  authState: AuthState;
  syncStatus: SyncStatus;
  hubDirective?: KalorieHubDirective | null;
  hubApplied?: boolean;
  onToggleHub?: () => void;
  onShiftDate: (deltaDays: number) => void;
  onSelectDate: (isoDate: string) => void;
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

function getLast14Days(todayIso: string): string[] {
  const [y, m, d] = todayIso.split('-').map(Number);
  const res: string[] = [];
  for (let i = 0; i < 14; i++) {
    const dt = new Date(y, m - 1, d - i);
    res.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`);
  }
  return res;
}

function syncLabel(s: SyncStatus, a: AuthState): string {
  if (s.state === 'syncing' || a.status === 'authenticating') return 'Sync…';
  if (s.state === 'offline') return s.pendingCount > 0 ? `Offline (${s.pendingCount})` : 'Offline';
  if (a.status === 'signed_in') {
    if (s.state === 'error') return s.pendingCount > 0 ? `Błąd (${s.pendingCount})` : 'Błąd sync';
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
  if (a.status === 'signed_in') return s.state === 'error' ? 'error' : 'synced';
  if (a.clientId) return 'auth_required';
  return s.state;
}

const pct = (v: number, t: number) => (t > 0 ? Math.min(100, Math.round((v / t) * 100)) : 0);

export function isDrinkEntry(e: ChronologicalLogEntry): boolean {
  return (
    e.product_id === 'sys_water' ||
    e.product_id === 'quick_water' ||
    e.product_id === 'sys_caffeine' ||
    e.product_id === 'quick_caffeine' ||
    e.product_id === 'pl_woda' ||
    e.product_id === 'pl_kawa_czarna' ||
    e.product_id === 'pl_herbata' ||
    isDrinkName(e.name)
  );
}

export const MacroHeader: React.FC<MacroHeaderProps> = ({
  date,
  today,
  isToday,
  entries,
  profile,
  authState,
  syncStatus,
  hubDirective,
  hubApplied = true,
  onToggleHub,
  onShiftDate,
  onSelectDate,
  onJumpToday,
  onQuickWater,
  onQuickCaffeine,
  onSyncPillClick,
  onOpenTrends,
  onOpenSettings,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);

  const totals = sumTotals(entries.map((e) => e.totals));
  const t = profile.targets;
  const drunkWaterMl = Math.round(
    entries.reduce((sum, e) => (isDrinkEntry(e) ? sum + (e.totals.micros.water_g ?? 0) : sum), 0),
  );
  const totalWaterMl = Math.round(totals.micros.water_g ?? 0);
  const foodWaterMl = Math.max(0, totalWaterMl - drunkWaterMl);
  const caffeineMg = Math.round(totals.micros.caffeine_mg ?? 0);
  const estimatedCount = entries.filter((e) => e.micros_source !== 'label').length;
  const canGoNext = date < today;

  const macroRemLabel = (val: number, target: number) => {
    const rem = Math.round(target - val);
    return rem >= 0 ? `-${rem}g` : `+${Math.abs(rem)}g`;
  };

  return (
    <>
      <header className="top-header">
        <div className="top-row">
          <div className="date-nav">
            <span
              aria-hidden="true"
              style={{
                width: 34,
                height: 34,
                borderRadius: 11,
                background: 'linear-gradient(135deg, #00A991 0%, #0A2540 100%)',
                color: '#FFFFFF',
                fontWeight: 700,
                fontSize: 14,
                letterSpacing: '-0.02em',
                boxShadow: '0 4px 10px -2px rgba(10, 37, 64, 0.25)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                marginRight: 4,
              }}
            >
              K
            </span>
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Poprzedni dzień" onClick={() => onShiftDate(-1)}>
              <ChevronLeftIcon />
            </button>
            <button
              type="button"
              className="date-label-btn"
              onClick={() => setShowDatePicker(true)}
              title="Wybierz dzień"
              data-testid="btn-date-picker"
            >
              {formatDatePl(date, isToday)}
              <ChevronDownIcon size={14} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              aria-label="Następny dzień"
              disabled={!canGoNext}
              onClick={() => onShiftDate(1)}
            >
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
            <EcoAppSwitcher currentApp="kalorie" />
          </div>
        </div>

        <button
          type="button"
          className="macro-card hero-card"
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
                <span title={`Cel: ${t.protein_g}g`}>{macroRemLabel(totals.protein_g, t.protein_g)}</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${pct(totals.protein_g, t.protein_g)}%`, background: 'var(--protein)' }} />
              </div>
            </div>

            <div className="macro-mini">
              <div className="macro-mini-head">
                <strong style={{ color: 'var(--carbs)' }}>W {Math.round(totals.carbs_g)}g</strong>
                <span title={`Cel: ${t.carbs_g}g`}>{macroRemLabel(totals.carbs_g, t.carbs_g)}</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${pct(totals.carbs_g, t.carbs_g)}%`, background: 'var(--carbs)' }} />
              </div>
            </div>

            <div className="macro-mini">
              <div className="macro-mini-head">
                <strong style={{ color: 'var(--fat)' }}>T {Math.round(totals.fat_g)}g</strong>
                <span title={`Cel: ${t.fat_g}g`}>{macroRemLabel(totals.fat_g, t.fat_g)}</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${pct(totals.fat_g, t.fat_g)}%`, background: 'var(--fat)' }} />
              </div>
            </div>
          </div>
        </button>

        <div className="quick-hydra-bar" role="group" aria-label="Szybkie nawodnienie i kofeina" data-testid="quick-hydra-bar">
          <div className="quick-hydra-stats">
            <span className="quick-hydra-stat" title={`Woda wypita: ${drunkWaterMl} / ${t.water_ml} ml`} data-testid="quick-bar-water-count">
              <span className="quick-hydra-dot water" aria-hidden="true" />
              {drunkWaterMl} ml
            </span>
            <span className="quick-hydra-stat" title={`Kofeina: ${caffeineMg} / ${t.caffeine_max_mg} mg`} data-testid="quick-bar-caffeine-count">
              <span className="quick-hydra-dot caffeine" aria-hidden="true" />
              {caffeineMg} mg
            </span>
          </div>
          <div className="quick-hydra-actions">
            <button
              type="button"
              className="quick-hydra-chip"
              onClick={() => {
                navigator.vibrate?.(10);
                onQuickWater(250);
              }}
              data-testid="quick-bar-water-250"
            >
              +250 ml
            </button>
            <button
              type="button"
              className="quick-hydra-chip"
              onClick={() => {
                navigator.vibrate?.(10);
                onQuickWater(500);
              }}
              data-testid="quick-bar-water-500"
            >
              +500 ml
            </button>
            <button
              type="button"
              className="quick-hydra-chip caffeine"
              onClick={() => {
                navigator.vibrate?.(10);
                onQuickCaffeine(80, 'Espresso');
              }}
              data-testid="quick-bar-caffeine-80"
            >
              +Espresso
            </button>
          </div>
        </div>

        {hubDirective && (hubDirective.kcalDelta !== 0 || hubDirective.gentleMode || hubDirective.caffeineCutoffHour) && (
          <button
            type="button"
            onClick={onToggleHub}
            data-testid="hub-directive-chip"
            style={{
              marginTop: 8,
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 12px',
              borderRadius: 12,
              border: '1px solid var(--eco-border)',
              background: hubApplied ? 'var(--eco-accent-soft)' : 'var(--surface-2)',
              color: hubApplied ? 'var(--eco-text)' : 'var(--text-muted)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {hubDirective.gentleMode
                ? 'Tryb łagodny (Hub)'
                : `Hub: ${hubDirective.kcalDelta >= 0 ? `+${hubDirective.kcalDelta}` : hubDirective.kcalDelta} kcal`}
              {hubDirective.caffeineCutoffHour ? ` · kofeina do ${hubDirective.caffeineCutoffHour}` : ''}
            </span>
            <span style={{ flexShrink: 0, color: 'var(--eco-accent)', fontWeight: 700 }}>
              {hubApplied ? 'Aktywny' : 'Wył.'}
            </span>
          </button>
        )}
      </header>

      {/* Bottom sheet for Micronutrients — keeps timeline full height! */}
      {expanded && (
        <div className="sheet-backdrop" onClick={() => setExpanded(false)}>
          <section
            className="sheet"
            aria-label="Panel mikroskładników"
            data-testid="micro-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Mikroskładniki i płyny</h2>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{formatDatePl(date, isToday)}</div>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn-sheet"
                aria-label="Zamknij panel mikroskładników"
                onClick={() => setExpanded(false)}
              >
                <span style={{ fontSize: 20, lineHeight: 1 }}>×</span>
              </button>
            </div>
            <div className="sheet-body">
              <div className="quick-hydra-row" style={{ marginBottom: 0 }}>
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
                    <span className="micro-item-val">{drunkWaterMl} / {t.water_ml} ml</span>
                  </div>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${pct(drunkWaterMl, t.water_ml)}%`, background: 'var(--water)' }} />
                  </div>
                  {foodWaterMl > 0 && (
                    <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>(+{foodWaterMl} ml z jedzenia)</span>
                  )}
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

              <div className="micro-section-title" style={{ marginTop: 4 }}>Minerały (RWS)</div>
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

              <div className="micro-section-title" style={{ marginTop: 4 }}>Witaminy (RWS)</div>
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
                <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: '4px 0 0' }}>
                  {estimatedCount} z {entries.length} wpisów używa szacowanych mikroskładników z bazy USDA.
                </p>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Compact Date Picker Sheet */}
      {showDatePicker && (
        <div className="sheet-backdrop" onClick={() => setShowDatePicker(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()} data-testid="date-picker-sheet">
            <div className="sheet-header">
              <h2 className="sheet-title">Wybierz dzień</h2>
              <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={() => setShowDatePicker(false)}>
                <span style={{ fontSize: 20, lineHeight: 1 }}>×</span>
              </button>
            </div>
            <div className="sheet-body">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ width: '100%' }}
                onClick={() => {
                  onJumpToday();
                  setShowDatePicker(false);
                }}
              >
                Wróć do dzisiaj
              </button>
              <div className="field">
                <label>Dowolna data</label>
                <input
                  className="input"
                  type="date"
                  value={date}
                  max={today}
                  onChange={(e) => {
                    if (e.target.value) {
                      onSelectDate(e.target.value);
                      setShowDatePicker(false);
                    }
                  }}
                />
              </div>
              <div className="pill-wrap">
                {getLast14Days(today).map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`chip-btn chip-xs ${d === date ? 'active' : ''}`}
                    onClick={() => {
                      onSelectDate(d);
                      setShowDatePicker(false);
                    }}
                  >
                    {formatDatePl(d, d === today)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
