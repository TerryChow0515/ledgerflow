import {
  getHkBillingCycle,
  getHkDateParts,
  normalizeMerchantName,
  resolveBillingCycleDueDateKey,
  toSafeCents,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH, SYSTEM_UNCAT_ACCOUNT_NAME } from '../../db/seed-data.js';
import type { DbClient } from '../db/types.js';
import {
  ApiError,
  applyJournalLines,
  buildDoubleEntryLines,
  fetchEntriesWithLines,
} from './ledger.js';

interface ActiveRecurringRuleRow {
  id: string;
  title: string;
  merchant_pattern: string | null;
  amount_cents: string;
  last_amount_cents: string | null;
  day_of_month: number;
  expense_account_id: string | null;
  account_id: string | null;
  last_generated_cycle: string | null;
}

interface ActiveAccountRow {
  id: string;
  name: string;
  kind: string;
  sub_type: string;
}

/**
 * 冪等檢查所有活躍固定開支規則，若於當前香港記帳週期內已到期且尚未入帳，
 * 自動生成 status = 'pending_review'、is_recurring = TRUE 的複式分錄草稿供用戶一鍵確認。
 */
export async function materializeDueRecurringEntries(
  db: DbClient,
  now: Date = new Date(),
): Promise<{
  generatedCount: number;
  entries: JournalEntryDto[];
  cycleKey: string;
}> {
  return db.transaction(async (tx) => {
    const settingsRes = await tx.query<{ payday_of_month: number }>(
      `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
    );
    const paydayOfMonth = Number(
      settingsRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH,
    );
    const cycle = getHkBillingCycle(paydayOfMonth, now);
    const hk = getHkDateParts(now);

    const rulesRes = await tx.query<ActiveRecurringRuleRow>(
      `SELECT id, title, merchant_pattern, amount_cents, last_amount_cents,
              day_of_month, expense_account_id, account_id, last_generated_cycle
       FROM recurring_rules
       WHERE is_active = TRUE
       ORDER BY day_of_month ASC, title ASC
       FOR UPDATE`,
    );

    if (rulesRes.rows.length === 0) {
      return {
        generatedCount: 0,
        entries: [],
        cycleKey: cycle.cycleKey,
      };
    }

    const [cycleExpensesRes, activeAccountsRes] = await Promise.all([
      tx.query<{ merchant_name: string; dedupe_key: string | null }>(
        `SELECT merchant_name, dedupe_key
         FROM journal_entries
         WHERE tx_kind = 'expense'
           AND occurred_at >= $1 AND occurred_at < $2`,
        [cycle.startIso, cycle.endExclusiveIso],
      ),
      tx.query<ActiveAccountRow>(
        `SELECT id, name, kind, sub_type
         FROM accounts
         WHERE is_active = TRUE AND kind IN ('asset', 'liability', 'expense')
         ORDER BY sort_order ASC, created_at ASC`,
      ),
    ]);

    const existingDedupeKeys = new Set<string>();
    const cycleMerchants: Array<{ rawLower: string; norm: string }> = [];
    for (const row of cycleExpensesRes.rows) {
      if (row.dedupe_key) {
        existingDedupeKeys.add(row.dedupe_key);
      }
      cycleMerchants.push({
        rawLower: row.merchant_name.trim().toLowerCase(),
        norm: normalizeMerchantName(row.merchant_name),
      });
    }

    const activeAccountsById = new Map<string, ActiveAccountRow>();
    let fallbackCreditCard: ActiveAccountRow | undefined;
    let fallbackAsset: ActiveAccountRow | undefined;
    let fallbackLiability: ActiveAccountRow | undefined;
    let fallbackUncatExpense: ActiveAccountRow | undefined;
    let fallbackAnyExpense: ActiveAccountRow | undefined;

    for (const acc of activeAccountsRes.rows) {
      activeAccountsById.set(acc.id, acc);
      if (acc.kind === 'liability') {
        if (!fallbackCreditCard && acc.sub_type === 'credit_card') {
          fallbackCreditCard = acc;
        }
        if (!fallbackLiability) {
          fallbackLiability = acc;
        }
      } else if (acc.kind === 'asset') {
        if (!fallbackAsset) {
          fallbackAsset = acc;
        }
      } else if (acc.kind === 'expense') {
        if (!fallbackUncatExpense && acc.name === SYSTEM_UNCAT_ACCOUNT_NAME) {
          fallbackUncatExpense = acc;
        }
        if (!fallbackAnyExpense) {
          fallbackAnyExpense = acc;
        }
      }
    }

    const fallbackPaymentAccount = fallbackCreditCard ?? fallbackAsset ?? fallbackLiability;
    const fallbackExpenseAccount = fallbackUncatExpense ?? fallbackAnyExpense;

    const generatedIds: string[] = [];

    for (const rule of rulesRes.rows) {
      const dueDateKey = resolveBillingCycleDueDateKey(Number(rule.day_of_month), cycle);
      if (!dueDateKey || dueDateKey > hk.dateKey) {
        continue;
      }

      if (rule.last_generated_cycle === cycle.cycleKey) {
        continue;
      }

      const dedupeKey = `recurring:${rule.id}:${cycle.cycleKey}`;
      if (existingDedupeKeys.has(dedupeKey)) {
        await tx.query(
          `UPDATE recurring_rules SET last_generated_cycle = $1 WHERE id = $2`,
          [cycle.cycleKey, rule.id],
        );
        continue;
      }

      const pattern = rule.merchant_pattern?.trim() ?? '';
      if (pattern) {
        const patLower = pattern.toLowerCase();
        const patNorm = normalizeMerchantName(pattern);
        const alreadyPaid = cycleMerchants.some(
          (m) => m.rawLower.includes(patLower) || (patNorm.length > 0 && m.norm.includes(patNorm)),
        );
        if (alreadyPaid) {
          continue;
        }
      }

      const amountCents = toSafeCents(rule.amount_cents);
      if (amountCents <= 0) {
        continue;
      }

      const boundPay = rule.account_id ? activeAccountsById.get(rule.account_id) : undefined;
      const payAcc =
        boundPay && (boundPay.kind === 'asset' || boundPay.kind === 'liability')
          ? boundPay
          : fallbackPaymentAccount;
      if (!payAcc) {
        throw new ApiError(400, '尚未設定任何付款帳戶，無法自動生成固定開支帳單');
      }

      const boundExp = rule.expense_account_id
        ? activeAccountsById.get(rule.expense_account_id)
        : undefined;
      const expAcc = boundExp && boundExp.kind === 'expense' ? boundExp : fallbackExpenseAccount;
      if (!expAcc) {
        throw new ApiError(500, '系統缺少支出分類帳戶，無法自動生成固定開支帳單');
      }

      const merchantName =
        pattern && !rule.title.toLowerCase().includes(pattern.toLowerCase())
          ? `${rule.title} (${pattern})`.slice(0, 120)
          : rule.title.slice(0, 120);

      const occurredAtIso = new Date(`${dueDateKey}T09:00:00+08:00`).toISOString();

      const insertRes = await tx.query<{ id: string }>(
        `INSERT INTO journal_entries
           (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents,
            fx_rate, source, status, is_recurring, exclude_from_budget, is_user_locked, dedupe_key, occurred_at)
         VALUES
           ('expense', $1, $2, 'HKD', $2, 1.0, 'manual', 'pending_review', TRUE, FALSE, FALSE, $3, $4)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [merchantName, amountCents, dedupeKey, occurredAtIso],
      );

      const entryId = insertRes.rows[0]?.id;
      if (entryId) {
        const lines = await buildDoubleEntryLines(tx, {
          txKind: 'expense',
          amountCents,
          accountId: payAcc.id,
          expenseAccountId: expAcc.id,
        });
        await applyJournalLines(tx, entryId, lines);
        await tx.query(
          `UPDATE recurring_rules SET last_generated_cycle = $1 WHERE id = $2`,
          [cycle.cycleKey, rule.id],
        );
        generatedIds.push(entryId);
        existingDedupeKeys.add(dedupeKey);
        cycleMerchants.push({
          rawLower: merchantName.trim().toLowerCase(),
          norm: normalizeMerchantName(merchantName),
        });
      } else {
        await tx.query(
          `UPDATE recurring_rules SET last_generated_cycle = $1 WHERE id = $2`,
          [cycle.cycleKey, rule.id],
        );
      }
    }

    const entries = await fetchEntriesWithLines(tx, generatedIds);
    return {
      generatedCount: entries.length,
      entries,
      cycleKey: cycle.cycleKey,
    };
  });
}
