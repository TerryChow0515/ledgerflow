import { nativePrefs } from './native';
import {
  getActiveDriveVaultFilename,
  getActiveLedgerId,
  getDriveVaultFilenameForLedger,
  getLocalReceipt,
  listAllLocalReceipts,
  listLedgers,
  loadVault,
  mergeLedgerRegistryFromCloud,
  onActiveLedgerChanged,
  onLedgerDeleted,
  onVaultMutated,
  putLocalReceipt,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  saveVault,
  toEpochMs,
  type LedgerBookMeta,
  type LedgerVaultData,
} from './local-engine/vault-store';

const GOOGLE_SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.appdata';
const LEDGERS_MANIFEST_FILENAME = 'ledgerflow-ledgers-manifest-v3.json';
const RECEIPT_DRIVE_PREFIX = 'lf_rcpt__';

const PROFILE_STORAGE_KEY = 'ledgerflow-google-profile-v3';
const CLIENT_ID_OVERRIDE_KEY = 'ledgerflow-google-client-id-v3';
const SYNC_META_MAP_KEY = 'ledgerflow-drive-sync-meta-map-v3';
const LEGACY_SYNC_META_KEY = 'ledgerflow-drive-sync-meta-v3';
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

interface PerLedgerSyncMeta {
  lastSyncedAt: string | null;
  lastSyncedRevision: number;
  driveFileId: string | null;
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
let cachedUser: GoogleUserProfile | null = null;
let syncMetaByLedger: Record<string, PerLedgerSyncMeta> = {};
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

function getActiveLedgerMetaRecord(): PerLedgerSyncMeta {
  const id = getActiveLedgerId();
  return (
    syncMetaByLedger[id] ?? {
      lastSyncedAt: null,
      lastSyncedRevision: 0,
      driveFileId: null,
    }
  );
}

function setActiveLedgerMetaRecord(patch: Partial<PerLedgerSyncMeta>): PerLedgerSyncMeta {
  const id = getActiveLedgerId();
  const next: PerLedgerSyncMeta = {
    ...getActiveLedgerMetaRecord(),
    ...patch,
  };
  syncMetaByLedger[id] = next;
  return next;
}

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
  if (!clean) {
    await nativePrefs.remove(CLIENT_ID_OVERRIDE_KEY);
    return;
  }
  if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clean)) {
    throw new Error('Google OAuth Client ID 格式不正確（應以 .apps.googleusercontent.com 結尾）');
  }
  await nativePrefs.set(CLIENT_ID_OVERRIDE_KEY, clean);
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
  const meta = getActiveLedgerMetaRecord();
  return {
    status: currentStatus,
    user: cachedUser,
    lastSyncedAt: meta.lastSyncedAt,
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
    const timer = window.setTimeout(() => {
      gsiScriptPromise = null;
      reject(new Error('載入 Google 登入服務逾時，請檢查網路連線後重試'));
    }, 15_000);

    const finishOk = () => {
      window.clearTimeout(timer);
      if ((window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2) {
        resolve();
      } else {
        gsiScriptPromise = null;
        reject(new Error('Google Identity Services 尚未就緒，請重新整理再試'));
      }
    };
    const finishErr = () => {
      window.clearTimeout(timer);
      gsiScriptPromise = null;
      reject(new Error('無法連線至 Google 登入服務，請確認網路連線'));
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      if ((window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2) {
        finishOk();
        return;
      }
      // 既有的 script 可能已完成載入但失敗，移除重載避免永遠掛住（SYNC-03）
      existing.remove();
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = finishOk;
    script.onerror = finishErr;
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
    let settled = false;
    const timeoutMs = prompt === '' ? 12_000 : 60_000;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Google 授權視窗逾時或被瀏覽器封鎖，請允許彈出視窗後再試'));
    }, timeoutMs);

    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      callback: (resp) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Google 授權未完成'));
          return;
        }
        accessToken = resp.access_token;
        tokenExpiresAtMs = Date.now() + (resp.expires_in ?? 3500) * 1000;
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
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

async function persistSyncMetaMap(): Promise<void> {
  await nativePrefs.set(SYNC_META_MAP_KEY, JSON.stringify(syncMetaByLedger));
}

export async function initGoogleDriveSync(): Promise<DriveSyncSnapshot> {
  if (initialized) return getDriveSyncSnapshot();
  initialized = true;

  const [rawProfile, rawMap, rawLegacy] = await Promise.all([
    nativePrefs.get(PROFILE_STORAGE_KEY),
    nativePrefs.get(SYNC_META_MAP_KEY),
    nativePrefs.get(LEGACY_SYNC_META_KEY),
  ]);

  if (rawProfile) {
    try {
      cachedUser = JSON.parse(rawProfile) as GoogleUserProfile;
    } catch {
      cachedUser = null;
    }
  }
  if (rawMap) {
    try {
      const parsed = JSON.parse(rawMap) as Record<string, PerLedgerSyncMeta>;
      if (parsed && typeof parsed === 'object') syncMetaByLedger = parsed;
    } catch {
      syncMetaByLedger = {};
    }
  } else if (rawLegacy) {
    try {
      const m = JSON.parse(rawLegacy) as Partial<PerLedgerSyncMeta>;
      syncMetaByLedger['main'] = {
        lastSyncedAt: m.lastSyncedAt ?? null,
        lastSyncedRevision: m.lastSyncedRevision ?? 0,
        driveFileId: m.driveFileId ?? null,
      };
      await persistSyncMetaMap();
    } catch {
      // ignore
    }
  }

  // 依據持久化的 per-ledger lastSyncedRevision 計算重整後是否仍有未同步異動（SYNC-02）
  const activeVault = await loadVault().catch(() => null);
  const activeMeta = getActiveLedgerMetaRecord();
  hasUnsyncedChanges = Boolean(
    cachedUser && activeVault && activeVault.revision > activeMeta.lastSyncedRevision,
  );

  currentStatus = cachedUser
    ? typeof navigator !== 'undefined' && !navigator.onLine
      ? 'offline'
      : 'needs_reauth'
    : 'guest';

  // 切換帳本時取消前一本帳本的防抖計時並重置狀態為目標帳本（SYNC-01）
  onActiveLedgerChanged(() => {
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    lastError = null;
    if (cachedUser) {
      void loadVault().then((v) => {
        const meta = getActiveLedgerMetaRecord();
        hasUnsyncedChanges = v.revision > meta.lastSyncedRevision;
        currentStatus =
          typeof navigator !== 'undefined' && !navigator.onLine
            ? 'offline'
            : hasValidToken()
              ? 'idle'
              : 'needs_reauth';
        emitStatus();
        if (hasValidToken() && typeof navigator !== 'undefined' && navigator.onLine) {
          void syncWithGoogleDrive({ interactive: false });
        }
      });
    } else {
      emitStatus();
    }
  });

  // 刪除額外帳本時同步移除 Google Drive 對應檔案（SYNC-01）
  onLedgerDeleted((deletedLedgerId) => {
    delete syncMetaByLedger[deletedLedgerId];
    void persistSyncMetaMap();
    if (hasValidToken()) {
      void deleteDriveFileByName(getDriveVaultFilenameForLedger(deletedLedgerId));
      void syncLedgersManifestToDrive();
    }
  });

  // 監聽任何本機帳本寫入，2.5 秒防抖後自動同步至 Google Drive
  onVaultMutated((vault) => {
    if (!cachedUser) return;
    const meta = getActiveLedgerMetaRecord();
    hasUnsyncedChanges = vault.revision > meta.lastSyncedRevision;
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
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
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
  syncMetaByLedger = {};
  lastError = null;
  hasUnsyncedChanges = false;
  currentStatus = 'guest';
  await Promise.all([
    nativePrefs.remove(PROFILE_STORAGE_KEY),
    nativePrefs.remove(SYNC_META_MAP_KEY),
    nativePrefs.remove(LEGACY_SYNC_META_KEY),
  ]);
  emitStatus();
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!accessToken) {
    throw new Error('GOOGLE_TOKEN_EXPIRED');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    accessToken = null;
    tokenExpiresAtMs = 0;
    throw new Error('GOOGLE_TOKEN_EXPIRED');
  }
  return res;
}

async function parseDriveErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as {
      error?: {
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
    const reason = body.error?.errors?.[0]?.reason ?? '';
    const msg = body.error?.message ?? '';
    if (reason === 'accessNotConfigured' || msg.includes('has not been used in project') || msg.includes('disabled')) {
      return 'Google Drive API 尚未在 Google Cloud 專案啟用（HTTP 403）：請到 Google Cloud「API 和服務 → 資料庫」搜尋並啟用「Google Drive API」，約 1 分鐘後再試。';
    }
    if (reason === 'insufficientPermissions' || msg.includes('Insufficient Permission')) {
      return '缺少 Google Drive 隱藏空間權限（HTTP 403）：請先登出 Google 再重新登入，並於授權畫面勾選允許「存取 Google 雲端硬碟專屬設定資料」。';
    }
    if (msg) {
      return `${fallback} (HTTP ${res.status}：${msg.slice(0, 120)})`;
    }
  } catch {
    // ignore non-JSON error body
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function findDriveFileByName(name: string): Promise<{ id: string; modifiedTime?: string } | null> {
  const q = encodeURIComponent(`name='${name.replace(/'/g, "\\'")}' and trashed=false`);
  // SYNC-04: 依修改時間倒序，防止重複檔名導致不同裝置讀到舊檔
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)&q=${q}`,
  );
  if (!res.ok) {
    throw new Error(await parseDriveErrorMessage(res, '無法查詢 Google Drive 檔案'));
  }
  const json = (await res.json()) as { files?: Array<{ id: string; modifiedTime?: string }> };
  return json.files?.[0] ?? null;
}

async function deleteDriveFileByName(name: string): Promise<void> {
  try {
    const found = await findDriveFileByName(name);
    if (!found) return;
    await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(found.id)}`, {
      method: 'DELETE',
    });
  } catch {
    // best-effort cleanup
  }
}

export async function deleteReceiptFromGoogleDrive(receiptKey: string): Promise<void> {
  if (!hasValidToken()) return;
  const driveName = `${RECEIPT_DRIVE_PREFIX}${receiptKey.replace(/\//g, '__')}`;
  await deleteDriveFileByName(driveName);
}

async function uploadJsonFileToDrive(
  filename: string,
  jsonText: string,
  existingFileId: string | null,
): Promise<string> {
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
    if (res.status !== 404) {
      throw new Error(`上傳至 Google Drive 失敗 (HTTP ${res.status})`);
    }
  }

  const boundary = `lf_boundary_${Date.now()}`;
  const metadata = JSON.stringify({
    name: filename,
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
  if (!res.ok) {
    throw new Error(`建立 Google Drive 雲端檔案失敗 (HTTP ${res.status})`);
  }
  const created = (await res.json()) as { id: string };
  return created.id;
}

async function syncLedgersManifestToDrive(): Promise<void> {
  if (!hasValidToken()) return;
  try {
    const cloudManifestFile = await findDriveFileByName(LEDGERS_MANIFEST_FILENAME);
    let cloudLedgers: LedgerBookMeta[] = [];
    if (cloudManifestFile) {
      const res = await driveFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cloudManifestFile.id)}?alt=media`,
      );
      if (res.ok) {
        const parsed = (await res.json().catch(() => null)) as { ledgers?: LedgerBookMeta[] } | null;
        if (Array.isArray(parsed?.ledgers)) cloudLedgers = parsed.ledgers;
      }
    }
    const merged = mergeLedgerRegistryFromCloud(cloudLedgers);
    await uploadJsonFileToDrive(
      LEDGERS_MANIFEST_FILENAME,
      JSON.stringify({ version: '3.0', updatedAt: new Date().toISOString(), ledgers: merged }),
      cloudManifestFile?.id ?? null,
    );
  } catch {
    // 清單同步採盡力而為，不中斷主帳本同步
  }
}

/**
 * 雙向衝突無損合併（SYNC-02）：當本機與雲端在離線期間各自有新交易時，
 * 以實體 ID 合併兩邊所有紀錄，避免靜默覆寫任何一邊資料。
 */
export function mergeDivergentVaults(
  local: LedgerVaultData,
  cloud: LedgerVaultData,
): LedgerVaultData {
  const localNewer = toEpochMs(local.updatedAt) >= toEpochMs(cloud.updatedAt);
  const primary = localNewer ? local : cloud;
  const secondary = localNewer ? cloud : local;

  const mergeById = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const map = new Map<string, T>();
    for (const item of b) map.set(item.id, item);
    for (const item of a) map.set(item.id, item);
    return Array.from(map.values());
  };

  // 合併垃圾桶（刪除記錄）並避免已永久或剛刪除的紀錄復活
  const trashMap = new Map<string, { entry: LedgerVaultData['entries'][number]; deletedAt: string }>();
  for (const t of secondary.trashedEntries ?? []) trashMap.set(t.entry.id, t);
  for (const t of primary.trashedEntries ?? []) {
    const prev = trashMap.get(t.entry.id);
    if (!prev || toEpochMs(t.deletedAt) >= toEpochMs(prev.deletedAt)) {
      trashMap.set(t.entry.id, t);
    }
  }

  const mergedEntries = mergeById(primary.entries, secondary.entries)
    .filter((e) => !trashMap.has(e.id))
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));

  const merged: LedgerVaultData = {
    version: '3.0',
    revision: Math.max(local.revision ?? 0, cloud.revision ?? 0) + 1,
    updatedAt: new Date().toISOString(),
    budgetSettings:
      toEpochMs(local.budgetSettings.updatedAt) >= toEpochMs(cloud.budgetSettings.updatedAt)
        ? local.budgetSettings
        : cloud.budgetSettings,
    accounts: mergeById(primary.accounts, secondary.accounts),
    envelopes: mergeById(primary.envelopes, secondary.envelopes),
    merchantRules: mergeById(primary.merchantRules, secondary.merchantRules),
    recurringRules: mergeById(primary.recurringRules, secondary.recurringRules),
    quickTemplates: mergeById(primary.quickTemplates, secondary.quickTemplates),
    sinkingFunds: mergeById(primary.sinkingFunds, secondary.sinkingFunds),
    sinkingFundEvents: mergeById(primary.sinkingFundEvents, secondary.sinkingFundEvents),
    aaReceivables: mergeById(primary.aaReceivables, secondary.aaReceivables),
    entries: mergedEntries,
    dedupeKeys: { ...secondary.dedupeKeys, ...primary.dedupeKeys },
    trashedEntries: Array.from(trashMap.values()),
    warranties: { ...(secondary.warranties ?? {}), ...(primary.warranties ?? {}) },
    cardRewardRules: {
      ...(secondary.cardRewardRules ?? {}),
      ...(primary.cardRewardRules ?? {}),
    },
    assetMeta: { ...(secondary.assetMeta ?? {}), ...(primary.assetMeta ?? {}) },
  };

  recomputeAllAccountBalances(merged);
  recomputeReservedFundFromSinkingFunds(merged);
  return merged;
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

    const targetLedgerId = getActiveLedgerId();
    const targetFilename = getActiveDriveVaultFilename();

    try {
      const localVault = await loadVault();
      const meta = getActiveLedgerMetaRecord();
      const localHasChanges = localVault.revision > meta.lastSyncedRevision;
      const cloudFile = await findDriveFileByName(targetFilename);
      const driveFileId = cloudFile?.id ?? meta.driveFileId;

      if (cloudFile) {
        const dlRes = await driveFetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cloudFile.id)}?alt=media`,
        );
        if (dlRes.ok) {
          const cloudVault = (await dlRes.json().catch(() => null)) as LedgerVaultData | null;
          if (cloudVault && Array.isArray(cloudVault.accounts)) {
            const localIsFreshStarter =
              localVault.entries.length === 0 && (localVault.revision ?? 0) <= 1;
            const cloudHasNewerChanges =
              (cloudVault.revision ?? 0) > meta.lastSyncedRevision ||
              toEpochMs(cloudVault.updatedAt) > toEpochMs(localVault.updatedAt);

            if (options?.preferCloud || localIsFreshStarter || (!localHasChanges && cloudHasNewerChanges)) {
              recomputeAllAccountBalances(cloudVault);
              recomputeReservedFundFromSinkingFunds(cloudVault);
              if (getActiveLedgerId() !== targetLedgerId) {
                return getDriveSyncSnapshot();
              }
              await saveVault(cloudVault, { silentSync: true, bumpRevision: false });
              await syncPendingReceiptsToDrive();
              await syncLedgersManifestToDrive();
              setActiveLedgerMetaRecord({
                driveFileId: cloudFile.id,
                lastSyncedRevision: cloudVault.revision,
                lastSyncedAt: new Date().toISOString(),
              });
              hasUnsyncedChanges = false;
              currentStatus = 'synced';
              await persistSyncMetaMap();
              emitStatus();
              emitCloudVaultPulled();
              return getDriveSyncSnapshot();
            }

            // SYNC-02: 本機與雲端皆有獨立變更 -> 無損合併後雙邊落盤
            if (localHasChanges && cloudHasNewerChanges && cloudVault.updatedAt !== localVault.updatedAt) {
              const merged = mergeDivergentVaults(localVault, cloudVault);
              if (getActiveLedgerId() !== targetLedgerId) {
                return getDriveSyncSnapshot();
              }
              await saveVault(merged, { silentSync: true, bumpRevision: false });
              const uploadedId = await uploadJsonFileToDrive(
                targetFilename,
                JSON.stringify(merged),
                cloudFile.id,
              );
              await syncPendingReceiptsToDrive();
              await syncLedgersManifestToDrive();
              setActiveLedgerMetaRecord({
                driveFileId: uploadedId,
                lastSyncedRevision: merged.revision,
                lastSyncedAt: new Date().toISOString(),
              });
              hasUnsyncedChanges = false;
              currentStatus = 'synced';
              await persistSyncMetaMap();
              emitStatus();
              emitCloudVaultPulled();
              return getDriveSyncSnapshot();
            }
          }
        }
      }

      const uploadedId = await uploadJsonFileToDrive(
        targetFilename,
        JSON.stringify(localVault),
        driveFileId,
      );
      await syncPendingReceiptsToDrive();
      await syncLedgersManifestToDrive();

      setActiveLedgerMetaRecord({
        driveFileId: uploadedId,
        lastSyncedRevision: localVault.revision,
        lastSyncedAt: new Date().toISOString(),
      });
      hasUnsyncedChanges = false;
      currentStatus = 'synced';
      await persistSyncMetaMap();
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
