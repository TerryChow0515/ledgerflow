import {
  getHkBillingCycleByOffset,
  isIncreaseOverPercent,
  normalizeMerchantName,
} from '@ledgerflow/shared';
import { toEpochMs, type LedgerVaultData } from './local-engine/vault-store';

export interface DuplicateChargeAlert {
  id: string;
  merchantName: string;
  amountCents: number;
  count: number;
  gapHours: number;
  latestOccurredAt: string;
  entryIds: string[];
}

export interface CategorySpikeAlert {
  expenseAccountId: string;
  expenseAccountName: string;
  currentCents: number;
  baselineAvgCents: number;
  increasePct: number;
  comparedCycles: number;
}

export interface LargeExpenseOutlier {
  entryId: string;
  merchantName: string;
  amountCents: number;
  medianCents: number;
  multiple: number;
  occurredAt: string;
}

export interface SpendingAnomalyReport {
  duplicates: DuplicateChargeAlert[];
  categorySpikes: CategorySpikeAlert[];
  largeOutliers: LargeExpenseOutlier[];
  totalAlerts: number;
}

const DUPLICATE_WINDOW_MS = 48 * 60 * 60 * 1000;
const DUPLICATE_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_SPIKE_CATEGORY_CENTS = 50_000; // HK$500 以上才提示分類飆升，避免小額雜費誤報
const MIN_OUTLIER_CENTS = 100_000; // HK$1,000 以上且 >= 中位數 3 倍才提示單筆異動

function inRange(iso: string, startIso: string, endExclusiveIso: string): boolean {
  const t = toEpochMs(iso);
  return t >= toEpochMs(startIso) && t < toEpochMs(endExclusiveIso);
}

/**
 * 純本機異常消費與重複扣款偵測雷達（100% 整數港仙與 BigInt 精確比例）：
 * 1) 48 小時內同商戶同金額重複扣款；
 * 2) 本週期分類開支較過往最多 3 期均值飆升超過 50%；
 * 3) 本週期單筆大額異常（>= HK$1,000 且達本週期消費中位數 3 倍以上）。
 */
