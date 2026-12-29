import { formatHkd, getHkDateParts } from '@ledgerflow/shared';
import { computeFinancialFreedomMetrics } from './financial-freedom';
import { type LedgerVaultData } from './local-engine/vault-store';
import { computeSavingsRateTrend } from './savings-rate-trend';

export interface FinancialMilestone {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  unlocked: boolean;
  progressText: string;
}

export interface AnnualHighlightsReport {
  year: number;
  totalIncomeCents: number;
  totalExpenseCents: number;
  netSavingsCents: number;
  savingsRatePct: number | null;
  activeEntryCount: number;
  topMerchant: { name: string; count: number; totalCents: number } | null;
  mostFrugalMonth: { monthLabel: string; expenseCents: number } | null;
  unlockedCount: number;
  totalMilestones: number;
  milestones: FinancialMilestone[];
}

/**
 * 純本機年度財務成績表與正向理財勳章引擎（100% 整數港仙、零負罪感正強化設計）。
 */
export function computeAnnualMilestonesReport(
  vault: LedgerVaultData,
  options?: { year?: number; now?: Date },
): AnnualHighlightsReport {
  const now = options?.now ?? new Date();
  const year = options?.year ?? getHkDateParts(now).year;
  const yearPrefix = `${year}-`;

  let totalIncomeCents = 0;
  let totalExpenseCents = 0;
  let activeEntryCount = 0;

  const merchantMap = new Map<string, { count: number; totalCents: number }>();
  const monthExpenseMap = new Map<number, number>();

  for (const e of vault.entries) {
    if (e.excludeFromBudget) continue;
    const hk = getHkDateParts(new Date(e.occurredAt));
    if (!hk.dateKey.startsWith(yearPrefix)) continue;

    if (e.txKind === 'income') {
      totalIncomeCents += e.amountCents;
      activeEntryCount += 1;
    } else if (e.txKind === 'expense') {
      totalExpenseCents += e.amountCents;
      activeEntryCount += 1;
      monthExpenseMap.set(hk.month, (monthExpenseMap.get(hk.month) ?? 0) + e.amountCents);
      const name = e.merchantName.trim();
      if (name && name !== '快速記帳' && name !== '待分類') {
        const cur = merchantMap.get(name) ?? { count: 0, totalCents: 0 };
        cur.count += 1;
        cur.totalCents += e.amountCents;
        merchantMap.set(name, cur);
      }
    } else if (e.txKind === 'refund') {
      totalExpenseCents -= e.amountCents;
      monthExpenseMap.set(
        hk.month,
        Math.max(0, (monthExpenseMap.get(hk.month) ?? 0) - e.amountCents),
      );
    }
  }

  totalExpenseCents = Math.max(0, totalExpenseCents);
  const netSavingsCents = totalIncomeCents - totalExpenseCents;
  const savingsRatePct =
    totalIncomeCents > 0
      ? Number(((netSavingsCents / totalIncomeCents) * 100).toFixed(1))
      : null;

  let topMerchant: AnnualHighlightsReport['topMerchant'] = null;
  for (const [name, stats] of merchantMap.entries()) {
    if (
      !topMerchant ||
      stats.count > topMerchant.count ||
      (stats.count === topMerchant.count && stats.totalCents > topMerchant.totalCents)
    ) {
      topMerchant = { name, count: stats.count, totalCents: stats.totalCents };
    }
  }

  const positiveMonths = Array.from(monthExpenseMap.entries()).filter(([, cents]) => cents > 0);
  let mostFrugalMonth: AnnualHighlightsReport['mostFrugalMonth'] = null;
  if (positiveMonths.length >= 2) {
    for (const [month, cents] of positiveMonths) {
      if (!mostFrugalMonth || cents < mostFrugalMonth.expenseCents) {
        mostFrugalMonth = { monthLabel: `${month}月`, expenseCents: cents };
      }
    }
  }

  const freedom = computeFinancialFreedomMetrics(vault, { now });
  const trend = computeSavingsRateTrend(vault, { months: 6, now });
  const activeSinkingTotal = (vault.sinkingFunds ?? [])
    .filter((f) => f.isActive)
    .reduce((sum, f) => sum + Math.max(0, f.currentAmountCents), 0);
  const realEntryCount = vault.entries.filter((e) => e.txKind !== 'adjustment').length;
  const totalCardDebt = vault.accounts
    .filter((a) => a.kind === 'liability' && a.isActive)
    .reduce((sum, a) => sum + Math.max(0, a.balanceCents), 0);

  const milestones: FinancialMilestone[] = [
    {
      id: 'emergency_3m',
      icon: 'shield',
      title: '3 個月安全防線',
      subtitle: '自由流動資金達 3 個月基本開支',
      unlocked: freedom.emergencyMonths >= 3,
      progressText: `${freedom.emergencyMonths} / 3 個月`,
    },
    {
      id: 'savings_streak',
      icon: 'flame',
      title: '儲蓄連勝習慣',
      subtitle: '連續 2 個或以上記帳週期錄得正儲蓄',
      unlocked: trend.positiveStreakCount >= 2,
      progressText: `連續 ${trend.positiveStreakCount} 期`,
    },
    {
      id: 'pay_yourself_first',
      icon: 'piggy',
      title: '先儲後洗實踐者',
      subtitle: '已為交稅／旅行／大額目標存入儲蓄罐',
      unlocked: activeSinkingTotal > 0,
      progressText: activeSinkingTotal > 0 ? '已啟動' : '未開始',
    },
    {
      id: 'card_control',
      icon: 'card',
      title: '零卡數輕鬆族',
      subtitle: '帳本信用卡總結欠為 $0（無滾存卡數）',
      unlocked: realEntryCount > 0 && totalCardDebt === 0,
      progressText: realEntryCount === 0 ? '待記首筆' : totalCardDebt === 0 ? '已清數' : '尚有結欠',
    },
    {
      id: 'steady_logger',
      icon: 'book',
      title: '穩健記帳達人',
      subtitle: '累積記錄 10 筆或以上真實收支分錄',
      unlocked: realEntryCount >= 10,
      progressText: `${Math.min(10, realEntryCount)} / 10 筆`,
    },
  ];

  const unlockedCount = milestones.filter((m) => m.unlocked).length;

  return {
    year,
    totalIncomeCents,
    totalExpenseCents,
    netSavingsCents,
    savingsRatePct,
    activeEntryCount,
    topMerchant,
    mostFrugalMonth,
    unlockedCount,
    totalMilestones: milestones.length,
    milestones,
  };
}

