/**
 * 常用旅遊及網購外幣定義與整數分（cents）匯率換算工具。
 * 所有帳簿入帳金額仍嚴格以 HKD 純整數 cents 儲存，避免任何浮點數累積漂移。
 */

export interface SupportedCurrencyInfo {
  code: string;
  symbol: string;
  label: string;
  flag: string;
  /** 預設參考匯率（1 單位外幣兌港幣 HKD） */
  defaultRateToHkd: number;
  /** 該幣種小數顯示位數（JPY / KRW 通常無小數，但原幣仍統一以 *100 cents 儲存） */
  displayDecimals: number;
}

export const SUPPORTED_CURRENCIES: SupportedCurrencyInfo[] = [
  { code: 'HKD', symbol: 'HK$', label: '港幣', flag: '🇭🇰', defaultRateToHkd: 1, displayDecimals: 2 },
  { code: 'JPY', symbol: '¥', label: '日圓', flag: '🇯🇵', defaultRateToHkd: 0.051, displayDecimals: 0 },
  { code: 'CNY', symbol: 'CN¥', label: '人民幣', flag: '🇨🇳', defaultRateToHkd: 1.08, displayDecimals: 2 },
  { code: 'USD', symbol: 'US$', label: '美元', flag: '🇺🇸', defaultRateToHkd: 7.78, displayDecimals: 2 },
  { code: 'TWD', symbol: 'NT$', label: '新台幣', flag: '🇹🇼', defaultRateToHkd: 0.24, displayDecimals: 0 },
  { code: 'GBP', symbol: '£', label: '英鎊', flag: '🇬🇧', defaultRateToHkd: 9.95, displayDecimals: 2 },
  { code: 'EUR', symbol: '€', label: '歐元', flag: '🇪🇺', defaultRateToHkd: 8.45, displayDecimals: 2 },
  { code: 'KRW', symbol: '₩', label: '韓元', flag: '🇰🇷', defaultRateToHkd: 0.0056, displayDecimals: 0 },
  { code: 'THB', symbol: '฿', label: '泰銖', flag: '🇹🇭', defaultRateToHkd: 0.22, displayDecimals: 2 },
  { code: 'SGD', symbol: 'S$', label: '新加坡元', flag: '🇸🇬', defaultRateToHkd: 5.8, displayDecimals: 2 },
  { code: 'AUD', symbol: 'A$', label: '澳元', flag: '🇦🇺', defaultRateToHkd: 5.08, displayDecimals: 2 },
  { code: 'CAD', symbol: 'C$', label: '加元', flag: '🇨🇦', defaultRateToHkd: 5.58, displayDecimals: 2 },
];

export const DEFAULT_FX_RATES_TO_HKD: Record<string, number> = Object.fromEntries(
  SUPPORTED_CURRENCIES.map((c) => [c.code, c.defaultRateToHkd]),
);

export function getCurrencyInfo(code: string): SupportedCurrencyInfo {
  const upper = code.trim().toUpperCase();
  return (
    SUPPORTED_CURRENCIES.find((c) => c.code === upper) ?? {
      code: upper || 'HKD',
      symbol: `${upper} `,
      label: upper,
      flag: '💱',
      defaultRateToHkd: 1,
      displayDecimals: 2,
    }
  );
}

/**
 * 將原幣整數分（cents）依指定匯率（1 原幣 = fxRate HKD）換算為港幣整數分（HKD cents）。
 * 僅於單筆輸入換算時四捨五入一次至最近港仙，後續帳簿加減完全保持整數運算。
 */
export function convertForeignCentsToHkdCents(
  originalAmountCents: number,
  fxRate: number,
): number {
  if (!Number.isInteger(originalAmountCents) || originalAmountCents <= 0) {
    throw new Error('原幣金額必須為大於 0 的整數分');
  }
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    throw new Error('匯率必須為大於 0 的有效數值');
  }
  const hkdCents = Math.round(originalAmountCents * fxRate);
  if (!Number.isSafeInteger(hkdCents) || hkdCents <= 0) {
    throw new Error('換算後的港幣金額必須大於 HK$0.00');
  }
  return hkdCents;
}

/**
 * 格式化原幣金額顯示（例如 JPY 320000 cents -> "¥3,200"；CNY 8850 cents -> "CN¥88.50"）。
 */
export function formatForeignAmount(originalAmountCents: number, currencyCode: string): string {
  const info = getCurrencyInfo(currencyCode);
  const abs = Math.abs(Math.trunc(originalAmountCents));
  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  const majorStr = major.toLocaleString('en-US');
  const sign = originalAmountCents < 0 ? '-' : '';
  if (info.displayDecimals === 0 && minor === 0) {
    return `${sign}${info.symbol}${majorStr}`;
  }
  return `${sign}${info.symbol}${majorStr}.${String(minor).padStart(2, '0')}`;
}
