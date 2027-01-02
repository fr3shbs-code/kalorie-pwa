import React, { useEffect, useState } from 'react';
import type { CatalogProduct, ChronologicalLogEntry, CookingCategory } from '../../contracts/types';
import { POLISH_CHAINS } from '../../contracts/types';
import type { CatalogRepository } from '../../storage/catalogRepo';
import { generateUuid } from '../../storage/diaryRepo';
import { CloseIcon } from '../Icons';
import { parseFlexNum } from './utils';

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
  const [saveToCatalog, setSaveToCatalog] = useState(Boolean(initialEan));
  const saveToCatalogTouchedRef = React.useRef(false);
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
                if (entryMode !== 'dish') {
                  if (!pkgWeight) setPkgWeight('300');
                  if (!saveToCatalogTouchedRef.current) setSaveToCatalog(false);
                }
                setEntryMode('dish');
              }}
              data-testid="custom-mode-dish"
            >
              Całe danie / porcja
            </button>
            <button
              type="button"
              className={entryMode === 'per100g' ? 'active' : ''}
              onClick={() => {
                if (entryMode === 'dish') {
                  setPkgWeight('');
                  if (!saveToCatalogTouchedRef.current) setSaveToCatalog(true);
                }
                setEntryMode('per100g');
              }}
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
              onChange={(e) => {
                saveToCatalogTouchedRef.current = true;
                setSaveToCatalog(e.target.checked);
              }}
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
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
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
