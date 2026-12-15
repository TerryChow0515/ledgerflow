import { normalizeMerchantName } from '@ledgerflow/shared';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export interface MerchantHistorySuggestion {
  accountId: string | null;
  expenseAccountId: string | null;
  matchedCount: number;
  source: 'rule' | 'history' | 'rule_and_history';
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
 * v4.5: 純本機歷史智能預選引擎：
 * 1) 優先套用用戶已建立之商戶規則決定分類；
 * 2) 掃描帳本中同商戶（精確正規化優先，其次包含匹配）最近最多 5 筆同類型交易，
 *    自動推斷用戶最常用的啟用中付款帳戶與支出分類，每次記帳少按 2 下。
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

  // 1. 先查商戶規則（僅適用於 expense / refund）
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

  // 2. 掃描近期歷史交易（精確匹配優先，其次前綴／包含匹配）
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
  const allowedPaySet = txKind === 'income' ? activeAssetIds : activePaymentIds;

  const payIds: string[] = [];
  const expIds: string[] = [];
  for (const e of topMatches) {
    const payLine = e.lines.find((l) => allowedPaySet.has(l.accountId));
    if (payLine) payIds.push(payLine.accountId);
    if (txKind === 'expense' || txKind === 'refund') {
      const expLine = e.lines.find((l) => l.accountKind === 'expense' && activeExpenseIds.has(l.accountId));
      if (expLine) expIds.push(expLine.accountId);
    }
  }

  const historyAccountId = pickMostFrequent(payIds);
  const historyExpenseId = pickMostFrequent(expIds);
  const finalExpenseId = ruleExpenseId ?? historyExpenseId;

  if (!historyAccountId && !finalExpenseId) return null;

  const source: MerchantHistorySuggestion['source'] =
    ruleExpenseId && historyAccountId
      ? 'rule_and_history'
      : ruleExpenseId
        ? 'rule'
        : 'history';

  return {
    accountId: historyAccountId,
    expenseAccountId: txKind === 'income' ? null : finalExpenseId,
    matchedCount: topMatches.length,
    source,
  };
}
