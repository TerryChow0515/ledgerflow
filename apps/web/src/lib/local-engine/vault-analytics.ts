import {
  formatHkd,
  getHkBillingCycle,
  getHkBillingCycleByOffset,
  getHkDateKey,
  getHkDateParts,
  getNextMonthlyDayCountdown,
  isNonLiquidAssetSubType,
  normalizeMerchantName,
  resolveCategoryIcon,
  type AnalyticsCategoryComparisonDto,
  type AnalyticsCategorySliceDto,
  type AnalyticsDailySpendPointDto,
  type AnalyticsResponseDto,
  type AnalyticsTopMerchantDto,
  type AnalyticsTrendPointDto,
  type AnnualCategoryRankDto,
  type AnnualCyclePointDto,
  type AnnualSummaryResponseDto,
  type DashboardAlertDto,
  type DashboardSummaryDto,
  type ForeignCurrencySummaryItemDto,
  type JournalEntryDto,
  type LedgerResponseDto,
  type PacingStatus,
  type SafeToSpendAllowanceBasis,
  type TagBreakdownDto,
  type TransactionKind,
  type TransactionStatus,
} from '@ledgerflow/shared';
import { findSamePaymentDuplicateGroups } from '../duplicate-entries';
import { enrichRecurringRulesWithPaidStatus } from '../subscription-radar';
import {
  buildEnvelopeDtos,
  isEntryEffectiveForBalance,
  loadVault,
  mapAaReceivableDto,
  mapSinkingFundDto,
  SYSTEM_UNCAT_NAME,
  toEpochMs,
  type LedgerVaultData,
} from './vault-store';

export interface LocalLedgerQuery {
  q?: string;
  status?: TransactionStatus;
  txKind?: TransactionKind;
  accountId?: string;
  categoryId?: string;
  excludeFromBudget?: boolean;
  isSplit?: boolean;
  minAmountCents?: number;
  maxAmountCents?: number;
  hasReceipt?: boolean;
  foreignOnly?: boolean;
  tag?: string;
  dateFrom?: string;
  dateTo?: string;
  maskAmountSearch?: boolean;
  limit?: number;
  offset?: number;
}

function inRange(iso: string, startIso: string, endExclusiveIso: string): boolean {
  const t = toEpochMs(iso);
  return t >= toEpochMs(startIso) && t < toEpochMs(endExclusiveIso);
}

function computeForeignSummaryInRange(
  entries: JournalEntryDto[],
  startIso?: string,
  endExclusiveIso?: string,
): ForeignCurrencySummaryItemDto[] {
  const startMs = startIso ? toEpochMs(startIso) : null;
  const endMs = endExclusiveIso ? toEpochMs(endExclusiveIso) : null;
  const byCur = new Map<
    string,
    {
      expenseOriginalCents: number;
      refundOriginalCents: number;
      hkdEquivalentCents: number;
      txCount: number;
    }
  >();

  for (const e of entries) {
    if (e.excludeFromBudget) continue;
    if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
    if (e.originalCurrency === 'HKD' || e.originalAmountCents === null) continue;
    const t = toEpochMs(e.occurredAt);
    if (startMs !== null && t < startMs) continue;
    if (endMs !== null && t >= endMs) continue;

    const bucket = byCur.get(e.originalCurrency) ?? {
      expenseOriginalCents: 0,
      refundOriginalCents: 0,
      hkdEquivalentCents: 0,
      txCount: 0,
    };
    if (e.txKind === 'expense') {
      bucket.expenseOriginalCents += e.originalAmountCents;
      bucket.hkdEquivalentCents += e.amountCents;
    } else {
      bucket.refundOriginalCents += e.originalAmountCents;
      bucket.hkdEquivalentCents -= e.amountCents;
    }
    bucket.txCount += 1;
    byCur.set(e.originalCurrency, bucket);
  }

  return Array.from(byCur.entries())
    .map(([currency, b]) => ({
      currency,
      expenseOriginalCents: b.expenseOriginalCents,
      refundOriginalCents: b.refundOriginalCents,
      netOriginalCents: b.expenseOriginalCents - b.refundOriginalCents,
      hkdEquivalentCents: b.hkdEquivalentCents,
      txCount: b.txCount,
    }))
    .sort((a, b) => Math.abs(b.hkdEquivalentCents) - Math.abs(a.hkdEquivalentCents));
}

