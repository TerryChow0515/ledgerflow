import {
  formatHkd,
  getNextMonthlyDayCountdown,
  isIncreaseOverPercent,
  normalizeMerchantName,
  toSafeCents,
  type DashboardAlertDto,
} from '@ledgerflow/shared';
import type { DbExecutor } from '../db/types.js';

interface RecentExpenseRow {
  id: string;
  merchant_name: string;
  amount_cents: string;
  is_recurring: boolean;
  occurred_at: string | Date;
}

interface RecurringRuleRow {
  id: string;
  title: string;
  merchant_pattern: string | null;
  amount_cents: string;
  last_amount_cents: string | null;
}

interface CreditCardDueRow {
  id: string;
  name: string;
  balance_cents: string;
  payment_due_day: number;
}

/**
 * Phase 1 異常消費預警引擎（SPEC 4.4）：
 * 1. POSSIBLE_DUPLICATE：48 小時內相同正規化商戶名且相同金額的不同支出交易。
 * 2. SUBSCRIPTION_HIKE：is_recurring = TRUE 或匹配 recurring_rules 的扣款較上期增加超過 5%。
 */
export async function computePhase1Alerts(
  tx: DbExecutor,
  monthStartIso: string,
  monthEndIso: string,
  now: Date = new Date(),
): Promise<DashboardAlertDto[]> {
  const alerts: DashboardAlertDto[] = [];

  const thirtyDaysAgoMs = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  const thirtyDaysAgoIso = new Date(thirtyDaysAgoMs).toISOString();
  const monthStartMs = new Date(monthStartIso).getTime();
  const monthEndMs = new Date(monthEndIso).getTime();

  // 合併 30 天視窗與當期支出查詢為單次有界查詢，並與訂閱規則及信用卡還款日並行讀取
  const [expensesRes, recurringRulesRes, creditCardsRes] = await Promise.all([
    tx.query<RecentExpenseRow>(
      `SELECT id, merchant_name, amount_cents, is_recurring, occurred_at
       FROM journal_entries
       WHERE tx_kind = 'expense'
         AND occurred_at >= LEAST($1::timestamptz, $2::timestamptz)
       ORDER BY occurred_at DESC`,
      [thirtyDaysAgoIso, monthStartIso],
    ),
    tx.query<RecurringRuleRow>(
      `SELECT id, title, merchant_pattern, amount_cents, last_amount_cents
       FROM recurring_rules
       WHERE is_active = TRUE`,
    ),
    tx.query<CreditCardDueRow>(
      `SELECT id, name, balance_cents, payment_due_day
       FROM accounts
       WHERE kind = 'liability'
         AND is_active = TRUE
         AND payment_due_day IS NOT NULL
         AND balance_cents > 0
       ORDER BY sort_order ASC, created_at ASC`,
    ),
  ]);

  const parsedExpenses = expensesRes.rows.map((r) => {
    const occurredDate = new Date(r.occurred_at);
    return {
      id: r.id,
      merchantName: r.merchant_name,
      normalizedMerchant: normalizeMerchantName(r.merchant_name),
      amountCents: toSafeCents(r.amount_cents),
      isRecurring: Boolean(r.is_recurring),
      occurredAtMs: occurredDate.getTime(),
      occurredAtIso: occurredDate.toISOString(),
    };
  });

  // 1. POSSIBLE_DUPLICATE（查詢近 30 天內的支出交易以偵測 48 小時重複消費）
  const recentExpenses = parsedExpenses.filter((e) => e.occurredAtMs >= thirtyDaysAgoMs);
  const duplicateAlertedIds = new Set<string>();
  const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

  for (let i = 0; i < recentExpenses.length; i++) {
    const newer = recentExpenses[i]!;
    if (duplicateAlertedIds.has(newer.id)) continue;

    for (let j = i + 1; j < recentExpenses.length; j++) {
      const older = recentExpenses[j]!;
      const timeDiff = Math.abs(newer.occurredAtMs - older.occurredAtMs);
      if (timeDiff > FORTY_EIGHT_HOURS_MS) {
        // 已按時間降序排列，超過 48 小時即可提早中斷內層迴圈
        break;
      }

      if (
        newer.amountCents === older.amountCents &&
        newer.normalizedMerchant.length > 0 &&
        newer.normalizedMerchant === older.normalizedMerchant
      ) {
        duplicateAlertedIds.add(newer.id);
        alerts.push({
          id: `dup-${newer.id}`,
          type: 'POSSIBLE_DUPLICATE',
          severity: 'warning',
          title: '疑似 48 小時內重複消費',
          message: `「${newer.merchantName}」在 48 小時內出現兩筆相同金額 ${formatHkd(newer.amountCents)} 的支出，請確認是否重複扣款。`,
          entryId: newer.id,
          merchantName: newer.merchantName,
          amountCents: newer.amountCents,
          occurredAt: newer.occurredAtIso,
        });
        break;
      }
    }
  }

  // 2. SUBSCRIPTION_HIKE（當月固定開支／訂閱較上期增加 > 5%）
  const monthExpenses = parsedExpenses.filter(
    (e) => e.occurredAtMs >= monthStartMs && e.occurredAtMs < monthEndMs,
  );
  const hikeAlertedIds = new Set<string>();
  const recurringFallbackCandidates: typeof monthExpenses = [];

  for (const row of monthExpenses) {
    const rawLower = row.merchantName.trim().toLowerCase();
    const norm = row.normalizedMerchant;

    const matchedRule = recurringRulesRes.rows.find((rule) => {
      const pat = rule.merchant_pattern?.trim();
      if (!pat) return false;
      const patLower = pat.toLowerCase();
      const patNorm = normalizeMerchantName(pat);
      return rawLower.includes(patLower) || (patNorm.length > 0 && norm.includes(patNorm));
    });

    if (matchedRule) {
      const baselineCents = toSafeCents(matchedRule.last_amount_cents ?? matchedRule.amount_cents);
      if (isIncreaseOverPercent(row.amountCents, baselineCents, 5)) {
        hikeAlertedIds.add(row.id);
        alerts.push({
          id: `hike-${row.id}`,
          type: 'SUBSCRIPTION_HIKE',
          severity: 'danger',
          title: `訂閱加價警告：${matchedRule.title}`,
          message: `本次扣款 ${formatHkd(row.amountCents)} 較上期 ${formatHkd(baselineCents)} 上漲超過 5%，建議檢視訂閱方案。`,
          entryId: row.id,
          merchantName: row.merchantName,
          amountCents: row.amountCents,
          previousAmountCents: baselineCents,
          occurredAt: row.occurredAtIso,
        });
        continue;
      }
    }

    if (row.isRecurring && !hikeAlertedIds.has(row.id)) {
      recurringFallbackCandidates.push(row);
    }
  }

  // 批次查詢無對應 recurring_rule 但標記 is_recurring = TRUE 之交易的最近一次同商戶扣款
  if (recurringFallbackCandidates.length > 0) {
    const candIds = recurringFallbackCandidates.map((c) => c.id);
    const candOccurredAts = recurringFallbackCandidates.map((c) => c.occurredAtIso);
    const candMerchants = recurringFallbackCandidates.map((c) => c.merchantName);

    const prevRes = await tx.query<{ entry_id: string; amount_cents: string }>(
      `SELECT DISTINCT ON (q.entry_id)
              q.entry_id,
              je.amount_cents
       FROM UNNEST($1::uuid[], $2::timestamptz[], $3::text[]) AS q(entry_id, occurred_at, merchant_name)
       JOIN journal_entries je
         ON je.tx_kind = 'expense'
        AND je.id <> q.entry_id
        AND je.occurred_at < q.occurred_at
        AND LOWER(je.merchant_name) = LOWER(q.merchant_name)
       ORDER BY q.entry_id, je.occurred_at DESC`,
      [candIds, candOccurredAts, candMerchants],
    );

    const prevAmountByEntryId = new Map<string, number>();
    for (const r of prevRes.rows) {
      prevAmountByEntryId.set(r.entry_id, toSafeCents(r.amount_cents));
    }

    for (const row of recurringFallbackCandidates) {
      const prevCents = prevAmountByEntryId.get(row.id);
      if (prevCents !== undefined && isIncreaseOverPercent(row.amountCents, prevCents, 5)) {
        hikeAlertedIds.add(row.id);
        alerts.push({
          id: `hike-${row.id}`,
          type: 'SUBSCRIPTION_HIKE',
          severity: 'danger',
          title: `固定開支加價警告：${row.merchantName}`,
          message: `本次扣款 ${formatHkd(row.amountCents)} 較上次 ${formatHkd(prevCents)} 上漲超過 5%。`,
          entryId: row.id,
          merchantName: row.merchantName,
          amountCents: row.amountCents,
          previousAmountCents: prevCents,
          occurredAt: row.occurredAtIso,
        });
      }
    }
  }

  // 3. CREDIT_CARD_DUE（活躍負債帳戶設定了還款日、尚欠金額 > 0 且距還款日 <= 5 天）
  for (const card of creditCardsRes.rows) {
    const balanceCents = toSafeCents(card.balance_cents);
    if (balanceCents <= 0) continue;
    const { nextDateKey, daysUntil } = getNextMonthlyDayCountdown(
      Number(card.payment_due_day),
      now,
    );
    if (daysUntil <= 5) {
      const dueText = daysUntil === 0 ? '今日到期' : `${daysUntil} 日後到期`;
      alerts.push({
        id: `cc-due-${card.id}`,
        type: 'CREDIT_CARD_DUE',
        severity: daysUntil <= 2 ? 'danger' : 'warning',
        title: `信用卡還款提醒：${card.name}`,
        message: `「${card.name}」尚欠 ${formatHkd(balanceCents)}，還款日（${nextDateKey}）${dueText}，請安排還卡數。`,
        entryId: card.id,
        accountId: card.id,
        merchantName: card.name,
        amountCents: balanceCents,
        occurredAt: now.toISOString(),
        daysUntilDue: daysUntil,
        dueDateKey: nextDateKey,
      });
    }
  }

  return alerts;
}
