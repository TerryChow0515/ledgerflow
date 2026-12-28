import { getHkBillingCycleByOffset } from '@ledgerflow/shared';
import { computeFinancialFreedomMetrics } from './financial-freedom';
import { computeInstallmentsPortfolioSummary } from './installment-plans';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export type AffordabilityVerdict = 'comfortable' | 'save_first' | 'stretch';

export interface PurchasePlannerInput {
  itemName: string;
  /** 目標價格（港仙）；可為 null 代表尚未定價，僅計算建議價格區間 */
  targetPriceCents: number | null;
  /** 期望多少個月內購買（預設 3） */
  desiredMonths?: number;
  /** 緊急備用金安全底線月數（3 或 6，預設 3） */
  emergencyBufferMonths?: 3 | 6;
  /** 每月願撥出淨儲蓄比例（bps，預設 6000 = 60%） */
  savingsAllocationBps?: number;
  /** 比較之信用卡免息分期期數（6 | 12 | 24，預設 12） */
  installmentMonths?: 6 | 12 | 24;
  /** v5.8: 匯入現有目標儲蓄罐 ID（已儲金額直接計入此項購買可用預算，不重複扣減流動資金） */
  linkedSinkingFundId?: string | null;
  now?: Date;
}

export interface LinkedSinkingFundSummary {
  id: string;
  name: string;
  icon: string;
  currentAmountCents: number;
  targetAmountCents: number;
}

export interface PurchaseComparisonOptionInput {
  id: string;
  label: string;
  priceCents: number;
}

export interface PurchaseComparisonRow {
  id: string;
  label: string;
  priceCents: number;
  verdict: AffordabilityVerdict;
  verdictLabel: string;
  monthsToGoal: number | null;
  monthlyInstallmentCents: number;
  isSafeInstallment: boolean;
  postLumpSumEmergencyMonths: number;
  isBestFit: boolean;
}

export interface PurchaseAffordabilityPlan {
  itemName: string;
  targetPriceCents: number | null;
  verdict: AffordabilityVerdict;
  verdictLabel: string;
  verdictReason: string;
  snapshot: {
    freeLiquidCents: number;
    monthlyExpenseCents: number;
    monthlyIncomeCents: number;
    monthlySavingsCents: number;
    baselineSource: 'actual_cycles' | 'budget';
    incomeCyclesCount: number;
    expenseCyclesCount: number;
    currentCycleIncomeCents: number;
    savingsAllocationPct: number;
    emergencyBufferTargetCents: number;
    spendableCashAboveBufferCents: number;
    existingMonthlyInstallmentCents: number;
    currentEmergencyMonths: number;
    postLumpSumEmergencyMonths: number;
    /** v5.8: 已匯入之目標儲蓄罐餘額（港仙） */
    dedicatedFundCents: number;
  };
  /** v5.8: 若已選擇匯入現有儲蓄罐，回傳其摘要 */
  linkedFund: LinkedSinkingFundSummary | null;
  priceBands: {
    instantSafeMaxCents: number;
    threeMonthComfortableCents: number;
    sixMonthUpperCents: number;
  };
  savingsPlan: {
    gapCents: number;
    recommendedMonthlySaveCents: number;
    monthsToGoal: number | null;
    estimatedTargetDateKey: string | null;
    requiredMonthlyForDesiredMonthsCents: number | null;
  };
  installmentPlan: {
    months: 6 | 12 | 24;
    monthlyPaymentCents: number;
    totalMonthlyInstallmentAfterCents: number;
    shareOfMonthlySavingsPct: number | null;
    isSafeInstallment: boolean;
  };
  trimSuggestion: {
    categoryName: string;
    monthlyAvgCents: number;
    trim15PctMonthlyCents: number;
    acceleratedMonthsToGoal: number | null;
  } | null;
}

const NON_DISCRETIONARY_RE = /租金|供樓|按揭|固定|水電|帳單|稅|保險|學費|醫療|家用|待分類/i;

