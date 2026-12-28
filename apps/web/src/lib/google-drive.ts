import { nativePrefs } from './native';
import { remapAndDeduplicateVaultAccountsInPlace } from './vault-account-dedupe';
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
import {
  E2EE_MIN_PASSPHRASE_LENGTH,
  clearStoredE2eeKey,
  createE2eeCloudMeta,
  decryptReceiptBytes,
  decryptText,
  encryptReceiptBytes,
  encryptText,
  isE2eeEnvelope,
  isEncryptedReceiptBytes,
  loadStoredE2eeKey,
  parseE2eeCloudMeta,
  storeE2eeKey,
  unlockWithPassphrase,
  type E2eeCloudMeta,
} from './drive-e2ee';
import { isLocalDataUnlocked } from './local-crypto';
import { mergeLearningMemory, normalizeLearningMemory } from './learning-memory';

const GOOGLE_SCOPES = 'openid email profile https://www.googleapis.com/auth/drive.appdata';
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_SESSION_TOKEN_KEY = 'ledgerflow-gmail-session-token-v1';
const LEDGERS_MANIFEST_FILENAME = 'ledgerflow-ledgers-manifest-v3.json';
const E2EE_META_FILENAME = 'ledgerflow-e2ee-meta-v1.json';
const E2EE_LOCKED = 'E2EE_LOCKED';
const RECEIPT_DRIVE_PREFIX = 'lf_rcpt__';

const PROFILE_STORAGE_KEY = 'ledgerflow-google-profile-v3';
const CLIENT_ID_OVERRIDE_KEY = 'ledgerflow-google-client-id-v3';
const SYNC_META_MAP_KEY = 'ledgerflow-drive-sync-meta-map-v3';
const LEGACY_SYNC_META_KEY = 'ledgerflow-drive-sync-meta-v3';
const GUEST_DISMISSED_KEY = 'ledgerflow-guest-mode-v3';
const GOOGLE_SESSION_TOKEN_KEY = 'ledgerflow-google-session-token-v3';
const GOOGLE_OAUTH_STATE_KEY = 'ledgerflow-google-oauth-state-v1';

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
  | 'needs_passphrase'
  | 'error';

export type DriveE2eeState = 'off' | 'locked' | 'unlocked';

