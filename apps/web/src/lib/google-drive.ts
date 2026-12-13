import { nativePrefs } from './native';
import {
  getActiveDriveVaultFilename,
  getLocalReceipt,
  listAllLocalReceipts,
  loadVault,
  onVaultMutated,
  putLocalReceipt,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  saveVault,
  type LedgerVaultData,
} from './local-engine/vault-store';

const GOOGLE_SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.appdata';
const RECEIPT_DRIVE_PREFIX = 'lf_rcpt__';

const PROFILE_STORAGE_KEY = 'ledgerflow-google-profile-v3';
const CLIENT_ID_OVERRIDE_KEY = 'ledgerflow-google-client-id-v3';
const SYNC_META_KEY = 'ledgerflow-drive-sync-meta-v3';
const GUEST_DISMISSED_KEY = 'ledgerflow-guest-mode-v3';

export interface GoogleUserProfile {
  sub: string;
  email: string;
  name: string;
  picture?: string;
}

export type DriveSyncStatus =
  | 'guest'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'needs_reauth'
  | 'error';

export interface DriveSyncSnapshot {
  status: DriveSyncStatus;
  user: GoogleUserProfile | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  hasUnsyncedChanges: boolean;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (override?: { prompt?: string }) => void;
}

interface GoogleGsiGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (cfg: {
        client_id: string;
        scope: string;
        callback: (resp: GoogleTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => GoogleTokenClient;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
}

let accessToken: string | null = null;
let tokenExpiresAtMs = 0;
let cachedDriveVaultFileId: string | null = null;
let cachedUser: GoogleUserProfile | null = null;
let lastSyncedAt: string | null = null;
let lastSyncedRevision = 0;
let lastError: string | null = null;
let currentStatus: DriveSyncStatus = 'guest';
let hasUnsyncedChanges = false;
let syncInFlight: Promise<DriveSyncSnapshot> | null = null;
let debounceTimer: number | null = null;
let gsiScriptPromise: Promise<void> | null = null;
let initialized = false;

const listeners = new Set<(snap: DriveSyncSnapshot) => void>();
const cloudPullListeners = new Set<() => void>();

const DEFAULT_PUBLIC_GOOGLE_CLIENT_ID =
  '479254442494-r55rkmkkuf76eq6tg9glsbl7b9ujp16i.apps.googleusercontent.com';

export function getGoogleClientId(): string {
  const envId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ?? '';
  if (typeof window !== 'undefined') {
    try {
      const override = window.localStorage.getItem(CLIENT_ID_OVERRIDE_KEY)?.trim();
      if (override) return override;
    } catch {
      // ignore
    }
  }
  return envId || DEFAULT_PUBLIC_GOOGLE_CLIENT_ID;
}

export async function saveGoogleClientIdOverride(clientId: string): Promise<void> {
  const clean = clientId.trim();
  if (clean) {
    await nativePrefs.set(CLIENT_ID_OVERRIDE_KEY, clean);
  } else {
    await nativePrefs.remove(CLIENT_ID_OVERRIDE_KEY);
  }
}

export function isGuestModeChosen(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(GUEST_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export async function setGuestModeChosen(chosen: boolean): Promise<void> {
  if (chosen) {
    await nativePrefs.set(GUEST_DISMISSED_KEY, '1');
  } else {
    await nativePrefs.remove(GUEST_DISMISSED_KEY);
  }
}

export function getDriveSyncSnapshot(): DriveSyncSnapshot {
  return {
    status: currentStatus,
    user: cachedUser,
    lastSyncedAt,
    lastError,
    hasUnsyncedChanges,
  };
}

function emitStatus(): void {
  const snap = getDriveSyncSnapshot();
  for (const cb of listeners) {
    try {
      cb(snap);
    } catch {
      // ignore
    }
  }
}

export function subscribeDriveSync(cb: (snap: DriveSyncSnapshot) => void): () => void {
  listeners.add(cb);
  cb(getDriveSyncSnapshot());
  return () => {
    listeners.delete(cb);
  };
}

export function onCloudVaultPulled(cb: () => void): () => void {
  cloudPullListeners.add(cb);
  return () => {
    cloudPullListeners.delete(cb);
  };
}

function emitCloudVaultPulled(): void {
  for (const cb of cloudPullListeners) {
    try {
      cb();
    } catch {
      // ignore
    }
  }
}

function hasValidToken(): boolean {
  return Boolean(accessToken && Date.now() < tokenExpiresAtMs - 30_000);
}

function loadGsiScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('不支援於非瀏覽器環境載入 Google 登入'));
  }
  const g = (window as unknown as { google?: GoogleGsiGlobal }).google;
  if (g?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gsiScriptPromise) return gsiScriptPromise;

  gsiScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('無法載入 Google 登入服務')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gsiScriptPromise = null;
      reject(new Error('無法連線至 Google 登入服務，請確認網路連線'));
    };
    document.head.appendChild(script);
  });
  return gsiScriptPromise;
}

