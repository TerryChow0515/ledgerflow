import {
  floorDivInt,
  getHkBillingCycleByOffset,
  toSafeCents,
  type AnalyticsCategorySliceDto,
  type AnalyticsResponseDto,
  type AnalyticsTrendPointDto,
  type AnnualCategoryRankDto,
  type AnnualCyclePointDto,
  type AnnualSummaryResponseDto,
  type ForeignCurrencySummaryItemDto,
  type TagBreakdownDto,
  type TagForeignTotalDto,
} from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH } from '../../db/seed-data.js';
import type { DbClient } from '../db/types.js';
import { fetchEntriesWithLines } from './ledger.js';

const TREND_CYCLE_COUNT = 6;
const MIN_CYCLE_OFFSET = -24;

function formatShortCycleLabel(cycleKey: string): string {
  const parts = cycleKey.split('-');
  if (parts.length === 2) {
    return `${Number(parts[1])}月期`;
  }
  return cycleKey;
}

/**
 * 計算指定時間範圍（或全帳期）的標籤／專案跨分類消費統計（純整數 cents）。
 * 依 LOWER(et.tag) 大小寫不敏感分組，並保留字典序最小的顯示名稱。
 */
export async function computeTagBreakdownInRange(
  db: DbClient,
  startIso?: string,
  endExclusiveIso?: string,
): Promise<TagBreakdownDto[]> {
  const conditions = [
    `je.tx_kind IN ('expense', 'refund')`,
    `je.exclude_from_budget = FALSE`,
  ];
  const params: unknown[] = [];

  if (startIso) {
    params.push(startIso);
    conditions.push(`je.occurred_at >= $${params.length}`);
  }
  if (endExclusiveIso) {
    params.push(endExclusiveIso);
    conditions.push(`je.occurred_at < $${params.length}`);
  }

  const res = await db.query<{
    tag_key: string;
    display_tag: string;
    original_currency: string;
    tx_kind: 'expense' | 'refund';
    hkd_cents: string | null;
    original_cents: string | null;
    tx_count: string;
  }>(
    `SELECT LOWER(et.tag) AS tag_key,
            MIN(et.tag) AS display_tag,
            je.original_currency,
            je.tx_kind,
            COALESCE(SUM(je.amount_cents), 0) AS hkd_cents,
            COALESCE(SUM(COALESCE(je.original_amount_cents, 0)), 0) AS original_cents,
            COUNT(DISTINCT je.id)::text AS tx_count
     FROM entry_tags et
     JOIN journal_entries je ON je.id = et.entry_id
     WHERE ${conditions.join(' AND ')}
     GROUP BY LOWER(et.tag), je.original_currency, je.tx_kind`,
    params,
  );

  const tagMap = new Map<
    string,
    {
      tag: string;
      expenseCents: number;
      refundCents: number;
      txCount: number;
      foreignMap: Map<string, { expenseOriginalCents: number; refundOriginalCents: number }>;
    }
  >();

  for (const row of res.rows) {
    let acc = tagMap.get(row.tag_key);
    if (!acc) {
      acc = {
        tag: row.display_tag,
        expenseCents: 0,
        refundCents: 0,
        txCount: 0,
        foreignMap: new Map(),
      };
      tagMap.set(row.tag_key, acc);
    } else if (row.display_tag < acc.tag) {
      acc.tag = row.display_tag;
    }

    const hkdCents = toSafeCents(row.hkd_cents);
    const origCents = toSafeCents(row.original_cents);
    const count = Number(row.tx_count ?? 0);
    acc.txCount += count;

    if (row.tx_kind === 'expense') {
      acc.expenseCents += hkdCents;
    } else if (row.tx_kind === 'refund') {
      acc.refundCents += hkdCents;
    }

    if (row.original_currency !== 'HKD' && origCents > 0) {
      let fx = acc.foreignMap.get(row.original_currency);
      if (!fx) {
        fx = { expenseOriginalCents: 0, refundOriginalCents: 0 };
        acc.foreignMap.set(row.original_currency, fx);
      }
      if (row.tx_kind === 'expense') {
        fx.expenseOriginalCents += origCents;
      } else if (row.tx_kind === 'refund') {
        fx.refundOriginalCents += origCents;
      }
    }
  }

  const results: TagBreakdownDto[] = [];
  for (const item of tagMap.values()) {
    const foreignTotals: TagForeignTotalDto[] = [];
    for (const [currency, fx] of item.foreignMap.entries()) {
      foreignTotals.push({
        currency,
        expenseOriginalCents: fx.expenseOriginalCents,
        refundOriginalCents: fx.refundOriginalCents,
        netOriginalCents: fx.expenseOriginalCents - fx.refundOriginalCents,
      });
    }
    foreignTotals.sort(
      (a, b) =>
        Math.abs(b.netOriginalCents) - Math.abs(a.netOriginalCents) ||
        a.currency.localeCompare(b.currency),
    );

    results.push({
      tag: item.tag,
      expenseCents: item.expenseCents,
      refundCents: item.refundCents,
      netSpentCents: item.expenseCents - item.refundCents,
      txCount: item.txCount,
      foreignTotals,
    });
  }

  results.sort(
    (a, b) =>
      b.netSpentCents - a.netSpentCents ||
      b.expenseCents - a.expenseCents ||
      a.tag.localeCompare(b.tag),
  );

  return results;
}

