/**
 * 清理銀行月結單或信用卡截圖商戶字串開頭的符號與卡種前綴（例如 `##`、`VISA*`、`*1234 `），
 * 預設保留 `HKG` / `HONG KONG` 尾碼以維持既有 OCR 與電郵契約。
 */
export function cleanBankMerchantPrefix(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^#+\s*/, '')
    .replace(/^(?:VISA|MASTERCARD|MC|AMEX|UNIONPAY|CUP)\s*\*\s*/i, '')
    .replace(/^\*\d{4}\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 正規化商戶名稱，用於雙層去重鍵、48 小時重複消費偵測及本機持續學習匹配。
 */
export function normalizeMerchantName(name: string): string {
  return name
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.,/\\()（）'"`~!@#$%^&*+=:;<>?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
