/**
 * Product Logging + Cooking Yield & Absorption Configurator + Non-Destructive Label Override Sheet.
 */
import React, { useMemo, useState } from 'react';
import type {
  CatalogProduct,
  CookingFatType,
  CookingMethod,
  CookingPreset,
  MeatDoneness,
  ProductOverride,
  WeightMode,
} from '../contracts/types';
import {
  availableMethods,
  calculateCookedNutrition,
  DONENESS_LABELS_PL,
  FAT_LABELS_PL,
  isBreadableCategory,
  isCookableCategory,
  isLikelyBonelessName,
  METHOD_LABELS_PL,
  toNutrientTotals,
  type CulinaryReference,
} from '../engines/culinary/engine';
import type { ParsedNLEntry } from '../engines/nlp/parser';
import type { ProductPreference } from '../engines/habits/habits';
import { nowDateAndTime } from '../storage/diaryRepo';
import { ChevronDownIcon, CloseIcon } from './Icons';

interface ProductLogSheetProps {
  product: CatalogProduct;
  hasOverride: boolean;
  culinaryRef: CulinaryReference | null;
  nlHint?: ParsedNLEntry | null;
  learnedPref?: ProductPreference | null;
  activeDate: string;
  today: string;
  onClose: () => void;
  onConfirmLog: (payload: {
    product: CatalogProduct;
    time: string;
    enteredWeightG: number;
    eatenWeightG: number;
    portionLabel?: string;
    note?: string;
    cooking?: CookingPreset & { rawWeightG: number; cookedWeightG: number; absorbedFatG: number; breadingG: number };
    totals: ReturnType<typeof toNutrientTotals>;
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge';
  }) => Promise<void> | void;
  onSaveOverride: (productId: string, patch: ProductOverride['patch']) => Promise<void>;
  onRevertOverride: (productId: string) => Promise<void>;
  logSource: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge';
}

const FAT_OPTIONS: CookingFatType[] = ['none', 'oil', 'olive_oil', 'butter', 'lard', 'spray'];
const DONENESS_OPTIONS: MeatDoneness[] = ['rare', 'medium_rare', 'medium', 'well_done'];
const DRY_GRAIN_CATS = new Set(['rice_white', 'rice_brown', 'pasta', 'groats_buckwheat', 'groats_millet', 'groats_barley', 'oats']);

function formatShortDatePl(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
}

