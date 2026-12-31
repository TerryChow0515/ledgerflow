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

export interface StandardizedMerchantResult {
  merchantName: string;
  branch: string | null;
}

const CANONICAL_BRAND_ALIASES: ReadonlyArray<{
  canonical: string;
  tokenRe: RegExp;
  matchRe: RegExp;
}> = [
  {
    canonical: '壽司郎',
    tokenRe: /(?:壽司郎|sushiro|スシロー)/i,
    matchRe: /(?:壽司郎|sushiro|スシロー)/i,
  },
];

const NON_BRANCH_PARENS_RE =
  /^(?:hk|hkg|hong\s*kong|ltd\.?|limited|co\.?|inc\.?|asia|china|hk\s*ltd|the\s+second|usj専用|卡|銀行|信用卡|轉數快|八達通|\d+)$/i;

function cleanExtractedBranch(rawBranch: string): string | null {
  let b = rawBranch.normalize('NFKC').trim();
  for (let i = 0; i < 3; i += 1) {
    const prev = b;
    b = b
      .replace(/^[\s()（）\-–—:：/·,]+/, '')
      .replace(/[\s()（）\-–—:：/·,]+$/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    // 移除獨立地區／公司尾碼（避免把 "SUSHIRO HONG KONG" 或 "(HONG KONG) LTD" 當成分店）
    b = b
      .replace(/\s+(?:HKG|HK|HONG\s+KONG|LTD\.?|LIMITED|CO\.?)\s*$/i, '')
      .replace(/^(?:HKG|HK|HONG\s+KONG)\s+/i, '')
      .replace(/^[\s()（）\-–—:：/·,]+/, '')
      .replace(/[\s()（）\-–—:：/·,]+$/, '')
      .trim();
    if (b === prev) break;
  }
  if (!b) return null;
  if (NON_BRANCH_PARENS_RE.test(b)) return null;
  if (/^\d{1,5}$/.test(b)) return null;
  return b.slice(0, 60);
}

/**
 * 統一商戶品牌名稱並自動抽離分店名（例：`壽司郎(Quarry Bay)` / `Sushiro Jordan JD Mall` / `壽司郎 佐敦薈店`
 * 統一成 `{ merchantName: '壽司郎', branch: 'Quarry Bay' | 'Jordan JD Mall' | '佐敦薈店' }`）。
 * 一般銀行卡結單尾碼（如 `TAMJAI SAMGOR HK`、`MCDONALD'S HK 164`、`PARKNSHOP (HK) LTD`）原樣保留不誤拆。
 */
export function standardizeMerchantAndBranch(
  raw: string,
  preferredCanonical?: string | null,
): StandardizedMerchantResult {
  const clean = cleanBankMerchantPrefix(raw).normalize('NFKC').trim();
  if (!clean) {
    return {
      merchantName: preferredCanonical?.trim() || '',
      branch: null,
    };
  }

  const preferred = preferredCanonical?.trim() || '';

  // Layer 1: 已知中英日品牌別名表（或學習記憶／範本指定的 canonicalMerchant）
  const aliasHit = CANONICAL_BRAND_ALIASES.find(
    (a) => a.matchRe.test(clean) || (preferred && a.matchRe.test(preferred)),
  );
  if (aliasHit) {
    const targetName = preferred || aliasHit.canonical;
    // 先取品牌詞前後括號或剩餘字串
    const remainderRaw = clean.replace(aliasHit.tokenRe, ' ').replace(/\s{2,}/g, ' ').trim();
    const branch = remainderRaw ? cleanExtractedBranch(remainderRaw) : null;
    return { merchantName: targetName, branch };
  }

  if (preferred && clean.toLowerCase().includes(preferred.toLowerCase())) {
    const idx = clean.toLowerCase().indexOf(preferred.toLowerCase());
    const after = `${clean.slice(0, idx)} ${clean.slice(idx + preferred.length)}`.trim();
    const branch = after ? cleanExtractedBranch(after) : null;
    return { merchantName: preferred, branch };
  }

  // Layer 2: 通用分店拆離 — 括號分店名 `商戶 (分店)`
  const parenMatch = /^(.{2,}?)\s*[（(]([^()（）]{1,40})[)）]\s*$/.exec(clean);
  if (parenMatch) {
    const brandPart = parenMatch[1]!.trim();
    const branchCand = cleanExtractedBranch(parenMatch[2]!);
    if (brandPart.length >= 2 && branchCand) {
      return { merchantName: brandPart, branch: branchCand };
    }
  }

  // Layer 3: 通用分店拆離 — 空白分隔「XXX分店 / XXX門市 / XXX店」
  const shopSuffixMatch = /^(.{2,}?)\s+([\u4e00-\u9fffA-Za-z0-9]{1,12}(?:分店|門市|店))$/.exec(clean);
  if (shopSuffixMatch) {
    const brandPart = shopSuffixMatch[1]!.trim();
    const branchCand = shopSuffixMatch[2]!.trim();
    if (brandPart.length >= 2 && branchCand.length >= 2) {
      return { merchantName: brandPart, branch: branchCand };
    }
  }

  return { merchantName: clean, branch: null };
}

/**
 * 將抽離出的分店名稱安全合併至備註欄（避免重複寫入）。
 */
export function mergeBranchIntoNote(
  note: string | null | undefined,
  branch: string | null | undefined,
): string | null {
  const cleanNote = (note ?? '').trim();
  const cleanBranch = (branch ?? '').trim();
  if (!cleanBranch) return cleanNote || null;
  if (cleanNote.toLowerCase().includes(cleanBranch.toLowerCase())) {
    return cleanNote.slice(0, 240);
  }
  const branchTag = `分店：${cleanBranch}`;
  if (!cleanNote) return branchTag.slice(0, 240);
  return `${branchTag} · ${cleanNote}`.slice(0, 240);
}
