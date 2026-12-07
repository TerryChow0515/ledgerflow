/**
 * 正規化商戶名稱，用於雙層去重鍵與 48 小時重複消費偵測。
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
