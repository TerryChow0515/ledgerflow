type PwaUpdateListener = (available: boolean) => void;

const CHECK_DEBOUNCE_MS = 30_000;
const VERSION_FETCH_TIMEOUT_MS = 4_000;

let updateAvailable = false;
let triggerUpdateFn: (() => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let boundApplyUpdate: (() => Promise<void> | void) | null = null;
let lastCheckAtMs = 0;
let inFlightCheck: Promise<'update_found' | 'up_to_date' | 'offline'> | null = null;
const listeners = new Set<PwaUpdateListener>();

export function getCurrentAppVersion(): string {
  try {
    if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()) {
      return __APP_VERSION__.trim();
    }
  } catch {
    // Vitest / Node 環境可能未定義全域 __APP_VERSION__
  }
  return '0.0.0';
}

/** 回傳簡短顯示用版本號（例如 `9.1.0` → `9.1`），單一來源杜絕寫死舊版本號 */
export function getDisplayAppVersion(): string {
  const full = getCurrentAppVersion();
  if (full === '0.0.0') return '9.1';
  const parts = full.replace(/^v/i, '').split('.');
  if (parts.length >= 2) {
    return `${parts[0]}.${parts[1]}`;
  }
  return full;
}

export function isNewerVersion(remote: string, current: string): boolean {
  const parse = (v: string): number[] | null => {
    const clean = v.trim().replace(/^v/i, '').split('-')[0] ?? '';
    if (!/^\d+(?:\.\d+){0,2}$/.test(clean)) return null;
    const parts = clean.split('.').map((n) => Number(n));
    while (parts.length < 3) parts.push(0);
    return parts;
  };
  const r = parse(remote);
  const c = parse(current);
  if (!r || !c) return false;
  for (let i = 0; i < 3; i += 1) {
    if ((r[i] ?? 0) > (c[i] ?? 0)) return true;
    if ((r[i] ?? 0) < (c[i] ?? 0)) return false;
  }
  return false;
}

export function notifyPwaUpdateAvailable(updater: () => Promise<void>): void {
  triggerUpdateFn = updater;
  updateAvailable = true;
  for (const fn of listeners) {
    fn(true);
  }
}

export function dismissPwaUpdateBanner(): void {
  updateAvailable = false;
  for (const fn of listeners) {
    fn(false);
  }
}

export function subscribePwaUpdate(listener: PwaUpdateListener): () => void {
  listeners.add(listener);
  listener(updateAvailable);
  return () => {
    listeners.delete(listener);
  };
}

export function bindPwaUpdateRegistration(
  reg: ServiceWorkerRegistration | undefined,
  applyUpdate: () => Promise<void> | void,
): void {
  swRegistration = reg ?? null;
  boundApplyUpdate = applyUpdate;
}

async function performHardSwReload(): Promise<void> {
  try {
    if (swRegistration) {
      await swRegistration.update().catch(() => undefined);
      if (swRegistration.waiting) {
        swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    }
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('ledgerflow-pages-'))
          .map((k) => caches.delete(k)),
      );
    }
  } catch {
    // ignore cleanup failures before reload
  }
  if (boundApplyUpdate) {
    await boundApplyUpdate();
  } else if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

export async function checkForPwaUpdateNow(options?: {
  force?: boolean;
  currentVersion?: string;
  baseUrl?: string;
}): Promise<'update_found' | 'up_to_date' | 'offline'> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'offline';
  }
  const force = Boolean(options?.force);
  const now = Date.now();
  if (!force && lastCheckAtMs > 0 && now - lastCheckAtMs < CHECK_DEBOUNCE_MS) {
    return updateAvailable ? 'update_found' : 'up_to_date';
  }
  if (inFlightCheck) return inFlightCheck;

  inFlightCheck = (async () => {
    lastCheckAtMs = Date.now();
    try {
      // 1) 主動要求 Service Worker 檢查遠端 sw.js
      if (swRegistration) {
        if (swRegistration.waiting) {
          notifyPwaUpdateAvailable(performHardSwReload);
          return 'update_found';
        }
        await swRegistration.update().catch(() => undefined);
        if (swRegistration.waiting) {
          notifyPwaUpdateAvailable(performHardSwReload);
          return 'update_found';
        }
      }

      // 2) 直連 version.json（cache: 'no-store'），繞過 GitHub Pages 10 分鐘 HTTP 快取
      const rawBase = options?.baseUrl ?? import.meta.env?.BASE_URL ?? '/';
      const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
      const currentVersion = options?.currentVersion ?? getCurrentAppVersion();
      if (typeof fetch !== 'function') {
        return 'up_to_date';
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), VERSION_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(`${base}version.json`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as { version?: unknown };
          if (
            typeof data?.version === 'string' &&
            isNewerVersion(data.version, currentVersion)
          ) {
            notifyPwaUpdateAvailable(performHardSwReload);
            return 'update_found';
          }
        }
      } catch {
        // network hiccup or local dev without version.json
      } finally {
        clearTimeout(timer);
      }

      return updateAvailable ? 'update_found' : 'up_to_date';
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

export function attachPwaAutoUpdateListeners(
  reg: ServiceWorkerRegistration | undefined,
  applyUpdate: () => Promise<void> | void,
): () => void {
  bindPwaUpdateRegistration(reg, applyUpdate);

  const onUpdateFound = () => {
    const installing = reg?.installing;
    if (!installing) return;
    installing.addEventListener('statechange', () => {
      if (
        installing.state === 'installed' &&
        typeof navigator !== 'undefined' &&
        navigator.serviceWorker?.controller
      ) {
        notifyPwaUpdateAvailable(performHardSwReload);
      }
    });
  };

  if (reg) {
    if (reg.waiting) {
      notifyPwaUpdateAvailable(performHardSwReload);
    }
    reg.addEventListener('updatefound', onUpdateFound);
  }

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void checkForPwaUpdateNow();
    }
  };
  const onOnline = () => {
    void checkForPwaUpdateNow();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
  }

  // 每次開 App 主動檢查一次更新
  void checkForPwaUpdateNow({ force: true });

  return () => {
    if (reg) {
      reg.removeEventListener('updatefound', onUpdateFound);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
    }
  };
}

export async function applyPwaUpdate(): Promise<void> {
  const fn = triggerUpdateFn;
  updateAvailable = false;
  for (const listener of listeners) {
    listener(false);
  }
  if (fn) {
    await fn();
  } else if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

export function resetPwaUpdateStateForTesting(): void {
  updateAvailable = false;
  triggerUpdateFn = null;
  swRegistration = null;
  boundApplyUpdate = null;
  lastCheckAtMs = 0;
  inFlightCheck = null;
  listeners.clear();
}