async function requestGoogleAccessToken(prompt: '' | 'consent' | 'select_account'): Promise<string> {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error('尚未設定 Google OAuth Client ID，請於「設定 → Google Drive 同步」貼入 Client ID');
  }

  await loadGsiScript();
  const oauth2 = (window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services 初始化失敗，請重新整理再試');
  }

  return new Promise<string>((resolve, reject) => {
    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Google 授權未完成'));
          return;
        }
        accessToken = resp.access_token;
        tokenExpiresAtMs = Date.now() + (resp.expires_in ?? 3500) * 1000;
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || '已取消 Google 登入視窗'));
      },
    });
    tokenClient.requestAccessToken({ prompt });
  });
}

async function fetchGoogleProfile(token: string): Promise<GoogleUserProfile> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error('無法讀取 Google 帳戶資料');
  }
  const data = (await res.json()) as Partial<GoogleUserProfile>;
  if (!data.email || !data.sub) {
    throw new Error('Google 帳戶資料不完整');
  }
  return {
    sub: data.sub,
    email: data.email,
    name: data.name || data.email.split('@')[0] || 'Google 用戶',
    picture: data.picture,
  };
}

async function persistSyncMeta(): Promise<void> {
  await nativePrefs.set(
    SYNC_META_KEY,
    JSON.stringify({
      lastSyncedAt,
      lastSyncedRevision,
      driveFileId: cachedDriveVaultFileId,
    }),
  );
}

export async function initGoogleDriveSync(): Promise<DriveSyncSnapshot> {
  if (initialized) return getDriveSyncSnapshot();
  initialized = true;

  const [rawProfile, rawMeta] = await Promise.all([
    nativePrefs.get(PROFILE_STORAGE_KEY),
    nativePrefs.get(SYNC_META_KEY),
  ]);

  if (rawProfile) {
    try {
      cachedUser = JSON.parse(rawProfile) as GoogleUserProfile;
    } catch {
      cachedUser = null;
    }
  }
  if (rawMeta) {
    try {
      const m = JSON.parse(rawMeta) as {
        lastSyncedAt?: string | null;
        lastSyncedRevision?: number;
        driveFileId?: string | null;
      };
      lastSyncedAt = m.lastSyncedAt ?? null;
      lastSyncedRevision = m.lastSyncedRevision ?? 0;
      cachedDriveVaultFileId = m.driveFileId ?? null;
    } catch {
      // ignore
    }
  }

  currentStatus = cachedUser
    ? typeof navigator !== 'undefined' && !navigator.onLine
      ? 'offline'
      : 'needs_reauth'
    : 'guest';

  // 監聽任何本機帳本寫入，2.5 秒防抖後自動同步至 Google Drive
  onVaultMutated((vault) => {
    if (!cachedUser) return;
    hasUnsyncedChanges = vault.revision > lastSyncedRevision;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      currentStatus = 'offline';
      emitStatus();
      return;
    }
    if (!hasValidToken()) {
      currentStatus = 'needs_reauth';
      emitStatus();
      return;
    }
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      void syncWithGoogleDrive({ interactive: false });
    }, 2500);
    emitStatus();
  });

  emitStatus();
  return getDriveSyncSnapshot();
}

