import { getHkDateKey, normalizeMerchantName, type JournalEntryDto } from '@ledgerflow/shared';

export interface LatteFactorMerchant {
  merchantName: string;
  count: number;
  totalCents: number;
  avgCents: number;
}

export interface LatteFactorReport {
  maxSingleCents: number;
  minCount: number;
  totalSmallTicketCount: number;
  totalSmallTicketCents: number;
  dailyEquivalentCents: number;
  merchants: LatteFactorMerchant[];
}

/**
 * v7.3: 隱形小額「拿鐵因子」高頻支出偵測（100% 整數港仙）：
 * 掃描指定帳期內單筆 <= maxSingleCents（預設 HK$100）之日常支出，
 * 找出同商戶消費 >= minCount（預設 3 次）的高頻小額商戶。
 */
export function detectLatteFactor(
  entries: JournalEntryDto[],
  options: {
    cycleStartDate: string;
    cycleEndDate: string;
    maxSingleCents?: number;
    minCount?: number;
    elapsedDays?: number;
  },
): LatteFactorReport {
  const maxSingleCents = options.maxSingleCents ?? 10_000; // HK$100
  const minCount = options.minCount ?? 3;
  const elapsedDays = Math.max(1, Math.trunc(options.elapsedDays ?? 30));

  const groups = new Map<
    string,
    { displayName: string; count: number; totalCents: number }
  >();

  let totalSmallTicketCount = 0;
  let totalSmallTicketCents = 0;

  for (const e of entries) {
    if (e.txKind !== 'expense' || e.excludeFromBudget) continue;
    if (e.amountCents <= 0 || e.amountCents > maxSingleCents) continue;
    const dayKey = getHkDateKey(e.occurredAt);
    if (dayKey < options.cycleStartDate || dayKey > options.cycleEndDate) continue;

    totalSmallTicketCount += 1;
    totalSmallTicketCents += e.amountCents;

    const norm = normalizeMerchantName(e.merchantName);
    if (!norm) continue;
    const cur = groups.get(norm) ?? {
      displayName: e.merchantName.trim(),
      count: 0,
      totalCents: 0,
    };
    cur.count += 1;
    cur.totalCents += e.amountCents;
    groups.set(norm, cur);
  }

  const merchants: LatteFactorMerchant[] = Array.from(groups.values())
    .filter((g) => g.count >= minCount)
    .map((g) => ({
      merchantName: g.displayName,
      count: g.count,
      totalCents: g.totalCents,
      avgCents: Math.round(g.totalCents / g.count),
    }))
    .sort((a, b) => b.totalCents - a.totalCents || b.count - a.count)
    .slice(0, 5);

  const highFreqTotalCents = merchants.reduce((sum, m) => sum + m.totalCents, 0);
  const dailyEquivalentCents = Math.round(highFreqTotalCents / elapsedDays);

  return {
    maxSingleCents,
    minCount,
    totalSmallTicketCount,
    totalSmallTicketCents,
    dailyEquivalentCents,
    merchants,
  };
}
