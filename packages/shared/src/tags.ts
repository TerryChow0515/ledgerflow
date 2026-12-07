export const TAG_MAX_LENGTH = 32;
export const MAX_TAGS_PER_ENTRY = 10;

/**
 * 將單個標籤字串正規化：NFKC 正規化、去除前導 `#`、壓縮內部空白並去除前後空白。
 * 若結果為空字串代表無效／空白標籤。
 */
export function normalizeTag(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 將標籤陣列正規化：逐一呼叫 normalizeTag、過濾空白、限制長度至 TAG_MAX_LENGTH、
 * 依小寫去重（保留首次出現的大小寫），並限制最多 MAX_TAGS_PER_ENTRY 個標籤。
 */
export function normalizeTags(rawTags?: ReadonlyArray<string> | null): string[] {
  if (!rawTags || rawTags.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue;
    let normalized = normalizeTag(raw);
    if (!normalized) continue;
    if (normalized.length > TAG_MAX_LENGTH) {
      normalized = normalized.slice(0, TAG_MAX_LENGTH).trim();
    }
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length >= MAX_TAGS_PER_ENTRY) break;
  }
  return result;
}