export function computeTagBreakdownLocal(
  entries: JournalEntryDto[],
  startIso?: string,
  endExclusiveIso?: string,
): TagBreakdownDto[] {
  const startMs = startIso ? toEpochMs(startIso) : null;
  const endMs = endExclusiveIso ? toEpochMs(endExclusiveIso) : null;
  const map = new Map<
    string,
    {
      tag: string;
      expenseCents: number;
      refundCents: number;
      txCount: number;
      foreign: Map<string, { exp: number; ref: number }>;
    }
  >();

  for (const e of entries) {
    if (e.excludeFromBudget) continue;
    if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
    if (!e.tags || e.tags.length === 0) continue;
    const t = toEpochMs(e.occurredAt);
    if (startMs !== null && t < startMs) continue;
    if (endMs !== null && t >= endMs) continue;

    for (const rawTag of e.tags) {
      const key = rawTag.toLowerCase();
      const bucket = map.get(key) ?? {
        tag: rawTag,
        expenseCents: 0,
        refundCents: 0,
        txCount: 0,
        foreign: new Map(),
      };
      if (e.txKind === 'expense') bucket.expenseCents += e.amountCents;
      else bucket.refundCents += e.amountCents;
      bucket.txCount += 1;

      if (e.originalCurrency !== 'HKD' && e.originalAmountCents !== null) {
        const fb = bucket.foreign.get(e.originalCurrency) ?? { exp: 0, ref: 0 };
        if (e.txKind === 'expense') fb.exp += e.originalAmountCents;
        else fb.ref += e.originalAmountCents;
        bucket.foreign.set(e.originalCurrency, fb);
      }
      map.set(key, bucket);
    }
  }

  return Array.from(map.values())
    .map((b) => ({
      tag: b.tag,
      expenseCents: b.expenseCents,
      refundCents: b.refundCents,
      netSpentCents: b.expenseCents - b.refundCents,
      txCount: b.txCount,
      foreignTotals: Array.from(b.foreign.entries()).map(([currency, fb]) => ({
        currency,
        expenseOriginalCents: fb.exp,
        refundOriginalCents: fb.ref,
        netOriginalCents: fb.exp - fb.ref,
      })),
    }))
    .sort((a, b) => b.netSpentCents - a.netSpentCents);
}

function computeAlertsLocal(vault: LedgerVaultData, now: Date): DashboardAlertDto[] {
  const alerts: DashboardAlertDto[] = [];
  const hk = getHkDateParts(now);

  // 1. 信用卡還款日 5 天內到期預警
  for (const acc of vault.accounts) {
    if (acc.kind !== 'liability' || !acc.isActive || acc.balanceCents <= 0) continue;
    if (!acc.paymentDueDay) continue;
    const countdown = getNextMonthlyDayCountdown(acc.paymentDueDay, now);
    if (countdown.daysUntil <= 5) {
      alerts.push({
        id: `cc_due_${acc.id}_${countdown.nextDateKey}`,
        type: 'CREDIT_CARD_DUE',
        severity: countdown.daysUntil <= 2 ? 'danger' : 'warning',
        title: `${acc.name} 尚餘 ${countdown.daysUntil} 天到期還款`,
        message: `到期日 ${countdown.nextDateKey}，目前未還卡數 ${formatHkd(acc.balanceCents)}`,
        entryId: acc.id,
        merchantName: acc.name,
        amountCents: acc.balanceCents,
        occurredAt: now.toISOString(),
        accountId: acc.id,
        daysUntilDue: countdown.daysUntil,
        dueDateKey: countdown.nextDateKey,
      });
    }
  }

  // 2. 近 7 天同商戶同金額 10 分鐘內疑似重複扣款（複用 duplicate-entries：自動排除退錢再俾與用戶已略過群組）
  const activeRecentDupGroups = findSamePaymentDuplicateGroups(vault.entries, {
    lookbackDays: 7,
    now,
  });
  for (const group of activeRecentDupGroups) {
    const asc = [...group.entries].sort(
      (a, b) => toEpochMs(a.occurredAt) - toEpochMs(b.occurredAt),
    );
    for (let i = 1; i < asc.length; i++) {
      const prev = asc[i - 1]!;
      const curr = asc[i]!;
      const diffMs = Math.abs(toEpochMs(curr.occurredAt) - toEpochMs(prev.occurredAt));
      if (
        diffMs <= 10 * 60 * 1000 &&
        curr.amountCents === prev.amountCents &&
        normalizeMerchantName(curr.merchantName) === normalizeMerchantName(prev.merchantName)
      ) {
        const txDateKey = getHkDateKey(curr.occurredAt);
        alerts.push({
          id: `dup_${curr.id}`,
          type: 'POSSIBLE_DUPLICATE',
          severity: 'warning',
          title: `疑似重複扣款：${curr.merchantName}`,
          message: `10 分鐘內出現兩筆相同金額 ${formatHkd(curr.amountCents)}（${txDateKey}）`,
          entryId: curr.id,
          merchantName: curr.merchantName,
          amountCents: curr.amountCents,
          occurredAt: curr.occurredAt,
        });
        break;
      }
    }
  }

  // 3. 保養期 30 天內即將到期提醒
  const warranties = vault.warranties ?? {};
  const todayMs = Date.UTC(hk.year, hk.month - 1, hk.day);
  const entryById = new Map(vault.entries.map((e) => [e.id, e]));
  for (const [entryId, w] of Object.entries(warranties)) {
    const entry = entryById.get(entryId);
    if (!entry) continue;
    const parts = w.expiresAt.split('-').map(Number);
    if (parts.length !== 3) continue;
    const expMs = Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!);
    const daysLeft = Math.round((expMs - todayMs) / 86400_000);
    if (daysLeft >= 0 && daysLeft <= 30) {
      const durationLabel =
        w.months % 12 === 0 ? `${w.months / 12} 年` : `${w.months} 個月`;
      alerts.push({
        id: `warranty_${entryId}`,
        type: 'WARRANTY_EXPIRING',
        severity: daysLeft <= 7 ? 'danger' : 'warning',
        title: `保養期提醒：${entry.merchantName}（尚餘 ${daysLeft} 天）`,
        message: `${durationLabel}保養將於 ${w.expiresAt} 到期（原購買金額 ${formatHkd(entry.amountCents)}）`,
        entryId: entry.id,
        merchantName: entry.merchantName,
        amountCents: entry.amountCents,
        occurredAt: entry.occurredAt,
      });
    }
  }

  // 4. 定期存款到期前 7 日或已到期提醒
  const assetMeta = vault.assetMeta ?? {};
  for (const acc of vault.accounts) {
    if (acc.kind !== 'asset' || !acc.isActive || acc.subType !== 'time_deposit') continue;
    if (acc.balanceCents <= 0) continue;
    const meta = assetMeta[acc.id];
    if (!meta?.maturityDate) continue;
    const parts = meta.maturityDate.split('-').map(Number);
    if (parts.length !== 3) continue;
    const matMs = Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!);
    const daysLeft = Math.round((matMs - todayMs) / 86400_000);
    if (daysLeft <= 7) {
      const aprText =
        typeof meta.aprBps === 'number' && meta.aprBps > 0
          ? ` · 年利率 ${(meta.aprBps / 100).toFixed(2)}%`
          : '';
      alerts.push({
        id: `td_mat_${acc.id}_${meta.maturityDate}`,
        type: 'TIME_DEPOSIT_MATURING',
        severity: daysLeft <= 0 ? 'danger' : 'warning',
        title:
          daysLeft < 0
            ? `定期已到期：${acc.name}（逾期 ${Math.abs(daysLeft)} 天）`
            : daysLeft === 0
              ? `定期今日到期：${acc.name}`
              : `定期即將到期：${acc.name}（尚餘 ${daysLeft} 天）`,
        message: `到期日 ${meta.maturityDate}${aprText}，本金 ${formatHkd(acc.balanceCents)}，可前往「帳本 → 帳戶」一鍵結算轉回流動銀行`,
        entryId: acc.id,
        merchantName: acc.name,
        amountCents: acc.balanceCents,
        occurredAt: now.toISOString(),
        accountId: acc.id,
        daysUntilDue: daysLeft,
        dueDateKey: meta.maturityDate,
      });
    }
  }

  return alerts;
}

