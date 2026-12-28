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
  private pendingResolve: ((token: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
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
    const storedClientId = this.persistSession ? safeGetStorage(CLIENT_ID_KEY) ?? '' : '';
    const cid = (opts.initialClientId ?? storedClientId ?? envClientId ?? '').trim();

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
      } else {
        safeRemoveStorage(SESSION_KEY);
      }
    } catch {
      safeRemoveStorage(SESSION_KEY);
    }
  }

  private saveSessionToStorage(): void {
    if (!this.persistSession) return;
    if (this.cachedAccessToken && this.tokenExpiryTime > Date.now()) {
      safeSetStorage(SESSION_KEY, JSON.stringify({ token: this.cachedAccessToken, expiresAtMs: this.tokenExpiryTime }));
      safeSetStorage(CONNECTED_KEY, '1');
    } else {
      safeRemoveStorage(SESSION_KEY);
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
      if (this.persistSession) safeRemoveStorage(SESSION_KEY);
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
      if (this.persistSession) safeRemoveStorage(SESSION_KEY);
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
        if (resp.error || !resp.access_token) {
          if (wasSilent) {
            // Silent background refresh failed (e.g. Safari ITP) — do not show scary error
            this.status = this.wasPreviouslyConnected() ? 'expired' : 'signed_out';
            this.errorMessage = null;
            this.emit();
            this.pendingReject?.(new Error('silent_refresh_failed'));
            this.pendingResolve = null;
            this.pendingReject = null;
            return;
          }
          this.status = 'error';
          this.errorMessage = resp.error_description || resp.error || 'Autoryzacja Google nie powiodła się.';
          this.emit();
          this.pendingReject?.(new Error(this.errorMessage));
          this.pendingResolve = null;
          this.pendingReject = null;
          return;
        }
        const ttlSec = Math.max(60, Number(resp.expires_in) || 3600);
        this.cachedAccessToken = resp.access_token;
        this.tokenExpiryTime = Date.now() + ttlSec * 1000;
        this.status = 'signed_in';
        this.errorMessage = null;
        this.saveSessionToStorage();
        this.emit();
        this.pendingResolve?.(resp.access_token);
        this.pendingResolve = null;
        this.pendingReject = null;
      },
      error_callback: (err) => {
        const wasSilent = this.silentAttemptInFlight;
        this.silentAttemptInFlight = false;
        if (wasSilent) {
          this.status = this.wasPreviouslyConnected() ? 'expired' : 'signed_out';
          this.errorMessage = null;
          this.emit();
          this.pendingReject?.(new Error('silent_refresh_failed'));
          this.pendingResolve = null;
          this.pendingReject = null;
          return;
        }
        this.status = this.cachedAccessToken ? 'signed_in' : 'error';
        this.errorMessage = err.type === 'popup_closed'
          ? 'Zamknięto okno logowania Google.'
          : err.type === 'popup_failed_to_open'
            ? 'Przeglądarka zablokowała okno logowania Google. Zezwól na wyskakujące okna.'
            : err.message || `Błąd GIS: ${err.type}`;
        this.emit();
        this.pendingReject?.(new Error(this.errorMessage));
        this.pendingResolve = null;
        this.pendingReject = null;
      },
    });
    return this.tokenClient;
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
      this.status = 'error';
      this.errorMessage = 'Skrypt Google Identity Services nie jest załadowany (sprawdź połączenie z internetem).';
      this.emit();
      return Promise.reject(new Error(this.errorMessage));
    }
    this.silentAttemptInFlight = prompt === 'none';
    if (!this.silentAttemptInFlight) {
      this.status = 'authenticating';
      this.errorMessage = null;
      this.emit();
    }
    return new Promise<string>((resolve, reject) => {
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      client.requestAccessToken({ prompt });
    });
  }

  /**
   * Attempts a zero-UI silent token refresh (`prompt: 'none'`) when the user
   * previously connected Google Drive and the 1-hour token expired.
   */
  trySilentRefresh(): Promise<string | null> {
    if (!this.clientId || !this.wasPreviouslyConnected()) return Promise.resolve(null);
    const existing = this.getValidAccessToken();
    if (existing) return Promise.resolve(existing);
    if (!this.tryInitTokenClient()) return Promise.resolve(null);
    return this.requestAccessTokenSync('none').catch(() => null);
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
    if (Date.now() >= this.tokenExpiryTime - TOKEN_EXPIRY_BUFFER_MS) {
      this.cachedAccessToken = null;
      this.tokenExpiryTime = 0;
      if (this.persistSession) safeRemoveStorage(SESSION_KEY);
      this.status = 'expired';
      this.emit();
      return null;
    }
    return this.cachedAccessToken;
  }

  /** Called on HTTP 401 from Drive API — clears cached token and prompts re-auth. */
  clearAccessToken(reason = 'Sesja Google wygasła. Kliknij „Połącz Drive”, aby odświeżyć.'): void {
    this.cachedAccessToken = null;
    this.tokenExpiryTime = 0;
    if (this.persistSession) safeRemoveStorage(SESSION_KEY);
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
