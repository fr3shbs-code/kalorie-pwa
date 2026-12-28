/**
 * Pure client-side Google Identity Services (GIS) OAuth2 Token Client.
 *
 * Security invariants:
 *  - Access token lives STRICTLY in JS memory (never written to localStorage,
 *    sessionStorage, IndexedDB, or cookies).
 *  - `requestAccessTokenSync()` invokes `tokenClient.requestAccessToken()` synchronously
 *    inside a user tap handler so iOS Safari does not block the popup.
 *  - 5-minute safety buffer before expiry (`TOKEN_EXPIRY_BUFFER_MS`).
 */

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000;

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
}

type Listener = (state: AuthState) => void;

export class GisAuthService {
  // Strictly in-memory token storage — NEVER persisted to disk/storage.
  private cachedAccessToken: string | null = null;
  private tokenExpiryTime = 0;

  private clientId = '';
  private tokenClient: GisTokenClient | null = null;
  private status: AuthStatus = 'unconfigured';
  private errorMessage: string | null = null;
  private pendingResolve: ((token: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private listeners = new Set<Listener>();
  private readonly getGoogle: () => GisNamespace | undefined;

  constructor(opts: { getGoogle?: () => GisNamespace | undefined; initialClientId?: string } = {}) {
    this.getGoogle = opts.getGoogle ?? (() => (globalThis as { google?: GisNamespace }).google);
    const envClientId =
      typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string> }).env?.VITE_GOOGLE_CLIENT_ID
        ? (import.meta as { env?: Record<string, string> }).env!.VITE_GOOGLE_CLIENT_ID
        : '';
    const cid = (opts.initialClientId ?? envClientId ?? '').trim();
    if (cid) this.configure(cid);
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
      this.status = 'expired';
    }
    return {
      status: this.status,
      clientId: this.clientId,
      expiresAtMs: this.cachedAccessToken ? this.tokenExpiryTime : null,
      errorMessage: this.errorMessage,
    };
  }

  configure(clientId: string): boolean {
    const trimmed = clientId.trim();
    this.clientId = trimmed;
    this.tokenClient = null;
    this.errorMessage = null;
    if (!trimmed) {
      this.cachedAccessToken = null;
      this.tokenExpiryTime = 0;
      this.status = 'unconfigured';
      this.emit();
      return false;
    }
    this.status = this.cachedAccessToken ? 'signed_in' : 'signed_out';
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
        if (resp.error || !resp.access_token) {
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
        this.emit();
        this.pendingResolve?.(resp.access_token);
        this.pendingResolve = null;
        this.pendingReject = null;
      },
      error_callback: (err) => {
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
  requestAccessTokenSync(prompt: '' | 'consent' | 'select_account' = ''): Promise<string> {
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
    this.status = 'authenticating';
    this.errorMessage = null;
    this.emit();
    return new Promise<string>((resolve, reject) => {
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      client.requestAccessToken({ prompt });
    });
  }

  /** Test/dev helper to inject an in-memory token without popping a browser dialog. */
  setTokenForTesting(token: string, expiresInSec = 3600): void {
    this.cachedAccessToken = token;
    this.tokenExpiryTime = Date.now() + expiresInSec * 1000;
    this.status = 'signed_in';
    this.errorMessage = null;
    this.emit();
  }

  getValidAccessToken(): string | null {
    if (!this.cachedAccessToken) return null;
    if (Date.now() >= this.tokenExpiryTime - TOKEN_EXPIRY_BUFFER_MS) {
      this.cachedAccessToken = null;
      this.tokenExpiryTime = 0;
      this.status = 'expired';
      this.emit();
      return null;
    }
    return this.cachedAccessToken;
  }

  /** Called on HTTP 401 from Drive API — clears memory token and prompts re-auth. */
  clearAccessToken(reason = 'Sesja Google wygasła. Zaloguj się ponownie.'): void {
    this.cachedAccessToken = null;
    this.tokenExpiryTime = 0;
    this.status = this.clientId ? 'expired' : 'unconfigured';
    this.errorMessage = reason;
    this.emit();
  }

  revoke(): void {
    const token = this.cachedAccessToken;
    this.cachedAccessToken = null;
    this.tokenExpiryTime = 0;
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
