import { Hono } from 'hono';
import { z } from 'zod';
import {
  fromHkDateTimeLocalValue,
  normalizeTag,
  toSafeCents,
  type AccountDto,
  type AccountKind,
  type AccountSubType,
  type LedgerResponseDto,
} from '@ledgerflow/shared';
import type { RouteEnv } from './transactions.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import { fetchEntriesWithLines } from '../services/ledger.js';

const ledgerQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['pending_review', 'confirmed', 'reconciled']).optional(),
  txKind: z.enum(['expense', 'income', 'transfer', 'refund', 'adjustment']).optional(),
  accountId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
  excludeFromBudget: z.enum(['true', 'false']).optional(),
  isSplit: z.enum(['true', 'false']).optional(),
  minAmountCents: z.coerce.number().int('最低金額須為整數分').min(0, '最低金額不可為負數').optional(),
  maxAmountCents: z.coerce.number().int('最高金額須為整數分').min(0, '最高金額不可為負數').optional(),
  hasReceipt: z.enum(['true', 'false']).optional(),
  tag: z.string().trim().max(40).optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dateFrom 格式須為 YYYY-MM-DD').optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dateTo 格式須為 YYYY-MM-DD').optional(),
});

function nonEmptyQuery(val: string | undefined): string | undefined {
  const trimmed = val?.trim();
  return trimmed ? trimmed : undefined;
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function createLedgerRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/ledger?q=...&status=...&txKind=...&accountId=...&categoryId=...&excludeFromBudget=...&isSplit=...&dateFrom=...&dateTo=...&limit=100&offset=0
  router.get('/', accessAuth, async (c) => {
    const db = c.get('db');

    const rawQuery = {
      q: nonEmptyQuery(c.req.query('q')),
      status: nonEmptyQuery(c.req.query('status')),
      txKind: nonEmptyQuery(c.req.query('txKind')),
      accountId: nonEmptyQuery(c.req.query('accountId')),
      categoryId: nonEmptyQuery(c.req.query('categoryId')),
      excludeFromBudget: nonEmptyQuery(c.req.query('excludeFromBudget')),
      isSplit: nonEmptyQuery(c.req.query('isSplit')),
      minAmountCents: nonEmptyQuery(c.req.query('minAmountCents')),
      maxAmountCents: nonEmptyQuery(c.req.query('maxAmountCents')),
      hasReceipt: nonEmptyQuery(c.req.query('hasReceipt')),
      tag: nonEmptyQuery(c.req.query('tag')),
      dateFrom: nonEmptyQuery(c.req.query('dateFrom')),
      dateTo: nonEmptyQuery(c.req.query('dateTo')),
    };

    const parsedQuery = ledgerQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      return c.json(
        { error: '帳本查詢參數格式錯誤', details: parsedQuery.error.flatten() },
        400,
      );
    }

    const qData = parsedQuery.data;
    if (
      qData.minAmountCents !== undefined &&
      qData.maxAmountCents !== undefined &&
      qData.minAmountCents > qData.maxAmountCents
    ) {
      return c.json({ error: '最低金額不可大於最高金額' }, 400);
    }
    let dateFromIso: string | undefined;
    let dateToExclusiveIso: string | undefined;

    try {
      if (qData.dateFrom) {
        dateFromIso = fromHkDateTimeLocalValue(`${qData.dateFrom}T00:00`);
      }
      if (qData.dateTo) {
        const endStartIso = fromHkDateTimeLocalValue(`${qData.dateTo}T00:00`);
        dateToExclusiveIso = new Date(
          new Date(endStartIso).getTime() + 24 * 60 * 60 * 1000,
        ).toISOString();
      }
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '無效的日期篩選範圍' },
        400,
      );
    }

    const limitParam = Number(c.req.query('limit') ?? 100);
    const limit = Number.isFinite(limitParam)
      ? Math.max(1, Math.min(500, Math.trunc(limitParam)))
      : 100;

    const offsetParam = Number(c.req.query('offset') ?? 0);
    const offset = Number.isFinite(offsetParam) ? Math.max(0, Math.trunc(offsetParam)) : 0;

    const accountsRes = await db.query<{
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
       ORDER BY sort_order ASC, created_at ASC, name ASC`,
    );

    const allAccounts: AccountDto[] = accountsRes.rows.map((r) => {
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
    });

    const assetAccounts = allAccounts.filter((a) => a.kind === 'asset' && a.isActive);
    const liabilityAccounts = allAccounts.filter((a) => a.kind === 'liability' && a.isActive);
    const archivedAccounts = allAccounts.filter(
      (a) => (a.kind === 'asset' || a.kind === 'liability') && !a.isActive,
    );
    const expenseAccounts = allAccounts.filter((a) => a.kind === 'expense' && a.isActive);
    const revenueAccounts = allAccounts.filter((a) => a.kind === 'revenue' && a.isActive);

    const liquidAssetsCents = assetAccounts.reduce((acc, a) => acc + a.balanceCents, 0);
    const creditDebtCents = liabilityAccounts.reduce((acc, a) => acc + a.balanceCents, 0);

    const conditions: string[] = [];
    const params: unknown[] = [];
    const addParam = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    if (qData.q) {
      const p = addParam(`%${escapeIlikePattern(qData.q)}%`);
      conditions.push(
        `(je.merchant_name ILIKE ${p} ESCAPE '\\' OR COALESCE(je.note, '') ILIKE ${p} ESCAPE '\\' OR EXISTS (SELECT 1 FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = je.id AND a.name ILIKE ${p} ESCAPE '\\'))`,
      );
    }

    if (qData.status) {
      const p = addParam(qData.status);
      conditions.push(`je.status = ${p}`);
    }

    if (qData.txKind) {
      const p = addParam(qData.txKind);
      conditions.push(`je.tx_kind = ${p}`);
    }

    if (qData.accountId) {
      const p = addParam(qData.accountId);
      conditions.push(
        `EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.entry_id = je.id AND jl.account_id = ${p})`,
      );
    }

    if (qData.categoryId) {
      const p = addParam(qData.categoryId);
      conditions.push(
        `EXISTS (SELECT 1 FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = je.id AND a.kind = 'expense' AND jl.account_id = ${p})`,
      );
    }

    if (qData.excludeFromBudget !== undefined) {
      const p = addParam(qData.excludeFromBudget === 'true');
      conditions.push(`je.exclude_from_budget = ${p}`);
    }

    if (qData.isSplit !== undefined) {
      const splitCountExpr = `(SELECT COUNT(*) FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = je.id AND a.kind = 'expense')`;
      conditions.push(qData.isSplit === 'true' ? `${splitCountExpr} >= 2` : `${splitCountExpr} < 2`);
    }

    if (qData.minAmountCents !== undefined) {
      const p = addParam(qData.minAmountCents);
      conditions.push(`je.amount_cents >= ${p}`);
    }

    if (qData.maxAmountCents !== undefined) {
      const p = addParam(qData.maxAmountCents);
      conditions.push(`je.amount_cents <= ${p}`);
    }

    if (qData.hasReceipt !== undefined) {
      conditions.push(
        qData.hasReceipt === 'true' ? 'je.receipt_key IS NOT NULL' : 'je.receipt_key IS NULL',
      );
    }

    if (qData.tag !== undefined) {
      const normalizedTag = normalizeTag(qData.tag);
      if (normalizedTag) {
        const p = addParam(normalizedTag);
        conditions.push(
          `EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = je.id AND LOWER(et.tag) = LOWER(${p}))`,
        );
      }
    }

    if (dateFromIso) {
      const p = addParam(dateFromIso);
      conditions.push(`je.occurred_at >= ${p}`);
    }

    if (dateToExclusiveIso) {
      const p = addParam(dateToExclusiveIso);
      conditions.push(`je.occurred_at < ${p}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await db.query<{ total_count: number }>(
      `SELECT COUNT(*)::int AS total_count
       FROM journal_entries je
       ${whereClause}`,
      params,
    );
    const totalCount = Number(countRes.rows[0]?.total_count ?? 0);

    const limitPlaceholder = `$${params.length + 1}`;
    const offsetPlaceholder = `$${params.length + 2}`;
    const idRes = await db.query<{ id: string }>(
      `SELECT je.id
       FROM journal_entries je
       ${whereClause}
       ORDER BY je.occurred_at DESC, je.created_at DESC
       LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
      [...params, limit, offset],
    );

    const entryIds = idRes.rows.map((r) => r.id);
    const [entries, availableTagsRes] = await Promise.all([
      fetchEntriesWithLines(db, entryIds),
      db.query<{ tag: string }>(`SELECT DISTINCT tag FROM entry_tags ORDER BY tag ASC`),
    ]);

    const payload: LedgerResponseDto = {
      assetAccounts,
      liabilityAccounts,
      archivedAccounts,
      expenseAccounts,
      revenueAccounts,
      liquidAssetsCents,
      creditDebtCents,
      netWorthCents: liquidAssetsCents - creditDebtCents,
      totalCount,
      availableTags: availableTagsRes.rows.map((r) => r.tag),
      entries,
    };

    return c.json(payload, 200);
  });

  return router;
}
