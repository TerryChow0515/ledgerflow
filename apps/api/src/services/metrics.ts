import {
  floorDivInt,
  getHkBillingCycle,
  getHkDateParts,
  normalizeMerchantName,
  toSafeCents,
  type DashboardSummaryDto,
  type EnvelopeDto,
  type PacingStatus,
  type RecurringRuleDto,
} from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH } from '../../db/seed-data.js';
import type { DbClient } from '../db/types.js';
import { listAaReceivables } from './aa-receivables.js';
import { computePhase1Alerts } from './alerts.js';
import { listSinkingFunds } from './sinking-funds.js';

/**
 * 讀取指定週期的信封列表與浮動淨支出（可由 Dashboard 與 Settings 共用，避免重複查詢全套摘要）。
 */
export async function loadCycleEnvelopes(
  db: DbClient,
  cycleKey: string,
  startIso: string,
  endExclusiveIso: string,
  options?: { carryOverIfEmpty?: boolean },
): Promise<{
  envelopes: EnvelopeDto[];
  variableBudgetTotalCents: number;
  netVariableSpendCents: number;
}> {
  const [variableSpendRes, initialEnvelopesRes] = await Promise.all([
    db.query<{
      account_id: string;
      net_spent_cents: string | null;
    }>(
      `SELECT jl.account_id, COALESCE(SUM(jl.delta_cents), 0) AS net_spent_cents
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE a.kind = 'expense'
         AND je.tx_kind IN ('expense', 'refund')
         AND je.is_recurring = FALSE
         AND je.exclude_from_budget = FALSE
         AND je.occurred_at >= $1 AND je.occurred_at < $2
       GROUP BY jl.account_id`,
      [startIso, endExclusiveIso],
    ),
    db.query<{
      id: string;
      expense_account_id: string;
      expense_account_name: string;
      month_key: string;
      icon: string;
      allocated_cents: string;
      is_essential: boolean;
    }>(
      `SELECT e.id, e.expense_account_id, a.name AS expense_account_name,
              e.month_key, COALESCE(NULLIF(e.icon, ''), NULLIF(a.icon, ''), '📌') AS icon,
              e.allocated_cents, e.is_essential
       FROM envelopes e
       JOIN accounts a ON a.id = e.expense_account_id
       WHERE e.month_key = $1 AND a.is_active = TRUE
       ORDER BY a.sort_order ASC, e.is_essential DESC, e.allocated_cents DESC, a.name ASC`,
      [cycleKey],
    ),
  ]);

  const variableSpentByAccount = new Map<string, number>();
  let netVariableSpendCents = 0;
  for (const row of variableSpendRes.rows) {
    const net = toSafeCents(row.net_spent_cents);
    variableSpentByAccount.set(row.account_id, net);
    netVariableSpendCents += net;
  }

  let envelopesRes = initialEnvelopesRes;
  if (envelopesRes.rows.length === 0 && options?.carryOverIfEmpty !== false) {
    const latestMonthRes = await db.query<{ month_key: string }>(
      `SELECT month_key FROM envelopes ORDER BY month_key DESC LIMIT 1`,
    );
    const prevMonthKey = latestMonthRes.rows[0]?.month_key;
    if (prevMonthKey) {
      await db.query(
        `INSERT INTO envelopes (expense_account_id, month_key, icon, allocated_cents, is_essential)
         SELECT expense_account_id, $1, icon, allocated_cents, is_essential
         FROM envelopes
         WHERE month_key = $2
         ON CONFLICT (expense_account_id, month_key) DO NOTHING`,
        [cycleKey, prevMonthKey],
      );
      envelopesRes = await db.query(
        `SELECT e.id, e.expense_account_id, a.name AS expense_account_name,
                e.month_key, COALESCE(NULLIF(e.icon, ''), NULLIF(a.icon, ''), '📌') AS icon,
                e.allocated_cents, e.is_essential
         FROM envelopes e
         JOIN accounts a ON a.id = e.expense_account_id
         WHERE e.month_key = $1 AND a.is_active = TRUE
         ORDER BY a.sort_order ASC, e.is_essential DESC, e.allocated_cents DESC, a.name ASC`,
        [cycleKey],
      );
    }
  }

  let variableBudgetTotalCents = 0;
  const envelopes: EnvelopeDto[] = envelopesRes.rows.map((row) => {
    const allocatedCents = toSafeCents(row.allocated_cents);
    const spentCents = variableSpentByAccount.get(row.expense_account_id) ?? 0;
    variableBudgetTotalCents += allocatedCents;
    return {
      id: row.id,
      expenseAccountId: row.expense_account_id,
      expenseAccountName: row.expense_account_name,
      monthKey: row.month_key,
      icon: row.icon,
      allocatedCents,
      spentCents,
      remainingCents: allocatedCents - spentCents,
      isEssential: Boolean(row.is_essential),
    };
  });

  return { envelopes, variableBudgetTotalCents, netVariableSpendCents };
}

