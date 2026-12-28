import { inferInstitutionKeyFromText, type AccountSubType } from '@ledgerflow/shared';
import { redactPiiText } from './pii-redact';

export type ScreenshotRuleSubType = Exclude<AccountSubType, 'adjustment'>;

export interface CustomScreenshotRule {
  id: string;
  accountName: string;
  kind: 'asset' | 'liability';
  subType: ScreenshotRuleSubType;
  icon: string;
  institutionKey: string | null;
  brandKeywords: string[];
  balanceKeywords: string[];
  ignoreKeywords: string[];
  approvedAt: string;
}

export interface SuggestedScreenshotRuleInput {
  accountName: string;
  kind: 'asset' | 'liability';
  subType: ScreenshotRuleSubType;
  icon?: string;
  institutionKey?: string | null;
  brandKeywords: string[];
  balanceKeywords?: string[];
  ignoreKeywords?: string[];
}

export const CUSTOM_SCREENSHOT_RULES_STORAGE_KEY = 'ledgerflow-custom-screenshot-rules-v1';

const ALLOWED_SUBTYPES = new Set<ScreenshotRuleSubType>([
  'bank',
  'ewallet',
  'octopus',
  'cash',
  'time_deposit',
  'investment',
  'mpf',
  'credit_card',
  'general',
]);

const PII_PLACEHOLDER_RE =
  /\[(?:card|acct|octopus_no|hkid|phone|email|address|name|passport|fps_id)\]/gi;

let memoryRulesFallback: CustomScreenshotRule[] = [];

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore private browsing restriction
  }
  return null;
}