/**
 * 計算指定時間範圍內的外幣消費彙總（排除 HKD 及 exclude_from_budget = TRUE，純整數 cents）。
 */
export async function computeForeignCurrencySummary(
  db: DbClient,
  startIso: string,
  endExclusiveIso: string,
): Promise<ForeignCurrencySummaryItemDto[]> {
  const res = await db.query<{
    original_currency: string;
    tx_kind: 'expense' | 'refund';
    original_cents: string | null;
    hkd_cents: string | null;
    tx_count: string;
  }>(
    `SELECT original_currency,
            tx_kind,
            COALESCE(SUM(COALESCE(original_amount_cents, 0)), 0) AS original_cents,
            COALESCE(SUM(amount_cents), 0) AS hkd_cents,
            COUNT(*)::text AS tx_count
     FROM journal_entries
     WHERE original_currency <> 'HKD'
       AND tx_kind IN ('expense', 'refund')
       AND exclude_from_budget = FALSE
       AND occurred_at >= $1 AND occurred_at < $2
     GROUP BY original_currency, tx_kind`,
    [startIso, endExclusiveIso],
  );

  const fxMap = new Map<
    string,
    {
      expenseOriginalCents: number;
      refundOriginalCents: number;
      hkdEquivalentCents: number;
      txCount: number;
    }
  >();

  for (const row of res.rows) {
    let acc = fxMap.get(row.original_currency);
    if (!acc) {
      acc = {
        expenseOriginalCents: 0,
        refundOriginalCents: 0,
        hkdEquivalentCents: 0,
        txCount: 0,
      };
      fxMap.set(row.original_currency, acc);
    }

    const origCents = toSafeCents(row.original_cents);
    const hkdCents = toSafeCents(row.hkd_cents);
    acc.txCount += Number(row.tx_count ?? 0);

    if (row.tx_kind === 'expense') {
      acc.expenseOriginalCents += origCents;
      acc.hkdEquivalentCents += hkdCents;
    } else if (row.tx_kind === 'refund') {
      acc.refundOriginalCents += origCents;
      acc.hkdEquivalentCents -= hkdCents;
    }
  }

  const items: ForeignCurrencySummaryItemDto[] = [];
  for (const [currency, acc] of fxMap.entries()) {
    items.push({
      currency,
      expenseOriginalCents: acc.expenseOriginalCents,
      refundOriginalCents: acc.refundOriginalCents,
      netOriginalCents: acc.expenseOriginalCents - acc.refundOriginalCents,
      hkdEquivalentCents: acc.hkdEquivalentCents,
      txCount: acc.txCount,
    });
  }

  items.sort(
    (a, b) => b.hkdEquivalentCents - a.hkdEquivalentCents || a.currency.localeCompare(b.currency),
  );

  return items;
}

/**
 * 計算指定歷史週期（以出糧日為基準，cycleOffset <= 0）的收支分析報表：
 * - 分類淨支出圓餅圖（含拆帳分錄與 AA 退款抵銷，自動排除 exclude_from_budget）
 * - 近 6 個帳期收支趨勢長條圖
 * - 本期最大 5 筆單筆消費（可點擊編輯）
 * 所有金額計算皆嚴格使用整數 cents。
 */
