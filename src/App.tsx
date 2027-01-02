import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  scaleProduct,
  toNutrientTotals,
  type CulinaryReference,
} from './engines/culinary/engine';
import {
  computeConsumptionProfile,
  computeCoOccurrenceSuggestions,
  computeTemporalSuggestions,
  personalBoostMap,
} from './engines/habits/habits';
import { isMultiIngredientDescription } from './engines/nlp/mealParser';
import type { ParsedNLEntry } from './engines/nlp/parser';
import { useSearch } from './hooks/useSearch';
import { applyProductOverride } from './storage/catalogRepo';
import { DEFAULT_APP_SETTINGS, DEFAULT_USER_PROFILE, nowDateAndTime } from './storage/diaryRepo';
import type { AuthState } from './sync/gisAuth';
import {
  buildKalorieSignal,
  loadLocalKalorieDirective,
  saveLocalKalorieSignal,
  type KalorieHubDirective,
} from './sync/ecosystemSignal';
import type { SyncStatus } from './sync/syncEngine';
import { BottomBar, QuickAddMenuSheet } from './ui/BottomBar';
import { MacroHeader } from './ui/MacroHeader';
import { ProductLogSheet } from './ui/ProductLogSheet';
import { SearchOverlay } from './ui/SearchOverlay';
import { EntryEditSheet } from './ui/sheets/EntryEditSheet';
import { SuggestionsStrip } from './ui/SuggestionsStrip';
import { TimelineList } from './ui/TimelineList';

const BarcodeModal = lazy(() => import('./ui/BarcodeModal').then((m) => ({ default: m.BarcodeModal })));
const MealDescriptionSheet = lazy(() => import('./ui/MealDescriptionSheet').then((m) => ({ default: m.MealDescriptionSheet })));
const CustomProductSheet = lazy(() => import('./ui/sheets/CustomProductSheet').then((m) => ({ default: m.CustomProductSheet })));
const CompositeMealSheet = lazy(() => import('./ui/sheets/CompositeMealSheet').then((m) => ({ default: m.CompositeMealSheet })));
const TrendsSheet = lazy(() => import('./ui/sheets/TrendsSheet').then((m) => ({ default: m.TrendsSheet })));
const SettingsSheet = lazy(() => import('./ui/sheets/SettingsSheet').then((m) => ({ default: m.SettingsSheet })));

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function pluralizeWpisPl(count: number): string {
  const n = Math.abs(count);
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (n === 1) return 'wpis';
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return 'wpisy';
  return 'wpisów';
}

