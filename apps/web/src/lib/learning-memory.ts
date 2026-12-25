import {
  cleanBankMerchantPrefix,
  normalizeMerchantName,
  type AccountDto,
  type BankTemplateHintDto,
  type LearningFeedbackInput,
  type LearningFeedbackSource,
  type LocalLearningMemoryDto,
  type MerchantLearningRuleDto,
} from '@ledgerflow/shared';

export const MAX_MERCHANT_LEARNING_RULES = 500;
export const MAX_BANK_TEMPLATE_HINTS = 100;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_SOURCES = new Set<LearningFeedbackSource>([
  'quick_entry',
  'edit_entry',
  'review_queue',
  'pdf_import',
  'gmail_import',
  'csv_import',
  'ocr_draft',
]);
const VALID_TX_KINDS = new Set<'expense' | 'income' | 'refund' | 'transfer'>([
  'expense',
  'income',
  'refund',
  'transfer',
]);

export interface LearningSuggestionMatch {
  rule: MerchantLearningRuleDto;
  matchType: 'exact' | 'substring';
  canonicalMerchantName: string | null;
  expenseAccountId: string | null;
  expenseAccountName: string | null;
  preferredAccountId: string | null;
  preferredTxKind: 'expense' | 'income' | 'refund' | 'transfer' | null;
  counterAccountId: string | null;
  confidenceScore: number;
}

function generateLearningId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function toEpoch(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function canonicalIso(raw: unknown, fallbackIso: string): string {
  if (typeof raw !== 'string') return fallbackIso;
  const trimmed = raw.trim();
  if (!trimmed) return fallbackIso;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, maxLen);
  if (!trimmed || DANGEROUS_KEYS.has(trimmed)) return '';
  return trimmed;
}

function sanitizeId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 80);
  if (!trimmed || DANGEROUS_KEYS.has(trimmed)) return null;
  return trimmed;
}

function clampConfidence(raw: unknown, fallback = 70): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function clampNonNegInt(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(1_000_000, Math.trunc(raw)));
}

export function normalizeLearningPattern(rawMerchant: string): string {
  const cleaned = cleanBankMerchantPrefix(rawMerchant);
  const norm = normalizeMerchantName(cleaned).slice(0, 120).trim();
  if (!norm || DANGEROUS_KEYS.has(norm)) return '';
  return norm;
}

export function createEmptyLearningMemory(now = new Date()): LocalLearningMemoryDto {
  return {
    version: 1,
    merchantRules: [],
    bankHints: [],
    totalFeedbackEvents: 0,
    updatedAt: now.toISOString(),
  };
}

function evictMerchantRules(rules: MerchantLearningRuleDto[]): MerchantLearningRuleDto[] {
  if (rules.length <= MAX_MERCHANT_LEARNING_RULES) return rules;
  return rules
    .slice()
    .sort((a, b) => {
      const scoreA = a.confidenceScore + Math.min(40, (a.confirmCount + a.correctionCount) * 2);
      const scoreB = b.confidenceScore + Math.min(40, (b.confirmCount + b.correctionCount) * 2);
      const timeDiff = toEpoch(b.lastUsedAt) - toEpoch(a.lastUsedAt);
      if (scoreB !== scoreA) {
        // 結合分數與近用時間：高信心或近期常使用規則優先保留
        const rankA = scoreA + toEpoch(a.lastUsedAt) / 1e11;
        const rankB = scoreB + toEpoch(b.lastUsedAt) / 1e11;
        return rankB - rankA;
      }
      return timeDiff;
    })
    .slice(0, MAX_MERCHANT_LEARNING_RULES);
}

function evictBankHints(hints: BankTemplateHintDto[]): BankTemplateHintDto[] {
  if (hints.length <= MAX_BANK_TEMPLATE_HINTS) return hints;
  return hints
    .slice()
    .sort((a, b) => {
      if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
      return toEpoch(b.updatedAt) - toEpoch(a.updatedAt);
    })
    .slice(0, MAX_BANK_TEMPLATE_HINTS);
}

