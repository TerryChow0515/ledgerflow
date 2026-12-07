import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  getHkBillingCycle,
  getHkBillingCycleByOffset,
  getNextMonthlyDayCountdown,
  normalizeTag,
  normalizeTags,
  resolveBillingCycleDueDateKey,
  toSafeCents,
  type AaReceivableDto,
  type AccountDto,
  type AnalyticsResponseDto,
  type AnnualSummaryResponseDto,
  type BackupRestoreCommitResultDto,
  type BackupRestorePreviewDto,
  type DashboardSummaryDto,
  type JournalEntryDto,
  type LedgerResponseDto,
  type SettingsResponseDto,
  type TagBreakdownDto,
} from '@ledgerflow/shared';
import { seedDatabase } from '../db/seed-data.js';
import { createApp } from '../src/app.js';
import { createPgliteDbClient, loadSchemaSql } from '../src/db/node-client.js';
import type { DbClient } from '../src/db/types.js';
import { computePhase1Alerts } from '../src/services/alerts.js';
import { computeAnnualSummary } from '../src/services/analytics.js';
import { computeDashboardSummary } from '../src/services/metrics.js';
import { materializeDueRecurringEntries } from '../src/services/recurring.js';
import { createMemoryReceiptStore } from '../src/services/storage.js';

const TEST_WEBHOOK_SECRET = 'v1-6-test-webhook-secret-2026';

async function assertDoubleEntryAndBalanceInvariants(db: DbClient): Promise<void> {
  const accMismatch = await db.query<{
    id: string;
    name: string;
    balance_cents: string;
    lines_sum: string;
  }>(
    `SELECT a.id, a.name, a.balance_cents::text, COALESCE(SUM(jl.delta_cents), 0)::text AS lines_sum
     FROM accounts a
     LEFT JOIN journal_lines jl ON jl.account_id = a.id
     GROUP BY a.id, a.name, a.balance_cents
     HAVING a.balance_cents <> COALESCE(SUM(jl.delta_cents), 0)`,
  );
  expect(accMismatch.rows).toEqual([]);

  const unbalancedAdjustment = await db.query<{ id: string; net_delta: string }>(
    `SELECT je.id, COALESCE(SUM(jl.delta_cents), 0)::text AS net_delta
     FROM journal_entries je
     JOIN journal_lines jl ON jl.entry_id = je.id
     WHERE je.tx_kind = 'adjustment'
     GROUP BY je.id
     HAVING COALESCE(SUM(jl.delta_cents), 0) <> 0`,
  );
  expect(unbalancedAdjustment.rows).toEqual([]);

  const unbalancedTransfer = await db.query<{ id: string; net_delta: string }>(
    `SELECT je.id,
            COALESCE(SUM(CASE WHEN a.kind = 'liability' THEN -jl.delta_cents ELSE jl.delta_cents END), 0)::text AS net_delta
     FROM journal_entries je
     JOIN journal_lines jl ON jl.entry_id = je.id
     JOIN accounts a ON a.id = jl.account_id
     WHERE je.tx_kind = 'transfer'
     GROUP BY je.id
     HAVING COALESCE(SUM(CASE WHEN a.kind = 'liability' THEN -jl.delta_cents ELSE jl.delta_cents END), 0) <> 0`,
  );
  expect(unbalancedTransfer.rows).toEqual([]);

  const badExpense = await db.query<{ id: string; amount_cents: string; exp_sum: string }>(
    `SELECT je.id, je.amount_cents::text,
            COALESCE(SUM(CASE WHEN a.kind = 'expense' THEN jl.delta_cents ELSE 0 END), 0)::text AS exp_sum
     FROM journal_entries je
     JOIN journal_lines jl ON jl.entry_id = je.id
     JOIN accounts a ON a.id = jl.account_id
     WHERE je.tx_kind = 'expense'
     GROUP BY je.id, je.amount_cents
     HAVING COALESCE(SUM(CASE WHEN a.kind = 'expense' THEN jl.delta_cents ELSE 0 END), 0) <> je.amount_cents`,
  );
  expect(badExpense.rows).toEqual([]);

  const badRefund = await db.query<{ id: string; amount_cents: string; exp_sum: string }>(
    `SELECT je.id, je.amount_cents::text,
            COALESCE(SUM(CASE WHEN a.kind = 'expense' THEN jl.delta_cents ELSE 0 END), 0)::text AS exp_sum
     FROM journal_entries je
     JOIN journal_lines jl ON jl.entry_id = je.id
     JOIN accounts a ON a.id = jl.account_id
     WHERE je.tx_kind = 'refund'
     GROUP BY je.id, je.amount_cents
     HAVING COALESCE(SUM(CASE WHEN a.kind = 'expense' THEN jl.delta_cents ELSE 0 END), 0) <> -je.amount_cents`,
  );
  expect(badRefund.rows).toEqual([]);
}