export interface DriveSyncSnapshot {
  status: DriveSyncStatus;
  user: GoogleUserProfile | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  hasUnsyncedChanges: boolean;
  e2ee: DriveE2eeState;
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
        hint?: string;
        include_granted_scopes?: boolean;
        callback: (resp: GoogleTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => GoogleTokenClient;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
}

let accessToken: string | null = null;
let tokenExpiresAtMs = 0;
let gmailAccessToken: string | null = null;
let gmailTokenExpiresAtMs = 0;
let cachedUser: GoogleUserProfile | null = null;
let syncMetaByLedger: Record<string, PerLedgerSyncMeta> = {};
let lastError: string | null = null;
let currentStatus: DriveSyncStatus = 'guest';
let hasUnsyncedChanges = false;
let syncInFlight: Promise<DriveSyncSnapshot> | null = null;
let debounceTimer: number | null = null;
let gsiScriptPromise: Promise<void> | null = null;
let initialized = false;
let e2eeKey: CryptoKey | null = null;
let e2eeKeySalt: string | null = null;
let e2eeCloudMeta: E2eeCloudMeta | null = null;
let e2eeStateChecked = false;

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

function getE2eeState(): DriveE2eeState {
  if (e2eeCloudMeta) return e2eeKey ? 'unlocked' : 'locked';
  return e2eeKey ? 'unlocked' : 'off';
}

export function getDriveSyncSnapshot(): DriveSyncSnapshot {
  const meta = getActiveLedgerMetaRecord();
  return {
    status: currentStatus,
    user: cachedUser,
    lastSyncedAt: meta.lastSyncedAt,
    lastError,
    hasUnsyncedChanges,
    e2ee: getE2eeState(),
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

function persistSessionToken(token: string | null, expiresAtMs: number, sub?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!token || Date.now() >= expiresAtMs - 30_000) {
      window.sessionStorage.removeItem(GOOGLE_SESSION_TOKEN_KEY);
      window.localStorage.removeItem(GOOGLE_SESSION_TOKEN_KEY);
      return;
    }
    const serialized = JSON.stringify({ token, expiresAtMs, sub: sub ?? cachedUser?.sub ?? null });
    window.sessionStorage.setItem(GOOGLE_SESSION_TOKEN_KEY, serialized);
    // 手機 Safari / PWA 跳轉授權返回後保留短效 token 直至到期或登出
    window.localStorage.setItem(GOOGLE_SESSION_TOKEN_KEY, serialized);
  } catch {
    // ignore
  }
}

function restoreSessionTokenForUser(expectedSub: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw =
      window.sessionStorage.getItem(GOOGLE_SESSION_TOKEN_KEY) ??
      window.localStorage.getItem(GOOGLE_SESSION_TOKEN_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { token?: string; expiresAtMs?: number; sub?: string | null };
    if (
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed.expiresAtMs === 'number' &&
      Date.now() < parsed.expiresAtMs - 30_000 &&
      (!parsed.sub || parsed.sub === expectedSub)
    ) {
      accessToken = parsed.token;
      tokenExpiresAtMs = parsed.expiresAtMs;
      return true;
    }
    window.sessionStorage.removeItem(GOOGLE_SESSION_TOKEN_KEY);
    window.localStorage.removeItem(GOOGLE_SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
  return false;
}

export function isMobileRedirectPreferred(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  ) {
    return true;
  }
  return false;
}

export function getCanonicalOAuthRedirectUri(href?: string): string | null {
  const raw =
    href ?? (typeof window !== 'undefined' && window.location?.href ? window.location.href : '');
  if (!raw) return 'https://terrychow0515.github.io/ledgerflow/';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  let pathname = parsed.pathname || '/';
  pathname = pathname.replace(/\/index\.html$/i, '/');
  if (!pathname.endsWith('/')) {
    const lastSeg = pathname.split('/').pop() ?? '';
    if (!lastSeg.includes('.')) {
      pathname = `${pathname}/`;
    }
  }
  return `${parsed.origin}${pathname}`;
}

export function buildGoogleOAuthRedirectUrl(params?: {
  clientId?: string;
  redirectUri?: string;
  state?: string;
  loginHint?: string;
}): string {
  const clientId = params?.clientId ?? getGoogleClientId();
  const redirectUri =
    params?.redirectUri ??
    getCanonicalOAuthRedirectUri() ??
    'https://terrychow0515.github.io/ledgerflow/';
  const state = params?.state ?? `lf_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('scope', GOOGLE_SCOPES);
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('state', state);
  if (params?.loginHint) {
    url.searchParams.set('login_hint', params.loginHint);
  }
  return url.toString();
}

export function consumeGoogleOAuthRedirectFromUrl(href?: string): {
  status: 'none' | 'ok' | 'error';
  accessToken?: string;
  expiresInSec?: number;
  errorMessage?: string;
} {
  if (!href && (typeof window === 'undefined' || !window.location?.href)) {
    return { status: 'none' };
  }
  const rawHref = href ?? window.location.href;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawHref);
  } catch {
    return { status: 'none' };
  }

  const hashParams = new URLSearchParams(parsedUrl.hash.replace(/^#/, ''));
  const queryParams = parsedUrl.searchParams;
  const tok = hashParams.get('access_token');
  const errCode = hashParams.get('error') ?? queryParams.get('error');
  if (!tok && !errCode) return { status: 'none' };

  const returnedState = hashParams.get('state') ?? queryParams.get('state');
  let expectedState: string | null = null;
  if (typeof window !== 'undefined') {
    try {
      expectedState =
        window.sessionStorage.getItem(GOOGLE_OAUTH_STATE_KEY) ??
        window.localStorage.getItem(GOOGLE_OAUTH_STATE_KEY);
      window.sessionStorage.removeItem(GOOGLE_OAUTH_STATE_KEY);
      window.localStorage.removeItem(GOOGLE_OAUTH_STATE_KEY);
      const cleanUrl = `${parsedUrl.pathname}${
        queryParams.toString() && !queryParams.has('error') ? `?${queryParams.toString()}` : ''
      }`;
      window.history.replaceState(null, '', cleanUrl || '/');
    } catch {
      // ignore
    }
  }

  if (expectedState && returnedState && returnedState !== expectedState) {
    return {
      status: 'error',
      errorMessage: 'Google 授權驗證碼（state）不符，請重新登入以確保安全',
    };
  }

  if (errCode) {
    const desc =
      hashParams.get('error_description') ?? queryParams.get('error_description') ?? '';
    return {
      status: 'error',
      errorMessage:
        errCode === 'access_denied'
          ? '已取消 Google 授權，請點擊重試再試一次'
          : `Google 授權失敗：${desc || errCode}`,
    };
  }

  const expiresInSec = Number(hashParams.get('expires_in') ?? '3500');
  return {
    status: 'ok',
    accessToken: tok ?? undefined,
    expiresInSec: Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec : 3500,
  };
}

export function startGoogleOAuthRedirect(): void {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error('尚未設定 Google OAuth Client ID，請於「設定 → Google Drive 同步」貼入 Client ID');
  }
  const redirectUri = getCanonicalOAuthRedirectUri();
  if (!redirectUri) {
    throw new Error(
      '原生 App 環境不支援網頁跳轉授權，請直接使用主「登入 Google」按鈕或改於 Safari 開啟網頁版登入',
    );
  }
  const state = `lf_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(GOOGLE_OAUTH_STATE_KEY, state);
      window.localStorage.setItem(GOOGLE_OAUTH_STATE_KEY, state);
    } catch {
      // ignore
    }
    const url = buildGoogleOAuthRedirectUrl({
      clientId,
      redirectUri,
      state,
      loginHint: cachedUser?.email,
    });
    window.location.assign(url);
  }
}

