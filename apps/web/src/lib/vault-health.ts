import { getHkDateParts } from '@ledgerflow/shared';
import {
  isEntryEffectiveForBalance,
  loadVault,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  runVaultTransaction,
  saveVault,
  SYSTEM_UNCAT_NAME,
  type LedgerVaultData,
} from './local-engine/vault-store';
import { localCleanupOrphanReceipts } from './local-engine/vault-data';
import { findSamePaymentDuplicateGroups } from './duplicate-entries';
import {
  findDuplicateAccountGroups,
  remapAndDeduplicateVaultAccountsInPlace,
} from './vault-account-dedupe';

export interface VaultHealthReport {
  checkedAt: string;
  totalEntries: number;
  totalAccounts: number;
  unbalancedEntriesCount: number;
  balanceDriftAccountsCount: number;
  uncategorizedExpensesCount: number;
  pendingReviewCount: number;
  trashedCount: number;
  orphanReceiptsCount: number;
  cardsMissingDueDayCount: number;
  /** v5.7: 疑似重複扣款組數（含跨商戶同日同額） */
  duplicateGroupsCount: number;
  /** v5.7: 已供滿但仍標記為啟用中的分期計劃數 */
  staleInstallmentsCount: number;
  /** v5.7: 指向已刪除交易的孤立去重鍵數（會阻礙重新匯入） */
  staleDedupeKeysCount: number;
  /** v5.7: 目標儲蓄池鎖定金額偏差（港仙） */
  reservedFundDriftCents: number;
  /** v7.6: 同名同類重複帳戶數（常見於多裝置初次同步） */
  duplicateAccountsCount: number;
  status: 'healthy' | 'attention';
}

/**
 * 檢查本機複式帳本的借貸平衡、帳戶餘額一致性、待分類筆數、孤立收據與設定完整度。
 */
export function inspectVaultIntegritySync(
  vault: LedgerVaultData,
  orphanReceiptsCount = 0,
): VaultHealthReport {
  let unbalancedEntriesCount = 0;
  const computedBalanceByAccount = new Map<string, number>();

  const todayHkKey = getHkDateParts().dateKey;
  for (const entry of vault.entries) {
    let debitSum = 0;
    let creditSum = 0;
    const effective = isEntryEffectiveForBalance(entry, todayHkKey);
    for (const line of entry.lines) {
      const absAmt = Math.abs(line.deltaCents);
      if (line.side === 'debit') debitSum += absAmt;
      else creditSum += absAmt;
      if (effective) {
        computedBalanceByAccount.set(
          line.accountId,
          (computedBalanceByAccount.get(line.accountId) ?? 0) + line.deltaCents,
        );
      }
    }
    if (entry.lines.length < 2 || debitSum !== creditSum) {
      unbalancedEntriesCount += 1;
    }
  }

  let balanceDriftAccountsCount = 0;
  for (const acc of vault.accounts) {
    const expected = computedBalanceByAccount.get(acc.id) ?? 0;
    if (acc.balanceCents !== expected) {
      balanceDriftAccountsCount += 1;
    }
  }

  const uncatAcc = vault.accounts.find(
    (a) => a.kind === 'expense' && a.name === SYSTEM_UNCAT_NAME,
  );
  const uncategorizedExpensesCount = uncatAcc
    ? vault.entries.filter(
        (e) =>
          e.txKind === 'expense' &&
          e.lines.some((l) => l.accountId === uncatAcc.id),
      ).length
    : 0;

  const pendingReviewCount = vault.entries.filter((e) => e.status === 'pending_review').length;
  const trashedCount = (vault.trashedEntries ?? []).length;
  const cardsMissingDueDayCount = vault.accounts.filter(
    (a) => a.kind === 'liability' && a.isActive && !a.paymentDueDay,
  ).length;

  const duplicateGroupsCount = findSamePaymentDuplicateGroups(vault.entries).length;

  const staleInstallmentsCount = (vault.installmentPlans ?? []).filter(
    (p) => p.isActive && p.paidInstallments >= p.totalInstallments,
  ).length;

  const liveEntryIds = new Set(vault.entries.map((e) => e.id));
  const staleDedupeKeysCount = Object.values(vault.dedupeKeys ?? {}).filter(
    (entryId) => !liveEntryIds.has(entryId),
  ).length;

  const expectedReservedCents =
    vault.sinkingFunds.length > 0
      ? vault.sinkingFunds
          .filter((f) => f.isActive)
          .reduce((sum, f) => sum + f.currentAmountCents, 0)
      : vault.budgetSettings.reservedFundCents;
  const reservedFundDriftCents = Math.abs(
    vault.budgetSettings.reservedFundCents - expectedReservedCents,
  );

  const duplicateAccountsCount = findDuplicateAccountGroups(vault.accounts).reduce(
    (sum, g) => sum + (g.accounts.length - 1),
    0,
  );

  const hasIssues =
    unbalancedEntriesCount > 0 ||
    balanceDriftAccountsCount > 0 ||
    orphanReceiptsCount > 0 ||
    staleInstallmentsCount > 0 ||
    staleDedupeKeysCount > 0 ||
    reservedFundDriftCents > 0 ||
    duplicateAccountsCount > 0;

  return {
    checkedAt: new Date().toISOString(),
    totalEntries: vault.entries.length,
    totalAccounts: vault.accounts.length,
    unbalancedEntriesCount,
    balanceDriftAccountsCount,
    uncategorizedExpensesCount,
    pendingReviewCount,
    trashedCount,
    orphanReceiptsCount,
    cardsMissingDueDayCount,
    duplicateGroupsCount,
    staleInstallmentsCount,
    staleDedupeKeysCount,
    reservedFundDriftCents,
    duplicateAccountsCount,
    status: hasIssues ? 'attention' : 'healthy',
  };
}

