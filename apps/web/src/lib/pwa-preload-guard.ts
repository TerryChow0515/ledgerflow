const PRELOAD_RELOAD_TS_KEY = 'ledgerflow-preload-reload-ts-v45';
const RELOAD_COOLDOWN_MS = 60_000;

export function isDynamicChunkLoadError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : '';
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Unable to preload CSS/i.test(msg)
  );
}

export function triggerGuardedReload(nowMs = Date.now(), reloadFn?: () => void): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const prevRaw = window.sessionStorage?.getItem(PRELOAD_RELOAD_TS_KEY);
    const prevTs = prevRaw ? Number(prevRaw) : 0;
    if (Number.isFinite(prevTs) && prevTs > 0 && nowMs - prevTs < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage?.setItem(PRELOAD_RELOAD_TS_KEY, String(nowMs));
  } catch {
    // sessionStorage 不可用時仍允許執行單次重載
  }
  if (reloadFn) {
    reloadFn();
  } else {
    window.location.reload();
  }
  return true;
}

/**
 * v4.5: 攔截 PWA 版本更新期間舊分頁點擊懶載入分頁時產生的 Vite chunk 過期錯誤，
 * 以 60 秒防循環守衛安全重載至最新版本，徹底消除白畫面與控制台報錯。
 */
export function installVitePreloadErrorGuard(reloadFn?: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const onPreloadError = (event: Event) => {
    if (typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    triggerGuardedReload(Date.now(), reloadFn);
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    if (isDynamicChunkLoadError(event.reason)) {
      if (typeof event.preventDefault === 'function') {
        event.preventDefault();
      }
      triggerGuardedReload(Date.now(), reloadFn);
    }
  };

  window.addEventListener('vite:preloadError', onPreloadError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
  };
}
