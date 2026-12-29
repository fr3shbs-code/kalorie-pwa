/**
 * Pure client-side Google Drive API v3 transport with injectable `fetchImpl`.
 *
 * Manages the shared `/PersonalEcosystem/` folder hierarchy:
 *   /PersonalEcosystem/
 *     ├── SharedCatalog/
 *     ├── CalorieTracker/
 *     │   ├── logs/
 *     │   └── backups/
 *     └── IntegrationInbox/
 *         └── processed/
 */
import type { FetchLike } from '../storage/catalogRepo';

export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class DriveAuthError extends Error {
  readonly status = 401;
  constructor(msg = 'HTTP 401 Unauthorized — wymagane ponowne logowanie do Google Drive.') {
    super(msg);
    this.name = 'DriveAuthError';
  }
}

export class DriveApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'DriveApiError';
  }
}

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  modifiedTime?: string;
  version?: string;
  size?: string;
}

export interface EcosystemFolderIds {
  root: string;
  sharedCatalog: string;
  calorieTracker: string;
  logs: string;
  backups: string;
  integrationInbox: string;
  inboxProcessed: string;
}

export class DriveApiClient {
  private readonly fetchImpl: FetchLike;
  private readonly getToken: () => string | null;
  private readonly onUnauthorized?: () => void;

  constructor(opts: { fetchImpl?: FetchLike; getToken: () => string | null; onUnauthorized?: () => void }) {
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.getToken = opts.getToken;
    this.onUnauthorized = opts.onUnauthorized;
  }

  private requireToken(): string {
    const tok = this.getToken();
    if (!tok) throw new DriveAuthError('Brak ważnego tokenu Google Drive.');
    return tok;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const token = this.requireToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const res = await this.fetchImpl(url, { ...init, headers });
    if (res.status === 401) {
      this.onUnauthorized?.();
      throw new DriveAuthError();
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new DriveApiError(res.status, `Google Drive HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    return res;
  }

  async findFile(name: string, parentId?: string, mimeType?: string): Promise<DriveFileMeta | null> {
    const parts = [`name = '${escapeDriveQuery(name)}'`, 'trashed = false'];
    if (parentId) parts.push(`'${escapeDriveQuery(parentId)}' in parents`);
    else parts.push(`'root' in parents`);
    if (mimeType) parts.push(`mimeType = '${escapeDriveQuery(mimeType)}'`);
    const q = encodeURIComponent(parts.join(' and '));
    const url = `${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,modifiedTime,version,size)&orderBy=modifiedTime%20desc&pageSize=5`;
    const res = await this.request(url);
    const data = (await res.json()) as { files?: DriveFileMeta[] };
    return data.files?.[0] ?? null;
  }

  async listFolder(parentId: string, pageSize = 100): Promise<DriveFileMeta[]> {
    const files: DriveFileMeta[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const q = encodeURIComponent(`'${escapeDriveQuery(parentId)}' in parents and trashed = false`);
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const url = `${DRIVE_API}/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,modifiedTime,version,size)&orderBy=modifiedTime%20desc&pageSize=${pageSize}${tokenParam}`;
      const res = await this.request(url);
      const data = (await res.json()) as { files?: DriveFileMeta[]; nextPageToken?: string };
      if (Array.isArray(data.files)) files.push(...data.files);
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
    return files;
  }

  async ensureFolder(name: string, parentId?: string): Promise<string> {
    const existing = await this.findFile(name, parentId, FOLDER_MIME);
    if (existing) return existing.id;
    const metadata: Record<string, unknown> = {
      name,
      mimeType: FOLDER_MIME,
      ...(parentId ? { parents: [parentId] } : {}),
    };
    const res = await this.request(`${DRIVE_API}/files?fields=id,name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(metadata),
    });
    const created = (await res.json()) as DriveFileMeta;
    return created.id;
  }

  async ensureEcosystemFolders(): Promise<EcosystemFolderIds> {
    const root = await this.ensureFolder('PersonalEcosystem');
    const [sharedCatalog, calorieTracker, integrationInbox] = await Promise.all([
      this.ensureFolder('SharedCatalog', root),
      this.ensureFolder('CalorieTracker', root),
      this.ensureFolder('IntegrationInbox', root),
    ]);
    const [logs, backups, inboxProcessed] = await Promise.all([
      this.ensureFolder('logs', calorieTracker),
      this.ensureFolder('backups', calorieTracker),
      this.ensureFolder('processed', integrationInbox),
    ]);
    return { root, sharedCatalog, calorieTracker, logs, backups, integrationInbox, inboxProcessed };
  }

  async downloadJson<T>(fileId: string): Promise<T> {
    const res = await this.request(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`);
    return (await res.json()) as T;
  }

  async getFileMeta(fileId: string): Promise<DriveFileMeta> {
    const res = await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,name,modifiedTime,version,size`,
    );
    return (await res.json()) as DriveFileMeta;
  }

  /**
   * Creates or updates a JSON file in `parentId`.
   * New files use RFC 2387 multipart upload; existing files use direct media PATCH.
   */
  async upsertJsonFile(
    parentId: string,
    name: string,
    payload: unknown,
    existingFileId?: string,
  ): Promise<DriveFileMeta> {
    const jsonText = JSON.stringify(payload);
    let fileId = existingFileId;
    if (!fileId) {
      const found = await this.findFile(name, parentId);
      fileId = found?.id;
    }

    if (fileId) {
      const res = await this.request(
        `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,modifiedTime,version,size`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json; charset=UTF-8' },
          body: jsonText,
        },
      );
      return (await res.json()) as DriveFileMeta;
    }

    const boundary = `eco_boundary_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const metadata = JSON.stringify({
      name,
      mimeType: 'application/json',
      parents: [parentId],
    });
    const body =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${metadata}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${jsonText}\r\n` +
      `--${boundary}--`;

    const res = await this.request(
      `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,modifiedTime,version,size`,
      {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
    );
    return (await res.json()) as DriveFileMeta;
  }

  async moveFile(fileId: string, fromParentId: string, toParentId: string): Promise<void> {
    await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?addParents=${encodeURIComponent(toParentId)}&removeParents=${encodeURIComponent(fromParentId)}&fields=id`,
      { method: 'PATCH' },
    );
  }

  async trashFile(fileId: string): Promise<void> {
    await this.request(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,trashed`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ trashed: true }),
      },
    );
  }
}

function escapeDriveQuery(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}
