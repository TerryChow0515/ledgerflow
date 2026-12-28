import { getHkBillingCycleByOffset, isNonLiquidAssetSubType } from '@ledgerflow/shared';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export type EmergencyFundLevel = 'critical' | 'building' | 'healthy' | 'abundant';

export interface FinancialFreedomMetrics {
  /** 用作估算之月均開支基準（港幣分） */
  monthlyExpenseBaselineCents: number;
  /** 基準來源：'actual_cycles'（近 3 期實測）或 'budget'（預算設定） */
  baselineSource: 'actual_cycles' | 'budget';
  /** 近 3 期月均收入（港幣分） */
  monthlyIncomeBaselineCents: number;
  /** 近 3 期中有收入紀錄的期數（0..3） */
  incomeCyclesCount: number;
  /** 近 3 期中有支出紀錄的期數（0..3） */
  expenseCyclesCount: number;
  /** 本期實測收入（港幣分） */
  currentCycleIncomeCents: number;
  /** 月均淨儲蓄（港幣分） */
  monthlySavingsCents: number;
  /** 自由可動用流動資金（流動資產 - 欠款 - 儲蓄池鎖定額，港幣分） */
  freeLiquidCents: number;
  /** 緊急備用金可支撐月數 */
  emergencyMonths: number;
  /** 緊急備用金水位分級 */
  emergencyLevel: EmergencyFundLevel;
  /** 6 個月安全線目標（港幣分） */
  sixMonthTargetCents: number;
  /** 總淨資產（含流動、定期、投資、MPF 扣除負債，港幣分） */
  totalNetWorthCents: number;
  /** 安全提領率（基點，400 = 4.0%，350 = 3.5%） */
  withdrawalRateBps: number;
  /** FIRE 財務自由目標總淨資產（港幣分） */
  fireTargetCents: number;
  /** FIRE 達標進度（0..100%） */
  fireProgressPct: number;
  /** 距離 FIRE 目標尚欠金額（港幣分） */
  fireGapCents: number;
  /** 按月均儲蓄與 5% 實質年回報估算之尚需年數（null 表示暫無法估算） */
  estimatedYearsToFire: number | null;
}

const DEFAULT_FALLBACK_MONTHLY_CENTS = 1_500_000; // HK$15,000

function inRange(iso: string, startIso: string, endExclusiveIso: string): boolean {
  const t = toEpochMs(iso);
  return t >= toEpochMs(startIso) && t < toEpochMs(endExclusiveIso);
}

/**
 * 純本機緊急備用金月數與 FIRE 財務自由計算引擎（100% 整數港仙）：
 * - 緊急備用金：自由流動資金 ÷ 月均開支（3 / 6 / 12 個月水位分級）
 * - FIRE 目標：月開支 × 12 ÷ 安全提領率（預設 4.0% = ×300 個月；保守 3.5% ≈ ×343 個月）
 */
