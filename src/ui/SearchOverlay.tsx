import React from 'react';
import { DONENESS_LABELS_PL, FAT_LABELS_PL, METHOD_LABELS_PL } from '../engines/culinary/engine';
import { isMultiIngredientDescription } from '../engines/nlp/mealParser';
import type { ParsedNLEntry } from '../engines/nlp/parser';
import type { SearchResult } from '../engines/search/search';

const PORTION_UNIT_LABELS_PL: Record<NonNullable<ParsedNLEntry['portionUnit']>, string> = {
  szt: 'szt.',
  opak: 'opak.',
  porcja: 'porcja',
  kromka: 'kromka',
  lyzka: 'łyżka',
  lyzeczka: 'łyżeczka',
  szklanka: 'szklanka',
  puszka: 'puszka',
  butelka: 'butelka',
};

export const SearchOverlay: React.FC<{
  query: string;
  parsedNl: ParsedNLEntry | null;
  searching: boolean;
  searchHits: SearchResult[];
  onOpenMealDesc: (initialText: string) => void;
  onOpenCustomModal: (name: string) => void;
  onSelectHit: (productId: string, detailShardHint: string) => void;
}> = ({
  query,
  parsedNl,
  searching,
  searchHits,
  onOpenMealDesc,
  onOpenCustomModal,
  onSelectHit,
}) => {
  const isMulti = isMultiIngredientDescription(query);
  const trimmed = query.trim();

  return (
    <div className="search-overlay" data-testid="search-overlay">
      {parsedNl && (
        <div className="nl-banner" data-testid="nl-banner">
          <strong>Rozpoznano:</strong>
          {parsedNl.weightG && <span>{parsedNl.weightG}{parsedNl.unit ?? 'g'}</span>}
          {!parsedNl.weightG && parsedNl.portionMultiplier !== undefined && (
            <span>
              {parsedNl.portionMultiplier} {PORTION_UNIT_LABELS_PL[parsedNl.portionUnit ?? 'szt']}
            </span>
          )}
          {parsedNl.weightMode && <span>({parsedNl.weightMode === 'cooked' ? 'po obróbce' : 'surowe'})</span>}
          {parsedNl.method !== 'none' && <span>{METHOD_LABELS_PL[parsedNl.method]}</span>}
          {parsedNl.fatType !== 'none' && <span>{FAT_LABELS_PL[parsedNl.fatType]}</span>}
          {parsedNl.doneness && <span>{DONENESS_LABELS_PL[parsedNl.doneness]}</span>}
          {parsedNl.breaded && <span>panierka</span>}
          {parsedNl.boneIn !== undefined && <span>{parsedNl.boneIn ? 'z kością' : 'bez kości'}</span>}
          {parsedNl.storeHint && <span className="badge store">{parsedNl.storeHint}</span>}
        </div>
      )}

      {/* Smart 1-tap Meal Description Analyzer (highlighted automatically for multi-ingredient sentences!) */}
      {isMulti ? (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          style={{ width: '100%', marginBottom: 8, justifyContent: 'flex-start', textAlign: 'left', padding: '8px 12px', height: 'auto', minHeight: 44 }}
          data-testid="btn-open-meal-desc-from-search"
          onClick={() => onOpenMealDesc(trimmed)}
        >
          Rozbij posiłek na składniki i policz makro: „{trimmed}”
        </button>
      ) : (
        <div className="grid-2" style={{ marginBottom: 8, gap: 6 }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ width: '100%', fontSize: 12 }}
            data-testid="btn-open-meal-desc-from-search"
            onClick={() => onOpenMealDesc(trimmed)}
          >
            Opisz posiłek (składniki)
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ width: '100%', fontSize: 12 }}
            data-testid="btn-add-custom-from-search"
            onClick={() => onOpenCustomModal(trimmed)}
          >
            + Własne (ręcznie)
          </button>
        </div>
      )}

      {isMulti && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ width: '100%', marginBottom: 8, justifyContent: 'flex-start' }}
          data-testid="btn-add-custom-from-search"
          onClick={() => onOpenCustomModal(trimmed)}
        >
          + Lub wpisz ręcznie własne makro{trimmed ? `: „${trimmed}”` : ''}
        </button>
      )}

      {trimmed.length > 0 && trimmed.length < 2 && (
        <p style={{ color: 'var(--text-dim)', fontSize: 13, margin: '4px 0' }}>Wpisz jeszcze przynajmniej jedną literę...</p>
      )}

      {!searching && trimmed.length >= 2 && searchHits.length === 0 && (
        <div className="stat-card" style={{ gap: 6 }}>
          <span>Brak dokładnych wyników dla „{trimmed}” — kliknij przycisk wyżej, aby opisać i dodać własne danie.</span>
        </div>
      )}

      <div style={{ opacity: searching ? 0.65 : 1, transition: 'opacity 0.12s ease' }}>
        {searchHits.map(({ entry }) => (
          <button
            key={entry.id}
            type="button"
            className="result-row"
            data-testid="search-result-row"
            onClick={() => onSelectHit(entry.id, entry.d)}
          >
            <div className="result-main">
              <div className="result-name">{entry.n}</div>
              <div className="result-sub">
                {entry.b && <span>{entry.b}</span>}
                {entry.s.map((st) => (
                  <span key={st} className="badge store">{st}</span>
                ))}
                {entry.pw && <span>{entry.pw}g</span>}
              </div>
            </div>
            <div className="result-kcal">
              <strong style={{ fontSize: 14 }}>{Math.round(entry.k)} kcal</strong>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                B{Math.round(entry.p)} W{Math.round(entry.cb)} T{Math.round(entry.f)}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
