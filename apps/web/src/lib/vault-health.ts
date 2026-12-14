import {
  loadVault,
  recomputeAllAccountBalances,
  recomputeReservedFundFromSinkingFunds,
  runVaultTransaction,
  saveVault,
  SYSTEM_UNCAT_NAME,
  type LedgerVaultData,
} from './local-engine/vault-store';
import { localCleanupOrphanReceipts } from './local-engine/vault-data';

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

  for (const entry of vault.entries) {
    let debitSum = 0;
    let creditSum = 0;
    for (const line of entry.lines) {
      const absAmt = Math.abs(line.deltaCents);
      if (line.side === 'debit') debitSum += absAmt;
      else creditSum += absAmt;
      computedBalanceByAccount.set(
        line.accountId,
        (computedBalanceByAccount.get(line.accountId) ?? 0) + line.deltaCents,
      );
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

  const hasIssues =
    unbalancedEntriesCount > 0 ||
    balanceDriftAccountsCount > 0 ||
    orphanReceiptsCount > 0;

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

/** 一鍵重算所有帳戶餘額與儲蓄池鎖定金額，並清理孤立收據 */
export async function repairVaultHealth(): Promise<{
  report: VaultHealthReport;
  cleanedOrphans: number;
}> {
  await runVaultTransaction(async () => {
    const vault = await loadVault();
    recomputeAllAccountBalances(vault);
    recomputeReservedFundFromSinkingFunds(vault);
    await saveVault(vault);
  });
  const cleanup = await localCleanupOrphanReceipts({ dryRun: false }).catch(() => ({
    deletedCount: 0,
  }));
  const report = await runFullVaultHealthCheck();
  return { report, cleanedOrphans: cleanup.deletedCount };
}