export const App: React.FC = () => {
  const services = useMemo(() => getAppServices(), []);
  const { catalog, diary, auth, sync } = services;

  // Stable clock reference (updates every 60s + on visibility/focus — NEVER Date.now() inline!)
  const [clockMs, setClockMs] = useState(() => Date.now());
  const today = useMemo(() => nowDateAndTime(new Date(clockMs)).date, [clockMs]);
  const prevTodayRef = useRef(today);

  const [activeDate, setActiveDate] = useState(() => nowDateAndTime().date);
  const [allEntries, setAllEntries] = useState<ChronologicalLogEntry[]>([]);
  const [profile, setProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [compositeMeals, setCompositeMeals] = useState<CompositeMeal[]>([]);
  const [inboxItems, setInboxItems] = useState<IntegrationPurchaseItem[]>([]);
  const [culinaryRef, setCulinaryRef] = useState<CulinaryReference | null>(null);
  const [authState, setAuthState] = useState<AuthState>(() => auth.getAuthState());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => sync.getSyncStatus());
  const [hubDirective, setHubDirective] = useState<KalorieHubDirective | null>(() => loadLocalKalorieDirective());
  const [hubApplied, setHubApplied] = useState(true);

  // Non-destructive SW update banner
  const [swUpdateReg, setSwUpdateReg] = useState<ServiceWorkerRegistration | null>(null);

  // Active modals / sheets
  const [selectedProduct, setSelectedProduct] = useState<{
    product: CatalogProduct;
    hasOverride: boolean;
    nlHint?: ParsedNLEntry | null;
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge';
    fridgeItemId?: string;
  } | null>(null);
  const [editingEntry, setEditingEntry] = useState<ChronologicalLogEntry | null>(null);
  const [showBarcode, setShowBarcode] = useState(false);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [customModal, setCustomModal] = useState<{ ean?: string; name?: string } | null>(null);
  const [mealDescModal, setMealDescModal] = useState<{ initialText: string } | null>(null);
  const [showComposite, setShowComposite] = useState(false);
  const [showTrends, setShowTrends] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // Last logged product ID for instant 15-min co-occurrence suggestion chip
  const [justLoggedProductId, setJustLoggedProductId] = useState<string | null>(null);
  const oneTapInFlightRef = useRef(false);
  const copyInFlightRef = useRef(false);
  const loadedRef = useRef(false);

  // Undo toast queue for swipe-delete (with proper timer ref cleanup)
  const [undoToasts, setUndoToasts] = useState<ChronologicalLogEntry[]>([]);
  const undoTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Lightweight notice toast (e.g. Copy Yesterday feedback)
  const [noticeToast, setNoticeToast] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNoticeToast = useCallback((message: string, durationMs = 3500) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNoticeToast(message);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setNoticeToast(null);
    }, durationMs);
  }, []);

  // Auto-advance activeDate across midnight if user was viewing previous "today"
  useEffect(() => {
    if (today !== prevTodayRef.current) {
      const oldToday = prevTodayRef.current;
      prevTodayRef.current = today;
      setActiveDate((cur) => (cur === oldToday ? today : cur));
    }
  }, [today]);

  // Clear co-occurrence anchor when switching to another day
  const switchActiveDate = useCallback((nextDate: string | ((cur: string) => string)) => {
    setActiveDate(nextDate);
    setJustLoggedProductId(null);
  }, []);

  const reloadLocal = useCallback(async () => {
    const [entries, prof, sett, meals, inbox] = await Promise.all([
      diary.getAllActiveEntries(),
      diary.getProfile(),
      diary.getSettings(),
      diary.getCompositeMeals(),
      diary.getActiveInboxPurchases(),
    ]);
    const nowMs = Date.now();
    loadedRef.current = true;
    setAllEntries(entries);
    setProfile(prof);
    setSettings(sett);
    setCompositeMeals(meals);
    setInboxItems(inbox);
    setClockMs(nowMs);
    // Restore newest product logged in the last 15 minutes so co-occurrence survives app reopen
    setJustLoggedProductId((cur) => {
      if (cur) return cur;
      const cutoff = nowMs - 15 * 60_000;
      const newest = entries
        .filter((e) => e.createdAtMs >= cutoff && e.product_id !== 'sys_water' && e.product_id !== 'sys_caffeine')
        .sort((a, b) => b.createdAtMs - a.createdAtMs)[0];
      return newest?.product_id ?? null;
    });
    if (sett.googleClientId && !auth.getAuthState().clientId) {
      auth.configure(sett.googleClientId);
    }
    await sync.refreshPendingCount();
  }, [diary, auth, sync]);

  // Initial boot: load IndexedDB state + manifest/culinary-reference (never loading catalog shards!)
  useEffect(() => {
    let cancelled = false;
    let silentTimer: ReturnType<typeof setTimeout> | null = null;
    void reloadLocal().then(() => {
      if (cancelled) return;
      if (auth.getValidAccessToken()) {
        void sync.syncNow({ pullAllMonths: true }).then(() => reloadLocal()).catch(() => {});
      } else if (auth.wasPreviouslyConnected()) {
        const runSilent = () => {
          void auth
            .trySilentRefresh()
            .then((tok) => {
              if (tok) return sync.syncNow({ pullAllMonths: true }).then(() => reloadLocal());
              return undefined;
            })
            .catch(() => {});
        };
        silentTimer = setTimeout(runSilent, 900);
      }
    });
    void catalog.getCulinaryReference().then(setCulinaryRef).catch(() => {});
    void catalog.getManifest().catch(() => {});

    const unsubAuth = auth.subscribe(setAuthState);
    const unsubSync = sync.subscribe(setSyncStatus);
    const clockTimer = setInterval(() => {
      setClockMs(Date.now());
      auth.checkExpiry();
    }, 60_000);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        setClockMs(Date.now());
        auth.checkExpiry();
      }
    };
    const onOnline = () => {
      void sync.refreshPendingCount();
      if (auth.getValidAccessToken()) void sync.syncNow().then(() => reloadLocal()).catch(() => {});
    };
    const onOffline = () => {
      void sync.refreshPendingCount();
    };
    const onSwUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ registration?: ServiceWorkerRegistration }>).detail;
      if (detail?.registration) setSwUpdateReg(detail.registration);
    };

    // visualViewport sync so bottom bar & search overlay sit above iOS keyboard
    const vv = window.visualViewport;
    const syncViewport = () => {
      if (!vv) return;
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--vv-offset', `${Math.round(offset)}px`);
      document.documentElement.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
      document.documentElement.classList.toggle('kb-open', offset > 60);
    };
    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('kalorie-sw-update', onSwUpdate);
    const timersMap = undoTimersRef.current;

    return () => {
      cancelled = true;
      if (silentTimer !== null) {
        clearTimeout(silentTimer);
        silentTimer = null;
      }
      clearInterval(clockTimer);
      for (const t of timersMap.values()) clearTimeout(t);
      timersMap.clear();
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      unsubAuth();
      unsubSync();
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      document.documentElement.classList.remove('kb-open');
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('kalorie-sw-update', onSwUpdate);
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

  // Refresh Hub active directives whenever Drive sync completes or tab returns
  useEffect(() => {
    const refresh = () => setHubDirective(loadLocalKalorieDirective());
    window.addEventListener('eco-directives-updated', refresh);
    window.addEventListener('storage', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('eco-directives-updated', refresh);
      window.removeEventListener('storage', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const effectiveProfile = useMemo<UserProfile>(() => {
    if (!hubDirective || !hubApplied || activeDate !== today) return profile;
    const adjKcal = Math.max(1300, Math.round(profile.targets.kcal + hubDirective.kcalDelta));
    const adjCarbs = Math.max(50, Math.round(profile.targets.carbs_g + hubDirective.carbsDeltaG));
    const adjProtein = Math.max(profile.targets.protein_g, hubDirective.proteinFloorG || 0);
    return {
      ...profile,
      targets: {
        ...profile.targets,
        kcal: adjKcal,
        carbs_g: adjCarbs,
        protein_g: adjProtein,
      },
    };
  }, [profile, hubDirective, hubApplied, activeDate, today]);

  // Debounced local ecosystem signal snapshot (always keeps eco_signal_kalorie fresh)
  useEffect(() => {
    if (!loadedRef.current) return;
    const t = setTimeout(() => {
      const signal = buildKalorieSignal({ date: today, allEntries, profile, nowMs: Date.now() });
      saveLocalKalorieSignal(signal);
    }, 1500);
    return () => clearTimeout(t);
  }, [today, allEntries, profile]);

  // Stable signature so the 60s clock tick does NOT re-run catalog.search() or rescan history
  const entriesSignature = useMemo(() => {
    let maxUpdated = 0;
    for (const e of allEntries) {
      if (e.updatedAtMs > maxUpdated) maxUpdated = e.updatedAtMs;
    }
    return `${allEntries.length}:${maxUpdated}`;
  }, [allEntries]);

  const consumptionKey = useMemo(
    () =>
      `${today}:${entriesSignature}:${profile.updatedAtMs}:${profile.targets.kcal}:${profile.targets.protein_g}:${profile.targets.carbs_g}:${profile.targets.fat_g}:${profile.targets.fiber_g}:${profile.targets.sodium_max_mg}:${profile.targets.caffeine_max_mg}`,
    [today, entriesSignature, profile],
  );
  const consumptionCacheRef = useRef<{
    key: string;
    value: ReturnType<typeof computeConsumptionProfile>;
  } | null>(null);
  const consumptionProfile = useMemo(() => {
    if (consumptionCacheRef.current && consumptionCacheRef.current.key === consumptionKey) {
      return consumptionCacheRef.current.value;
    }
    const value = computeConsumptionProfile(allEntries, profile, clockMs);
    consumptionCacheRef.current = { key: consumptionKey, value };
    return value;
  }, [consumptionKey, allEntries, profile, clockMs]);

  const boostKey = useMemo(() => {
    const hour = new Date(clockMs).getHours();
    return `${today}:${hour}:${entriesSignature}`;
  }, [today, clockMs, entriesSignature]);
  const boostCacheRef = useRef<{ key: string; map: Map<string, number> } | null>(null);
  const personalBoost = useMemo(() => {
    if (boostCacheRef.current && boostCacheRef.current.key === boostKey) {
      return boostCacheRef.current.map;
    }
    const map = personalBoostMap(allEntries, clockMs);
    boostCacheRef.current = { key: boostKey, map };
    return map;
  }, [boostKey, allEntries, clockMs]);

  const temporalSuggestions = useMemo(() => {
    const raw = computeTemporalSuggestions(allEntries, clockMs, inboxItems, 8);
    const recentCutoff = clockMs - 10 * 60_000;
    const recentlyLogged = new Set(
      allEntries.filter((e) => e.createdAtMs >= recentCutoff || e.consumedAtMs >= recentCutoff).map((e) => e.product_id),
    );
    return raw.filter((s) => !recentlyLogged.has(s.product_id)).slice(0, 5);
  }, [allEntries, inboxItems, clockMs]);
  const coOccurrenceSuggestions = useMemo(
    () => (justLoggedProductId ? computeCoOccurrenceSuggestions(allEntries, justLoggedProductId, clockMs, 3) : []),
    [allEntries, justLoggedProductId, clockMs],
  );

  // Debounced sharded fuzzy search + Polish NL parsing
  const {
    query,
    setQuery,
    searchFocused,
    setSearchFocused,
    searchHits,
    searching,
    parsedNl,
    searchInputRef,
  } = useSearch(catalog, personalBoost);

  const openProductSheet = async (
    productId: string,
    detailShardHint: string | undefined,
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge',
    nlHint?: ParsedNLEntry | null,
    fridgeItemId?: string,
  ) => {
    const found = await catalog.getProductById(productId, detailShardHint);
    if (!found) return;
    setSearchFocused(false);
    setSelectedProduct({ product: found.product, hasOverride: found.hasOverride, nlHint, source, fridgeItemId });
  };

  const handleConfirmLog = async (payload: {
    product: CatalogProduct;
    time: string;
    enteredWeightG: number;
    eatenWeightG: number;
    portionLabel?: string;
    note?: string;
    cooking?: ChronologicalLogEntry['cooking'];
    totals: ChronologicalLogEntry['totals'];
    source: 'search' | 'barcode' | 'nl' | 'habit' | 'cooccurrence' | 'fridge' | 'quick';
  }) => {
    const fridgeId = selectedProduct?.fridgeItemId;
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
      note: payload.note,
      cooking: payload.cooking,
      totals: payload.totals,
      micros_source: payload.product.micros_source,
      source: payload.source,
    });
    if (fridgeId && payload.source === 'fridge') {
      await diary.dismissInboxPurchase(fridgeId).catch(() => {});
    }
    setSelectedProduct(null);
    setQuery('');
    if (entry.product_id !== 'sys_water' && entry.product_id !== 'sys_caffeine') {
      setJustLoggedProductId(entry.product_id);
    }
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await sync.enqueueMutation('habits');
    await reloadLocal();
  };

  // 1-tap instant log for Habit / Co-occurrence suggestions (handles water, caffeine, composite meals, customFatG & lock)
  const handleOneTapSuggestion = async (
    productId: string,
    grams: number,
    cooking: ChronologicalLogEntry['cooking'] | undefined,
    source: 'habit' | 'cooccurrence' | 'fridge',
    portionLabel?: string,
  ) => {
    if (oneTapInFlightRef.current) return;
    oneTapInFlightRef.current = true;
    try {
      if (productId === 'sys_water') {
        navigator.vibrate?.(10);
        await handleQuickWater(Math.round(grams) || 250);
        return;
      }
      if (productId === 'sys_caffeine') {
        navigator.vibrate?.(10);
        await handleQuickCaffeine(80, 'Espresso');
        return;
      }
      if (productId.startsWith('meal_')) {
        const meal = compositeMeals.find((m) => m.meal_id === productId);
        if (meal) {
          navigator.vibrate?.(10);
          await diary.addEntry({
            date: activeDate,
            time: nowDateAndTime().time,
            product_id: meal.meal_id,
            ean: null,
            name: meal.name,
            brand: 'Posiłek złożony',
            store: null,
            entered_weight_g: meal.total_weight_g,
            eaten_weight_g: meal.total_weight_g,
            totals: meal.totals,
            micros_source: 'mixed',
            composite_meal_id: meal.meal_id,
            source: 'composite',
          });
          setJustLoggedProductId(meal.meal_id);
          await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
          await sync.enqueueMutation('habits');
          await reloadLocal();
          return;
        }
      }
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
        customFatG: cooking?.customFatG,
      });
      navigator.vibrate?.(10);
      await handleConfirmLog({
        product: found.product,
        time: nowDateAndTime().time,
        enteredWeightG: grams,
        eatenWeightG: calc.cookedWeightG > 0 ? calc.cookedWeightG : grams,
        portionLabel,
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
    } finally {
      oneTapInFlightRef.current = false;
    }
  };

  const handleDismissFridgeItem = async (purchaseItemId: string) => {
    await diary.dismissInboxPurchase(purchaseItemId);
    await reloadLocal();
  };

  const handleDeleteEntry = async (entry: ChronologicalLogEntry) => {
    await diary.softDeleteEntry(entry.entry_id);
    await sync.enqueueMutation('monthly_log', entry.date.slice(0, 7));
    await sync.enqueueMutation('habits');
    await reloadLocal();
    const existingTimer = undoTimersRef.current.get(entry.entry_id);
    if (existingTimer) clearTimeout(existingTimer);
    setUndoToasts((prev) => {
      const next = [...prev.filter((x) => x.entry_id !== entry.entry_id), entry];
      if (next.length > 3) {
        for (const dropped of next.slice(0, next.length - 3)) {
          const dt = undoTimersRef.current.get(dropped.entry_id);
          if (dt) {
            clearTimeout(dt);
            undoTimersRef.current.delete(dropped.entry_id);
          }
        }
        return next.slice(-3);
      }
      return next;
    });
    const timer = setTimeout(() => {
      undoTimersRef.current.delete(entry.entry_id);
      setUndoToasts((prev) => prev.filter((x) => x.entry_id !== entry.entry_id));
    }, 6000);
    undoTimersRef.current.set(entry.entry_id, timer);
  };

  const handleUndoDelete = async (entry: ChronologicalLogEntry) => {
    const timer = undoTimersRef.current.get(entry.entry_id);
    if (timer) {
      clearTimeout(timer);
      undoTimersRef.current.delete(entry.entry_id);
    }
    setUndoToasts((prev) => prev.filter((x) => x.entry_id !== entry.entry_id));
    await diary.restoreEntry(entry.entry_id);
    await sync.enqueueMutation('monthly_log', entry.date.slice(0, 7));
    await sync.enqueueMutation('habits');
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
    await sync.enqueueMutation('habits');
    await reloadLocal();
  };

  const handleCopyFromPreviousDay = async (): Promise<number> => {
    if (copyInFlightRef.current) return 0;
    copyInFlightRef.current = true;
    try {
      const targetDate = activeDate;
      const prevDate = shiftIsoDate(targetDate, -1);
      const prevEntries = await diary.getEntriesByDate(prevDate);
      if (prevEntries.length === 0) {
        showNoticeToast('Brak wpisów z poprzedniego dnia do skopiowania');
        return 0;
      }
      if (dayEntries.length > 0) {
        const dayHint = targetDate === today ? 'z wczoraj' : 'z poprzedniego dnia';
        const ok = window.confirm(
          `Masz już ${dayEntries.length} ${pluralizeWpisPl(dayEntries.length)} na ten dzień. Skopiować ${prevEntries.length} ${pluralizeWpisPl(prevEntries.length)} ${dayHint}?`,
        );
        if (!ok) return 0;
      }
      const copied = await diary.copyEntriesToDate(prevEntries, targetDate);
      await sync.enqueueMutation('monthly_log', targetDate.slice(0, 7));
      await sync.enqueueMutation('habits');
      await reloadLocal();
      showNoticeToast(`Skopiowano ${copied.length} ${pluralizeWpisPl(copied.length)}`);
      return copied.length;
    } finally {
      copyInFlightRef.current = false;
    }
  };

  const handleUpdateEntry = async (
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
  ) => {
    const cur = allEntries.find((e) => e.entry_id === entryId);
    if (!cur) return;
    const f = patch.weightChanged ? patch.scaleFactor : 1;
    const scaledMicros: Record<string, number> = {};
    for (const [k, v] of Object.entries(cur.totals.micros ?? {})) {
      if (typeof v === 'number') scaledMicros[k] = Math.round(v * f * 1000) / 1000;
    }
    const nextCooking =
      cur.cooking && patch.weightChanged
        ? {
            ...cur.cooking,
            rawWeightG: Math.round(cur.cooking.rawWeightG * f * 10) / 10,
            cookedWeightG: Math.round(cur.cooking.cookedWeightG * f * 10) / 10,
            absorbedFatG:
              cur.cooking.customFatG !== undefined
                ? cur.cooking.absorbedFatG
                : Math.round(cur.cooking.absorbedFatG * f * 10) / 10,
            breadingG: Math.round(cur.cooking.breadingG * f * 10) / 10,
          }
        : cur.cooking;

    await diary.updateEntry(entryId, {
      date: patch.date,
      time: patch.time,
      note: patch.note,
      entered_weight_g: patch.weightChanged ? Math.round(cur.entered_weight_g * f * 10) / 10 : cur.entered_weight_g,
      eaten_weight_g: patch.weightChanged ? Math.round(patch.weightG * 10) / 10 : cur.eaten_weight_g,
      cooking: nextCooking,
      totals: {
        kcal: Math.round(patch.kcal * 10) / 10,
        protein_g: Math.round(patch.protein_g * 10) / 10,
        carbs_g: Math.round(patch.carbs_g * 10) / 10,
        sugars_g: Math.round(cur.totals.sugars_g * f * 10) / 10,
        fiber_g: Math.round(cur.totals.fiber_g * f * 10) / 10,
        fat_g: Math.round(patch.fat_g * 10) / 10,
        saturated_fat_g: Math.round(cur.totals.saturated_fat_g * f * 10) / 10,
        salt_g: Math.round(cur.totals.salt_g * f * 100) / 100,
        micros: scaledMicros,
      },
    });
    const oldMonth = cur.date.slice(0, 7);
    const newMonth = patch.date.slice(0, 7);
    await sync.enqueueMutation('monthly_log', oldMonth);
    if (newMonth !== oldMonth) await sync.enqueueMutation('monthly_log', newMonth);
    await sync.enqueueMutation('habits');
    await reloadLocal();
  };

  const handleQuickWater = async (ml: number) => {
    await diary.logQuickWater(ml, activeDate);
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await sync.enqueueMutation('habits');
    await reloadLocal();
  };

  const handleQuickCaffeine = async (mg: number, label: string) => {
    await diary.logQuickCaffeine(mg, label, 60, activeDate);
    await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
    await sync.enqueueMutation('habits');
    await reloadLocal();
  };

  const handleSaveOverride = async (productId: string, patch: ProductOverride['patch']) => {
    if (selectedProduct?.product.source === 'openfoodfacts_live') {
      await catalog.saveCustomProduct(selectedProduct.product);
      await sync.enqueueMutation('custom_products');
    }
    const savedOv = await catalog.saveOverride(productId, patch);
    await sync.enqueueMutation('overrides');
    const updated = await catalog.getProductById(productId);
    if (selectedProduct) {
      const nextProd = updated?.product ?? applyProductOverride(selectedProduct.product, savedOv);
      setSelectedProduct({ ...selectedProduct, product: nextProd, hasOverride: true });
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const anyModalOpen =
    showBarcode ||
    showAddMenu ||
    selectedProduct !== null ||
    editingEntry !== null ||
    customModal !== null ||
    mealDescModal !== null ||
    showComposite ||
    showTrends ||
    showSettings;
  const showOverlay = !anyModalOpen && (searchFocused || query.trim().length > 0);

  const handleGoogleSignIn = () => {
    // Synchronous invocation directly inside click handler for iOS Safari popup policy
    void auth
      .requestAccessTokenSync('')
      .then(() => sync.syncNow({ pullAllMonths: true }))
      .then(() => reloadLocal())
      .catch(() => {});
  };

  const handleSyncPillClick = () => {
    if (!authState.clientId) {
      setShowSettings(true);
      return;
    }
    if (authState.status === 'signed_in') {
      void sync.syncNow({ forceRetry: true, pullAllMonths: true }).then(() => reloadLocal()).catch(() => {});
      return;
    }
    // 1-tap synchronous Drive reconnect right from the top bar!
    handleGoogleSignIn();
  };

  return (
    <div className="app-shell">
      {/* Non-destructive SW update toast */}
      {swUpdateReg && (
        <div className="sw-update-toast" role="status" data-testid="sw-update-toast">
          <span>Dostępna nowa wersja aplikacji</span>
          <button
            type="button"
            className="toast-undo"
            onClick={() => {
              (window as { __kalorieUserSwReload?: boolean }).__kalorieUserSwReload = true;
              swUpdateReg.waiting?.postMessage({ type: 'SKIP_WAITING' });
              setSwUpdateReg(null);
            }}
          >
            Odśwież
          </button>
          <button
            type="button"
            aria-label="Zamknij powiadomienie"
            style={{ color: 'var(--text-muted)', fontSize: 16, padding: '0 4px' }}
            onClick={() => setSwUpdateReg(null)}
          >
            ×
          </button>
        </div>
      )}

      <MacroHeader
        date={activeDate}
        today={today}
        isToday={activeDate === today}
        entries={dayEntries}
        profile={effectiveProfile}
        authState={authState}
        syncStatus={syncStatus}
        hubDirective={activeDate === today ? hubDirective : null}
        hubApplied={hubApplied}
        onToggleHub={() => setHubApplied((v) => !v)}
        onShiftDate={(d) => switchActiveDate((cur) => shiftIsoDate(cur, d))}
        onSelectDate={(iso) => switchActiveDate(iso)}
        onJumpToday={() => switchActiveDate(today)}
        onQuickWater={(ml) => void handleQuickWater(ml)}
        onQuickCaffeine={(mg, label) => void handleQuickCaffeine(mg, label)}
        onSyncPillClick={handleSyncPillClick}
        onOpenTrends={() => setShowTrends(true)}
        onOpenSettings={() => setShowSettings(true)}
      />

      <main className="main-content">
        <SuggestionsStrip
          coOccurrenceSuggestions={coOccurrenceSuggestions}
          temporalSuggestions={temporalSuggestions}
          inboxItems={inboxItems}
          onOneTapSuggestion={(id, g, c, s, pl) => void handleOneTapSuggestion(id, g, c, s, pl)}
          onOpenFridgeItem={(item) => {
            if (item.product_id) {
              void openProductSheet(item.product_id, undefined, 'fridge', null, item.purchase_item_id);
            } else {
              setQuery(`${item.name} ${item.store}`);
              setSearchFocused(true);
            }
          }}
          onDismissFridgeItem={(id) => void handleDismissFridgeItem(id)}
        />

        <TimelineList
          entries={dayEntries}
          onSelectEntry={setEditingEntry}
          onDeleteEntry={(e) => void handleDeleteEntry(e)}
          onDuplicateEntry={(e) => void handleDuplicateEntry(e)}
          onQuickDescribe={() => setMealDescModal({ initialText: '' })}
          onQuickScan={() => setShowBarcode(true)}
          onCopyYesterday={() => void handleCopyFromPreviousDay()}
          copyYesterdayLabel={activeDate === today ? 'Kopiuj wczoraj' : 'Kopiuj z poprzedniego dnia'}
        />
      </main>

      {showOverlay && (
        <SearchOverlay
          query={query}
          parsedNl={parsedNl}
          searching={searching}
          searchHits={searchHits}
          onOpenMealDesc={(initialText) => {
            setSearchFocused(false);
            setMealDescModal({ initialText });
          }}
          onOpenCustomModal={(name) => {
            setSearchFocused(false);
            setCustomModal({ name });
          }}
          onSelectHit={(id, shard) =>
            void openProductSheet(id, shard, parsedNl ? 'nl' : 'search', parsedNl)
          }
        />
      )}

      <BottomBar
        query={query}
        showOverlay={showOverlay}
        searchInputRef={searchInputRef}
        onQueryChange={setQuery}
        onSearchFocus={() => setSearchFocused(true)}
        onClearSearch={() => {
          setQuery('');
          setSearchFocused(false);
          searchInputRef.current?.blur();
        }}
        onSubmitSearch={() => {
          const q = query.trim();
          if (!q) return;
          if (isMultiIngredientDescription(q)) {
            setSearchFocused(false);
            setMealDescModal({ initialText: q });
          } else if (searchHits.length > 0) {
            const top = searchHits[0].entry;
            void openProductSheet(top.id, top.d, parsedNl ? 'nl' : 'search', parsedNl);
          }
        }}
        onOpenBarcode={() => {
          setQuery('');
          setSearchFocused(false);
          setShowBarcode(true);
        }}
        onOpenAddMenu={() => {
          setSearchFocused(false);
          setShowAddMenu(true);
        }}
      />

      {showAddMenu && (
        <QuickAddMenuSheet
          compositeMealsCount={compositeMeals.length}
          onClose={() => setShowAddMenu(false)}
          onDescribeMeal={() => {
            setShowAddMenu(false);
            setMealDescModal({ initialText: query.trim() });
          }}
          onCustomProduct={() => {
            setShowAddMenu(false);
            setCustomModal({ name: query.trim() });
          }}
          onCompositeMeals={() => {
            setShowAddMenu(false);
            setShowComposite(true);
          }}
          onCopyYesterday={() => {
            setShowAddMenu(false);
            void handleCopyFromPreviousDay();
          }}
          copyYesterdayLabel={activeDate === today ? 'Kopiuj wczoraj' : 'Kopiuj z poprzedniego dnia'}
          onQuickWater={(ml) => {
            setShowAddMenu(false);
            void handleQuickWater(ml);
          }}
          onQuickCaffeine={(mg, label) => {
            setShowAddMenu(false);
            void handleQuickCaffeine(mg, label);
          }}
        />
      )}

      {selectedProduct && (
        <ProductLogSheet
          product={selectedProduct.product}
          hasOverride={selectedProduct.hasOverride}
          culinaryRef={culinaryRef}
          nlHint={selectedProduct.nlHint}
          learnedPref={consumptionProfile.preferences.get(selectedProduct.product.product_id)}
          activeDate={activeDate}
          today={today}
          logSource={selectedProduct.source}
          onClose={() => setSelectedProduct(null)}
          onConfirmLog={(p) => handleConfirmLog(p)}
          onSaveOverride={handleSaveOverride}
          onRevertOverride={handleRevertOverride}
        />
      )}

      {editingEntry && (
        <EntryEditSheet
          entry={editingEntry}
          onClose={() => setEditingEntry(null)}
          onUpdate={(id, patch) => handleUpdateEntry(id, patch)}
          onDuplicate={(e) => void handleDuplicateEntry(e)}
          onDelete={(e) => void handleDeleteEntry(e)}
        />
      )}

      <Suspense fallback={null}>
        {showBarcode && (
          <BarcodeModal
            catalog={catalog}
            onClose={() => setShowBarcode(false)}
            onFoundProduct={(prod, hasOv) => {
              setShowBarcode(false);
              setSelectedProduct({ product: prod, hasOverride: hasOv, source: 'barcode' });
            }}
            onCreateCustomWithEan={(ean) => {
              setShowBarcode(false);
              setCustomModal({ ean });
            }}
            onSearchByName={() => {
              setShowBarcode(false);
              setSearchFocused(true);
              setTimeout(() => searchInputRef.current?.focus(), 60);
            }}
          />
        )}

        {customModal !== null && (
          <CustomProductSheet
            catalog={catalog}
            initialEan={customModal.ean}
            initialName={customModal.name}
            onClose={() => setCustomModal(null)}
            onCustomProductsChanged={async () => {
              await sync.enqueueMutation('custom_products');
              await reloadLocal();
            }}
            onSave={async ({ product, saveToCatalog, directLogGrams, directTotals, note }) => {
              if (saveToCatalog) {
                await catalog.saveCustomProduct(product);
                await sync.enqueueMutation('custom_products');
              }
              if (directLogGrams !== undefined) {
                const totals = directTotals ?? scaleProduct(product, directLogGrams);
                await handleConfirmLog({
                  product,
                  time: nowDateAndTime().time,
                  enteredWeightG: directLogGrams,
                  eatenWeightG: directLogGrams,
                  note,
                  totals,
                  source: 'quick',
                });
              } else {
                setSelectedProduct({ product, hasOverride: false, source: 'search' });
              }
            }}
          />
        )}

        {mealDescModal !== null && (
          <MealDescriptionSheet
            catalog={catalog}
            initialText={mealDescModal.initialText}
            activeDate={activeDate}
            today={today}
            onClose={() => setMealDescModal(null)}
            onLogMeal={async ({ name, description, time, totalWeightG, totals, ingredients, saveAsComposite }) => {
              let compositeId: string | undefined;
              if (saveAsComposite) {
                const savedMeal = await diary.saveCompositeMeal({
                  name,
                  ingredients,
                  total_weight_g: totalWeightG,
                  totals,
                });
                compositeId = savedMeal.meal_id;
                await sync.enqueueMutation('composite_meals');
              }
              const entryPid =
                compositeId ??
                (ingredients.length === 1 ? ingredients[0].product_id : `meal_desc_${Date.now()}`);
              await diary.addEntry({
                date: activeDate,
                time,
                product_id: entryPid,
                ean: null,
                name,
                brand: `${ingredients.length} ${(() => {
                  const n = ingredients.length;
                  const mod10 = n % 10;
                  const mod100 = n % 100;
                  if (n === 1) return 'składnik';
                  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return 'składniki';
                  return 'składników';
                })()}`,
                store: null,
                entered_weight_g: totalWeightG,
                eaten_weight_g: totalWeightG,
                note: description,
                totals,
                micros_source: 'mixed',
                composite_meal_id: compositeId,
                source: 'nl',
              });
              setQuery('');
              if (ingredients.length === 1 || compositeId) {
                setJustLoggedProductId(entryPid);
              }
              await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
              await sync.enqueueMutation('habits');
              await reloadLocal();
            }}
          />
        )}

        {showComposite && (
          <CompositeMealSheet
            catalog={catalog}
            meals={compositeMeals}
            onClose={() => setShowComposite(false)}
            onSaveMeal={async (m) => {
              await diary.saveCompositeMeal(m);
              await sync.enqueueMutation('composite_meals');
              await sync.enqueueMutation('habits');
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
              setJustLoggedProductId(m.meal_id);
              await sync.enqueueMutation('monthly_log', activeDate.slice(0, 7));
              await sync.enqueueMutation('habits');
              await reloadLocal();
            }}
            onDeleteMeal={async (id) => {
              await diary.deleteCompositeMeal(id);
              await sync.enqueueMutation('composite_meals');
              await sync.enqueueMutation('habits');
              await reloadLocal();
            }}
          />
        )}

        {showTrends && <TrendsSheet profile={consumptionProfile} onClose={() => setShowTrends(false)} />}

        {showSettings && (
          <SettingsSheet
            authState={authState}
            syncStatus={syncStatus}
            settings={settings}
            userProfile={profile}
            catalog={catalog}
            onClose={() => setShowSettings(false)}
            onSaveClientId={async (cid) => {
              const clean = cid.trim();
              auth.configure(clean);
              await diary.saveSettings({ googleClientId: clean });
              await sync.enqueueMutation('settings');
              await reloadLocal();
            }}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleSignOut={() => auth.revoke()}
            onSyncNow={async () => {
              await sync.syncNow({ forceRetry: true, pullAllMonths: true });
              await reloadLocal();
            }}
            onCreateBackup={() => sync.createBackup()}
            onExportJson={handleExportJson}
            onImportBackupJson={async (txt, mode) => {
              const res = await sync.importFullBackupJson(txt, mode);
              await reloadLocal();
              return res;
            }}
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
      </Suspense>

      {(undoToasts.length > 0 || noticeToast) && (
        <div className="toast-stack" role="status" data-testid={undoToasts.length > 0 ? 'undo-toast' : 'notice-toast'}>
          {noticeToast && (
            <div
              className="toast"
              role="status"
              data-testid="notice-toast-item"
              onClick={() => {
                if (noticeTimerRef.current) {
                  clearTimeout(noticeTimerRef.current);
                  noticeTimerRef.current = null;
                }
                setNoticeToast(null);
              }}
            >
              <span style={{ fontSize: 13 }}>{noticeToast}</span>
            </div>
          )}
          {undoToasts.map((entry) => (
            <div key={entry.entry_id} className="toast">
              <span style={{ fontSize: 13 }}>Usunięto „{entry.name}”</span>
              <button type="button" className="toast-undo" onClick={() => void handleUndoDelete(entry)} data-testid="btn-undo-delete">
                Cofnij
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
