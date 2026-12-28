/**
 * Application service container wiring IndexedDB repositories, GIS OAuth,
 * Google Drive v3 client, and Offline-First SyncEngine.
 */
import { CatalogRepository } from '../storage/catalogRepo';
import { DiaryRepository } from '../storage/diaryRepo';
import { DriveApiClient } from '../sync/driveClient';
import { GisAuthService } from '../sync/gisAuth';
import { SyncEngine } from '../sync/syncEngine';

export interface AppServices {
  catalog: CatalogRepository;
  diary: DiaryRepository;
  auth: GisAuthService;
  drive: DriveApiClient;
  sync: SyncEngine;
}

let singleton: AppServices | null = null;

export function getAppServices(): AppServices {
  if (singleton) return singleton;
  const catalog = new CatalogRepository();
  const diary = new DiaryRepository();
  const auth = new GisAuthService({ persistSession: true });
  const drive = new DriveApiClient({
    getToken: () => auth.getValidAccessToken(),
    onUnauthorized: () => auth.clearAccessToken(),
  });
  const sync = new SyncEngine(auth, drive, diary, catalog);
  singleton = { catalog, diary, auth, drive, sync };

  // Expose read-only diagnostics on window for QA / Playwright memory verification
  if (typeof window !== 'undefined') {
    (window as unknown as { __CALORIE_DIAG__?: unknown }).__CALORIE_DIAG__ = {
      getMemoryStats: () => catalog.getMemoryStats(),
      getSyncStatus: () => sync.getSyncStatus(),
      getAuthState: () => auth.getAuthState(),
    };
  }
  return singleton;
}