function ruleHasAnyTarget(rule: MerchantLearningRuleDto): boolean {
  return Boolean(
    rule.expenseAccountId ||
      rule.preferredAccountId ||
      rule.counterAccountId ||
      rule.canonicalMerchantName ||
      rule.preferredTxKind === 'transfer',
  );
}

/**
 * 防禦式正規化本機持續學習記憶：
 * 對損毀、缺欄、非陣列或含失效帳戶 ID 的記憶安全清洗回退，絕不拋錯中斷啟動或同步。
 */
export function normalizeLearningMemory(
  raw: unknown,
  validAccountIds?: ReadonlySet<string>,
): LocalLearningMemoryDto {
  const nowIso = new Date().toISOString();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyLearningMemory();
  }
  const obj = raw as Record<string, unknown>;
  const rawRules = Array.isArray(obj.merchantRules) ? obj.merchantRules : [];
  const rawHints = Array.isArray(obj.bankHints) ? obj.bankHints : [];

  const ruleMap = new Map<string, MerchantLearningRuleDto>();
  for (const item of rawRules) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const rawPattern = sanitizeText(r.normalizedPattern, 120) || sanitizeText(r.displayPattern, 120);
    const normalizedPattern = normalizeLearningPattern(rawPattern);
    if (normalizedPattern.length < 2) continue;

    const displayPattern = sanitizeText(r.displayPattern, 120) || normalizedPattern;
    const canonicalMerchantName = sanitizeText(r.canonicalMerchantName, 120) || null;

    let expenseAccountId = sanitizeId(r.expenseAccountId);
    let expenseAccountName = sanitizeText(r.expenseAccountName, 80) || null;
    let preferredAccountId = sanitizeId(r.preferredAccountId);
    let counterAccountId = sanitizeId(r.counterAccountId);

    if (validAccountIds) {
      if (expenseAccountId && !validAccountIds.has(expenseAccountId)) {
        expenseAccountId = null;
        expenseAccountName = null;
      }
      if (preferredAccountId && !validAccountIds.has(preferredAccountId)) {
        preferredAccountId = null;
      }
      if (counterAccountId && !validAccountIds.has(counterAccountId)) {
        counterAccountId = null;
      }
    }
    if (!expenseAccountId) expenseAccountName = null;

    const preferredTxKind =
      typeof r.preferredTxKind === 'string' &&
      VALID_TX_KINDS.has(r.preferredTxKind as 'expense' | 'income' | 'refund' | 'transfer')
        ? (r.preferredTxKind as 'expense' | 'income' | 'refund' | 'transfer')
        : null;

    const normalizedRule: MerchantLearningRuleDto = {
      id: sanitizeId(r.id) ?? generateLearningId(),
      normalizedPattern,
      displayPattern,
      canonicalMerchantName,
      expenseAccountId,
      expenseAccountName,
      preferredAccountId,
      preferredTxKind,
      counterAccountId,
      confidenceScore: clampConfidence(r.confidenceScore, 70),
      confirmCount: clampNonNegInt(r.confirmCount, 0),
      correctionCount: clampNonNegInt(r.correctionCount, 0),
      isActive: typeof r.isActive === 'boolean' ? r.isActive : true,
      lastSource:
        typeof r.lastSource === 'string' && VALID_SOURCES.has(r.lastSource as LearningFeedbackSource)
          ? (r.lastSource as LearningFeedbackSource)
          : 'review_queue',
      createdAt: canonicalIso(r.createdAt, nowIso),
      updatedAt: canonicalIso(r.updatedAt, nowIso),
      lastUsedAt: canonicalIso(r.lastUsedAt, nowIso),
    };

    if (validAccountIds && !ruleHasAnyTarget(normalizedRule)) {
      continue;
    }

    const prev = ruleMap.get(normalizedPattern);
    if (
      !prev ||
      toEpoch(normalizedRule.updatedAt) > toEpoch(prev.updatedAt) ||
      (toEpoch(normalizedRule.updatedAt) === toEpoch(prev.updatedAt) &&
        normalizedRule.confidenceScore > prev.confidenceScore)
    ) {
      ruleMap.set(normalizedPattern, normalizedRule);
    }
  }

  const hintMap = new Map<string, BankTemplateHintDto>();
  for (const item of rawHints) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const h = item as Record<string, unknown>;
    const bankHint = sanitizeText(h.bankHint, 80);
    const accountId = sanitizeId(h.accountId);
    if (!bankHint || !accountId) continue;
    if (validAccountIds && !validAccountIds.has(accountId)) continue;

    let preferredFpsTargetAccountId = sanitizeId(h.preferredFpsTargetAccountId);
    if (
      preferredFpsTargetAccountId &&
      validAccountIds &&
      !validAccountIds.has(preferredFpsTargetAccountId)
    ) {
      preferredFpsTargetAccountId = null;
    }

    const hintKey = bankHint.toLowerCase();
    const normalizedHint: BankTemplateHintDto = {
      id: sanitizeId(h.id) ?? generateLearningId(),
      bankHint,
      accountId,
      preferredFpsTargetAccountId,
      hitCount: Math.max(1, clampNonNegInt(h.hitCount, 1)),
      updatedAt: canonicalIso(h.updatedAt, nowIso),
    };

    const prev = hintMap.get(hintKey);
    if (!prev || toEpoch(normalizedHint.updatedAt) >= toEpoch(prev.updatedAt)) {
      hintMap.set(hintKey, normalizedHint);
    }
  }

  return {
    version: 1,
    merchantRules: evictMerchantRules(Array.from(ruleMap.values())),
    bankHints: evictBankHints(Array.from(hintMap.values())),
    totalFeedbackEvents: clampNonNegInt(obj.totalFeedbackEvents, 0),
    updatedAt: canonicalIso(obj.updatedAt, nowIso),
  };
}

