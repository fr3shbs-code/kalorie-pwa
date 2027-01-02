/**
 * Pure client-side Google Identity Services (GIS) OAuth2 Token Client.
 *
 * Features:
 *  - `requestAccessTokenSync()` invokes `tokenClient.requestAccessToken()` synchronously
 *    inside a user tap handler so iOS Safari does not block the popup.
 *  - 5-minute safety buffer before expiry (`TOKEN_EXPIRY_BUFFER_MS`).
 *  - Optional `persistSession` (enabled in PWA per user preference) caches the short-lived
 *    1h token across reloads/PWA restarts so reopening the app within 1h stays connected,
 *    plus `trySilentRefresh()` attempts a background `prompt: 'none'` refresh when expired.
 */

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000;

const SESSION_KEY = 'kalorie_gis_session_v1';
const CONNECTED_KEY = 'kalorie_gis_connected_v1';
const CLIENT_ID_KEY = 'kalorie_gis_client_id_v1';
const ECO_DRIVE_TOKEN_KEY = 'eco_drive_access_token';

export interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

export interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

export interface GisNamespace {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        callback: (resp: GisTokenResponse) => void;
        error_callback?: (err: { type: string; message?: string }) => void;
      }) => GisTokenClient;
      revoke: (token: string, done?: () => void) => void;
    };
  };
}

export type AuthStatus = 'unconfigured' | 'signed_out' | 'authenticating' | 'signed_in' | 'expired' | 'error';

export interface AuthState {
  status: AuthStatus;
  clientId: string;
  expiresAtMs: number | null;
  errorMessage: string | null;
  wasConnected: boolean;
}

type Listener = (state: AuthState) => void;

function safeGetStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, val: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {
    // ignore private mode quota errors
  }
}