function addMonthsToDateKey(now: Date, months: number): string {
  const hkMs = now.getTime() + 8 * 60 * 60 * 1000;
  const d = new Date(hkMs);
  const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + Math.max(1, months);
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d.getUTCDate(), maxDay);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function inRange(iso: string, startIso: string, endExclusiveIso: string): boolean {
  const t = toEpochMs(iso);
  return t >= toEpochMs(startIso) && t < toEpochMs(endExclusiveIso);
}

function findTopDiscretionaryCategory(
  vault: LedgerVaultData,
  now: Date,
): { categoryName: string; monthlyAvgCents: number } | null {
  const payday = vault.budgetSettings.paydayOfMonth;
  const cycles = [
    getHkBillingCycleByOffset(payday, 0, now),
    getHkBillingCycleByOffset(payday, -1, now),
    getHkBillingCycleByOffset(payday, -2, now),
  ];

  const activeCycles = new Set<number>();
  const totalsByAccountId = new Map<string, number>();

  for (let idx = 0; idx < cycles.length; idx++) {
    const c = cycles[idx]!;
    let cycleHasExp = false;
    for (const e of vault.entries) {
      if (e.excludeFromBudget) continue;
      if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
      if (!inRange(e.occurredAt, c.startIso, c.endExclusiveIso)) continue;
      for (const l of e.lines) {
        if (l.accountKind !== 'expense') continue;
        const next = (totalsByAccountId.get(l.accountId) ?? 0) + l.deltaCents;
        totalsByAccountId.set(l.accountId, next);
        if (l.deltaCents > 0) cycleHasExp = true;
      }
    }
    if (cycleHasExp) activeCycles.add(idx);
  }

  const divisor = Math.max(1, activeCycles.size);
  const accNameById = new Map(vault.accounts.map((a) => [a.id, a.name]));

  let bestDiscretionary: { categoryName: string; monthlyAvgCents: number } | null = null;
  let bestAny: { categoryName: string; monthlyAvgCents: number } | null = null;

  for (const [accId, totalCents] of totalsByAccountId.entries()) {
    if (totalCents <= 0) continue;
    const avgCents = Math.round(totalCents / divisor);
    if (avgCents < 30_000) continue; // 低於 HK$300/月不值得作為節流建議
    const name = accNameById.get(accId) ?? '其他支出';
    const candidate = { categoryName: name, monthlyAvgCents: avgCents };
    if (!bestAny || avgCents > bestAny.monthlyAvgCents) {
      bestAny = candidate;
    }
    if (!NON_DISCRETIONARY_RE.test(name)) {
      if (!bestDiscretionary || avgCents > bestDiscretionary.monthlyAvgCents) {
        bestDiscretionary = candidate;
      }
    }
  }

  return bestDiscretionary ?? bestAny;
}

/**
 * 純本機大額購買能力評估與儲錢計劃引擎（100% 整數港仙，離線可用）：
 * - 依據自由流動資金、緊急備用金底線（3 或 6 個月）、近 3 期月均淨儲蓄與現有信用卡免息分期承擔
 * - 自動評級（輕鬆可負擔 / 建議先儲後買 / 超出目前安全負荷）
 * - 提供建議價格區間、先儲後買月存額＋目標日期、免息分期月供壓力與節流加速方案
 */
