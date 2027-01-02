/**
 * Interactive Polish Meal Description Sheet ("Opisz posiłek").
 *
 * Lets the user describe any meal in plain Polish, e.g.:
 *   "Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska"
 * Splits it into real matched products from the 45k sharded catalog, lets the user
 * tweak portions / butter / fat / slices with 1-tap chips (just like the steak view),
 * swap any matched product, add 1-tap extras (+Masło, +Oliwa, +Majonez, +Ser, +Warzywa),
 * and log the full meal onto the chronological timeline (optionally saving as a reusable
 * Composite Meal).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogProduct, CompositeMealIngredient, NutrientTotals } from '../contracts/types';
import { scaleProduct, sumTotals } from '../engines/culinary/engine';
import { parsePolishMealDescription } from '../engines/nlp/mealParser';
import type { CatalogRepository } from '../storage/catalogRepo';
import { nowDateAndTime } from '../storage/diaryRepo';
import { CloseIcon } from './Icons';

interface ResolvedMealRow {
  uid: string;
  rawFragment: string;
  product: CatalogProduct;
  grams: number;
  gramsStr: string;
  portionLabel?: string;
  autoAddedNote?: string;
}

const QUICK_EXTRAS: { id: string; label: string; grams: number; chipLabel: string }[] = [
  { id: 'pl_maslo_ekstra', label: '+ Masło 5g', grams: 5, chipLabel: 'Cienko (5g)' },
  { id: 'pl_maslo_ekstra', label: '+ Masło 10g', grams: 10, chipLabel: 'Kawałek (10g)' },
  { id: 'pl_oliwa', label: '+ Oliwa 10g', grams: 10, chipLabel: '1 łyżka (10g)' },
  { id: 'pl_majonez', label: '+ Majonez 15g', grams: 15, chipLabel: '1 łyżka (15g)' },
  { id: 'pl_szynka_sopocka', label: '+ Szynka', grams: 20, chipLabel: '1 plaster (20g)' },
  { id: 'pl_ser_gouda', label: '+ Ser żółty', grams: 22, chipLabel: '1 plaster (22g)' },
  { id: 'pl_ketchup', label: '+ Ketchup', grams: 15, chipLabel: '1 łyżka (15g)' },
  { id: 'pl_musztarda', label: '+ Musztarda', grams: 10, chipLabel: '1 łyżeczka (10g)' },
  { id: 'pl_mleko_2', label: '+ Mleko 50ml', grams: 50, chipLabel: '50 ml' },
  { id: 'pl_skyr_naturalny', label: '+ Skyr', grams: 150, chipLabel: '1 kubek (150g)' },
  { id: 'pl_miod', label: '+ Miód', grams: 12, chipLabel: '1 łyżeczka (12g)' },
  { id: 'pl_pomidor', label: '+ Pomidor', grams: 30, chipLabel: '2 plastry (30g)' },
  { id: 'pl_ogorek', label: '+ Ogórek', grams: 30, chipLabel: '4 plastry (30g)' },
  { id: 'pl_jajko', label: '+ Jajko', grams: 56, chipLabel: '1 jajko (56g)' },
];

const EXAMPLE_PROMPTS = [
  'Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska',
  'Jajecznica z 3 jajek na łyżeczce masła i 2 kromki chleba z pomidorem',
  'Owsianka z 60g płatków owsianych, 200ml mleka i bananem',
];

function formatShortDatePl(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
}

function parseDec(s: string, fallback: number): number {
  const cleaned = s.replace(/[\s\u00A0]+/g, '').replace(',', '.');
  const m = cleaned.match(/\d+(?:\.\d+)?/);
  const v = m ? parseFloat(m[0]) : Number.NaN;
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

let rowSeq = 0;
const nextUid = () => `mr_${Date.now()}_${++rowSeq}`;

export const MealDescriptionSheet: React.FC<{
  catalog: CatalogRepository;
  initialText?: string;
  activeDate: string;
  today: string;
  onClose: () => void;
  onLogMeal: (payload: {
    name: string;
    description: string;
    time: string;
    totalWeightG: number;
    totals: NutrientTotals;
    ingredients: CompositeMealIngredient[];
    saveAsComposite: boolean;
  }) => Promise<void>;
}> = ({ catalog, initialText = '', activeDate, today, onClose, onLogMeal }) => {
  const [description, setDescription] = useState(initialText);
  const [mealName, setMealName] = useState('');
  const [time, setTime] = useState(nowDateAndTime().time);
  const [rows, setRows] = useState<ResolvedMealRow[]>([]);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [hasAnalyzed, setHasAnalyzed] = useState(false);
  const [saveAsComposite, setSaveAsComposite] = useState(false);
  const [saving, setSaving] = useState(false);
  const [manualEdited, setManualEdited] = useState(false);

  // Swap product or add custom ingredient mini-search
  const [swapUid, setSwapUid] = useState<string | null>(null);
  const [addingExtraSearch, setAddingExtraSearch] = useState(false);
  const [miniQuery, setMiniQuery] = useState('');
  const [miniHits, setMiniHits] = useState<{ id: string; n: string; b?: string; s: string[]; d: string; k: number }[]>([]);

  const didAutoAnalyzeRef = useRef(false);

  const attemptClose = () => {
    if (rows.length > 0 && !window.confirm('Masz nieskończony opis posiłku. Zamknąć bez zapisywania?')) {
      return;
    }
    onClose();
  };

  const analyzeText = useCallback(
    async (textToParse: string, askConfirmIfEdited = false) => {
      const trimmed = textToParse.trim();
      if (!trimmed) return;
      if (askConfirmIfEdited && manualEdited && rows.length > 0) {
        if (!window.confirm('Ponowne przeliczenie nadpisze Twoje ręczne poprawki składników. Kontynuować?')) {
          return;
        }
      }
      setAnalyzing(true);
      setUnmatched([]);
      try {
        const parsed = parsePolishMealDescription(trimmed);
        setMealName(parsed.mealName);
        const outcomes = await Promise.all(
          parsed.ingredients.map(async (item) => {
            let searchRes = await catalog.search(item.searchQuery, { limit: 6 });
            let matchedNote = item.autoAddedNote;

            // Fallback: if a multi-word phrase (e.g. "bułka ziarnista") misses exact, try the first core word
            if (searchRes.results.length === 0) {
              const coreWords = item.searchQuery.split(/\s+/).filter((w) => w.length >= 3);
              if (coreWords.length > 1) {
                const fallbackRes = await catalog.search(coreWords[0], { limit: 6 });
                if (fallbackRes.results.length > 0) {
                  searchRes = fallbackRes;
                  matchedNote = matchedNote ?? `Dopasowano zbliżony produkt dla „${item.rawFragment}”`;
                }
              }
            }

            const top =
              (!searchRes.storeHint && searchRes.results.find((r) => r.entry.d === '__staple__')) ||
              searchRes.results[0];
            if (top) {
              const full = await catalog.getProductById(top.entry.id, top.entry.d);
              if (full) {
                return {
                  row: {
                    uid: nextUid(),
                    rawFragment: item.rawFragment,
                    product: full.product,
                    grams: item.inferredGrams,
                    gramsStr: String(item.inferredGrams),
                    portionLabel: item.portionLabel,
                    autoAddedNote: matchedNote,
                  } as ResolvedMealRow,
                  miss: null as string | null,
                };
              }
            }
            return { row: null as ResolvedMealRow | null, miss: item.rawFragment };
          }),
        );

        const resolved: ResolvedMealRow[] = [];
        const misses: string[] = [];
        for (const o of outcomes) {
          if (o.row) resolved.push(o.row);
          else if (o.miss) misses.push(o.miss);
        }

        setRows(resolved);
        setUnmatched(misses);
        setHasAnalyzed(true);
        setManualEdited(false);
      } finally {
        setAnalyzing(false);
      }
    },
    [catalog, manualEdited, rows.length],
  );

  // Auto-analyze immediately if opened with a pre-filled description from the search bar
  useEffect(() => {
    if (!didAutoAnalyzeRef.current && initialText.trim().length >= 3) {
      didAutoAnalyzeRef.current = true;
      void analyzeText(initialText);
    }
  }, [initialText, analyzeText]);

  // Debounced mini-search for swapping or adding an ingredient from the 45k catalog
  useEffect(() => {
    if (!swapUid && !addingExtraSearch) {
      setMiniHits([]);
      return;
    }
    const q = miniQuery.trim();
    if (q.length < 2) {
      setMiniHits([]);
      return;
    }
    let cancel = false;
    const t = setTimeout(async () => {
      try {
        const res = await catalog.search(q, { limit: 8 });
        if (!cancel) {
          setMiniHits(
            res.results.map((r) => ({
              id: r.entry.id,
              n: r.entry.n,
              b: r.entry.b,
              s: r.entry.s,
              d: r.entry.d,
              k: r.entry.k,
            })),
          );
        }
      } catch {
        if (!cancel) setMiniHits([]);
      }
    }, 150);
    return () => {
      cancel = true;
      clearTimeout(t);
    };
  }, [miniQuery, swapUid, addingExtraSearch, catalog]);

  const handleQuickExtra = async (extra: (typeof QUICK_EXTRAS)[number]) => {
    const found = await catalog.getProductById(extra.id, '__staple__');
    if (!found) return;
    setManualEdited(true);
    setRows((prev) => {
      const existingIdx = prev.findIndex((r) => r.product.product_id === found.product.product_id);
      if (existingIdx >= 0) {
        return prev.map((r, i) => {
          if (i !== existingIdx) return r;
          const nextG = Math.round(r.grams + extra.grams);
          return { ...r, grams: nextG, gramsStr: String(nextG), portionLabel: `${nextG}g` };
        });
      }
      return [
        ...prev,
        {
          uid: nextUid(),
          rawFragment: found.product.name,
          product: found.product,
          grams: extra.grams,
          gramsStr: String(extra.grams),
          portionLabel: extra.chipLabel,
        },
      ];
    });
    if (!mealName.trim()) setMealName('Mój posiłek');
    setHasAnalyzed(true);
  };

  const handleSelectMiniHit = async (hit: { id: string; d: string }) => {
    const found = await catalog.getProductById(hit.id, hit.d);
    if (!found) return;
    setManualEdited(true);
    if (swapUid) {
      const defaultP = found.product.common_portions.find((p) => p.isDefault) ?? found.product.common_portions[0];
      const nextG = defaultP?.grams ?? found.product.package_weight_g ?? 100;
      setRows((prev) =>
        prev.map((r) =>
          r.uid === swapUid
            ? {
                ...r,
                product: found.product,
                grams: nextG,
                gramsStr: String(nextG),
                portionLabel: defaultP?.label,
              }
            : r,
        ),
      );
      setSwapUid(null);
      setMiniQuery('');
      setMiniHits([]);
      return;
    }
    if (addingExtraSearch) {
      const defaultP = found.product.common_portions.find((p) => p.isDefault) ?? found.product.common_portions[0];
      const defaultG = defaultP?.grams ?? found.product.package_weight_g ?? 100;
      setRows((prev) => [
        ...prev,
        {
          uid: nextUid(),
          rawFragment: found.product.name,
          product: found.product,
          grams: defaultG,
          gramsStr: String(defaultG),
          portionLabel: defaultP?.label,
        },
      ]);
      setUnmatched((prev) => prev.filter((u) => u.toLowerCase() !== miniQuery.trim().toLowerCase()));
      if (!mealName.trim()) setMealName('Mój posiłek');
      setHasAnalyzed(true);
      setAddingExtraSearch(false);
      setMiniQuery('');
      setMiniHits([]);
    }
  };

  const updateRowGrams = (uid: string, rawStr: string, label?: string) => {
    setManualEdited(true);
    setRows((prev) =>
      prev.map((r) => {
        if (r.uid !== uid) return r;
        const parsed = parseDec(rawStr, r.grams);
        return {
          ...r,
          gramsStr: rawStr,
          grams: Math.max(0, parsed),
          portionLabel: label,
        };
      }),
    );
  };

  const ingredientCalcs = useMemo(() => {
    return rows.map((r) => ({
      row: r,
      totals: scaleProduct(r.product, Math.max(0, r.grams)),
    }));
  }, [rows]);

  const combinedTotals = useMemo(
    () => sumTotals(ingredientCalcs.map((x) => x.totals)),
    [ingredientCalcs],
  );
  const totalWeightG = useMemo(
    () => Math.round(rows.reduce((acc, r) => acc + Math.max(0, r.grams), 0)),
    [rows],
  );

  const handleConfirm = async () => {
    if (!rows.length || totalWeightG <= 0 || saving) return;
    setSaving(true);
    try {
      const finalName = mealName.trim() || rows[0]?.product.name || 'Opisany posiłek';
      const finalDesc =
        description.trim() ||
        rows.map((r) => `${r.product.name} ${Math.round(r.grams)}g`).join(', ');
      const ingredients: CompositeMealIngredient[] = ingredientCalcs.map(({ row, totals }) => ({
        product_id: row.product.product_id,
        name: row.product.name,
        grams: Math.round(row.grams),
        totals,
      }));
      navigator.vibrate?.(10);
      await onLogMeal({
        name: finalName,
        description: finalDesc,
        time,
        totalWeightG,
        totals: combinedTotals,
        ingredients,
        saveAsComposite,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={attemptClose} data-testid="meal-description-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">Opisz swój posiłek</h2>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Wpisz naturalnie — rozbijemy na składniki z bazy i policzymy makro
            </div>
          </div>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={attemptClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="sheet-body" style={{ paddingBottom: 24 }}>
          {activeDate !== today && (
            <div className="date-warning-banner" data-testid="meal-non-today-banner">
              <span>Dodajesz posiłek do dnia: {formatShortDatePl(activeDate)}</span>
            </div>
          )}

          {/* Natural Polish Description Input */}
          <div className="field">
            <label htmlFor="meal-desc-input">Co dokładnie zjadłeś?</label>
            <textarea
              id="meal-desc-input"
              className="textarea"
              style={{ minHeight: 74 }}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="np. Kanapka z 2 plastrami szynki sopockiej kawałkiem masła i bułka poznańska"
              data-testid="meal-desc-input"
            />
            <button
              type="button"
              className={`btn ${hasAnalyzed ? 'btn-secondary' : 'btn-primary'} btn-sm`}
              style={{ width: '100%' }}
              disabled={analyzing || description.trim().length < 2}
              onClick={() => void analyzeText(description, true)}
              data-testid="btn-analyze-meal"
            >
              {analyzing ? 'Analizuję składniki...' : hasAnalyzed ? 'Przelicz opis ponownie' : 'Rozbij posiłek na składniki'}
            </button>
          </div>

          {/* 1-tap example prompts when empty */}
          {!hasAnalyzed && !rows.length && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="micro-section-title" style={{ marginTop: 0 }}>Przykłady (kliknij, aby sprawdzić)</div>
              {EXAMPLE_PROMPTS.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  className="stat-card"
                  style={{ textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)' }}
                  onClick={() => {
                    setDescription(ex);
                    void analyzeText(ex);
                  }}
                >
                  „{ex}”
                </button>
              ))}
            </div>
          )}

          {/* Meal title + time */}
          {(hasAnalyzed || rows.length > 0) && (
            <div className="grid-2">
              <div className="field">
                <label>Nazwa na osi czasu</label>
                <input
                  className="input"
                  value={mealName}
                  onChange={(e) => setMealName(e.target.value)}
                  placeholder="np. Kanapka"
                  data-testid="meal-name-input"
                />
              </div>
              <div className="field">
                <label>Godzina</label>
                <input
                  className="input"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </div>
            </div>
          )}

          {unmatched.length > 0 && (
            <div className="alert-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span>Nie dopasowano automatycznie — kliknij, aby wyszukać w bazie:</span>
              <div className="pill-wrap">
                {unmatched.map((u) => (
                  <button
                    key={u}
                    type="button"
                    className="chip-btn chip-xs"
                    style={{ background: 'var(--surface-2)', color: 'var(--text)' }}
                    onClick={() => {
                      setSwapUid(null);
                      setAddingExtraSearch(true);
                      setMiniQuery(u);
                    }}
                  >
                    + Szukaj „{u}”
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Resolved Ingredients List with 1-tap Portion Chips & Product Swap */}
          {rows.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="meal-ingredients-list">
              <div className="micro-section-title" style={{ margin: 0 }}>
                Składniki posiłku ({rows.length})
              </div>

              {ingredientCalcs.map(({ row, totals }) => {
                const isSwapping = swapUid === row.uid;
                return (
                  <div key={row.uid} className="ingredient-card" data-testid="meal-ingredient-row">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>
                          {row.product.name}
                        </div>
                        <div className="result-sub" style={{ marginTop: 2 }}>
                          <span style={{ color: 'var(--kcal)', fontWeight: 700 }}>{Math.round(totals.kcal)} kcal</span>
                          <span style={{ color: 'var(--protein)' }}>B {Math.round(totals.protein_g * 10) / 10}g</span>
                          <span style={{ color: 'var(--carbs)' }}>W {Math.round(totals.carbs_g * 10) / 10}g</span>
                          <span style={{ color: 'var(--fat)' }}>T {Math.round(totals.fat_g * 10) / 10}g</span>
                          {row.portionLabel && <span className="badge">{row.portionLabel}</span>}
                          {row.product.store_tags.map((s) => (
                            <span key={s} className="badge store">{s}</span>
                          ))}
                        </div>
                        {row.autoAddedNote && (
                          <div style={{ fontSize: 12, color: 'var(--carbs)', marginTop: 3 }}>
                            {row.autoAddedNote}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ minHeight: 36, padding: '0 10px', fontSize: 12 }}
                          onClick={() => {
                            setAddingExtraSearch(false);
                            setSwapUid(isSwapping ? null : row.uid);
                            setMiniQuery(isSwapping ? '' : row.product.name.split('(')[0].trim());
                          }}
                        >
                          {isSwapping ? 'Anuluj' : 'Zmień'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          style={{ minHeight: 36, padding: '0 11px' }}
                          aria-label="Usuń składnik"
                          onClick={() => {
                            setManualEdited(true);
                            setRows((prev) => prev.filter((x) => x.uid !== row.uid));
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    {/* Quick portion chips (all portions!) + exact gram input */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                      <div className="pill-wrap" style={{ flex: 1 }}>
                        {row.product.common_portions.map((pt) => (
                          <button
                            key={`${pt.label}-${pt.grams}`}
                            type="button"
                            className={`chip-btn chip-xs ${Math.abs(row.grams - pt.grams) < 1 ? 'active' : ''}`}
                            onClick={() => updateRowGrams(row.uid, String(pt.grams), pt.label)}
                          >
                            {pt.label}
                          </button>
                        ))}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <input
                          className="input"
                          style={{ width: 72, minHeight: 36, padding: '4px 8px', textAlign: 'right' }}
                          inputMode="decimal"
                          value={row.gramsStr}
                          onChange={(e) => updateRowGrams(row.uid, e.target.value)}
                          aria-label={`Waga dla ${row.product.name}`}
                        />
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>g</span>
                      </div>
                    </div>

                    {/* Inline Swap Product Search */}
                    {isSwapping && (
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                        <input
                          className="input"
                          style={{ minHeight: 38 }}
                          placeholder="Szukaj zamiennika z bazy (np. Szynka Lidl)..."
                          value={miniQuery}
                          onChange={(e) => setMiniQuery(e.target.value)}
                        />
                        <div style={{ maxHeight: 160, overflowY: 'auto', marginTop: 4 }}>
                          {miniHits.map((h) => (
                            <button
                              key={h.id}
                              type="button"
                              className="result-row"
                              style={{ minHeight: 42, padding: '6px 8px' }}
                              onClick={() => void handleSelectMiniHit(h)}
                            >
                              <div className="result-main">
                                <div style={{ fontSize: 13, fontWeight: 600 }}>{h.n}</div>
                                <div className="result-sub">
                                  {h.b && <span>{h.b}</span>}
                                  {h.s.map((st) => <span key={st} className="badge store">{st}</span>)}
                                </div>
                              </div>
                              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{Math.round(h.k)} kcal</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick 1-tap Add-ons (just like the butter/fat chips on the steak screen!) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="micro-section-title" style={{ margin: 0 }}>
              Szybkie dodatki (1-tap — masło, oliwa, sosy, dodatki)
            </div>
            <div className="pill-wrap" data-testid="quick-extras-bar">
              {QUICK_EXTRAS.map((ex) => (
                <button
                  key={`${ex.id}-${ex.grams}`}
                  type="button"
                  className="chip-btn chip-xs"
                  onClick={() => void handleQuickExtra(ex)}
                  data-testid={`quick-extra-${ex.id}-${ex.grams}`}
                >
                  {ex.label}
                </button>
              ))}
              <button
                type="button"
                className={`chip-btn chip-xs ${addingExtraSearch ? 'active' : ''}`}
                onClick={() => {
                  setSwapUid(null);
                  setAddingExtraSearch((v) => !v);
                  setMiniQuery('');
                }}
                data-testid="btn-add-extra-ingredient"
              >
                + Inny produkt z bazy...
              </button>
            </div>

            {addingExtraSearch && (
              <div className="stat-card" style={{ gap: 6 }}>
                <input
                  className="input"
                  style={{ minHeight: 40 }}
                  placeholder="Wpisz składnik z bazy 45 tys. produktów..."
                  value={miniQuery}
                  onChange={(e) => setMiniQuery(e.target.value)}
                />
                <div style={{ maxHeight: 170, overflowY: 'auto' }}>
                  {miniHits.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className="result-row"
                      style={{ minHeight: 42, padding: '6px 8px' }}
                      onClick={() => void handleSelectMiniHit(h)}
                    >
                      <div className="result-main">
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{h.n}</div>
                        <div className="result-sub">
                          {h.b && <span>{h.b}</span>}
                          {h.s.map((st) => <span key={st} className="badge store">{st}</span>)}
                        </div>
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{Math.round(h.k)} kcal</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Live Combined Meal Summary */}
          {rows.length > 0 && (
            <div className="breakdown-card" data-testid="meal-total-summary">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
                <span style={{ fontSize: 24, fontWeight: 700, letterSpacing: '-0.02em', color: 'var(--text)' }} data-testid="meal-total-kcal">
                  {Math.round(combinedTotals.kcal)} kcal
                </span>
                <span style={{ fontSize: 13, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                  <strong style={{ color: 'var(--protein)' }}>B {Math.round(combinedTotals.protein_g)}g</strong> ·{' '}
                  <strong style={{ color: 'var(--carbs)' }}>W {Math.round(combinedTotals.carbs_g)}g</strong> ·{' '}
                  <strong style={{ color: 'var(--fat)' }}>T {Math.round(combinedTotals.fat_g)}g</strong>
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Łączna waga: <strong>{totalWeightG}g</strong> · Błonnik {Math.round(combinedTotals.fiber_g)}g · Potas {Math.round(combinedTotals.micros.potassium_mg ?? 0)}mg
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-muted)' }}>
              <input
                type="checkbox"
                checked={saveAsComposite}
                onChange={(e) => setSaveAsComposite(e.target.checked)}
                style={{ width: 18, height: 18 }}
              />
              Zapisz też jako stały Posiłek złożony (1-tap w przyszłości)
            </label>
          )}
        </div>

        <div className="sheet-footer">
          <button
            type="button"
            className="btn btn-primary"
            disabled={rows.length ? totalWeightG <= 0 || saving : analyzing || description.trim().length < 2}
            onClick={() => {
              if (rows.length > 0) {
                void handleConfirm();
              } else {
                void analyzeText(description, false);
              }
            }}
            data-testid="btn-confirm-meal-desc"
          >
            {saving
              ? 'Zapisywanie...'
              : analyzing
                ? 'Analizuję składniki...'
                : rows.length
                  ? `Dodaj posiłek (${Math.round(combinedTotals.kcal)} kcal)`
                  : description.trim().length >= 2
                    ? 'Rozbij opis na składniki'
                    : 'Wpisz opis posiłku'}
          </button>
        </div>
      </div>
    </div>
  );
};
