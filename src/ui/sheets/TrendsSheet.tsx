import React, { useState } from 'react';
import type { ChronologicalLogEntry } from '../../contracts/types';
import { DONENESS_LABELS_PL, FAT_LABELS_PL, METHOD_LABELS_PL } from '../../engines/culinary/engine';
import { microUnit, type ConsumptionProfile } from '../../engines/habits/habits';
import { CloseIcon } from '../Icons';

export const TrendsSheet: React.FC<{
  profile: ConsumptionProfile;
  onClose: () => void;
}> = ({ profile, onClose }) => {
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  const visibleAlerts = showAllAlerts ? profile.alerts : profile.alerts.slice(0, 6);

  const unitForAlertKey = (key: string): string => {
    if (key === 'protein_g' || key === 'fiber_g' || key === 'carbs_g' || key === 'fat_g') return 'g';
    if (key === 'kcal') return 'kcal';
    return microUnit(key as keyof NonNullable<ChronologicalLogEntry['totals']['micros']>);
  };

  const renderAvgMicros = (avg: NonNullable<ConsumptionProfile['days7']['avg']>) => (
    <span style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.45 }}>
      Bł. {Math.round(avg.fiber_g)}g · K {Math.round(avg.micros.potassium_mg ?? 0)}mg · Na {Math.round(avg.micros.sodium_mg ?? 0)}mg
      <br />
      Woda {Math.round(avg.micros.water_g ?? 0)}ml · Kof. {Math.round(avg.micros.caffeine_mg ?? 0)}mg
    </span>
  );

  const formatFullDaysPl = (count: number): string => {
    if (count === 1) return '1 pełny dzień';
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return `${count} pełne dni`;
    return `${count} pełnych dni`;
  };

  const storeEntries = Object.entries(profile.storeShare30d ?? {}).sort((a, b) => b[1] - a[1]);

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="trends-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">Nawyki i trendy (7 / 30 dni)</h2>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="sheet-body">
          <div className="grid-2">
            <div className="stat-card">
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>ŚREDNIA 7 DNI ({formatFullDaysPl(profile.days7.completeDays)})</span>
              {profile.days7.avg ? (
                <>
                  <strong style={{ fontSize: 18 }}>{Math.round(profile.days7.avg.kcal)} kcal</strong>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    B {Math.round(profile.days7.avg.protein_g)}g · W {Math.round(profile.days7.avg.carbs_g)}g · T {Math.round(profile.days7.avg.fat_g)}g
                  </span>
                  {renderAvgMicros(profile.days7.avg)}
                </>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Brak pełnych dni (&ge;500 kcal)</span>
              )}
            </div>

            <div className="stat-card">
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>ŚREDNIA 30 DNI ({formatFullDaysPl(profile.days30.completeDays)})</span>
              {profile.days30.avg ? (
                <>
                  <strong style={{ fontSize: 18 }}>{Math.round(profile.days30.avg.kcal)} kcal</strong>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    B {Math.round(profile.days30.avg.protein_g)}g · W {Math.round(profile.days30.avg.carbs_g)}g · T {Math.round(profile.days30.avg.fat_g)}g
                  </span>
                  {renderAvgMicros(profile.days30.avg)}
                </>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Brak pełnych dni (&ge;500 kcal)</span>
              )}
            </div>
          </div>

          {profile.alerts.length > 0 && (
            <div>
              <div className="micro-section-title">Wykryte niedobory / nadmiary</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {visibleAlerts.map((a) => {
                  const u = unitForAlertKey(a.key);
                  return (
                    <div key={`${a.window}-${a.key}`} className={`alert-box ${a.kind === 'excess' ? 'danger' : ''}`}>
                      <strong>{a.label} ({a.window}d)</strong>: średnio {a.averagePerDay} {u} ({a.percent}% normy {a.reference} {u})
                    </div>
                  );
                })}
                {profile.alerts.length > 6 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ width: '100%' }}
                    onClick={() => setShowAllAlerts((v) => !v)}
                  >
                    {showAllAlerts ? 'Pokaż mniej' : `Pokaż wszystkie (${profile.alerts.length})`}
                  </button>
                )}
              </div>
            </div>
          )}

          {storeEntries.length > 0 && (
            <div>
              <div className="micro-section-title">Udział sklepów (30 dni)</div>
              <div className="pill-wrap">
                {storeEntries.map(([store, sharePct]) => (
                  <span key={store} className="badge store">
                    {store} · {sharePct}%
                  </span>
                ))}
              </div>
            </div>
          )}

          {profile.recurringStoreProducts.length > 0 && (
            <div>
              <div className="micro-section-title">Powtarzalne produkty ze sklepów (30 dni)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {profile.recurringStoreProducts.slice(0, 8).map((r) => (
                  <div key={r.product_id} className="stat-card" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong style={{ fontSize: 13 }}>{r.name}</strong>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{r.store}</div>
                    </div>
                    <span className="badge">{r.count30d}× ({r.perWeek}/tydz.)</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {profile.topProducts.length > 0 && (
            <div>
              <div className="micro-section-title">Zapamiętane preferencje i porcje</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {profile.topProducts.slice(0, 8).map((p) => {
                  const cookDesc =
                    p.preferredCooking && p.preferredCooking.method !== 'none'
                      ? [
                          METHOD_LABELS_PL[p.preferredCooking.method],
                          p.preferredCooking.fatType !== 'none' ? FAT_LABELS_PL[p.preferredCooking.fatType] : null,
                          p.preferredCooking.doneness ? DONENESS_LABELS_PL[p.preferredCooking.doneness] : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : null;
                  return (
                    <div key={p.product_id} className="stat-card" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{p.name}</div>
                        {cookDesc && <div style={{ fontSize: 11, color: 'var(--cooking-text)' }}>{cookDesc}</div>}
                      </div>
                      <span className="badge" style={{ flexShrink: 0 }}>{Math.round(p.preferredGrams)}g · {p.count}×</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
