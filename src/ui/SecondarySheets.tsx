/**
 * Secondary sheets — kept cleanly off the home screen so the main timeline stays uncluttered:
 *  - EntryEditSheet (edit time HH:mm, weight, duplicate, delete)
 *  - CustomProductSheet (add custom product saved to SharedCatalog + Drive)
 *  - CompositeMealSheet (build & log multi-ingredient meals)
 *  - TrendsSheet (7/30-day averages, RWS deficiency/excess alerts, recurring store products)
 *  - SettingsSheet (Google Drive GIS sign-in, runtime Client ID, sync/backup/JSON export,
 *                   IntegrationInbox import, daily targets, RAM/shard diagnostics)
 */
import React, { useEffect, useState } from 'react';
import type {
  AppSettings,
  CatalogProduct,
  ChronologicalLogEntry,
  CompositeMeal,
  CompositeMealIngredient,
  CookingCategory,
  UserProfile,
} from '../contracts/types';
import { POLISH_CHAINS } from '../contracts/types';
import { DONENESS_LABELS_PL, FAT_LABELS_PL, METHOD_LABELS_PL, scaleProduct, sumTotals } from '../engines/culinary/engine';
import { microUnit, type ConsumptionProfile } from '../engines/habits/habits';
import type { CatalogMemoryStats, CatalogRepository } from '../storage/catalogRepo';
import { generateUuid } from '../storage/diaryRepo';
import type { AuthState } from '../sync/gisAuth';
import type { SyncStatus } from '../sync/syncEngine';
import { CloseIcon, GoogleLogoIcon } from './Icons';

function parseFlexNum(s: string): number {
  const cleaned = s.replace(/[\s\u00A0]+/g, '').replace(',', '.');
  const m = cleaned.match(/\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : Number.NaN;
}

/* ------------------------------------------------------------------ */
/* 1. Entry Edit Sheet                                                 */
/* ------------------------------------------------------------------ */

export const EntryEditSheet: React.FC<{
  entry: ChronologicalLogEntry;
  onClose: () => void;
  onUpdate: (
    entryId: string,
    patch: {
      date: string;
      time: string;
      weightG: number;
      kcal: number;
      protein_g: number;
      carbs_g: number;
      fat_g: number;
      scaleFactor: number;
      weightChanged: boolean;
      note?: string;
    },
  ) => Promise<void> | void;
  onDuplicate: (entry: ChronologicalLogEntry) => void;
  onDelete: (entry: ChronologicalLogEntry) => void;
}> = ({ entry, onClose, onUpdate, onDuplicate, onDelete }) => {
  const [date, setDate] = useState(entry.date);
  const [time, setTime] = useState(entry.time);
  const [weightStr, setWeightStr] = useState(String(Math.round(entry.eaten_weight_g)));
  const [kcalStr, setKcalStr] = useState(String(Math.round(entry.totals.kcal)));
  const [pStr, setPStr] = useState(String(Math.round(entry.totals.protein_g * 10) / 10));
  const [cStr, setCStr] = useState(String(Math.round(entry.totals.carbs_g * 10) / 10));
  const [fStr, setFStr] = useState(String(Math.round(entry.totals.fat_g * 10) / 10));
  const [note, setNote] = useState(entry.note ?? '');
  const [saving, setSaving] = useState(false);
  const weightDirtyRef = React.useRef(false);

  const parseDec = (s: string, fallback: number) => {
    const v = parseFlexNum(s);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };

  const handleWeightChange = (val: string) => {
    weightDirtyRef.current = true;
    setWeightStr(val);
    const newW = parseFlexNum(val);
    if (Number.isFinite(newW) && newW > 0 && entry.eaten_weight_g > 0) {
      const f = newW / entry.eaten_weight_g;
      setKcalStr(String(Math.round(entry.totals.kcal * f)));
      setPStr(String(Math.round(entry.totals.protein_g * f * 10) / 10));
      setCStr(String(Math.round(entry.totals.carbs_g * f * 10) / 10));
      setFStr(String(Math.round(entry.totals.fat_g * f * 10) / 10));
    }
  };

  const nudgeWeight = (delta: number) => {
    const cur = parseFlexNum(weightStr);
    const base = Number.isFinite(cur) && cur > 0 ? cur : entry.eaten_weight_g;
    const next = Math.max(1, Math.round(base + delta));
    handleWeightChange(String(next));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const weightChanged = weightDirtyRef.current;
      const newW = weightChanged ? Math.max(1, parseDec(weightStr, entry.eaten_weight_g)) : entry.eaten_weight_g;
      const scaleFactor = weightChanged && entry.eaten_weight_g > 0 ? newW / entry.eaten_weight_g : 1;
      await onUpdate(entry.entry_id, {
        date: date || entry.date,
        time,
        weightG: newW,
        kcal: parseDec(kcalStr, entry.totals.kcal),
        protein_g: parseDec(pStr, entry.totals.protein_g),
        carbs_g: parseDec(cStr, entry.totals.carbs_g),
        fat_g: parseDec(fStr, entry.totals.fat_g),
        scaleFactor,
        weightChanged,
        note: note.trim() || undefined,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="entry-edit-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">{entry.name}</h2>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="sheet-body">
          <div className="grid-2">
            <div className="field">
              <label>Data</label>
              <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} data-testid="edit-entry-date" />
            </div>
            <div className="field">
              <label>Godzina</label>
              <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} data-testid="edit-entry-time" />
            </div>
          </div>

          <div className="field">
            <label>Waga na talerzu (g)</label>
            <input className="input" inputMode="decimal" value={weightStr} onChange={(e) => handleWeightChange(e.target.value)} data-testid="edit-entry-weight" />
            <div className="stepper-row">
              {[-50, -10, 10, 50].map((d) => (
                <button key={d} type="button" className="stepper-btn" onClick={() => nudgeWeight(d)}>
                  {d > 0 ? `+${d}g` : `${d}g`}
                </button>
              ))}
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Kalorie (kcal)</label>
              <input className="input" inputMode="decimal" value={kcalStr} onChange={(e) => setKcalStr(e.target.value)} data-testid="edit-entry-kcal" />
            </div>
            <div className="field">
              <label>Białko (g)</label>
              <input className="input" inputMode="decimal" value={pStr} onChange={(e) => setPStr(e.target.value)} data-testid="edit-entry-protein" />
            </div>
            <div className="field">
              <label>Węglowodany (g)</label>
              <input className="input" inputMode="decimal" value={cStr} onChange={(e) => setCStr(e.target.value)} data-testid="edit-entry-carbs" />
            </div>
            <div className="field">
              <label>Tłuszcze (g)</label>
              <input className="input" inputMode="decimal" value={fStr} onChange={(e) => setFStr(e.target.value)} data-testid="edit-entry-fat" />
            </div>
          </div>

          <div className="field">
            <label>Opis dania / notatka</label>
            <input
              className="input"
              placeholder="Opisz swoje danie lub dodatki..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              data-testid="edit-entry-note"
            />
          </div>

          <div className="grid-2">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                onDuplicate(entry);
                onClose();
              }}
              data-testid="btn-duplicate-entry"
            >
              Duplikuj na teraz
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                onDelete(entry);
                onClose();
              }}
              data-testid="btn-delete-entry"
            >
              Usuń wpis
            </button>
          </div>
        </div>
        <div className="sheet-footer">
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void handleSave()} data-testid="btn-save-entry">
            {saving ? 'Zapisywanie...' : 'Zapisz zmiany'}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 2. Custom Dish / Product Sheet                                      */