export async function computeLocalDashboardSummary(now = new Date()): Promise<DashboardSummaryDto> {
  const vault = await loadVault();
  const hk = getHkDateParts(now);
  const payday = vault.budgetSettings.paydayOfMonth;
  const cycle = getHkBillingCycle(payday, now);
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));

  const liquidAssetsCents = vault.accounts
    .filter((a) => a.kind === 'asset' && a.isActive && !isNonLiquidAssetSubType(a.subType))
    .reduce((sum, a) => sum + a.balanceCents, 0);
  const nonLiquidAssetsCents = vault.accounts
    .filter((a) => a.kind === 'asset' && a.isActive && isNonLiquidAssetSubType(a.subType))
    .reduce((sum, a) => sum + a.balanceCents, 0);
  const activeLiabilities = vault.accounts.filter((a) => a.kind === 'liability' && a.isActive);
  const creditDebtCents = activeLiabilities.reduce((sum, a) => sum + Math.max(0, a.balanceCents), 0);
  // AUD-R2-04: 總淨資產與年度總覽統一使用有符號負債餘額（信用卡溢繳負負債視為淨值加項）
  const signedLiabilityCents = activeLiabilities.reduce((sum, a) => sum + a.balanceCents, 0);
  const netLiquidAssetsCents = liquidAssetsCents - signedLiabilityCents;
  const totalNetWorthCents = liquidAssetsCents + nonLiquidAssetsCents - signedLiabilityCents;

  const cycleEntries = vault.entries.filter(
    (e) =>
      inRange(e.occurredAt, cycle.startIso, cycle.endExclusiveIso) &&
      isEntryEffectiveForBalance(e, hk.dateKey),
  );

  // 判斷固定帳單是否已於本週期扣款（單一來源，與訂閱雷達及 14 日防透支雷達 100% 一致）
  const upcomingBills = enrichRecurringRulesWithPaidStatus(vault, now)
    .filter((r) => r.isActive)
    .sort((a, b) => a.dayOfMonth - b.dayOfMonth);

  const remainingFixedBillsCents = upcomingBills
    .filter((b) => !b.isPaidThisMonth)
    .reduce((sum, b) => sum + b.amountCents, 0);

  const monthlySavingsGoalCents = vault.budgetSettings.monthlySavingsGoalCents;
  const reservedFundCents =
    vault.sinkingFunds.length > 0
      ? vault.sinkingFunds.filter((f) => f.isActive).reduce((s, f) => s + f.currentAmountCents, 0)
      : vault.budgetSettings.reservedFundCents;

  const safeToSpendCents =
    netLiquidAssetsCents - remainingFixedBillsCents - monthlySavingsGoalCents - reservedFundCents;

  const envelopes = buildEnvelopeDtos(
    vault,
    cycle.cycleKey,
    cycle.startIso,
    cycle.endExclusiveIso,
    getHkDateParts(now).dateKey,
  );
  const variableBudgetTotalCents = envelopes.reduce((s, e) => s + e.allocatedCents, 0);
  const netVariableSpendCents = cycleEntries.reduce((sum, e) => {
    if (e.excludeFromBudget) return sum;
    if (e.txKind === 'expense') return sum + e.amountCents;
    if (e.txKind === 'refund') return sum - e.amountCents;
    return sum;
  }, 0);

  const remainingBudgetCents =
    variableBudgetTotalCents > 0 ? variableBudgetTotalCents - netVariableSpendCents : null;
  const allowanceBasis: SafeToSpendAllowanceBasis =
    remainingBudgetCents === null
      ? 'cash_only'
      : remainingBudgetCents <= safeToSpendCents
        ? 'budget'
        : 'cash_limit';
  const effectiveSpendableCents =
    remainingBudgetCents === null
      ? safeToSpendCents
      : Math.min(remainingBudgetCents, safeToSpendCents);
  const daysUntilNextPayday = Math.max(1, cycle.daysUntilNextPayday);
  const dailyAllowanceCents = Math.trunc(effectiveSpendableCents / daysUntilNextPayday);

  const spendProgress =
    variableBudgetTotalCents > 0 ? Math.max(0, netVariableSpendCents) / variableBudgetTotalCents : 0;
  const timeProgress = cycle.totalDaysInCycle > 0 ? cycle.elapsedDays / cycle.totalDaysInCycle : 1;
  const pacingIndex = timeProgress > 0 ? Number((spendProgress / timeProgress).toFixed(2)) : 0;
  const status: PacingStatus =
    pacingIndex <= 1.05 ? 'healthy' : pacingIndex <= 1.25 ? 'caution' : 'fast';

  const pendingReviewCount = vault.entries.filter((e) => e.status === 'pending_review').length;
  const openAa = vault.aaReceivables
    .filter((r) => r.status === 'open')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((r) => mapAaReceivableDto(r, accountsById));

  const sinkingFunds = vault.sinkingFunds
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((f) => mapSinkingFundDto(f, vault.sinkingFundEvents));

  // UX-01: 全帳本連續記帳天數（涵蓋所有分錄，不受首頁 100 筆限制）
  const activeDayKeys = new Set<string>();
  for (const e of vault.entries) {
    if (e.txKind === 'adjustment') continue;
    activeDayKeys.add(getHkDateKey(e.occurredAt));
  }
  const shiftHkDateKey = (baseDateKey: string, deltaDays: number): string => {
    const [y, m, d] = baseDateKey.split('-').map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  };
  let loggingStreakDays = 0;
  let cursorDateKey = activeDayKeys.has(hk.dateKey)
    ? hk.dateKey
    : shiftHkDateKey(hk.dateKey, -1);
  while (activeDayKeys.has(cursorDateKey)) {
    loggingStreakDays += 1;
    cursorDateKey = shiftHkDateKey(cursorDateKey, -1);
  }

  // UX-01: 全週期每日淨支出（供熱力圖精準顯示，不受 100 筆分頁限制）
  const cycleDailySpendCents: Record<string, number> = {};
  for (const e of cycleEntries) {
    if (e.excludeFromBudget) continue;
    if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
    const dk = getHkDateKey(e.occurredAt);
    const delta = e.txKind === 'expense' ? e.amountCents : -e.amountCents;
    cycleDailySpendCents[dk] = (cycleDailySpendCents[dk] ?? 0) + delta;
  }

  return {
    monthKey: cycle.cycleKey,
    cycleLabel: cycle.cycleLabel,
    cycleStartDate: cycle.startHkDate,
    cycleEndDate: cycle.endHkDate,
    cycleDates: cycle.cycleDates,
    asOfHkDate: hk.dateKey,
    safeToSpend: {
      liquidAssetsCents,
      nonLiquidAssetsCents,
      creditDebtCents,
      netLiquidAssetsCents,
      totalNetWorthCents,
      remainingFixedBillsCents,
      monthlySavingsGoalCents,
      reservedFundCents,
      safeToSpendCents,
      remainingBudgetCents,
      effectiveSpendableCents,
      allowanceBasis,
      daysUntilNextPayday,
      dailyAllowanceCents,
    },
    pacing: {
      netVariableSpendCents,
      variableBudgetTotalCents,
      elapsedDays: cycle.elapsedDays,
      totalDaysInMonth: cycle.totalDaysInCycle,
      spendProgress,
      timeProgress,
      pacingIndex,
      status,
    },
    pendingReviewCount,
    envelopes,
    upcomingBills,
    alerts: computeAlertsLocal(vault, now),
    sinkingFunds,
    aaReceivables: openAa,
    aaReceivablesSummary: {
      openCount: openAa.length,
      totalPendingCents: openAa.reduce((sum, r) => sum + r.remainingCents, 0),
    },
    loggingStreakDays,
    cycleDailySpendCents,
  };
}