async function createIsolatedAppEnv(options?: { now?: Date }) {
  const isoDb = await createPgliteDbClient();
  const schemaSql = await loadSchemaSql();
  await isoDb.execRaw!(schemaSql);
  const seed = await seedDatabase(isoDb, options?.now ? { now: options.now } : undefined);
  const receiptStore = createMemoryReceiptStore();
  const isoApp = createApp({
    async resolveDb() {
      return { db: isoDb };
    },
    resolveConfig() {
      return {
        webhookSecret: TEST_WEBHOOK_SECRET,
        devBypassAuth: true,
        allowedEmails: [],
      };
    },
    resolveReceiptStore() {
      return receiptStore;
    },
  });

  async function reqJson<T = any>(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; data: T }> {
    const res = await isoApp.request(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  return {
    db: isoDb,
    app: isoApp,
    accountsByName: seed.accountsByName,
    receiptStore,
    reqJson,
  };
}

describe('智帳通 LedgerFlow v1.6 — U1–U7 完整自動化驗收與回歸測試套件', () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let accountsByName: Record<string, string>;

  async function apiJson<T = any>(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; data: T }> {
    const res = await app.request(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  async function getAccountBalance(accountId: string): Promise<number> {
    const res = await db.query<{ balance_cents: string }>(
      `SELECT balance_cents FROM accounts WHERE id = $1`,
      [accountId],
    );
    return toSafeCents(res.rows[0]?.balance_cents ?? 0);
  }

  async function countJournalEntries(): Promise<number> {
    const res = await db.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM journal_entries`);
    return Number(res.rows[0]?.cnt ?? 0);
  }

  beforeAll(async () => {
    db = await createPgliteDbClient();
    const schemaSql = await loadSchemaSql();
    await db.execRaw!(schemaSql);
    const seed = await seedDatabase(db);
    accountsByName = seed.accountsByName;

    app = createApp({
      async resolveDb() {
        return { db };
      },
      resolveConfig() {
        return {
          webhookSecret: TEST_WEBHOOK_SECRET,
          devBypassAuth: true,
          allowedEmails: [],
        };
      },
      resolveReceiptStore() {
        return createMemoryReceiptStore();
      },
    });

    const openingBalances: Array<[string, number]> = [
      ['ckc_中國銀行', 3_000_000],
      ['ckc_octopus', 50_000],
      ['ckc_Payme', 200_000],
      ['ckc_銀包', 100_000],
      ['Mox 信用卡', 150_000],
    ];
    for (const [name, cents] of openingBalances) {
      const res = await apiJson(`/api/accounts/${accountsByName[name]!}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({
          actualBalanceCents: cents,
          mode: 'adjustment',
          note: 'v1.6 測試期初餘額',
        }),
      });
      expect(res.status).toBe(200);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 30));
    await db.close?.();
  });

  // =========================================================================
  // U1. Offline Idempotency (clientDedupeKey)
  // =========================================================================
  describe('U1 離線記帳冪等去重 (clientDedupeKey)', () => {
    it('重複發送相同 clientDedupeKey 的 POST /manual 與 POST /manual-batch：回傳既有分錄且零重複扣款、零重複標籤與零重複 AA 待收款', async () => {
      const paymeId = accountsByName['ckc_Payme']!;
      const diningId = accountsByName['餐飲']!;
      const snackId = accountsByName['零食']!;

      const entriesBefore = await countJournalEntries();
      const paymeBefore = await getAccountBalance(paymeId);

      const dedupeKey1 = 'offline-queue-entry-2026-u1-001';
      const payload1 = {
        txKind: 'expense',
        merchantName: '離線茶記午餐',
        amountCents: 18_000,
        accountId: paymeId,
        expenseAccountId: diningId,
        clientDedupeKey: dedupeKey1,
        tags: ['#離線測試', '午餐'],
        aaReceivables: [{ counterpartyName: '阿明', amountCents: 9_000, note: 'AA 午餐' }],
      };

      const firstRes = await apiJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify(payload1),
      });
      expect(firstRes.status).toBe(201);
      const createdEntryId = firstRes.data.entry.id;
      expect(firstRes.data.entry.tags).toEqual(['午餐', '離線測試']);

      // 重複發送相同 clientDedupeKey
      const retryRes = await apiJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify(payload1),
      });
      expect(retryRes.status).toBe(201);
      expect(retryRes.data.entry.id).toBe(createdEntryId);
      expect(await countJournalEntries()).toBe(entriesBefore + 1);
      expect(await getAccountBalance(paymeId)).toBe(paymeBefore - 18_000);

      // 驗證標籤與 AA 待收款無重複
      const tagRows = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM entry_tags WHERE entry_id = $1`,
        [createdEntryId],
      );
      expect(Number(tagRows.rows[0]?.cnt)).toBe(2);

      const aaRows = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM aa_receivables WHERE source_entry_id = $1`,
        [createdEntryId],
      );
      expect(Number(aaRows.rows[0]?.cnt)).toBe(1);

      // /manual-batch 包含已同步之 dedupeKey1 及全新 dedupeKey2
      const dedupeKey2 = 'offline-queue-entry-2026-u1-002';
      const batchPayload = {
        entries: [
          payload1,
          {
            txKind: 'expense',
            merchantName: '離線手搖飲品',
            amountCents: 4_200,
            accountId: paymeId,
            expenseAccountId: snackId,
            clientDedupeKey: dedupeKey2,
            tags: ['飲品'],
          },
        ],
      };

      const batch1 = await apiJson<{ entries: JournalEntryDto[] }>('/api/transactions/manual-batch', {
        method: 'POST',
        body: JSON.stringify(batchPayload),
      });
      expect(batch1.status).toBe(201);
      expect(batch1.data.entries).toHaveLength(2);
      expect(batch1.data.entries[0]!.id).toBe(createdEntryId);
      const secondEntryId = batch1.data.entries[1]!.id;
      expect(secondEntryId).not.toBe(createdEntryId);

      // 再次重播整個 batch
      const batch2 = await apiJson<{ entries: JournalEntryDto[] }>('/api/transactions/manual-batch', {
        method: 'POST',
        body: JSON.stringify(batchPayload),
      });
      expect(batch2.status).toBe(201);
      expect(batch2.data.entries.map((e) => e.id)).toEqual([createdEntryId, secondEntryId]);
      expect(await countJournalEntries()).toBe(entriesBefore + 2);
      expect(await getAccountBalance(paymeId)).toBe(paymeBefore - 18_000 - 4_200);

      // 無效 clientDedupeKey（太短或包含非法字元）必須回傳 400
      const invalidKeyRes = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: '無效 Key',
          amountCents: 1_000,
          accountId: paymeId,
          expenseAccountId: diningId,
          clientDedupeKey: 'bad key!',
        }),
      });
      expect(invalidKeyRes.status).toBe(400);

      await assertDoubleEntryAndBalanceInvariants(db);
    });
  });

  // =========================================================================
  // U2. Tags & Cross-Category Stats
  // =========================================================================
  describe('U2 #標籤 (Tags) 與跨分類／專案統計', () => {
    it('標籤正規化與大小寫不敏感去重、更新、/api/ledger?tag= 篩選及 /api/dashboard/analytics & /tags 統計', async () => {
      const env = await createIsolatedAppEnv();
      try {
        const moxId = env.accountsByName['Mox 信用卡']!;
        const paymeId = env.accountsByName['ckc_Payme']!;
        const diningId = env.accountsByName['餐飲']!;
        const transportId = env.accountsByName['交通']!;

        // 1. 建立跨分類標籤交易（含全形 ＃、# 前綴與大小寫重複）
        const tx1Res = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '渋谷燒肉',
            amountCents: 50_000,
            originalCurrency: 'JPY',
            originalAmountCents: 100_000, // ¥1,000.00
            fxRate: 0.05,
            accountId: moxId,
            expenseAccountId: diningId,
            tags: ['#日本旅行', '＃Tokyo', 'tokyo', '  ＃日本旅行  '],
          }),
        });
        expect(tx1Res.status).toBe(201);
        expect(tx1Res.data.entry.tags).toEqual(['Tokyo', '日本旅行']);

        // 2. 第二筆使用小寫 tokyo 於不同分類（交通）
        const tx2Res = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '成田 NEX 特快',
            amountCents: 20_000,
            originalCurrency: 'JPY',
            originalAmountCents: 40_000,
            fxRate: 0.05,
            accountId: moxId,
            expenseAccountId: transportId,
            tags: ['tokyo'],
          }),
        });
        expect(tx2Res.status).toBe(201);

        // 3. AA 退款抵銷 Tokyo（HKD）
        const tx3Res = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'refund',
            merchantName: '朋友夾返燒肉 AA',
            amountCents: 15_000,
            accountId: paymeId,
            expenseAccountId: diningId,
            tags: ['TOKYO'],
          }),
        });
        expect(tx3Res.status).toBe(201);

        // 4. excludeFromBudget = true 不可計入標籤消費統計
        const tx4ExcludedRes = await env.reqJson<{ entry: JournalEntryDto }>(
          '/api/transactions/manual',
          {
            method: 'POST',
            body: JSON.stringify({
              txKind: 'expense',
              merchantName: '公司報銷機票',
              amountCents: 300_000,
              accountId: moxId,
              expenseAccountId: transportId,
              excludeFromBudget: true,
              tags: ['Tokyo', '公司報銷'],
            }),
          },
        );
        expect(tx4ExcludedRes.status).toBe(201);

        // 5. 更新 tx2 的標籤
        const patchRes = await env.reqJson<{ entry: JournalEntryDto }>(
          `/api/transactions/${tx2Res.data.entry.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              tags: ['#tokyo', '#JRPass'],
            }),
          },
        );
        expect(patchRes.status).toBe(200);
        expect(patchRes.data.entry.tags).toEqual(['JRPass', 'tokyo']);

        // 6. GET /api/ledger?tag=tokyo 應大小寫不敏感匹配 tx1, tx2, tx3, tx4
        const ledgerByTag = await env.reqJson<LedgerResponseDto>('/api/ledger?tag=tokyo');
        expect(ledgerByTag.status).toBe(200);
        expect(ledgerByTag.data.totalCount).toBe(4);
        expect(ledgerByTag.data.availableTags).toContain('日本旅行');
        expect(ledgerByTag.data.availableTags).toContain('JRPass');

        const ledgerByHashTag = await env.reqJson<LedgerResponseDto>(
          `/api/ledger?tag=${encodeURIComponent('#日本旅行')}`,
        );
        expect(ledgerByHashTag.status).toBe(200);
        expect(ledgerByHashTag.data.totalCount).toBe(1);
        expect(ledgerByHashTag.data.entries[0]!.id).toBe(tx1Res.data.entry.id);

        // 7. GET /api/dashboard/analytics 驗證 tagBreakdown（總支出、AA 抵銷、淨支出、排除 excludeFromBudget、外幣原幣總和）
        const analyticsRes = await env.reqJson<AnalyticsResponseDto>(
          '/api/dashboard/analytics?cycleOffset=0',
        );
        expect(analyticsRes.status).toBe(200);
        const tokyoStats = analyticsRes.data.tagBreakdown?.find(
          (t) => t.tag.toLowerCase() === 'tokyo',
        );
        expect(tokyoStats).toBeDefined();
        expect(tokyoStats!.expenseCents).toBe(70_000); // 50,000 + 20,000（不含 300,000 excludeFromBudget）
        expect(tokyoStats!.refundCents).toBe(15_000);
        expect(tokyoStats!.netSpentCents).toBe(55_000);
        expect(tokyoStats!.txCount).toBe(3);
        expect(tokyoStats!.foreignTotals).toEqual([
          {
            currency: 'JPY',
            expenseOriginalCents: 140_000,
            refundOriginalCents: 0,
            netOriginalCents: 140_000,
          },
        ]);

        // 公司報銷標籤全部為 excludeFromBudget=true，不應出現在支出統計中
        expect(
          analyticsRes.data.tagBreakdown?.find((t) => t.tag === '公司報銷'),
        ).toBeUndefined();

        // 8. GET /api/dashboard/tags（全期與指定週期）及無效參數 400
        const allTagsRes = await env.reqJson<{ tags: TagBreakdownDto[] }>('/api/dashboard/tags');
        expect(allTagsRes.status).toBe(200);
        expect(allTagsRes.data.tags.some((t) => t.tag.toLowerCase() === 'tokyo')).toBe(true);

        const cycleTagsRes = await env.reqJson<{ tags: TagBreakdownDto[] }>(
          '/api/dashboard/tags?cycleOffset=0',
        );
        expect(cycleTagsRes.status).toBe(200);
        expect(cycleTagsRes.data.tags).toEqual(analyticsRes.data.tagBreakdown);

        const badTagsRes = await env.reqJson('/api/dashboard/tags?cycleOffset=notint');
        expect(badTagsRes.status).toBe(400);

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });
  });

  // =========================================================================
  // U3. AA Receivables Tracker (aa_receivables)
  // =========================================================================
  describe('U3 AA 夾錢／墊支追數清單 (aa_receivables)', () => {
    it('隨支出建立、獨立 CRUD、狀態轉換驗證、繼承 excludeFromBudget/tags 部分與全額原子收款、封存帳戶攔截、並發競態及分類轉移', async () => {
      const env = await createIsolatedAppEnv();
      try {
        const moxId = env.accountsByName['Mox 信用卡']!;
        const paymeId = env.accountsByName['ckc_Payme']!;
        const diningId = env.accountsByName['餐飲']!;
        const socialId = env.accountsByName['社交']!;

        // 1. 非支出交易夾帶 aaReceivables 應回傳 400；超出總額應回傳 400
        const badKindAa = await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'income',
            merchantName: '錯誤收入 AA',
            amountCents: 10_000,
            accountId: paymeId,
            aaReceivables: [{ counterpartyName: 'Ken', amountCents: 5_000 }],
          }),
        });
        expect(badKindAa.status).toBe(400);

        const overSumAa = await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '超額 AA',
            amountCents: 10_000,
            accountId: paymeId,
            expenseAccountId: diningId,
            aaReceivables: [{ counterpartyName: 'Ken', amountCents: 12_000 }],
          }),
        });
        expect(overSumAa.status).toBe(400);

        // 2. 隨支出建立兩筆 AA 待收款（含標籤與 excludeFromBudget）
        const expenseRes = await env.reqJson<{ entry: JournalEntryDto }>(
          '/api/transactions/manual',
          {
            method: 'POST',
            body: JSON.stringify({
              txKind: 'expense',
              merchantName: '海底撈火鍋',
              amountCents: 60_000,
              accountId: moxId,
              expenseAccountId: diningId,
              excludeFromBudget: true,
              tags: ['#聚餐', '朋友AA'],
              aaReceivables: [
                { counterpartyName: 'Ken', amountCents: 20_000, note: '鍋底與牛肉' },
                { counterpartyName: 'May', amountCents: 20_000 },
              ],
            }),
          },
        );
        expect(expenseRes.status).toBe(201);

        const listOpen = await env.reqJson<{
          receivables: AaReceivableDto[];
          totalPendingCents: number;
          openCount: number;
        }>('/api/aa-receivables?status=open');
        expect(listOpen.status).toBe(200);
        expect(listOpen.data.openCount).toBe(2);
        expect(listOpen.data.totalPendingCents).toBe(40_000);

        const kenAa = listOpen.data.receivables.find((r) => r.counterpartyName === 'Ken')!;
        const mayAa = listOpen.data.receivables.find((r) => r.counterpartyName === 'May')!;
        expect(kenAa.sourceEntryId).toBe(expenseRes.data.entry.id);
        expect(kenAa.expenseAccountId).toBe(diningId);

        // Dashboard summary 亦同步回傳 aaReceivables & aaReceivablesSummary
        const dashSum = await env.reqJson<DashboardSummaryDto>('/api/dashboard/summary');
        expect(dashSum.status).toBe(200);
        expect(dashSum.data.aaReceivablesSummary).toEqual({
          openCount: 2,
          totalPendingCents: 40_000,
        });

        // 3. 獨立 CRUD（建立、更新、刪除）
        const standaloneCreate = await env.reqJson<{ receivable: AaReceivableDto }>(
          '/api/aa-receivables',
          {
            method: 'POST',
            body: JSON.stringify({
              counterpartyName: 'Chris',
              merchantName: '代買演唱會門票',
              totalCents: 30_000,
              expenseAccountId: socialId,
            }),
          },
        );
        expect(standaloneCreate.status).toBe(201);
        const chrisId = standaloneCreate.data.receivable.id;

        const badExpStandalone = await env.reqJson('/api/aa-receivables', {
          method: 'POST',
          body: JSON.stringify({
            counterpartyName: 'Invalid',
            merchantName: 'Non-expense account',
            totalCents: 1_000,
            expenseAccountId: paymeId,
          }),
        });
        expect(badExpStandalone.status).toBe(400);

        const patchNote = await env.reqJson<{ receivable: AaReceivableDto }>(
          `/api/aa-receivables/${chrisId}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ note: '紅館尾場', totalCents: 32_000 }),
          },
        );
        expect(patchNote.status).toBe(200);
        expect(patchNote.data.receivable.note).toBe('紅館尾場');
        expect(patchNote.data.receivable.totalCents).toBe(32_000);

        const delRes = await env.reqJson(`/api/aa-receivables/${chrisId}`, { method: 'DELETE' });
        expect(delRes.status).toBe(200);
        const delMissing = await env.reqJson(`/api/aa-receivables/${chrisId}`, { method: 'DELETE' });
        expect(delMissing.status).toBe(404);

        // 4. 部分收款 -> 驗證建立真實雙重分錄 refund 並繼承 excludeFromBudget 與 tags
        const paymeBefore = await env.db.query<{ balance_cents: string }>(
          `SELECT balance_cents FROM accounts WHERE id = $1`,
          [paymeId],
        );
        const paymeBalBefore = toSafeCents(paymeBefore.rows[0]!.balance_cents);

        const partialSettle = await env.reqJson<{
          receivable: AaReceivableDto;
          entry: JournalEntryDto;
        }>(`/api/aa-receivables/${kenAa.id}/settle`, {
          method: 'POST',
          body: JSON.stringify({
            accountId: paymeId,
            amountCents: 8_000,
          }),
        });
        expect(partialSettle.status).toBe(200);
        expect(partialSettle.data.receivable.status).toBe('open');
        expect(partialSettle.data.receivable.settledCents).toBe(8_000);
        expect(partialSettle.data.receivable.remainingCents).toBe(12_000);
        expect(partialSettle.data.entry.txKind).toBe('refund');
        expect(partialSettle.data.entry.amountCents).toBe(8_000);
        expect(partialSettle.data.entry.excludeFromBudget).toBe(true);
        expect(partialSettle.data.entry.tags).toEqual(['朋友AA', '聚餐']);

        const paymeAfterPartial = await env.db.query<{ balance_cents: string }>(
          `SELECT balance_cents FROM accounts WHERE id = $1`,
          [paymeId],
        );
        expect(toSafeCents(paymeAfterPartial.rows[0]!.balance_cents)).toBe(paymeBalBefore + 8_000);

        // 不可將 totalCents 改小於 settledCents (8,000)
        const shrinkFail = await env.reqJson(`/api/aa-receivables/${kenAa.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ totalCents: 5_000 }),
        });
        expect(shrinkFail.status).toBe(400);

        // 5. 拒絕收款至已封存帳戶 (400)
        const archivedAcc = await env.reqJson<{ account: AccountDto }>('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: '已停用收款銀行',
            kind: 'asset',
            subType: 'bank',
          }),
        });
        expect(archivedAcc.status).toBe(201);
        await env.reqJson(`/api/accounts/${archivedAcc.data.account.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive: false }),
        });

        const archivedSettle = await env.reqJson(`/api/aa-receivables/${kenAa.id}/settle`, {
          method: 'POST',
          body: JSON.stringify({ accountId: archivedAcc.data.account.id }),
        });
        expect(archivedSettle.status).toBe(400);

        // 6. 並發收款競態測試 (Promise.all)：FOR UPDATE 確保只有一筆成功 (200) 另一筆拒絕 (400)，零 500 錯誤
        const [raceA, raceB] = await Promise.all([
          env.reqJson(`/api/aa-receivables/${kenAa.id}/settle`, {
            method: 'POST',
            body: JSON.stringify({ accountId: paymeId }),
          }),
          env.reqJson(`/api/aa-receivables/${kenAa.id}/settle`, {
            method: 'POST',
            body: JSON.stringify({ accountId: paymeId }),
          }),
        ]);
        const sortedStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
        expect(sortedStatuses).toEqual([200, 400]);

        // 已全額結清後，不可設回 status: 'open' (400)
        const reopenFail = await env.reqJson(`/api/aa-receivables/${kenAa.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'open' }),
        });
        expect(reopenFail.status).toBe(400);

        // 確認剩餘 May 仍然 open
        const afterRaceList = await env.reqJson<{
          receivables: AaReceivableDto[];
          totalPendingCents: number;
          openCount: number;
        }>('/api/aa-receivables?status=open');
        expect(afterRaceList.data.openCount).toBe(1);
        expect(afterRaceList.data.receivables[0]!.id).toBe(mayAa.id);

        // 7. deleteCategory(..., { mode: 'reassign' }) 必須同步將 aa_receivables.expense_account_id 轉移至目標分類
        const tempCatSettings = await env.reqJson<SettingsResponseDto>('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            createExpenseCategory: { name: '臨時AA分類', icon: '🧾', allocatedCents: 10_000 },
          }),
        });
        expect(tempCatSettings.status).toBe(200);
        const tempCat = tempCatSettings.data.expenseAccounts.find((a) => a.name === '臨時AA分類')!;
        expect(tempCat).toBeDefined();

        const tempTx = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '臨時分類夾錢',
            amountCents: 10_000,
            accountId: paymeId,
            expenseAccountId: tempCat.id,
            aaReceivables: [{ counterpartyName: 'Leo', amountCents: 5_000 }],
          }),
        });
        expect(tempTx.status).toBe(201);

        const reassignRes = await env.reqJson(
          `/api/accounts/${tempCat.id}?mode=reassign&reassignToAccountId=${diningId}`,
          { method: 'DELETE' },
        );
        expect(reassignRes.status).toBe(200);

        const leoRes = await env.db.query<{ expense_account_id: string | null }>(
          `SELECT expense_account_id FROM aa_receivables WHERE source_entry_id = $1 LIMIT 1`,
          [tempTx.data.entry.id],
        );
        expect(leoRes.rows[0]?.expense_account_id).toBe(diningId);

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });
  });

  // =========================================================================
  // U4. Recurring Rules Bound Account & Auto-Materialization
  // =========================================================================
  describe('U4 固定開支綁定帳戶與到期自動生成 (recurring_rules + materialize)', () => {
    it('綁定 accountId、僅生成已到期未付規則、跳過已於週期內付款或未來規則、二次冪等、Safe-to-Spend 不重複扣減、確認/編輯更新 last_amount_cents 及安全處理異常 dedupe_key', async () => {
      // 固定時間於 2026-12-20T10:00:00+08:00（出糧日 7 號 -> 週期 2026-12: 2026-12-07 至 2027-01-06）
      const fixedNow = new Date('2026-12-20T10:00:00+08:00');
      const env = await createIsolatedAppEnv({ now: fixedNow });
      try {
        const bocId = env.accountsByName['ckc_中國銀行']!;
        const moxId = env.accountsByName['Mox 信用卡']!;
        const utilityId = env.accountsByName['生活繳費']!;
        const entertainmentId = env.accountsByName['娛樂訂閱']!;

        // 校準中國銀行初始餘額 HK$20,000.00，方便精確驗證 Safe-to-Spend
        await env.reqJson(`/api/accounts/${bocId}/reconcile`, {
          method: 'POST',
          body: JSON.stringify({ actualBalanceCents: 2_000_000, mode: 'adjustment' }),
        });

        // 停用預設種子規則，專注測試可控的 U4 規則集合
        await env.db.query(`UPDATE recurring_rules SET is_active = FALSE`);

        // 1. 驗證 PUT /api/settings 拒絕以 expense 分類作為固定開支付款帳戶
        const badBindRes = await env.reqJson('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            upsertRecurringRule: {
              title: '無效綁定測試',
              amountCents: 10_000,
              dayOfMonth: 10,
              expenseAccountId: utilityId,
              accountId: utilityId,
            },
          }),
        });
        expect(badBindRes.status).toBe(400);

        // 2. 新增三條規則：
        // Rule A：每月 15 號到期（<= 12-20），綁定 ckc_中國銀行，merchantPattern = null（測 B2 防重複扣減）
        await env.reqJson('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            upsertRecurringRule: {
              title: '屋企管理費',
              merchantPattern: null,
              amountCents: 150_000,
              dayOfMonth: 15,
              expenseAccountId: utilityId,
              accountId: bocId,
              isActive: true,
            },
          }),
        });

        // Rule B：每月 18 號到期（<= 12-20），merchantPattern = 'Netflix'，但週期內已有一筆手動交易
        await env.reqJson('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            upsertRecurringRule: {
              title: 'Netflix 訂閱',
              merchantPattern: 'Netflix',
              amountCents: 8_800,
              dayOfMonth: 18,
              expenseAccountId: entertainmentId,
              accountId: moxId,
              isActive: true,
            },
          }),
        });

        // Rule C：每月 28 號到期（> 12-20，尚未到期）
        await env.reqJson('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            upsertRecurringRule: {
              title: '月末寬頻費',
              merchantPattern: 'HKBN',
              amountCents: 20_000,
              dayOfMonth: 28,
              expenseAccountId: utilityId,
              accountId: bocId,
              isActive: true,
            },
          }),
        });

        const settingsRes = await env.reqJson<SettingsResponseDto>('/api/settings');
        expect(settingsRes.status).toBe(200);
        const ruleA = settingsRes.data.recurringRules.find((r) => r.title === '屋企管理費')!;
        expect(ruleA.accountId).toBe(bocId);
        expect(ruleA.accountName).toBe('ckc_中國銀行');

        // 預先於週期內手動支付 Netflix 8,800
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: 'Netflix.com HK',
            amountCents: 8_800,
            accountId: moxId,
            expenseAccountId: entertainmentId,
            occurredAt: '2026-12-18T12:00:00+08:00',
          }),
        });

        // 生成前的 Safe-to-Spend：
        // liquid = 2,000,000, creditDebt = 8,800, netLiquid = 1,991,200
        // remainingFixed = Rule A (150,000) + Rule C (20,000) = 170,000 (Rule B 已付)
        // monthlySavingsGoal = 500,000, reservedFund = 300,000
        // safeToSpend = 1,991,200 - 170,000 - 500,000 - 300,000 = 1,021,200
        const summaryBefore = await computeDashboardSummary(env.db, fixedNow);
        expect(summaryBefore.safeToSpend.safeToSpendCents).toBe(1_021_200);

        // 3. 執行到期固定開支生成
        const mat1 = await materializeDueRecurringEntries(env.db, fixedNow);
        expect(mat1.cycleKey).toBe('2026-12');
        expect(mat1.generatedCount).toBe(1);
        expect(mat1.entries).toHaveLength(1);
        const genEntry = mat1.entries[0]!;
        expect(genEntry.status).toBe('pending_review');
        expect(genEntry.isRecurring).toBe(true);
        expect(genEntry.merchantName).toBe('屋企管理費');
        expect(genEntry.amountCents).toBe(150_000);
        expect(genEntry.lines.some((l) => l.accountId === bocId && l.deltaCents === -150_000)).toBe(
          true,
        );

        // 4. 第二次呼叫必須完全冪等
        const mat2 = await materializeDueRecurringEntries(env.db, fixedNow);
        expect(mat2.generatedCount).toBe(0);
        expect(mat2.entries).toEqual([]);

        // 5. B2 Safe-to-Spend 不重複扣減檢查：
        // Rule A 雖然 merchant_pattern = NULL，因已透過 dedupe_key 生成並已扣減 ckc_中國銀行餘額 150,000，
        // upcomingBills 必須識別 isPaidThisMonth = true，故 safeToSpendCents 保持 1,021,200（絕不可變成 871,200）！
        const summaryAfter = await computeDashboardSummary(env.db, fixedNow);
        const billA = summaryAfter.upcomingBills.find((b) => b.id === ruleA.id)!;
        expect(billA.isPaidThisMonth).toBe(true);
        expect(summaryAfter.safeToSpend.liquidAssetsCents).toBe(1_850_000);
        expect(summaryAfter.safeToSpend.remainingFixedBillsCents).toBe(20_000); // 只剩 Rule C
        expect(summaryAfter.safeToSpend.safeToSpendCents).toBe(1_021_200);

        // 6. Confirm 與 Update 必須更新 recurring_rules.last_amount_cents
        const confirmRes = await env.reqJson<{ entry: JournalEntryDto }>(
          `/api/transactions/${genEntry.id}/confirm`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              action: 'categorize',
              expenseAccountId: utilityId,
            }),
          },
        );
        expect(confirmRes.status).toBe(200);
        expect(confirmRes.data.entry.status).toBe('confirmed');

        const ruleAfterConfirm = await env.db.query<{ last_amount_cents: string }>(
          `SELECT last_amount_cents FROM recurring_rules WHERE id = $1`,
          [ruleA.id],
        );
        expect(toSafeCents(ruleAfterConfirm.rows[0]!.last_amount_cents)).toBe(150_000);

        const editRes = await env.reqJson<{ entry: JournalEntryDto }>(
          `/api/transactions/${genEntry.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ amountCents: 162_000 }),
          },
        );
        expect(editRes.status).toBe(200);

        const ruleAfterEdit = await env.db.query<{ last_amount_cents: string }>(
          `SELECT last_amount_cents FROM recurring_rules WHERE id = $1`,
          [ruleA.id],
        );
        expect(toSafeCents(ruleAfterEdit.rows[0]!.last_amount_cents)).toBe(162_000);

        // 7. 驗證 malformed dedupe_key 不會引發 500 PG UUID 語法錯誤
        const malformedEntry = await env.reqJson<{ entry: JournalEntryDto }>(
          '/api/transactions/manual',
          {
            method: 'POST',
            body: JSON.stringify({
              txKind: 'expense',
              merchantName: '異常 dedupeKey 測試',
              amountCents: 5_000,
              accountId: bocId,
              expenseAccountId: utilityId,
            }),
          },
        );
        expect(malformedEntry.status).toBe(201);
        await env.db.query(
          `UPDATE journal_entries SET dedupe_key = 'recurring:not-a-valid-uuid:2026-12', status = 'pending_review' WHERE id = $1`,
          [malformedEntry.data.entry.id],
        );

        const safeConfirmMalformed = await env.reqJson(
          `/api/transactions/${malformedEntry.data.entry.id}/confirm`,
          {
            method: 'PATCH',
            body: JSON.stringify({ action: 'categorize', expenseAccountId: utilityId }),
          },
        );
        expect(safeConfirmMalformed.status).toBe(200);

        const safeUpdateMalformed = await env.reqJson(
          `/api/transactions/${malformedEntry.data.entry.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ amountCents: 5_500 }),
          },
        );
        expect(safeUpdateMalformed.status).toBe(200);

        // 8. 驗證 HTTP POST /api/transactions/recurring/materialize 路由正常可呼叫且回傳 200
        const httpMatRes = await env.reqJson<{
          generatedCount: number;
          entries: JournalEntryDto[];
          cycleKey: string;
        }>('/api/transactions/recurring/materialize', { method: 'POST' });
        expect(httpMatRes.status).toBe(200);
        expect(typeof httpMatRes.data.generatedCount).toBe('number');
        expect(Array.isArray(httpMatRes.data.entries)).toBe(true);

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });
  });

  // =========================================================================
  // U5. Credit Card Statement & Payment Due Days
  // =========================================================================
  describe('U5 信用卡截數日與還款日 (statementDay / paymentDueDay)', () => {
    it('帳戶 CRUD 驗證 (1..31、非負債自動清為 null) 與 5 天內 CREDIT_CARD_DUE 預警觸發／抑制條件', async () => {
      const now = new Date('2026-12-10T10:00:00+08:00');
      const env = await createIsolatedAppEnv({ now });
      try {
        // 1. 建立帶 statementDay / paymentDueDay 的信用卡（3 天後到期：12/13，欠款 HK$500）
        const dueSoonRes = await env.reqJson<{ account: AccountDto }>('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'HSBC Red 信用卡',
            kind: 'liability',
            subType: 'credit_card',
            initialBalanceCents: 50_000,
            statementDay: 25,
            paymentDueDay: 13,
          }),
        });
        expect(dueSoonRes.status).toBe(201);
        expect(dueSoonRes.data.account.statementDay).toBe(25);
        expect(dueSoonRes.data.account.paymentDueDay).toBe(13);

        // 2. 越界日期 (0 或 32) 應回傳 400
        const badDayLow = await env.reqJson('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: '無效日期卡',
            kind: 'liability',
            subType: 'credit_card',
            statementDay: 0,
            paymentDueDay: 15,
          }),
        });
        expect(badDayLow.status).toBe(400);

        const badDayHigh = await env.reqJson('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: '無效日期卡2',
            kind: 'liability',
            subType: 'credit_card',
            statementDay: 10,
            paymentDueDay: 32,
          }),
        });
        expect(badDayHigh.status).toBe(400);

        // 3. 非負債帳戶（asset）傳入 statementDay / paymentDueDay 應自動轉為 null
        const assetRes = await env.reqJson<{ account: AccountDto }>('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'Citibank 儲蓄戶口',
            kind: 'asset',
            subType: 'bank',
            statementDay: 10,
            paymentDueDay: 20,
          }),
        });
        expect(assetRes.status).toBe(201);
        expect(assetRes.data.account.statementDay).toBeNull();
        expect(assetRes.data.account.paymentDueDay).toBeNull();

        // 4. 欠款為 0 的卡（即使 2 天後到期）不應觸發預警
        const zeroBalCard = await env.reqJson<{ account: AccountDto }>('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'SC Simply Cash',
            kind: 'liability',
            subType: 'credit_card',
            initialBalanceCents: 0,
            statementDay: 28,
            paymentDueDay: 12,
          }),
        });
        expect(zeroBalCard.status).toBe(201);

        // 5. 距離還款日 > 5 天的卡（12/20，10 天後）不應觸發預警
        const farDueCard = await env.reqJson<{ account: AccountDto }>('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: 'DBS Live Fresh',
            kind: 'liability',
            subType: 'credit_card',
            initialBalanceCents: 80_000,
            statementDay: 1,
            paymentDueDay: 20,
          }),
        });
        expect(farDueCard.status).toBe(201);

        // 6. 執行 computePhase1Alerts 验证 CREDIT_CARD_DUE
        const cycle = getHkBillingCycle(7, now);
        const alerts = await computePhase1Alerts(env.db, cycle.startIso, cycle.endExclusiveIso, now);
        const ccAlerts = alerts.filter((a) => a.type === 'CREDIT_CARD_DUE');
        expect(ccAlerts).toHaveLength(1);
        expect(ccAlerts[0]).toMatchObject({
          type: 'CREDIT_CARD_DUE',
          severity: 'warning',
          accountId: dueSoonRes.data.account.id,
          merchantName: 'HSBC Red 信用卡',
          amountCents: 50_000,
          daysUntilDue: 3,
          dueDateKey: '2026-12-13',
        });

        // 7. PATCH 將還款日改為今日（10 號，daysUntil = 0），應升級為 danger 並驗證 daysUntilDue === 0
        const patchToday = await env.reqJson<{ account: AccountDto }>(
          `/api/accounts/${dueSoonRes.data.account.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ paymentDueDay: 10 }),
          },
        );
        expect(patchToday.status).toBe(200);
        expect(patchToday.data.account.paymentDueDay).toBe(10);

        const alertsToday = await computePhase1Alerts(
          env.db,
          cycle.startIso,
          cycle.endExclusiveIso,
          now,
        );
        const ccToday = alertsToday.find((a) => a.type === 'CREDIT_CARD_DUE')!;
        expect(ccToday.daysUntilDue).toBe(0);
        expect(ccToday.severity).toBe('danger');
        expect(ccToday.dueDateKey).toBe('2026-12-10');

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });
  });

  // =========================================================================
  // U6. Net Worth Curve, FX Summary, Advanced Filters & JSON Export/Restore
  // =========================================================================
  describe('U6 淨資產走勢、外幣彙總、進階篩選與 JSON 備份還原', () => {
    it('12 期 netWorthCents 走勢曲線（轉帳與還卡數淨資產中性）與 foreignCurrencySummary 統計', async () => {
      const now = new Date('2026-12-15T10:00:00+08:00');
      const env = await createIsolatedAppEnv({ now });
      try {
        const bocId = env.accountsByName['ckc_中國銀行']!;
        const paymeId = env.accountsByName['ckc_Payme']!;
        const moxId = env.accountsByName['Mox 信用卡']!;
        const diningId = env.accountsByName['餐飲']!;
        const travelId = env.accountsByName['購物服飾']!;

        const cycleMinus4 = getHkBillingCycleByOffset(7, -4, now);
        const cycleMinus1 = getHkBillingCycleByOffset(7, -1, now);
        const cycle0 = getHkBillingCycleByOffset(7, 0, now);

        const midIso = (startIso: string) =>
          new Date(new Date(startIso).getTime() + 48 * 3600_000).toISOString();

        // 13 個週期前的期初餘額校準：HK$50,000 銀行存款 + HK$5,000 信用卡欠款 = 淨資產 HK$45,000 (4,500,000)
        const oldCycle = getHkBillingCycleByOffset(7, -13, now);
        const equityId = (
          await env.db.query<{ id: string }>(
            `SELECT id FROM accounts WHERE kind = 'equity' LIMIT 1`,
          )
        ).rows[0]!.id;

        const initEntry = await env.db.query<{ id: string }>(
          `INSERT INTO journal_entries
             (tx_kind, merchant_name, amount_cents, original_currency, original_amount_cents, fx_rate, source, status, occurred_at)
           VALUES ('adjustment', '一年前期初資產', 5_000_000, 'HKD', 5_000_000, 1.0, 'reconcile', 'reconciled', $1)
           RETURNING id`,
          [midIso(oldCycle.startIso)],
        );
        await env.db.query(
          `INSERT INTO journal_lines (entry_id, account_id, side, delta_cents)
           VALUES ($1, $2, 'debit', 5000000), ($1, $3, 'credit', -5000000)`,
          [initEntry.rows[0]!.id, bocId, equityId],
        );
        await env.db.query(`UPDATE accounts SET balance_cents = 5000000 WHERE id = $1`, [bocId]);
        await env.db.query(`UPDATE accounts SET balance_cents = -5000000 WHERE id = $1`, [
          equityId,
        ]);

        // cycle -4：收入 +1,000,000 -> netWorth 應為 6,000,000
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'income',
            merchantName: '8月出糧',
            amountCents: 1_000_000,
            accountId: bocId,
            occurredAt: midIso(cycleMinus4.startIso),
          }),
        });

        // cycle -1：外幣 JPY 消費（HK$50,000 = 50,000 cents，原幣 ¥10,000 = 1,000,000）+ 內部轉帳（應對淨資產中性）
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '東京酒店 JPY',
            amountCents: 50_000,
            originalCurrency: 'JPY',
            originalAmountCents: 1_000_000,
            fxRate: 0.05,
            accountId: moxId,
            expenseAccountId: travelId,
            occurredAt: midIso(cycleMinus1.startIso),
          }),
        });

        // Asset -> Asset 轉帳 & Asset -> Liability 還卡數：均不改變淨資產
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'transfer',
            merchantName: '轉入 PayMe',
            amountCents: 100_000,
            accountId: bocId,
            counterAccountId: paymeId,
            occurredAt: midIso(cycleMinus1.startIso),
          }),
        });
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'transfer',
            merchantName: '還 Mox 卡數',
            amountCents: 30_000,
            accountId: bocId,
            counterAccountId: moxId,
            occurredAt: midIso(cycleMinus1.startIso),
          }),
        });

        // cycle 0：外幣 JPY 退款（HK$10,000，原幣 ¥2,000 = 200,000）+ USD 消費（HK$78,000，原幣 US$100 = 10,000）
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'refund',
            merchantName: '東京酒店退稅 JPY',
            amountCents: 10_000,
            originalCurrency: 'JPY',
            originalAmountCents: 200_000,
            fxRate: 0.05,
            accountId: moxId,
            expenseAccountId: travelId,
            occurredAt: midIso(cycle0.startIso),
          }),
        });
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: 'Amazon US',
            amountCents: 78_000,
            originalCurrency: 'USD',
            originalAmountCents: 10_000,
            fxRate: 7.8,
            accountId: moxId,
            expenseAccountId: diningId,
            occurredAt: midIso(cycle0.startIso),
          }),
        });

        // excludeFromBudget = true 的外幣消費不可計入 foreignCurrencySummary
        await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '公司差旅 USD',
            amountCents: 156_000,
            originalCurrency: 'USD',
            originalAmountCents: 20_000,
            fxRate: 7.8,
            accountId: moxId,
            expenseAccountId: diningId,
            excludeFromBudget: true,
            occurredAt: midIso(cycle0.startIso),
          }),
        });

        const ledgerRes = await env.reqJson<LedgerResponseDto>('/api/ledger');
        expect(ledgerRes.status).toBe(200);

        const annual = await computeAnnualSummary(env.db, 0, now);
        expect(annual.cycles).toHaveLength(12);
        // cycles[11].netWorthCents 必須嚴格等於 ledger.netWorthCents
        expect(annual.cycles[11]!.netWorthCents).toBe(ledgerRes.data.netWorthCents);
        expect(annual.currentNetWorthCents).toBe(ledgerRes.data.netWorthCents);

        // cycle -12..-5（indices 0..7）均為 5,000,000
        expect(annual.cycles[0]!.netWorthCents).toBe(5_000_000);
        // cycle -4（index 7? 11 - 4 = 7）收入 +1,000,000 -> 6,000,000
        expect(annual.cycles[7]!.netWorthCents).toBe(6_000_000);
        // cycle -1（index 10）支出 -50,000，兩筆轉帳均為淨資產中性 -> 5,950,000
        expect(annual.cycles[10]!.netWorthCents).toBe(5_950_000);
        // cycle 0（index 11）：+10,000 refund - 78,000 USD - 156,000 USD = 5,726,000
        expect(annual.cycles[11]!.netWorthCents).toBe(5_726_000);
        expect(annual.netWorthChangeCents).toBe(5_726_000 - 5_000_000);

        // 驗證外幣消費彙總（排除 excludeFromBudget = true）
        expect(annual.foreignCurrencySummary).toEqual([
          {
            currency: 'USD',
            expenseOriginalCents: 10_000,
            refundOriginalCents: 0,
            netOriginalCents: 10_000,
            hkdEquivalentCents: 78_000,
            txCount: 1,
          },
          {
            currency: 'JPY',
            expenseOriginalCents: 1_000_000,
            refundOriginalCents: 200_000,
            netOriginalCents: 800_000,
            hkdEquivalentCents: 40_000,
            txCount: 2,
          },
        ]);

        // 透過 HTTP GET /api/dashboard/annual 確認結構一致
        const annualHttp = await env.reqJson<AnnualSummaryResponseDto>('/api/dashboard/annual');
        expect(annualHttp.status).toBe(200);
        expect(annualHttp.data.cycles).toHaveLength(12);
        expect(annualHttp.data.foreignCurrencySummary).toBeDefined();

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });

    it('回歸測試：已結清歸零並封存之資產帳戶，在較早週期收款後轉出至活躍帳戶，12 期 netWorthCents 必須維持歷史準確且內部轉帳零幻影跳升', async () => {
      const now = new Date('2026-12-15T10:00:00+08:00');
      const env = await createIsolatedAppEnv({ now });
      try {
        const bocId = env.accountsByName['ckc_中國銀行']!;
        const oldBankRes = await env.reqJson<{ account: AccountDto }>('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            name: '舊儲蓄戶口',
            kind: 'asset',
            subType: 'bank',
            initialBalanceCents: 0,
          }),
        });
        expect(oldBankRes.status).toBe(201);
        const oldBankId = oldBankRes.data.account.id;

        const cycleMinus5 = getHkBillingCycleByOffset(7, -5, now);
        const cycleMinus2 = getHkBillingCycleByOffset(7, -2, now);
        const midIso = (startIso: string) =>
          new Date(new Date(startIso).getTime() + 48 * 3600_000).toISOString();

        // 1. 較早週期 (-5)：舊儲蓄戶口收到收入 HK$5,000.00 (500,000 cents)
        const incRes = await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'income',
            merchantName: '舊戶口發薪',
            amountCents: 500_000,
            accountId: oldBankId,
            occurredAt: midIso(cycleMinus5.startIso),
          }),
        });
        expect(incRes.status).toBe(201);

        // 2. 較後週期 (-2)：舊儲蓄戶口將全部餘額轉帳至活躍帳戶 ckc_中國銀行，使舊戶口 balance_cents = 0
        const xferRes = await env.reqJson('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'transfer',
            merchantName: '結束舊戶口轉出全數餘額',
            amountCents: 500_000,
            accountId: oldBankId,
            counterAccountId: bocId,
            occurredAt: midIso(cycleMinus2.startIso),
          }),
        });
        expect(xferRes.status).toBe(201);

        // 3. 封存已歸零的舊儲蓄戶口 (is_active = FALSE, balance_cents = 0)
        const archiveRes = await env.reqJson<{ account: AccountDto }>(
          `/api/accounts/${oldBankId}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ isActive: false }),
          },
        );
        expect(archiveRes.status).toBe(200);
        expect(archiveRes.data.account.isActive).toBe(false);
        expect(archiveRes.data.account.balanceCents).toBe(0);

        // 4. 驗證 12 期淨資產曲線：
        // - cycle -11..-6 (indices 0..5): 0
        // - cycle -5..-3  (indices 6..8): 500,000（已保留封存帳戶收款後的歷史淨資產）
        // - cycle -2..0   (indices 9..11): 500,000（內部轉帳淨資產中性，絕無從 0 跳升或雙計）
        const annual = await computeAnnualSummary(env.db, 0, now);
        expect(annual.cycles).toHaveLength(12);
        for (let i = 0; i <= 5; i++) {
          expect(annual.cycles[i]!.netWorthCents).toBe(0);
        }
        for (let i = 6; i <= 8; i++) {
          expect(annual.cycles[i]!.netWorthCents).toBe(500_000);
        }
        for (let i = 9; i <= 11; i++) {
          expect(annual.cycles[i]!.netWorthCents).toBe(500_000);
        }
        expect(annual.currentNetWorthCents).toBe(500_000);
        expect(annual.netWorthChangeCents).toBe(500_000);

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });

    it('/api/ledger 進階篩選：minAmountCents / maxAmountCents / min>max 400 / hasReceipt / tag', async () => {
      const env = await createIsolatedAppEnv();
      try {
        const paymeId = env.accountsByName['ckc_Payme']!;
        const diningId = env.accountsByName['餐飲']!;

        await env.receiptStore.put('receipts/u6-filter.jpg', new Uint8Array([1, 2, 3]), 'image/jpeg');

        const e1 = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '小額有收據',
            amountCents: 5_000,
            accountId: paymeId,
            expenseAccountId: diningId,
            receiptKey: 'receipts/u6-filter.jpg',
            tags: ['Lunch'],
          }),
        });
        expect(e1.status).toBe(201);

        const e2 = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '大額無收據',
            amountCents: 50_000,
            accountId: paymeId,
            expenseAccountId: diningId,
            tags: ['Dinner'],
          }),
        });
        expect(e2.status).toBe(201);

        const minMaxRes = await env.reqJson<LedgerResponseDto>(
          '/api/ledger?minAmountCents=4000&maxAmountCents=10000',
        );
        expect(minMaxRes.status).toBe(200);
        expect(minMaxRes.data.totalCount).toBe(1);
        expect(minMaxRes.data.entries[0]!.id).toBe(e1.data.entry.id);

        const badMinMax = await env.reqJson(
          '/api/ledger?minAmountCents=20000&maxAmountCents=10000',
        );
        expect(badMinMax.status).toBe(400);

        const hasReceiptTrue = await env.reqJson<LedgerResponseDto>('/api/ledger?hasReceipt=true');
        expect(hasReceiptTrue.status).toBe(200);
        expect(hasReceiptTrue.data.entries.map((e) => e.id)).toEqual([e1.data.entry.id]);

        const hasReceiptFalse = await env.reqJson<LedgerResponseDto>('/api/ledger?hasReceipt=false');
        expect(hasReceiptFalse.status).toBe(200);
        expect(hasReceiptFalse.data.entries.map((e) => e.id)).toEqual([e2.data.entry.id]);

        const tagFilter = await env.reqJson<LedgerResponseDto>('/api/ledger?tag=dinner');
        expect(tagFilter.status).toBe(200);
        expect(tagFilter.data.entries.map((e) => e.id)).toEqual([e2.data.entry.id]);
      } finally {
        await env.db.close?.();
      }
    });

    it('v1.6 JSON 匯出 -> 預覽 -> 原子還原、CSV 標籤欄、scope=cycle 過濾、v1.4/v1.5 向後相容及損壞 v1.6 備份 400 回滾', async () => {
      const env = await createIsolatedAppEnv();
      try {
        const paymeId = env.accountsByName['ckc_Payme']!;
        const moxId = env.accountsByName['Mox 信用卡']!;
        const diningId = env.accountsByName['餐飲']!;
        const bocId = env.accountsByName['ckc_中國銀行']!;

        // 1. 設定信用卡截數/還款日、固定開支綁定帳戶、帶標籤交易與 AA 待收款
        await env.reqJson(`/api/accounts/${moxId}`, {
          method: 'PATCH',
          body: JSON.stringify({ statementDay: 12, paymentDueDay: 28 }),
        });

        const settingsUpd = await env.reqJson<SettingsResponseDto>('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            upsertRecurringRule: {
              title: '水電費自動扣款',
              amountCents: 35_000,
              dayOfMonth: 10,
              expenseAccountId: diningId,
              accountId: bocId,
            },
          }),
        });
        expect(settingsUpd.status).toBe(200);

        const nowCycle = getHkBillingCycle(7);
        const prevCycle = getHkBillingCycleByOffset(7, -1);

        const currTx = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '當期備份測試餐廳',
            amountCents: 24_000,
            accountId: paymeId,
            expenseAccountId: diningId,
            occurredAt: new Date(new Date(nowCycle.startIso).getTime() + 3600_000).toISOString(),
            tags: ['Tokyo', 'Food'],
            aaReceivables: [{ counterpartyName: 'Sam', amountCents: 12_000 }],
          }),
        });
        expect(currTx.status).toBe(201);

        const prevTx = await env.reqJson<{ entry: JournalEntryDto }>('/api/transactions/manual', {
          method: 'POST',
          body: JSON.stringify({
            txKind: 'expense',
            merchantName: '上期舊交易',
            amountCents: 10_000,
            accountId: paymeId,
            expenseAccountId: diningId,
            occurredAt: new Date(new Date(prevCycle.startIso).getTime() + 3600_000).toISOString(),
            tags: ['OldTag'],
            aaReceivables: [{ counterpartyName: 'OldFriend', amountCents: 5_000 }],
          }),
        });
        expect(prevTx.status).toBe(201);

        // 2. JSON 完整匯出
        const exportAllRes = await env.reqJson<any>('/api/data/export?format=json&scope=all');
        expect(exportAllRes.status).toBe(200);
        const snap = exportAllRes.data;
        expect(snap.version).toBe('1.4');
        expect(snap.schemaVersion).toBe('1.5');
        expect(snap.aaReceivables).toHaveLength(2);
        expect(snap.entryTags).toHaveLength(3);

        // CSV 匯出含「標籤」欄位
        const csvRawRes = await env.app.request('/api/data/export?format=csv&scope=all');
        expect(csvRawRes.status).toBe(200);
        const csvText = await csvRawRes.text();
        expect(csvText).toContain('標籤');
        expect(csvText).toContain('Food Tokyo');

        // scope=cycle 只匯出該週期內的 entryTags 與 aaReceivables
        const cycleExport = await env.reqJson<any>(
          '/api/data/export?format=json&scope=cycle&cycleOffset=0',
        );
        expect(cycleExport.status).toBe(200);
        expect(cycleExport.data.entries).toHaveLength(1);
        expect(cycleExport.data.entryTags.map((t: any) => t.tag)).toEqual(['Food', 'Tokyo']);
        expect(cycleExport.data.aaReceivables).toHaveLength(1);
        expect(cycleExport.data.aaReceivables[0].counterparty_name).toBe('Sam');

        // 3. 故意在快照加入大小寫重複標籤 (entries[].tags + entryTags[])，驗證去重不會觸發 PG 23505
        const snapWithCaseDup = structuredClone(snap);
        snapWithCaseDup.entryTags.push({
          entry_id: currTx.data.entry.id,
          tag: 'tokyo',
          created_at: new Date().toISOString(),
        });

        const previewRes = await env.reqJson<BackupRestorePreviewDto>(
          '/api/data/restore/preview',
          {
            method: 'POST',
            body: JSON.stringify(snapWithCaseDup),
          },
        );
        expect(previewRes.status).toBe(200);
        expect(previewRes.data.valid).toBe(true);
        expect(previewRes.data.counts.aaReceivables).toBe(2);
        expect(previewRes.data.counts.entryTags).toBe(3); // 去重後仍為 3

        // 4. 驗證無效 v1.6 快照必須 400 且完整回滾
        const badAaFk = structuredClone(snap);
        badAaFk.aaReceivables[0].source_entry_id = '00000000-0000-4000-8000-999999999999';
        expect(
          (
            await env.reqJson('/api/data/restore/commit', {
              method: 'POST',
              body: JSON.stringify(badAaFk),
            })
          ).status,
        ).toBe(400);

        const dupAaId = structuredClone(snap);
        dupAaId.aaReceivables[1].id = dupAaId.aaReceivables[0].id;
        expect(
          (
            await env.reqJson('/api/data/restore/commit', {
              method: 'POST',
              body: JSON.stringify(dupAaId),
            })
          ).status,
        ).toBe(400);

        const badAaStatus = structuredClone(snap);
        badAaStatus.aaReceivables[0].settled_cents = badAaStatus.aaReceivables[0].total_cents;
        badAaStatus.aaReceivables[0].status = 'open';
        expect(
          (
            await env.reqJson('/api/data/restore/commit', {
              method: 'POST',
              body: JSON.stringify(badAaStatus),
            })
          ).status,
        ).toBe(400);

        const badTagFk = structuredClone(snap);
        badTagFk.entryTags[0].entry_id = '00000000-0000-4000-8000-999999999999';
        expect(
          (
            await env.reqJson('/api/data/restore/commit', {
              method: 'POST',
              body: JSON.stringify(badTagFk),
            })
          ).status,
        ).toBe(400);

        // 確認上述 4 次失敗後現有 DB 資料完整存在
        const entriesIntact = await env.db.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM journal_entries`,
        );
        expect(Number(entriesIntact.rows[0]?.cnt)).toBe(2);

        // 5. 執行合法 v1.6 還原並驗證欄位完整還原
        const commitRes = await env.reqJson<BackupRestoreCommitResultDto>(
          '/api/data/restore/commit',
          {
            method: 'POST',
            body: JSON.stringify(snapWithCaseDup),
          },
        );
        expect(commitRes.status).toBe(200);
        expect(commitRes.data.restored).toBe(true);
        expect(commitRes.data.counts.aaReceivables).toBe(2);
        expect(commitRes.data.counts.entryTags).toBe(3);

        const restoredLedger = await env.reqJson<LedgerResponseDto>('/api/ledger');
        const restoredMox = restoredLedger.data.liabilityAccounts.find((a) => a.id === moxId)!;
        expect(restoredMox.statementDay).toBe(12);
        expect(restoredMox.paymentDueDay).toBe(28);

        const restoredSettings = await env.reqJson<SettingsResponseDto>('/api/settings');
        const restoredRule = restoredSettings.data.recurringRules.find(
          (r) => r.title === '水電費自動扣款',
        )!;
        expect(restoredRule.accountId).toBe(bocId);

        const restoredAa = await env.reqJson<{ receivables: AaReceivableDto[] }>(
          '/api/aa-receivables',
        );
        expect(restoredAa.data.receivables).toHaveLength(2);

        // 6. 向後相容 v1.5 快照（無 aaReceivables / entryTags / statementDay / accountId）
        const legacyV15 = structuredClone(snap);
        delete legacyV15.aaReceivables;
        delete legacyV15.entryTags;
        legacyV15.accounts = legacyV15.accounts.map((a: any) => {
          const copy = { ...a };
          delete copy.statement_day;
          delete copy.payment_due_day;
          return copy;
        });
        legacyV15.recurringRules = legacyV15.recurringRules.map((r: any) => {
          const copy = { ...r };
          delete copy.account_id;
          delete copy.last_generated_cycle;
          return copy;
        });
        legacyV15.entries = legacyV15.entries.map((e: any) => {
          const copy = { ...e };
          delete copy.tags;
          return copy;
        });

        const legacyRes = await env.reqJson<BackupRestoreCommitResultDto>(
          '/api/data/restore/commit',
          {
            method: 'POST',
            body: JSON.stringify(legacyV15),
          },
        );
        expect(legacyRes.status).toBe(200);
        expect(legacyRes.data.restored).toBe(true);
        expect(legacyRes.data.counts.aaReceivables).toBe(0);
        expect(legacyRes.data.counts.entryTags).toBe(0);

        await assertDoubleEntryAndBalanceInvariants(env.db);
      } finally {
        await env.db.close?.();
      }
    });
  });

  // =========================================================================
  // U7. Shared Helpers Unit Assertions & Final Double-Entry Invariants
  // =========================================================================
  describe('U7 Shared Helpers 單元測試與全帳簿不變量最終核驗', () => {
    it('normalizeTag / normalizeTags 嚴格正規化、去重與上限截斷', () => {
      expect(normalizeTag('  #日本旅行  ')).toBe('日本旅行');
      expect(normalizeTag('＃＃Tokyo   Trip  ')).toBe('Tokyo Trip');
      expect(normalizeTag('   ###   ')).toBe('');

      expect(
        normalizeTags([
          '#日本旅行',
          '＃Tokyo',
          'tokyo',
          '',
          '###',
          'a'.repeat(40),
        ]),
      ).toEqual(['日本旅行', 'Tokyo', 'a'.repeat(32)]);

      const fifteenTags = Array.from({ length: 15 }, (_, i) => `#Tag${i + 1}`);
      expect(normalizeTags(fifteenTags)).toHaveLength(10);
    });

    it('getNextMonthlyDayCountdown 與 resolveBillingCycleDueDateKey 支援月底夾緊與閏年', () => {
      // 當日到期 -> daysUntil === 0
      expect(
        getNextMonthlyDayCountdown(15, new Date('2026-02-15T23:30:00+08:00')),
      ).toEqual({ nextDateKey: '2026-02-15', daysUntil: 0 });

      // 平年 2 月 31 號夾緊至 28 號
      expect(
        getNextMonthlyDayCountdown(31, new Date('2026-02-15T10:00:00+08:00')),
      ).toEqual({ nextDateKey: '2026-02-28', daysUntil: 13 });

      // 閏年 2 月 31 號夾緊至 29 號
      expect(
        getNextMonthlyDayCountdown(31, new Date('2024-02-15T10:00:00+08:00')),
      ).toEqual({ nextDateKey: '2024-02-29', daysUntil: 14 });

      // 已過當月日期 -> 滾動至下月
      expect(
        getNextMonthlyDayCountdown(5, new Date('2026-02-20T10:00:00+08:00')),
      ).toEqual({ nextDateKey: '2026-03-05', daysUntil: 13 });

      // resolveBillingCycleDueDateKey（出糧日 7 號：2026-02-07 – 2026-03-06）
      const febCycle = getHkBillingCycle(7, new Date('2026-02-15T10:00:00+08:00'));
      expect(resolveBillingCycleDueDateKey(31, febCycle)).toBe('2026-02-28');
      expect(resolveBillingCycleDueDateKey(5, febCycle)).toBe('2026-03-05');
      expect(resolveBillingCycleDueDateKey(7, febCycle)).toBe('2026-02-07');

      // 單月週期（出糧日 1 號：2026-02-01 – 2026-02-28）
      const singleMonthCycle = getHkBillingCycle(1, new Date('2026-02-15T10:00:00+08:00'));
      expect(resolveBillingCycleDueDateKey(31, singleMonthCycle)).toBe('2026-02-28');
    });

    it('主測試帳簿所有異動結束後嚴格符合複式記帳不變量', async () => {
      await assertDoubleEntryAndBalanceInvariants(db);
    });
  });
});
