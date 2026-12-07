import { Hono } from 'hono';
import { z } from 'zod';
import {
  createQuickTemplateSchema,
  toSafeCents,
  updateQuickTemplateSchema,
  type QuickTemplateDto,
  type TransactionKind,
} from '@ledgerflow/shared';
import type { RouteEnv } from './transactions.js';
import type { DbClient } from '../db/types.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';

const uuidParamSchema = z.string().uuid();

interface TemplateRow {
  id: string;
  title: string;
  icon: string;
  tx_kind: Exclude<TransactionKind, 'adjustment'>;
  merchant_name: string;
  amount_cents: string | null;
  account_id: string | null;
  account_name: string | null;
  counter_account_id: string | null;
  counter_account_name: string | null;
  expense_account_id: string | null;
  expense_account_name: string | null;
  note: string | null;
  exclude_from_budget: boolean;
  sort_order: number;
  created_at: string | Date;
}

function mapTemplateRow(r: TemplateRow): QuickTemplateDto {
  return {
    id: r.id,
    title: r.title,
    icon: r.icon || '⚡',
    txKind: r.tx_kind,
    merchantName: r.merchant_name,
    amountCents: r.amount_cents !== null ? toSafeCents(r.amount_cents) : null,
    accountId: r.account_id,
    accountName: r.account_name,
    counterAccountId: r.counter_account_id,
    counterAccountName: r.counter_account_name,
    expenseAccountId: r.expense_account_id,
    expenseAccountName: r.expense_account_name,
    note: r.note,
    excludeFromBudget: Boolean(r.exclude_from_budget),
    sortOrder: Number(r.sort_order ?? 0),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

async function listTemplates(db: DbClient): Promise<QuickTemplateDto[]> {
  const res = await db.query<TemplateRow>(
    `SELECT qt.id, qt.title, qt.icon, qt.tx_kind, qt.merchant_name, qt.amount_cents,
            qt.account_id, pa.name AS account_name,
            qt.counter_account_id, ca.name AS counter_account_name,
            qt.expense_account_id, ea.name AS expense_account_name,
            qt.note, qt.exclude_from_budget, qt.sort_order, qt.created_at
     FROM quick_templates qt
     LEFT JOIN accounts pa ON pa.id = qt.account_id
     LEFT JOIN accounts ca ON ca.id = qt.counter_account_id
     LEFT JOIN accounts ea ON ea.id = qt.expense_account_id
     ORDER BY qt.sort_order ASC, qt.created_at ASC`,
  );
  return res.rows.map(mapTemplateRow);
}

export function createTemplatesRoutes(getConfig: (c: any) => AppRuntimeConfig) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/templates
  router.get('/', accessAuth, async (c) => {
    const db = c.get('db');
    const templates = await listTemplates(db);
    return c.json({ templates }, 200);
  });

  // POST /api/templates
  router.post('/', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createQuickTemplateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? '範本格式錯誤', details: parsed.error.issues },
        400,
      );
    }
    const db = c.get('db');
    const d = parsed.data;
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO quick_templates
         (title, icon, tx_kind, merchant_name, amount_cents, account_id, counter_account_id,
          expense_account_id, note, exclude_from_budget, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        d.title,
        d.icon,
        d.txKind,
        d.merchantName,
        d.amountCents ?? null,
        d.accountId ?? null,
        d.counterAccountId ?? null,
        d.expenseAccountId ?? null,
        d.note?.trim() ? d.note.trim() : null,
        Boolean(d.excludeFromBudget),
        d.sortOrder,
      ],
    );

    const templates = await listTemplates(db);
    const created = templates.find((t) => t.id === inserted.rows[0]?.id) ?? null;
    return c.json({ template: created, templates }, 201);
  });

  // PATCH /api/templates/:id
  router.patch('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的範本識別碼格式 (UUID)' }, 400);
    }
    const id = idCheck.data;
    const body = await c.req.json().catch(() => null);
    const parsed = updateQuickTemplateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? '範本更新格式錯誤', details: parsed.error.issues },
        400,
      );
    }

    const db = c.get('db');
    const existingRes = await db.query<TemplateRow>(
      `SELECT * FROM quick_templates WHERE id = $1 LIMIT 1`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return c.json({ error: '找不到指定快捷範本' }, 404);
    }

    const d = parsed.data;
    await db.query(
      `UPDATE quick_templates
       SET title = $1,
           icon = $2,
           tx_kind = $3,
           merchant_name = $4,
           amount_cents = $5,
           account_id = $6,
           counter_account_id = $7,
           expense_account_id = $8,
           note = $9,
           exclude_from_budget = $10,
           sort_order = $11
       WHERE id = $12`,
      [
        d.title ?? existing.title,
        d.icon ?? existing.icon,
        d.txKind ?? existing.tx_kind,
        d.merchantName ?? existing.merchant_name,
        d.amountCents !== undefined ? d.amountCents : existing.amount_cents,
        d.accountId !== undefined ? d.accountId : existing.account_id,
        d.counterAccountId !== undefined ? d.counterAccountId : existing.counter_account_id,
        d.expenseAccountId !== undefined ? d.expenseAccountId : existing.expense_account_id,
        d.note !== undefined ? (d.note?.trim() ? d.note.trim() : null) : existing.note,
        d.excludeFromBudget !== undefined ? d.excludeFromBudget : existing.exclude_from_budget,
        d.sortOrder !== undefined ? d.sortOrder : existing.sort_order,
        id,
      ],
    );

    const templates = await listTemplates(db);
    const updated = templates.find((t) => t.id === id) ?? null;
    return c.json({ template: updated, templates }, 200);
  });

  // DELETE /api/templates/:id
  router.delete('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的範本識別碼格式 (UUID)' }, 400);
    }
    const id = idCheck.data;
    const db = c.get('db');
    const del = await db.query<{ id: string }>(
      `DELETE FROM quick_templates WHERE id = $1 RETURNING id`,
      [id],
    );
    if (!del.rows[0]) {
      return c.json({ error: '找不到指定快捷範本' }, 404);
    }
    const templates = await listTemplates(db);
    return c.json({ deleted: true, id, templates }, 200);
  });

  return router;
}
