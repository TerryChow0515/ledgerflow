import { getHkDateKey, type JournalEntryDto } from '@ledgerflow/shared';
import {
  loadVault,
  recomputeReservedFundFromSinkingFunds,
  runVaultTransaction,
  saveVault,
  type StoredSinkingFund,
} from './local-engine/vault-store';

export interface PaydaySplitPreset {
  id: string;
  label: string;
  subtitle: string;
  needsPct: number;
  wantsPct: number;
  savingsPct: number;
}

export const PAYDAY_SPLIT_PRESETS: PaydaySplitPreset[] = [
  { id: '50_30_20', label: '50 / 30 / 20', subtitle: '經典平衡', needsPct: 50, wantsPct: 30, savingsPct: 20 },
  { id: '60_20_20', label: '60 / 20 / 20', subtitle: '穩健家庭', needsPct: 60, wantsPct: 20, savingsPct: 20 },
  { id: '40_30_30', label: '40 / 30 / 30', subtitle: '進取儲蓄', needsPct: 40, wantsPct: 30, savingsPct: 30 },
  { id: '50_20_30', label: '50 / 20 / 30', subtitle: 'FIRE 加速', needsPct: 50, wantsPct: 20, savingsPct: 30 },
];

export interface FundDepositAllocation {
  fundId: string;
  fundName: string;
  fundIcon: string;
  amountCents: number;
  currentBeforeCents: number;
  targetCents: number;
}

export interface PaydaySplitPlan {
  incomeCents: number;
  preset: PaydaySplitPreset;
  needsCents: number;
  wantsCents: number;
  savingsCents: number;
  suggestedMonthlyBudgetCents: number;
  fundAllocations: FundDepositAllocation[];
  unallocatedSavingsCents: number;
}

/**
 * 純整數港仙計算「出糧先儲後洗分帳方案」：
 * 保證 needsCents + wantsCents + savingsCents === incomeCents，零浮點誤差。
 */
export function computePaydaySplitPlan(
  incomeCents: number,
  preset: PaydaySplitPreset,
  activeFunds: StoredSinkingFund[],
): PaydaySplitPlan {
  const safeIncome = Math.max(0, Math.round(incomeCents));
  const savingsCents = Math.round((safeIncome * preset.savingsPct) / 100);
  const needsCents = Math.round((safeIncome * preset.needsPct) / 100);
  const wantsCents = Math.max(0, safeIncome - needsCents - savingsCents);
  const suggestedMonthlyBudgetCents = needsCents + wantsCents;

  const eligible = activeFunds.filter((f) => f.isActive);
  if (eligible.length === 0 || savingsCents <= 0) {
    return {
      incomeCents: safeIncome,
      preset,
      needsCents,
      wantsCents,
      savingsCents,
      suggestedMonthlyBudgetCents,
      fundAllocations: [],
      unallocatedSavingsCents: savingsCents,
    };
  }

  // 優先按尚欠目標金額比例分配；若全部已達標則平均分配
  const gaps = eligible.map((f) => Math.max(0, f.targetAmountCents - f.currentAmountCents));
  const totalGap = gaps.reduce((s, g) => s + g, 0);
  const fundAllocations: FundDepositAllocation[] = [];
  let assigned = 0;

  for (let i = 0; i < eligible.length; i++) {
    const f = eligible[i]!;
    const share =
      i === eligible.length - 1
        ? savingsCents - assigned
        : totalGap > 0
          ? Math.floor((savingsCents * gaps[i]!) / totalGap)
          : Math.floor(savingsCents / eligible.length);
    if (share > 0) {
      assigned += share;
      fundAllocations.push({
        fundId: f.id,
        fundName: f.name,
        fundIcon: f.icon,
        amountCents: share,
        currentBeforeCents: f.currentAmountCents,
        targetCents: f.targetAmountCents,
      });
    }
  }

  // 若最後一個 fund 的 gap 為 0 導致尾差未分配，補回第一個分配項目
  const remainder = savingsCents - assigned;
  if (remainder > 0 && fundAllocations.length > 0) {
    fundAllocations[0]!.amountCents += remainder;
    assigned += remainder;
  }

  return {
    incomeCents: safeIncome,
    preset,
    needsCents,
    wantsCents,
    savingsCents,
    suggestedMonthlyBudgetCents,
    fundAllocations,
    unallocatedSavingsCents: Math.max(0, savingsCents - assigned),
  };
}

