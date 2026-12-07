import { Hono } from 'hono';
import {
  getHkBillingCycle,
  toSafeCents,
  updateSettingsSchema,
  type AccountDto,
  type AccountKind,
  type AccountSubType,
  type SettingsResponseDto,
} from '@ledgerflow/shared';
import {
  DEFAULT_PAYDAY_OF_MONTH,
  SYSTEM_EQUITY_ADJUSTMENT_NAME,
  SYSTEM_REVENUE_ACCOUNT_NAME,
  SYSTEM_UNCAT_ACCOUNT_NAME,
} from '../../db/seed-data.js';
import type { RouteEnv } from './transactions.js';
import type { DbClient } from '../db/types.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import { ApiError } from '../services/ledger.js';
import { loadCycleEnvelopes } from '../services/metrics.js';
import { listSinkingFunds, syncReservedFundCentsTx } from '../services/sinking-funds.js';

async function loadSettingsPayload(db: DbClient): Promise<SettingsResponseDto> {
  const budgetRes = await db.query<{
    payday_of_month: number;
    monthly_savings_goal_cents: string;
    reserved_fund_cents: string;
    updated_at: string | Date;
  }>(
    `SELECT payday_of_month, monthly_savings_goal_cents, reserved_fund_cents, updated_at
     FROM budget_settings
     WHERE id = 1
     LIMIT 1`,
  );

  const bRow = budgetRes.rows[0];
  const paydayOfMonth = Number(bRow?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);
  const budgetSettings = {
    paydayOfMonth,
    monthlySavingsGoalCents: toSafeCents(bRow?.monthly_savings_goal_cents ?? 0),
    reservedFundCents: toSafeCents(bRow?.reserved_fund_cents ?? 0),
    updatedAt: bRow?.updated_at ? new Date(bRow.updated_at).toISOString() : new Date().toISOString(),
  };

  const cycle = getHkBillingCycle(paydayOfMonth);

  const [{ envelopes }, merchantRulesRes, recurringRes, accountsRes, sinkingFundsData] =
    await Promise.all([
      loadCycleEnvelopes(db, cycle.cycleKey, cycle.startIso, cycle.endExclusiveIso, {
        carryOverIfEmpty: true,
      }),
      db.query<{
        id: string;
        keyword: string;
        expense_account_id: string;
        expense_account_name: string;
        priority: number;
        is_active: boolean;
      }>(
        `SELECT mr.id, mr.keyword, mr.expense_account_id, a.name AS expense_account_name,
                mr.priority, mr.is_active
         FROM merchant_rules mr
         JOIN accounts a ON a.id = mr.expense_account_id
         ORDER BY mr.priority ASC, mr.keyword ASC`,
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
         ORDER BY rr.day_of_month ASC, rr.title ASC`,
      ),
      db.query<{
        id: string;
        name: string;
        kind: AccountKind;
        sub_type: AccountSubType;
        currency: string;
        icon: string;
        sort_order: number;
        balance_cents: string;
        is_active: boolean;
        statement_day: number | null;
        payment_due_day: number | null;
        created_at: string | Date;
      }>(
        `SELECT id, name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active,
                statement_day, payment_due_day, created_at
         FROM accounts
         WHERE kind IN ('expense', 'asset', 'liability')
         ORDER BY sort_order ASC, created_at ASC, name ASC`,
      ),
      listSinkingFunds(db, { includeInactive: true, includeRecentEvents: true }),
    ]);

  const mapAccount = (r: (typeof accountsRes.rows)[number]): AccountDto => {
    const isLiability = r.kind === 'liability';
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      subType: r.sub_type,
      currency: r.currency,
      icon: r.icon ?? '',
      sortOrder: Number(r.sort_order ?? 0),
      balanceCents: toSafeCents(r.balance_cents),
      isActive: Boolean(r.is_active),
      statementDay:
        isLiability && r.statement_day !== null && r.statement_day !== undefined
          ? Number(r.statement_day)
          : null,
      paymentDueDay:
        isLiability && r.payment_due_day !== null && r.payment_due_day !== undefined
          ? Number(r.payment_due_day)
          : null,
      createdAt: new Date(r.created_at).toISOString(),
    };
  };

  const allAccs = accountsRes.rows.map(mapAccount);

  if (sinkingFundsData.funds.length > 0) {
    budgetSettings.reservedFundCents = sinkingFundsData.totalLockedCents;
  }

  return {
    budgetSettings,
    monthKey: cycle.cycleKey,
    cycleLabel: cycle.cycleLabel,
    envelopes,
    merchantRules: merchantRulesRes.rows.map((r) => ({
      id: r.id,
      keyword: r.keyword,
      expenseAccountId: r.expense_account_id,
      expenseAccountName: r.expense_account_name,
      priority: Number(r.priority),
      isActive: Boolean(r.is_active),
    })),
    recurringRules: recurringRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      merchantPattern: r.merchant_pattern,
      amountCents: toSafeCents(r.amount_cents),
      lastAmountCents: r.last_amount_cents !== null ? toSafeCents(r.last_amount_cents) : null,
      dayOfMonth: Number(r.day_of_month),
      expenseAccountId: r.expense_account_id,
      expenseAccountName: r.expense_account_name,
      accountId: r.account_id ?? null,
      accountName: r.account_name ?? null,
      lastGeneratedCycle: r.last_generated_cycle ?? null,
      isActive: Boolean(r.is_active),
    })),
    expenseAccounts: allAccs.filter((a) => a.kind === 'expense' && a.isActive),
    allExpenseAccounts: allAccs.filter((a) => a.kind === 'expense'),
    paymentAccounts: allAccs.filter(
      (a) => (a.kind === 'asset' || a.kind === 'liability') && a.isActive,
    ),
    allPaymentAccounts: allAccs.filter((a) => a.kind === 'asset' || a.kind === 'liability'),
    sinkingFunds: sinkingFundsData.funds,
  };
}

export function createSettingsRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/settings
  router.get('/', accessAuth, async (c) => {
    const db = c.get('db');
    const payload = await loadSettingsPayload(db);
    return c.json(payload, 200);
  });

  // PUT /api/settings
  router.put('/', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = updateSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '設定參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const data = parsed.data;

    await db.transaction(async (tx) => {
      if (data.budgetSettings) {
        const sfCountRes = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM sinking_funds`,
        );
        const hasSinkingFunds = Number(sfCountRes.rows[0]?.cnt ?? 0) > 0;

        await tx.query(
          `INSERT INTO budget_settings (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents, updated_at)
           VALUES (1, $1, $2, $3, NOW())
           ON CONFLICT (id) DO UPDATE SET
             payday_of_month = EXCLUDED.payday_of_month,
             monthly_savings_goal_cents = EXCLUDED.monthly_savings_goal_cents,
             reserved_fund_cents = EXCLUDED.reserved_fund_cents,
             updated_at = NOW()`,
          [
            data.budgetSettings.paydayOfMonth,
            data.budgetSettings.monthlySavingsGoalCents,
            hasSinkingFunds ? 0 : data.budgetSettings.reservedFundCents,
          ],
        );

        if (hasSinkingFunds) {
          await syncReservedFundCentsTx(tx);
        }
      }

      if (data.createExpenseCategory) {
        const cat = data.createExpenseCategory;
        const paydayRes = await tx.query<{ payday_of_month: number }>(
          `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
        );
        const payday = Number(paydayRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);
        const { cycleKey } = getHkBillingCycle(payday);
        const catIcon = cat.icon?.trim() || '📌';

        const existing = await tx.query<{ id: string }>(
          `SELECT id FROM accounts WHERE kind = 'expense' AND LOWER(name) = LOWER($1) LIMIT 1`,
          [cat.name],
        );
        let accountId = existing.rows[0]?.id;
        if (accountId) {
          await tx.query(
            `UPDATE accounts
             SET is_active = TRUE,
                 icon = CASE WHEN icon = '' THEN $1 ELSE icon END
             WHERE id = $2`,
            [catIcon, accountId],
          );
        } else {
          const maxSortRes = await tx.query<{ max_sort: number }>(
            `SELECT COALESCE(MAX(sort_order), 0)::int AS max_sort
             FROM accounts
             WHERE kind = 'expense'`,
          );
          const nextSort = Number(maxSortRes.rows[0]?.max_sort ?? 0) + 1;
          const inserted = await tx.query<{ id: string }>(
            `INSERT INTO accounts (name, kind, sub_type, currency, icon, sort_order, balance_cents, is_active)
             VALUES ($1, 'expense', 'general', 'HKD', $2, $3, 0, TRUE)
             RETURNING id`,
            [cat.name, catIcon, nextSort],
          );
          accountId = inserted.rows[0]?.id;
        }

        if (accountId) {
          await tx.query(
            `INSERT INTO envelopes (expense_account_id, month_key, icon, allocated_cents, is_essential)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (expense_account_id, month_key) DO UPDATE SET
               icon = EXCLUDED.icon,
               allocated_cents = EXCLUDED.allocated_cents,
               is_essential = EXCLUDED.is_essential`,
            [accountId, cycleKey, catIcon, cat.allocatedCents ?? 0, cat.isEssential ?? false],
          );
        }
      }

      if (data.updateExpenseCategory) {
        const cat = data.updateExpenseCategory;
        const accRes = await tx.query<{
          id: string;
          name: string;
          kind: AccountKind;
          icon: string;
          is_active: boolean;
        }>(
          `SELECT id, name, kind, icon, is_active FROM accounts WHERE id = $1 LIMIT 1`,
          [cat.accountId],
        );
        const acc = accRes.rows[0];
        if (!acc) {
          throw new ApiError(404, '找不到指定支出分類');
        }
        if (acc.kind !== 'expense') {
          throw new ApiError(400, '指定帳戶非支出分類');
        }

        const nextName = cat.name !== undefined ? cat.name.trim() : acc.name;
        const nextIsActive = cat.isActive !== undefined ? cat.isActive : acc.is_active;

        if (acc.name === SYSTEM_UNCAT_ACCOUNT_NAME) {
          if (cat.name !== undefined && nextName !== acc.name) {
            throw new ApiError(400, `系統預設分類「${acc.name}」不可重新命名`);
          }
          if (cat.isActive === false) {
            throw new ApiError(400, `系統預設分類「${acc.name}」不可停用`);
          }
        }

        if (nextIsActive && (cat.name !== undefined || cat.isActive === true)) {
          const dup = await tx.query<{ id: string }>(
            `SELECT id FROM accounts
             WHERE kind = 'expense' AND LOWER(name) = LOWER($1) AND is_active = TRUE AND id <> $2
             LIMIT 1`,
            [nextName, cat.accountId],
          );
          if (dup.rows[0]) {
            throw new ApiError(409, `已存在相同名稱的活躍分類「${nextName}」`);
          }
        }

        const nextIcon = cat.icon !== undefined ? cat.icon.trim() : acc.icon;
        await tx.query(
          `UPDATE accounts SET name = $1, icon = $2, is_active = $3 WHERE id = $4`,
          [nextName, nextIcon, nextIsActive, cat.accountId],
        );

        if (
          cat.icon !== undefined ||
          cat.allocatedCents !== undefined ||
          cat.isEssential !== undefined
        ) {
          let monthKey = cat.monthKey;
          if (!monthKey) {
            const paydayRes = await tx.query<{ payday_of_month: number }>(
              `SELECT payday_of_month FROM budget_settings WHERE id = 1 LIMIT 1`,
            );
            const payday = Number(paydayRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);
            monthKey = getHkBillingCycle(payday).cycleKey;
          }

          const updateIcon = cat.icon !== undefined ? cat.icon.trim() : null;
          const insertIcon = updateIcon ?? (acc.icon || '📌');

          await tx.query(
            `INSERT INTO envelopes (expense_account_id, month_key, icon, allocated_cents, is_essential)
             VALUES ($1, $2, $3, COALESCE($4, 0), COALESCE($5, TRUE))
             ON CONFLICT (expense_account_id, month_key) DO UPDATE SET
               icon = COALESCE($6, envelopes.icon),
               allocated_cents = COALESCE($4, envelopes.allocated_cents),
               is_essential = COALESCE($5, envelopes.is_essential)`,
            [
              cat.accountId,
              monthKey,
              insertIcon,
              cat.allocatedCents ?? null,
              cat.isEssential ?? null,
              updateIcon,
            ],
          );
        }
      }

      if (data.reorderExpenseCategories) {
        const ids = data.reorderExpenseCategories;
        const check = await tx.query<{ id: string }>(
          `SELECT id FROM accounts WHERE id = ANY($1::uuid[]) AND kind = 'expense'`,
          [ids],
        );
        if (check.rows.length !== ids.length) {
          throw new ApiError(400, '部分指定分類不存在或非支出分類');
        }
        const orders = ids.map((_, idx) => idx + 1);
        await tx.query(
          `UPDATE accounts AS a
           SET sort_order = v.ord
           FROM UNNEST($1::uuid[], $2::int[]) AS v(id, ord)
           WHERE a.id = v.id`,
          [ids, orders],
        );
      }

      if (data.toggleAccountActive) {
        const accCheck = await tx.query<{ id: string; name: string }>(
          `SELECT id, name FROM accounts WHERE id = $1 LIMIT 1`,
          [data.toggleAccountActive.accountId],
        );
        const acc = accCheck.rows[0];
        if (!acc) {
          throw new ApiError(404, '找不到指定帳戶');
        }
        const systemNames = new Set<string>([
          SYSTEM_UNCAT_ACCOUNT_NAME,
          SYSTEM_REVENUE_ACCOUNT_NAME,
          SYSTEM_EQUITY_ADJUSTMENT_NAME,
        ]);
        if (systemNames.has(acc.name) && data.toggleAccountActive.isActive === false) {
          throw new ApiError(400, `系統預設帳戶「${acc.name}」不可停用`);
        }
        await tx.query(`UPDATE accounts SET is_active = $1 WHERE id = $2`, [
          data.toggleAccountActive.isActive,
          data.toggleAccountActive.accountId,
        ]);
      }

      if (data.envelopes) {
        for (const env of data.envelopes) {
          const iconParam = env.icon !== undefined ? env.icon.trim() : null;
          const isEssentialParam = env.isEssential ?? null;
          await tx.query(
            `INSERT INTO envelopes (expense_account_id, month_key, icon, allocated_cents, is_essential)
             VALUES ($1, $2, COALESCE($3, '📌'), $4, COALESCE($5, TRUE))
             ON CONFLICT (expense_account_id, month_key) DO UPDATE SET
               icon = COALESCE($3, envelopes.icon),
               allocated_cents = EXCLUDED.allocated_cents,
               is_essential = COALESCE($5, envelopes.is_essential)`,
            [
              env.expenseAccountId,
              env.monthKey,
              iconParam,
              env.allocatedCents,
              isEssentialParam,
            ],
          );
          if (iconParam !== null) {
            await tx.query(`UPDATE accounts SET icon = $1 WHERE id = $2`, [
              iconParam,
              env.expenseAccountId,
            ]);
          }
        }
      }

      if (data.upsertMerchantRule) {
        const mr = data.upsertMerchantRule;
        const expCheck = await tx.query<{ kind: AccountKind }>(
          `SELECT kind FROM accounts WHERE id = $1 LIMIT 1`,
          [mr.expenseAccountId],
        );
        if (!expCheck.rows[0] || expCheck.rows[0].kind !== 'expense') {
          throw new ApiError(400, '商戶規則必須指向有效的支出分類');
        }

        if (mr.id) {
          const upd = await tx.query<{ id: string }>(
            `UPDATE merchant_rules
             SET keyword = $1,
                 expense_account_id = $2,
                 priority = COALESCE($3, priority),
                 is_active = COALESCE($4, is_active)
             WHERE id = $5
             RETURNING id`,
            [mr.keyword, mr.expenseAccountId, mr.priority ?? null, mr.isActive ?? null, mr.id],
          );
          if (!upd.rows[0]) {
            throw new ApiError(404, '找不到指定商戶規則');
          }
        } else {
          await tx.query(
            `INSERT INTO merchant_rules (keyword, expense_account_id, priority, is_active)
             VALUES ($1, $2, $3, $4)`,
            [mr.keyword, mr.expenseAccountId, mr.priority ?? 50, mr.isActive ?? true],
          );
        }
      }

      if (data.deleteMerchantRuleId) {
        await tx.query(`DELETE FROM merchant_rules WHERE id = $1`, [data.deleteMerchantRuleId]);
      }

      if (data.upsertRecurringRule) {
        const rr = data.upsertRecurringRule;
        if (rr.expenseAccountId) {
          const expCheck = await tx.query<{ kind: AccountKind }>(
            `SELECT kind FROM accounts WHERE id = $1 LIMIT 1`,
            [rr.expenseAccountId],
          );
          if (!expCheck.rows[0] || expCheck.rows[0].kind !== 'expense') {
            throw new ApiError(400, '固定開支規則必須指向有效的支出分類');
          }
        }
        if (rr.accountId) {
          const payCheck = await tx.query<{ kind: AccountKind }>(
            `SELECT kind FROM accounts WHERE id = $1 LIMIT 1`,
            [rr.accountId],
          );
          if (
            !payCheck.rows[0] ||
            (payCheck.rows[0].kind !== 'asset' && payCheck.rows[0].kind !== 'liability')
          ) {
            throw new ApiError(400, '固定開支綁定付款帳戶必須為有效的資產或信用卡帳戶');
          }
        }
        const merchantPattern = rr.merchantPattern?.trim() ? rr.merchantPattern.trim() : null;
        const hasAccountIdField = rr.accountId !== undefined;

        if (rr.id) {
          const upd = await tx.query<{ id: string }>(
            `UPDATE recurring_rules
             SET title = $1,
                 merchant_pattern = $2,
                 amount_cents = $3,
                 last_amount_cents = COALESCE($4, last_amount_cents),
                 day_of_month = $5,
                 expense_account_id = $6,
                 is_active = COALESCE($7, is_active),
                 account_id = CASE WHEN $8 THEN $9::uuid ELSE account_id END
             WHERE id = $10
             RETURNING id`,
            [
              rr.title,
              merchantPattern,
              rr.amountCents,
              rr.lastAmountCents ?? null,
              rr.dayOfMonth,
              rr.expenseAccountId ?? null,
              rr.isActive ?? null,
              hasAccountIdField,
              rr.accountId ?? null,
              rr.id,
            ],
          );
          if (!upd.rows[0]) {
            throw new ApiError(404, '找不到指定固定開支規則');
          }
        } else {
          await tx.query(
            `INSERT INTO recurring_rules
               (title, merchant_pattern, amount_cents, last_amount_cents, day_of_month, expense_account_id, account_id, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              rr.title,
              merchantPattern,
              rr.amountCents,
              rr.lastAmountCents ?? rr.amountCents,
              rr.dayOfMonth,
              rr.expenseAccountId ?? null,
              rr.accountId ?? null,
              rr.isActive ?? true,
            ],
          );
        }
      }

      if (data.deleteRecurringRuleId) {
        await tx.query(`DELETE FROM recurring_rules WHERE id = $1`, [data.deleteRecurringRuleId]);
      }
    });

    const payload = await loadSettingsPayload(db);
    return c.json(payload, 200);
  });

  return router;
}