function scrubPiiFromRuleText(raw: string, maxLen: number): string {
  const redacted = redactPiiText(raw).text;
  return redacted
    .replace(PII_PLACEHOLDER_RE, ' ')
    .replace(/\d{6,}/g, ' ')
    .replace(/\b\d{4}\s*\(\d\)\b/g, ' ')
    .replace(/[-*Xx]{3,}/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeKeywordList(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const cleaned = scrubPiiFromRuleText(item, 30);
    if (cleaned.length < 2) continue;
    if (/^\d+$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

function defaultIconForSubType(subType: ScreenshotRuleSubType, kind: 'asset' | 'liability'): string {
  if (kind === 'liability' || subType === 'credit_card') return '💳';
  if (subType === 'octopus') return '🐙';
  if (subType === 'ewallet') return '📱';
  if (subType === 'cash') return '💵';
  if (subType === 'time_deposit') return '🏛️';
  if (subType === 'investment') return '📈';
  if (subType === 'mpf') return '🛡️';
  return '🏦';
}

/**
 * 嚴格淨化 AI 建議或用戶編輯的截圖規則：保證絕不儲存任何帳號、卡號、八達通號、電話或個人資料。
 */
export function sanitizeSuggestedScreenshotRule(
  raw: unknown,
): SuggestedScreenshotRuleInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const rawName = typeof obj.accountName === 'string' ? obj.accountName : '';
  const accountName = scrubPiiFromRuleText(rawName, 40);
  if (!accountName || accountName.length < 2) return null;

  const kind: 'asset' | 'liability' = obj.kind === 'liability' ? 'liability' : 'asset';
  const rawSub = typeof obj.subType === 'string' ? (obj.subType as ScreenshotRuleSubType) : null;
  const subType: ScreenshotRuleSubType =
    rawSub && ALLOWED_SUBTYPES.has(rawSub)
      ? kind === 'liability'
        ? 'credit_card'
        : rawSub === 'credit_card'
          ? 'bank'
          : rawSub
      : kind === 'liability'
        ? 'credit_card'
        : 'bank';

  const brandKeywords = sanitizeKeywordList(obj.brandKeywords);
  if (brandKeywords.length === 0) return null;

  const balanceKeywords = sanitizeKeywordList(obj.balanceKeywords);
  const ignoreKeywords = sanitizeKeywordList(obj.ignoreKeywords);

  const icon =
    typeof obj.icon === 'string' && obj.icon.trim().length > 0 && obj.icon.trim().length <= 4
      ? obj.icon.trim()
      : defaultIconForSubType(subType, kind);

  const institutionKey =
    typeof obj.institutionKey === 'string' && obj.institutionKey.trim()
      ? obj.institutionKey.trim().toLowerCase().slice(0, 40)
      : inferInstitutionKeyFromText(accountName, { kind, subType });

  return {
    accountName,
    kind,
    subType,
    icon,
    institutionKey,
    brandKeywords,
    balanceKeywords,
    ignoreKeywords,
  };
}

function readAllRulesRaw(): CustomScreenshotRule[] {
  const storage = getStorage();
  if (!storage) return memoryRulesFallback.slice();
  try {
    const raw = storage.getItem(CUSTOM_SCREENSHOT_RULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is CustomScreenshotRule =>
        Boolean(r && typeof r === 'object' && typeof r.id === 'string' && typeof r.accountName === 'string'),
    );
  } catch {
    return [];
  }
}

function writeAllRulesRaw(rules: CustomScreenshotRule[]): void {
  const storage = getStorage();
  if (!storage) {
    memoryRulesFallback = rules.slice();
    return;
  }
  try {
    storage.setItem(CUSTOM_SCREENSHOT_RULES_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    memoryRulesFallback = rules.slice();
  }
}

export function listCustomScreenshotRules(): CustomScreenshotRule[] {
  return readAllRulesRaw();
}

export function saveApprovedScreenshotRule(
  input: SuggestedScreenshotRuleInput,
): CustomScreenshotRule {
  const clean = sanitizeSuggestedScreenshotRule(input);
  if (!clean) {
    throw new Error('規則內容無效（須含帳戶名稱及至少一個不含個人資料的品牌關鍵字）');
  }

  const current = readAllRulesRaw();
  const dedupeKey = `${clean.kind}|${clean.accountName.toLowerCase()}|${clean.brandKeywords
    .map((k) => k.toLowerCase())
    .sort()
    .join(',')}`;

  const existing = current.find(
    (r) =>
      `${r.kind}|${r.accountName.toLowerCase()}|${r.brandKeywords
        .map((k) => k.toLowerCase())
        .sort()
        .join(',')}` === dedupeKey,
  );

  if (existing) {
    const updated: CustomScreenshotRule = {
      ...existing,
      subType: clean.subType,
      icon: clean.icon ?? existing.icon,
      institutionKey: clean.institutionKey ?? existing.institutionKey,
      balanceKeywords: clean.balanceKeywords ?? [],
      ignoreKeywords: clean.ignoreKeywords ?? [],
      approvedAt: new Date().toISOString(),
    };
    writeAllRulesRaw(current.map((r) => (r.id === existing.id ? updated : r)));
    return updated;
  }

  const created: CustomScreenshotRule = {
    id: `csr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    accountName: clean.accountName,
    kind: clean.kind,
    subType: clean.subType,
    icon: clean.icon ?? defaultIconForSubType(clean.subType, clean.kind),
    institutionKey: clean.institutionKey ?? null,
    brandKeywords: clean.brandKeywords,
    balanceKeywords: clean.balanceKeywords ?? [],
    ignoreKeywords: clean.ignoreKeywords ?? [],
    approvedAt: new Date().toISOString(),
  };

  writeAllRulesRaw([created, ...current].slice(0, 60));
  return created;
}

export function deleteCustomScreenshotRule(id: string): void {
  const next = readAllRulesRaw().filter((r) => r.id !== id);
  writeAllRulesRaw(next);
}

export function clearCustomScreenshotRulesForTesting(): void {
  memoryRulesFallback = [];
  const storage = getStorage();
  try {
    storage?.removeItem(CUSTOM_SCREENSHOT_RULES_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function matchCustomScreenshotRule(
  redactedLines: string[],
  rules: CustomScreenshotRule[],
): CustomScreenshotRule | null {
  if (rules.length === 0 || redactedLines.length === 0) return null;
  const joinedLower = redactedLines.join('\n').toLowerCase();

  let bestRule: CustomScreenshotRule | null = null;
  let bestHits = 0;

  for (const rule of rules) {
    if (!Array.isArray(rule.brandKeywords) || rule.brandKeywords.length === 0) continue;
    let hits = 0;
    let hasDistinctiveHit = false;
    for (const kw of rule.brandKeywords) {
      const kLower = kw.trim().toLowerCase();
      if (kLower.length >= 2 && joinedLower.includes(kLower)) {
        hits += 1;
        if (kLower.length >= 4) hasDistinctiveHit = true;
      }
    }
    if (hits === 0) continue;
    if (rule.brandKeywords.length >= 2 && hits < 2 && !hasDistinctiveHit) continue;
    if (hits > bestHits) {
      bestHits = hits;
      bestRule = rule;
    }
  }

  return bestRule;
}