/** 產出可一鍵複製的純文字年度理財成績表（支援隱私遮蔽） */
export function formatAnnualSummaryText(
  report: AnnualHighlightsReport,
  hideAmounts = false,
): string {
  const money = (cents: number) => (hideAmounts ? 'HK$••••' : formatHkd(cents));
  const lines = [
    `智帳通 LedgerFlow — ${report.year} 年度理財成績表`,
    `• 全年總收入：${money(report.totalIncomeCents)}`,
    `• 全年總支出：${money(report.totalExpenseCents)}`,
    `• 全年淨儲蓄：${money(report.netSavingsCents)}${
      report.savingsRatePct !== null ? `（儲蓄率 ${report.savingsRatePct}%）` : ''
    }`,
  ];
  if (report.topMerchant) {
    lines.push(
      `• 最常幫襯商戶：${report.topMerchant.name}（${report.topMerchant.count} 次 · ${money(report.topMerchant.totalCents)}）`,
    );
  }
  if (report.mostFrugalMonth) {
    lines.push(
      `• 最慳錢月份：${report.mostFrugalMonth.monthLabel}（支出 ${money(report.mostFrugalMonth.expenseCents)}）`,
    );
  }
  lines.push(`• 正向理財勳章：已解鎖 ${report.unlockedCount} / ${report.totalMilestones} 枚`);
  return lines.join('\n');
}