function safeRemoveStorage(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export class GisAuthService {
  private cachedAccessToken: string | null = null;
  private tokenExpiryTime = 0;

  private clientId = '';
  private tokenClient: GisTokenClient | null = null;
  private status: AuthStatus = 'unconfigured';
  private errorMessage: string | null = null;
  private silentAttemptInFlight = false;
  private pendingWaiters: Array<{ resolve: (token: string) => void; reject: (err: Error) => void }> = [];
  private requestInFlight = false;
  private scriptLoadPromise: Promise<boolean> | null = null;
  private listeners = new Set<Listener>();
  private readonly getGoogle: () => GisNamespace | undefined;
  private readonly persistSession: boolean;

  constructor(opts: { getGoogle?: () => GisNamespace | undefined; initialClientId?: string; persistSession?: boolean } = {}) {
    this.getGoogle = opts.getGoogle ?? (() => (globalThis as { google?: GisNamespace }).google);
    this.persistSession = opts.persistSession ?? false;

    const envClientId =
      typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string> }).env?.VITE_GOOGLE_CLIENT_ID
        ? (import.meta as { env?: Record<string, string> }).env!.VITE_GOOGLE_CLIENT_ID
        : '';
    const storedClientId = this.persistSession ? (safeGetStorage(CLIENT_ID_KEY) ?? '').trim() : '';
    const cid = (opts.initialClientId ?? '').trim() || storedClientId || envClientId.trim();

    if (this.persistSession) {
      this.restoreSessionFromStorage();
    }
    if (cid) this.configure(cid);
  }

  private restoreSessionFromStorage(): void {
    const raw = safeGetStorage(SESSION_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { token?: string; expiresAtMs?: number };
      if (parsed.token && parsed.expiresAtMs && Date.now() < parsed.expiresAtMs - TOKEN_EXPIRY_BUFFER_MS) {
        this.cachedAccessToken = parsed.token;
        this.tokenExpiryTime = parsed.expiresAtMs;
        this.status = 'signed_in';
        safeSetStorage(ECO_DRIVE_TOKEN_KEY, parsed.token);
      } else {
        safeRemoveStorage(SESSION_KEY);
        safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
      }
    } catch {
      safeRemoveStorage(SESSION_KEY);
      safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
    }
  }

  private saveSessionToStorage(): void {
    if (!this.persistSession) return;
    if (this.cachedAccessToken && this.tokenExpiryTime > Date.now()) {
      safeSetStorage(SESSION_KEY, JSON.stringify({ token: this.cachedAccessToken, expiresAtMs: this.tokenExpiryTime }));
      safeSetStorage(CONNECTED_KEY, '1');
      safeSetStorage(ECO_DRIVE_TOKEN_KEY, this.cachedAccessToken);
    } else {
      safeRemoveStorage(SESSION_KEY);
      safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
    }
  }

  wasPreviouslyConnected(): boolean {
    return this.persistSession && safeGetStorage(CONNECTED_KEY) === '1';
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.getAuthState());
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.getAuthState();
    for (const fn of this.listeners) fn(snap);
  }

  getAuthState(): AuthState {
    if (this.cachedAccessToken && Date.now() >= this.tokenExpiryTime - TOKEN_EXPIRY_BUFFER_MS) {
      this.cachedAccessToken = null;
      this.tokenExpiryTime = 0;
      if (this.persistSession) {
        safeRemoveStorage(SESSION_KEY);
        safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
      }
      this.status = 'expired';
    }
    return {
      status: this.status,
      clientId: this.clientId,
      expiresAtMs: this.cachedAccessToken ? this.tokenExpiryTime : null,
      errorMessage: this.errorMessage,
      wasConnected: this.wasPreviouslyConnected(),
    };
  }

  configure(clientId: string): boolean {
    const trimmed = clientId.trim();
    const changed = trimmed !== this.clientId;
    this.clientId = trimmed;
    if (changed) this.tokenClient = null;
    this.errorMessage = null;
    if (this.persistSession) {
      if (trimmed) safeSetStorage(CLIENT_ID_KEY, trimmed);
      else safeRemoveStorage(CLIENT_ID_KEY);
    }
    if (!trimmed) {
      this.cachedAccessToken = null;
      this.tokenExpiryTime = 0;
      if (this.persistSession) {
        safeRemoveStorage(SESSION_KEY);
        safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
      }
      this.status = 'unconfigured';
      this.emit();
      return false;
    }
    const valid = !!this.getValidAccessToken();
    this.status = valid ? 'signed_in' : this.wasPreviouslyConnected() ? 'expired' : 'signed_out';
    this.tryInitTokenClient();
    this.emit();
    return !!this.tokenClient;
  }

  private tryInitTokenClient(): GisTokenClient | null {
    if (this.tokenClient) return this.tokenClient;
    if (!this.clientId) return null;
    const oauth2 = this.getGoogle()?.accounts?.oauth2;
    if (!oauth2) return null;

    this.tokenClient = oauth2.initTokenClient({
      client_id: this.clientId,
      scope: DRIVE_SCOPE,
      callback: (resp: GisTokenResponse) => {
        const wasSilent = this.silentAttemptInFlight;
        this.silentAttemptInFlight = false;
        this.requestInFlight = false;
        const waiters = this.pendingWaiters.splice(0);
        if (resp.error || !resp.access_token) {
          if (wasSilent) {
            // Silent background refresh failed (e.g. Safari ITP) — do not show scary error
            this.status = this.wasPreviouslyConnected() ? 'expired' : 'signed_out';
            this.errorMessage = null;
            this.emit();
            const err = new Error('silent_refresh_failed');
            for (const w of waiters) w.reject(err);
            return;
          }
          this.status = 'error';
          this.errorMessage = resp.error_description || resp.error || 'Autoryzacja Google nie powiodła się.';
          this.emit();
          const err = new Error(this.errorMessage);
          for (const w of waiters) w.reject(err);
          return;
        }
        const ttlSec = Math.max(60, Number(resp.expires_in) || 3600);
        this.cachedAccessToken = resp.access_token;
        this.tokenExpiryTime = Date.now() + ttlSec * 1000;
        this.status = 'signed_in';
        this.errorMessage = null;
        this.saveSessionToStorage();
        this.emit();
        for (const w of waiters) w.resolve(resp.access_token);
      },
      error_callback: (err) => {
        const wasSilent = this.silentAttemptInFlight;
        this.silentAttemptInFlight = false;
        this.requestInFlight = false;
        const waiters = this.pendingWaiters.splice(0);
        if (wasSilent) {
          this.status = this.wasPreviouslyConnected() ? 'expired' : 'signed_out';
          this.errorMessage = null;
          this.emit();
          const e = new Error('silent_refresh_failed');
          for (const w of waiters) w.reject(e);
          return;
        }
        this.status = this.cachedAccessToken ? 'signed_in' : 'error';
        this.errorMessage = err.type === 'popup_closed'
          ? 'Zamknięto okno logowania Google.'
          : err.type === 'popup_failed_to_open'
            ? 'Przeglądarka zablokowała okno logowania Google. Zezwól na wyskakujące okna.'
            : err.message || `Błąd GIS: ${err.type}`;
        this.emit();
        const e = new Error(this.errorMessage);
        for (const w of waiters) w.reject(e);
      },
    });
    return this.tokenClient;
  }

  /** Dynamically injects the GIS script if the app booted offline and came back online. */
  ensureScriptLoaded(): Promise<boolean> {
    if (this.getGoogle()?.accounts?.oauth2) return Promise.resolve(true);
    if (typeof document === 'undefined') return Promise.resolve(false);
    if (this.scriptLoadPromise) return this.scriptLoadPromise;
    this.scriptLoadPromise = new Promise<boolean>((resolve) => {
      const existing = document.querySelector<HTMLScriptElement>('script[src*="accounts.google.com/gsi/client"]');
      if (existing) {
        const finish = () => {
          this.scriptLoadPromise = null;
          resolve(!!this.getGoogle()?.accounts?.oauth2);
        };
        existing.addEventListener('load', finish, { once: true });
        existing.addEventListener('error', () => {
          this.scriptLoadPromise = null;
          resolve(false);
        }, { once: true });
        setTimeout(finish, 4000);
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        this.scriptLoadPromise = null;
        this.tryInitTokenClient();
        resolve(!!this.getGoogle()?.accounts?.oauth2);
      };
      script.onerror = () => {
        this.scriptLoadPromise = null;
        resolve(false);
      };
      document.head.appendChild(script);
    });
    return this.scriptLoadPromise;
  }

  /**
   * MUST be called synchronously inside a button click/tap handler on iOS Safari.
   */
  requestAccessTokenSync(prompt: '' | 'consent' | 'select_account' | 'none' = ''): Promise<string> {
    if (!this.clientId) {
      this.status = 'unconfigured';
      this.errorMessage = 'Najpierw wpisz swój Google Client ID w ustawieniach.';
      this.emit();
      return Promise.reject(new Error(this.errorMessage));
    }
    const client = this.tryInitTokenClient();
    if (!client) {
      void this.ensureScriptLoaded();
      this.status = 'error';
      this.errorMessage = 'Skrypt Google Identity Services ładuje się lub brak połączenia z internetem — spróbuj ponownie za chwilę.';
      this.emit();
      return Promise.reject(new Error(this.errorMessage));
    }

    const promise = new Promise<string>((resolve, reject) => {
      this.pendingWaiters.push({ resolve, reject });
    });

    if (this.requestInFlight) {
      return promise;
    }

    this.requestInFlight = true;
    this.silentAttemptInFlight = prompt === 'none';
    if (!this.silentAttemptInFlight) {
      this.status = 'authenticating';
      this.errorMessage = null;
      this.emit();
    }
    client.requestAccessToken({ prompt });
    return promise;
  }

  /**
   * Attempts a zero-UI silent token refresh (`prompt: 'none'`) when the user
   * previously connected Google Drive and the 1-hour token expired.
   */
  async trySilentRefresh(): Promise<string | null> {
    if (!this.clientId || !this.wasPreviouslyConnected()) return null;
    const existing = this.getValidAccessToken();
    if (existing) return existing;
    if (!this.tryInitTokenClient()) {
      const loaded = await this.ensureScriptLoaded();
      if (!loaded || !this.tryInitTokenClient()) return null;
    }
    return this.requestAccessTokenSync('none').catch(() => null);
  }

  /** Checks token expiration and notifies subscribers immediately if expired. */
  checkExpiry(): boolean {
    if (!this.cachedAccessToken) return this.status === 'expired';
    if (Date.now() >= this.tokenExpiryTime - TOKEN_EXPIRY_BUFFER_MS) {
      this.cachedAccessToken = null;
      this.tokenExpiryTime = 0;
      if (this.persistSession) {
        safeRemoveStorage(SESSION_KEY);
        safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
      }
      this.status = 'expired';
      this.emit();
      return true;
    }
    return false;
  }

  /** Test/dev helper to inject an in-memory token without popping a browser dialog. */
  setTokenForTesting(token: string, expiresInSec = 3600): void {
    this.cachedAccessToken = token;
    this.tokenExpiryTime = Date.now() + expiresInSec * 1000;
    this.status = 'signed_in';
    this.errorMessage = null;
    this.saveSessionToStorage();
    this.emit();
  }

  getValidAccessToken(): string | null {
    if (!this.cachedAccessToken) return null;
    if (this.checkExpiry()) return null;
    return this.cachedAccessToken;
  }

  /** Called on HTTP 401 from Drive API — clears cached token and prompts re-auth. */
  clearAccessToken(reason = 'Sesja Google wygasła. Kliknij „Połącz Drive”, aby odświeżyć.'): void {
    this.cachedAccessToken = null;
    this.tokenExpiryTime = 0;
    if (this.persistSession) {
      safeRemoveStorage(SESSION_KEY);
      safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
    }
    this.status = this.clientId ? 'expired' : 'unconfigured';
    this.errorMessage = reason;
    this.emit();
  }

  revoke(): void {
    const token = this.cachedAccessToken;
    this.cachedAccessToken = null;
    this.tokenExpiryTime = 0;
    if (this.persistSession) {
      safeRemoveStorage(SESSION_KEY);
      safeRemoveStorage(CONNECTED_KEY);
      safeRemoveStorage(ECO_DRIVE_TOKEN_KEY);
    }
    this.status = this.clientId ? 'signed_out' : 'unconfigured';
    this.errorMessage = null;
    if (token) {
      try {
        this.getGoogle()?.accounts?.oauth2?.revoke(token, () => {});
      } catch {
        // ignore network errors during local logout
      }
    }
    this.emit();
  }
}