/**
 * 記錄用戶確認或修正回饋至本機學習記憶：
 * - 初次確認 confidence=70；初次修正 confidence=80
 * - 同方向確認/修正每次 +5（上限 100）
 * - 修正為不同分類或不同 txKind 時立即切換目標，correctionCount + 1，confidence = max(75, prev - 5)
 */
export function recordLearningFeedbackInMemory(
  memory: LocalLearningMemoryDto | null | undefined,
  input: LearningFeedbackInput,
  accounts?: AccountDto[],
  now = new Date(),
): LocalLearningMemoryDto {
  const base = normalizeLearningMemory(memory);
  const nowIso = now.toISOString();
  const accountsById = accounts ? new Map(accounts.map((a) => [a.id, a])) : null;

  const displayClean = cleanBankMerchantPrefix(input.rawMerchantName).slice(0, 120).trim();
  const pattern = normalizeLearningPattern(displayClean);

  const rawCorrected = input.correctedMerchantName
    ? cleanBankMerchantPrefix(input.correctedMerchantName).slice(0, 120).trim()
    : '';
  const correctedNorm = rawCorrected ? normalizeLearningPattern(rawCorrected) : '';
  const canonicalFromInput =
    rawCorrected && !DANGEROUS_KEYS.has(rawCorrected) && correctedNorm !== pattern
      ? rawCorrected
      : null;

  const validExpAcc = input.expenseAccountId
    ? accountsById
      ? (() => {
          const a = accountsById.get(input.expenseAccountId!);
          return a && a.kind === 'expense' ? a : null;
        })()
      : { id: input.expenseAccountId, name: null as string | null }
    : null;
  const validExpId = validExpAcc?.id ?? null;

  const validPayId = input.accountId
    ? accountsById
      ? (() => {
          const a = accountsById.get(input.accountId!);
          return a && (a.kind === 'asset' || a.kind === 'liability') ? a.id : null;
        })()
      : input.accountId
    : null;

  const validCounterId = input.counterAccountId
    ? accountsById
      ? (() => {
          const a = accountsById.get(input.counterAccountId!);
          return a && (a.kind === 'asset' || a.kind === 'liability') ? a.id : null;
        })()
      : input.counterAccountId
    : null;

  let nextRules = base.merchantRules.slice();
  let ruleChanged = false;

  if (pattern.length >= 2) {
    const existingIdx = nextRules.findIndex((r) => r.normalizedPattern === pattern);
    if (existingIdx >= 0) {
      const existing = nextRules[existingIdx]!;
      const isExpenseLike = input.txKind === 'expense' || input.txKind === 'refund';

      const txKindChanged =
        existing.preferredTxKind !== null && existing.preferredTxKind !== input.txKind;
      const categoryChanged =
        isExpenseLike &&
        validExpId !== null &&
        existing.expenseAccountId !== null &&
        validExpId !== existing.expenseAccountId;
      const counterChanged =
        input.txKind === 'transfer' &&
        validCounterId !== null &&
        existing.counterAccountId !== null &&
        validCounterId !== existing.counterAccountId;
      const isOverride = txKindChanged || categoryChanged || counterChanged;

      const nextExpenseAccountId = isExpenseLike
        ? (validExpId ?? (txKindChanged ? null : existing.expenseAccountId))
        : null;
      const nextExpenseAccountName = nextExpenseAccountId
        ? (validExpAcc && validExpAcc.id === nextExpenseAccountId
            ? validExpAcc.name
            : existing.expenseAccountName) ?? null
        : null;
      const nextPreferredAccountId = validPayId ?? existing.preferredAccountId;
      const nextCounterAccountId =
        input.txKind === 'transfer' ? (validCounterId ?? existing.counterAccountId) : null;
      const nextCanonical = canonicalFromInput ?? existing.canonicalMerchantName;

      let nextConfidence = existing.confidenceScore;
      let nextConfirmCount = existing.confirmCount;
      let nextCorrectionCount = existing.correctionCount;

      if (isOverride) {
        nextConfidence = Math.max(75, existing.confidenceScore - 5);
        nextCorrectionCount += 1;
      } else {
        nextConfidence = Math.min(100, existing.confidenceScore + 5);
        if (input.wasCorrected) {
          nextCorrectionCount += 1;
        } else {
          nextConfirmCount += 1;
        }
      }

      nextRules[existingIdx] = {
        ...existing,
        displayPattern: displayClean || existing.displayPattern,
        canonicalMerchantName: nextCanonical,
        expenseAccountId: nextExpenseAccountId,
        expenseAccountName: nextExpenseAccountName,
        preferredAccountId: nextPreferredAccountId,
        preferredTxKind: input.txKind,
        counterAccountId: nextCounterAccountId,
        confidenceScore: nextConfidence,
        confirmCount: nextConfirmCount,
        correctionCount: nextCorrectionCount,
        isActive: true,
        lastSource: input.source,
        updatedAt: nowIso,
        lastUsedAt: nowIso,
      };
      ruleChanged = true;
    } else {
      const isExpenseLike = input.txKind === 'expense' || input.txKind === 'refund';
      const newRule: MerchantLearningRuleDto = {
        id: generateLearningId(),
        normalizedPattern: pattern,
        displayPattern: displayClean || pattern,
        canonicalMerchantName: canonicalFromInput,
        expenseAccountId: isExpenseLike ? validExpId : null,
        expenseAccountName: isExpenseLike && validExpAcc ? validExpAcc.name : null,
        preferredAccountId: validPayId,
        preferredTxKind: input.txKind,
        counterAccountId: input.txKind === 'transfer' ? validCounterId : null,
        confidenceScore: input.wasCorrected ? 80 : 70,
        confirmCount: input.wasCorrected ? 0 : 1,
        correctionCount: input.wasCorrected ? 1 : 0,
        isActive: true,
        lastSource: input.source,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastUsedAt: nowIso,
      };
      if (ruleHasAnyTarget(newRule)) {
        nextRules.push(newRule);
        ruleChanged = true;
      }
    }
  }

  let nextHints = base.bankHints.slice();
  let hintChanged = false;
  const cleanBankHint = sanitizeText(input.bankHint, 80);
  if (cleanBankHint && validPayId) {
    const hintIdx = nextHints.findIndex(
      (h) => h.bankHint.toLowerCase() === cleanBankHint.toLowerCase(),
    );
    const fpsTargetId = input.txKind === 'transfer' && validCounterId ? validCounterId : null;
    if (hintIdx >= 0) {
      const prev = nextHints[hintIdx]!;
      nextHints[hintIdx] = {
        ...prev,
        bankHint: cleanBankHint,
        accountId: validPayId,
        preferredFpsTargetAccountId: fpsTargetId ?? prev.preferredFpsTargetAccountId,
        hitCount: prev.hitCount + 1,
        updatedAt: nowIso,
      };
    } else {
      nextHints.push({
        id: generateLearningId(),
        bankHint: cleanBankHint,
        accountId: validPayId,
        preferredFpsTargetAccountId: fpsTargetId,
        hitCount: 1,
        updatedAt: nowIso,
      });
    }
    hintChanged = true;
  }

  if (!ruleChanged && !hintChanged) {
    return base;
  }

  return {
    version: 1,
    merchantRules: evictMerchantRules(nextRules),
    bankHints: evictBankHints(nextHints),
    totalFeedbackEvents: base.totalFeedbackEvents + 1,
    updatedAt: nowIso,
  };
}