export async function fetchLocalLedger(params?: LocalLedgerQuery): Promise<LedgerResponseDto> {
  const vault = await loadVault();
  const assetAccounts = vault.accounts
    .filter((a) => a.kind === 'asset' && a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const liabilityAccounts = vault.accounts
    .filter((a) => a.kind === 'liability' && a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const archivedAccounts = vault.accounts
    .filter((a) => (a.kind === 'asset' || a.kind === 'liability') && !a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const expenseAccounts = vault.accounts
    .filter((a) => a.kind === 'expense' && a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const revenueAccounts = vault.accounts
    .filter((a) => a.kind === 'revenue' && a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const liquidAssetsCents = assetAccounts
    .filter((a) => !isNonLiquidAssetSubType(a.subType))
    .reduce((s, a) => s + a.balanceCents, 0);
  const nonLiquidAssetsCents = assetAccounts
    .filter((a) => isNonLiquidAssetSubType(a.subType))
    .reduce((s, a) => s + a.balanceCents, 0);
  const creditDebtCents = liabilityAccounts.reduce((s, a) => s + Math.max(0, a.balanceCents), 0);
  const signedLiabilityCents = liabilityAccounts.reduce((s, a) => s + a.balanceCents, 0);

  const qLower = params?.q?.trim().toLowerCase() ?? '';
  const tagLower = params?.tag?.trim().toLowerCase() ?? '';

  const filtered = vault.entries
    .filter((e) => {
      if (params?.status && e.status !== params.status) return false;
      if (params?.txKind && e.txKind !== params.txKind) return false;
      if (params?.excludeFromBudget !== undefined && e.excludeFromBudget !== params.excludeFromBudget)
        return false;
      if (params?.isSplit !== undefined && e.isSplit !== params.isSplit) return false;
      if (params?.minAmountCents !== undefined && e.amountCents < params.minAmountCents) return false;
      if (params?.maxAmountCents !== undefined && e.amountCents > params.maxAmountCents) return false;
      if (params?.hasReceipt === true && !e.receiptKey) return false;
      if (params?.hasReceipt === false && e.receiptKey) return false;
      if (params?.foreignOnly === true && (e.originalCurrency === 'HKD' || e.txKind === 'adjustment'))
        return false;
      if (params?.accountId && !e.lines.some((l) => l.accountId === params.accountId)) return false;
      if (
        params?.categoryId &&
        !e.lines.some((l) => l.accountKind === 'expense' && l.accountId === params.categoryId)
      ) {
        return false;
      }
      if (tagLower && !(e.tags ?? []).some((t) => t.toLowerCase() === tagLower)) return false;
      if (params?.dateFrom && getHkDateKey(e.occurredAt) < params.dateFrom) return false;
      if (params?.dateTo && getHkDateKey(e.occurredAt) > params.dateTo) return false;
      if (qLower) {
        const kindLabel =
          e.txKind === 'expense'
            ? '支出'
            : e.txKind === 'income'
              ? '收入'
              : e.txKind === 'transfer'
                ? '轉帳'
                : e.txKind === 'refund'
                  ? '退款 aa'
                  : '校準';
        const amountStr = params?.maskAmountSearch ? '' : (e.amountCents / 100).toFixed(2);
        const amountCompact =
          params?.maskAmountSearch
            ? ''
            : amountStr.endsWith('.00')
              ? amountStr.slice(0, -3)
              : amountStr;
        const origAmtStr =
          params?.maskAmountSearch || e.originalAmountCents === null
            ? ''
            : (e.originalAmountCents / 100).toFixed(2);
        const hay = [
          e.merchantName,
          e.note ?? '',
          e.originalCurrency,
          kindLabel,
          amountStr,
          amountCompact,
          origAmtStr,
          ...(e.tags ?? []).map((t) => `#${t}`),
          ...e.lines.map((l) => l.accountName),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    })
    .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt));

  let matchedExpenseCents = 0;
  let matchedIncomeCents = 0;
  let matchedRefundCents = 0;
  for (const e of filtered) {
    if (e.txKind === 'expense') matchedExpenseCents += e.amountCents;
    else if (e.txKind === 'income') matchedIncomeCents += e.amountCents;
    else if (e.txKind === 'refund') matchedRefundCents += e.amountCents;
  }

  const offset = Math.max(0, params?.offset ?? 0);
  const limit = Math.max(1, params?.limit ?? 100);
  const page = filtered.slice(offset, offset + limit);

  const tagSet = new Map<string, string>();
  for (const e of vault.entries) {
    for (const t of e.tags ?? []) {
      const k = t.toLowerCase();
      if (!tagSet.has(k)) tagSet.set(k, t);
    }
  }

  return {
    assetAccounts,
    liabilityAccounts,
    archivedAccounts,
    expenseAccounts,
    revenueAccounts,
    liquidAssetsCents,
    nonLiquidAssetsCents,
    creditDebtCents,
    netWorthCents: liquidAssetsCents + nonLiquidAssetsCents - signedLiabilityCents,
    totalCount: filtered.length,
    availableTags: Array.from(tagSet.values()).sort(),
    filteredSummary: {
      expenseCents: matchedExpenseCents,
      incomeCents: matchedIncomeCents,
      refundCents: matchedRefundCents,
      netCents: matchedIncomeCents + matchedRefundCents - matchedExpenseCents,
    },
    entries: page,
  };
}

export async function computeLocalAnalytics(
  cycleOffset = 0,
  now = new Date(),
): Promise<AnalyticsResponseDto> {
  const vault = await loadVault();
  const payday = vault.budgetSettings.paydayOfMonth;
  const cycle = getHkBillingCycleByOffset(payday, cycleOffset, now);
  const prevCycle = getHkBillingCycleByOffset(payday, cycleOffset - 1, now);
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));

  const sumCycle = (startIso: string, endIso: string) => {
    let expenseCents = 0;
    let incomeCents = 0;
    for (const e of vault.entries) {
      if (e.excludeFromBudget || !inRange(e.occurredAt, startIso, endIso)) continue;
      if (e.txKind === 'expense') expenseCents += e.amountCents;
      else if (e.txKind === 'refund') expenseCents -= e.amountCents;
      else if (e.txKind === 'income') incomeCents += e.amountCents;
    }
    return { expenseCents, incomeCents, netCashflowCents: incomeCents - expenseCents };
  };

  const currTotals = sumCycle(cycle.startIso, cycle.endExclusiveIso);
  const prevTotals = sumCycle(prevCycle.startIso, prevCycle.endExclusiveIso);
  const expenseDeltaCents = currTotals.expenseCents - prevTotals.expenseCents;
  const expenseDeltaPercent =
    prevTotals.expenseCents > 0
      ? Math.round((expenseDeltaCents / prevTotals.expenseCents) * 100)
      : null;

  const envelopes = buildEnvelopeDtos(
    vault,
    cycle.cycleKey,
    cycle.startIso,
    cycle.endExclusiveIso,
    getHkDateParts(now).dateKey,
  );
  const envMap = new Map(envelopes.map((e) => [e.expenseAccountId, e]));

  const catTotals = new Map<string, { spentCents: number; txCount: number }>();
  const prevCatTotals = new Map<string, number>();
  const catEntryMap = new Map<string, JournalEntryDto[]>();
  const dailyMap = new Map<string, AnalyticsDailySpendPointDto>();
  for (const dk of cycle.cycleDates) {
    dailyMap.set(dk, {
      dateKey: dk,
      dayLabel: String(Number(dk.slice(8, 10))),
      spentCents: 0,
      txCount: 0,
      entries: [],
    });
  }
  const cycleExpenses: JournalEntryDto[] = [];

  for (const e of vault.entries) {
    if (e.excludeFromBudget) continue;
    const inCurr = inRange(e.occurredAt, cycle.startIso, cycle.endExclusiveIso);
    const inPrev = !inCurr && inRange(e.occurredAt, prevCycle.startIso, prevCycle.endExclusiveIso);
    if (!inCurr && !inPrev) continue;

    if (inCurr) {
      if (e.txKind === 'expense') {
        cycleExpenses.push(e);
      }
      if (e.txKind === 'expense' || e.txKind === 'refund') {
        const dk = getHkDateKey(e.occurredAt);
        const dayBucket = dailyMap.get(dk);
        if (dayBucket) {
          dayBucket.spentCents += e.txKind === 'expense' ? e.amountCents : -e.amountCents;
          if (e.txKind === 'expense') dayBucket.txCount += 1;
          dayBucket.entries!.push(e);
        }
        const seenCatIdsForEntry = new Set<string>();
        for (const l of e.lines) {
          if (l.accountKind === 'expense') {
            const cur = catTotals.get(l.accountId) ?? { spentCents: 0, txCount: 0 };
            cur.spentCents += l.deltaCents;
            cur.txCount += 1;
            catTotals.set(l.accountId, cur);
            if (!seenCatIdsForEntry.has(l.accountId)) {
              seenCatIdsForEntry.add(l.accountId);
              const list = catEntryMap.get(l.accountId) ?? [];
              list.push(e);
              catEntryMap.set(l.accountId, list);
            }
          }
        }
      }
    } else if (inPrev && (e.txKind === 'expense' || e.txKind === 'refund')) {
      for (const l of e.lines) {
        if (l.accountKind === 'expense') {
          prevCatTotals.set(l.accountId, (prevCatTotals.get(l.accountId) ?? 0) + l.deltaCents);
        }
      }
    }
  }

  const allComparedCatIds = new Set<string>([...catTotals.keys(), ...prevCatTotals.keys()]);
  const categoryComparison: AnalyticsCategoryComparisonDto[] = Array.from(allComparedCatIds)
    .map((accId) => {
      const currentCents = Math.max(0, catTotals.get(accId)?.spentCents ?? 0);
      const previousCents = Math.max(0, prevCatTotals.get(accId) ?? 0);
      const deltaCents = currentCents - previousCents;
      const deltaPercent =
        previousCents > 0 ? Math.round((deltaCents / previousCents) * 100) : null;
      const acc = accountsById.get(accId);
      const env = envMap.get(accId);
      const name = acc?.name ?? SYSTEM_UNCAT_NAME;
      return {
        expenseAccountId: accId,
        expenseAccountName: name,
        icon: resolveCategoryIcon(name, env?.icon ?? acc?.icon),
        currentCents,
        previousCents,
        deltaCents,
        deltaPercent,
      };
    })
    .filter((c) => c.currentCents > 0 || c.previousCents > 0)
    .sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents));

  const positiveCatSum = Array.from(catTotals.values()).reduce(
    (s, c) => s + Math.max(0, c.spentCents),
    0,
  );

  const categoryBreakdown: AnalyticsCategorySliceDto[] = Array.from(catTotals.entries())
    .filter(([, v]) => v.spentCents > 0)
    .map(([accId, v]) => {
      const acc = accountsById.get(accId);
      const env = envMap.get(accId);
      const name = acc?.name ?? SYSTEM_UNCAT_NAME;
      return {
        expenseAccountId: accId,
        expenseAccountName: name,
        icon: resolveCategoryIcon(name, env?.icon ?? acc?.icon),
        spentCents: v.spentCents,
        allocatedCents: env?.allocatedCents ?? 0,
        percentage: positiveCatSum > 0 ? Math.round((v.spentCents / positiveCatSum) * 100) : 0,
        txCount: v.txCount,
      };
    })
    .sort((a, b) => b.spentCents - a.spentCents);

  const trend: AnalyticsTrendPointDto[] = [];
  for (let i = -5; i <= 0; i++) {
    const off = cycleOffset + i;
    const c = getHkBillingCycleByOffset(payday, off, now);
    const t = sumCycle(c.startIso, c.endExclusiveIso);
    trend.push({
      cycleOffset: off,
      cycleKey: c.cycleKey,
      cycleLabel: c.cycleLabel,
      shortLabel: `${Number(c.cycleKey.slice(5, 7))}月`,
      expenseCents: t.expenseCents,
      incomeCents: t.incomeCents,
      netCashflowCents: t.netCashflowCents,
    });
  }

  const topExpenses = cycleExpenses.sort((a, b) => b.amountCents - a.amountCents).slice(0, 5);

  // v4.1: 高頻與高消費商戶排行榜（按正規化商戶名稱彙總）
  const merchantBuckets = new Map<string, { merchantName: string; totalCents: number; txCount: number }>();
  for (const e of cycleExpenses) {
    const cleanName = e.merchantName.trim() || '一般消費';
    const key = normalizeMerchantName(cleanName) || cleanName.toLowerCase();
    const cur = merchantBuckets.get(key) ?? {
      merchantName: cleanName,
      totalCents: 0,
      txCount: 0,
    };
    cur.totalCents += e.amountCents;
    cur.txCount += 1;
    merchantBuckets.set(key, cur);
  }
  const totalMerchSpend = Array.from(merchantBuckets.values()).reduce(
    (s, m) => s + m.totalCents,
    0,
  );
  const topMerchants: AnalyticsTopMerchantDto[] = Array.from(merchantBuckets.values())
    .sort((a, b) => b.totalCents - a.totalCents || b.txCount - a.txCount)
    .slice(0, 6)
    .map((m) => ({
      merchantName: m.merchantName,
      totalCents: m.totalCents,
      txCount: m.txCount,
      sharePct: totalMerchSpend > 0 ? Math.round((m.totalCents / totalMerchSpend) * 100) : 0,
    }));

  const dailySpendSeries: AnalyticsDailySpendPointDto[] = cycle.cycleDates.map((dk) => {
    const bucket = dailyMap.get(dk)!;
    const sortedEntries = (bucket.entries ?? [])
      .slice()
      .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt))
      .slice(0, 20);
    return {
      dateKey: bucket.dateKey,
      dayLabel: bucket.dayLabel,
      spentCents: bucket.spentCents,
      txCount: bucket.txCount,
      entries: sortedEntries,
    };
  });

  const categoryEntries: Record<string, JournalEntryDto[]> = {};
  for (const [accId, list] of catEntryMap.entries()) {
    categoryEntries[accId] = list
      .slice()
      .sort((a, b) => toEpochMs(b.occurredAt) - toEpochMs(a.occurredAt))
      .slice(0, 30);
  }

  const totalBudgetCents = envelopes.reduce((s, e) => s + Math.max(0, e.allocatedCents), 0);
  const dailyBudgetGuideCents =
    totalBudgetCents > 0 && cycle.totalDaysInCycle > 0
      ? Math.trunc(totalBudgetCents / cycle.totalDaysInCycle)
      : 0;

  return {
    cycleOffset,
    cycleKey: cycle.cycleKey,
    cycleLabel: cycle.cycleLabel,
    cycleStartDate: cycle.startHkDate,
    cycleEndDate: cycle.endHkDate,
    totalExpenseCents: currTotals.expenseCents,
    totalIncomeCents: currTotals.incomeCents,
    netCashflowCents: currTotals.netCashflowCents,
    prevCycleExpenseCents: prevTotals.expenseCents,
    expenseDeltaCents,
    expenseDeltaPercent,
    categoryBreakdown,
    categoryComparison,
    topMerchants,
    trend,
    topExpenses,
    dailySpendSeries,
    dailyBudgetGuideCents,
    categoryEntries,
    tagBreakdown: computeTagBreakdownLocal(vault.entries, cycle.startIso, cycle.endExclusiveIso),
    foreignCurrencySummary: computeForeignSummaryInRange(
      vault.entries,
      cycle.startIso,
      cycle.endExclusiveIso,
    ),
  };
}