export async function computeDashboardAnalytics(
  db: DbClient,
  cycleOffset: number = 0,
  now: Date = new Date(),
): Promise<AnalyticsResponseDto> {
  const safeOffset = Math.max(MIN_CYCLE_OFFSET, Math.min(0, Math.trunc(cycleOffset)));

  const settingsRes = await db.query<{ payday_of_month: number }>(
    `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
  );
  const paydayOfMonth = Number(settingsRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);

  const trendWindows = Array.from({ length: TREND_CYCLE_COUNT }, (_, idx) => {
    const offset = safeOffset - (TREND_CYCLE_COUNT - 1 - idx);
    const cycle = getHkBillingCycleByOffset(paydayOfMonth, offset, now);
    return {
      offset,
      cycle,
      startMs: new Date(cycle.startIso).getTime(),
      endExclusiveMs: new Date(cycle.endExclusiveIso).getTime(),
      expenseCents: 0,
      incomeCents: 0,
    };
  });

  const targetWindow = trendWindows[trendWindows.length - 1]!;
  const prevWindow = trendWindows[trendWindows.length - 2]!;
  const oldestWindow = trendWindows[0]!;
  const targetCycle = targetWindow.cycle;

  // 並行查詢分類支出、信封、趨勢、Top 5 消費、標籤統計與外幣彙總
  const [
    categoryRes,
    envelopesRes,
    trendEntriesRes,
    topIdsRes,
    tagBreakdown,
    foreignCurrencySummary,
  ] = await Promise.all([
    db.query<{
      account_id: string;
      account_name: string;
      icon: string;
      net_spent_cents: string | null;
      tx_count: string;
    }>(
      `SELECT jl.account_id,
              a.name AS account_name,
              COALESCE(NULLIF(a.icon, ''), '📌') AS icon,
              COALESCE(SUM(jl.delta_cents), 0) AS net_spent_cents,
              COUNT(DISTINCT je.id)::text AS tx_count
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE a.kind = 'expense'
         AND je.tx_kind IN ('expense', 'refund')
         AND je.exclude_from_budget = FALSE
         AND je.occurred_at >= $1 AND je.occurred_at < $2
       GROUP BY jl.account_id, a.name, a.icon`,
      [targetCycle.startIso, targetCycle.endExclusiveIso],
    ),
    db.query<{
      expense_account_id: string;
      allocated_cents: string;
      icon: string;
    }>(
      `SELECT e.expense_account_id,
              e.allocated_cents,
              COALESCE(NULLIF(e.icon, ''), '📌') AS icon
       FROM envelopes e
       WHERE e.month_key = COALESCE(
         (SELECT month_key FROM envelopes WHERE month_key = $1 LIMIT 1),
         (SELECT month_key FROM envelopes WHERE month_key <= $1 ORDER BY month_key DESC LIMIT 1),
         (SELECT month_key FROM envelopes ORDER BY month_key DESC LIMIT 1)
       )`,
      [targetCycle.cycleKey],
    ),
    db.query<{
      tx_kind: 'expense' | 'refund' | 'income';
      amount_cents: string;
      occurred_at: string | Date;
    }>(
      `SELECT tx_kind, amount_cents, occurred_at
       FROM journal_entries
       WHERE tx_kind IN ('expense', 'refund', 'income')
         AND exclude_from_budget = FALSE
         AND occurred_at >= $1 AND occurred_at < $2`,
      [oldestWindow.cycle.startIso, targetCycle.endExclusiveIso],
    ),
    db.query<{ id: string }>(
      `SELECT id
       FROM journal_entries
       WHERE tx_kind = 'expense'
         AND exclude_from_budget = FALSE
         AND occurred_at >= $1 AND occurred_at < $2
       ORDER BY amount_cents DESC, occurred_at DESC
       LIMIT 5`,
      [targetCycle.startIso, targetCycle.endExclusiveIso],
    ),
    computeTagBreakdownInRange(db, targetCycle.startIso, targetCycle.endExclusiveIso),
    computeForeignCurrencySummary(db, targetCycle.startIso, targetCycle.endExclusiveIso),
  ]);

  // 將 6 期內的交易一次分桶統計（零額外 DB 查詢）
  for (const row of trendEntriesRes.rows) {
    const ts = new Date(row.occurred_at).getTime();
    const amt = toSafeCents(row.amount_cents);
    for (const win of trendWindows) {
      if (ts >= win.startMs && ts < win.endExclusiveMs) {
        if (row.tx_kind === 'expense') {
          win.expenseCents += amt;
        } else if (row.tx_kind === 'refund') {
          win.expenseCents -= amt;
        } else if (row.tx_kind === 'income') {
          win.incomeCents += amt;
        }
        break;
      }
    }
  }

  const envelopeMap = new Map<string, { allocatedCents: number; icon: string }>();
  for (const env of envelopesRes.rows) {
    envelopeMap.set(env.expense_account_id, {
      allocatedCents: toSafeCents(env.allocated_cents),
      icon: env.icon,
    });
  }

  const positiveCategories = categoryRes.rows
    .map((r) => {
      const spentCents = toSafeCents(r.net_spent_cents);
      const env = envelopeMap.get(r.account_id);
      return {
        expenseAccountId: r.account_id,
        expenseAccountName: r.account_name,
        icon: r.icon && r.icon !== '📌' ? r.icon : (env?.icon ?? '📌'),
        spentCents,
        allocatedCents: env?.allocatedCents ?? 0,
        txCount: Number(r.tx_count ?? 0),
      };
    })
    .filter((c) => c.spentCents > 0)
    .sort((a, b) => b.spentCents - a.spentCents);

  const positiveCategoryTotalCents = positiveCategories.reduce((sum, c) => sum + c.spentCents, 0);

  const categoryBreakdown: AnalyticsCategorySliceDto[] = positiveCategories.map((c) => ({
    ...c,
    percentage:
      positiveCategoryTotalCents > 0
        ? Math.round((c.spentCents / positiveCategoryTotalCents) * 1000) / 10
        : 0,
  }));

  const trend: AnalyticsTrendPointDto[] = trendWindows.map((win) => ({
    cycleOffset: win.offset,
    cycleKey: win.cycle.cycleKey,
    cycleLabel: win.cycle.cycleLabel,
    shortLabel: formatShortCycleLabel(win.cycle.cycleKey),
    expenseCents: win.expenseCents,
    incomeCents: win.incomeCents,
    netCashflowCents: win.incomeCents - win.expenseCents,
  }));

  const topIds = topIdsRes.rows.map((r) => r.id);
  const topFetched = await fetchEntriesWithLines(db, topIds);
  const topById = new Map(topFetched.map((e) => [e.id, e]));
  const topExpenses = topIds
    .map((id) => topById.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e));

  const totalExpenseCents = targetWindow.expenseCents;
  const totalIncomeCents = targetWindow.incomeCents;
  const netCashflowCents = totalIncomeCents - totalExpenseCents;
  const prevCycleExpenseCents = prevWindow.expenseCents;
  const expenseDeltaCents = totalExpenseCents - prevCycleExpenseCents;
  const expenseDeltaPercent =
    prevCycleExpenseCents > 0
      ? Math.round((expenseDeltaCents / prevCycleExpenseCents) * 1000) / 10
      : null;

  return {
    cycleOffset: safeOffset,
    cycleKey: targetCycle.cycleKey,
    cycleLabel: targetCycle.cycleLabel,
    cycleStartDate: targetCycle.startHkDate,
    cycleEndDate: targetCycle.endHkDate,
    totalExpenseCents,
    totalIncomeCents,
    netCashflowCents,
    prevCycleExpenseCents,
    expenseDeltaCents,
    expenseDeltaPercent,
    categoryBreakdown,
    trend,
    topExpenses,
    tagBreakdown,
    foreignCurrencySummary,
  };
}

const ANNUAL_CYCLE_COUNT = 12;
const MIN_ANNUAL_END_OFFSET = -12;

/**
 * 計算連續 12 個香港出糧日（預設每月 7 號）記帳週期的年度財務總結（純整數 cents）。
 */
export async function computeAnnualSummary(
  db: DbClient,
  endOffset: number = 0,
  now: Date = new Date(),
): Promise<AnnualSummaryResponseDto> {
  const safeEndOffset = Math.max(MIN_ANNUAL_END_OFFSET, Math.min(0, Math.trunc(endOffset)));

  const settingsRes = await db.query<{ payday_of_month: number }>(
    `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
  );
  const paydayOfMonth = Number(settingsRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);

  const windows = Array.from({ length: ANNUAL_CYCLE_COUNT }, (_, idx) => {
    const offset = safeEndOffset - (ANNUAL_CYCLE_COUNT - 1 - idx);
    const cycle = getHkBillingCycleByOffset(paydayOfMonth, offset, now);
    return {
      offset,
      cycle,
      startMs: new Date(cycle.startIso).getTime(),
      endExclusiveMs: new Date(cycle.endExclusiveIso).getTime(),
      incomeCents: 0,
      expenseCents: 0,
    };
  });

  const oldestWindow = windows[0]!;
  const latestWindow = windows[windows.length - 1]!;
  const windowStartIso = oldestWindow.cycle.startIso;
  const windowEndExclusiveIso = latestWindow.cycle.endExclusiveIso;

  const [categoryRes, entriesRes, largestIdsRes, nwNowRes, nwDeltaRes, foreignCurrencySummary] =
    await Promise.all([
      db.query<{
        account_id: string;
        account_name: string;
        icon: string;
        net_spent_cents: string | null;
        tx_count: string;
      }>(
        `SELECT jl.account_id,
                a.name AS account_name,
                COALESCE(NULLIF(a.icon, ''), '📌') AS icon,
                COALESCE(SUM(jl.delta_cents), 0) AS net_spent_cents,
                COUNT(DISTINCT je.id)::text AS tx_count
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE a.kind = 'expense'
           AND je.tx_kind IN ('expense', 'refund')
           AND je.exclude_from_budget = FALSE
           AND je.occurred_at >= $1 AND je.occurred_at < $2
         GROUP BY jl.account_id, a.name, a.icon`,
        [windowStartIso, windowEndExclusiveIso],
      ),
      db.query<{
        tx_kind: 'expense' | 'refund' | 'income';
        amount_cents: string;
        occurred_at: string | Date;
      }>(
        `SELECT tx_kind, amount_cents, occurred_at
         FROM journal_entries
         WHERE tx_kind IN ('expense', 'refund', 'income')
           AND exclude_from_budget = FALSE
           AND occurred_at >= $1 AND occurred_at < $2`,
        [windowStartIso, windowEndExclusiveIso],
      ),
      db.query<{ id: string }>(
        `SELECT id
         FROM journal_entries
         WHERE tx_kind = 'expense'
           AND exclude_from_budget = FALSE
           AND occurred_at >= $1 AND occurred_at < $2
         ORDER BY amount_cents DESC, occurred_at DESC
         LIMIT 10`,
        [windowStartIso, windowEndExclusiveIso],
      ),
      db.query<{ nw_now_cents: string | null }>(
        `SELECT COALESCE(SUM(
           CASE WHEN kind = 'asset' THEN balance_cents
                WHEN kind = 'liability' THEN -balance_cents
                ELSE 0 END
         ), 0) AS nw_now_cents
         FROM accounts
         WHERE is_active = TRUE AND kind IN ('asset', 'liability')`,
      ),
      db.query<{
        occurred_at: string | Date;
        nw_delta_cents: string | null;
      }>(
        `SELECT je.occurred_at,
                COALESCE(SUM(
                  CASE WHEN a.kind = 'asset' THEN jl.delta_cents
                       WHEN a.kind = 'liability' THEN -jl.delta_cents
                       ELSE 0 END
                ), 0) AS nw_delta_cents
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
         JOIN accounts a ON a.id = jl.account_id
         WHERE (a.is_active = TRUE OR a.balance_cents = 0)
           AND a.kind IN ('asset', 'liability')
           AND je.occurred_at >= $1
         GROUP BY je.id, je.occurred_at`,
        [windowStartIso],
      ),
      computeForeignCurrencySummary(db, windowStartIso, windowEndExclusiveIso),
    ]);

  for (const row of entriesRes.rows) {
    const ts = new Date(row.occurred_at).getTime();
    const amt = toSafeCents(row.amount_cents);
    for (const win of windows) {
      if (ts >= win.startMs && ts < win.endExclusiveMs) {
        if (row.tx_kind === 'expense') {
          win.expenseCents += amt;
        } else if (row.tx_kind === 'refund') {
          win.expenseCents -= amt;
        } else if (row.tx_kind === 'income') {
          win.incomeCents += amt;
        }
        break;
      }
    }
  }

  const nwNowCents = toSafeCents(nwNowRes.rows[0]?.nw_now_cents ?? 0);
  const nwDeltas = nwDeltaRes.rows.map((r) => ({
    ts: new Date(r.occurred_at).getTime(),
    deltaCents: toSafeCents(r.nw_delta_cents),
  }));

  let totalIncomeCents = 0;
  let totalExpenseCents = 0;
  const cycles: AnnualCyclePointDto[] = windows.map((win) => {
    totalIncomeCents += win.incomeCents;
    totalExpenseCents += win.expenseCents;
    const netSavingsCents = win.incomeCents - win.expenseCents;
    const savingsRatePercent =
      win.incomeCents > 0
        ? Math.round((netSavingsCents / win.incomeCents) * 1000) / 10
        : null;

    let deltaAfterWin = 0;
    for (const d of nwDeltas) {
      if (d.ts >= win.endExclusiveMs) {
        deltaAfterWin += d.deltaCents;
      }
    }
    const netWorthCents = nwNowCents - deltaAfterWin;

    return {
      cycleOffset: win.offset,
      cycleKey: win.cycle.cycleKey,
      cycleLabel: win.cycle.cycleLabel,
      shortLabel: formatShortCycleLabel(win.cycle.cycleKey),
      incomeCents: win.incomeCents,
      expenseCents: win.expenseCents,
      netSavingsCents,
      savingsRatePercent,
      netWorthCents,
    };
  });

  let openingDeltaSum = 0;
  for (const d of nwDeltas) {
    if (d.ts >= oldestWindow.startMs) {
      openingDeltaSum += d.deltaCents;
    }
  }
  const openingNetWorthCents = nwNowCents - openingDeltaSum;
  const currentNetWorthCents = cycles[cycles.length - 1]?.netWorthCents ?? nwNowCents;
  const netWorthChangeCents = currentNetWorthCents - openingNetWorthCents;

  const netSavingsCents = totalIncomeCents - totalExpenseCents;
  const savingsRatePercent =
    totalIncomeCents > 0
      ? Math.round((netSavingsCents / totalIncomeCents) * 1000) / 10
      : null;

  const avgMonthlyIncomeCents = floorDivInt(totalIncomeCents, ANNUAL_CYCLE_COUNT);
  const avgMonthlyExpenseCents = floorDivInt(totalExpenseCents, ANNUAL_CYCLE_COUNT);

  const positiveCategories = categoryRes.rows
    .map((r) => ({
      expenseAccountId: r.account_id,
      expenseAccountName: r.account_name,
      icon: r.icon || '📌',
      spentCents: toSafeCents(r.net_spent_cents),
      txCount: Number(r.tx_count ?? 0),
    }))
    .filter((c) => c.spentCents > 0)
    .sort((a, b) => b.spentCents - a.spentCents);

  const positiveCategoryTotalCents = positiveCategories.reduce((sum, c) => sum + c.spentCents, 0);
  const categoryRankings: AnnualCategoryRankDto[] = positiveCategories.map((c) => ({
    ...c,
    percentage:
      positiveCategoryTotalCents > 0
        ? Math.round((c.spentCents / positiveCategoryTotalCents) * 1000) / 10
        : 0,
    avgPerCycleCents: floorDivInt(c.spentCents, ANNUAL_CYCLE_COUNT),
  }));

  const topIds = largestIdsRes.rows.map((r) => r.id);
  const topFetched = await fetchEntriesWithLines(db, topIds);
  const topById = new Map(topFetched.map((e) => [e.id, e]));
  const largestExpenses = topIds
    .map((id) => topById.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e));

  return {
    endOffset: safeEndOffset,
    cycleCount: 12,
    paydayOfMonth,
    startDate: oldestWindow.cycle.startHkDate,
    endDate: latestWindow.cycle.endHkDate,
    totalIncomeCents,
    totalExpenseCents,
    netSavingsCents,
    savingsRatePercent,
    avgMonthlyIncomeCents,
    avgMonthlyExpenseCents,
    cycles,
    categoryRankings,
    largestExpenses,
    currentNetWorthCents,
    netWorthChangeCents,
    foreignCurrencySummary,
  };
}