export function preloadGoogleIdentityScript(): void {
  if (typeof window === 'undefined') return;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  void loadGsiScript().catch(() => {
    // 預載失敗不影響離線使用
  });
}

export function signInWithGoogleRedirect(): void {
  lastError = null;
  startGoogleOAuthRedirect();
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

  const preloadedOauth2 = (window as unknown as { google?: GoogleGsiGlobal }).google?.accounts
    ?.oauth2;
  if (!preloadedOauth2) {
    await loadGsiScript();
  }
  const oauth2 =
    preloadedOauth2 ??
    (window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services 初始化失敗，請重新整理再試');
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const timeoutMs = prompt === '' ? 12_000 : 60_000;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new Error(
          'Google 授權視窗逾時或被瀏覽器封鎖。請喺 Safari「設定 → Safari → 阻擋彈出式視窗」關閉後重試，或於 Google Cloud Console 將「https://terrychow0515.github.io/ledgerflow/」加入已授權重新導向 URI 後改用「跳轉授權」。',
        ),
      );
    }, timeoutMs);

    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      hint: cachedUser?.email,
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
        persistSessionToken(accessToken, tokenExpiresAtMs, cachedUser?.sub);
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

const DRIVE_FETCH_TIMEOUT_MS = 20_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = DRIVE_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer =
    typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout(() => controller.abort(), timeoutMs)
      : globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if ((err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted) {
      throw new Error('Google Drive 連線逾時，請檢查網絡後重試');
    }
    throw err;
  } finally {
    if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(timer);
    } else {
      globalThis.clearTimeout(timer);
    }
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

