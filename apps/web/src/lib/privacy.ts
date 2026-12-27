import { useSyncExternalStore } from 'react';
import { formatHkd } from '@ledgerflow/shared';

const PRIVACY_KEY = 'ledgerflow-hide-amounts';
const privacyListeners = new Set<() => void>();
let cachedPrivacyState: boolean | null = null;
let storageBound = false;

function readStoragePrivacy(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PRIVACY_KEY) === 'true';
  } catch {
    return false;
  }
}

function emitPrivacyChange(): void {
  for (const cb of privacyListeners) {
    try {
      cb();
    } catch {
      // ignore
    }
  }
}

function bindStorageListener(): void {
  if (storageBound || typeof window === 'undefined') return;
  storageBound = true;
  window.addEventListener('storage', (e) => {
    if (e.key !== PRIVACY_KEY) return;
    cachedPrivacyState = readStoragePrivacy();
    emitPrivacyChange();
  });
}

export function getSavedPrivacyMode(): boolean {
  if (cachedPrivacyState === null) {
    cachedPrivacyState = readStoragePrivacy();
  }
  return cachedPrivacyState;
}

export function savePrivacyMode(hidden: boolean): void {
  cachedPrivacyState = hidden;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PRIVACY_KEY, hidden ? 'true' : 'false');
    } catch {
      // ignore
    }
  }
  emitPrivacyChange();
}

export function togglePrivacyMode(): boolean {
  const next = !getSavedPrivacyMode();
  savePrivacyMode(next);
  return next;
}

export function subscribePrivacyMode(cb: () => void): () => void {
  bindStorageListener();
  privacyListeners.add(cb);
  return () => {
    privacyListeners.delete(cb);
  };
}

export function usePrivacyMode(): [boolean, () => void, (next: boolean) => void] {
  const hidden = useSyncExternalStore(
    subscribePrivacyMode,
    getSavedPrivacyMode,
    () => false,
  );
  return [hidden, togglePrivacyMode, savePrivacyMode];
}

export function displayHkd(
  cents: number,
  hidden: boolean,
  options?: {
    showPrefix?: boolean;
    showSign?: boolean;
    hideZeroCents?: boolean;
  },
): string {
  if (hidden) {
    return options?.showPrefix === false ? '$••••' : 'HK$••••';
  }
  return formatHkd(cents, options);
}

export function displayPercent(value: number | string, hidden: boolean): string {
  if (hidden) return '••%';
  return typeof value === 'string' && value.endsWith('%') ? value : `${value}%`;
}

/**
 * 隱藏金額模式下，將自由文字（如 AI 回覆、Toast 訊息、對數預覽）內嵌的金額與百分比統一遮蔽，防止邊角外洩。
 */
export function maskAmountsInText(text: string, hidden: boolean): string {
  if (!hidden || !text) return text;
  return text
    .replace(
      /(?:HK\$|US\$|JP¥|CN¥|NT\$|£|€|¥|\$)\s*[+-]?\d[\d,]*(?:\.\d+)?/gi,
      'HK$••••',
    )
    .replace(
      /[+-]?\d[\d,]*(?:\.\d+)?\s*(?:港元|港幣|HKD|蚊|元)/gi,
      'HK$••••',
    )
    .replace(
      /((?:原文|整數|金額|總額|差額|餘額|結餘|應付|實付|合計|尚差|待扣|目標|上限|帶入上次)\s*[：:「『]?\s*)[+-]?\d[\d,]*(?:\.\d+)?/g,
      '$1••••',
    )
    .replace(/\b\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\s*個月/g, '•• / • 個月')
    .replace(/(?:約\s*)?\d+(?:\.\d+)?\s*年/g, '約 •• 年')
    .replace(/\b\d+(?:\.\d+)?\s*個月/g, '•• 個月')
    .replace(/\b\d+(?:\.\d+)?x\b/gi, '••x')
    .replace(/\b\d+(?:\.\d+)?%/g, '••%');
}
