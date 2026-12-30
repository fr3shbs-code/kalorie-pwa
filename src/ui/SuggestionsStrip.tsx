import React from 'react';
import type { ChronologicalLogEntry, IntegrationPurchaseItem } from '../contracts/types';
import type { CoOccurrenceRule, TemporalSuggestion } from '../engines/habits/habits';

export const SuggestionsStrip: React.FC<{
  coOccurrenceSuggestions: CoOccurrenceRule[];
  temporalSuggestions: TemporalSuggestion[];
  inboxItems: IntegrationPurchaseItem[];
  onOneTapSuggestion: (
    productId: string,
    grams: number,
    cooking: ChronologicalLogEntry['cooking'] | undefined,
    source: 'habit' | 'cooccurrence' | 'fridge',
    portionLabel?: string,
  ) => void;
  onOpenFridgeItem: (item: IntegrationPurchaseItem) => void;
  onDismissFridgeItem: (purchaseItemId: string) => void;
}> = ({
  coOccurrenceSuggestions,
  temporalSuggestions,
  inboxItems,
  onOneTapSuggestion,
  onOpenFridgeItem,
  onDismissFridgeItem,
}) => (
  <>
    {/* 1-tap Co-occurrence suggestions (15-min window) */}
    {coOccurrenceSuggestions.length > 0 && (
      <section className="suggestions-block" data-testid="cooccurrence-strip">
        <div className="suggestions-label">Często łączysz razem (1-tap)</div>
        <div className="suggestions-scroll">
          {coOccurrenceSuggestions.map((rule) => (
            <button
              key={rule.consequent}
              type="button"
              className="suggestion-chip cooccurrence"
              onClick={() =>
                onOneTapSuggestion(
                  rule.consequent,
                  rule.preferredGrams,
                  rule.preferredCooking as ChronologicalLogEntry['cooking'],
                  'cooccurrence',
                )
              }
            >
              <span className="suggestion-title">+ {rule.consequentName}</span>
              <span className="suggestion-sub">{Math.round(rule.preferredGrams)}g · {Math.round(rule.confidence * 100)}% par</span>
            </button>
          ))}
        </div>
      </section>
    )}

    {/* 1-tap Temporal Habit + IntegrationInbox ("W lodówce") suggestions */}
    {(temporalSuggestions.length > 0 || inboxItems.length > 0) && (
      <section className="suggestions-block" data-testid="habit-strip">
        <div className="suggestions-label">Podpowiedzi (1-tap)</div>
        <div className="suggestions-scroll">
          {temporalSuggestions.map((s) => (
            <button
              key={s.product_id}
              type="button"
              className="suggestion-chip"
              onClick={() =>
                onOneTapSuggestion(
                  s.product_id,
                  s.preferredGrams,
                  s.preferredCooking as ChronologicalLogEntry['cooking'],
                  'habit',
                  s.preferredPortionLabel,
                )
              }
            >
              <span className="suggestion-title">{s.name}</span>
              <span className="suggestion-sub">
                {s.preferredPortionLabel ?? `${Math.round(s.preferredGrams)}g`} · zwykle ok. {s.typicalTime}
              </span>
            </button>
          ))}
          {inboxItems.slice(0, 5).map((item) => (
            <div key={item.purchase_item_id} className="fridge-chip-wrap">
              <button
                type="button"
                className="suggestion-chip fridge"
                onClick={() => onOpenFridgeItem(item)}
              >
                <span className="suggestion-title">W lodówce: {item.name}</span>
                <span className="suggestion-sub">
                  {item.store}
                  {item.price_pln ? ` · ${item.price_pln.toFixed(2)} zł` : ''}
                </span>
              </button>
              <button
                type="button"
                className="fridge-dismiss-btn"
                aria-label={`Usuń ${item.name} z lodówki`}
                onClick={() => onDismissFridgeItem(item.purchase_item_id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </section>
    )}
  </>
);