export function computeFinancialFreedomMetrics(
  vault: LedgerVaultData,
  options?: {
    withdrawalRateBps?: number;
    customMonthlyTargetCents?: number | null;
    realReturnBps?: number;
    now?: Date;
  },
): FinancialFreedomMetrics {
  const now = options?.now ?? new Date();
  const payday = vault.budgetSettings.paydayOfMonth;
  const withdrawalRateBps =
    typeof options?.withdrawalRateBps === 'number' &&
    Number.isFinite(options.withdrawalRateBps) &&
    options.withdrawalRateBps >= 200 &&
    options.withdrawalRateBps <= 800
      ? Math.round(options.withdrawalRateBps)
      : 400;
  const realReturnRate =
    typeof options?.realReturnBps === 'number' &&
    Number.isFinite(options.realReturnBps) &&
    options.realReturnBps >= 0 &&
    options.realReturnBps <= 1500
      ? options.realReturnBps / 10_000
      : 0.05;

  // 1. 掃描最近 3 個週期（0, -1, -2）實測收支
  const cycles = [
    getHkBillingCycleByOffset(payday, 0, now),
    getHkBillingCycleByOffset(payday, -1, now),
    getHkBillingCycleByOffset(payday, -2, now),
  ];
  const cycleExpenses: number[] = [];
  const cycleIncomes: number[] = [];
  let currentCycleIncomeCents = 0;
  for (let idx = 0; idx < cycles.length; idx++) {
    const c = cycles[idx]!;
    let exp = 0;
    let inc = 0;
    for (const e of vault.entries) {
      if (e.excludeFromBudget) continue;
      if (!inRange(e.occurredAt, c.startIso, c.endExclusiveIso)) continue;
      if (e.txKind === 'expense') exp += e.amountCents;
      else if (e.txKind === 'refund') exp -= e.amountCents;
      else if (e.txKind === 'income') inc += e.amountCents;
    }
    if (idx === 0) currentCycleIncomeCents = inc;
    if (exp > 0) cycleExpenses.push(exp);
    if (inc > 0) cycleIncomes.push(inc);
  }

  const currentCycleKey = cycles[0]!.cycleKey;
  const budgetMonthly = vault.envelopes
    .filter((env) => env.monthKey === currentCycleKey)
    .reduce((sum, env) => sum + Math.max(0, env.allocatedCents), 0);
  const actualAvgExp =
    cycleExpenses.length > 0
      ? Math.round(cycleExpenses.reduce((s, v) => s + v, 0) / cycleExpenses.length)
      : 0;
  const customTarget =
    typeof options?.customMonthlyTargetCents === 'number' &&
    Number.isFinite(options.customMonthlyTargetCents) &&
    options.customMonthlyTargetCents > 0
      ? Math.round(options.customMonthlyTargetCents)
      : null;

  const baselineSource: 'actual_cycles' | 'budget' =
    customTarget === null && actualAvgExp > 0 ? 'actual_cycles' : 'budget';
  const monthlyExpenseBaselineCents =
    customTarget ??
    (actualAvgExp > 0 ? actualAvgExp : budgetMonthly > 0 ? budgetMonthly : DEFAULT_FALLBACK_MONTHLY_CENTS);

  const monthlyIncomeBaselineCents =
    cycleIncomes.length > 0
      ? Math.round(cycleIncomes.reduce((s, v) => s + v, 0) / cycleIncomes.length)
      : 0;
  const monthlySavingsCents = Math.max(0, monthlyIncomeBaselineCents - monthlyExpenseBaselineCents);

  // 2. 計算流動資金與總淨資產（與 v4.2 統一使用有符號負債餘額）
  let liquidAssetsCents = 0;
  let nonLiquidAssetsCents = 0;
  let signedLiabilityCents = 0;
  for (const a of vault.accounts) {
    if (!a.isActive) continue;
    if (a.kind === 'asset') {
      if (isNonLiquidAssetSubType(a.subType)) nonLiquidAssetsCents += a.balanceCents;
      else liquidAssetsCents += a.balanceCents;
    } else if (a.kind === 'liability') {
      signedLiabilityCents += a.balanceCents;
    }
  }
  const reservedFundCents = Math.max(0, vault.budgetSettings.reservedFundCents);
  const freeLiquidCents = Math.max(0, liquidAssetsCents - signedLiabilityCents - reservedFundCents);
  const totalNetWorthCents = liquidAssetsCents + nonLiquidAssetsCents - signedLiabilityCents;

  const emergencyMonths = Number(
    (freeLiquidCents / Math.max(1, monthlyExpenseBaselineCents)).toFixed(1),
  );
  const emergencyLevel: EmergencyFundLevel =
    emergencyMonths >= 12
      ? 'abundant'
      : emergencyMonths >= 6
        ? 'healthy'
        : emergencyMonths >= 3
          ? 'building'
          : 'critical';
  const sixMonthTargetCents = monthlyExpenseBaselineCents * 6;

  // 3. FIRE 目標與達標年數推算（月複利）
  const fireTargetCents = Math.round(
    (monthlyExpenseBaselineCents * 12 * 10_000) / withdrawalRateBps,
  );
  const fireProgressPct =
    fireTargetCents > 0
      ? Math.min(100, Math.max(0, Number(((totalNetWorthCents / fireTargetCents) * 100).toFixed(1))))
      : 0;
  const fireGapCents = Math.max(0, fireTargetCents - totalNetWorthCents);

  let estimatedYearsToFire: number | null = null;
  if (fireGapCents === 0) {
    estimatedYearsToFire = 0;
  } else if (monthlySavingsCents > 0 || (totalNetWorthCents > 0 && realReturnRate > 0)) {
    const monthlyRate = realReturnRate / 12;
    let simWorth = Math.max(0, totalNetWorthCents);
    let months = 0;
    const maxMonths = 50 * 12;
    while (simWorth < fireTargetCents && months < maxMonths) {
      simWorth = simWorth * (1 + monthlyRate) + monthlySavingsCents;
      months += 1;
    }
    estimatedYearsToFire =
      simWorth >= fireTargetCents ? Number((months / 12).toFixed(1)) : null;
  }

  return {
    monthlyExpenseBaselineCents,
    baselineSource,
    monthlyIncomeBaselineCents,
    incomeCyclesCount: cycleIncomes.length,
    expenseCyclesCount: cycleExpenses.length,
    currentCycleIncomeCents,
    monthlySavingsCents,
    freeLiquidCents,
    emergencyMonths,
    emergencyLevel,
    sixMonthTargetCents,
    totalNetWorthCents,
    withdrawalRateBps,
    fireTargetCents,
    fireProgressPct,
    fireGapCents,
    estimatedYearsToFire,
  };
}
