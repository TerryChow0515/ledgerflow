import { Hono } from 'hono';
import {
  centsToDecimalString,
  csvImportCommitSchema,
  csvImportPreviewSchema,
  formatHkDateTime,
  getHkBillingCycleByOffset,
  getHkDateParts,
  orphanCleanupRequestSchema,
  toSafeCents,
} from '@ledgerflow/shared';
import { DEFAULT_PAYDAY_OF_MONTH } from '../../db/seed-data.js';
import type { RouteEnv } from './transactions.js';
import type { DbClient } from '../db/types.js';
import type { AppRuntimeConfig } from '../middleware/auth.js';
import { createAccessAuthMiddleware } from '../middleware/auth.js';
import { commitBackupRestore, previewBackupRestore } from '../services/backup-restore.js';
import { commitCsvImport, previewCsvImport } from '../services/csv-import.js';
import { fetchEntriesWithLines } from '../services/ledger.js';
import { cleanupOrphanReceipts, scheduleAutoOrphanCleanup } from '../services/receipt-cleanup.js';
import type { ReceiptStore } from '../services/storage.js';

const NEGATIVE_NUMBER_RE = /^-\d+(\.\d+)?$/;

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const str =
    /^[=+\-@\t\r]/.test(raw) && !NEGATIVE_NUMBER_RE.test(raw)
      ? `'${raw}`
      : raw;
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const TX_KIND_LABEL: Record<string, string> = {
  expense: '支出',
  income: '收入',
  transfer: '轉帳',
  refund: 'AA退款',
  adjustment: '校準',
};

