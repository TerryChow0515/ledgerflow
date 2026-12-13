import {
  getHkBillingCycle,
  type AccountDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import {
  toEpochMs,
  type CreditCardRewardConfig,
  type LedgerVaultData,
} from './local-engine/vault-store';

export interface HkCardPreset {
  id: string;
  label: string;
  matchTokens: string[];
  baseRateBps: number; // 100 = 1.00%
  /** 以中文支出分類關鍵字配對（建立設定時自動對應帳本內的 expenseAccountId） */
  categoryKeywordRatesBps: Array<{ keywords: string[]; rateBps: number }>;
  monthlyRewardCapCents: number | null;
  note: string;
}

/** 香港熱門信用卡回贈預設範本（2026 常見回贈架構，用戶可隨時微調） */
export const HK_CARD_REWARD_PRESETS: HkCardPreset[] = [
  {
    id: 'hsbc_red',
    label: 'HSBC Red 信用卡',
    matchTokens: ['hsbc red', 'red card', 'red卡', 'red 信用卡'],
    baseRateBps: 100, // 1%
    categoryKeywordRatesBps: [
      { keywords: ['娛樂', '購物', '網購'], rateBps: 400 }, // 4%
      { keywords: ['日常', '超市', '雜費'], rateBps: 200 }, // 2%
    ],
    monthlyRewardCapCents: 40_000, // 每月 HK$400 上限（首 HK$10,000 網購 4%）
    note: '網購／購物 4%、本地超市 2%、其他 1%',
  },
  {
    id: 'mox_credit',
    label: 'Mox Credit',
    matchTokens: ['mox'],
    baseRateBps: 100, // 1%
    categoryKeywordRatesBps: [
      { keywords: ['日常', '超市', '雜費'], rateBps: 300 }, // 3% 超市 CashBack
      { keywords: ['餐飲', '飲食', '外出'], rateBps: 200 }, // 2%
    ],
    monthlyRewardCapCents: 15_000, // HK$150 額外上限參考
    note: '超市 3%、餐飲 2%、基本 1% 無限額參考',
  },
  {
    id: 'hangseng_mmpower',
    label: '恒生 MMPOWER',
    matchTokens: ['mmpower', '恒生', '恆生'],
    baseRateBps: 40, // 0.4%
    categoryKeywordRatesBps: [
      { keywords: ['娛樂', '購物', '網購'], rateBps: 500 }, // 5%
      { keywords: ['餐飲', '飲食', '外出'], rateBps: 500 }, // 5% 自選類別
    ],
    monthlyRewardCapCents: 50_000, // 每月上限 HK$500 +FUN Dollars
    note: '網購／自選餐飲 5%（上限 HK$500／月）',
  },
  {
    id: 'citi_cashback',
    label: 'Citi Cash Back',
    matchTokens: ['citi', '花旗'],
    baseRateBps: 100, // 1%
    categoryKeywordRatesBps: [
      { keywords: ['餐飲', '飲食', '外出'], rateBps: 200 }, // 2% 本地食肆
      { keywords: ['旅遊', '酒店'], rateBps: 200 }, // 2%
    ],
    monthlyRewardCapCents: null, // 無上限
    note: '本地食肆／酒店 2%、基本 1%（無回贈上限）',
  },
  {
    id: 'sc_smart',
    label: '渣打 Smart 卡',
    matchTokens: ['smart', '渣打', 'sc '],
    baseRateBps: 56, // 0.56%
    categoryKeywordRatesBps: [
      { keywords: ['日常', '超市', '雜費'], rateBps: 500 }, // 5% 特約商戶（百佳/759/屈臣氏等）
      { keywords: ['固定', '訂閱', '娛樂'], rateBps: 500 }, // 5% Netflix/Disney+
    ],
    monthlyRewardCapCents: 25_000, // 參考月均上限
    note: '百佳／屈臣氏／串流特約商戶 5%、基本 0.56%',
  },
  {
    id: 'boc_cheers',
    label: '中銀 Cheers / Chill',
    matchTokens: ['boc', '中銀', 'cheers', 'chill'],
    baseRateBps: 40, // 0.4%
    categoryKeywordRatesBps: [
      { keywords: ['餐飲', '飲食', '外出'], rateBps: 400 }, // 4%
      { keywords: ['娛樂', '購物'], rateBps: 500 }, // 5%
    ],
    monthlyRewardCapCents: 30_000, // HK$300 參考上限
    note: '餐飲 4%／指定商戶 5%',
  },
  {
    id: 'hsbc_everymile',
    label: 'HSBC EveryMile',
    matchTokens: ['everymile', 'every mile'],
    baseRateBps: 100, // $5/里 ≈ 1%
    categoryKeywordRatesBps: [
      { keywords: ['交通', '出行'], rateBps: 250 }, // $2/里 ≈ 2.5%
      { keywords: ['餐飲', '飲食', '咖啡'], rateBps: 250 },
    ],
    monthlyRewardCapCents: null,
    note: '日常交通／咖啡食肆 $2/里（約 2.5%）、其他 1%',
  },
];

export function formatBpsAsPercent(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2).replace(/0$/, '')}%`;
}

/** 根據預設範本與帳本現有支出分類，建立可直接儲存的 CreditCardRewardConfig */
export function buildRewardConfigFromPreset(
  preset: HkCardPreset,
  expenseAccounts: AccountDto[],
): CreditCardRewardConfig {
  const categoryRatesBps: Record<string, number> = {};
  for (const cat of expenseAccounts) {
    if (cat.kind !== 'expense') continue;
    for (const rule of preset.categoryKeywordRatesBps) {
      if (rule.keywords.some((kw) => cat.name.includes(kw))) {
        categoryRatesBps[cat.id] = Math.max(categoryRatesBps[cat.id] ?? 0, rule.rateBps);
      }
    }
  }
  return {
    presetId: preset.id,
    baseRateBps: preset.baseRateBps,
    categoryRatesBps,
    monthlyRewardCapCents: preset.monthlyRewardCapCents,
    note: preset.note,
  };
}

/** 若用戶尚未為信用卡手動設定回贈規則，依卡名自動推測對應香港信用卡範本（僅用於即時建議，不覆寫用戶設定） */
export function resolveEffectiveCardRewardConfig(
  account: AccountDto,
  savedRules: Record<string, CreditCardRewardConfig> | undefined,
  expenseAccounts: AccountDto[],
): { config: CreditCardRewardConfig; isAutoGuessed: boolean } | null {
  const explicit = savedRules?.[account.id];
  if (explicit) return { config: explicit, isAutoGuessed: false };

  const lower = account.name.toLowerCase();
  const matched = HK_CARD_REWARD_PRESETS.find((p) =>
    p.matchTokens.some((tok) => lower.includes(tok)),
  );
  if (!matched) return null;
  return {
    config: buildRewardConfigFromPreset(matched, expenseAccounts),
    isAutoGuessed: true,
  };
}

export interface CardMonthlyRewardSummary {
  accountId: string;
  accountName: string;
  icon: string;
  config: CreditCardRewardConfig;
  isAutoGuessed: boolean;
  cycleSpendCents: number;
  rawEarnedCents: number;
  cappedEarnedCents: number;
  monthlyCapCents: number | null;
  capRemainingCents: number | null;
  capProgressPercent: number | null;
  isCapReached: boolean;
}

function getRateBpsForExpenseCategory(
  config: CreditCardRewardConfig,
  expenseAccountId: string | null | undefined,
): number {
  if (expenseAccountId && config.categoryRatesBps[expenseAccountId] !== undefined) {
    return config.categoryRatesBps[expenseAccountId]!;
  }
  return config.baseRateBps;
}

function computeEntryCardRewardCents(
  entry: JournalEntryDto,
  config: CreditCardRewardConfig,
): number {
  const expLines = entry.lines.filter((l) => l.accountKind === 'expense');
  if (expLines.length === 0) {
    const rate = config.baseRateBps;
    const raw = Math.round((entry.amountCents * rate) / 10_000);
    return entry.txKind === 'refund' ? -raw : raw;
  }
  let total = 0;
  for (const line of expLines) {
    const rate = getRateBpsForExpenseCategory(config, line.accountId);
    // expense line deltaCents > 0, refund line deltaCents < 0
    total += Math.round((line.deltaCents * rate) / 10_000);
  }
  return total;
}

/**
 * 計算本出糧週期內所有活躍信用卡的已賺回贈與上限進度（純整數分計算）。
 */
export function calculateCardMonthlyRewards(
  vault: LedgerVaultData,
  now = new Date(),
): CardMonthlyRewardSummary[] {
  const cycle = getHkBillingCycle(vault.budgetSettings.paydayOfMonth, now);
  const startMs = toEpochMs(cycle.startIso);
  const endMs = toEpochMs(cycle.endExclusiveIso);

  const cards = vault.accounts
    .filter((a) => a.kind === 'liability' && a.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const expenseAccounts = vault.accounts.filter((a) => a.kind === 'expense');

  const results: CardMonthlyRewardSummary[] = [];

  for (const card of cards) {
    const resolved = resolveEffectiveCardRewardConfig(card, vault.cardRewardRules, expenseAccounts);
    if (!resolved) continue;

    let cycleSpendCents = 0;
    let rawEarnedCents = 0;

    for (const entry of vault.entries) {
      if (entry.txKind !== 'expense' && entry.txKind !== 'refund') continue;
      const ms = toEpochMs(entry.occurredAt);
      if (ms < startMs || ms >= endMs) continue;
      const usesCard = entry.lines.some((l) => l.accountId === card.id);
      if (!usesCard) continue;

      if (entry.txKind === 'expense') cycleSpendCents += entry.amountCents;
      else cycleSpendCents -= entry.amountCents;
      rawEarnedCents += computeEntryCardRewardCents(entry, resolved.config);
    }

    const safeRaw = Math.max(0, rawEarnedCents);
    const cap = resolved.config.monthlyRewardCapCents ?? null;
    const cappedEarnedCents = cap !== null ? Math.min(safeRaw, cap) : safeRaw;
    const capRemainingCents = cap !== null ? Math.max(0, cap - cappedEarnedCents) : null;
    const capProgressPercent =
      cap !== null && cap > 0 ? Math.min(100, Math.round((cappedEarnedCents / cap) * 100)) : null;

    results.push({
      accountId: card.id,
      accountName: card.name,
      icon: card.icon || '💳',
      config: resolved.config,
      isAutoGuessed: resolved.isAutoGuessed,
      cycleSpendCents: Math.max(0, cycleSpendCents),
      rawEarnedCents: safeRaw,
      cappedEarnedCents,
      monthlyCapCents: cap,
      capRemainingCents,
      capProgressPercent,
      isCapReached: cap !== null && cappedEarnedCents >= cap,
    });
  }

  return results;
}

export interface CardRecommendation {
  accountId: string;
  accountName: string;
  icon: string;
  rateBps: number;
  estimatedRewardCents: number;
  capRemainingCents: number | null;
  cappedWarning: boolean;
}

/**
 * 記帳即時推薦最高回贈信用卡：
 * 自動考量每張卡的分類回贈率＋本月剩餘回贈上限，確保若高回贈卡已爆額度會智能轉推次佳卡！
 */
export function recommendBestCardForExpense(
  vault: LedgerVaultData,
  params: { expenseAccountId?: string | null; amountCents: number },
  now = new Date(),
): CardRecommendation[] {
  if (params.amountCents <= 0) return [];
  const summaries = calculateCardMonthlyRewards(vault, now);
  if (summaries.length === 0) return [];

  const recs: CardRecommendation[] = summaries.map((s) => {
    const rateBps = getRateBpsForExpenseCategory(s.config, params.expenseAccountId);
    const idealReward = Math.round((params.amountCents * rateBps) / 10_000);
    const actualReward =
      s.capRemainingCents !== null ? Math.min(idealReward, s.capRemainingCents) : idealReward;
    return {
      accountId: s.accountId,
      accountName: s.accountName,
      icon: s.icon,
      rateBps,
      estimatedRewardCents: actualReward,
      capRemainingCents: s.capRemainingCents,
      cappedWarning: s.capRemainingCents !== null && idealReward > s.capRemainingCents,
    };
  });

  return recs
    .filter((r) => r.rateBps > 0)
    .sort((a, b) => {
      if (b.estimatedRewardCents !== a.estimatedRewardCents) {
        return b.estimatedRewardCents - a.estimatedRewardCents;
      }
      return b.rateBps - a.rateBps;
    });
}
