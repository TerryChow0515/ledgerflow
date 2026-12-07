import { Hono } from 'hono';
import { z } from 'zod';
import {
  batchTransactionsSchema,
  confirmTransactionSchema,
  formatHkd,
  ingestTextSchema,
  manualBatchTransactionsSchema,
  manualTransactionSchema,
  updateTransactionSchema,
  webhookTransactionSchema,
} from '@ledgerflow/shared';
import type { DbClient } from '../db/types.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware, createWebhookAuthMiddleware } from '../middleware/auth.js';
import {
  batchTransactions,
  confirmTransaction,
  createManualBatchTransactions,
  createManualTransaction,
  createWebhookTransaction,
  deleteTransaction,
  updateTransaction,
} from '../services/ledger.js';
import { computeDashboardSummary } from '../services/metrics.js';
import { scheduleAutoOrphanCleanup } from '../services/receipt-cleanup.js';
import { materializeDueRecurringEntries } from '../services/recurring.js';
import type { ReceiptStore } from '../services/storage.js';
import { parseNotificationText } from '../services/text-parser.js';

const uuidParamSchema = z.string().uuid();

export interface RouteEnv {
  Variables: {
    db: DbClient;
  };
}

export function createTransactionsRoutes(
  getConfig: (c: any) => AppRuntimeConfig,
  resolveReceiptStore?: (c: any) => ReceiptStore | null,
  resolveDb?: (c: any) => Promise<{ db: DbClient; cleanup?: () => Promise<void> }>,
) {
  const router = new Hono<RouteEnv>();
  const webhookAuth = createWebhookAuthMiddleware(getConfig);
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // POST /api/transactions/webhook (iOS 捷徑即時入帳，Bearer Token 驗證)
  router.post('/webhook', webhookAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = webhookTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '請求參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const result = await createWebhookTransaction(db, parsed.data, 'ios_shortcut');
    const summary = await computeDashboardSummary(db);

    return c.json(
      {
        deduplicated: result.deduplicated,
        merchant: result.merchant,
        amountCents: result.amountCents,
        amountDisplay: formatHkd(result.amountCents),
        dailyAllowanceCents: summary.safeToSpend.dailyAllowanceCents,
        dailyAllowanceDisplay: formatHkd(summary.safeToSpend.dailyAllowanceCents),
        safeToSpendCents: summary.safeToSpend.safeToSpendCents,
        matchedRuleKeyword: result.matchedRuleKeyword,
        entry: result.entry,
      },
      result.deduplicated ? 200 : 201,
    );
  });

  // POST /api/transactions/ingest-text (銀行 Email / SMS 純文字自動解析入帳，Bearer Token 驗證)
  router.post('/ingest-text', webhookAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = ingestTextSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '純文字解析請求格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    let extracted;
    try {
      extracted = parseNotificationText(parsed.data.text, parsed.data.subject);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : '無法解析通知文字' },
        400,
      );
    }

    const db = c.get('db');
    const result = await createWebhookTransaction(
      db,
      {
        merchantName: extracted.merchantName,
        amountCents: extracted.amountCents,
        accountId: parsed.data.accountId,
        accountName: parsed.data.accountName || extracted.accountHint,
        externalRef: parsed.data.externalRef,
        occurredAt: parsed.data.occurredAt,
      },
      parsed.data.source ?? 'email_worker',
    );
    const summary = await computeDashboardSummary(db);

    return c.json(
      {
        deduplicated: result.deduplicated,
        merchant: result.merchant,
        amountCents: result.amountCents,
        amountDisplay: formatHkd(result.amountCents),
        dailyAllowanceCents: summary.safeToSpend.dailyAllowanceCents,
        dailyAllowanceDisplay: formatHkd(summary.safeToSpend.dailyAllowanceCents),
        safeToSpendCents: summary.safeToSpend.safeToSpendCents,
        matchedRuleKeyword: result.matchedRuleKeyword,
        parsed: extracted,
        entry: result.entry,
      },
      result.deduplicated ? 200 : 201,
    );
  });

  // POST /api/transactions/manual (手動記帳：支出 / 收入 / 轉帳還卡數 / AA 退款抵銷)
  router.post('/manual', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = manualTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '請求參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const entry = await createManualTransaction(db, parsed.data);
    const summary = await computeDashboardSummary(db);

    return c.json(
      {
        entry,
        dailyAllowanceCents: summary.safeToSpend.dailyAllowanceCents,
        dailyAllowanceDisplay: formatHkd(summary.safeToSpend.dailyAllowanceCents),
      },
      201,
    );
  });

  // POST /api/transactions/manual-batch (單一原子 Transaction 寫入 1..10 筆已確認草稿，供 AI 助手複合入帳使用)
  router.post('/manual-batch', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = manualBatchTransactionsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? '批量手動記帳參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const entries = await createManualBatchTransactions(db, parsed.data);
    const summary = await computeDashboardSummary(db);

    return c.json(
      {
        entries,
        dailyAllowanceCents: summary.safeToSpend.dailyAllowanceCents,
        dailyAllowanceDisplay: formatHkd(summary.safeToSpend.dailyAllowanceCents),
      },
      201,
    );
  });

  // POST /api/transactions/batch (原子批量刪除或修改，必須註冊在 /:id 之前)
  router.post('/batch', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = batchTransactionsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '批量操作參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const result = await batchTransactions(db, parsed.data);
    if (parsed.data.action === 'delete') {
      scheduleAutoOrphanCleanup(
        c,
        resolveReceiptStore,
        resolveDb,
        getConfig(c).receiptOrphanRetentionHours,
      );
    }
    return c.json(result, 200);
  });

  // POST /api/transactions/recurring/materialize (檢查並自動生成當期到期固定開支 pending_review 草稿，必須註冊在 /:id 之前)
  router.post('/recurring/materialize', accessAuth, async (c) => {
    const db = c.get('db');
    const result = await materializeDueRecurringEntries(db);
    return c.json(result, 200);
  });

  // PATCH /api/transactions/:id/confirm (審核待確認交易)
  router.patch('/:id/confirm', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的交易識別碼格式 (UUID)' }, 400);
    }
    const id = idCheck.data;
    const body = await c.req.json().catch(() => null);
    const parsed = confirmTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '審核參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    const result = await confirmTransaction(db, id, parsed.data);
    return c.json(result, 200);
  });

  // PATCH /api/transactions/:id (修改交易，先原子回滾再重寫)
  router.patch('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的交易識別碼格式 (UUID)' }, 400);
    }
    const id = idCheck.data;
    const body = await c.req.json().catch(() => null);
    const parsed = updateTransactionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: '更新參數格式錯誤', details: parsed.error.flatten() },
        400,
      );
    }

    const db = c.get('db');
    let previousReceiptKey: string | null = null;
    if (parsed.data.receiptKey !== undefined) {
      const oldRes = await db.query<{ receipt_key: string | null }>(
        `SELECT receipt_key FROM journal_entries WHERE id = $1 LIMIT 1`,
        [id],
      );
      previousReceiptKey = oldRes.rows[0]?.receipt_key ?? null;
    }

    const entry = await updateTransaction(db, id, parsed.data);
    if (
      parsed.data.receiptKey !== undefined &&
      previousReceiptKey &&
      previousReceiptKey !== entry.receiptKey
    ) {
      scheduleAutoOrphanCleanup(
        c,
        resolveReceiptStore,
        resolveDb,
        getConfig(c).receiptOrphanRetentionHours,
      );
    }
    return c.json({ entry }, 200);
  });

  // DELETE /api/transactions/:id (刪除交易並原子回滾帳戶餘額)
  router.delete('/:id', accessAuth, async (c) => {
    const idCheck = uuidParamSchema.safeParse(c.req.param('id'));
    if (!idCheck.success) {
      return c.json({ error: '無效的交易識別碼格式 (UUID)' }, 400);
    }
    const id = idCheck.data;
    const db = c.get('db');
    await deleteTransaction(db, id);
    scheduleAutoOrphanCleanup(
      c,
      resolveReceiptStore,
      resolveDb,
      getConfig(c).receiptOrphanRetentionHours,
    );
    return c.json({ deleted: true, id }, 200);
  });

  return router;
}