/**
 * 計算 Safe-to-Spend、Daily Allowance、Pacing Index、信封淨支出、待扣訂閱與 Phase 1 預警。
 * 嚴格以出糧日（預設每月 7 號）切分記帳週期（例如當月 7 日 – 下月 6 日），所有金額皆為純整數 cents。
 */
export async function computeDashboardSummary(
  db: DbClient,
  now: Date = new Date(),
): Promise<DashboardSummaryDto> {
  const hk = getHkDateParts(now);

  // 1. 先讀取預算週期設定（出糧日決定週期區間與剩餘天數）
  const settingsRes = await db.query<{
    payday_of_month: number;
    monthly_savings_goal_cents: string;
    reserved_fund_cents: string;
  }>(
    `SELECT payday_of_month, monthly_savings_goal_cents, reserved_fund_cents
     FROM budget_settings
     WHERE id = 1
     LIMIT 1`,
  );

  const paydayOfMonth = Number(settingsRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);
  const monthlySavingsGoalCents = toSafeCents(settingsRes.rows[0]?.monthly_savings_goal_cents ?? 0);
  const fallbackReservedFundCents = toSafeCents(settingsRes.rows[0]?.reserved_fund_cents ?? 0);

  const cycle = getHkBillingCycle(paydayOfMonth, now);
  const { startIso, endExclusiveIso } = cycle;

  // 2-9. 並行讀取帳戶餘額、固定開支、本週期信封、待確認數量、異常預警與儲蓄罐（減少 Neon 往返延遲）
  const [
    balancesRes,
    recurringRes,
    cycleExpensesRes,
    cycleEnvelopeData,
    pendingRes,
    alerts,
    sinkingFundsData,
    aaData,
  ] = await Promise.all([
      db.query<{ kind: string; total_cents: string | null }>(
        `SELECT kind, COALESCE(SUM(balance_cents), 0) AS total_cents
         FROM accounts
         WHERE is_active = TRUE AND kind IN ('asset', 'liability')
         GROUP BY kind`,
      ),
      db.query<{
        id: string;
        title: string;
        merchant_pattern: string | null;
        amount_cents: string;
        last_amount_cents: string | null;
        day_of_month: number;
        expense_account_id: string | null;
        expense_account_name: string | null;
        account_id: string | null;
        account_name: string | null;
        last_generated_cycle: string | null;
        is_active: boolean;
      }>(
        `SELECT rr.id, rr.title, rr.merchant_pattern, rr.amount_cents, rr.last_amount_cents,
                rr.day_of_month, rr.expense_account_id, a.name AS expense_account_name,
                rr.account_id, pa.name AS account_name, rr.last_generated_cycle, rr.is_active
         FROM recurring_rules rr
         LEFT JOIN accounts a ON a.id = rr.expense_account_id
         LEFT JOIN accounts pa ON pa.id = rr.account_id
         WHERE rr.is_active = TRUE
         ORDER BY rr.day_of_month ASC, rr.title ASC`,
      ),
      db.query<{
        merchant_name: string;
        is_recurring: boolean;
        dedupe_key: string | null;
      }>(
        `SELECT merchant_name, is_recurring, dedupe_key
         FROM journal_entries
         WHERE tx_kind = 'expense'
           AND occurred_at >= $1 AND occurred_at < $2`,
        [startIso, endExclusiveIso],
      ),
      loadCycleEnvelopes(db, cycle.cycleKey, startIso, endExclusiveIso, {
        carryOverIfEmpty: true,
      }),
      db.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM journal_entries WHERE status = 'pending_review'`,
      ),
      computePhase1Alerts(db, startIso, endExclusiveIso, now),
      listSinkingFunds(db, { includeInactive: true, includeRecentEvents: true }),
      listAaReceivables(db, 'open'),
    ]);

  const activeSinkingFunds = sinkingFundsData.funds.filter((f) => f.isActive);
  const reservedFundCents =
    sinkingFundsData.funds.length > 0
      ? sinkingFundsData.totalLockedCents
      : fallbackReservedFundCents;

  let liquidAssetsCents = 0;
  let creditDebtCents = 0;
  for (const row of balancesRes.rows) {
    if (row.kind === 'asset') liquidAssetsCents = toSafeCents(row.total_cents);
    if (row.kind === 'liability') creditDebtCents = toSafeCents(row.total_cents);
  }
  const netLiquidAssetsCents = liquidAssetsCents - creditDebtCents;

  let remainingFixedBillsCents = 0;
  const upcomingBills: RecurringRuleDto[] = recurringRes.rows.map((rule) => {
    const amountCents = toSafeCents(rule.amount_cents);
    const pattern = rule.merchant_pattern?.trim();
    const expectedDedupeKey = `recurring:${rule.id}:${cycle.cycleKey}`;

    const matchedByDedupe = cycleExpensesRes.rows.some(
      (txRow) => txRow.dedupe_key === expectedDedupeKey,
    );

    let matchedByPattern = false;
    if (!matchedByDedupe && pattern) {
      const patLower = pattern.toLowerCase();
      const patNorm = normalizeMerchantName(pattern);
      matchedByPattern = cycleExpensesRes.rows.some((txRow) => {
        const rawLower = txRow.merchant_name.trim().toLowerCase();
        const txNorm = normalizeMerchantName(txRow.merchant_name);
        return rawLower.includes(patLower) || (patNorm.length > 0 && txNorm.includes(patNorm));
      });
    }

    const isPaidThisMonth = matchedByDedupe || matchedByPattern;

    if (!isPaidThisMonth) {
      remainingFixedBillsCents += amountCents;
    }

    return {
      id: rule.id,
      title: rule.title,
      merchantPattern: rule.merchant_pattern,
      amountCents,
      lastAmountCents:
        rule.last_amount_cents !== null ? toSafeCents(rule.last_amount_cents) : null,
      dayOfMonth: Number(rule.day_of_month),
      expenseAccountId: rule.expense_account_id,
      expenseAccountName: rule.expense_account_name,
      accountId: rule.account_id ?? null,
      accountName: rule.account_name ?? null,
      lastGeneratedCycle: rule.last_generated_cycle ?? null,
      isActive: Boolean(rule.is_active),
      isPaidThisMonth,
    };
  });

  // Safe-to-Spend 與 Daily Allowance（純整數計算）
  const safeToSpendCents =
    liquidAssetsCents -
    creditDebtCents -
    remainingFixedBillsCents -
    monthlySavingsGoalCents -
    reservedFundCents;

  const daysUntilNextPayday = cycle.daysUntilNextPayday;
  const dailyAllowanceCents = floorDivInt(safeToSpendCents, Math.max(1, daysUntilNextPayday));

  const { envelopes, variableBudgetTotalCents, netVariableSpendCents } = cycleEnvelopeData;

  // 預算燃燒指數 (Pacing Index — 依出糧日週期天數計算)
  const timeProgress = cycle.elapsedDays / cycle.totalDaysInCycle;
  const spendProgress =
    variableBudgetTotalCents > 0 ? Math.max(0, netVariableSpendCents) / variableBudgetTotalCents : 0;
  const pacingIndexRaw = timeProgress > 0 ? spendProgress / timeProgress : 0;
  const pacingIndex = Math.round(pacingIndexRaw * 100) / 100;

  const pacingStatus: PacingStatus =
    pacingIndex <= 0.95 ? 'healthy' : pacingIndex <= 1.15 ? 'caution' : 'fast';

  const pendingReviewCount = Number(pendingRes.rows[0]?.cnt ?? 0);

  return {
    monthKey: cycle.cycleKey,
    cycleLabel: cycle.cycleLabel,
    cycleStartDate: cycle.startHkDate,
    cycleEndDate: cycle.endHkDate,
    cycleDates: cycle.cycleDates,
    asOfHkDate: hk.dateKey,
    safeToSpend: {
      liquidAssetsCents,
      creditDebtCents,
      netLiquidAssetsCents,
      remainingFixedBillsCents,
      monthlySavingsGoalCents,
      reservedFundCents,
      safeToSpendCents,
      daysUntilNextPayday,
      dailyAllowanceCents,
    },
    pacing: {
      netVariableSpendCents,
      variableBudgetTotalCents,
      elapsedDays: cycle.elapsedDays,
      totalDaysInMonth: cycle.totalDaysInCycle,
      spendProgress,
      timeProgress,
      pacingIndex,
      status: pacingStatus,
    },
    pendingReviewCount,
    envelopes,
    upcomingBills,
    alerts,
    sinkingFunds: activeSinkingFunds,
    aaReceivables: aaData.receivables,
    aaReceivablesSummary: {
      openCount: aaData.openCount,
      totalPendingCents: aaData.totalPendingCents,
    },
  };
}