async function fetchGoogleProfile(token: string): Promise<GoogleUserProfile> {
  const res = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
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

/** 重新授權後核對 Google 帳戶 sub，避免換帳號後把帳本同步到另一個 Google 帳戶 */
async function assertTokenBelongsToCachedUser(token: string): Promise<void> {
  if (!cachedUser) return;
  const profile = await fetchGoogleProfile(token);
  if (profile.sub !== cachedUser.sub) {
    accessToken = null;
    tokenExpiresAtMs = 0;
    persistSessionToken(null, 0);
    throw new Error(`授權的 Google 帳戶（${profile.email}）與目前登入帳戶不同，請先登出再用新帳戶登入`);
  }
  persistSessionToken(token, tokenExpiresAtMs, profile.sub);
}

function isPlausibleCloudVault(value: unknown): value is LedgerVaultData {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const arrayKeys = [
    'accounts',
    'envelopes',
    'merchantRules',
    'recurringRules',
    'quickTemplates',
    'sinkingFunds',
    'sinkingFundEvents',
    'aaReceivables',
    'entries',
  ];
  if (!arrayKeys.every((k) => Array.isArray(v[k]))) return false;
  if (typeof v.revision !== 'number' || !Number.isFinite(v.revision)) return false;
  if (typeof v.updatedAt !== 'string') return false;
  if (!v.budgetSettings || typeof v.budgetSettings !== 'object') return false;
  if (!v.dedupeKeys || typeof v.dedupeKeys !== 'object' || Array.isArray(v.dedupeKeys)) return false;
  return true;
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

  const storedE2ee = await loadStoredE2eeKey();
  if (storedE2ee) {
    e2eeKey = storedE2ee.key;
    e2eeKeySalt = storedE2ee.salt;
  }

  // 依據持久化的 per-ledger lastSyncedRevision 計算重整後是否仍有未同步異動（SYNC-02）
  const activeVault = await loadVault().catch(() => null);
  const activeMeta = getActiveLedgerMetaRecord();
  hasUnsyncedChanges = Boolean(
    cachedUser && activeVault && activeVault.revision > activeMeta.lastSyncedRevision,
  );

  if (cachedUser && !hasValidToken()) {
    restoreSessionTokenForUser(cachedUser.sub);
  }

  // 手機 Safari 全頁跳轉授權返回：立即消費 URL hash/error 並觸發背景同步
  const redirectRes = consumeGoogleOAuthRedirectFromUrl();
  if (redirectRes.status === 'ok' && redirectRes.accessToken) {
    accessToken = redirectRes.accessToken;
    tokenExpiresAtMs = Date.now() + (redirectRes.expiresInSec ?? 3500) * 1000;
    persistSessionToken(accessToken, tokenExpiresAtMs, cachedUser?.sub);
    currentStatus = 'syncing';
    lastError = null;
    void fetchGoogleProfile(accessToken)
      .then(async (profile) => {
        cachedUser = profile;
        persistSessionToken(accessToken, tokenExpiresAtMs, profile.sub);
        await nativePrefs.set(PROFILE_STORAGE_KEY, JSON.stringify(profile));
        await setGuestModeChosen(false);
        await syncWithGoogleDrive({ interactive: false });
      })
      .catch((err) => {
        lastError = err instanceof Error ? err.message : 'Google 跳轉授權後讀取帳戶失敗，請重試';
        currentStatus = 'error';
        emitStatus();
      });
  } else if (redirectRes.status === 'error') {
    lastError = redirectRes.errorMessage ?? 'Google 授權未完成，請重試';
    currentStatus = 'error';
  } else {
    currentStatus = cachedUser
      ? typeof navigator !== 'undefined' && !navigator.onLine
        ? 'offline'
        : hasValidToken()
          ? 'idle'
          : 'needs_reauth'
      : 'guest';
  }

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
    if (currentStatus === 'needs_passphrase') {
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

export async function signInWithGoogleAndSync(options?: {
  forceRedirect?: boolean;
}): Promise<DriveSyncSnapshot> {
  lastError = null;
  // v9.15：避免 iPhone/Android 自動跳轉觸發 400: redirect_uri_mismatch；僅於用戶明確按「跳轉授權」時才 redirect
  if (options?.forceRedirect) {
    currentStatus = 'syncing';
    emitStatus();
    startGoogleOAuthRedirect();
    return getDriveSyncSnapshot();
  }
  currentStatus = 'syncing';
  emitStatus();
  try {
    const token = await requestGoogleAccessToken('select_account');
    const profile = await fetchGoogleProfile(token);
    cachedUser = profile;
    persistSessionToken(token, tokenExpiresAtMs, profile.sub);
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
  persistSessionToken(null, 0);
  clearGmailSessionToken();
  cachedUser = null;
  e2eeKey = null;
  e2eeKeySalt = null;
  e2eeCloudMeta = null;
  e2eeStateChecked = false;
  syncMetaByLedger = {};
  syncInFlight = null;
  lastError = null;
  hasUnsyncedChanges = false;
  currentStatus = 'guest';
  await Promise.all([
    nativePrefs.remove(PROFILE_STORAGE_KEY),
    nativePrefs.remove(SYNC_META_MAP_KEY),
    nativePrefs.remove(LEGACY_SYNC_META_KEY),
    clearStoredE2eeKey(),
  ]);
  emitStatus();
}

export async function requestGmailReadonlyAccessToken(): Promise<string> {
  if (gmailAccessToken && Date.now() < gmailTokenExpiresAtMs - 30_000) {
    return gmailAccessToken;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage.getItem(GMAIL_SESSION_TOKEN_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { token?: string; expiresAtMs?: number };
        if (
          typeof parsed.token === 'string' &&
          parsed.token.length > 0 &&
          typeof parsed.expiresAtMs === 'number' &&
          Date.now() < parsed.expiresAtMs - 30_000
        ) {
          gmailAccessToken = parsed.token;
          gmailTokenExpiresAtMs = parsed.expiresAtMs;
          return gmailAccessToken;
        }
      }
    } catch {
      // ignore
    }
  }

  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error('尚未設定 Google OAuth Client ID，請先於「設定 → Google Drive 同步」確認設定');
  }
  await loadGsiScript();
  const oauth2 = (window as unknown as { google?: GoogleGsiGlobal }).google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services 初始化失敗，請重新整理再試');
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Gmail 唯讀授權視窗逾時或被封鎖，請允許彈出視窗後再試'));
    }, 60_000);

    const tokenClient = oauth2.initTokenClient({
      client_id: clientId,
      scope: GMAIL_READONLY_SCOPE,
      hint: cachedUser?.email,
      include_granted_scopes: true,
      callback: (resp) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Gmail 唯讀授權未完成'));
          return;
        }
        gmailAccessToken = resp.access_token;
        gmailTokenExpiresAtMs = Date.now() + (resp.expires_in ?? 3500) * 1000;
        try {
          window.sessionStorage.setItem(
            GMAIL_SESSION_TOKEN_KEY,
            JSON.stringify({ token: gmailAccessToken, expiresAtMs: gmailTokenExpiresAtMs }),
          );
        } catch {
          // ignore
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new Error(err?.message || '已取消 Gmail 唯讀授權視窗'));
      },
    });
    tokenClient.requestAccessToken({ prompt: '' });
  });
}