export async function runFullVaultHealthCheck(): Promise<VaultHealthReport> {
  const [vault, orphanScan] = await Promise.all([
    loadVault(),
    localCleanupOrphanReceipts({ dryRun: true }).catch(() => ({ orphanCount: 0 })),
  ]);
  return inspectVaultIntegritySync(vault, orphanScan.orphanCount);
}

/** 一鍵重算所有帳戶餘額與儲蓄池鎖定金額，並清理孤立收據、已供滿分期與孤立去重鍵 */
export async function repairVaultHealth(): Promise<{
  report: VaultHealthReport;
  cleanedOrphans: number;
  closedInstallments: number;
  prunedDedupeKeys: number;
}> {
  let closedInstallments = 0;
  let prunedDedupeKeys = 0;

  await runVaultTransaction(async () => {
    const vault = await loadVault();
    remapAndDeduplicateVaultAccountsInPlace(vault);
    recomputeAllAccountBalances(vault);
    recomputeReservedFundFromSinkingFunds(vault);

    // v5.7: 自動關閉已供滿的分期計劃
    if (Array.isArray(vault.installmentPlans)) {
      const nowIso = new Date().toISOString();
      for (const plan of vault.installmentPlans) {
        if (plan.isActive && plan.paidInstallments >= plan.totalInstallments) {
          plan.isActive = false;
          plan.updatedAt = nowIso;
          closedInstallments += 1;
        }
      }
    }

    // v5.7: 清理指向已刪除交易的孤立 dedupeKeys
    const liveIds = new Set(vault.entries.map((e) => e.id));
    for (const [key, entryId] of Object.entries(vault.dedupeKeys ?? {})) {
      if (!liveIds.has(entryId)) {
        delete vault.dedupeKeys[key];
        prunedDedupeKeys += 1;
      }
    }

    await saveVault(vault);
  });
  const cleanup = await localCleanupOrphanReceipts({ dryRun: false }).catch(() => ({
    deletedCount: 0,
  }));
  const report = await runFullVaultHealthCheck();
  return {
    report,
    cleanedOrphans: cleanup.deletedCount,
    closedInstallments,
    prunedDedupeKeys,
  };
}