export async function signInWithGoogleAndSync(): Promise<DriveSyncSnapshot> {
  lastError = null;
  currentStatus = 'syncing';
  emitStatus();
  try {
    const token = await requestGoogleAccessToken('select_account');
    const profile = await fetchGoogleProfile(token);
    cachedUser = profile;
    await nativePrefs.set(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    await setGuestModeChosen(false);
    return await syncWithGoogleDrive({ interactive: false });
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Google 登入失敗';
    currentStatus = cachedUser ? 'error' : 'guest';
    emitStatus();
    throw err;
  }
}

export async function signOutGoogleDrive(): Promise<void> {
  if (accessToken) {
    const oauth2 = (window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2;
    try {
      oauth2?.revoke?.(accessToken);
    } catch {
      // ignore
    }
  }
  accessToken = null;
  tokenExpiresAtMs = 0;
  cachedUser = null;
  cachedDriveVaultFileId = null;
  lastSyncedAt = null;
  lastSyncedRevision = 0;
  lastError = null;
  hasUnsyncedChanges = false;
  currentStatus = 'guest';
  await Promise.all([
    nativePrefs.remove(PROFILE_STORAGE_KEY),
    nativePrefs.remove(SYNC_META_KEY),
  ]);
  emitStatus();
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!accessToken) {
    throw new Error('Google 存取權杖尚未就緒，請重新授權');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  return fetch(url, { ...init, headers });
}

async function findDriveFileByName(name: string): Promise<{ id: string; modifiedTime?: string } | null> {
  const q = encodeURIComponent(`name='${name.replace(/'/g, "\\'")}' and trashed=false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id,name,modifiedTime)&q=${q}`,
  );
  if (res.status === 401) {
    accessToken = null;
    tokenExpiresAtMs = 0;
    throw new Error('GOOGLE_TOKEN_EXPIRED');
  }
  if (!res.ok) {
    throw new Error(`無法查詢 Google Drive 檔案 (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { files?: Array<{ id: string; modifiedTime?: string }> };
  return json.files?.[0] ?? null;
}

async function uploadVaultToDrive(vault: LedgerVaultData, existingFileId: string | null): Promise<string> {
  const jsonText = JSON.stringify(vault);

  if (existingFileId) {
    const res = await driveFetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=media`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: jsonText,
      },
    );
    if (res.ok) return existingFileId;
    if (res.status === 401) {
      accessToken = null;
      tokenExpiresAtMs = 0;
      throw new Error('GOOGLE_TOKEN_EXPIRED');
    }
    if (res.status !== 404) {
      throw new Error(`上傳帳本至 Google Drive 失敗 (HTTP ${res.status})`);
    }
  }

  const boundary = `lf_boundary_${Date.now()}`;
  const metadata = JSON.stringify({
    name: getActiveDriveVaultFilename(),
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  });
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonText}\r\n` +
    `--${boundary}--`;

  const res = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: multipartBody,
    },
  );
  if (res.status === 401) {
    accessToken = null;
    tokenExpiresAtMs = 0;
    throw new Error('GOOGLE_TOKEN_EXPIRED');
  }
  if (!res.ok) {
    throw new Error(`建立 Google Drive 雲端帳本失敗 (HTTP ${res.status})`);
  }
  const created = (await res.json()) as { id: string };
  return created.id;
}

async function syncPendingReceiptsToDrive(): Promise<void> {
  if (!hasValidToken()) return;
  const localReceipts = await listAllLocalReceipts();
  const unsynced = localReceipts.filter((r) => !r.driveFileId);
  for (const rec of unsynced) {
    const driveName = `${RECEIPT_DRIVE_PREFIX}${rec.receiptKey.replace(/\//g, '__')}`;
    try {
      const existing = await findDriveFileByName(driveName);
      if (existing) {
        await putLocalReceipt({ ...rec, driveFileId: existing.id });
        continue;
      }
      const boundary = `lf_rcpt_${Date.now()}`;
      const metaPart = new TextEncoder().encode(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
          `${JSON.stringify({ name: driveName, parents: ['appDataFolder'], mimeType: rec.contentType })}\r\n` +
          `--${boundary}\r\nContent-Type: ${rec.contentType}\r\n\r\n`,
      );
      const endPart = new TextEncoder().encode(`\r\n--${boundary}--`);
      const blobBuf = new Uint8Array(await rec.blob.arrayBuffer());
      const combined = new Uint8Array(metaPart.byteLength + blobBuf.byteLength + endPart.byteLength);
      combined.set(metaPart, 0);
      combined.set(blobBuf, metaPart.byteLength);
      combined.set(endPart, metaPart.byteLength + blobBuf.byteLength);

      const res = await driveFetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
        {
          method: 'POST',
          headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
          body: combined,
        },
      );
      if (res.ok) {
        const created = (await res.json()) as { id: string };
        await putLocalReceipt({ ...rec, driveFileId: created.id });
      }
    } catch {
      // 收據同步採盡力而為，不中斷主帳本同步
    }
  }
}

