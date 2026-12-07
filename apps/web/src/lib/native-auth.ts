import { isNativeApp, nativePrefs } from './native';

const NATIVE_AUTH_STORAGE_KEY = 'ledgerflow-native-auth-v1';
const DEFAULT_NATIVE_API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ||
  'https://ledgerflow-api.terry-hk-app.workers.dev';

export interface NativeAuthCredentials {
  apiBaseUrl: string;
  token: string;
  deviceName?: string;
  pairedAt: string;
}

let cachedCreds: NativeAuthCredentials | null | undefined = undefined;
const authInvalidListeners = new Set<() => void>();

function readSyncLocal(): NativeAuthCredentials | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(NATIVE_AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NativeAuthCredentials>;
    if (typeof parsed.token === 'string' && parsed.token.startsWith('lf_dev_')) {
      return {
        apiBaseUrl:
          typeof parsed.apiBaseUrl === 'string' && parsed.apiBaseUrl.trim()
            ? parsed.apiBaseUrl.trim().replace(/\/+$/, '')
            : DEFAULT_NATIVE_API_BASE,
        token: parsed.token.trim(),
        deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : undefined,
        pairedAt: typeof parsed.pairedAt === 'string' ? parsed.pairedAt : new Date().toISOString(),
      };
    }
  } catch {
    // ignore malformed storage
  }
  return null;
}

export function getNativeAuthSync(): NativeAuthCredentials | null {
  if (cachedCreds !== undefined) return cachedCreds;
  cachedCreds = readSyncLocal();
  return cachedCreds;
}

export async function hydrateNativeAuth(): Promise<NativeAuthCredentials | null> {
  const raw = await nativePrefs.get(NATIVE_AUTH_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<NativeAuthCredentials>;
      if (typeof parsed.token === 'string' && parsed.token.startsWith('lf_dev_')) {
        const creds: NativeAuthCredentials = {
          apiBaseUrl:
            typeof parsed.apiBaseUrl === 'string' && parsed.apiBaseUrl.trim()
              ? parsed.apiBaseUrl.trim().replace(/\/+$/, '')
              : DEFAULT_NATIVE_API_BASE,
          token: parsed.token.trim(),
          deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : undefined,
          pairedAt:
            typeof parsed.pairedAt === 'string' ? parsed.pairedAt : new Date().toISOString(),
        };
        cachedCreds = creds;
        try {
          window.localStorage.setItem(NATIVE_AUTH_STORAGE_KEY, JSON.stringify(creds));
        } catch {
          // ignore
        }
        return creds;
      }
    } catch {
      // ignore
    }
  }
  cachedCreds = readSyncLocal();
  return cachedCreds;
}

export async function saveNativeAuth(creds: NativeAuthCredentials): Promise<void> {
  const normalized: NativeAuthCredentials = {
    apiBaseUrl: creds.apiBaseUrl.trim().replace(/\/+$/, '') || DEFAULT_NATIVE_API_BASE,
    token: creds.token.trim(),
    deviceName: creds.deviceName?.trim() || undefined,
    pairedAt: creds.pairedAt || new Date().toISOString(),
  };
  cachedCreds = normalized;
  await nativePrefs.set(NATIVE_AUTH_STORAGE_KEY, JSON.stringify(normalized));
}

export async function clearNativeAuth(): Promise<void> {
  cachedCreds = null;
  await nativePrefs.remove(NATIVE_AUTH_STORAGE_KEY);
}

export function getActiveApiBaseUrl(): string {
  const creds = getNativeAuthSync();
  if (creds?.apiBaseUrl) {
    return creds.apiBaseUrl;
  }
  if (isNativeApp()) {
    return DEFAULT_NATIVE_API_BASE;
  }
  return (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ?? '';
}

export function getDefaultNativeApiBaseUrl(): string {
  return DEFAULT_NATIVE_API_BASE;
}

export function getDeviceBearerToken(): string | null {
  return getNativeAuthSync()?.token ?? null;
}

export function isNativePairingRequired(): boolean {
  return isNativeApp() && !getNativeAuthSync()?.token;
}

export function notifyNativeAuthInvalidated(): void {
  for (const listener of authInvalidListeners) {
    listener();
  }
}

export function onNativeAuthInvalidated(cb: () => void): () => void {
  authInvalidListeners.add(cb);
  return () => {
    authInvalidListeners.delete(cb);
  };
}

/**
 * 解析網頁端設定頁產生的 LFP1:... 配對碼，或直接貼上的 lf_dev_... 裝置權杖。
 */
export function parsePairingInput(raw: string): {
  apiBaseUrl: string;
  token: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('請貼上配對碼或裝置權杖');
  }

  if (trimmed.startsWith('LFP1:')) {
    const b64 = trimmed.slice(5).trim().replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
    let parsed: { apiBaseUrl?: unknown; token?: unknown };
    try {
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
        apiBaseUrl?: unknown;
        token?: unknown;
      };
    } catch {
      throw new Error('配對碼格式無效或未複製完整，請重新由網頁設定頁複製');
    }
    if (typeof parsed.token !== 'string' || !parsed.token.startsWith('lf_dev_')) {
      throw new Error('配對碼內缺少有效的裝置權杖');
    }
    const apiBaseUrl =
      typeof parsed.apiBaseUrl === 'string' && /^https?:\/\//i.test(parsed.apiBaseUrl)
        ? parsed.apiBaseUrl.replace(/\/+$/, '')
        : DEFAULT_NATIVE_API_BASE;
    return { apiBaseUrl, token: parsed.token.trim() };
  }

  if (trimmed.startsWith('lf_dev_') && trimmed.length >= 32) {
    return { apiBaseUrl: DEFAULT_NATIVE_API_BASE, token: trimmed };
  }

  throw new Error('無法識別的配對碼格式（應以 LFP1: 或 lf_dev_ 開頭）');
}