export function computePurchaseAffordabilityPlan(
  vault: LedgerVaultData,
  input: PurchasePlannerInput,
): PurchaseAffordabilityPlan {
  const now = input.now ?? new Date();
  const itemName = input.itemName.trim() || '目標物品';
  const emergencyBufferMonths: 3 | 6 = input.emergencyBufferMonths === 6 ? 6 : 3;
  const savingsAllocationBps =
    typeof input.savingsAllocationBps === 'number' &&
    Number.isFinite(input.savingsAllocationBps) &&
    input.savingsAllocationBps >= 1000 &&
    input.savingsAllocationBps <= 10000
      ? Math.round(input.savingsAllocationBps)
      : 6000;
  const desiredMonths =
    typeof input.desiredMonths === 'number' &&
    Number.isFinite(input.desiredMonths) &&
    input.desiredMonths >= 1 &&
    input.desiredMonths <= 60
      ? Math.round(input.desiredMonths)
      : 3;
  const installmentMonths: 6 | 12 | 24 =
    input.installmentMonths === 6 || input.installmentMonths === 24 ? input.installmentMonths : 12;

  const targetPriceCents =
    typeof input.targetPriceCents === 'number' &&
    Number.isSafeInteger(input.targetPriceCents) &&
    input.targetPriceCents > 0
      ? input.targetPriceCents
      : null;

  const freedom = computeFinancialFreedomMetrics(vault, { now });
  const installmentsSummary = computeInstallmentsPortfolioSummary(vault.installmentPlans ?? []);

  // v5.8: 若指定現有目標儲蓄罐，因 freeLiquidCents 已預扣所有 active sinkingFunds，
  // 將該儲蓄罐現有結餘專款專用加回本項購買的可用資金中（避免雙重扣減）。
  const matchedFund = input.linkedSinkingFundId
    ? (vault.sinkingFunds ?? []).find((f) => f.id === input.linkedSinkingFundId && f.isActive) ??
      null
    : null;
  const linkedFund: LinkedSinkingFundSummary | null = matchedFund
    ? {
        id: matchedFund.id,
        name: matchedFund.name,
        icon: matchedFund.icon,
        currentAmountCents: Math.max(0, matchedFund.currentAmountCents),
        targetAmountCents: matchedFund.targetAmountCents,
      }
    : null;
  const dedicatedFundCents = linkedFund ? linkedFund.currentAmountCents : 0;

  const freeLiquidCents = freedom.freeLiquidCents;
  const monthlyExpenseCents = freedom.monthlyExpenseBaselineCents;
  const monthlyIncomeCents = freedom.monthlyIncomeBaselineCents;
  const monthlySavingsCents = freedom.monthlySavingsCents;
  const existingMonthlyInstallmentCents = installmentsSummary.totalMonthlyCommitmentCents;

  const emergencyBufferTargetCents = monthlyExpenseCents * emergencyBufferMonths;
  const spendableCashAboveBufferCents =
    Math.max(0, freeLiquidCents - emergencyBufferTargetCents) + dedicatedFundCents;

  // 每月可安心撥出作大額目標儲蓄之金額（扣除現有分期後按比例撥備，預設 60%）
  const allocatableMonthlyCents =
    monthlySavingsCents > 0
      ? Math.max(0, Math.round((monthlySavingsCents * savingsAllocationBps) / 10_000))
      : 0;

  // 建議價格區間（即時安全價 / 3 個月舒適價 / 6 個月上限價）
  const instantSafeMaxCents = spendableCashAboveBufferCents;
  const threeMonthComfortableCents = spendableCashAboveBufferCents + allocatableMonthlyCents * 3;
  const sixMonthUpperCents = spendableCashAboveBufferCents + allocatableMonthlyCents * 6;

  // 若未輸入目標價，以 3 個月舒適價作為參考試算基準（至少 0）
  const evalPriceCents = targetPriceCents ?? threeMonthComfortableCents;

  const netOutOfPocketCents = Math.max(0, evalPriceCents - dedicatedFundCents);
  const postLumpSumLiquidCents = freeLiquidCents - netOutOfPocketCents;
  const postLumpSumEmergencyMonths =
    monthlyExpenseCents > 0
      ? Number((Math.max(0, postLumpSumLiquidCents) / monthlyExpenseCents).toFixed(1))
      : 0;

  const gapCents = Math.max(0, evalPriceCents - spendableCashAboveBufferCents);
  const monthsToGoal =
    evalPriceCents === 0
      ? null
      : gapCents === 0
        ? 0
        : allocatableMonthlyCents > 0
          ? Math.ceil(gapCents / allocatableMonthlyCents)
          : null;
  const estimatedTargetDateKey =
    monthsToGoal !== null && monthsToGoal > 0 ? addMonthsToDateKey(now, monthsToGoal) : null;
  const requiredMonthlyForDesiredMonthsCents =
    gapCents > 0 ? Math.ceil(gapCents / desiredMonths) : 0;

  // 免息分期對比
  const monthlyPaymentCents =
    evalPriceCents > 0 ? Math.ceil(evalPriceCents / installmentMonths) : 0;
  const totalMonthlyInstallmentAfterCents = existingMonthlyInstallmentCents + monthlyPaymentCents;
  const shareOfMonthlySavingsPct =
    monthlySavingsCents > 0
      ? Number(((totalMonthlyInstallmentAfterCents / monthlySavingsCents) * 100).toFixed(1))
      : null;
  // 總分期月供 <= 月均淨儲蓄的 35%，且手頭至少有 1 個月備用金才視為安全分期
  const isSafeInstallment =
    monthlySavingsCents > 0 &&
    totalMonthlyInstallmentAfterCents * 100 <= monthlySavingsCents * 35 &&
    freedom.emergencyMonths >= 1;

  // 節流加速建議
  const topCat = findTopDiscretionaryCategory(vault, now);
  const trimSuggestion = topCat
    ? (() => {
        const trim15PctMonthlyCents = Math.round((topCat.monthlyAvgCents * 15) / 100);
        const boostedMonthly = allocatableMonthlyCents + trim15PctMonthlyCents;
        const acceleratedMonthsToGoal =
          gapCents === 0
            ? 0
            : boostedMonthly > 0
              ? Math.ceil(gapCents / boostedMonthly)
              : null;
        return {
          categoryName: topCat.categoryName,
          monthlyAvgCents: topCat.monthlyAvgCents,
          trim15PctMonthlyCents,
          acceleratedMonthsToGoal,
        };
      })()
    : null;

  // 經濟能力綜合評級
  let verdict: AffordabilityVerdict;
  let verdictLabel: string;
  let verdictReason: string;

  if (targetPriceCents === null) {
    if (instantSafeMaxCents > 0) {
      verdict = 'comfortable';
      verdictLabel = '已有即時安全購買空間';
      verdictReason = `扣除 ${emergencyBufferMonths} 個月緊急備用金後，你目前已有可動用餘額，建議參考下方 3 檔價位挑選${itemName}。`;
    } else if (allocatableMonthlyCents > 0) {
      verdict = 'save_first';
      verdictLabel = '建議先訂預算並按月儲蓄';
      verdictReason = `目前手頭流動現金尚未超出 ${emergencyBufferMonths} 個月備用金底線，建議參考下方 3／6 個月儲蓄價位逐步儲起再買。`;
    } else {
      verdict = 'stretch';
      verdictLabel = '建議先累積現金緩衝';
      verdictReason = '目前帳本暫未錄得正數月均淨儲蓄（或尚未記錄收入），建議先建立收支盈餘與備用金再考慮大額消費。';
    }
  } else if (targetPriceCents <= spendableCashAboveBufferCents) {
    verdict = 'comfortable';
    verdictLabel = '輕鬆可負擔';
    verdictReason = `以現金一次過買入${itemName}後，仍可保留約 ${postLumpSumEmergencyMonths} 個月緊急備用金（高於 ${emergencyBufferMonths} 個月安全線），不會影響日常現金流。`;
  } else if (monthsToGoal !== null && monthsToGoal <= 12) {
    verdict = 'save_first';
    verdictLabel = '建議先儲後買';
    verdictReason = `如現在一次過買，緊急備用金會降至 ${postLumpSumEmergencyMonths} 個月（低於 ${emergencyBufferMonths} 個月安全線）；按你月均淨儲蓄撥出 ${Math.round(savingsAllocationBps / 100)}%，只需儲 ${monthsToGoal} 個月即可安心入手。`;
  } else {
    verdict = 'stretch';
    verdictLabel = '超出目前安全負荷';
    verdictReason =
      monthsToGoal !== null
        ? `此價格需連續儲蓄約 ${monthsToGoal} 個月（超過 1 年），建議考慮調低預算至 6 個月舒適上限或先縮減彈性開支加速儲蓄。`
        : `目前手頭可動用現金不足且帳本未見正數月均儲蓄，建議先調低目標價、補記每月收入或參考下方節流建議。`;
  }

  const savingsAllocationPct = Math.round(savingsAllocationBps / 100);
  if (
    monthlySavingsCents > 0 &&
    freedom.currentCycleIncomeCents === 0 &&
    freedom.incomeCyclesCount > 0
  ) {
    verdictReason += `（註：本週期暫無收入，月均淨儲蓄係按近 3 期中 ${freedom.incomeCyclesCount} 期實測收入計算）`;
  }

  return {
    itemName,
    targetPriceCents,
    verdict,
    verdictLabel,
    verdictReason,
    snapshot: {
      freeLiquidCents,
      monthlyExpenseCents,
      monthlyIncomeCents,
      monthlySavingsCents,
      baselineSource: freedom.baselineSource,
      incomeCyclesCount: freedom.incomeCyclesCount,
      expenseCyclesCount: freedom.expenseCyclesCount,
      currentCycleIncomeCents: freedom.currentCycleIncomeCents,
      savingsAllocationPct,
      emergencyBufferTargetCents,
      spendableCashAboveBufferCents,
      existingMonthlyInstallmentCents,
      currentEmergencyMonths: freedom.emergencyMonths,
      postLumpSumEmergencyMonths,
      dedicatedFundCents,
    },
    linkedFund,
    priceBands: {
      instantSafeMaxCents,
      threeMonthComfortableCents,
      sixMonthUpperCents,
    },
    savingsPlan: {
      gapCents,
      recommendedMonthlySaveCents: allocatableMonthlyCents,
      monthsToGoal,
      estimatedTargetDateKey,
      requiredMonthlyForDesiredMonthsCents,
    },
    installmentPlan: {
      months: installmentMonths,
      monthlyPaymentCents,
      totalMonthlyInstallmentAfterCents,
      shareOfMonthlySavingsPct,
      isSafeInstallment,
    },
    trimSuggestion,
  };
}