export const ProductLogSheet: React.FC<ProductLogSheetProps> = ({
  product,
  hasOverride,
  culinaryRef,
  nlHint,
  learnedPref,
  activeDate,
  today,
  onClose,
  onConfirmLog,
  onSaveOverride,
  onRevertOverride,
  logSource,
}) => {
  const defaultPortion = product.common_portions.find((p) => p.isDefault) ?? product.common_portions[0];
  const initialWeight =
    nlHint?.weightG ??
    (nlHint?.portionMultiplier && defaultPortion ? Math.round(nlHint.portionMultiplier * defaultPortion.grams) : undefined) ??
    learnedPref?.preferredGrams ??
    defaultPortion?.grams ??
    product.package_weight_g ??
    100;

  const cookable = !!(culinaryRef && isCookableCategory(culinaryRef, product.cooking_category));
  const yieldCat = cookable && culinaryRef ? culinaryRef.yieldFactors[product.cooking_category] : null;
  const methods = cookable && culinaryRef ? availableMethods(culinaryRef, product.cooking_category) : (['none'] as CookingMethod[]);

  const initialMethod: CookingMethod =
    cookable && nlHint?.method && nlHint.method !== 'none' && methods.includes(nlHint.method)
      ? nlHint.method
      : cookable && learnedPref?.preferredCooking?.method && methods.includes(learnedPref.preferredCooking.method)
        ? learnedPref.preferredCooking.method
        : 'none';

  const bonelessHint = isLikelyBonelessName(product.name);
  const initialBoneIn =
    nlHint?.boneIn !== undefined
      ? nlHint.boneIn
      : learnedPref?.preferredCooking?.boneIn !== undefined
        ? learnedPref.preferredCooking.boneIn
        : !bonelessHint && (yieldCat?.boneRefusePct ?? 0) > 0;

  const initialCustomFat =
    learnedPref?.preferredCooking?.customFatG !== undefined && Number.isFinite(learnedPref.preferredCooking.customFatG)
      ? String(learnedPref.preferredCooking.customFatG)
      : '';

  const [weightStr, setWeightStr] = useState(String(initialWeight));
  const [portionLabel, setPortionLabel] = useState<string | undefined>(defaultPortion?.label);
  const [time, setTime] = useState(nowDateAndTime().time);
  const [weightMode, setWeightMode] = useState<WeightMode>(
    nlHint?.weightMode ?? learnedPref?.preferredCooking?.weightMode ?? 'raw',
  );
  const [method, setMethod] = useState<CookingMethod>(initialMethod);
  const [fatType, setFatType] = useState<CookingFatType>(
    nlHint?.fatType && nlHint.fatType !== 'none'
      ? nlHint.fatType
      : learnedPref?.preferredCooking?.fatType ?? 'none',
  );
  const [doneness, setDoneness] = useState<MeatDoneness>(
    nlHint?.doneness ?? learnedPref?.preferredCooking?.doneness ?? 'medium',
  );
  const [breaded, setBreaded] = useState<boolean>(
    nlHint?.breaded ?? learnedPref?.preferredCooking?.breaded ?? false,
  );
  const [boneIn, setBoneIn] = useState<boolean>(initialBoneIn);
  const [customFatStr, setCustomFatStr] = useState(initialCustomFat);
  const [note, setNote] = useState('');
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [convertedHint, setConvertedHint] = useState<string | null>(null);
  const [savingLog, setSavingLog] = useState(false);

  // Label Override editor state (keep synced when product changes)
  const [editingLabel, setEditingLabel] = useState(false);
  const [ovName, setOvName] = useState(product.name);
  const [ovKcal, setOvKcal] = useState(String(product.per_100g.kcal));
  const [ovP, setOvP] = useState(String(product.per_100g.protein_g));
  const [ovC, setOvC] = useState(String(product.per_100g.carbs_g));
  const [ovF, setOvF] = useState(String(product.per_100g.fat_g));
  const [savingOv, setSavingOv] = useState(false);

  React.useEffect(() => {
    setOvName(product.name);
    setOvKcal(String(product.per_100g.kcal));
    setOvP(String(product.per_100g.protein_g));
    setOvC(String(product.per_100g.carbs_g));
    setOvF(String(product.per_100g.fat_g));
  }, [product]);

  const enteredWeight = Math.max(0, parseFloat(weightStr.replace(',', '.')) || 0);
  const parsedCustomFat = customFatStr.trim() === '' ? Number.NaN : parseFloat(customFatStr.replace(',', '.'));
  const customFatG = Number.isFinite(parsedCustomFat) && parsedCustomFat >= 0 ? parsedCustomFat : undefined;

  const supportsFat = method === 'pan_fry' || method === 'air_fryer' || method === 'oven_bake' || method === 'grill';
  const supportsBreading =
    isBreadableCategory(product.cooking_category) &&
    (method === 'pan_fry' || method === 'air_fryer' || method === 'oven_bake');
  const supportsDoneness = !!(yieldCat?.supportsDoneness && (method === 'pan_fry' || method === 'grill' || method === 'air_fryer'));
  const supportsBone = (yieldCat?.boneRefusePct ?? 0) > 0;

  const calc = useMemo(() => {
    if (!culinaryRef) return null;
    return calculateCookedNutrition(culinaryRef, {
      product,
      enteredWeightG: enteredWeight,
      weightMode,
      method,
      fatType: supportsFat ? fatType : 'none',
      doneness: supportsDoneness ? doneness : undefined,
      breaded: supportsBreading ? breaded : false,
      boneIn: supportsBone ? boneIn : false,
      customFatG: supportsFat && fatType !== 'none' ? customFatG : undefined,
    });
  }, [culinaryRef, product, enteredWeight, weightMode, method, fatType, doneness, breaded, boneIn, customFatG, supportsFat, supportsBreading, supportsDoneness, supportsBone]);

  const handleSwitchWeightMode = (nextMode: WeightMode) => {
    if (nextMode === weightMode) return;
    if (calc && calc.applied && enteredWeight > 0) {
      const converted = nextMode === 'cooked' ? Math.round(calc.cookedWeightG) : Math.round(calc.rawWeightG);
      if (converted > 0 && Math.abs(converted - enteredWeight) >= 1) {
        setWeightStr(String(converted));
        setPortionLabel(undefined);
        setConvertedHint(
          `Przeliczono automatycznie: ${Math.round(enteredWeight)}g → ${converted}g (${nextMode === 'cooked' ? 'po obróbce' : 'surowe'})`,
        );
      }
    }
    setWeightMode(nextMode);
  };

  const handleMethodChange = (m: CookingMethod) => {
    setMethod(m);
    if (m === 'none' || m === 'boil' || m === 'steam') {
      setCustomFatStr('');
    }
  };

  const handleFatTypeChange = (f: CookingFatType) => {
    setFatType(f);
    if (f === 'none') {
      setCustomFatStr('');
    }
  };

  const quickGramChips = useMemo(() => {
    const base = DRY_GRAIN_CATS.has(product.cooking_category) ? [40, 60, 80, 100] : [100, 150, 200, 250];
    const seenGrams = new Set<number>(product.common_portions.slice(0, 4).map((p) => Math.round(p.grams * 10) / 10));
    return base.filter((g) => !seenGrams.has(g));
  }, [product]);

  const handleConfirm = async () => {
    if (!calc || enteredWeight <= 0 || savingLog) return;
    setSavingLog(true);
    try {
      navigator.vibrate?.(10);
      await onConfirmLog({
        product,
        time,
        enteredWeightG: enteredWeight,
        eatenWeightG: calc.cookedWeightG > 0 ? calc.cookedWeightG : enteredWeight,
        portionLabel,
        note: note.trim() || undefined,
        cooking:
          method !== 'none' && calc.applied
            ? {
                method,
                fatType: supportsFat ? fatType : 'none',
                doneness: supportsDoneness ? doneness : undefined,
                breaded: supportsBreading ? breaded : false,
                weightMode,
                boneIn: supportsBone ? boneIn : false,
                customFatG: supportsFat && fatType !== 'none' ? customFatG : undefined,
                rawWeightG: calc.rawWeightG,
                cookedWeightG: calc.cookedWeightG,
                absorbedFatG: calc.absorbedFatG,
                breadingG: calc.breadingCookedG,
              }
            : undefined,
        totals: toNutrientTotals(calc),
        source: logSource,
      });
    } finally {
      setSavingLog(false);
    }
  };

  const handleSaveOverride = async () => {
    setSavingOv(true);
    try {
      const parseDec = (s: string, fallback: number) => {
        const cleaned = s.replace(/[\s\u00A0]+/g, '').replace(',', '.');
        const m = cleaned.match(/\d+(?:\.\d+)?/);
        const v = m ? parseFloat(m[0]) : Number.NaN;
        return Number.isFinite(v) && v >= 0 ? v : fallback;
      };
      await onSaveOverride(product.product_id, {
        name: ovName.trim() || product.name,
        per_100g: {
          kcal: parseDec(ovKcal, product.per_100g.kcal),
          protein_g: parseDec(ovP, product.per_100g.protein_g),
          carbs_g: parseDec(ovC, product.per_100g.carbs_g),
          fat_g: parseDec(ovF, product.per_100g.fat_g),
        },
      });
      setEditingLabel(false);
    } finally {
      setSavingOv(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="product-log-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div style={{ minWidth: 0 }}>
            <h2 className="sheet-title">{product.name}</h2>
            <div className="result-sub">
              {product.brand && <span>{product.brand}</span>}
              {product.store_tags.map((s) => (
                <span key={s} className="badge store">{s}</span>
              ))}
              <span className="badge">{product.micros_source === 'label' ? 'mikro: etykieta' : 'mikro: szac. USDA'}</span>
              {hasOverride && <span className="badge cooking">nadpisano</span>}
            </div>
          </div>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="sheet-body">
          {activeDate !== today && (
            <div className="date-warning-banner" data-testid="non-today-banner">
              <span>Dodajesz wpis do dnia: {formatShortDatePl(activeDate)}</span>
            </div>
          )}
          {editingLabel ? (
            <div className="stat-card" style={{ gap: 10 }} data-testid="override-editor">
              <strong style={{ fontSize: 14 }}>Popraw etykietę (zapisze się na Twoim Google Drive)</strong>
              <div className="field">
                <label>Nazwa produktu</label>
                <input className="input" value={ovName} onChange={(e) => setOvName(e.target.value)} />
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>kcal / 100g</label>
                  <input className="input" inputMode="decimal" value={ovKcal} onChange={(e) => setOvKcal(e.target.value)} data-testid="ov-kcal" />
                </div>
                <div className="field">
                  <label>Białko / 100g</label>
                  <input className="input" inputMode="decimal" value={ovP} onChange={(e) => setOvP(e.target.value)} />
                </div>
                <div className="field">
                  <label>Węgle / 100g</label>
                  <input className="input" inputMode="decimal" value={ovC} onChange={(e) => setOvC(e.target.value)} />
                </div>
                <div className="field">
                  <label>Tłuszcze / 100g</label>
                  <input className="input" inputMode="decimal" value={ovF} onChange={(e) => setOvF(e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-primary btn-sm" disabled={savingOv} onClick={handleSaveOverride} data-testid="btn-save-override">
                  Zapisz poprawkę
                </button>
                {hasOverride && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      await onRevertOverride(product.product_id);
                      setEditingLabel(false);
                    }}
                  >
                    Przywróć oryginał
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingLabel(false)}>
                  Anuluj
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Weight + Time row */}
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="weight-input">Waga ({product.default_unit ?? 'g'})</label>
                  <input
                    id="weight-input"
                    className="input"
                    inputMode="decimal"
                    value={weightStr}
                    onChange={(e) => {
                      setWeightStr(e.target.value);
                      setPortionLabel(undefined);
                    }}
                    data-testid="weight-input"
                  />
                </div>
                <div className="field">
                  <label htmlFor="time-input">Godzina na osi</label>
                  <input
                    id="time-input"
                    className="input"
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    data-testid="time-input"
                  />
                </div>
              </div>

              {/* Quick Portion Chips (deduplicated; 40/60/80/100g for dry grains) */}
              <div className="pill-wrap">
                {product.common_portions.slice(0, 4).map((pt) => (
                  <button
                    key={`${pt.label}-${pt.grams}`}
                    type="button"
                    className={`chip-btn ${Math.abs(enteredWeight - pt.grams) < 0.5 ? 'active' : ''}`}
                    onClick={() => {
                      setWeightStr(String(pt.grams));
                      setPortionLabel(pt.label);
                      setConvertedHint(null);
                    }}
                  >
                    {pt.label} ({pt.grams}g)
                  </button>
                ))}
                {quickGramChips.map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={`chip-btn ${Math.abs(enteredWeight - g) < 0.5 ? 'active' : ''}`}
                    onClick={() => {
                      setWeightStr(String(g));
                      setPortionLabel(`${g}g`);
                      setConvertedHint(null);
                    }}
                  >
                    {g}g
                  </button>
                ))}
              </div>

              {/* Cooking Yield & Absorption Engine UI */}
              {cookable && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="cooking-section">
                  <div className="segmented" role="group" aria-label="Tryb ważenia">
                    <button
                      type="button"
                      className={weightMode === 'raw' ? 'active' : ''}
                      onClick={() => handleSwitchWeightMode('raw')}
                      data-testid="mode-raw"
                    >
                      Przed obróbką (surowe)
                    </button>
                    <button
                      type="button"
                      className={weightMode === 'cooked' ? 'active' : ''}
                      onClick={() => handleSwitchWeightMode('cooked')}
                      data-testid="mode-cooked"
                    >
                      Po obróbce (na talerzu)
                    </button>
                  </div>

                  {convertedHint && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: -4 }}>
                      {convertedHint}
                    </div>
                  )}

                  <div className="field">
                    <label>Metoda obróbki ({yieldCat?.labelPl})</label>
                    <div className="pill-wrap">
                      {methods.map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`chip-btn ${method === m ? 'active' : ''}`}
                          onClick={() => handleMethodChange(m)}
                          data-testid={`method-${m}`}
                        >
                          {METHOD_LABELS_PL[m]}
                        </button>
                      ))}
                    </div>
                  </div>

                  {supportsFat && (
                    <div className="field">
                      <label>Tłuszcz do obróbki</label>
                      <div className="pill-wrap">
                        {FAT_OPTIONS.map((f) => (
                          <button
                            key={f}
                            type="button"
                            className={`chip-btn ${fatType === f ? 'active' : ''}`}
                            onClick={() => handleFatTypeChange(f)}
                            data-testid={`fat-${f}`}
                          >
                            {FAT_LABELS_PL[f]}
                          </button>
                        ))}
                      </div>
                      {fatType !== 'none' && (
                        <input
                          className="input"
                          style={{ marginTop: 6 }}
                          inputMode="decimal"
                          placeholder="Własna ilość tłuszczu (g, np. 0 lub 10) — opcjonalnie"
                          value={customFatStr}
                          onChange={(e) => setCustomFatStr(e.target.value)}
                          data-testid="custom-fat-input"
                        />
                      )}
                    </div>
                  )}

                  {supportsDoneness && (
                    <div className="field">
                      <label>Stopień wysmażenia</label>
                      <div className="pill-wrap">
                        {DONENESS_OPTIONS.map((d) => (
                          <button
                            key={d}
                            type="button"
                            className={`chip-btn ${doneness === d ? 'active' : ''}`}
                            onClick={() => setDoneness(d)}
                            data-testid={`doneness-${d}`}
                          >
                            {DONENESS_LABELS_PL[d]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {(supportsBreading || supportsBone) && (
                    <div className="pill-wrap">
                      {supportsBreading && (
                        <button
                          type="button"
                          className={`chip-btn ${breaded ? 'active' : ''}`}
                          onClick={() => setBreaded((b) => !b)}
                          data-testid="toggle-breaded"
                        >
                          {breaded ? '✓ ' : ''}Panierka (mąka + jajko + bułka)
                        </button>
                      )}
                      {supportsBone && (
                        <button
                          type="button"
                          className={`chip-btn ${boneIn ? 'active' : ''}`}
                          onClick={() => setBoneIn((b) => !b)}
                          data-testid="toggle-bone"
                        >
                          {boneIn ? '✓ ' : ''}Ważone z kością (-{yieldCat?.boneRefusePct}% odpadu)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Live Result Summary + Collapsible Culinary Physics Breakdown */}
              {calc && (
                <div className="breakdown-card" data-testid="calc-summary">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                    <span style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }} data-testid="calc-kcal">
                      {Math.round(calc.finalMacros.kcal)} kcal
                    </span>
                    <span style={{ fontSize: 13, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                      <strong style={{ color: 'var(--protein)' }}>B {Math.round(calc.finalMacros.protein_g)}g</strong> ·{' '}
                      <strong style={{ color: 'var(--carbs)' }}>W {Math.round(calc.finalMacros.carbs_g)}g</strong> ·{' '}
                      <strong style={{ color: 'var(--fat)' }}>T {Math.round(calc.finalMacros.fat_g)}g</strong>
                    </span>
                  </div>

                  {calc.applied && (
                    <>
                      <button
                        type="button"
                        className="breakdown-summary"
                        onClick={() => setShowBreakdown((s) => !s)}
                        data-testid="toggle-breakdown"
                      >
                        <span>
                          Przeliczenie: {Math.round(calc.rawWeightG)}g surowe → {Math.round(calc.cookedWeightG)}g gotowe
                        </span>
                        <ChevronDownIcon />
                      </button>

                      {showBreakdown && (
                        <div className="breakdown-rows" data-testid="breakdown-details">
                          <div className="breakdown-row">
                            <span>Surowa masa jadalna</span>
                            <strong>{calc.edibleRawWeightG} g</strong>
                          </div>
                          {calc.boneRefuseG > 0 && (
                            <div className="breakdown-row">
                              <span>Kość (niejadalne)</span>
                              <strong>-{calc.boneRefuseG} g</strong>
                            </div>
                          )}
                          <div className="breakdown-row">
                            <span>Zmiana wody</span>
                            <strong>{calc.waterDeltaG > 0 ? `+${calc.waterDeltaG}` : calc.waterDeltaG} g</strong>
                          </div>
                          {calc.intrinsicFatRenderedG < 0 && (
                            <div className="breakdown-row">
                              <span>Wytopiony tłuszcz własny</span>
                              <strong>{calc.intrinsicFatRenderedG} g</strong>
                            </div>
                          )}
                          {calc.absorbedFatG > 0 && (
                            <div className="breakdown-row">
                              <span>Wchłonięty tłuszcz ({calc.absorbedFatLabel})</span>
                              <strong>+{calc.absorbedFatG} g (+{Math.round(calc.absorbedFatKcal)} kcal)</strong>
                            </div>
                          )}
                          {calc.breadingCookedG > 0 && (
                            <div className="breakdown-row">
                              <span>Panierka (skórka)</span>
                              <strong>+{calc.breadingCookedG} g (+{Math.round(calc.breadingKcal)} kcal)</strong>
                            </div>
                          )}
                          <div className="breakdown-row">
                            <span>Współczynnik wydajności (Y_eff)</span>
                            <strong>{calc.yieldFactorEffective}</strong>
                          </div>
                          {calc.retentionCode && (
                            <div className="breakdown-row">
                              <span>Retencja mikroskładników USDA</span>
                              <strong>kod #{calc.retentionCode}</strong>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="field">
                <label htmlFor="product-note-input">Opis dania / notatka (opcjonalnie)</label>
                <input
                  id="product-note-input"
                  className="input"
                  placeholder="np. z sosem czosnkowym, bez skóry, domowy przepis..."
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  data-testid="product-note-input"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setEditingLabel(true)}
                  data-testid="btn-edit-label"
                >
                  Popraw etykietę
                </button>
              </div>
            </>
          )}
        </div>

        {!editingLabel && (
          <div className="sheet-footer">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!calc || enteredWeight <= 0 || savingLog}
              onClick={() => void handleConfirm()}
              data-testid="btn-confirm-log"
            >
              {savingLog ? 'Zapisywanie...' : `Dodaj do osi czasu (${time})`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
