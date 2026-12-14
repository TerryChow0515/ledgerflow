import {
  getHkBillingCycle,
  getHkDateParts,
  getNextMonthlyDayCountdown,
  isNonLiquidAssetSubType,
  normalizeMerchantName,
} from '@ledgerflow/shared';
import { computeTimeDepositMetrics } from './asset-portfolio';
import { computeInstallmentPlanProgress } from './installment-plans';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export interface CashflowForecastEvent {
  id: string;
  kind: 'recurring_bill' | 'credit_card_due' | 'time_deposit_maturity';
  title: string;
  deltaCents: number; // 負數為流出，正數為流入
}

export interface CashflowForecastPoint {
  dayIndex: number; // 0..30
  dateKey: string; // 'YYYY-MM-DD'
  shortLabel: string; // '12/14'
  projectedLiquidCents: number;
  events: CashflowForecastEvent[];
}

export interface FinancialHealthSubScore {
  key: 'pacing' | 'runway' | 'debt' | 'forecast';
  label: string;
  score: number; // 0..25
  maxScore: 25;
  detail: string;
}

export interface CashflowForecastResult {
  asOfDateKey: string;
  startingLiquidCents: number;
  endingLiquidCents: number;
  lowestLiquidCents: number;
  lowestDateKey: string;
  totalScheduledOutflowCents: number;
  totalScheduledInflowCents: number;
  riskDaysCount: number; // 預測餘額 < 0 的天數
  points: CashflowForecastPoint[];
  healthScore: number; // 0..100
  healthGrade: '優秀' | '穩健' | '留意' | '需調整';
  healthBreakdown: FinancialHealthSubScore[];
}

