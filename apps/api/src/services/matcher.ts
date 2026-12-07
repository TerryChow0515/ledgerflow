import { normalizeMerchantName, toSafeCents } from '@ledgerflow/shared';
import type { DbExecutor } from '../db/types.js';

export interface MatchedMerchantRule {
  ruleId: string;
  keyword: string;
  expenseAccountId: string;
  priority: number;
}

export interface MatchedRecurringRule {
  id: string;
  title: string;
  merchantPattern: string;
  amountCents: number;
  lastAmountCents: number | null;
  expenseAccountId: string | null;
}

/**
 * 依 priority (數值愈小優先權愈高) 與關鍵字長度比對商戶自動分類規則。
 */
export async function matchMerchantRule(
  tx: DbExecutor,
  merchantName: string,
): Promise<MatchedMerchantRule | null> {
  const res = await tx.query<{
    id: string;
    keyword: string;
    expense_account_id: string;
    priority: number;
  }>(
    `SELECT id, keyword, expense_account_id, priority
     FROM merchant_rules
     WHERE is_active = TRUE
     ORDER BY priority ASC, LENGTH(keyword) DESC`,
  );

  const rawLower = merchantName.trim().toLowerCase();
  const normalized = normalizeMerchantName(merchantName);

  for (const row of res.rows) {
    const kwLower = row.keyword.trim().toLowerCase();
    const kwNorm = normalizeMerchantName(row.keyword);
    if (
      (kwLower.length > 0 && rawLower.includes(kwLower)) ||
      (kwNorm.length > 0 && normalized.includes(kwNorm))
    ) {
      return {
        ruleId: row.id,
        keyword: row.keyword,
        expenseAccountId: row.expense_account_id,
        priority: Number(row.priority),
      };
    }
  }

  return null;
}

/**
 * 比對是否命中啟用中的固定開支／訂閱規則。
 */
export async function matchRecurringRule(
  tx: DbExecutor,
  merchantName: string,
): Promise<MatchedRecurringRule | null> {
  const res = await tx.query<{
    id: string;
    title: string;
    merchant_pattern: string | null;
    amount_cents: string;
    last_amount_cents: string | null;
    expense_account_id: string | null;
  }>(
    `SELECT id, title, merchant_pattern, amount_cents, last_amount_cents, expense_account_id
     FROM recurring_rules
     WHERE is_active = TRUE AND merchant_pattern IS NOT NULL AND merchant_pattern <> ''`,
  );

  const rawLower = merchantName.trim().toLowerCase();
  const normalized = normalizeMerchantName(merchantName);

  for (const row of res.rows) {
    const pattern = row.merchant_pattern?.trim();
    if (!pattern) continue;
    const patLower = pattern.toLowerCase();
    const patNorm = normalizeMerchantName(pattern);
    if (rawLower.includes(patLower) || (patNorm.length > 0 && normalized.includes(patNorm))) {
      return {
        id: row.id,
        title: row.title,
        merchantPattern: pattern,
        amountCents: toSafeCents(row.amount_cents),
        lastAmountCents:
          row.last_amount_cents !== null ? toSafeCents(row.last_amount_cents) : null,
        expenseAccountId: row.expense_account_id,
      };
    }
  }

  return null;
}