export async function downloadReceiptFromGoogleDrive(receiptKey: string): Promise<Blob | null> {
  const local = await getLocalReceipt(receiptKey);
  if (local) return local.blob;
  if (!hasValidToken()) return null;

  try {
    const driveName = `${RECEIPT_DRIVE_PREFIX}${receiptKey.replace(/\//g, '__')}`;
    const found = await findDriveFileByName(driveName);
    if (!found) return null;
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(found.id)}?alt=media`,
    );
    if (!res.ok) return null;
    const blob = await res.blob();
    await putLocalReceipt({
      receiptKey,
      blob,
      contentType: blob.type || 'image/jpeg',
      size: blob.size,
      createdAt: new Date().toISOString(),
      driveFileId: found.id,
    });
    return blob;
  } catch {
    return null;
  }
}

export async function syncWithGoogleDrive(options?: {
  interactive?: boolean;
  preferCloud?: boolean;
}): Promise<DriveSyncSnapshot> {
  if (syncInFlight) return syncInFlight;

  const task = (async (): Promise<DriveSyncSnapshot> => {
    if (!cachedUser) {
      currentStatus = 'guest';
      emitStatus();
      return getDriveSyncSnapshot();
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      currentStatus = 'offline';
      emitStatus();
      return getDriveSyncSnapshot();
    }

    if (!hasValidToken()) {
      if (options?.interactive) {
        try {
          await requestGoogleAccessToken('');
        } catch {
          await requestGoogleAccessToken('select_account');
        }
      } else {
        currentStatus = 'needs_reauth';
        emitStatus();
        return getDriveSyncSnapshot();
      }
    }

    currentStatus = 'syncing';
    lastError = null;
    emitStatus();

    try {
      const localVault = await loadVault();
      const cloudFile = await findDriveFileByName(getActiveDriveVaultFilename());
      cachedDriveVaultFileId = cloudFile?.id ?? null;

      if (cloudFile) {
        cachedDriveVaultFileId = cloudFile.id;
        const dlRes = await driveFetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cloudFile.id)}?alt=media`,
        );
        if (dlRes.ok) {
          const cloudVault = (await dlRes.json().catch(() => null)) as LedgerVaultData | null;
          if (cloudVault && Array.isArray(cloudVault.accounts)) {
            const localIsFreshStarter = localVault.entries.length === 0 && localVault.revision <= 1;
            const cloudIsNewer =
              Boolean(options?.preferCloud) ||
              localIsFreshStarter ||
              (!hasUnsyncedChanges && cloudVault.updatedAt > localVault.updatedAt);

            if (cloudIsNewer) {
              recomputeAllAccountBalances(cloudVault);
              recomputeReservedFundFromSinkingFunds(cloudVault);
              await saveVault(cloudVault, { silentSync: true, bumpRevision: false });
              lastSyncedRevision = cloudVault.revision;
              lastSyncedAt = new Date().toISOString();
              hasUnsyncedChanges = false;
              currentStatus = 'synced';
              await persistSyncMeta();
              emitStatus();
              emitCloudVaultPulled();
              return getDriveSyncSnapshot();
            }
          }
        }
      }

      const fileId = await uploadVaultToDrive(localVault, cachedDriveVaultFileId);
      cachedDriveVaultFileId = fileId;
      await syncPendingReceiptsToDrive();

      lastSyncedRevision = localVault.revision;
      lastSyncedAt = new Date().toISOString();
      hasUnsyncedChanges = false;
      currentStatus = 'synced';
      await persistSyncMeta();
      emitStatus();
      return getDriveSyncSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive 同步失敗';
      if (msg === 'GOOGLE_TOKEN_EXPIRED') {
        currentStatus = 'needs_reauth';
        lastError = 'Google 登入授權已過期，請點「重新授權同步」';
      } else {
        currentStatus = 'error';
        lastError = msg;
      }
      emitStatus();
      return getDriveSyncSnapshot();
    } finally {
      syncInFlight = null;
    }
  })();

  syncInFlight = task;
  return task;
}
