import { normalizeMerchantName } from '@ledgerflow/shared';
import { lookupLearningSuggestion } from './learning-memory';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export interface MerchantHistorySuggestion {
  accountId: string | null;
  expenseAccountId: string | null;
  lastAmountCents: number | null;
  matchedCount: number;
  source: 'rule' | 'learning' | 'history' | 'rule_and_history' | 'learning_and_history';
  learningMatched?: boolean;
  canonicalMerchantName?: string | null;
}

function pickMostFrequent(ids: string[]): string | null {
  if (ids.length === 0) return null;
  const counts = new Map<string, number>();
  for (const id of ids) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let bestId: string | null = null;
  let bestCount = 0;
  // ids 依時間由新至舊排列，故同次數時自然優先最近一次使用之帳戶／分類
  for (const id of ids) {
    const c = counts.get(id) ?? 0;
    if (c > bestCount) {
      bestCount = c;
      bestId = id;
    }
  }
  return bestId;
}

/**
 * v4.5 + R3: 純本機歷史與持續學習智能預選引擎：
 * 1) 優先套用用戶顯式建立之商戶規則（`vault.merchantRules`）；
 * 2) 其次查詢本機持續學習記憶（`vault.learningMemory`）；
 * 3) 再掃描帳本中同商戶最近最多 5 筆同類型交易統計常用付款帳戶與分類。
 */
export function suggestFromMerchantHistory(
  merchantInput: string,
  vault: LedgerVaultData,
  txKind: 'expense' | 'income' | 'refund',
): MerchantHistorySuggestion | null {
  const norm = normalizeMerchantName(merchantInput);
  if (norm.length < 2) return null;

  const activePaymentIds = new Set(
    vault.accounts
      .filter((a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive)
      .map((a) => a.id),
  );
  const activeAssetIds = new Set(
    vault.accounts.filter((a) => a.kind === 'asset' && a.isActive).map((a) => a.id),
  );
  const activeExpenseIds = new Set(
    vault.accounts.filter((a) => a.kind === 'expense' && a.isActive).map((a) => a.id),
  );
  const validAllActiveIds = new Set<string>([
    ...activePaymentIds,
    ...activeExpenseIds,
  ]);
  const allowedPaySet = txKind === 'income' ? activeAssetIds : activePaymentIds;

  // 1. 先查顯式商戶規則（僅適用於 expense / refund）
  let ruleExpenseId: string | null = null;
  if (txKind === 'expense' || txKind === 'refund') {
    const matchedRule = vault.merchantRules
      .filter((r) => r.isActive)
      .slice()
      .sort((a, b) => a.priority - b.priority)
      .find((r) => {
        const kw = normalizeMerchantName(r.keyword);
        return kw.length >= 2 && (norm === kw || norm.includes(kw));
      });
    if (matchedRule && activeExpenseIds.has(matchedRule.expenseAccountId)) {
      ruleExpenseId = matchedRule.expenseAccountId;
    }
  }

  // 2. 查詢本機持續學習記憶
  const learned = lookupLearningSuggestion(
    vault.learningMemory,
    merchantInput,
    txKind,
    validAllActiveIds,
  );
  const learnedExpenseId =
    (txKind === 'expense' || txKind === 'refund') &&
    learned?.expenseAccountId &&
    activeExpenseIds.has(learned.expenseAccountId)
      ? learned.expenseAccountId
      : null;
  const learnedAccountId =
    learned?.preferredAccountId && allowedPaySet.has(learned.preferredAccountId)
      ? learned.preferredAccountId
      : null;
  const learnedCanonicalName = learned?.canonicalMerchantName ?? null;
  const learningMatched = Boolean(
    learned && (learnedExpenseId || learnedAccountId || learnedCanonicalName),
  );

  // 3. 掃描近期歷史交易（精確匹配優先，其次前綴／包含匹配）
  const sameKindEntries = vault.entries
    .filter((e) => e.txKind === txKind && !e.isSplit)
    .slice()
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));

  const exactMatches: typeof sameKindEntries = [];
  const fuzzyMatches: typeof sameKindEntries = [];
  for (const e of sameKindEntries) {
    const eNorm = normalizeMerchantName(e.merchantName);
    if (!eNorm) continue;
    if (eNorm === norm) {
      exactMatches.push(e);
    } else if (eNorm.startsWith(norm) || norm.startsWith(eNorm) || eNorm.includes(norm)) {
      fuzzyMatches.push(e);
    }
  }

  const topMatches = (exactMatches.length > 0 ? exactMatches : fuzzyMatches).slice(0, 5);

  const payIds: string[] = [];
  const expIds: string[] = [];
  for (const e of topMatches) {
    const payLine = e.lines.find((l) => allowedPaySet.has(l.accountId));
    if (payLine) payIds.push(payLine.accountId);
    if (txKind === 'expense' || txKind === 'refund') {
      const expLine = e.lines.find(
        (l) => l.accountKind === 'expense' && activeExpenseIds.has(l.accountId),
      );
      if (expLine) expIds.push(expLine.accountId);
    }
  }

  const historyAccountId = pickMostFrequent(payIds);
  const historyExpenseId = pickMostFrequent(expIds);
  const finalAccountId = learnedAccountId ?? historyAccountId;
  const finalExpenseId = ruleExpenseId ?? learnedExpenseId ?? historyExpenseId;

  if (!finalAccountId && !finalExpenseId && !learnedCanonicalName) return null;

  const hasHistory = Boolean(historyAccountId || historyExpenseId);
  const source: MerchantHistorySuggestion['source'] =
    ruleExpenseId && (hasHistory || learningMatched)
      ? 'rule_and_history'
      : ruleExpenseId
        ? 'rule'
        : learningMatched && hasHistory
          ? 'learning_and_history'
          : learningMatched
            ? 'learning'
            : 'history';

  return {
    accountId: finalAccountId,
    expenseAccountId: txKind === 'income' ? null : finalExpenseId,
    lastAmountCents:
      topMatches[0] && topMatches[0].amountCents > 0 ? topMatches[0].amountCents : null,
    matchedCount: topMatches.length,
    source,
    learningMatched,
    canonicalMerchantName: learnedCanonicalName,
  };
}
