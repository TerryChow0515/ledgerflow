import {
  getHkBillingCycle,
  getHkDateParts,
  normalizeMerchantName,
  type JournalEntryDto,
  type RecurringRuleDto,
} from '@ledgerflow/shared';
import { computeInstallmentsPortfolioSummary } from './installment-plans';
import {
  isEntryEffectiveForBalance,
  toEpochMs,
  type InstallmentPlanRecord,
  type LedgerVaultData,
} from './local-engine/vault-store';

/**
 * 單一來源：依當前出糧週期內之已生效支出分錄，動態計算每條固定訂閱規則的 `isPaidThisMonth` 與帳戶名稱。
 * 供總覽（Dashboard）、14 日防透支雷達、設定頁訂閱雷達與離線 AI 共用，確保四處口徑 100% 一致。
 */
export function enrichRecurringRulesWithPaidStatus(
  vault: LedgerVaultData,
  now: Date = new Date(),
): RecurringRuleDto[] {
  const hk = getHkDateParts(now);
  const cycle = getHkBillingCycle(vault.budgetSettings.paydayOfMonth, now);
  const startMs = toEpochMs(cycle.startIso);
  const endMs = toEpochMs(cycle.endExclusiveIso);
  const accountsById = new Map(vault.accounts.map((a) => [a.id, a]));

  const cycleExpenses = vault.entries.filter((e) => {
    if (e.txKind !== 'expense') return false;
    if (!isEntryEffectiveForBalance(e, hk.dateKey)) return false;
    const ms = toEpochMs(e.occurredAt);
    return ms >= startMs && ms < endMs;
  });

  return vault.recurringRules.map((rule) => {
    const pattern = normalizeMerchantName(rule.merchantPattern || rule.title);
    const isPaidThisMonth =
      pattern.length > 0 &&
      cycleExpenses.some((e) => {
        const m = normalizeMerchantName(e.merchantName);
        return m.length > 0 && (m.includes(pattern) || pattern.includes(m));
      });
    return {
      ...rule,
      expenseAccountName: rule.expenseAccountId
        ? (accountsById.get(rule.expenseAccountId)?.name ?? null)
        : null,
      accountName: rule.accountId ? (accountsById.get(rule.accountId)?.name ?? null) : null,
      isPaidThisMonth,
    };
  });
}

export interface DiscoveredSubscriptionCandidate {
  merchantName: string;
  normalizedKey: string;
  estimatedMonthlyCents: number;
  annualizedCents: number;
  typicalDayOfMonth: number;
  monthsObserved: number;
  expenseAccountId: string | null;
  accountId: string | null;
}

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

const KNOWN_SUBSCRIPTION_RE =
  /netflix|spotify|icloud|apple\.com\/bill|youtube|disney\+|chatgpt|openai|claude|cursor|adobe|microsoft\s*365|google\s*one|dropbox|github|patreon|csl|smartone|3hk|cmhk|hkbn|netvigator|pccw|now\s*tv|pure\s*fitness|24\/7\s*fitness|anytime\s*fitness|physical|舒適堡|gym|寬頻|電訊|月費|會費|管理費|保險/i;

/**
 * v6.3: 自動掃描帳本流水，找出「連續 ≥2 個不同月份出現且金額穩定（±12% 內）」
 * 但尚未登記於 recurringRules 的疑似隱藏固定訂閱，讓用戶一鍵納入雷達追蹤。
 */
export function detectUndiscoveredSubscriptions(
  entries: JournalEntryDto[],
  existingRules: RecurringRuleDto[],
): DiscoveredSubscriptionCandidate[] {
  const trackedTokens = existingRules
    .filter((r) => r.isActive)
    .flatMap((r) => [r.title, r.merchantPattern ?? ''])
    .map((s) => normalizeMerchantName(s).toLowerCase())
    .filter((s) => s.length >= 2);

  const byMerchant = new Map<
    string,
    {
      displayName: string;
      months: Set<string>;
      amounts: number[];
      days: number[];
      expenseAccountId: string | null;
      accountId: string | null;
    }
  >();

  for (const e of entries) {
    if (e.txKind !== 'expense' || e.excludeFromBudget || e.amountCents <= 0) continue;
    const rawName = e.merchantName.trim();
    if (!rawName || rawName === '快速記帳' || rawName === '待分類') continue;
    const key = normalizeMerchantName(rawName).toLowerCase();
    if (key.length < 2) continue;

    // 已被現有固定規則追蹤的商戶跳過
    if (trackedTokens.some((tok) => key.includes(tok) || tok.includes(key))) continue;

    const hk = getHkDateParts(new Date(e.occurredAt));
    const ym = `${hk.year}-${String(hk.month).padStart(2, '0')}`;
    const bucket = byMerchant.get(key) ?? {
      displayName: rawName,
      months: new Set<string>(),
      amounts: [],
      days: [],
      expenseAccountId: e.lines.find((l) => l.accountKind === 'expense')?.accountId ?? null,
      accountId:
        e.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability')
          ?.accountId ?? null,
    };
    bucket.months.add(ym);
    bucket.amounts.push(e.amountCents);
    bucket.days.push(hk.day);
    byMerchant.set(key, bucket);
  }

  const results: DiscoveredSubscriptionCandidate[] = [];

  for (const [key, b] of byMerchant.entries()) {
    const monthsObserved = b.months.size;
    // 需要至少 2 個不同月份出現，且不能是高頻日常餐飲（平均每月不超過 1.5 次）
    if (monthsObserved < 2) continue;
    if (b.amounts.length > monthsObserved * 1.5 && !KNOWN_SUBSCRIPTION_RE.test(b.displayName)) {
      continue;
    }

    const sortedAmounts = [...b.amounts].sort((a, b2) => a - b2);
    const medianCents = sortedAmounts[Math.floor(sortedAmounts.length / 2)]!;
    const minCents = sortedAmounts[0]!;
    const maxCents = sortedAmounts[sortedAmounts.length - 1]!;

    // 金額穩定性檢查（最大與最小相差 <= 12% 或屬已知訂閱商戶）
    const isStableAmount =
      medianCents > 0 && (maxCents - minCents) * 100 <= medianCents * 12;
    if (!isStableAmount && !KNOWN_SUBSCRIPTION_RE.test(b.displayName)) continue;

    const sortedDays = [...b.days].sort((a, b2) => a - b2);
    const typicalDayOfMonth = Math.max(
      1,
      Math.min(31, sortedDays[Math.floor(sortedDays.length / 2)] ?? 15),
    );

    results.push({
      merchantName: b.displayName,
      normalizedKey: key,
      estimatedMonthlyCents: medianCents,
      annualizedCents: medianCents * 12,
      typicalDayOfMonth,
      monthsObserved,
      expenseAccountId: b.expenseAccountId,
      accountId: b.accountId,
    });
  }

  return results
    .sort((a, b) => b.annualizedCents - a.annualizedCents)
    .slice(0, 6);
}
