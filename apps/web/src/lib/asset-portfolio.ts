import { getHkDateParts } from '@ledgerflow/shared';
import type { AssetPortfolioMeta } from './local-engine/vault-store';

export interface TimeDepositMetrics {
  principalCents: number;
  aprBps: number | null;
  startDate: string | null;
  maturityDate: string | null;
  daysTotal: number | null;
  daysUntilMaturity: number | null;
  isMatured: boolean;
  isMaturingSoon: boolean;
  estimatedInterestCents: number;
  projectedTotalCents: number;
}

export interface InvestmentPnLMetrics {
  marketValueCents: number;
  costBasisCents: number | null;
  gainCents: number | null;
  gainPercent: number | null;
}

function parseDateKeyUtcMs(dateKey: string | null | undefined): number | null {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d);
}

/**
 * 定期存款利息與到期倒數計算（港幣分純整數運算，Actual/365 慣例）。
 */
export function computeTimeDepositMetrics(
  principalCents: number,
  meta: AssetPortfolioMeta | null | undefined,
  now = new Date(),
): TimeDepositMetrics {
  const hk = getHkDateParts(now);
  const todayMs = Date.UTC(hk.year, hk.month - 1, hk.day);
  const startMs = parseDateKeyUtcMs(meta?.startDate);
  const matMs = parseDateKeyUtcMs(meta?.maturityDate);
  const aprBps = typeof meta?.aprBps === 'number' && meta.aprBps > 0 ? meta.aprBps : null;

  const daysUntilMaturity = matMs !== null ? Math.round((matMs - todayMs) / 86400_000) : null;
  const daysTotal =
    startMs !== null && matMs !== null && matMs > startMs
      ? Math.round((matMs - startMs) / 86400_000)
      : null;

  let estimatedInterestCents = 0;
  if (principalCents > 0 && aprBps !== null) {
    // 若未填起息日，若到期日為未來則以距今計算，否則預設 90 日（3 個月定期）估算
    const effectiveDays =
      daysTotal ?? (daysUntilMaturity !== null && daysUntilMaturity > 0 ? daysUntilMaturity : 90);
    estimatedInterestCents = Math.round(
      (principalCents * aprBps * effectiveDays) / (10_000 * 365),
    );
  }

  return {
    principalCents,
    aprBps,
    startDate: meta?.startDate ?? null,
    maturityDate: meta?.maturityDate ?? null,
    daysTotal,
    daysUntilMaturity,
    isMatured: daysUntilMaturity !== null && daysUntilMaturity <= 0,
    isMaturingSoon: daysUntilMaturity !== null && daysUntilMaturity > 0 && daysUntilMaturity <= 7,
    estimatedInterestCents,
    projectedTotalCents: principalCents + estimatedInterestCents,
  };
}

/**
 * 股票 / ETF / 基金 / MPF 未實現盈虧計算。
 */
export function computeInvestmentPnL(
  marketValueCents: number,
  meta: AssetPortfolioMeta | null | undefined,
): InvestmentPnLMetrics {
  const costBasisCents =
    typeof meta?.costBasisCents === 'number' && meta.costBasisCents > 0
      ? meta.costBasisCents
      : null;
  if (costBasisCents === null) {
    return {
      marketValueCents,
      costBasisCents: null,
      gainCents: null,
      gainPercent: null,
    };
  }
  const gainCents = marketValueCents - costBasisCents;
  const gainPercent = Number(((gainCents / costBasisCents) * 100).toFixed(1));
  return {
    marketValueCents,
    costBasisCents,
    gainCents,
    gainPercent,
  };
}