/**
 * v5.8: 多方案並排比較（例：入門版 vs 中階版 vs 旗艦版），自動標示最符合現時經濟能力的「最推薦」方案。
 */
export function comparePurchaseOptions(
  vault: LedgerVaultData,
  options: PurchaseComparisonOptionInput[],
  shared?: Omit<PurchasePlannerInput, 'itemName' | 'targetPriceCents'>,
): PurchaseComparisonRow[] {
  const valid = options.filter(
    (o) => o.label.trim().length > 0 && Number.isSafeInteger(o.priceCents) && o.priceCents > 0,
  );
  if (valid.length === 0) return [];

  const rows: PurchaseComparisonRow[] = valid.map((opt) => {
    const plan = computePurchaseAffordabilityPlan(vault, {
      ...shared,
      itemName: opt.label.trim(),
      targetPriceCents: opt.priceCents,
    });
    return {
      id: opt.id,
      label: opt.label.trim(),
      priceCents: opt.priceCents,
      verdict: plan.verdict,
      verdictLabel: plan.verdictLabel,
      monthsToGoal: plan.savingsPlan.monthsToGoal,
      monthlyInstallmentCents: plan.installmentPlan.monthlyPaymentCents,
      isSafeInstallment: plan.installmentPlan.isSafeInstallment,
      postLumpSumEmergencyMonths: plan.snapshot.postLumpSumEmergencyMonths,
      isBestFit: false,
    };
  });

  // 推薦邏輯：優先選「輕鬆可負擔」中規格最高（價格最高）的方案；其次選「建議先儲後買」中達標月數最短的方案
  const comfortable = rows.filter((r) => r.verdict === 'comfortable');
  if (comfortable.length > 0) {
    const best = comfortable.reduce((a, b) => (b.priceCents > a.priceCents ? b : a));
    best.isBestFit = true;
  } else {
    const saveFirst = rows.filter((r) => r.verdict === 'save_first');
    if (saveFirst.length > 0) {
      const best = saveFirst.reduce((a, b) =>
        (b.monthsToGoal ?? 999) < (a.monthsToGoal ?? 999) ? b : a,
      );
      best.isBestFit = true;
    }
  }

  return rows;
}