export function createDataRoutes(
  getConfig: (c: any) => AppRuntimeConfig,
  resolveReceiptStore?: (c: any) => ReceiptStore | null,
  resolveDb?: (c: any) => Promise<{ db: DbClient; cleanup?: () => Promise<void> }>,
) {
  const router = new Hono<RouteEnv>();
  const accessAuth = createAccessAuthMiddleware(getConfig);

  // GET /api/data/export?format=csv|json&scope=all|cycle&cycleOffset=0
  router.get('/export', accessAuth, async (c) => {
    const db = c.get('db');
    const format = (c.req.query('format') ?? 'csv').toLowerCase();
    const scope = (c.req.query('scope') ?? 'all').toLowerCase();
    const rawOffset = c.req.query('cycleOffset');
    const cycleOffset = rawOffset !== undefined && rawOffset !== '' ? Number(rawOffset) : 0;

    if (format !== 'csv' && format !== 'json') {
      return c.json({ error: 'format 僅支援 csv 或 json' }, 400);
    }
    if (scope !== 'all' && scope !== 'cycle') {
      return c.json({ error: 'scope 僅支援 all 或 cycle' }, 400);
    }
    if (!Number.isInteger(cycleOffset)) {
      return c.json({ error: 'cycleOffset 必須為整數' }, 400);
    }

    const budgetRes = await db.query<{
      payday_of_month: number;
      monthly_savings_goal_cents: string;
      reserved_fund_cents: string;
      updated_at: string | Date;
    }>(`SELECT * FROM budget_settings WHERE id = 1 LIMIT 1`);
    const payday = Number(budgetRes.rows[0]?.payday_of_month ?? DEFAULT_PAYDAY_OF_MONTH);

    let whereSql = '';
    const params: unknown[] = [];
    let fileSuffix = 'all';

    if (scope === 'cycle') {
      const cycle = getHkBillingCycleByOffset(payday, Math.max(-24, Math.min(0, cycleOffset)));
      whereSql = `WHERE occurred_at >= $1 AND occurred_at < $2`;
      params.push(cycle.startIso, cycle.endExclusiveIso);
      fileSuffix = `cycle-${cycle.cycleKey}`;
    }

    const idsRes = await db.query<{ id: string }>(
      `SELECT id FROM journal_entries ${whereSql} ORDER BY occurred_at DESC, created_at DESC`,
      params,
    );
    const entryIds = idsRes.rows.map((r) => r.id);
    const entries = await fetchEntriesWithLines(db, entryIds);
    const todayKey = getHkDateParts().dateKey;

    if (format === 'json') {
      const [
        accountsRes,
        envelopesRes,
        merchantRulesRes,
        recurringRes,
        templatesRes,
        sinkingFundsRes,
        sinkingFundEventsRes,
        aaReceivablesRes,
        entryTagsRes,
      ] = await Promise.all([
        db.query(`SELECT * FROM accounts ORDER BY kind ASC, sort_order ASC, name ASC`),
        db.query(`SELECT * FROM envelopes ORDER BY month_key DESC`),
        db.query(`SELECT * FROM merchant_rules ORDER BY priority ASC, keyword ASC`),
        db.query(`SELECT * FROM recurring_rules ORDER BY day_of_month ASC, title ASC`),
        db.query(`SELECT * FROM quick_templates ORDER BY sort_order ASC, created_at ASC`),
        db.query(
          `SELECT id, name, icon, color, target_amount_cents, current_amount_cents,
                  TO_CHAR(target_date, 'YYYY-MM-DD') AS target_date,
                  is_active, sort_order, created_at, updated_at
           FROM sinking_funds
           ORDER BY is_active DESC, sort_order ASC, created_at ASC`,
        ),
        db.query(
          `SELECT id, fund_id, event_type, amount_cents, note, created_at
           FROM sinking_fund_events
           ORDER BY created_at DESC, id DESC`,
        ),
        scope === 'all'
          ? db.query(`SELECT * FROM aa_receivables ORDER BY created_at DESC`)
          : entryIds.length > 0
            ? db.query(
                `SELECT * FROM aa_receivables WHERE source_entry_id = ANY($1::uuid[]) ORDER BY created_at DESC`,
                [entryIds],
              )
            : Promise.resolve({ rows: [] }),
        scope === 'all'
          ? db.query(`SELECT entry_id, tag, created_at FROM entry_tags ORDER BY created_at ASC, tag ASC`)
          : entryIds.length > 0
            ? db.query(
                `SELECT entry_id, tag, created_at FROM entry_tags WHERE entry_id = ANY($1::uuid[]) ORDER BY created_at ASC, tag ASC`,
                [entryIds],
              )
            : Promise.resolve({ rows: [] }),
      ]);

      const payload = {
        exportedAt: new Date().toISOString(),
        version: '1.4',
        schemaVersion: '1.5',
        scope,
        budgetSettings: budgetRes.rows[0]
          ? {
              paydayOfMonth: payday,
              monthlySavingsGoalCents: toSafeCents(budgetRes.rows[0].monthly_savings_goal_cents),
              reservedFundCents: toSafeCents(budgetRes.rows[0].reserved_fund_cents),
            }
          : null,
        accounts: accountsRes.rows,
        envelopes: envelopesRes.rows,
        merchantRules: merchantRulesRes.rows,
        recurringRules: recurringRes.rows,
        quickTemplates: templatesRes.rows,
        sinkingFunds: sinkingFundsRes.rows,
        sinkingFundEvents: sinkingFundEventsRes.rows,
        aaReceivables: aaReceivablesRes.rows,
        entryTags: entryTagsRes.rows,
        entryCount: entries.length,
        entries,
      };

      const filename = `ledgerflow-backup-${fileSuffix}-${todayKey}.json`;
      return new Response(JSON.stringify(payload, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // UTF-8 BOM CSV (Excel / Apple Numbers 開啟繁體中文絕不亂碼)
    const header = [
      '日期時間(HK)',
      '交易類型',
      '商戶',
      '原幣',
      '原幣金額',
      '匯率',
      '港幣金額(HKD)',
      '付款/入帳帳戶',
      '分類/對方帳戶',
      '是否拆帳',
      '拆帳明細',
      '計入收支',
      '備註',
      '來源',
      '狀態',
      '標籤',
    ];

    const lines: string[] = [header.map(escapeCsvCell).join(',')];

    for (const e of entries) {
      const payLine =
        e.txKind === 'transfer'
          ? e.lines.find((l) => l.side === 'credit')
          : e.lines.find((l) => l.accountKind === 'asset' || l.accountKind === 'liability');
      const counterLine =
        e.txKind === 'transfer' ? e.lines.find((l) => l.side === 'debit') : undefined;
      const expLines = e.lines.filter((l) => l.accountKind === 'expense');
      const revLine = e.lines.find((l) => l.accountKind === 'revenue');

      const categoryOrCounter =
        e.txKind === 'transfer'
          ? counterLine?.accountName ?? ''
          : e.txKind === 'income'
            ? revLine?.accountName ?? '收入'
            : expLines.map((l) => l.accountName).join(' + ');

      const splitDetail = e.isSplit
        ? expLines
            .map(
              (l) =>
                `${l.accountName}:${centsToDecimalString(Math.abs(l.deltaCents))}${
                  l.note ? `(${l.note})` : ''
                }`,
            )
            .join(' | ')
        : '';

      const signedHkd =
        e.txKind === 'expense'
          ? `-${centsToDecimalString(e.amountCents)}`
          : centsToDecimalString(e.amountCents);

      const row = [
        formatHkDateTime(e.occurredAt),
        TX_KIND_LABEL[e.txKind] ?? e.txKind,
        e.merchantName,
        e.originalCurrency,
        e.originalAmountCents !== null ? centsToDecimalString(e.originalAmountCents) : centsToDecimalString(e.amountCents),
        e.fxRate,
        signedHkd,
        payLine?.accountName ?? '',
        categoryOrCounter,
        e.isSplit ? '是' : '否',
        splitDetail,
        e.excludeFromBudget ? '否' : '是',
        e.note ?? '',
        e.source,
        e.status,
        e.tags?.join(' ') ?? '',
      ];
      lines.push(row.map(escapeCsvCell).join(','));
    }

    const bomCsv = `\uFEFF${lines.join('\r\n')}`;
    const filename = `ledgerflow-export-${fileSuffix}-${todayKey}.csv`;

    return new Response(bomCsv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // POST /api/data/import-csv/preview
  router.post('/import-csv/preview', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = csvImportPreviewSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? 'CSV 預覽參數錯誤', details: parsed.error.issues },
        400,
      );
    }
    const db = c.get('db');
    const preview = await previewCsvImport(db, parsed.data.accountId, parsed.data.csvText);
    return c.json(preview, 200);
  });

  // POST /api/data/import-csv/commit
  router.post('/import-csv/commit', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = csvImportCommitSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? 'CSV 匯入參數錯誤', details: parsed.error.issues },
        400,
      );
    }
    const db = c.get('db');
    const result = await commitCsvImport(db, parsed.data);
    return c.json(result, 201);
  });

  // POST /api/data/restore/preview
  router.post('/restore/preview', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body) {
      return c.json({ error: '請提供有效的 JSON 備份檔案內容' }, 400);
    }
    const db = c.get('db');
    const preview = await previewBackupRestore(db, body);
    return c.json(preview, 200);
  });

  // POST /api/data/restore/commit
  router.post('/restore/commit', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body) {
      return c.json({ error: '請提供有效的 JSON 備份檔案內容' }, 400);
    }
    const db = c.get('db');
    const result = await commitBackupRestore(db, body);
    scheduleAutoOrphanCleanup(
      c,
      resolveReceiptStore,
      resolveDb,
      getConfig(c).receiptOrphanRetentionHours,
    );
    return c.json(result, 200);
  });

  // POST /api/data/receipts/cleanup
  router.post('/receipts/cleanup', accessAuth, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = orphanCleanupRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? '孤兒收據清理參數格式錯誤',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const store = resolveReceiptStore ? resolveReceiptStore(c) : null;
    if (!store) {
      return c.json({ error: '尚未設定 Neon Object Storage 憑證，無法執行收據清理' }, 503);
    }

    const db = c.get('db');
    const result = await cleanupOrphanReceipts(db, store, parsed.data);
    return c.json(result, 200);
  });

  return router;
}