export async function computeLocalAnnualSummary(
  endOffset = 0,
  now = new Date(),
): Promise<AnnualSummaryResponseDto> {
  const vault = await loadVault();
  const payday = vault.budgetSettings.paydayOfMonth;
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));

  const activeAccountIds = new Set(
    vault.accounts.filter((a) => a.isActive).map((a) => a.id),
  );
  const currentNetWorthCents = vault.accounts.reduce((sum, a) => {
    if (!a.isActive) return sum;
    if (a.kind === 'asset') return sum + a.balanceCents;
    if (a.kind === 'liability') return sum - a.balanceCents;
    return sum;
  }, 0);

  const cycleDefs = Array.from({ length: 12 }, (_, idx) => {
    const offset = endOffset - (11 - idx);
    return { offset, cycle: getHkBillingCycleByOffset(payday, offset, now) };
  });

  const firstCycle = cycleDefs[0]!.cycle;
  const lastCycle = cycleDefs[11]!.cycle;
  const todayHkKey = getHkDateParts(now).dateKey;

  const netWorthAt = (endExclusiveIso: string): number => {
    const endMs = toEpochMs(endExclusiveIso);
    let deltaAfter = 0;
    for (const e of vault.entries) {
      if (!isEntryEffectiveForBalance(e, todayHkKey)) continue;
      if (toEpochMs(e.occurredAt) < endMs) continue;
      for (const l of e.lines) {
        if (!activeAccountIds.has(l.accountId)) continue;
        if (l.accountKind === 'asset') deltaAfter += l.deltaCents;
        else if (l.accountKind === 'liability') deltaAfter -= l.deltaCents;
      }
    }
    return currentNetWorthCents - deltaAfter;
  };

  let totalIncomeCents = 0;
  let totalExpenseCents = 0;
  const cycles: AnnualCyclePointDto[] = cycleDefs.map(({ offset, cycle }) => {
    let inc = 0;
    let exp = 0;
    for (const e of vault.entries) {
      if (
        e.excludeFromBudget ||
        !isEntryEffectiveForBalance(e, todayHkKey) ||
        !inRange(e.occurredAt, cycle.startIso, cycle.endExclusiveIso)
      ) {
        continue;
      }
      if (e.txKind === 'income') inc += e.amountCents;
      else if (e.txKind === 'expense') exp += e.amountCents;
      else if (e.txKind === 'refund') exp -= e.amountCents;
    }
    totalIncomeCents += inc;
    totalExpenseCents += exp;
    const netSavingsCents = inc - exp;
    return {
      cycleOffset: offset,
      cycleKey: cycle.cycleKey,
      cycleLabel: cycle.cycleLabel,
      shortLabel: `${Number(cycle.cycleKey.slice(5, 7))}月`,
      incomeCents: inc,
      expenseCents: exp,
      netSavingsCents,
      savingsRatePercent: inc > 0 ? Math.round((netSavingsCents / inc) * 100) : null,
      netWorthCents: netWorthAt(cycle.endExclusiveIso),
    };
  });

  const catTotals = new Map<string, { spentCents: number; txCount: number }>();
  const annualExpenses: JournalEntryDto[] = [];

  for (const e of vault.entries) {
    if (
      e.excludeFromBudget ||
      !isEntryEffectiveForBalance(e, todayHkKey) ||
      !inRange(e.occurredAt, firstCycle.startIso, lastCycle.endExclusiveIso)
    ) {
      continue;
    }
    if (e.txKind === 'expense') annualExpenses.push(e);
    if (e.txKind === 'expense' || e.txKind === 'refund') {
      for (const l of e.lines) {
        if (l.accountKind === 'expense') {
          const cur = catTotals.get(l.accountId) ?? { spentCents: 0, txCount: 0 };
          cur.spentCents += l.deltaCents;
          cur.txCount += 1;
          catTotals.set(l.accountId, cur);
        }
      }
    }
  }

  const posSum = Array.from(catTotals.values()).reduce((s, c) => s + Math.max(0, c.spentCents), 0);
  const categoryRankings: AnnualCategoryRankDto[] = Array.from(catTotals.entries())
    .filter(([, v]) => v.spentCents > 0)
    .map(([accId, v]) => {
      const acc = accountsById.get(accId);
      const name = acc?.name ?? SYSTEM_UNCAT_NAME;
      return {
        expenseAccountId: accId,
        expenseAccountName: name,
        icon: resolveCategoryIcon(name, acc?.icon),
        spentCents: v.spentCents,
        percentage: posSum > 0 ? Math.round((v.spentCents / posSum) * 100) : 0,
        txCount: v.txCount,
        avgPerCycleCents: Math.round(v.spentCents / 12),
      };
    })
    .sort((a, b) => b.spentCents - a.spentCents);

  const netSavingsCents = totalIncomeCents - totalExpenseCents;
  const startNetWorth = cycles[0]?.netWorthCents ?? currentNetWorthCents;
  const endNetWorth = cycles[11]?.netWorthCents ?? currentNetWorthCents;

  return {
    endOffset,
    cycleCount: 12,
    paydayOfMonth: payday,
    startDate: firstCycle.startHkDate,
    endDate: lastCycle.endHkDate,
    totalIncomeCents,
    totalExpenseCents,
    netSavingsCents,
    savingsRatePercent:
      totalIncomeCents > 0 ? Math.round((netSavingsCents / totalIncomeCents) * 100) : null,
    avgMonthlyIncomeCents: Math.round(totalIncomeCents / 12),
    avgMonthlyExpenseCents: Math.round(totalExpenseCents / 12),
    cycles,
    categoryRankings,
    largestExpenses: annualExpenses.sort((a, b) => b.amountCents - a.amountCents).slice(0, 8),
    currentNetWorthCents: endNetWorth,
    netWorthChangeCents: endNetWorth - startNetWorth,
    foreignCurrencySummary: computeForeignSummaryInRange(
      vault.entries,
      firstCycle.startIso,
      lastCycle.endExclusiveIso,
    ),
  };
}

export async function getLocalTagAnalytics(
  cycleOffset?: number,
  now = new Date(),
): Promise<{ tags: TagBreakdownDto[] }> {
  const vault = await loadVault();
  if (cycleOffset !== undefined) {
    const cycle = getHkBillingCycleByOffset(vault.budgetSettings.paydayOfMonth, cycleOffset, now);
    return {
      tags: computeTagBreakdownLocal(vault.entries, cycle.startIso, cycle.endExclusiveIso),
    };
  }
  return { tags: computeTagBreakdownLocal(vault.entries) };
}