function addDaysToHkDateKey(baseDateKey: string, deltaDays: number): string {
  const [y, m, d] = baseDateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * 未來 30 日現金流預測曲線 ＋ 綜合財務健康評分（0–100）：
 * 結合現有流動資金、未繳固定帳單、信用卡還款到期日與即將到期定期存款，提早預警低餘額風險。
 */
export function compute30DayCashflowForecast(
  vault: LedgerVaultData,
  now = new Date(),
): CashflowForecastResult {
  const hk = getHkDateParts(now);
  const cycle = getHkBillingCycle(vault.budgetSettings.paydayOfMonth, now);
  const cycleStartMs = toEpochMs(cycle.startIso);
  const cycleEndMs = toEpochMs(cycle.endExclusiveIso);

  const startingLiquidCents = vault.accounts
    .filter((a) => a.kind === 'asset' && a.isActive && !isNonLiquidAssetSubType(a.subType))
    .reduce((sum, a) => sum + a.balanceCents, 0);
  const totalCreditDebtCents = vault.accounts
    .filter((a) => a.kind === 'liability' && a.isActive)
    .reduce((sum, a) => sum + Math.max(0, a.balanceCents), 0);

  // 建立未來 31 個日期桶（Day 0 = 今日 .. Day 30）
  const dateKeys: string[] = [];
  const eventsByDate = new Map<string, CashflowForecastEvent[]>();
  for (let i = 0; i <= 30; i++) {
    const dk = addDaysToHkDateKey(hk.dateKey, i);
    dateKeys.push(dk);
    eventsByDate.set(dk, []);
  }
  const dateSet = new Set(dateKeys);

  // 1. 未來 30 日固定帳單（跳過本週期已扣款的帳單）
  const cycleExpenses = vault.entries.filter((e) => {
    if (e.txKind !== 'expense') return false;
    const ms = toEpochMs(e.occurredAt);
    return ms >= cycleStartMs && ms < cycleEndMs;
  });

  for (const rule of vault.recurringRules) {
    if (!rule.isActive || rule.amountCents <= 0) continue;
    const pattern = normalizeMerchantName(rule.merchantPattern || rule.title);
    const alreadyPaidThisCycle = cycleExpenses.some((e) => {
      const m = normalizeMerchantName(e.merchantName);
      return pattern.length > 0 && (m.includes(pattern) || pattern.includes(m));
    });
    const countdown = getNextMonthlyDayCountdown(rule.dayOfMonth, now);
    // 若本週期已繳且下次到期日仍落於本週期內，則略過；否則計入未來 30 日
    if (alreadyPaidThisCycle && countdown.nextDateKey <= cycle.endHkDate) continue;
    if (dateSet.has(countdown.nextDateKey)) {
      eventsByDate.get(countdown.nextDateKey)!.push({
        id: `rec_${rule.id}_${countdown.nextDateKey}`,
        kind: 'recurring_bill',
        title: `固定帳單：${rule.title}`,
        deltaCents: -rule.amountCents,
      });
    }
  }

  // 1b. 未來 30 日信用卡分期扣帳（尚有餘期且本週期未入帳）
  for (const plan of vault.installmentPlans ?? []) {
    if (!plan.isActive) continue;
    const prog = computeInstallmentPlanProgress(plan);
    if (prog.isCompleted || prog.nextInstallmentCents <= 0) continue;
    const countdown = getNextMonthlyDayCountdown(plan.billingDay, now);
    const alreadyPostedThisCycle = plan.lastPostedCycle === cycle.cycleKey;
    if (alreadyPostedThisCycle && countdown.nextDateKey <= cycle.endHkDate) continue;
    if (dateSet.has(countdown.nextDateKey)) {
      const nextIdx = plan.paidInstallments + 1;
      eventsByDate.get(countdown.nextDateKey)!.push({
        id: `inst_${plan.id}_${countdown.nextDateKey}`,
        kind: 'recurring_bill',
        title: `分期：${plan.title} (${nextIdx}/${plan.totalInstallments})`,
        deltaCents: -prog.nextInstallmentCents,
      });
    }
  }

  // 2. 未來 30 日信用卡到期還款（有結欠且設有 paymentDueDay）
  for (const card of vault.accounts) {
    if (card.kind !== 'liability' || !card.isActive || card.balanceCents <= 0) continue;
    if (!card.paymentDueDay) continue;
    const countdown = getNextMonthlyDayCountdown(card.paymentDueDay, now);
    if (dateSet.has(countdown.nextDateKey)) {
      eventsByDate.get(countdown.nextDateKey)!.push({
        id: `cc_${card.id}_${countdown.nextDateKey}`,
        kind: 'credit_card_due',
        title: `還卡數：${card.name}`,
        deltaCents: -card.balanceCents,
      });
    }
  }

  // 3. 未來 30 日到期定期存款（本金＋預計利息流回流動資產）
  const assetMeta = vault.assetMeta ?? {};
  for (const acc of vault.accounts) {
    if (acc.kind !== 'asset' || !acc.isActive || acc.subType !== 'time_deposit') continue;
    if (acc.balanceCents <= 0) continue;
    const meta = assetMeta[acc.id];
    if (!meta?.maturityDate || !dateSet.has(meta.maturityDate)) continue;
    const metrics = computeTimeDepositMetrics(acc.balanceCents, meta, now);
    eventsByDate.get(meta.maturityDate)!.push({
      id: `td_${acc.id}_${meta.maturityDate}`,
      kind: 'time_deposit_maturity',
      title: `定期到期：${acc.name}`,
      deltaCents: metrics.projectedTotalCents,
    });
  }

  let running = startingLiquidCents;
  let lowestLiquidCents = startingLiquidCents;
  let lowestDateKey = dateKeys[0]!;
  let totalScheduledOutflowCents = 0;
  let totalScheduledInflowCents = 0;
  let riskDaysCount = 0;

  const points: CashflowForecastPoint[] = dateKeys.map((dk, dayIndex) => {
    const events = eventsByDate.get(dk) ?? [];
    for (const ev of events) {
      running += ev.deltaCents;
      if (ev.deltaCents < 0) totalScheduledOutflowCents += -ev.deltaCents;
      else totalScheduledInflowCents += ev.deltaCents;
    }
    if (running < lowestLiquidCents) {
      lowestLiquidCents = running;
      lowestDateKey = dk;
    }
    if (running < 0) riskDaysCount += 1;

    return {
      dayIndex,
      dateKey: dk,
      shortLabel: `${Number(dk.slice(5, 7))}/${Number(dk.slice(8, 10))}`,
      projectedLiquidCents: running,
      events,
    };
  });

  // 綜合財務健康評分（4 大面向 × 25 分 = 100 分）
  const allocatedBudget = vault.envelopes
    .filter((e) => e.monthKey === cycle.cycleKey)
    .reduce((s, e) => s + e.allocatedCents, 0);
  const netCycleSpend = vault.entries.reduce((sum, e) => {
    if (e.excludeFromBudget) return sum;
    const ms = toEpochMs(e.occurredAt);
    if (ms < cycleStartMs || ms >= cycleEndMs) return sum;
    if (e.txKind === 'expense') return sum + e.amountCents;
    if (e.txKind === 'refund') return sum - e.amountCents;
    return sum;
  }, 0);
  const timeProgress = cycle.totalDaysInCycle > 0 ? cycle.elapsedDays / cycle.totalDaysInCycle : 1;
  const spendProgress = allocatedBudget > 0 ? Math.max(0, netCycleSpend) / allocatedBudget : 0;
  const pacingIndex = timeProgress > 0 ? spendProgress / timeProgress : 0;

  // (1) 消費節奏（25 分）
  const pacingScore =
    allocatedBudget === 0
      ? 20
      : pacingIndex <= 0.95
        ? 25
        : pacingIndex <= 1.05
          ? 22
          : pacingIndex <= 1.25
            ? 15
            : 8;

  // (2) 流動安全墊（25 分：淨流動資產對比月預算／儲蓄）
  const netLiquid = startingLiquidCents - totalCreditDebtCents;
  const monthlyReference = Math.max(allocatedBudget, 500_000); // 至少以 HK$5,000 作基準
  const runwayRatio = netLiquid / monthlyReference;
  const runwayScore =
    runwayRatio >= 3 ? 25 : runwayRatio >= 1.5 ? 21 : runwayRatio >= 0.5 ? 15 : runwayRatio >= 0 ? 10 : 3;

  // (3) 卡數覆蓋率（25 分：流動資金是否足以一次找清全部卡數）
  const debtScore =
    totalCreditDebtCents === 0
      ? 25
      : startingLiquidCents >= totalCreditDebtCents * 2
        ? 24
        : startingLiquidCents >= totalCreditDebtCents
          ? 18
          : 6;

  // (4) 30 日現金流穩定度（25 分：未來 30 日是否零赤字）
  const forecastScore =
    riskDaysCount === 0
      ? lowestLiquidCents >= 500_000
        ? 25
        : 22
      : riskDaysCount <= 5
        ? 12
        : 4;

  const healthScore = Math.max(0, Math.min(100, pacingScore + runwayScore + debtScore + forecastScore));
  const healthGrade: CashflowForecastResult['healthGrade'] =
    healthScore >= 85
      ? '優秀'
      : healthScore >= 68
        ? '穩健'
        : healthScore >= 50
          ? '留意'
          : '需調整';

  return {
    asOfDateKey: hk.dateKey,
    startingLiquidCents,
    endingLiquidCents: running,
    lowestLiquidCents,
    lowestDateKey,
    totalScheduledOutflowCents,
    totalScheduledInflowCents,
    riskDaysCount,
    points,
    healthScore,
    healthGrade,
    healthBreakdown: [
      {
        key: 'pacing',
        label: '消費節奏',
        score: pacingScore,
        maxScore: 25,
        detail:
          allocatedBudget > 0 ? `進度指數 ${pacingIndex.toFixed(2)}x` : '未設預算上限（預設穩健）',
      },
      {
        key: 'runway',
        label: '現金緩衝',
        score: runwayScore,
        maxScore: 25,
        detail: `可覆蓋約 ${Math.max(0, runwayRatio).toFixed(1)} 個月開支`,
      },
      {
        key: 'debt',
        label: '卡數覆蓋',
        score: debtScore,
        maxScore: 25,
        detail:
          totalCreditDebtCents === 0
            ? '目前零未還卡數'
            : startingLiquidCents >= totalCreditDebtCents
              ? '流動現金足以全額找數'
              : '現金暫低於未還卡數',
      },
      {
        key: 'forecast',
        label: '30 日預測',
        score: forecastScore,
        maxScore: 25,
        detail: riskDaysCount === 0 ? '未來 30 日全程維持正餘額' : `預測有 ${riskDaysCount} 天跌穿零線`,
      },
    ],
  };
}
