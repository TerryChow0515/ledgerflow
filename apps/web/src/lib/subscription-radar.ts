import type { RecurringRuleDto } from '@ledgerflow/shared';
import { computeInstallmentsPortfolioSummary } from './installment-plans';
import type { InstallmentPlanRecord } from './local-engine/vault-store';

export interface SubscriptionRadarItem {
  id: string;
  title: string;
  monthlyCents: number;
  annualizedCents: number;
  dayOfMonth: number;
  isPaidThisMonth: boolean;
  hikeDeltaCents: number | null;
}

export interface SubscriptionRadarSummary {
  activeRecurringCount: number;
  pausedRecurringCount: number;
  paidCount: number;
  unpaidCount: number;
  monthlyRecurringCents: number;
  annualizedRecurringCents: number;
  monthlyInstallmentsCents: number;
  combinedMonthlyFixedCents: number;
  combinedAnnualizedFixedCents: number;
  paidCentsThisCycle: number;
  unpaidCentsThisCycle: number;
  paidProgressPct: number;
  hikedItems: SubscriptionRadarItem[];
  topAnnualized: SubscriptionRadarItem[];
}

/**
 * 計算固定訂閱與分期付款的年化成本雷達（純整數港仙運算）。
 */
export function computeSubscriptionRadar(
  recurringRules: RecurringRuleDto[],
  installmentPlans?: InstallmentPlanRecord[],
): SubscriptionRadarSummary {
  const activeRules = recurringRules.filter((r) => r.isActive);
  const pausedRecurringCount = recurringRules.length - activeRules.length;

  let monthlyRecurringCents = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let paidCentsThisCycle = 0;
  let unpaidCentsThisCycle = 0;

  const items: SubscriptionRadarItem[] = activeRules.map((r) => {
    const monthly = Math.max(0, Math.round(r.amountCents));
    monthlyRecurringCents += monthly;
    const isPaid = Boolean(r.isPaidThisMonth);
    if (isPaid) {
      paidCount += 1;
      paidCentsThisCycle += monthly;
    } else {
      unpaidCount += 1;
      unpaidCentsThisCycle += monthly;
    }
    const hikeDeltaCents =
      typeof r.lastAmountCents === 'number' &&
      r.lastAmountCents > 0 &&
      monthly > r.lastAmountCents
        ? monthly - r.lastAmountCents
        : null;

    return {
      id: r.id,
      title: r.title,
      monthlyCents: monthly,
      annualizedCents: monthly * 12,
      dayOfMonth: r.dayOfMonth,
      isPaidThisMonth: isPaid,
      hikeDeltaCents,
    };
  });

  const instSummary = computeInstallmentsPortfolioSummary(installmentPlans);
  const combinedMonthlyFixedCents =
    monthlyRecurringCents + instSummary.totalMonthlyCommitmentCents;

  return {
    activeRecurringCount: activeRules.length,
    pausedRecurringCount,
    paidCount,
    unpaidCount,
    monthlyRecurringCents,
    annualizedRecurringCents: monthlyRecurringCents * 12,
    monthlyInstallmentsCents: instSummary.totalMonthlyCommitmentCents,
    combinedMonthlyFixedCents,
    combinedAnnualizedFixedCents: combinedMonthlyFixedCents * 12,
    paidCentsThisCycle,
    unpaidCentsThisCycle,
    paidProgressPct:
      monthlyRecurringCents > 0
        ? Math.min(100, Math.round((paidCentsThisCycle / monthlyRecurringCents) * 100))
        : 0,
    hikedItems: items.filter((i) => i.hikeDeltaCents !== null),
    topAnnualized: [...items].sort((a, b) => b.annualizedCents - a.annualizedCents),
  };
}