const GENERIC_STEM_STOPWORDS = new Set([
  'fps',
  'edda',
  'atm',
  'pos',
  'payment',
  'transfer',
  'autopay',
  'alipay',
  'alipayhk',
  'payme',
  'wechat',
  'hkd',
  'usd',
  'hong',
  'kong',
  'hkg',
  'ltd',
  'limited',
  'store',
  'shop',
  'branch',
  'card',
  'bank',
  'merchant',
  'test',
  'item',
]);

function extractMerchantBrandStem(norm: string): string {
  // 僅剝除明確的分店／門市／地區／#編號後綴（避免將 MERCHANT_0000 與 MERCHANT_0519 誤併為同一詞幹）
  const stripped = norm
    .replace(
      /(?:\s+(?:(?:store|shop|branch|no\.?|ref|id|pos)\s*[a-z0-9#\-]*|hk|hkg|hong\s*kong|kowloon|nt|central|causeway\s*bay|tsim\s*sha\s*tsui|mong\s*kok|#\w+))+$/i,
      '',
    )
    .replace(/\s*#\d+$/i, '')
    .trim();
  if (
    stripped.length >= 3 &&
    stripped !== norm &&
    !GENERIC_STEM_STOPWORDS.has(stripped)
  ) {
    return stripped;
  }
  return '';
}

/**
 * 查詢商戶學習建議：
 * 僅匹配 isActive === true 且目標分類／帳戶仍存在於 validAccountIds（若有提供）的規則；
 * 精確匹配優先，其次最長子字串／別名或同品牌詞幹（如 WELLCOME 102 -> WELLCOME 205）匹配。
 */
export function lookupLearningSuggestion(
  memory: LocalLearningMemoryDto | null | undefined,
  rawMerchant: string,
  txKind?: 'expense' | 'income' | 'refund' | 'transfer',
  validAccountIds?: ReadonlySet<string>,
): LearningSuggestionMatch | null {
  if (!memory || !Array.isArray(memory.merchantRules) || memory.merchantRules.length === 0) {
    return null;
  }
  const queryNorm = normalizeLearningPattern(rawMerchant);
  if (queryNorm.length < 2) return null;
  const queryStem = extractMerchantBrandStem(queryNorm);

  interface Candidate {
    rule: MerchantLearningRuleDto;
    matchType: 'exact' | 'substring';
    matchLength: number;
    expenseAccountId: string | null;
    expenseAccountName: string | null;
    preferredAccountId: string | null;
    counterAccountId: string | null;
    kindMatches: boolean;
  }

  const exactCandidates: Candidate[] = [];
  const subCandidates: Candidate[] = [];

  for (const rule of memory.merchantRules) {
    if (!rule.isActive) continue;
    if (!rule.normalizedPattern || rule.normalizedPattern.length < 2) continue;

    const expenseAccountId =
      rule.expenseAccountId && (!validAccountIds || validAccountIds.has(rule.expenseAccountId))
        ? rule.expenseAccountId
        : null;
    const expenseAccountName = expenseAccountId ? (rule.expenseAccountName ?? null) : null;
    const preferredAccountId =
      rule.preferredAccountId && (!validAccountIds || validAccountIds.has(rule.preferredAccountId))
        ? rule.preferredAccountId
        : null;
    const counterAccountId =
      rule.counterAccountId && (!validAccountIds || validAccountIds.has(rule.counterAccountId))
        ? rule.counterAccountId
        : null;

    const hasUsableTarget = Boolean(
      expenseAccountId || preferredAccountId || counterAccountId || rule.canonicalMerchantName,
    );
    if (!hasUsableTarget) continue;

    const canonicalNorm = rule.canonicalMerchantName
      ? normalizeLearningPattern(rule.canonicalMerchantName)
      : '';
    const isExact =
      rule.normalizedPattern === queryNorm ||
      (canonicalNorm.length >= 2 && canonicalNorm === queryNorm);

    const kindMatches = !txKind || !rule.preferredTxKind || rule.preferredTxKind === txKind;

    if (isExact) {
      exactCandidates.push({
        rule,
        matchType: 'exact',
        matchLength: rule.normalizedPattern.length,
        expenseAccountId,
        expenseAccountName,
        preferredAccountId,
        counterAccountId,
        kindMatches,
      });
      continue;
    }

    const isSubstring =
      queryNorm.includes(rule.normalizedPattern) ||
      rule.normalizedPattern.includes(queryNorm) ||
      (canonicalNorm.length >= 2 &&
        (queryNorm.includes(canonicalNorm) || canonicalNorm.includes(queryNorm)));

    if (isSubstring) {
      const matchLength = Math.max(
        queryNorm.includes(rule.normalizedPattern) || rule.normalizedPattern.includes(queryNorm)
          ? rule.normalizedPattern.length
          : 0,
        canonicalNorm.length >= 2 &&
          (queryNorm.includes(canonicalNorm) || canonicalNorm.includes(queryNorm))
          ? canonicalNorm.length
          : 0,
      );
      subCandidates.push({
        rule,
        matchType: 'substring',
        matchLength,
        expenseAccountId,
        expenseAccountName,
        preferredAccountId,
        counterAccountId,
        kindMatches,
      });
      continue;
    }

    const ruleStem = extractMerchantBrandStem(rule.normalizedPattern);
    if (
      queryStem.length >= 3 &&
      ruleStem.length >= 3 &&
      (queryStem === ruleStem ||
        queryNorm.startsWith(`${ruleStem} `) ||
        rule.normalizedPattern.startsWith(`${queryStem} `))
    ) {
      subCandidates.push({
        rule,
        matchType: 'substring',
        matchLength: Math.min(queryStem.length, ruleStem.length),
        expenseAccountId,
        expenseAccountName,
        preferredAccountId,
        counterAccountId,
        kindMatches,
      });
    }
  }

  const pickBest = (list: Candidate[]): Candidate | null => {
    if (list.length === 0) return null;
    return list.slice().sort((a, b) => {
      if (b.matchLength !== a.matchLength) return b.matchLength - a.matchLength;
      if (a.kindMatches !== b.kindMatches) return a.kindMatches ? -1 : 1;
      if (b.rule.confidenceScore !== a.rule.confidenceScore) {
        return b.rule.confidenceScore - a.rule.confidenceScore;
      }
      return toEpoch(b.rule.lastUsedAt) - toEpoch(a.rule.lastUsedAt);
    })[0]!;
  };

  const winner = pickBest(exactCandidates) ?? pickBest(subCandidates);
  if (!winner) return null;

  return {
    rule: winner.rule,
    matchType: winner.matchType,
    canonicalMerchantName: winner.rule.canonicalMerchantName,
    expenseAccountId: winner.expenseAccountId,
    expenseAccountName: winner.expenseAccountName,
    preferredAccountId: winner.preferredAccountId,
    preferredTxKind: winner.rule.preferredTxKind,
    counterAccountId: winner.counterAccountId,
    confidenceScore: winner.rule.confidenceScore,
  };
}

export function lookupBankHintLearning(
  memory: LocalLearningMemoryDto | null | undefined,
  bankHint: string | null | undefined,
  validAccountIds?: ReadonlySet<string>,
): BankTemplateHintDto | null {
  if (!memory || !Array.isArray(memory.bankHints) || !bankHint) return null;
  const key = bankHint.trim().toLowerCase();
  if (!key) return null;

  const candidates = memory.bankHints.filter((h) => {
    if (validAccountIds && !validAccountIds.has(h.accountId)) return false;
    const hKey = h.bankHint.trim().toLowerCase();
    return hKey === key || hKey.includes(key) || key.includes(hKey);
  });
  if (candidates.length === 0) return null;

  const best = candidates.slice().sort((a, b) => {
    const aExact = a.bankHint.trim().toLowerCase() === key ? 1 : 0;
    const bExact = b.bankHint.trim().toLowerCase() === key ? 1 : 0;
    if (bExact !== aExact) return bExact - aExact;
    if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
    return toEpoch(b.updatedAt) - toEpoch(a.updatedAt);
  })[0]!;

  return {
    ...best,
    preferredFpsTargetAccountId:
      best.preferredFpsTargetAccountId &&
      (!validAccountIds || validAccountIds.has(best.preferredFpsTargetAccountId))
        ? best.preferredFpsTargetAccountId
        : null,
  };
}

/**
 * 當分類或帳戶被刪除／重新指派時，同步清理或遷移學習記憶內的引用。
 */
export function pruneDeletedAccountFromLearningMemory(
  memory: LocalLearningMemoryDto | null | undefined,
  deletedAccountId: string,
  replacementAccountId?: string | null,
  replacementAccountName?: string | null,
): LocalLearningMemoryDto {
  const base = normalizeLearningMemory(memory);
  const nowIso = new Date().toISOString();

  const nextRules: MerchantLearningRuleDto[] = [];
  for (const r of base.merchantRules) {
    let expenseAccountId = r.expenseAccountId;
    let expenseAccountName = r.expenseAccountName;
    let preferredAccountId = r.preferredAccountId;
    let counterAccountId = r.counterAccountId;

    if (replacementAccountId) {
      if (expenseAccountId === deletedAccountId) {
        expenseAccountId = replacementAccountId;
        expenseAccountName = replacementAccountName ?? expenseAccountName;
      }
      if (preferredAccountId === deletedAccountId) {
        preferredAccountId = replacementAccountId;
      }
      if (counterAccountId === deletedAccountId) {
        counterAccountId = replacementAccountId;
      }
    } else {
      if (expenseAccountId === deletedAccountId) {
        expenseAccountId = null;
        expenseAccountName = null;
      }
      if (preferredAccountId === deletedAccountId) {
        preferredAccountId = null;
      }
      if (counterAccountId === deletedAccountId) {
        counterAccountId = null;
      }
    }

    const updatedRule: MerchantLearningRuleDto = {
      ...r,
      expenseAccountId,
      expenseAccountName,
      preferredAccountId,
      counterAccountId,
    };
    if (ruleHasAnyTarget(updatedRule)) {
      nextRules.push(updatedRule);
    }
  }

  const nextHints: BankTemplateHintDto[] = [];
  for (const h of base.bankHints) {
    if (h.accountId === deletedAccountId) {
      if (replacementAccountId) {
        nextHints.push({
          ...h,
          accountId: replacementAccountId,
          preferredFpsTargetAccountId:
            h.preferredFpsTargetAccountId === deletedAccountId
              ? replacementAccountId
              : h.preferredFpsTargetAccountId,
        });
      }
      continue;
    }
    nextHints.push({
      ...h,
      preferredFpsTargetAccountId:
        h.preferredFpsTargetAccountId === deletedAccountId
          ? (replacementAccountId ?? null)
          : h.preferredFpsTargetAccountId,
    });
  }

  return {
    ...base,
    merchantRules: nextRules,
    bankHints: nextHints,
    updatedAt: nowIso,
  };
}

export function toggleLearningRuleActive(
  memory: LocalLearningMemoryDto | null | undefined,
  ruleId: string,
  isActive?: boolean,
): LocalLearningMemoryDto {
  const base = normalizeLearningMemory(memory);
  const nowIso = new Date().toISOString();
  let changed = false;
  const nextRules = base.merchantRules.map((r) => {
    if (r.id !== ruleId) return r;
    changed = true;
    return {
      ...r,
      isActive: isActive !== undefined ? isActive : !r.isActive,
      updatedAt: nowIso,
    };
  });
  return changed ? { ...base, merchantRules: nextRules, updatedAt: nowIso } : base;
}

export function deleteLearningRule(
  memory: LocalLearningMemoryDto | null | undefined,
  ruleId: string,
): LocalLearningMemoryDto {
  const base = normalizeLearningMemory(memory);
  const nextRules = base.merchantRules.filter((r) => r.id !== ruleId);
  if (nextRules.length === base.merchantRules.length) return base;
  return {
    ...base,
    merchantRules: nextRules,
    updatedAt: new Date().toISOString(),
  };
}

export function resetLearningMemory(now = new Date()): LocalLearningMemoryDto {
  return createEmptyLearningMemory(now);
}

/**
 * 雙向無損合併兩份學習記憶（供 Google Drive 衝突合併使用）。
 */
export function mergeLearningMemory(
  a: unknown,
  b: unknown,
  validAccountIds?: ReadonlySet<string>,
): LocalLearningMemoryDto {
  const memA = normalizeLearningMemory(a, validAccountIds);
  const memB = normalizeLearningMemory(b, validAccountIds);

  const ruleMap = new Map<string, MerchantLearningRuleDto>();
  for (const r of memB.merchantRules) {
    ruleMap.set(r.normalizedPattern, r);
  }
  for (const r of memA.merchantRules) {
    const prev = ruleMap.get(r.normalizedPattern);
    if (!prev) {
      ruleMap.set(r.normalizedPattern, r);
      continue;
    }
    const aNewer = toEpoch(r.updatedAt) >= toEpoch(prev.updatedAt);
    const newer = aNewer ? r : prev;
    const older = aNewer ? prev : r;
    ruleMap.set(r.normalizedPattern, {
      ...newer,
      confirmCount: Math.max(newer.confirmCount, older.confirmCount),
      correctionCount: Math.max(newer.correctionCount, older.correctionCount),
      confidenceScore: Math.max(
        newer.confidenceScore,
        Math.min(100, older.confidenceScore),
      ),
      canonicalMerchantName: newer.canonicalMerchantName ?? older.canonicalMerchantName,
      expenseAccountId: newer.expenseAccountId ?? older.expenseAccountId,
      expenseAccountName: newer.expenseAccountName ?? older.expenseAccountName,
      preferredAccountId: newer.preferredAccountId ?? older.preferredAccountId,
      counterAccountId: newer.counterAccountId ?? older.counterAccountId,
      createdAt:
        toEpoch(older.createdAt) < toEpoch(newer.createdAt) ? older.createdAt : newer.createdAt,
      lastUsedAt:
        toEpoch(older.lastUsedAt) > toEpoch(newer.lastUsedAt) ? older.lastUsedAt : newer.lastUsedAt,
    });
  }

  const hintMap = new Map<string, BankTemplateHintDto>();
  for (const h of memB.bankHints) {
    hintMap.set(h.bankHint.toLowerCase(), h);
  }
  for (const h of memA.bankHints) {
    const key = h.bankHint.toLowerCase();
    const prev = hintMap.get(key);
    if (!prev) {
      hintMap.set(key, h);
      continue;
    }
    const newer = toEpoch(h.updatedAt) >= toEpoch(prev.updatedAt) ? h : prev;
    hintMap.set(key, {
      ...newer,
      hitCount: Math.max(h.hitCount, prev.hitCount),
      preferredFpsTargetAccountId:
        newer.preferredFpsTargetAccountId ??
        (newer === h ? prev.preferredFpsTargetAccountId : h.preferredFpsTargetAccountId),
    });
  }

  return {
    version: 1,
    merchantRules: evictMerchantRules(Array.from(ruleMap.values())),
    bankHints: evictBankHints(Array.from(hintMap.values())),
    totalFeedbackEvents: Math.max(memA.totalFeedbackEvents, memB.totalFeedbackEvents),
    updatedAt: new Date().toISOString(),
  };
}