/* ------------------------------------------------------------------ */

export const CustomProductSheet: React.FC<{
  catalog?: CatalogRepository;
  initialEan?: string;
  initialName?: string;
  onClose: () => void;
  onCustomProductsChanged?: () => Promise<void> | void;
  onSave: (payload: {
    product: CatalogProduct;
    saveToCatalog: boolean;
    directLogGrams?: number;
    directTotals?: ChronologicalLogEntry['totals'];
    note?: string;
  }) => Promise<void>;
}> = ({ catalog, initialEan = '', initialName = '', onClose, onCustomProductsChanged, onSave }) => {
  const [entryMode, setEntryMode] = useState<'dish' | 'per100g'>(initialEan ? 'per100g' : 'dish');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState('');
  const [brand, setBrand] = useState('');
  const [ean, setEan] = useState(initialEan);
  const [store, setStore] = useState('');
  const [pkgWeight, setPkgWeight] = useState(initialEan ? '' : '300');
  const [kcal, setKcal] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fiber, setFiber] = useState('0');
  const [fat, setFat] = useState('');
  const [salt, setSalt] = useState('0');
  const [cookCat, setCookCat] = useState<CookingCategory>('non_cookable');
  const [saveToCatalog, setSaveToCatalog] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [myProducts, setMyProducts] = useState<CatalogProduct[]>([]);

  useEffect(() => {
    if (!catalog) return;
    void catalog.getCustomProducts(false).then(setMyProducts).catch(() => {});
  }, [catalog]);

  const loadForEdit = (p: CatalogProduct) => {
    setEditingId(p.product_id);
    setEntryMode('per100g');
    setName(p.name);
    setBrand(p.brand ?? '');
    setEan(p.ean ?? '');
    setStore(p.store ?? '');
    setPkgWeight(p.package_weight_g ? String(p.package_weight_g) : '');
    setKcal(String(p.per_100g.kcal));
    setProtein(String(p.per_100g.protein_g));
    setCarbs(String(p.per_100g.carbs_g));
    setFiber(String(p.per_100g.fiber_g));
    setFat(String(p.per_100g.fat_g));
    setSalt(String(p.per_100g.salt_g));
    setCookCat(p.cooking_category as CookingCategory);
    setSaveToCatalog(true);
    setError(null);
  };

  const handleDeleteCustom = async (pid: string) => {
    if (!catalog) return;
    if (!window.confirm('Usunąć ten własny produkt z bazy?')) return;
    await catalog.deleteCustomProduct(pid);
    setMyProducts((prev) => prev.filter((p) => p.product_id !== pid));
    if (editingId === pid) setEditingId(null);
    await onCustomProductsChanged?.();
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      setError('Podaj nazwę dania lub produktu.');
      return;
    }
    const cleanEan = ean.replace(/[\s-]+/g, '').trim();
    if (cleanEan && !/^\d{8,14}$/.test(cleanEan)) {
      setError('Kod EAN powinien zawierać od 8 do 14 cyfr.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const rawP = Math.max(0, parseFlexNum(protein) || 0);
      const rawC = Math.max(0, parseFlexNum(carbs) || 0);
      const rawF = Math.max(0, parseFlexNum(fat) || 0);
      const rawFib = Math.max(0, parseFlexNum(fiber) || 0);
      const rawSlt = Math.max(0, parseFlexNum(salt) || 0);
      const parsedK = parseFlexNum(kcal);
      const rawK = Number.isFinite(parsedK) && parsedK >= 0 ? parsedK : Math.round(4 * rawP + 4 * rawC + 9 * rawF);
      const portionG = Math.max(1, parseFlexNum(pkgWeight) || 100);

      const factor = entryMode === 'dish' ? 100 / portionG : 1;
      const p = Math.round(rawP * factor * 100) / 100;
      const c = Math.round(rawC * factor * 100) / 100;
      const f = Math.round(rawF * factor * 100) / 100;
      const fib = Math.round(rawFib * factor * 100) / 100;
      const slt = Math.round(rawSlt * factor * 100) / 100;
      const k = Math.round(rawK * factor * 10) / 10;

      const pid = editingId ?? `custom_${generateUuid().slice(0, 12)}`;
      const product: CatalogProduct = {
        product_id: pid,
        id: pid,
        ean: cleanEan || null,
        name: name.trim(),
        brand: brand.trim() || null,
        store: store || null,
        store_tags: store ? [store] : [],
        category: 'custom',
        cooking_category: entryMode === 'dish' ? 'non_cookable' : cookCat,
        package_weight_g: entryMode === 'dish' ? portionG : (parseFloat(pkgWeight.replace(',', '.')) || null),
        last_known_price_pln: null,
        per_100g: {
          kcal: k,
          protein_g: p,
          carbs_g: c,
          sugars_g: 0,
          fiber_g: fib,
          fat_g: f,
          saturated_fat_g: 0,
          salt_g: slt,
        },
        micronutrients: {
          sodium_mg: Math.round((slt / 2.5) * 1000),
        },
        micros_source: 'label',
        common_portions:
          entryMode === 'dish'
            ? [{ label: `1 porcja (${portionG}g)`, grams: portionG, unit: 'g', isDefault: true }]
            : parseFloat(pkgWeight.replace(',', '.'))
              ? [{ label: `1 opakowanie (${portionG}g)`, grams: portionG, unit: 'g', isDefault: true }]
              : [{ label: '100g', grams: 100, unit: 'g', isDefault: true }],
        source: 'custom',
        is_raw_cookable: entryMode === 'per100g' && cookCat !== 'non_cookable',
        default_unit: 'g',
      };
      await onSave({
        product,
        saveToCatalog,
        directLogGrams: entryMode === 'dish' ? portionG : undefined,
        directTotals:
          entryMode === 'dish'
            ? {
                kcal: Math.round(rawK * 10) / 10,
                protein_g: Math.round(rawP * 10) / 10,
                carbs_g: Math.round(rawC * 10) / 10,
                sugars_g: 0,
                fiber_g: Math.round(rawFib * 10) / 10,
                fat_g: Math.round(rawF * 10) / 10,
                saturated_fat_g: 0,
                salt_g: Math.round(rawSlt * 100) / 100,
                micros: { sodium_mg: Math.round((rawSlt / 2.5) * 1000) },
              }
            : undefined,
        note: description.trim() || undefined,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="custom-product-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">{editingId ? 'Edytuj własny produkt' : 'Własne danie lub produkt'}</h2>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <form id="custom-product-form" onSubmit={(e) => void handleSubmit(e)} className="sheet-body">
          {error && <div className="alert-box danger">{error}</div>}

          <div className="segmented" role="group" aria-label="Sposób podania wartości">
            <button
              type="button"
              className={entryMode === 'dish' ? 'active' : ''}
              onClick={() => {
                setEditingId(null);
                setEntryMode('dish');
              }}
              data-testid="custom-mode-dish"
            >
              Całe danie / porcja
            </button>
            <button
              type="button"
              className={entryMode === 'per100g' ? 'active' : ''}
              onClick={() => setEntryMode('per100g')}
              data-testid="custom-mode-100g"
            >
              Produkt (na 100g)
            </button>
          </div>

          <div className="field">
            <label>{entryMode === 'dish' ? 'Nazwa dania / posiłku *' : 'Nazwa produktu *'}</label>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={entryMode === 'dish' ? 'np. Jajecznica na maśle ze szczypiorkiem' : 'np. Serek wiejski z lokalnej mleczarni'}
              data-testid="custom-name"
            />
          </div>

          <div className="field">
            <label>Opis dania / składniki (opcjonalnie)</label>
            <textarea
              className="textarea"
              style={{ minHeight: 68 }}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Opisz własnymi słowami, co dokładnie było w daniu (np. 3 jajka, łyżeczka masła, 2 kromki chleba...)"
              data-testid="custom-description"
            />
          </div>

          <div className="grid-2">
            <div className="field">
              <label>{entryMode === 'dish' ? 'Waga całej porcji (g)' : 'Waga opakowania (g)'}</label>
              <input className="input" inputMode="decimal" value={pkgWeight} onChange={(e) => setPkgWeight(e.target.value)} placeholder="np. 300" data-testid="custom-weight" />
            </div>
            <div className="field">
              <label>{entryMode === 'dish' ? 'Kalorie (całe danie)' : 'Kalorie (kcal / 100g)'}</label>
              <input className="input" inputMode="decimal" value={kcal} onChange={(e) => setKcal(e.target.value)} placeholder="auto z makro" data-testid="custom-kcal" />
            </div>
          </div>

          <div className="grid-3">
            <div className="field">
              <label>Białko (g)</label>
              <input className="input" inputMode="decimal" value={protein} onChange={(e) => setProtein(e.target.value)} placeholder="0" data-testid="custom-protein" />
            </div>
            <div className="field">
              <label>Węgle (g)</label>
              <input className="input" inputMode="decimal" value={carbs} onChange={(e) => setCarbs(e.target.value)} placeholder="0" data-testid="custom-carbs" />
            </div>
            <div className="field">
              <label>Tłuszcze (g)</label>
              <input className="input" inputMode="decimal" value={fat} onChange={(e) => setFat(e.target.value)} placeholder="0" data-testid="custom-fat" />
            </div>
          </div>

          {entryMode === 'per100g' && (
            <>
              <div className="grid-2">
                <div className="field">
                  <label>Marka</label>
                  <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
                </div>
                <div className="field">
                  <label>Kod EAN</label>
                  <input className="input" inputMode="numeric" value={ean} onChange={(e) => setEan(e.target.value)} />
                </div>
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>Sklep</label>
                  <select className="select" value={store} onChange={(e) => setStore(e.target.value)}>
                    <option value="">Dowolny / brak</option>
                    {POLISH_CHAINS.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>Błonnik / Sól (g)</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input className="input" inputMode="decimal" value={fiber} onChange={(e) => setFiber(e.target.value)} placeholder="Bł." />
                    <input className="input" inputMode="decimal" value={salt} onChange={(e) => setSalt(e.target.value)} placeholder="Sól" />
                  </div>
                </div>
              </div>
              <div className="field">
                <label>Kategoria obróbki termicznej</label>
                <select className="select" value={cookCat} onChange={(e) => setCookCat(e.target.value as CookingCategory)}>
                  <option value="non_cookable">Gotowy do spożycia (bez przeliczania obróbki)</option>
                  <option value="beef_steak">Wołowina / stek</option>
                  <option value="poultry_breast">Pierś z kurczaka</option>
                  <option value="poultry_thigh_quarter">Udo / ćwiartka z kurczaka</option>
                  <option value="pork_loin">Schab wieprzowy</option>
                  <option value="fish_lean">Ryba chuda</option>
                  <option value="fish_fatty">Ryba tłusta</option>
                  <option value="potato">Ziemniaki</option>
                  <option value="rice_white">Ryż biały</option>
                  <option value="pasta">Makaron</option>
                  <option value="groats_buckwheat">Kasza gryczana</option>
                  <option value="veg_firm">Warzywa</option>
                </select>
              </div>
            </>
          )}

          {(() => {
            const pVal = Math.max(0, parseFlexNum(protein) || 0);
            const cVal = Math.max(0, parseFlexNum(carbs) || 0);
            const fVal = Math.max(0, parseFlexNum(fat) || 0);
            const kParsed = parseFlexNum(kcal);
            const kVal = Number.isFinite(kParsed) && kParsed >= 0 ? kParsed : Math.round(4 * pVal + 4 * cVal + 9 * fVal);
            return (
              <div className="stat-card" style={{ fontSize: 13 }} data-testid="custom-live-preview">
                <strong>
                  Zapisze się: {Math.round(kVal)} kcal {entryMode === 'per100g' ? '/ 100g' : `(${Math.max(1, parseFlexNum(pkgWeight) || 100)}g)`}
                </strong>
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  B {pVal}g · W {cVal}g · T {fVal}g
                </span>
              </div>
            );
          })()}

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-muted)' }}>
            <input
              type="checkbox"
              checked={saveToCatalog}
              onChange={(e) => setSaveToCatalog(e.target.checked)}
              style={{ width: 18, height: 18 }}
            />
            Zapisz w mojej bazie do ponownego użycia
          </label>

          {myProducts.length > 0 && (
            <div className="stat-card" style={{ gap: 8 }} data-testid="my-custom-products">
              <strong style={{ fontSize: 13 }}>Moje produkty ({myProducts.length})</strong>
              {myProducts.map((mp) => (
                <div key={mp.product_id} className="custom-product-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mp.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {Math.round(mp.per_100g.kcal)} kcal/100g{mp.ean ? ` · ${mp.ean}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    <button type="button" className="btn btn-secondary btn-sm" style={{ minHeight: 34, padding: '0 9px', fontSize: 12 }} onClick={() => loadForEdit(mp)}>
                      Edytuj
                    </button>
                    <button type="button" className="btn btn-danger btn-sm" style={{ minHeight: 34, padding: '0 9px' }} onClick={() => void handleDeleteCustom(mp.product_id)}>
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </form>
        <div className="sheet-footer">
          <button
            type="submit"
            form="custom-product-form"
            className="btn btn-primary"
            disabled={saving}
            data-testid="btn-save-custom"
          >
            {saving
              ? 'Zapisywanie...'
              : editingId
                ? 'Zaktualizuj produkt'
                : entryMode === 'dish'
                  ? 'Dodaj danie na oś czasu'
                  : 'Zapisz produkt i wybierz porcję'}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 3. Composite Meal Sheet                                             */
/* ------------------------------------------------------------------ */

export const CompositeMealSheet: React.FC<{
  catalog: CatalogRepository;
  meals: CompositeMeal[];
  onClose: () => void;
  onSaveMeal: (meal: Omit<CompositeMeal, 'meal_id' | 'schemaVersion' | 'createdAtMs' | 'updatedAtMs'> & { meal_id?: string }) => Promise<void>;
  onLogMeal: (meal: CompositeMeal) => Promise<void>;
  onDeleteMeal: (mealId: string) => Promise<void>;
}> = ({ catalog, meals, onClose, onSaveMeal, onLogMeal, onDeleteMeal }) => {
  const [editingMealId, setEditingMealId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ id: string; n: string; d: string; k: number }[]>([]);
  const [ingredients, setIngredients] = useState<Array<CompositeMealIngredient & { gramsStr?: string }>>([]);

  useEffect(() => {
    let cancel = false;
    if (query.trim().length < 2) {
      setHits([]);
      return;
    }
    const t = setTimeout(async () => {
      const res = await catalog.search(query, { limit: 6 });
      if (!cancel) setHits(res.results.map((r) => ({ id: r.entry.id, n: r.entry.n, d: r.entry.d, k: r.entry.k })));
    }, 150);
    return () => {
      cancel = true;
      clearTimeout(t);
    };
  }, [query, catalog]);

  const addIng = async (hit: { id: string; n: string; d: string }) => {
    const found = await catalog.getProductById(hit.id, hit.d);
    if (!found) return;
    const grams = found.product.common_portions[0]?.grams ?? 100;
    const totals = scaleProduct(found.product, grams);
    setIngredients((prev) => [...prev, { product_id: found.product.product_id, name: found.product.name, grams, gramsStr: String(grams), totals }]);
    setQuery('');
    setHits([]);
  };

  const updateIngGrams = async (idx: number, rawStr: string) => {
    const cur = ingredients[idx];
    setIngredients((prev) => prev.map((it, i) => (i === idx ? { ...it, gramsStr: rawStr } : it)));
    const parsed = parseFlexNum(rawStr);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const found = await catalog.getProductById(cur.product_id);
    if (!found) return;
    const totals = scaleProduct(found.product, parsed);
    setIngredients((prev) => prev.map((it, i) => (i === idx ? { ...it, grams: parsed, totals } : it)));
  };

  const startEdit = (m: CompositeMeal) => {
    setEditingMealId(m.meal_id);
    setName(m.name);
    setIngredients(m.ingredients.map((ing) => ({ ...ing, gramsStr: String(ing.grams) })));
  };

  const totalTotals = sumTotals(ingredients.map((i) => i.totals));
  const totalWeight = ingredients.reduce((s, i) => s + i.grams, 0);

  const handleSave = async () => {
    if (!name.trim() || !ingredients.length) return;
    await onSaveMeal({
      meal_id: editingMealId ?? undefined,
      name: name.trim(),
      ingredients: ingredients.map(({ gramsStr: _gs, ...rest }) => {
        void _gs;
        return rest;
      }),
      total_weight_g: Math.round(totalWeight),
      totals: totalTotals,
    });
    setEditingMealId(null);
    setName('');
    setIngredients([]);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="composite-meal-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <h2 className="sheet-title">Posiłki złożone</h2>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="sheet-body">
          {meals.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="micro-section-title" style={{ marginTop: 0 }}>Zapisane posiłki (1-tap)</div>
              {meals.map((m) => (
                <div key={m.meal_id} className="stat-card" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ fontSize: 14 }}>{m.name}</strong>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {Math.round(m.totals.kcal)} kcal · B{Math.round(m.totals.protein_g)} W{Math.round(m.totals.carbs_g)} T{Math.round(m.totals.fat_g)} · {m.total_weight_g}g
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ minHeight: 36, padding: '0 10px' }}
                      onClick={async () => {
                        await onLogMeal(m);
                        onClose();
                      }}
                    >
                      Dodaj
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ minHeight: 36, padding: '0 9px', fontSize: 12 }}
                      onClick={() => startEdit(m)}
                    >
                      Edytuj
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      style={{ minHeight: 36, padding: '0 10px' }}
                      onClick={() => {
                        if (window.confirm(`Usunąć posiłek złożony „${m.name}”?`)) {
                          void onDeleteMeal(m.meal_id);
                        }
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="micro-section-title" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>{editingMealId ? 'Edytuj posiłek złożony' : 'Utwórz nowy posiłek złożony'}</span>
            {editingMealId && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ minHeight: 28, padding: '0 8px', fontSize: 11 }}
                onClick={() => {
                  setEditingMealId(null);
                  setName('');
                  setIngredients([]);
                }}
              >
                Anuluj edycję
              </button>
            )}
          </div>
          <div className="field">
            <label>Nazwa posiłku</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="np. Moja owsianka białkowa" />
          </div>
          <div className="field">
            <label>Dodaj składnik z bazy</label>
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Szukaj składnika..." />
            {hits.map((h) => (
              <button key={h.id} type="button" className="result-row" onClick={() => void addIng(h)}>
                <span className="result-name">{h.n}</span>
                <span className="result-kcal">{Math.round(h.k)} kcal</span>
              </button>
            ))}
          </div>

          {ingredients.map((ing, idx) => (
            <div key={`${ing.product_id}-${idx}`} className="stat-card" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{ing.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{Math.round(ing.totals.kcal)} kcal</div>
              </div>
              <input
                className="input"
                style={{ width: 84, minHeight: 38, textAlign: 'right' }}
                inputMode="decimal"
                value={ing.gramsStr ?? String(ing.grams)}
                onChange={(e) => void updateIngGrams(idx, e.target.value)}
              />
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => setIngredients((prev) => prev.filter((_, i) => i !== idx))}
              >
                ×
              </button>
            </div>
          ))}

          {ingredients.length > 0 && (
            <div className="stat-card">
              <strong>Suma: {Math.round(totalTotals.kcal)} kcal ({Math.round(totalWeight)}g)</strong>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                B {totalTotals.protein_g}g · W {totalTotals.carbs_g}g · T {totalTotals.fat_g}g
              </span>
            </div>
          )}

          <button type="button" className="btn btn-primary" disabled={!name.trim() || !ingredients.length} onClick={() => void handleSave()}>
            {editingMealId ? 'Zapisz zmiany w posiłku' : 'Zapisz posiłek'}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* 4. Trends & Habits Profile Sheet (7 / 30 days)                      */
/* ------------------------------------------------------------------ */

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
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>ŚREDNIA 7 DNI ({profile.days7.completeDays} pełnych dni)</span>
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
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>ŚREDNIA 30 DNI ({profile.days30.completeDays} pełnych dni)</span>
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
                {storeEntries.map(([store, count]) => (
                  <span key={store} className="badge store">
                    {store} · {count}×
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

/* ------------------------------------------------------------------ */
/* 5. Settings, Google Drive GIS & Diagnostics Sheet                   */
/* ------------------------------------------------------------------ */

export const SettingsSheet: React.FC<{
  authState: AuthState;
  syncStatus: SyncStatus;
  settings: AppSettings;
  userProfile: UserProfile;
  catalog: CatalogRepository;
  onClose: () => void;
  onSaveClientId: (clientId: string) => Promise<void>;
  onGoogleSignIn: () => void;
  onGoogleSignOut: () => void;
  onSyncNow: () => Promise<void>;
  onCreateBackup: () => Promise<void>;
  onExportJson: () => Promise<void>;
  onImportBackupJson: (jsonText: string, mode: 'merge' | 'replace') => Promise<{ entries: number; customProducts: number; overrides: number; compositeMeals: number }>;
  onImportInboxJson: (jsonText: string) => Promise<{ imported: number; resolvedCount: number }>;
  onSaveTargets: (targets: UserProfile['targets']) => Promise<void>;
}> = ({
  authState,
  syncStatus,
  settings,
  userProfile,
  catalog,
  onClose,
  onSaveClientId,
  onGoogleSignIn,
  onGoogleSignOut,
  onSyncNow,
  onCreateBackup,
  onExportJson,
  onImportBackupJson,
  onImportInboxJson,
  onSaveTargets,
}) => {
  const [clientId, setClientId] = useState(settings.googleClientId || authState.clientId || '');
  const [clientIdSaved, setClientIdSaved] = useState(false);
  const [targetStrs, setTargetStrs] = useState(() => ({
    kcal: String(userProfile.targets.kcal),
    protein_g: String(userProfile.targets.protein_g),
    carbs_g: String(userProfile.targets.carbs_g),
    fat_g: String(userProfile.targets.fat_g),
    fiber_g: String(userProfile.targets.fiber_g),
    water_ml: String(userProfile.targets.water_ml),
    caffeine_max_mg: String(userProfile.targets.caffeine_max_mg),
    sodium_max_mg: String(userProfile.targets.sodium_max_mg),
  }));
  const [targetsSaved, setTargetsSaved] = useState(false);
  const targetsDirtyRef = React.useRef(false);
  const [backupMsg, setBackupMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const backupFileRef = React.useRef<HTMLInputElement | null>(null);
  const [inboxJson, setInboxJson] = useState('');
  const [inboxMsg, setInboxMsg] = useState<string | null>(null);
  const [memStats, setMemStats] = useState<CatalogMemoryStats | null>(null);
  const [manifestTotal, setManifestTotal] = useState<number | null>(null);

  useEffect(() => {
    const incoming = settings.googleClientId || authState.clientId || '';
    if (incoming && !clientId) setClientId(incoming);
  }, [settings.googleClientId, authState.clientId, clientId]);

  useEffect(() => {
    if (targetsDirtyRef.current) return;
    setTargetStrs({
      kcal: String(userProfile.targets.kcal),
      protein_g: String(userProfile.targets.protein_g),
      carbs_g: String(userProfile.targets.carbs_g),
      fat_g: String(userProfile.targets.fat_g),
      fiber_g: String(userProfile.targets.fiber_g),
      water_ml: String(userProfile.targets.water_ml),
      caffeine_max_mg: String(userProfile.targets.caffeine_max_mg),
      sodium_max_mg: String(userProfile.targets.sodium_max_mg),
    });
  }, [userProfile.updatedAtMs, userProfile.targets]);

  useEffect(() => {
    void catalog.getMemoryStats().then(setMemStats);
    void catalog.getManifest().then((m) => setManifestTotal(m.totalProducts)).catch(() => {});
  }, [catalog]);

  const buildParsedTargets = (src = targetStrs): UserProfile['targets'] => {
    const numPos = (s: string, fallback: number) => {
      const cleaned = s.replace(/[^\d]/g, '');
      if (!cleaned) return fallback;
      const v = parseInt(cleaned, 10);
      return Number.isFinite(v) && v > 0 ? v : fallback;
    };
    const numZeroOk = (s: string, fallback: number) => {
      const cleaned = s.replace(/[^\d]/g, '');
      if (!cleaned) return fallback;
      const v = parseInt(cleaned, 10);
      return Number.isFinite(v) && v >= 0 ? v : fallback;
    };
    return {
      ...userProfile.targets,
      kcal: numPos(src.kcal, userProfile.targets.kcal),
      protein_g: numZeroOk(src.protein_g, userProfile.targets.protein_g),
      carbs_g: numZeroOk(src.carbs_g, userProfile.targets.carbs_g),
      fat_g: numZeroOk(src.fat_g, userProfile.targets.fat_g),
      fiber_g: numZeroOk(src.fiber_g, userProfile.targets.fiber_g),
      water_ml: numZeroOk(src.water_ml, userProfile.targets.water_ml),
      caffeine_max_mg: numZeroOk(src.caffeine_max_mg, userProfile.targets.caffeine_max_mg),
      sodium_max_mg: numZeroOk(src.sodium_max_mg, userProfile.targets.sodium_max_mg),
    };
  };

  const commitTargets = async () => {
    const parsed = buildParsedTargets(targetStrs);
    targetsDirtyRef.current = false;
    await onSaveTargets(parsed);
    setTargetsSaved(true);
    setTimeout(() => setTargetsSaved(false), 2500);
  };

  const handleDriveBackup = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      await onCreateBackup();
      setBackupMsg({ kind: 'ok', text: 'Kopia zapasowa została zapisana na Google Drive.' });
    } catch (err) {
      setBackupMsg({ kind: 'err', text: `Nie udało się utworzyć kopii: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const text = await file.text();
      const res = await onImportBackupJson(text, 'merge');
      setBackupMsg({
        kind: 'ok',
        text: `Przywrócono (scalono): ${res.entries} wpisów, ${res.customProducts} własnych produktów, ${res.overrides} poprawek, ${res.compositeMeals} posiłków.`,
      });
    } catch (err) {
      setBackupMsg({ kind: 'err', text: `Błąd importu: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleForceAppUpdate = async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update()));
      }
    } finally {
      window.location.reload();
    }
  };

  const persistClientId = async (val: string) => {
    await onSaveClientId(val);
    setClientIdSaved(true);
    setTimeout(() => setClientIdSaved(false), 2500);
  };

  const handleImportInbox = async () => {
    setInboxMsg(null);
    try {
      const res = await onImportInboxJson(inboxJson);
      setInboxMsg(`Zaimportowano ${res.imported} pozycji (dopasowano ${res.resolvedCount} do katalogu).`);
      setInboxJson('');
    } catch (err) {
      setInboxMsg(`Błąd JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const authStatusPl: Record<AuthState['status'], string> = {
    unconfigured: 'Brak konfiguracji',
    signed_out: 'Rozłączono',
    authenticating: 'Łączenie...',
    signed_in: 'Połączono',
    expired: 'Wymaga odświeżenia',
    error: 'Błąd połączenia',
  };

  return (
    <div className="sheet-backdrop" onClick={onClose} data-testid="settings-sheet">
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 className="sheet-title">Ustawienia</h2>
            <span className="badge" data-testid="app-version-badge">v8</span>
          </div>
          <button type="button" className="icon-btn icon-btn-sheet" aria-label="Zamknij" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="sheet-body">
          {/* 1. Google Drive Sync section (clean user-facing copy, Polish status) */}
          <div className="stat-card" style={{ gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Google Drive</strong>
              <span
                className="badge"
                style={authState.status === 'signed_in' ? { background: 'var(--soft-ok-bg)', color: 'var(--soft-ok-text)' } : undefined}
              >
                {authStatusPl[authState.status]}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
              Wszystkie wpisy zapisują się lokalnie na telefonie i automatycznie synchronizują z Twoim Dyskiem Google.
            </p>

            {authState.errorMessage && <div className="alert-box danger">{authState.errorMessage}</div>}
            {syncStatus.lastError && <div className="alert-box danger">{syncStatus.lastError}</div>}
            {backupMsg && <div className={`alert-box ${backupMsg.kind === 'err' ? 'danger' : 'success'}`}>{backupMsg.text}</div>}

            {authState.status !== 'signed_in' ? (
              <button
                type="button"
                className="gsi-material-button"
                onClick={() => {
                  if (clientId.trim() && clientId.trim() !== authState.clientId) {
                    void onSaveClientId(clientId);
                  }
                  onGoogleSignIn();
                }}
                data-testid="btn-google-signin"
              >
                <GoogleLogoIcon />
                Połącz z Google Drive
              </button>
            ) : (
              <div className="grid-2">
                <button type="button" className="btn btn-primary btn-sm" style={{ width: '100%' }} onClick={() => void onSyncNow()} data-testid="btn-sync-now">
                  Synchronizuj teraz
                </button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ width: '100%' }} onClick={onGoogleSignOut}>
                  Wyloguj
                </button>
              </div>
            )}

            <div className="field" style={{ marginTop: 2 }}>
              <label htmlFor="google-client-id">Identyfikator klienta Google (Client ID)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="google-client-id"
                  className="input"
                  placeholder="xxxxx.apps.googleusercontent.com"
                  value={clientId}
                  onChange={(e) => {
                    setClientId(e.target.value);
                    setClientIdSaved(false);
                  }}
                  onBlur={() => {
                    if (clientId.trim() && clientId.trim() !== authState.clientId) {
                      void persistClientId(clientId);
                    }
                  }}
                  data-testid="input-client-id"
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void persistClientId(clientId)}
                  data-testid="btn-save-client-id"
                >
                  {clientIdSaved ? 'Zapisano ✓' : 'Zapisz'}
                </button>
              </div>
            </div>

            <div className="grid-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ width: '100%' }}
                onClick={() => void handleDriveBackup()}
                disabled={authState.status !== 'signed_in' || backupBusy}
              >
                {backupBusy ? 'Praca...' : 'Kopia na Drive'}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" style={{ width: '100%' }} onClick={() => void onExportJson()}>
                Eksportuj JSON
              </button>
            </div>
            <input
              ref={backupFileRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={(e) => void handleBackupFileSelected(e)}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ width: '100%' }}
              disabled={backupBusy}
              onClick={() => backupFileRef.current?.click()}
              data-testid="btn-import-backup"
            >
              Importuj kopię JSON (scal dane)
            </button>

            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Oczekujące zmiany: <strong>{syncStatus.pendingCount}</strong> · Ostatnia synchronizacja:{' '}
              {syncStatus.lastSyncedAtMs ? new Date(syncStatus.lastSyncedAtMs).toLocaleTimeString('pl-PL') : 'brak'}
            </div>
          </div>

          {/* 2. Daily targets — single atomic save (allows 0 for keto/caffeine) */}
          <div className="stat-card" style={{ gap: 10 }}>
            <strong>Cele dzienne</strong>
            <div className="grid-2">
              <div className="field">
                <label>Kalorie (kcal)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.kcal}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, kcal: e.target.value });
                  }}
                  data-testid="target-kcal-input"
                />
              </div>
              <div className="field">
                <label>Białko (g)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.protein_g}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, protein_g: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <label>Węglowodany (g)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.carbs_g}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, carbs_g: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <label>Tłuszcze (g)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.fat_g}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, fat_g: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <label>Błonnik (g)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.fiber_g}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, fiber_g: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <label>Limit sodu (mg)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.sodium_max_mg}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, sodium_max_mg: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <label>Woda (ml)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.water_ml}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, water_ml: e.target.value });
                  }}
                />
              </div>
              <div className="field">
                <label>Limit kofeiny (mg)</label>
                <input
                  className="input"
                  inputMode="numeric"
                  value={targetStrs.caffeine_max_mg}
                  onChange={(e) => {
                    targetsDirtyRef.current = true;
                    setTargetsSaved(false);
                    setTargetStrs({ ...targetStrs, caffeine_max_mg: e.target.value });
                  }}
                />
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ width: '100%' }}
              onClick={() => void commitTargets()}
              data-testid="btn-save-targets"
            >
              {targetsSaved ? 'Zapisano cele ✓' : 'Zapisz cele'}
            </button>
          </div>

          {/* 3. Advanced / Technical disclosure (IntegrationInbox + RAM/Shard diagnostics) */}
          <details className="disclosure-card" data-testid="advanced-settings">
            <summary className="disclosure-summary" data-testid="advanced-settings-summary">
              <span>Zaawansowane</span>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap', flexShrink: 0 }}>Integracje i diagnostyka ›</span>
            </summary>
            <div className="disclosure-body">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>Integracja z aplikacją zakupową („Co masz w lodówce”)</strong>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)' }}>
                  Wczytuje ostatnie zakupy z Google Drive (IntegrationInbox) lub pozwala wkleić paczkę JSON ręcznie:
                </p>
                <textarea
                  className="textarea"
                  placeholder="Wklej paczkę JSON z aplikacji zakupowej..."
                  value={inboxJson}
                  onChange={(e) => setInboxJson(e.target.value)}
                  data-testid="inbox-json-input"
                />
                {inboxMsg && <div className="alert-box success">{inboxMsg}</div>}
                <button type="button" className="btn btn-secondary btn-sm" disabled={!inboxJson.trim()} onClick={() => void handleImportInbox()} data-testid="btn-import-inbox">
                  Importuj zakupy do lodówki
                </button>
              </div>

              {memStats && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-muted)', paddingTop: 10, borderTop: '1px solid var(--hairline)' }} data-testid="memory-diagnostics">
                  <strong style={{ color: 'var(--text)', fontSize: 13 }}>Pamięć i baza produktów</strong>
                  <span>Produkty w bazie: <strong>{manifestTotal?.toLocaleString('pl-PL') ?? '—'}</strong></span>
                  <span>
                    RAM (LRU): <strong>{(memStats.inMemoryBytes / 1024).toFixed(0)} KB</strong> / {(memStats.maxRamBytes / 1024 / 1024).toFixed(0)} MB
                    {' '}(search: {memStats.inMemoryShards.search}, details: {memStats.inMemoryShards.details}, ean: {memStats.inMemoryShards.ean})
                  </span>
                  <span>
                    IndexedDB cache: <strong>{(memStats.idbShardBytes / 1024).toFixed(0)} KB</strong> / {(memStats.maxIdbBytes / 1024 / 1024).toFixed(0)} MB ({memStats.idbShardCount} shardów)
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ width: '100%', marginTop: 6 }}
                    onClick={() => void handleForceAppUpdate()}
                  >
                    Odśwież wersję aplikacji (bez utraty danych)
                  </button>
                </div>
              )}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
};