export function clearGmailSessionToken(): void {
  gmailAccessToken = null;
  gmailTokenExpiresAtMs = 0;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(GMAIL_SESSION_TOKEN_KEY);
    } catch {
      // ignore
    }
  }
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!accessToken) {
    throw new Error('GOOGLE_TOKEN_EXPIRED');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetchWithTimeout(url, { ...init, headers });
  if (res.status === 401) {
    accessToken = null;
    tokenExpiresAtMs = 0;
    persistSessionToken(null, 0);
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
  const escapedName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = encodeURIComponent(`name='${escapedName}' and trashed=false`);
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

function driveMediaUrl(fileId: string): string {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
}

async function fetchE2eeCloudMeta(): Promise<{ id: string; meta: E2eeCloudMeta } | null> {
  const file = await findDriveFileByName(E2EE_META_FILENAME);
  if (!file) return null;
  const res = await driveFetch(driveMediaUrl(file.id));
  if (!res.ok) throw new Error(await parseDriveErrorMessage(res, '無法讀取雲端加密設定'));
  const meta = parseE2eeCloudMeta(await res.json().catch(() => null));
  if (!meta) throw new Error('雲端加密設定檔損毀或格式不符，已停止同步以保護資料');
  return { id: file.id, meta };
}

/** 每次同步前以雲端 meta 為準，校正本機加密狀態；已啟用但本機無金鑰時拋出 E2EE_LOCKED */
async function refreshE2eeState(): Promise<void> {
  const found = await fetchE2eeCloudMeta();
  e2eeStateChecked = true;
  e2eeCloudMeta = found?.meta ?? null;
  if (!found) {
    if (e2eeKey) {
      e2eeKey = null;
      e2eeKeySalt = null;
      await clearStoredE2eeKey();
    }
    return;
  }
  if (e2eeKey && e2eeKeySalt !== found.meta.salt) {
    e2eeKey = null;
    e2eeKeySalt = null;
    await clearStoredE2eeKey();
  }
  if (!e2eeKey) throw new Error(E2EE_LOCKED);
}

async function encodeJsonForDrive(filename: string, jsonText: string): Promise<string> {
  if (!e2eeCloudMeta || filename === E2EE_META_FILENAME) return jsonText;
  if (!e2eeKey) throw new Error(E2EE_LOCKED);
  return JSON.stringify(await encryptText(e2eeKey, jsonText, filename));
}

/** 解析雲端 JSON；密文需以同步密碼金鑰解密，啟用強制加密後拒絕明文以防降級 */
async function decodeJsonFromDrive<T>(filename: string, rawText: string): Promise<T | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (isE2eeEnvelope(parsed)) {
    if (!e2eeKey) throw new Error(E2EE_LOCKED);
    try {
      return JSON.parse(await decryptText(e2eeKey, parsed, filename)) as T;
    } catch {
      throw new Error('雲端檔案解密失敗：同步密碼不符或檔案已被竄改，已停止同步以保護資料');
    }
  }
  if (e2eeCloudMeta?.enforced) {
    throw new Error('雲端檔案未加密，已拒絕讀取（可能被竄改）');
  }
  return parsed as T;
}

async function ensureTokenForE2ee(): Promise<void> {
  if (!cachedUser) throw new Error('請先登入 Google 才能設定同步加密');
  if (hasValidToken()) return;
  let token: string;
  try {
    token = await requestGoogleAccessToken('');
  } catch {
    token = await requestGoogleAccessToken('select_account');
  }
  await assertTokenBelongsToCachedUser(token);
}

async function listAllDriveFiles(): Promise<Array<{ id: string; name: string; mimeType?: string }>> {
  const files: Array<{ id: string; name: string; mimeType?: string }> = [];
  let pageToken: string | undefined;
  do {
    const res = await driveFetch(
      'https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name,mimeType)' +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
    );
    if (!res.ok) throw new Error(await parseDriveErrorMessage(res, '無法列出 Google Drive 檔案'));
    const json = (await res.json()) as {
      nextPageToken?: string;
      files?: Array<{ id: string; name: string; mimeType?: string }>;
    };
    files.push(...(json.files ?? []));
    pageToken = json.nextPageToken;
  } while (pageToken);
  return files;
}

async function patchDriveFileContent(fileId: string, body: string | Uint8Array, contentType: string): Promise<void> {
  const res = await driveFetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`,
    { method: 'PATCH', headers: { 'Content-Type': contentType }, body: body as BodyInit },
  );
  if (!res.ok) throw new Error(`更新 Google Drive 檔案失敗 (HTTP ${res.status})`);
}

/** 將雲端既有檔案整批加密（encrypt）或還原為明文（decrypt）；回傳失敗檔案數 */
async function migrateDriveFiles(mode: 'encrypt' | 'decrypt'): Promise<number> {
  if (!e2eeKey) throw new Error(E2EE_LOCKED);
  const key = e2eeKey;
  const files = await listAllDriveFiles();
  let failed = 0;
  for (const f of files) {
    if (f.name === E2EE_META_FILENAME) continue;
    try {
      const res = await driveFetch(driveMediaUrl(f.id));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (f.name.startsWith(RECEIPT_DRIVE_PREFIX)) {
        const encrypted = isEncryptedReceiptBytes(bytes);
        if (mode === 'encrypt' && !encrypted) {
          const sealed = await encryptReceiptBytes(key, bytes, f.mimeType || 'image/jpeg', f.name);
          await patchDriveFileContent(f.id, sealed, 'application/octet-stream');
        } else if (mode === 'decrypt' && encrypted) {
          const { data, contentType } = await decryptReceiptBytes(key, bytes, f.name);
          await patchDriveFileContent(f.id, data, contentType);
        }
        continue;
      }
      const text = new TextDecoder().decode(bytes);
      const encrypted = isE2eeEnvelope(JSON.parse(text));
      if (mode === 'encrypt' && !encrypted) {
        const sealed = await encryptText(key, text, f.name);
        await patchDriveFileContent(f.id, JSON.stringify(sealed), 'application/json; charset=UTF-8');
      } else if (mode === 'decrypt' && encrypted) {
        const plain = await decryptText(key, JSON.parse(text), f.name);
        await patchDriveFileContent(f.id, plain, 'application/json; charset=UTF-8');
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'GOOGLE_TOKEN_EXPIRED') throw err;
      failed += 1;
    }
  }
  return failed;
}

async function waitForSyncIdle(): Promise<void> {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (syncInFlight) await syncInFlight.catch(() => undefined);
}

export interface DriveE2eeResult {
  /** 無法完成加密／還原的雲端檔案數（0 代表全部成功） */
  failedFiles: number;
}

export async function enableDriveE2ee(passphrase: string): Promise<DriveE2eeResult> {
  if (passphrase.length < E2EE_MIN_PASSPHRASE_LENGTH) {
    throw new Error(`同步密碼至少需要 ${E2EE_MIN_PASSPHRASE_LENGTH} 個字元`);
  }
  await waitForSyncIdle();
  await ensureTokenForE2ee();
  if (await fetchE2eeCloudMeta()) {
    throw new Error('雲端已啟用同步加密，請改用「解鎖」並輸入原有同步密碼');
  }

  const { meta, key } = await createE2eeCloudMeta(passphrase);
  const metaFileId = await uploadJsonFileToDrive(E2EE_META_FILENAME, JSON.stringify(meta), null);
  e2eeKey = key;
  e2eeKeySalt = meta.salt;
  e2eeCloudMeta = meta;
  e2eeStateChecked = true;
  await storeE2eeKey(key, meta.salt);

  const failedFiles = await migrateDriveFiles('encrypt');
  if (failedFiles > 0) {
    // 若部分雲端檔案無法完成加密，嘗試回滾已加密檔案並刪除 meta，避免雲端停留於 enforced:false 明文混合降級狀態
    try {
      await migrateDriveFiles('decrypt');
    } catch {
      // ignore rollback errors
    }
    try {
      await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(metaFileId)}`, {
        method: 'DELETE',
      });
    } catch {
      // ignore delete errors
    }
    e2eeKey = null;
    e2eeKeySalt = null;
    e2eeCloudMeta = null;
    e2eeStateChecked = false;
    await clearStoredE2eeKey();
    emitStatus();
    throw new Error(
      `有 ${failedFiles} 個雲端檔案無法完成加密遷移，為避免明文降級已中止啟用端對端加密，請檢查網絡後重試`,
    );
  }
  const enforcedMeta = { ...meta, enforced: true };
  await uploadJsonFileToDrive(E2EE_META_FILENAME, JSON.stringify(enforcedMeta), metaFileId);
  e2eeCloudMeta = enforcedMeta;
  emitStatus();
  await syncWithGoogleDrive();
  return { failedFiles: 0 };
}

