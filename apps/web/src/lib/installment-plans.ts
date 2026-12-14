import type { InstallmentPlanRecord } from './local-engine/vault-store';

export interface InstallmentPlanProgress {
  monthlyBaseCents: number;
  firstInstallmentCents: number;
  nextInstallmentCents: number;
  remainingInstallments: number;
  paidAmountCents: number;
  remainingAmountCents: number;
  progressPct: number;
  isCompleted: boolean;
}

export interface InstallmentsPortfolioSummary {
  activeCount: number;
  completedCount: number;
  totalMonthlyCommitmentCents: number;
  totalRemainingDebtCents: number;
}

/**
 * 計算第 index 期（1-based）之精確港幣分金額：
 * 餘數併入第 1 期，確保 1..N 期總和 100% 等於 totalAmountCents，零 1 港仙漂移。
 */
export function getInstallmentAmountCents(
  totalAmountCents: number,
  totalInstallments: number,
  installmentNumber: number,
): number {
  const n = Math.max(1, Math.trunc(totalInstallments));
  const total = Math.max(0, Math.trunc(totalAmountCents));
  const base = Math.floor(total / n);
  const remainder = total - base * n;
  return installmentNumber === 1 ? base + remainder : base;
}

export function computeInstallmentPlanProgress(
  plan: InstallmentPlanRecord,
): InstallmentPlanProgress {
  const n = Math.max(1, Math.trunc(plan.totalInstallments));
  const paid = Math.max(0, Math.min(n, Math.trunc(plan.paidInstallments)));
  const total = Math.max(0, Math.trunc(plan.totalAmountCents));
  const monthlyBaseCents = Math.floor(total / n);
  const remainder = total - monthlyBaseCents * n;
  const firstInstallmentCents = monthlyBaseCents + remainder;
  const paidAmountCents =
    paid === 0 ? 0 : paid >= n ? total : monthlyBaseCents * paid + remainder;
  const remainingAmountCents = Math.max(0, total - paidAmountCents);
  const remainingInstallments = Math.max(0, n - paid);
  const isCompleted = remainingInstallments === 0;
  const nextInstallmentCents = isCompleted
    ? 0
    : getInstallmentAmountCents(total, n, paid + 1);
  const progressPct = Math.min(100, Math.round((paid / n) * 100));

  return {
    monthlyBaseCents,
    firstInstallmentCents,
    nextInstallmentCents,
    remainingInstallments,
    paidAmountCents,
    remainingAmountCents,
    progressPct,
    isCompleted,
  };
}

export function computeInstallmentsPortfolioSummary(
  plans: InstallmentPlanRecord[] | undefined,
): InstallmentsPortfolioSummary {
  const list = plans ?? [];
  let activeCount = 0;
  let completedCount = 0;
  let totalMonthlyCommitmentCents = 0;
  let totalRemainingDebtCents = 0;

  for (const plan of list) {
    const p = computeInstallmentPlanProgress(plan);
    if (p.isCompleted) {
      completedCount += 1;
      continue;
    }
    if (!plan.isActive) continue;
    activeCount += 1;
    totalMonthlyCommitmentCents += p.nextInstallmentCents;
    totalRemainingDebtCents += p.remainingAmountCents;
  }

  return {
    activeCount,
    completedCount,
    totalMonthlyCommitmentCents,
    totalRemainingDebtCents,
  };
}