/**
 * 原子執行出糧分帳：將儲蓄金額存入對應目標儲蓄罐（附流水紀錄），並可選擇同步更新本月預算上限。
 */
export async function applyPaydaySplitToVault(
  plan: PaydaySplitPlan,
  options?: { updateMonthlyBudget?: boolean },
): Promise<{ depositedTotalCents: number; updatedFundCount: number; updatedBudget: boolean }> {
  let depositedTotalCents = 0;
  let updatedFundCount = 0;
  let updatedBudget = false;

  await runVaultTransaction(async () => {
    const vault = await loadVault();
    const nowIso = new Date().toISOString();

    for (const alloc of plan.fundAllocations) {
      if (alloc.amountCents <= 0) continue;
      const fund = vault.sinkingFunds.find((f) => f.id === alloc.fundId && f.isActive);
      if (!fund) continue;
      fund.currentAmountCents += alloc.amountCents;
      fund.updatedAt = nowIso;
      vault.sinkingFundEvents.unshift({
        id: `sfe_payday_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        fundId: fund.id,
        eventType: 'contribution',
        amountCents: alloc.amountCents,
        note: `出糧自動分帳（${plan.preset.label}）`,
        createdAt: nowIso,
      });
      depositedTotalCents += alloc.amountCents;
      updatedFundCount += 1;
    }

    if (updatedFundCount > 0) {
      recomputeReservedFundFromSinkingFunds(vault);
    }

    if (options?.updateMonthlyBudget && plan.savingsCents > 0) {
      vault.budgetSettings.monthlySavingsGoalCents = plan.savingsCents;
      vault.budgetSettings.updatedAt = nowIso;
      updatedBudget = true;
    }

    await saveVault(vault);
  });

  return { depositedTotalCents, updatedFundCount, updatedBudget };
}

/**
 * v6.0 防棄坑：溫和偵測是否連續 3 日或以上未記帳，用於顯示「30 秒無痛補齊」卡（零紅字、零負罪感）。
 */
export function detectGentleCatchUp(
  entries: JournalEntryDto[],
  now: Date = new Date(),
  minDaysGap = 3,
): { needed: boolean; daysSinceLastEntry: number; lastDateKey: string | null } {
  if (entries.length === 0) {
    return { needed: false, daysSinceLastEntry: 0, lastDateKey: null };
  }
  let latestMs = 0;
  let lastDateKey: string | null = null;
  for (const e of entries) {
    const ms = Date.parse(e.occurredAt);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      lastDateKey = getHkDateKey(e.occurredAt);
    }
  }
  if (!latestMs || !lastDateKey) {
    return { needed: false, daysSinceLastEntry: 0, lastDateKey: null };
  }
  const todayKey = getHkDateKey(now.toISOString());
  const diffDays = Math.floor(
    (Date.parse(`${todayKey}T00:00:00Z`) - Date.parse(`${lastDateKey}T00:00:00Z`)) / 86_400_000,
  );
  return {
    needed: diffDays >= minDaysGap,
    daysSinceLastEntry: Math.max(0, diffDays),
    lastDateKey,
  };
}

/**
 * v6.0 香港八達通 AAVS 抓大放小識別：辨識月結單中的八達通自動增值條目，
 * 讓用戶可直接包乾計入「交通」，毋須逐程手動補記每程 $6.20 巴士。
 */
export function isOctopusAavsMerchant(rawMerchant: string): boolean {
  return /\boctopus\b.*(?:aavs|auto\s*add|top[\s-]*up|reload|cards)|八達通.*(?:自動增值|增值|aavs)/i.test(
    rawMerchant,
  );
}