export async function unlockDriveE2ee(passphrase: string): Promise<void> {
  await waitForSyncIdle();
  await ensureTokenForE2ee();
  const found = await fetchE2eeCloudMeta();
  if (!found) throw new Error('雲端尚未啟用同步加密');
  const key = await unlockWithPassphrase(passphrase, found.meta);
  if (!key) throw new Error('同步密碼不正確');
  e2eeKey = key;
  e2eeKeySalt = found.meta.salt;
  e2eeCloudMeta = found.meta;
  e2eeStateChecked = true;
  await storeE2eeKey(key, found.meta.salt);
  if (currentStatus === 'needs_passphrase') currentStatus = 'needs_reauth';
  emitStatus();
  await syncWithGoogleDrive();
}

export async function disableDriveE2ee(): Promise<void> {
  await waitForSyncIdle();
  await ensureTokenForE2ee();
  if (!e2eeKey || !e2eeCloudMeta) throw new Error('請先解鎖同步加密');
  const failedFiles = await migrateDriveFiles('decrypt');
  if (failedFiles > 0) {
    throw new Error(`有 ${failedFiles} 個雲端檔案無法還原為明文，已保留加密狀態，請稍後重試`);
  }
  const metaFile = await findDriveFileByName(E2EE_META_FILENAME);
  if (metaFile) {
    const delRes = await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(metaFile.id)}`,
      { method: 'DELETE' },
    );
    if (!delRes.ok && delRes.status !== 404) {
      throw new Error(await parseDriveErrorMessage(delRes, '移除雲端加密設定失敗'));
    }
  }
  e2eeKey = null;
  e2eeKeySalt = null;
  e2eeCloudMeta = null;
  await clearStoredE2eeKey();
  emitStatus();
  await syncWithGoogleDrive();
}

/** 忘記同步密碼時使用：清空雲端所有 LedgerFlow 檔案，之後以本機資料重新上傳（其他裝置尚未同步的資料會遺失） */
export async function resetDriveCloudData(): Promise<void> {
  await waitForSyncIdle();
  await ensureTokenForE2ee();
  const files = await listAllDriveFiles();
  for (const f of files) {
    const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}`, {
      method: 'DELETE',
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(await parseDriveErrorMessage(res, '清空雲端資料失敗'));
    }
  }
  e2eeKey = null;
  e2eeKeySalt = null;
  e2eeCloudMeta = null;
  await clearStoredE2eeKey();
  for (const rec of await listAllLocalReceipts()) {
    if (rec.driveFileId) await putLocalReceipt({ ...rec, driveFileId: null });
  }
  syncMetaByLedger = {};
  await persistSyncMetaMap();
  if (currentStatus === 'needs_passphrase') currentStatus = 'needs_reauth';
  hasUnsyncedChanges = true;
  emitStatus();
  await syncWithGoogleDrive();
}

