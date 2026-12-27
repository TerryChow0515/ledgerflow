import { getHkDateParts, type JournalEntryDto } from '@ledgerflow/shared';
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
  /** v9.1: 疑似早期版本誤把結餘欄 Balance 當交易金額匯入的污染分錄 */
  legacyPollutedEntriesCount: number;
  legacyPollutedEntryIds: string[];
  status: 'healthy' | 'attention';
}

const SMALL_HK_MERCHANT_BALANCE_RE =
  /octopus|八達通|\bmtr\b|港鐵|wellcome|惠康|parknshop|百佳|7-eleven|7-11|circle\s*k|netflix|spotify|starbucks|mcdonald|麥當勞|tamjai|譚仔|alipayhk|csl\s*mobile|hk\s*electric/i;

/**
 * v9.1: 偵測 v8.0–v8.8 早期匯入時誤把「Balance 結餘欄」當作交易金額的污染分錄（絕不誤刪正常薪金／轉帳）。
 */
export function detectLegacyBalancePollutedEntries(
  entries: JournalEntryDto[],
): JournalEntryDto[] {
  const candidates = entries.filter(
    (e) =>
      e.txKind !== 'adjustment' &&
      Boolean(e.note && /(?:PDF 月結單匯入|CSV 批次匯入)/.test(e.note)),
  );
  const flagged = new Set<string>();

  // 1) 常見小額日常商戶出現單筆 >= HK$5,000 支出（典型誤讀結餘欄特徵）
  for (const e of candidates) {
    if (
      e.txKind === 'expense' &&
      e.amountCents >= 500_000 &&
      SMALL_HK_MERCHANT_BALANCE_RE.test(e.merchantName)
    ) {
      flagged.add(e.id);
    }
  }

  // 2) 35 日內有 >= 3 筆 PDF 匯入交易皆 >= HK$5,000 且相鄰金額呈階梯微幅變化（<= 15%）
  const pdfHigh = candidates
    .filter((e) => e.note?.includes('PDF 月結單匯入') && e.amountCents >= 500_000)
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  if (pdfHigh.length >= 3) {
    for (let i = 0; i <= pdfHigh.length - 3; i += 1) {
      const a = pdfHigh[i]!;
      const b = pdfHigh[i + 1]!;
      const c = pdfHigh[i + 2]!;
      const spanDays = (Date.parse(c.occurredAt) - Date.parse(a.occurredAt)) / 86_400_000;
      if (spanDays > 35) continue;
      const diff1 = Math.abs(b.amountCents - a.amountCents) / Math.max(a.amountCents, b.amountCents);
      const diff2 = Math.abs(c.amountCents - b.amountCents) / Math.max(b.amountCents, c.amountCents);
      if (diff1 <= 0.15 && diff2 <= 0.15) {
        flagged.add(a.id);
        flagged.add(b.id);
        flagged.add(c.id);
      }
    }
  }

  return candidates.filter((e) => flagged.has(e.id));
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
  const legacyPollutedEntries = detectLegacyBalancePollutedEntries(vault.entries);
  const legacyPollutedEntryIds = legacyPollutedEntries.map((e) => e.id);

  const hasIssues =
    unbalancedEntriesCount > 0 ||
    balanceDriftAccountsCount > 0 ||
    orphanReceiptsCount > 0 ||
    staleInstallmentsCount > 0 ||
    staleDedupeKeysCount > 0 ||
    reservedFundDriftCents > 0 ||
    duplicateAccountsCount > 0 ||
    legacyPollutedEntryIds.length > 0;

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
    legacyPollutedEntriesCount: legacyPollutedEntryIds.length,
    legacyPollutedEntryIds,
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

/**
 * v9.1: 將疑似早期版本誤讀結餘欄（Balance）的分錄安全移至 30 天回收桶，清理對應 dedupeKeys 並重算帳戶餘額（永不永久硬刪）。
 */
export async function trashLegacyPollutedEntries(
  entryIds: string[],
): Promise<{ movedToTrashCount: number; report: VaultHealthReport }> {
  const idSet = new Set(entryIds);
  let movedToTrashCount = 0;

  if (idSet.size > 0) {
    await runVaultTransaction(async () => {
      const vault = await loadVault();
      const nowIso = new Date().toISOString();
      const kept = [];
      const trashed = [...(vault.trashedEntries ?? [])];

      for (const entry of vault.entries) {
        if (idSet.has(entry.id)) {
          trashed.unshift({ entry, deletedAt: nowIso });
          movedToTrashCount += 1;
        } else {
          kept.push(entry);
        }
      }

      if (movedToTrashCount > 0) {
        vault.entries = kept;
        vault.trashedEntries = trashed;
        for (const [k, eid] of Object.entries(vault.dedupeKeys ?? {})) {
          if (idSet.has(eid)) {
            delete vault.dedupeKeys[k];
          }
        }
        recomputeAllAccountBalances(vault);
        await saveVault(vault);
      }
    });
  }

  const report = await runFullVaultHealthCheck();
  return { movedToTrashCount, report };
}
