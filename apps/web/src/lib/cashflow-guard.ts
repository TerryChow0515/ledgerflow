import {
  getHkDateKey,
  getHkDateParts,
  getNextMonthlyDayCountdown,
  isNonLiquidAssetSubType,
  type AccountDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import type { LedgerVaultData } from './local-engine/vault-store';
import { enrichRecurringRulesWithPaidStatus } from './subscription-radar';

function isLiquidCheckingOrCash(acc: AccountDto): boolean {
  if (acc.kind !== 'asset' || !acc.isActive) return false;
  return !isNonLiquidAssetSubType(acc.subType);
}

export interface UpcomingBillItem {
  id: string;
  kind: 'card_due' | 'recurring' | 'installment';
  title: string;
  amountCents: number;
  daysUntilDue: number;
  dueDateKey: string;
}

export interface UpcomingBillGuardReport {
  horizonDays: number;
  liquidBalanceCents: number;
  upcomingTotalCents: number;
  shortfallCents: number;
  surplusAfterBillsCents: number;
  isSafe: boolean;
  items: UpcomingBillItem[];
}

export interface MerchantInsightSummary {
  query: string;
  visitCount: number;
  totalSpentCents: number;
  avgTicketCents: number;
  last30DaysSpentCents: number;
  last30DaysCount: number;
}

export interface NoSpendWeeklyPulse {
  elapsedDays: number;
  noSpendDaysCount: number;
  noSpendRatePct: number;
  last7DaysSpentCents: number;
  cycleDailyAvgCents: number;
  positiveBadge: string;
}

/**
 * 1. 未來 N 日（預設 14 日）自動扣帳防透支雷達（100% 整數港仙）：
 * 比對銀行活期＋現金結餘 vs 未來 14 日到期之信用卡還款、未付固定帳單與活躍分期月供。
 */
export function computeUpcomingBillGuard(
  vault: LedgerVaultData,
  options?: { horizonDays?: number; now?: Date },
): UpcomingBillGuardReport {
  const horizonDays = Math.max(1, Math.min(31, options?.horizonDays ?? 14));
  const now = options?.now ?? new Date();

  const liquidBalanceCents = vault.accounts
    .filter((a) => isLiquidCheckingOrCash(a))
    .reduce((sum, a) => sum + a.balanceCents, 0);

  const items: UpcomingBillItem[] = [];

  // A. 信用卡還款到期日（結欠 > 0）
  for (const acc of vault.accounts) {
    if (acc.kind !== 'liability' || !acc.isActive || acc.balanceCents <= 0 || !acc.paymentDueDay) {
      continue;
    }
    const cd = getNextMonthlyDayCountdown(acc.paymentDueDay, now);
    if (cd.daysUntil <= horizonDays) {
      items.push({
        id: `card_${acc.id}`,
        kind: 'card_due',
        title: `${acc.name} 卡數還款`,
        amountCents: acc.balanceCents,
        daysUntilDue: cd.daysUntil,
        dueDateKey: cd.nextDateKey,
      });
    }
  }

  // B. 啟用且本期未付之固定循環帳單／訂閱（使用統一動態已付偵測）
  const enrichedRules = enrichRecurringRulesWithPaidStatus(vault, now);
  for (const rr of enrichedRules) {
    if (!rr.isActive || rr.isPaidThisMonth || rr.amountCents <= 0) continue;
    const cd = getNextMonthlyDayCountdown(rr.dayOfMonth, now);
    if (cd.daysUntil <= horizonDays) {
      items.push({
        id: `rr_${rr.id}`,
        kind: 'recurring',
        title: rr.title,
        amountCents: rr.amountCents,
        daysUntilDue: cd.daysUntil,
        dueDateKey: cd.nextDateKey,
      });
    }
  }

  // C. 進行中之信用卡免息分期（尚未供滿）
  for (const plan of vault.installmentPlans ?? []) {
    if (!plan.isActive || plan.paidInstallments >= plan.totalInstallments) continue;
    const perMonth = Math.ceil(plan.totalAmountCents / Math.max(1, plan.totalInstallments));
    const cd = getNextMonthlyDayCountdown(plan.billingDay, now);
    if (cd.daysUntil <= horizonDays) {
      items.push({
        id: `inst_${plan.id}`,
        kind: 'installment',
        title: `${plan.title}（分期）`,
        amountCents: perMonth,
        daysUntilDue: cd.daysUntil,
        dueDateKey: cd.nextDateKey,
      });
    }
  }

  items.sort((a, b) => a.daysUntilDue - b.daysUntilDue || b.amountCents - a.amountCents);
  const upcomingTotalCents = items.reduce((sum, it) => sum + it.amountCents, 0);
  const surplusAfterBillsCents = liquidBalanceCents - upcomingTotalCents;
  // v9.3: 未來 14 日內無任何待扣帳單時，唔應該因為活期負數而誤報「尚差」
  const shortfallCents =
    upcomingTotalCents === 0 ? 0 : Math.max(0, -surplusAfterBillsCents);

  return {
    horizonDays,
    liquidBalanceCents,
    upcomingTotalCents,
    shortfallCents,
    surplusAfterBillsCents,
    isSafe: shortfallCents === 0,
    items,
  };
}

/**
 * 2. 高頻商戶消費透視（針對已篩選之商戶交易陣列計算次數、客單價與近 30 日開支）：
 */
export function computeMerchantInsight(
  matchedEntries: JournalEntryDto[],
  query: string,
  now: Date = new Date(),
): MerchantInsightSummary | null {
  const q = query.trim();
  if (q.length < 2) return null;

  const expenses = matchedEntries.filter((e) => e.txKind === 'expense' && !e.excludeFromBudget);
  if (expenses.length < 2) return null;

  const cutoffMs = now.getTime() - 30 * 86_400_000;
  let totalSpentCents = 0;
  let last30DaysSpentCents = 0;
  let last30DaysCount = 0;

  for (const e of expenses) {
    totalSpentCents += e.amountCents;
    const ms = Date.parse(e.occurredAt);
    if (Number.isFinite(ms) && ms >= cutoffMs) {
      last30DaysSpentCents += e.amountCents;
      last30DaysCount += 1;
    }
  }

  return {
    query: q,
    visitCount: expenses.length,
    totalSpentCents,
    avgTicketCents: Math.round(totalSpentCents / expenses.length),
    last30DaysSpentCents,
    last30DaysCount,
  };
}

/**
 * 3. 本期「零消費日 🌿」打卡與近 7 日正向小結（從帳本每日支出分錄精算）：
 */
export function computeNoSpendStatsFromEntries(
  entries: JournalEntryDto[],
  cycleStartDateKey: string,
  cycleEndDateKey: string,
  now: Date = new Date(),
): NoSpendWeeklyPulse {
  const todayKey = getHkDateParts(now).dateKey;
  const effectiveEndKey = cycleEndDateKey < todayKey ? cycleEndDateKey : todayKey;
  const startMs = Date.parse(`${cycleStartDateKey}T00:00:00Z`);
  const endMs = Date.parse(`${effectiveEndKey}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return {
      elapsedDays: 0,
      noSpendDaysCount: 0,
      noSpendRatePct: 0,
      last7DaysSpentCents: 0,
      cycleDailyAvgCents: 0,
      positiveBadge: '保持輕鬆節奏',
    };
  }

  const dailySpend = new Map<string, number>();
  for (const e of entries) {
    if (e.excludeFromBudget || (e.txKind !== 'expense' && e.txKind !== 'refund')) continue;
    const dk = getHkDateKey(e.occurredAt);
    if (dk < cycleStartDateKey || dk > effectiveEndKey) continue;
    const delta = e.txKind === 'refund' ? -e.amountCents : e.amountCents;
    dailySpend.set(dk, (dailySpend.get(dk) ?? 0) + delta);
  }

  const dailyPoints: Array<{ date: string; expenseCents: number }> = [];
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    const d = new Date(ms);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    dailyPoints.push({ date: key, expenseCents: Math.max(0, dailySpend.get(key) ?? 0) });
  }

  return computeNoSpendStats(dailyPoints, now);
}

/**
 * 3b. 由每日支出序列計算「零消費日 🌿」打卡與近 7 日正向小結：
 */
export function computeNoSpendStats(
  trendPoints: Array<{ date: string; expenseCents: number }>,
  now: Date = new Date(),
): NoSpendWeeklyPulse {
  const todayKey = getHkDateParts(now).dateKey;
  const elapsed = trendPoints.filter((pt) => pt.date <= todayKey);
  const elapsedDays = elapsed.length;
  const noSpendDaysCount = elapsed.filter((pt) => pt.expenseCents <= 0).length;
  const noSpendRatePct =
    elapsedDays > 0 ? Math.round((noSpendDaysCount / elapsedDays) * 100) : 0;

  const totalSpent = elapsed.reduce((sum, pt) => sum + Math.max(0, pt.expenseCents), 0);
  const cycleDailyAvgCents = elapsedDays > 0 ? Math.round(totalSpent / elapsedDays) : 0;

  const last7 = elapsed.slice(-7);
  const last7DaysSpentCents = last7.reduce((sum, pt) => sum + Math.max(0, pt.expenseCents), 0);

  let positiveBadge = '保持輕鬆節奏';
  if (noSpendDaysCount >= 7) positiveBadge = '🌿 零消費達人（≥7日）';
  else if (noSpendDaysCount >= 3) positiveBadge = `🌿 已打卡 ${noSpendDaysCount} 個零消費日`;
  else if (noSpendDaysCount >= 1) positiveBadge = `🌱 已有 ${noSpendDaysCount} 個零消費日`;

  return {
    elapsedDays,
    noSpendDaysCount,
    noSpendRatePct,
    last7DaysSpentCents,
    cycleDailyAvgCents,
    positiveBadge,
  };
}

/** 輔助：保留 getHkDateKey 匯出以便外部共用 */
export { getHkDateKey };
