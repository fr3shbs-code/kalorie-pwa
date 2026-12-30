import React, { useEffect, useState } from 'react';
import type { CompositeMeal, CompositeMealIngredient } from '../../contracts/types';
import { scaleProduct, sumTotals } from '../../engines/culinary/engine';
import type { CatalogRepository } from '../../storage/catalogRepo';
import { CloseIcon } from '../Icons';
import { parseFlexNum } from './utils';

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
  const [ingredients, setIngredients] = useState<Array<CompositeMealIngredient & { gramsStr?: string; _uid: string }>>([]);
  const [saving, setSaving] = useState(false);
  const uidRef = React.useRef(1);
  const nextUid = () => `ing_${uidRef.current++}`;

  const ZERO_TOTALS: CompositeMealIngredient['totals'] = {
    kcal: 0,
    protein_g: 0,
    carbs_g: 0,
    sugars_g: 0,
    fiber_g: 0,
    fat_g: 0,
    saturated_fat_g: 0,
    salt_g: 0,
    micros: {},
  };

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
    setIngredients((prev) => [
      ...prev,
      { product_id: found.product.product_id, name: found.product.name, grams, gramsStr: String(grams), totals, _uid: nextUid() },
    ]);
    setQuery('');
    setHits([]);
  };

  const updateIngGrams = async (uid: string, productId: string, rawStr: string) => {
    const parsed = parseFlexNum(rawStr);
    if (!rawStr.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      setIngredients((prev) =>
        prev.map((it) => (it._uid === uid ? { ...it, gramsStr: rawStr, grams: 0, totals: ZERO_TOTALS } : it)),
      );
      return;
    }
    setIngredients((prev) => prev.map((it) => (it._uid === uid ? { ...it, gramsStr: rawStr } : it)));
    const found = await catalog.getProductById(productId);
    if (!found) return;
    const totals = scaleProduct(found.product, parsed);
    setIngredients((prev) =>
      prev.map((it) => (it._uid === uid && it.gramsStr === rawStr ? { ...it, grams: parsed, totals } : it)),
    );
  };

  const startEdit = (m: CompositeMeal) => {
    setEditingMealId(m.meal_id);
    setName(m.name);
    setIngredients(m.ingredients.map((ing) => ({ ...ing, gramsStr: String(ing.grams), _uid: nextUid() })));
  };

  const totalTotals = sumTotals(ingredients.map((i) => i.totals));
  const totalWeight = ingredients.reduce((s, i) => s + i.grams, 0);

  const handleSave = async () => {
    if (saving || !name.trim() || !ingredients.length) return;
    setSaving(true);
    try {
      await onSaveMeal({
        meal_id: editingMealId ?? undefined,
        name: name.trim(),
        ingredients: ingredients.map(({ gramsStr: _gs, _uid: _u, ...rest }) => {
          void _gs;
          void _u;
          return rest;
        }),
        total_weight_g: Math.round(totalWeight),
        totals: totalTotals,
      });
      setEditingMealId(null);
      setName('');
      setIngredients([]);
    } finally {
      setSaving(false);
    }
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
                          if (editingMealId === m.meal_id) {
                            setEditingMealId(null);
                            setName('');
                            setIngredients([]);
                          }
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

          {ingredients.map((ing) => (
            <div key={ing._uid} className="stat-card" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{ing.name}</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{Math.round(ing.totals.kcal)} kcal</div>
              </div>
              <input
                className="input"
                style={{ width: 84, minHeight: 38, textAlign: 'right' }}
                inputMode="decimal"
                value={ing.gramsStr ?? String(ing.grams)}
                onChange={(e) => void updateIngGrams(ing._uid, ing.product_id, e.target.value)}
              />
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => setIngredients((prev) => prev.filter((it) => it._uid !== ing._uid))}
              >
                ×
              </button>
            </div>
          ))}

          {ingredients.length > 0 && (
            <div className="stat-card">
              <strong>Suma: {Math.round(totalTotals.kcal)} kcal ({Math.round(totalWeight)}g)</strong>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                B {Math.round(totalTotals.protein_g * 10) / 10}g · W {Math.round(totalTotals.carbs_g * 10) / 10}g · T {Math.round(totalTotals.fat_g * 10) / 10}g
              </span>
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary"
            disabled={saving || !name.trim() || !ingredients.length}
            onClick={() => void handleSave()}
          >
            {saving ? 'Zapisywanie...' : editingMealId ? 'Zapisz zmiany w posiłku' : 'Zapisz posiłek'}
          </button>
        </div>
      </div>
    </div>
  );
};