async function uploadJsonFileToDrive(
  filename: string,
  plainJsonText: string,
  existingFileId: string | null,
): Promise<string> {
  const jsonText = await encodeJsonForDrive(filename, plainJsonText);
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
      const res = await driveFetch(driveMediaUrl(cloudManifestFile.id));
      if (res.ok) {
        const parsed = await decodeJsonFromDrive<{ ledgers?: LedgerBookMeta[] }>(
          LEDGERS_MANIFEST_FILENAME,
          await res.text(),
        );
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
    balanceAnchors: {
      ...(secondary.balanceAnchors ?? {}),
      ...(primary.balanceAnchors ?? {}),
    },
    installmentPlans: mergeById(
      primary.installmentPlans ?? [],
      secondary.installmentPlans ?? [],
    ),
    learningMemory: mergeLearningMemory(
      normalizeLearningMemory(primary.learningMemory),
      normalizeLearningMemory(secondary.learningMemory),
    ),
  };

  // v7.6: 自動合併跨裝置初次建立時產生的同名同類預設帳戶（如多個銀行戶口／信用卡／八達通），無損保留全部交易分錄
  remapAndDeduplicateVaultAccountsInPlace(merged);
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
      const blobBuf = new Uint8Array(await rec.blob.arrayBuffer());
      if (e2eeCloudMeta && !e2eeKey) throw new Error(E2EE_LOCKED);
      const sealed =
        e2eeCloudMeta && e2eeKey
          ? await encryptReceiptBytes(e2eeKey, blobBuf, rec.contentType, driveName)
          : null;
      const uploadBytes = sealed ?? blobBuf;
      const uploadType = sealed ? 'application/octet-stream' : rec.contentType;
      const boundary = `lf_rcpt_${Date.now()}`;
      const metaPart = new TextEncoder().encode(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
          `${JSON.stringify({ name: driveName, parents: ['appDataFolder'], mimeType: uploadType })}\r\n` +
          `--${boundary}\r\nContent-Type: ${uploadType}\r\n\r\n`,
      );
      const endPart = new TextEncoder().encode(`\r\n--${boundary}--`);
      const combined = new Uint8Array(metaPart.byteLength + uploadBytes.byteLength + endPart.byteLength);
      combined.set(metaPart, 0);
      combined.set(uploadBytes, metaPart.byteLength);
      combined.set(endPart, metaPart.byteLength + uploadBytes.byteLength);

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
    if (!e2eeStateChecked) {
      await refreshE2eeState().catch(() => undefined);
    }
    const driveName = `${RECEIPT_DRIVE_PREFIX}${receiptKey.replace(/\//g, '__')}`;
    const found = await findDriveFileByName(driveName);
    if (!found) return null;
    const res = await driveFetch(driveMediaUrl(found.id));
    if (!res.ok) return null;
    let blob: Blob;
    const raw = new Uint8Array(await res.arrayBuffer());
    if (isEncryptedReceiptBytes(raw)) {
      if (!e2eeKey) return null;
      const { data, contentType } = await decryptReceiptBytes(e2eeKey, raw, driveName);
      blob = new Blob([data as BlobPart], { type: contentType });
    } else {
      if (e2eeCloudMeta?.enforced) return null;
      blob = new Blob([raw as BlobPart], { type: res.headers.get('Content-Type') || 'image/jpeg' });
    }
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

  // 前置狀態檢查置於 syncInFlight 鎖定之前，徹底杜絕提早 return 造成 syncInFlight 永久死鎖（AUD-R3-03）
  if (!cachedUser) {
    currentStatus = 'guest';
    emitStatus();
    return getDriveSyncSnapshot();
  }

  // 本機資料已加密且尚未解鎖時無法讀寫帳本，待解鎖後再同步
  if (!isLocalDataUnlocked()) {
    return getDriveSyncSnapshot();
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    currentStatus = 'offline';
    emitStatus();
    return getDriveSyncSnapshot();
  }

  if (!hasValidToken() && !options?.interactive) {
    currentStatus = 'needs_reauth';
    emitStatus();
    return getDriveSyncSnapshot();
  }

  let task: Promise<DriveSyncSnapshot>;
  task = (async (): Promise<DriveSyncSnapshot> => {
    if (!hasValidToken()) {
      let token: string;
      try {
        token = await requestGoogleAccessToken('');
      } catch {
        token = await requestGoogleAccessToken('select_account');
      }
      await assertTokenBelongsToCachedUser(token);
    }

    currentStatus = 'syncing';
    lastError = null;
    emitStatus();

    const targetLedgerId = getActiveLedgerId();
    const targetFilename = getActiveDriveVaultFilename();

    try {
      await refreshE2eeState();
      const localVault = await loadVault();
      const meta = getActiveLedgerMetaRecord();
      const localHasChanges = localVault.revision > meta.lastSyncedRevision;
      const cloudFile = await findDriveFileByName(targetFilename);
      const driveFileId = cloudFile?.id ?? meta.driveFileId;

      if (cloudFile) {
        const dlRes = await driveFetch(driveMediaUrl(cloudFile.id));
        if (dlRes.ok) {
          const cloudVault = await decodeJsonFromDrive<LedgerVaultData>(targetFilename, await dlRes.text());
          if (isPlausibleCloudVault(cloudVault)) {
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
      } else if (msg === E2EE_LOCKED) {
        currentStatus = 'needs_passphrase';
        lastError = '雲端帳本已啟用端對端加密，請輸入同步密碼解鎖';
      } else {
        currentStatus = 'error';
        lastError = msg;
      }
      emitStatus();
      return getDriveSyncSnapshot();
    }
  })().finally(() => {
    if (syncInFlight === task) {
      syncInFlight = null;
    }
  });

  syncInFlight = task;
  return task;
}
