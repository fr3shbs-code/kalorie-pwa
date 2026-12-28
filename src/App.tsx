import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAppServices } from './app/services';
import type {
  AppSettings,
  CatalogProduct,
  ChronologicalLogEntry,
  CompositeMeal,
  IntegrationPurchaseItem,
  ProductOverride,
  UserProfile,
} from './contracts/types';
import {
  calculateCookedNutrition,
  DONENESS_LABELS_PL,
  FAT_LABELS_PL,
  METHOD_LABELS_PL,
  toNutrientTotals,
  type CulinaryReference,
} from './engines/culinary/engine';
import {
  computeConsumptionProfile,
  computeCoOccurrenceSuggestions,
  computeTemporalSuggestions,
  personalBoostMap,
} from './engines/habits/habits';
import { parsePolishNaturalLanguage, type ParsedNLEntry } from './engines/nlp/parser';
import type { SearchResult } from './engines/search/search';
import { DEFAULT_APP_SETTINGS, DEFAULT_USER_PROFILE, nowDateAndTime } from './storage/diaryRepo';
import type { AuthState } from './sync/gisAuth';
import type { SyncStatus } from './sync/syncEngine';
import { BarcodeModal } from './ui/BarcodeModal';
import { BarcodeIcon, CloseIcon, PlusIcon } from './ui/Icons';
import { MacroHeader } from './ui/MacroHeader';
import { ProductLogSheet } from './ui/ProductLogSheet';
import {
  CompositeMealSheet,
  CustomProductSheet,
  EntryEditSheet,
  SettingsSheet,
  TrendsSheet,
} from './ui/SecondarySheets';
import { TimelineList } from './ui/TimelineList';

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export const App: React.FC = () => {
  const services = useMemo(() => getAppServices(), []);
  const { catalog, diary, auth, sync } = services;

  const today = nowDateAndTime().date;
  const [activeDate, setActiveDate] = useState(today);
  const [allEntries, setAllEntries] = useState<ChronologicalLogEntry[]>([]);
  const [profile, setProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [compositeMeals, setCompositeMeals] = useState<CompositeMeal[]>([]);
  const [inboxItems, setInboxItems] = useState<IntegrationPurchaseItem[]>([]);
  const [culinaryRef, setCulinaryRef] = useState<CulinaryReference | null>(null);
  const [authState, setAuthState] = useState<AuthState>(() => auth.getAuthState());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => sync.getSyncStatus());

  // Search & Natural Language bar state
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchHits, setSearchHits] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [parsedNl, setParsedNl] = useState<ParsedNLEntry | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Active modals / sheets
  const [selectedProduct, setSelectedProduct] = useState<{
    product: CatalogProduct;
    hasOverride: boolean;
    nlHint?: ParsedNLEntry | null;
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge';
  } | null>(null);
  const [editingEntry, setEditingEntry] = useState<ChronologicalLogEntry | null>(null);
  const [showBarcode, setShowBarcode] = useState(false);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [customModalEan, setCustomModalEan] = useState<string | null>(null);
  const [showComposite, setShowComposite] = useState(false);
  const [showTrends, setShowTrends] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // Last logged product ID for instant 15-min co-occurrence suggestion chip
  const [justLoggedProductId, setJustLoggedProductId] = useState<string | null>(null);

  // Undo toast for swipe-delete
  const [undoToast, setUndoToast] = useState<{ entry: ChronologicalLogEntry; timer: ReturnType<typeof setTimeout> } | null>(null);

  const reloadLocal = useCallback(async () => {
    const [entries, prof, sett, meals, inbox] = await Promise.all([
      diary.getAllActiveEntries(),
      diary.getProfile(),
      diary.getSettings(),
      diary.getCompositeMeals(),
      diary.getActiveInboxPurchases(),
    ]);
    setAllEntries(entries);
    setProfile(prof);
    setSettings(sett);
    setCompositeMeals(meals);
    setInboxItems(inbox);
    if (sett.googleClientId && !auth.getAuthState().clientId) {
      auth.configure(sett.googleClientId);
    }
    await sync.refreshPendingCount();
  }, [diary, auth, sync]);

  // Initial boot: load IndexedDB state + manifest/culinary-reference (never loading catalog shards!)
  useEffect(() => {
    void reloadLocal();
    void catalog.getCulinaryReference().then(setCulinaryRef).catch(() => {});
    void catalog.getManifest().catch(() => {});

    const unsubAuth = auth.subscribe(setAuthState);
    const unsubSync = sync.subscribe(setSyncStatus);

    const onOnline = () => {
      void sync.refreshPendingCount();
      if (auth.getValidAccessToken()) void sync.syncNow();
    };
    const onOffline = () => {
      void sync.refreshPendingCount();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      unsubAuth();
      unsubSync();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [reloadLocal, catalog, auth, sync]);

  // Day entries (strictly chronological)
  const dayEntries = useMemo(
    () =>
      allEntries
        .filter((e) => e.date === activeDate)
        .sort((a, b) => a.consumedAtMs - b.consumedAtMs || a.createdAtMs - b.createdAtMs),
    [allEntries, activeDate],
  );

  // Habit engine computations
  const nowMs = Date.now();
  const consumptionProfile = useMemo(
    () => computeConsumptionProfile(allEntries, profile, nowMs),
    [allEntries, profile, nowMs],
  );
  const personalBoost = useMemo(() => personalBoostMap(allEntries, nowMs), [allEntries, nowMs]);
  const temporalSuggestions = useMemo(
    () => computeTemporalSuggestions(allEntries, nowMs, inboxItems, 5),
    [allEntries, inboxItems, nowMs],
  );
  const coOccurrenceSuggestions = useMemo(
    () => (justLoggedProductId ? computeCoOccurrenceSuggestions(allEntries, justLoggedProductId, nowMs, 3) : []),
    [allEntries, justLoggedProductId, nowMs],
  );

  // Debounced sharded fuzzy search + Polish NL parsing (loads <= 3 shards per query!)
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setSearchHits([]);
      setParsedNl(null);
      setSearching(false);
      return;
    }
    const nl = parsePolishNaturalLanguage(q);
    const hasNlAttrs =
      nl.weightG !== undefined ||
      nl.portionMultiplier !== undefined ||
      nl.method !== 'none' ||
      nl.fatType !== 'none' ||
      nl.breaded ||
      !!nl.storeHint;
    setParsedNl(hasNlAttrs ? nl : null);

    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const searchTerm = nl.normalizedQuery || q;
        const res = await catalog.search(searchTerm, {
          limit: 20,
          storeHint: nl.storeHint,
          preferCookable: nl.method !== 'none',
          personalBoost,
        });
        if (!cancelled) setSearchHits(res.results);
      } catch {
        if (!cancelled) setSearchHits([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, catalog, personalBoost]);

  const openProductSheet = async (
    productId: string,
    detailShardHint: string | undefined,
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge',
    nlHint?: ParsedNLEntry | null,
  ) => {
    const found = await catalog.getProductById(productId, detailShardHint);
    if (!found) return;
    setSearchFocused(false);
    setSelectedProduct({ product: found.product, hasOverride: found.hasOverride, nlHint, source });
  };

  const handleConfirmLog = async (payload: {
    product: CatalogProduct;
    time: string;
    enteredWeightG: number;
    eatenWeightG: number;
    portionLabel?: string;
    cooking?: ChronologicalLogEntry['cooking'];
    totals: ChronologicalLogEntry['totals'];
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge';
  }) => {
    const entry = await diary.addEntry({
      date: activeDate,
      time: payload.time,
      product_id: payload.product.product_id,
      ean: payload.product.ean,
      name: payload.product.name,
      brand: payload.product.brand,
      store: payload.product.store,
      entered_weight_g: payload.enteredWeightG,
      eaten_weight_g: payload.eatenWeightG,
      portion_label: payload.portionLabel,
      cooking: payload.cooking,
      totals: payload.totals,
      micros_source: payload.product.micros_source,
      source: payload.source,
    });
    setSelectedProduct(null);
    setQuery('');
    setJustLoggedProductId(entry.product_id);
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await sync.enqueueMutation('habits');
    await reloadLocal();
  };

  // 1-tap instant log for Habit / Co-occurrence suggestions
  const handleOneTapSuggestion = async (
    productId: string,
    grams: number,
    cooking: ChronologicalLogEntry['cooking'] extends infer C ? C : never,
    source: 'habit' | 'cooccurrence' | 'fridge',
  ) => {
    const found = await catalog.getProductById(productId);
    if (!found || !culinaryRef) return;
    const calc = calculateCookedNutrition(culinaryRef, {
      product: found.product,
      enteredWeightG: grams,
      weightMode: cooking?.weightMode ?? 'raw',
      method: cooking?.method ?? 'none',
      fatType: cooking?.fatType ?? 'none',
      doneness: cooking?.doneness,
      breaded: cooking?.breaded ?? false,
      boneIn: cooking?.boneIn,
    });
    navigator.vibrate?.(10);
    await handleConfirmLog({
      product: found.product,
      time: nowDateAndTime().time,
      enteredWeightG: grams,
      eatenWeightG: calc.cookedWeightG > 0 ? calc.cookedWeightG : grams,
      cooking:
        cooking && cooking.method !== 'none'
          ? {
              ...cooking,
              rawWeightG: calc.rawWeightG,
              cookedWeightG: calc.cookedWeightG,
              absorbedFatG: calc.absorbedFatG,
              breadingG: calc.breadingCookedG,
            }
          : undefined,
      totals: toNutrientTotals(calc),
      source,
    });
  };

  const handleDeleteEntry = async (entry: ChronologicalLogEntry) => {
    await diary.softDeleteEntry(entry.entry_id);
    await sync.enqueueMutation('monthly_log', entry.date.slice(0, 7));
    await reloadLocal();
    if (undoToast) clearTimeout(undoToast.timer);
    const timer = setTimeout(() => setUndoToast(null), 5000);
    setUndoToast({ entry, timer });
  };

  const handleUndoDelete = async () => {
    if (!undoToast) return;
    clearTimeout(undoToast.timer);
    const e = undoToast.entry;
    setUndoToast(null);
    await diary.restoreEntry(e.entry_id);
    await sync.enqueueMutation('monthly_log', e.date.slice(0, 7));
    await reloadLocal();
  };

  const handleDuplicateEntry = async (entry: ChronologicalLogEntry) => {
    const nowDt = nowDateAndTime();
    await diary.addEntry({
      date: activeDate,
      time: nowDt.time,
      product_id: entry.product_id,
      ean: entry.ean,
      name: entry.name,
      brand: entry.brand,
      store: entry.store,
      entered_weight_g: entry.entered_weight_g,
      eaten_weight_g: entry.eaten_weight_g,
      portion_label: entry.portion_label,
      cooking: entry.cooking,
      totals: entry.totals,
      micros_source: entry.micros_source,
      source: 'duplicate',
    });
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await reloadLocal();
  };

  const handleUpdateEntry = async (entryId: string, patch: { time: string; scaleFactor: number }) => {
    const cur = allEntries.find((e) => e.entry_id === entryId);
    if (!cur) return;
    const f = patch.scaleFactor;
    const scaledMicros: Record<string, number> = {};
    for (const [k, v] of Object.entries(cur.totals.micros ?? {})) {
      if (typeof v === 'number') scaledMicros[k] = Math.round(v * f * 1000) / 1000;
    }
    await diary.updateEntry(entryId, {
      time: patch.time,
      entered_weight_g: Math.round(cur.entered_weight_g * f * 10) / 10,
      eaten_weight_g: Math.round(cur.eaten_weight_g * f * 10) / 10,
      totals: {
        kcal: Math.round(cur.totals.kcal * f * 10) / 10,
        protein_g: Math.round(cur.totals.protein_g * f * 10) / 10,
        carbs_g: Math.round(cur.totals.carbs_g * f * 10) / 10,
        sugars_g: Math.round(cur.totals.sugars_g * f * 10) / 10,
        fiber_g: Math.round(cur.totals.fiber_g * f * 10) / 10,
        fat_g: Math.round(cur.totals.fat_g * f * 10) / 10,
        saturated_fat_g: Math.round(cur.totals.saturated_fat_g * f * 10) / 10,
        salt_g: Math.round(cur.totals.salt_g * f * 100) / 100,
        micros: scaledMicros,
      },
    });
    await sync.enqueueMutation('monthly_log', cur.date.slice(0, 7));
    await reloadLocal();
  };

  const handleQuickWater = async (ml: number) => {
    await diary.logQuickWater(ml, activeDate);
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await reloadLocal();
  };

  const handleQuickCaffeine = async (mg: number, label: string) => {
    await diary.logQuickCaffeine(mg, label, 60, activeDate);
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await reloadLocal();
  };

  const handleSaveOverride = async (productId: string, patch: ProductOverride['patch']) => {
    await catalog.saveOverride(productId, patch);
    await sync.enqueueMutation('overrides');
    const updated = await catalog.getProductById(productId);
    if (updated && selectedProduct) {
      setSelectedProduct({ ...selectedProduct, product: updated.product, hasOverride: updated.hasOverride });
    }
  };

  const handleRevertOverride = async (productId: string) => {
    await catalog.revertOverride(productId);
    await sync.enqueueMutation('overrides');
    const updated = await catalog.getProductById(productId);
    if (updated && selectedProduct) {
      setSelectedProduct({ ...selectedProduct, product: updated.product, hasOverride: updated.hasOverride });
    }
  };

  const handleExportJson = async () => {
    const bundle = await sync.exportAllData();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kalorie-backup-${today}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const showOverlay = searchFocused || query.trim().length > 0;

  return (
    <div className="app-shell">
      <MacroHeader
        date={activeDate}
        isToday={activeDate === today}
        entries={dayEntries}
        profile={profile}
        syncStatus={syncStatus}
        onShiftDate={(d) => setActiveDate((cur) => shiftIsoDate(cur, d))}
        onJumpToday={() => setActiveDate(today)}
        onQuickWater={(ml) => void handleQuickWater(ml)}
        onQuickCaffeine={(mg, label) => void handleQuickCaffeine(mg, label)}
        onOpenTrends={() => setShowTrends(true)}
        onOpenSettings={() => setShowSettings(true)}
      />

      <main className="main-content">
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
                    void handleOneTapSuggestion(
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
                    void handleOneTapSuggestion(
                      s.product_id,
                      s.preferredGrams,
                      s.preferredCooking as ChronologicalLogEntry['cooking'],
                      'habit',
                    )
                  }
                >
                  <span className="suggestion-title">{s.name}</span>
                  <span className="suggestion-sub">
                    {Math.round(s.preferredGrams)}g · zwykle ok. {s.typicalTime}
                  </span>
                </button>
              ))}
              {inboxItems.slice(0, 5).map((item) => (
                <button
                  key={item.purchase_item_id}
                  type="button"
                  className="suggestion-chip fridge"
                  onClick={() => {
                    if (item.product_id) {
                      void openProductSheet(item.product_id, undefined, 'fridge');
                    } else {
                      setQuery(`${item.name} ${item.store}`);
                      setSearchFocused(true);
                    }
                  }}
                >
                  <span className="suggestion-title">W lodówce: {item.name}</span>
                  <span className="suggestion-sub">
                    {item.store}
                    {item.price_pln ? ` · ${item.price_pln.toFixed(2)} zł` : ''}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        <TimelineList
          entries={dayEntries}
          onSelectEntry={setEditingEntry}
          onDeleteEntry={(e) => void handleDeleteEntry(e)}
          onDuplicateEntry={(e) => void handleDuplicateEntry(e)}
        />
      </main>

      {/* Live Sharded Search + Polish NL Results Overlay */}
      {showOverlay && (
        <div className="search-overlay" data-testid="search-overlay">
          {parsedNl && (
            <div className="nl-banner" data-testid="nl-banner">
              <strong>Rozpoznano:</strong>
              {parsedNl.weightG && <span>{parsedNl.weightG}{parsedNl.unit ?? 'g'}</span>}
              {parsedNl.weightMode && <span>({parsedNl.weightMode === 'cooked' ? 'po obróbce' : 'surowe'})</span>}
              {parsedNl.method !== 'none' && <span>{METHOD_LABELS_PL[parsedNl.method]}</span>}
              {parsedNl.fatType !== 'none' && <span>{FAT_LABELS_PL[parsedNl.fatType]}</span>}
              {parsedNl.doneness && <span>{DONENESS_LABELS_PL[parsedNl.doneness]}</span>}
              {parsedNl.breaded && <span>panierka</span>}
              {parsedNl.storeHint && <span className="badge store">{parsedNl.storeHint}</span>}
            </div>
          )}

          {searching && <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>Szukam w shardach katalogu...</p>}

          {!searching && query.trim().length > 0 && searchHits.length === 0 && (
            <div className="stat-card" style={{ gap: 8 }}>
              <span>Brak wyników dla „{query}”.</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setSearchFocused(false);
                  setCustomModalEan('');
                }}
              >
                Dodaj własny produkt
              </button>
            </div>
          )}

          {searchHits.map(({ entry }) => (
            <button
              key={entry.id}
              type="button"
              className="result-row"
              data-testid="search-result-row"
              onClick={() =>
                void openProductSheet(
                  entry.id,
                  entry.d,
                  parsedNl ? 'nl' : 'search',
                  parsedNl,
                )
              }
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
      )}

      {/* Thumb-Zone Bottom Bar (iPhone 14 Plus 1-handed reach) */}
      <nav className="bottom-bar" aria-label="Szybkie dodawanie" data-testid="bottom-bar">
        <div className="search-input-wrap">
          <input
            ref={searchInputRef}
            className="search-input"
            type="search"
            placeholder="Szukaj lub wpisz np. rostbef 250g na maśle..."
            value={query}
            onFocus={() => setSearchFocused(true)}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="search-input"
          />
          {showOverlay && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label="Wyczyść wyszukiwanie"
              onClick={() => {
                setQuery('');
                setSearchFocused(false);
                searchInputRef.current?.blur();
              }}
            >
              <CloseIcon size={16} />
            </button>
          )}
        </div>

        <button
          type="button"
          className="thumb-btn"
          aria-label="Skanuj kod kreskowy EAN"
          onClick={() => {
            setSearchFocused(false);
            setShowBarcode(true);
          }}
          data-testid="btn-barcode"
        >
          <BarcodeIcon />
        </button>

        <button
          type="button"
          className="thumb-btn primary"
          aria-label="Dodaj produkt lub posiłek"
          onClick={() => {
            setSearchFocused(false);
            setShowAddMenu(true);
          }}
          data-testid="btn-add-menu"
        >
          <PlusIcon />
        </button>
      </nav>

      {/* Quick "+" Menu Sheet */}
      {showAddMenu && (
        <div className="sheet-backdrop" onClick={() => setShowAddMenu(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <h2 className="sheet-title">Szybkie akcje</h2>
              <button type="button" className="icon-btn icon-btn-sm" aria-label="Zamknij" onClick={() => setShowAddMenu(false)}>
                <CloseIcon />
              </button>
            </div>
            <div className="sheet-body">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setShowAddMenu(false);
                  setCustomModalEan('');
                }}
                data-testid="menu-custom-product"
              >
                + Dodaj własny produkt
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setShowAddMenu(false);
                  setShowComposite(true);
                }}
                data-testid="menu-composite-meal"
              >
                Posiłki złożone ({compositeMeals.length})
              </button>
              <div className="grid-2">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setShowAddMenu(false);
                    void handleQuickWater(250);
                  }}
                >
                  +250 ml wody
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setShowAddMenu(false);
                    void handleQuickCaffeine(80, 'Espresso');
                  }}
                >
                  +Espresso (80 mg)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Product Logging & Cooking Yield Sheet */}
      {selectedProduct && (
        <ProductLogSheet
          product={selectedProduct.product}
          hasOverride={selectedProduct.hasOverride}
          culinaryRef={culinaryRef}
          nlHint={selectedProduct.nlHint}
          learnedPref={consumptionProfile.preferences.get(selectedProduct.product.product_id)}
          activeDate={activeDate}
          logSource={selectedProduct.source}
          onClose={() => setSelectedProduct(null)}
          onConfirmLog={(p) => void handleConfirmLog(p)}
          onSaveOverride={handleSaveOverride}
          onRevertOverride={handleRevertOverride}
        />
      )}

      {/* Entry Edit Sheet */}
      {editingEntry && (
        <EntryEditSheet
          entry={editingEntry}
          onClose={() => setEditingEntry(null)}
          onUpdate={(id, patch) => void handleUpdateEntry(id, patch)}
          onDuplicate={(e) => void handleDuplicateEntry(e)}
          onDelete={(e) => void handleDeleteEntry(e)}
        />
      )}

      {/* Barcode Scanner Modal */}
      {showBarcode && (
        <BarcodeModal
          catalog={catalog}
          onClose={() => setShowBarcode(false)}
          onFoundProduct={(prod) => {
            setShowBarcode(false);
            setSelectedProduct({ product: prod, hasOverride: false, source: 'barcode' });
          }}
          onCreateCustomWithEan={(ean) => {
            setShowBarcode(false);
            setCustomModalEan(ean);
          }}
        />
      )}

      {/* Custom Product Creator */}
      {customModalEan !== null && (
        <CustomProductSheet
          initialEan={customModalEan}
          onClose={() => setCustomModalEan(null)}
          onSave={async (prod) => {
            await catalog.saveCustomProduct(prod);
            await sync.enqueueMutation('custom_products');
            setSelectedProduct({ product: prod, hasOverride: false, source: 'search' });
          }}
        />
      )}

      {/* Composite Meals Sheet */}
      {showComposite && (
        <CompositeMealSheet
          catalog={catalog}
          meals={compositeMeals}
          onClose={() => setShowComposite(false)}
          onSaveMeal={async (m) => {
            await diary.saveCompositeMeal(m);
            await sync.enqueueMutation('composite_meals');
            await reloadLocal();
          }}
          onLogMeal={async (m) => {
            await diary.addEntry({
              date: activeDate,
              time: nowDateAndTime().time,
              product_id: m.meal_id,
              ean: null,
              name: m.name,
              brand: 'Posiłek złożony',
              store: null,
              entered_weight_g: m.total_weight_g,
              eaten_weight_g: m.total_weight_g,
              totals: m.totals,
              micros_source: 'mixed',
              composite_meal_id: m.meal_id,
              source: 'composite',
            });
            await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
            await reloadLocal();
          }}
          onDeleteMeal={async (id) => {
            await diary.deleteCompositeMeal(id);
            await sync.enqueueMutation('composite_meals');
            await reloadLocal();
          }}
        />
      )}

      {/* Trends & Habits Sheet */}
      {showTrends && <TrendsSheet profile={consumptionProfile} onClose={() => setShowTrends(false)} />}

      {/* Settings & Google Drive GIS Sheet */}
      {showSettings && (
        <SettingsSheet
          authState={authState}
          syncStatus={syncStatus}
          settings={settings}
          userProfile={profile}
          catalog={catalog}
          onClose={() => setShowSettings(false)}
          onSaveClientId={async (cid) => {
            await diary.saveSettings({ googleClientId: cid.trim() });
            auth.configure(cid.trim());
            await reloadLocal();
          }}
          onGoogleSignIn={() => {
            // Synchronous invocation directly inside click handler for iOS Safari popup policy
            void auth.requestAccessTokenSync().then(() => sync.syncNow({ pullAllMonths: true })).catch(() => {});
          }}
          onGoogleSignOut={() => auth.revoke()}
          onSyncNow={async () => {
            await sync.syncNow({ forceRetry: true, pullAllMonths: true });
            await reloadLocal();
          }}
          onCreateBackup={() => sync.createBackup()}
          onExportJson={handleExportJson}
          onImportInboxJson={async (txt) => {
            const res = await sync.importInboxJson(txt);
            await reloadLocal();
            return res;
          }}
          onSaveTargets={async (t) => {
            await diary.saveProfile({ ...profile, targets: t });
            await sync.enqueueMutation('profile');
            await reloadLocal();
          }}
        />
      )}

      {/* Undo Toast for Swipe Delete */}
      {undoToast && (
        <div className="toast" role="status" data-testid="undo-toast">
          <span style={{ fontSize: 13 }}>Usunięto „{undoToast.entry.name}”</span>
          <button type="button" className="toast-undo" onClick={() => void handleUndoDelete()} data-testid="btn-undo-delete">
            Cofnij
          </button>
        </div>
      )}
    </div>
  );
};
