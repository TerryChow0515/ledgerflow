import { getHkBillingCycleByOffset } from '@ledgerflow/shared';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export interface CycleSavingsPoint {
  cycleOffset: number;
  cycleKey: string;
  shortLabel: string; // e.g. '12月'
  incomeCents: number;
  expenseCents: number;
  netSavingsCents: number;
  /** 儲蓄率百分比（例：32.5 代表 32.5%；無收入時為 null） */
  savingsRatePct: number | null;
}

export interface SavingsRateTrendReport {
  points: CycleSavingsPoint[];
  avgSavingsRatePct: number | null;
  positiveStreakCount: number;
  bestPoint: CycleSavingsPoint | null;
  gradeLabel: string;
  gradeTone: 'good' | 'steady' | 'warn';
}

function inRange(iso: string, startIso: string, endExclusiveIso: string): boolean {
  const t = toEpochMs(iso);
  return t >= toEpochMs(startIso) && t < toEpochMs(endExclusiveIso);
}

/**
 * 純本機最近 N 個記帳週期儲蓄率趨勢計算（100% 整數港仙）：
 * 儲蓄率 = (本週期總收入 - 本週期淨支出) ÷ 本週期總收入 × 100%
 */
export function computeSavingsRateTrend(
  vault: LedgerVaultData,
  options?: { months?: number; now?: Date },
): SavingsRateTrendReport {
  const count = Math.max(3, Math.min(12, options?.months ?? 6));
  const now = options?.now ?? new Date();
  const payday = vault.budgetSettings.paydayOfMonth;

  const points: CycleSavingsPoint[] = [];

  for (let offset = -(count - 1); offset <= 0; offset++) {
    const cycle = getHkBillingCycleByOffset(payday, offset, now);
    let incomeCents = 0;
    let expenseCents = 0;

    for (const e of vault.entries) {
      if (e.excludeFromBudget) continue;
      if (!inRange(e.occurredAt, cycle.startIso, cycle.endExclusiveIso)) continue;
      if (e.txKind === 'income') incomeCents += e.amountCents;
      else if (e.txKind === 'expense') expenseCents += e.amountCents;
      else if (e.txKind === 'refund') expenseCents -= e.amountCents;
    }

    expenseCents = Math.max(0, expenseCents);
    const netSavingsCents = incomeCents - expenseCents;
    const savingsRatePct =
      incomeCents > 0
        ? Number(((netSavingsCents / incomeCents) * 100).toFixed(1))
        : null;

    const monthPart = Number(cycle.cycleKey.split('-')[1] ?? 1);
    points.push({
      cycleOffset: offset,
      cycleKey: cycle.cycleKey,
      shortLabel: `${monthPart}月`,
      incomeCents,
      expenseCents,
      netSavingsCents,
      savingsRatePct,
    });
  }

  const withRate = points.filter((p) => p.savingsRatePct !== null);
  const avgSavingsRatePct =
    withRate.length > 0
      ? Number(
          (
            withRate.reduce((sum, p) => sum + (p.savingsRatePct ?? 0), 0) / withRate.length
          ).toFixed(1),
        )
      : null;

  let positiveStreakCount = 0;
  for (let i = points.length - 1; i >= 0; i--) {
    const pt = points[i]!;
    if (pt.incomeCents > 0 && pt.netSavingsCents > 0) {
      positiveStreakCount += 1;
    } else {
      break;
    }
  }

  const bestPoint =
    withRate.length > 0
      ? withRate.reduce((best, cur) =>
          (cur.savingsRatePct ?? -Infinity) > (best.savingsRatePct ?? -Infinity) ? cur : best,
        )
      : null;

  let gradeLabel = '尚待累積收入紀錄';
  let gradeTone: 'good' | 'steady' | 'warn' = 'steady';
  if (avgSavingsRatePct !== null) {
    if (avgSavingsRatePct >= 30) {
      gradeLabel = '儲蓄力優秀（≥30%）';
      gradeTone = 'good';
    } else if (avgSavingsRatePct >= 15) {
      gradeLabel = '穩健累積中（15–29%）';
      gradeTone = 'steady';
    } else if (avgSavingsRatePct > 0) {
      gradeLabel = '剛錄盈餘（<15%）';
      gradeTone = 'steady';
    } else {
      gradeLabel = '近期入不敷支';
      gradeTone = 'warn';
    }
  }

  return {
    points,
    avgSavingsRatePct,
    positiveStreakCount,
    bestPoint,
    gradeLabel,
    gradeTone,
  };
}
