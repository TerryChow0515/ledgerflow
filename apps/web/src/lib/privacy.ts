import { formatHkd } from '@ledgerflow/shared';

const PRIVACY_KEY = 'ledgerflow-hide-amounts';

export function getSavedPrivacyMode(): boolean {
  return window.localStorage.getItem(PRIVACY_KEY) === 'true';
}

export function savePrivacyMode(hidden: boolean): void {
  window.localStorage.setItem(PRIVACY_KEY, hidden ? 'true' : 'false');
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
    .replace(/\b\d+(?:\.\d+)?%/g, '••%');
}
