import { nativePrefs } from './native';

const APP_LOCK_KEY = 'ledgerflow-app-lock-v1';

export interface AppLockConfig {
  enabled: boolean;
  pinHash: string;
  pinSalt: string;
  preferBiometric: boolean;
  autoLockAfterSec: number;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomSalt(): string {
  const arr = new Uint8Array(12);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function readAppLockSync(): AppLockConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(APP_LOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppLockConfig>;
    if (parsed.enabled && typeof parsed.pinHash === 'string' && typeof parsed.pinSalt === 'string') {
      return {
        enabled: true,
        pinHash: parsed.pinHash,
        pinSalt: parsed.pinSalt,
        preferBiometric: parsed.preferBiometric !== false,
        autoLockAfterSec:
          typeof parsed.autoLockAfterSec === 'number' ? parsed.autoLockAfterSec : 60,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export async function hydrateAppLock(): Promise<AppLockConfig | null> {
  const raw = await nativePrefs.get(APP_LOCK_KEY);
  if (!raw) return readAppLockSync();
  try {
    const parsed = JSON.parse(raw) as Partial<AppLockConfig>;
    if (parsed.enabled && typeof parsed.pinHash === 'string' && typeof parsed.pinSalt === 'string') {
      const cfg: AppLockConfig = {
        enabled: true,
        pinHash: parsed.pinHash,
        pinSalt: parsed.pinSalt,
        preferBiometric: parsed.preferBiometric !== false,
        autoLockAfterSec:
          typeof parsed.autoLockAfterSec === 'number' ? parsed.autoLockAfterSec : 60,
      };
      try {
        window.localStorage.setItem(APP_LOCK_KEY, JSON.stringify(cfg));
      } catch {
        // ignore
      }
      return cfg;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function enableAppLockPin(
  pin: string,
  preferBiometric = true,
): Promise<AppLockConfig> {
  if (!/^\d{4,6}$/.test(pin)) {
    throw new Error('請設定 4 至 6 位數字密碼');
  }
  const salt = randomSalt();
  const hash = await sha256Hex(`${salt}:${pin}`);
  const cfg: AppLockConfig = {
    enabled: true,
    pinHash: hash,
    pinSalt: salt,
    preferBiometric,
    autoLockAfterSec: 60,
  };
  await nativePrefs.set(APP_LOCK_KEY, JSON.stringify(cfg));
  return cfg;
}

export async function disableAppLock(): Promise<void> {
  await nativePrefs.remove(APP_LOCK_KEY);
}

export async function verifyAppLockPin(pin: string, cfg: AppLockConfig): Promise<boolean> {
  if (!cfg.enabled) return true;
  const candidate = await sha256Hex(`${cfg.pinSalt}:${pin}`);
  return candidate === cfg.pinHash;
}