export function detectSpendingAnomalies(
  vault: LedgerVaultData,
  cycleOffset = 0,
  now: Date = new Date(),
): SpendingAnomalyReport {
  const nowMs = now.getTime();
  const lookbackStartMs = nowMs - DUPLICATE_LOOKBACK_MS;

  // 1. 重複扣款偵測（近 30 日所有支出，48 小時內同正規化商戶 + 同金額）
  const recentExpenses = vault.entries
    .filter((e) => e.txKind === 'expense' && toEpochMs(e.occurredAt) >= lookbackStartMs)
    .sort((a, b) => toEpochMs(a.occurredAt) - toEpochMs(b.occurredAt));

  const byKey = new Map<string, typeof recentExpenses>();
  for (const e of recentExpenses) {
    const norm = normalizeMerchantName(e.merchantName);
    if (!norm) continue;
    const key = `${norm}|${e.amountCents}`;
    const arr = byKey.get(key) ?? [];
    arr.push(e);
    byKey.set(key, arr);
  }

  const duplicates: DuplicateChargeAlert[] = [];
  for (const [key, list] of byKey.entries()) {
    if (list.length < 2) continue;
    let cluster: typeof list = [list[0]!];
    for (let i = 1; i < list.length; i++) {
      const prev = cluster[cluster.length - 1]!;
      const cur = list[i]!;
      if (toEpochMs(cur.occurredAt) - toEpochMs(prev.occurredAt) <= DUPLICATE_WINDOW_MS) {
        cluster.push(cur);
      } else {
        if (cluster.length >= 2) {
          const firstMs = toEpochMs(cluster[0]!.occurredAt);
          const lastMs = toEpochMs(cluster[cluster.length - 1]!.occurredAt);
          duplicates.push({
            id: `dup_${key}_${firstMs}`,
            merchantName: cluster[cluster.length - 1]!.merchantName,
            amountCents: cluster[0]!.amountCents,
            count: cluster.length,
            gapHours: Number(((lastMs - firstMs) / 3_600_000).toFixed(1)),
            latestOccurredAt: cluster[cluster.length - 1]!.occurredAt,
            entryIds: cluster.map((x) => x.id),
          });
        }
        cluster = [cur];
      }
    }
    if (cluster.length >= 2) {
      const firstMs = toEpochMs(cluster[0]!.occurredAt);
      const lastMs = toEpochMs(cluster[cluster.length - 1]!.occurredAt);
      duplicates.push({
        id: `dup_${key}_${firstMs}`,
        merchantName: cluster[cluster.length - 1]!.merchantName,
        amountCents: cluster[0]!.amountCents,
        count: cluster.length,
        gapHours: Number(((lastMs - firstMs) / 3_600_000).toFixed(1)),
        latestOccurredAt: cluster[cluster.length - 1]!.occurredAt,
        entryIds: cluster.map((x) => x.id),
      });
    }
  }
  duplicates.sort((a, b) => toEpochMs(b.latestOccurredAt) - toEpochMs(a.latestOccurredAt));

  // 2. 分類開支異常飆升（對比前 1..3 個有開支之週期均值）
  const payday = vault.budgetSettings.paydayOfMonth;
  const curCycle = getHkBillingCycleByOffset(payday, cycleOffset, now);
  const prevCycles = [
    getHkBillingCycleByOffset(payday, cycleOffset - 1, now),
    getHkBillingCycleByOffset(payday, cycleOffset - 2, now),
    getHkBillingCycleByOffset(payday, cycleOffset - 3, now),
  ];

  const sumByCategory = (startIso: string, endExclusiveIso: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (const e of vault.entries) {
      if (e.excludeFromBudget) continue;
      if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
      if (!inRange(e.occurredAt, startIso, endExclusiveIso)) continue;
      for (const l of e.lines) {
        if (l.accountKind !== 'expense') continue;
        map.set(l.accountId, (map.get(l.accountId) ?? 0) + l.deltaCents);
      }
    }
    return map;
  };

  const curCatMap = sumByCategory(curCycle.startIso, curCycle.endExclusiveIso);
  const prevCatMaps = prevCycles
    .map((c) => sumByCategory(c.startIso, c.endExclusiveIso))
    .filter((m) => Array.from(m.values()).some((v) => v > 0));

  const accNameById = new Map(vault.accounts.map((a) => [a.id, a.name]));
  const categorySpikes: CategorySpikeAlert[] = [];

  if (prevCatMaps.length > 0) {
    for (const [catId, curCents] of curCatMap.entries()) {
      if (curCents < MIN_SPIKE_CATEGORY_CENTS) continue;
      const prevVals = prevCatMaps.map((m) => Math.max(0, m.get(catId) ?? 0));
      const nonZeroCycles = prevVals.filter((v) => v > 0);
      if (nonZeroCycles.length === 0) continue;
      const avgCents = Math.round(
        prevVals.reduce((s, v) => s + v, 0) / prevCatMaps.length,
      );
      if (avgCents <= 0) continue;
      if (isIncreaseOverPercent(curCents, avgCents, 50)) {
        const increasePct = Math.round(((curCents - avgCents) / avgCents) * 100);
        categorySpikes.push({
          expenseAccountId: catId,
          expenseAccountName: accNameById.get(catId) ?? '支出分類',
          currentCents: curCents,
          baselineAvgCents: avgCents,
          increasePct,
          comparedCycles: prevCatMaps.length,
        });
      }
    }
  }
  categorySpikes.sort((a, b) => b.increasePct - a.increasePct);

  // 3. 單筆大額異常（本週期非排除支出 >= 6 筆，單筆 >= HK$1,000 且 >= 中位數 3 倍）
  const curExpenses = vault.entries.filter(
    (e) =>
      e.txKind === 'expense' &&
      !e.excludeFromBudget &&
      inRange(e.occurredAt, curCycle.startIso, curCycle.endExclusiveIso),
  );
  const largeOutliers: LargeExpenseOutlier[] = [];
  if (curExpenses.length >= 6) {
    const sortedAmts = curExpenses.map((e) => e.amountCents).sort((a, b) => a - b);
    const mid = Math.floor(sortedAmts.length / 2);
    const medianCents =
      sortedAmts.length % 2 === 1
        ? sortedAmts[mid]!
        : Math.round((sortedAmts[mid - 1]! + sortedAmts[mid]!) / 2);
    if (medianCents > 0) {
      for (const e of curExpenses) {
        if (e.amountCents >= MIN_OUTLIER_CENTS && e.amountCents >= medianCents * 3) {
          largeOutliers.push({
            entryId: e.id,
            merchantName: e.merchantName,
            amountCents: e.amountCents,
            medianCents,
            multiple: Number((e.amountCents / medianCents).toFixed(1)),
            occurredAt: e.occurredAt,
          });
        }
      }
    }
  }
  largeOutliers.sort((a, b) => b.amountCents - a.amountCents);

  const topDups = duplicates.slice(0, 5);
  const topSpikes = categorySpikes.slice(0, 4);
  const topOutliers = largeOutliers.slice(0, 3);

  return {
    duplicates: topDups,
    categorySpikes: topSpikes,
    largeOutliers: topOutliers,
    totalAlerts: topDups.length + topSpikes.length + topOutliers.length,
  };
}
