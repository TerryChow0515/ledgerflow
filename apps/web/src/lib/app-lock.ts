import { nativePrefs } from './native';

const APP_LOCK_KEY = 'ledgerflow-app-lock-v1';
const APP_LOCK_FAIL_KEY = 'ledgerflow-app-lock-fail-v1';
const PBKDF2_ITERATIONS_V2 = 100_000;
const PBKDF2_ITERATIONS_V3 = 600_000;

export interface AppLockConfig {
  enabled: boolean;
  pinHash: string;
  pinSalt: string;
  /** 'pbkdf2-v3' 為 PBKDF2-HMAC-SHA256 (600,000 次迭代)；'pbkdf2-v2' 為 100,000 次；舊版未填則為 'sha256-v1' */
  kdf?: 'sha256-v1' | 'pbkdf2-v2' | 'pbkdf2-v3';
  preferBiometric: boolean;
  autoLockAfterSec: number;
}

export interface AppLockRateLimitState {
  failedAttempts: number;
  lockedUntilMs: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function legacySha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

async function derivePbkdf2Hex(pin: string, saltHex: string, iterations: number): Promise<string> {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: encoder.encode(saltHex),
      iterations,
    },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function randomSalt(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}

function normalizeKdf(value: unknown): NonNullable<AppLockConfig['kdf']> {
  return value === 'pbkdf2-v3' || value === 'pbkdf2-v2' ? value : 'sha256-v1';
}

export function readAppLockRateLimitState(): AppLockRateLimitState {
  if (typeof window === 'undefined') return { failedAttempts: 0, lockedUntilMs: 0 };
  try {
    const raw = window.localStorage.getItem(APP_LOCK_FAIL_KEY);
    if (!raw) return { failedAttempts: 0, lockedUntilMs: 0 };
    const parsed = JSON.parse(raw) as Partial<AppLockRateLimitState>;
    return {
      failedAttempts: typeof parsed.failedAttempts === 'number' ? parsed.failedAttempts : 0,
      lockedUntilMs: typeof parsed.lockedUntilMs === 'number' ? parsed.lockedUntilMs : 0,
    };
  } catch {
    return { failedAttempts: 0, lockedUntilMs: 0 };
  }
}

export function recordFailedPinAttempt(): AppLockRateLimitState {
  const cur = readAppLockRateLimitState();
  const failedAttempts = cur.failedAttempts + 1;
  let lockoutSec = 0;
  if (failedAttempts >= 9) lockoutSec = 300;
  else if (failedAttempts >= 7) lockoutSec = 60;
  else if (failedAttempts >= 5) lockoutSec = 30;
  const next: AppLockRateLimitState = {
    failedAttempts,
    lockedUntilMs: lockoutSec > 0 ? Date.now() + lockoutSec * 1000 : 0,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(APP_LOCK_FAIL_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function clearFailedPinAttempts(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(APP_LOCK_FAIL_KEY);
    } catch {
      // ignore
    }
  }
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
        kdf: normalizeKdf(parsed.kdf),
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
        kdf: normalizeKdf(parsed.kdf),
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
  const hash = await derivePbkdf2Hex(pin, salt, PBKDF2_ITERATIONS_V3);
  const cfg: AppLockConfig = {
    enabled: true,
    pinHash: hash,
    pinSalt: salt,
    kdf: 'pbkdf2-v3',
    preferBiometric,
    autoLockAfterSec: 60,
  };
  await nativePrefs.set(APP_LOCK_KEY, JSON.stringify(cfg));
  clearFailedPinAttempts();
  return cfg;
}

export async function disableAppLock(): Promise<void> {
  await nativePrefs.remove(APP_LOCK_KEY);
  clearFailedPinAttempts();
}

export async function verifyAppLockPin(pin: string, cfg: AppLockConfig): Promise<boolean> {
  if (!cfg.enabled) return true;
  const rl = readAppLockRateLimitState();
  if (rl.lockedUntilMs > Date.now()) {
    return false;
  }

  let ok = false;
  if (cfg.kdf === 'pbkdf2-v3') {
    const candidate = await derivePbkdf2Hex(pin, cfg.pinSalt, PBKDF2_ITERATIONS_V3);
    ok = constantTimeHexEqual(candidate, cfg.pinHash);
  } else {
    const candidate =
      cfg.kdf === 'pbkdf2-v2'
        ? await derivePbkdf2Hex(pin, cfg.pinSalt, PBKDF2_ITERATIONS_V2)
        : await legacySha256Hex(`${cfg.pinSalt}:${pin}`);
    ok = constantTimeHexEqual(candidate, cfg.pinHash);
    // 舊版（SHA-256 / 100k PBKDF2）驗證通過後自動無縫升級至 600k PBKDF2
    if (ok) {
      const upgradedSalt = randomSalt();
      const upgradedHash = await derivePbkdf2Hex(pin, upgradedSalt, PBKDF2_ITERATIONS_V3);
      const nextCfg: AppLockConfig = {
        ...cfg,
        pinSalt: upgradedSalt,
        pinHash: upgradedHash,
        kdf: 'pbkdf2-v3',
      };
      void nativePrefs.set(APP_LOCK_KEY, JSON.stringify(nextCfg)).catch(() => {});
    }
  }

  if (ok) {
    clearFailedPinAttempts();
  } else {
    recordFailedPinAttempt();
  }
  return ok;
}
