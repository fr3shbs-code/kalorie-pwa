import React, { useEffect, useState } from 'react';
import type { AppSettings, UserProfile } from '../../contracts/types';
import type { CatalogMemoryStats, CatalogRepository } from '../../storage/catalogRepo';
import type { AuthState } from '../../sync/gisAuth';
import type { SyncStatus } from '../../sync/syncEngine';
import { CloseIcon, GoogleLogoIcon } from '../Icons';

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
  const [inboxMsg, setInboxMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [memStats, setMemStats] = useState<CatalogMemoryStats | null>(null);
  const [manifestTotal, setManifestTotal] = useState<number | null>(null);
  const clientIdInitializedRef = React.useRef(Boolean(settings.googleClientId || authState.clientId));
  const lastSavedClientIdRef = React.useRef((settings.googleClientId || authState.clientId || '').trim());
  const timersRef = React.useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const scheduleTimer = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
  };

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (clientIdInitializedRef.current) return;
    const incoming = settings.googleClientId || authState.clientId || '';
    if (incoming) {
      setClientId(incoming);
      lastSavedClientIdRef.current = incoming.trim();
      clientIdInitializedRef.current = true;
    }
  }, [settings.googleClientId, authState.clientId]);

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
    scheduleTimer(() => setTargetsSaved(false), 2500);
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

  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  const handleForceAppUpdate = async () => {
    setUpdateMsg(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setUpdateMsg('Brak połączenia z internetem — nie można odświeżyć aplikacji offline.');
      return;
    }
    try {
      let swUpdateOk = true;
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        if (regs.length > 0) {
          const results = await Promise.all(
            regs.map((r) =>
              r.update().then(
                () => true,
                () => false,
              ),
            ),
          );
          swUpdateOk = results.some(Boolean);
        }
        const pendingWorker =
          regs.find((r) => r.waiting)?.waiting ?? regs.find((r) => r.installing)?.installing;
        if (pendingWorker) {
          const activateAndReload = async (sw: ServiceWorker) => {
            if (swUpdateOk && 'caches' in window) {
              const keys = await caches.keys();
              await Promise.all(keys.map((k) => caches.delete(k)));
            }
            let reloaded = false;
            const reloadOnce = () => {
              if (reloaded) return;
              reloaded = true;
              window.location.reload();
            };
            (window as { __kalorieUserSwReload?: boolean }).__kalorieUserSwReload = true;
            navigator.serviceWorker.addEventListener('controllerchange', reloadOnce, { once: true });
            sw.postMessage({ type: 'SKIP_WAITING' });
            scheduleTimer(reloadOnce, 2500);
          };
          if (pendingWorker.state === 'installed') {
            await activateAndReload(pendingWorker);
            return;
          }
          pendingWorker.addEventListener('statechange', () => {
            if (pendingWorker.state === 'installed') {
              void activateAndReload(pendingWorker);
            }
          });
          setUpdateMsg('Pobieranie nowej wersji aplikacji...');
          return;
        }
      }
      if (!swUpdateOk) {
        const confirmed = window.confirm(
          'Nie udało się sprawdzić aktualizacji Service Workera. Mimo to wyczyścić pamięć podręczną i przeładować aplikację?',
        );
        if (!confirmed) {
          setUpdateMsg('Aktualizacja nie powiodła się — zachowano bieżącą pamięć podręczną.');
          return;
        }
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      window.location.reload();
    } catch (err) {
      setUpdateMsg(`Nie udało się odświeżyć: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const commitClientId = (raw: string, explicitSave = false): void => {
    const trimmed = raw.trim();
    if (!explicitSave && !trimmed) return;
    if (trimmed === lastSavedClientIdRef.current) {
      if (explicitSave) {
        setClientIdSaved(true);
        scheduleTimer(() => setClientIdSaved(false), 2500);
      }
      return;
    }
    const prev = lastSavedClientIdRef.current;
    lastSavedClientIdRef.current = trimmed;
    void onSaveClientId(trimmed)
      .then(() => {
        setClientIdSaved(true);
        scheduleTimer(() => setClientIdSaved(false), 2500);
      })
      .catch(() => {
        if (lastSavedClientIdRef.current === trimmed) {
          lastSavedClientIdRef.current = prev;
        }
      });
  };

  const handleImportInbox = async () => {
    setInboxMsg(null);
    try {
      const res = await onImportInboxJson(inboxJson);
      setInboxMsg({
        kind: 'ok',
        text: `Zaimportowano ${res.imported} pozycji (dopasowano ${res.resolvedCount} do katalogu).`,
      });
      setInboxJson('');
    } catch (err) {
      setInboxMsg({
        kind: 'err',
        text: `Błąd JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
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
            <span className="badge" data-testid="app-version-badge">v14</span>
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
                  commitClientId(clientId, false);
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
                  placeholder="Client ID z Google Cloud…"
                  value={clientId}
                  onChange={(e) => {
                    clientIdInitializedRef.current = true;
                    setClientId(e.target.value);
                    setClientIdSaved(false);
                  }}
                  onBlur={() => commitClientId(clientId, false)}
                  data-testid="input-client-id"
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => commitClientId(clientId, true)}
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
                {inboxMsg && (
                  <div className={`alert-box ${inboxMsg.kind === 'err' ? 'danger' : 'success'}`}>
                    {inboxMsg.text}
                  </div>
                )}
                <button type="button" className="btn btn-secondary btn-sm" disabled={!inboxJson.trim()} onClick={() => void handleImportInbox()} data-testid="btn-import-inbox">
                  Importuj zakupy do lodówki
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, color: 'var(--text-muted)', paddingTop: 10, borderTop: '1px solid var(--hairline)' }} data-testid="memory-diagnostics">
                {memStats && (
                  <>
                    <strong style={{ color: 'var(--text)', fontSize: 13 }}>Pamięć i baza produktów</strong>
                    <span>Produkty w bazie: <strong>{manifestTotal?.toLocaleString('pl-PL') ?? '—'}</strong></span>
                    <span>
                      RAM (LRU): <strong>{(memStats.inMemoryBytes / 1024).toFixed(0)} KB</strong> / {(memStats.maxRamBytes / 1024 / 1024).toFixed(0)} MB
                      {' '}(search: {memStats.inMemoryShards.search}, details: {memStats.inMemoryShards.details}, ean: {memStats.inMemoryShards.ean})
                    </span>
                    <span>
                      IndexedDB cache: <strong>{(memStats.idbShardBytes / 1024).toFixed(0)} KB</strong> / {(memStats.maxIdbBytes / 1024 / 1024).toFixed(0)} MB ({memStats.idbShardCount} shardów)
                    </span>
                  </>
                )}
                {updateMsg && <div className="alert-box danger" style={{ marginTop: 4 }}>{updateMsg}</div>}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ width: '100%', marginTop: 6 }}
                  onClick={() => void handleForceAppUpdate()}
                >
                  Odśwież wersję aplikacji (bez utraty danych)
                </button>
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
};
