import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  convertForeignCentsToHkdCents,
  floorDivInt,
  getHkBillingCycleByOffset,
  toSafeCents,
  type AiAssistantResponseDto,
  type AnnualSummaryResponseDto,
  type BackupRestoreCommitResultDto,
  type BackupRestorePreviewDto,
  type OrphanReceiptCleanupResultDto,
  type ReceiptOcrDraftDto,
  type SinkingFundDto,
} from '@ledgerflow/shared';
import { seedDatabase } from '../db/seed-data.js';
import { createApp } from '../src/app.js';
import { createPgliteDbClient, loadSchemaSql } from '../src/db/node-client.js';
import type { DbClient } from '../src/db/types.js';
import type { AiChatMessage, AiGatewayClient } from '../src/services/ai-gateway.js';
import {
  cleanupOrphanReceipts,
  resetAutoOrphanCleanupCooldownForTests,
  scheduleAutoOrphanCleanup,
} from '../src/services/receipt-cleanup.js';
import {
  createMemoryReceiptStore,
  createNeonS3ReceiptStore,
  type MemoryReceiptStore,
} from '../src/services/storage.js';

const TEST_WEBHOOK_SECRET = 'v1-5-test-webhook-secret-2026';

// 最小合法 JPEG 檔案位元組（FF D8 FF E0 ... FF D9）
const MINIMAL_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

async function assertDoubleEntryAndBalanceInvariants(db: DbClient): Promise<void> {
  // 1. accounts.balance_cents === COALESCE(SUM(journal_lines.delta_cents), 0)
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

  // 2. adjustment 必為淨和 0；transfer（含 asset->asset 轉帳及 asset->liability 還卡數）必為資金流向淨和 0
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

  // 3. expense 支出科目加總等於 amount_cents；refund 等於 -amount_cents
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

describe('智帳通 LedgerFlow v1.5 — 完整自動化驗收與回歸測試套件', () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let accountsByName: Record<string, string>;
  let memoryReceiptStore: MemoryReceiptStore;
  let mockAiClient: AiGatewayClient | null = null;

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

    memoryReceiptStore = createMemoryReceiptStore();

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
        return memoryReceiptStore;
      },
      resolveAiClient() {
        return mockAiClient;
      },
    });

    // 透過 /reconcile 建立期初餘額校準分錄，確保全帳簿自始嚴格符合複式不變量
    const openingBalances: Array<[string, number]> = [
      ['ckc_中國銀行', 3_000_000], // HK$30,000.00
      ['ckc_octopus', 50_000], // HK$500.00
      ['ckc_Payme', 200_000], // HK$2,000.00
      ['ckc_銀包', 100_000], // HK$1,000.00
      ['Mox 信用卡', 150_000], // HK$1,500.00 未還卡數
    ];
    for (const [name, cents] of openingBalances) {
      const res = await apiJson(`/api/accounts/${accountsByName[name]!}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({ actualBalanceCents: cents, mode: 'adjustment', note: 'v1.5 測試期初餘額' }),
      });
      expect(res.status).toBe(200);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mockAiClient = null;
  });

  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 30));
    await db.close?.();
  });

  // =========================================================================
  // R1. AI Receipt OCR (POST /api/ai/receipt-ocr)
  // =========================================================================
  describe('R1 AI 收據讀單 (POST /api/ai/receipt-ocr)', () => {
    it('香港茶餐廳/餐廳收據（含 10% 加一服務費）：只回傳預覽草稿、零寫入 DB，確認後透過 /manual 正式入帳', async () => {
      const moxId = accountsByName['Mox 信用卡']!;
      const diningId = accountsByName['餐飲']!;

      // 先透過 /api/receipts 上傳收據圖片
      const form = new FormData();
      form.append('file', new Blob([MINIMAL_JPEG_BYTES], { type: 'image/jpeg' }), 'restaurant.jpg');
      const uploadRes = await app.request('/api/receipts', { method: 'POST', body: form });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as { receiptKey: string };

      const entriesBefore = await countJournalEntries();
      const moxBefore = await getAccountBalance(moxId);

      mockAiClient = {
        async completeJson<T>() {
          return {
            receiptType: 'restaurant',
            merchantName: '翠華餐廳 中環',
            occurredAt: '2026-12-01T19:30:00+08:00',
            currency: 'HKD',
            totalAmount: 'HK$ 220.00', // HK$200 + 10% 加一服務費
            suggestedCategory: '餐飲',
            lineItems: [],
            note: '晚餐連加一服務費',
            confidence: 'high',
            warnings: [],
          } as T;
        },
      };

      const ocrRes = await apiJson<ReceiptOcrDraftDto>('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey: uploaded.receiptKey }),
      });

      expect(ocrRes.status).toBe(200);
      expect(ocrRes.data.receiptKey).toBe(uploaded.receiptKey);
      expect(ocrRes.data.receiptType).toBe('restaurant');
      expect(ocrRes.data.merchantName).toBe('翠華餐廳 中環');
      expect(ocrRes.data.originalCurrency).toBe('HKD');
      expect(ocrRes.data.originalAmountCents).toBe(22_000);
      expect(ocrRes.data.fxRate).toBe(1);
      expect(ocrRes.data.amountCents).toBe(22_000);
      expect(ocrRes.data.suggestedExpenseAccountId).toBe(diningId);
      expect(ocrRes.data.suggestedSplits).toEqual([]);
      expect(ocrRes.data.confidence).toBe('high');

      // 嚴格檢查：OCR 期間絕對不可寫入 journal_entries 或修改帳戶餘額
      expect(await countJournalEntries()).toBe(entriesBefore);
      expect(await getAccountBalance(moxId)).toBe(moxBefore);

      // 用戶明確確認後透過 POST /api/transactions/manual 入帳
      const confirmRes = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: ocrRes.data.merchantName,
          amountCents: ocrRes.data.amountCents,
          accountId: moxId,
          expenseAccountId: ocrRes.data.suggestedExpenseAccountId,
          receiptKey: ocrRes.data.receiptKey,
          occurredAt: ocrRes.data.occurredAt,
          note: ocrRes.data.note ?? undefined,
        }),
      });
      expect(confirmRes.status).toBe(201);
      expect(confirmRes.data.entry.receiptKey).toBe(uploaded.receiptKey);
      expect(confirmRes.data.entry.amountCents).toBe(22_000);
      expect(await countJournalEntries()).toBe(entriesBefore + 1);
      expect(await getAccountBalance(moxId)).toBe(moxBefore + 22_000);

      await assertDoubleEntryAndBalanceInvariants(db);
    });

    it('香港超市收據（DONKI / 百佳）：產生 >= 2 項 suggestedSplits 且嚴格加總等於 amountCents（含尾差對齊）並可拆帳入帳', async () => {
      const paymeId = accountsByName['ckc_Payme']!;
      const diningId = accountsByName['餐飲']!;
      const groceriesId = accountsByName['日用超市']!;
      const shoppingId = accountsByName['購物服飾']!;

      const receiptKey = 'receipts/donki-supermarket-test.jpg';
      await memoryReceiptStore.put(receiptKey, MINIMAL_JPEG_BYTES, 'image/jpeg');

      const entriesBefore = await countJournalEntries();

      // 測試精確拆帳加總
      mockAiClient = {
        async completeJson<T>() {
          return {
            receiptType: 'supermarket',
            merchantName: 'DON DON DONKI 銅鑼灣',
            occurredAt: '2026-12-02T18:15:00+08:00',
            currency: 'HKD',
            totalAmount: '188.50',
            suggestedCategory: '日用超市',
            lineItems: [
              { name: '三文魚壽司', amount: '78.00', category: '餐飲' },
              { name: '日本洗潔精', amount: '45.50', category: '日用超市' },
              { name: '冬日保暖襪', amount: '65.00', category: '購物服飾' },
            ],
            note: '超市混合採購',
            confidence: 'high',
            warnings: [],
          } as T;
        },
      };

      const ocrRes = await apiJson<ReceiptOcrDraftDto>('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey }),
      });

      expect(ocrRes.status).toBe(200);
      expect(ocrRes.data.receiptType).toBe('supermarket');
      expect(ocrRes.data.amountCents).toBe(18_850);
      expect(ocrRes.data.suggestedSplits.length).toBeGreaterThanOrEqual(2);
      expect(ocrRes.data.suggestedSplits).toHaveLength(3);
      const splitSum = ocrRes.data.suggestedSplits.reduce((s, it) => s + it.amountCents, 0);
      expect(splitSum).toBe(ocrRes.data.amountCents);
      expect(ocrRes.data.suggestedSplits[0]!.expenseAccountId).toBe(diningId);
      expect(ocrRes.data.suggestedSplits[1]!.expenseAccountId).toBe(groceriesId);
      expect(ocrRes.data.suggestedSplits[2]!.expenseAccountId).toBe(shoppingId);
      expect(await countJournalEntries()).toBe(entriesBefore);

      // 測試膠袋徵費/尾差對齊（明細合計 99.50，總額 100.00 -> 自動調整最大項目使總和嚴格等於 10000）
      mockAiClient = {
        async completeJson<T>() {
          return {
            receiptType: 'supermarket',
            merchantName: '百佳超級市場',
            occurredAt: '2026-12-02T19:00:00+08:00',
            currency: 'HKD',
            totalAmount: '100.00',
            suggestedCategory: '日用超市',
            lineItems: [
              { name: '鮮奶與麵包', amount: '60.00', category: '日用超市' },
              { name: '熟食燒味盒', amount: '39.50', category: '餐飲' },
            ],
            confidence: 'medium',
            warnings: [],
          } as T;
        },
      };

      const alignedRes = await apiJson<ReceiptOcrDraftDto>('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey }),
      });
      expect(alignedRes.status).toBe(200);
      expect(alignedRes.data.amountCents).toBe(10_000);
      expect(alignedRes.data.suggestedSplits).toHaveLength(2);
      expect(alignedRes.data.suggestedSplits.reduce((s, it) => s + it.amountCents, 0)).toBe(10_000);
      expect(alignedRes.data.warnings.length).toBeGreaterThan(0);

      // 確認入帳第一張超市拆帳草稿
      const postRes = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: ocrRes.data.merchantName,
          amountCents: ocrRes.data.amountCents,
          accountId: paymeId,
          receiptKey,
          occurredAt: ocrRes.data.occurredAt,
          splits: ocrRes.data.suggestedSplits.map((s) => ({
            expenseAccountId: s.expenseAccountId,
            amountCents: s.amountCents,
            note: s.note ?? undefined,
          })),
        }),
      });
      expect(postRes.status).toBe(201);
      expect(postRes.data.entry.isSplit).toBe(true);
      expect(postRes.data.entry.amountCents).toBe(18_850);
      await assertDoubleEntryAndBalanceInvariants(db);
    });

    it('外幣旅遊收據（JPY / THB / SGD）：清洗各國貨幣符號並以 convertForeignCentsToHkdCents 純整數換算，確認後正確寫入外幣欄位', async () => {
      const moxId = accountsByName['Mox 信用卡']!;

      // Mock 匯率 API，避免依賴外部網路與超時
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('open.er-api.com/v6/latest/HKD')) {
          return new Response(
            JSON.stringify({
              result: 'success',
              time_last_update_utc: '2026-12-06T00:00:00Z',
              rates: {
                JPY: 20, // 1 JPY = 0.05 HKD
                THB: 4.5, // 1 THB = 0.222222 HKD
                SGD: 0.172414, // 1 SGD = 5.799993 HKD
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected fetch in FX test: ${url}`);
      });

      const fxCases = [
        {
          key: 'receipts/tokyo-ramen-jpy.jpg',
          merchant: '一蘭拉麵 澀谷店',
          currency: 'JPY',
          rawAmount: '¥3,200',
          expectedOrigCents: 320_000,
          category: '餐飲',
        },
        {
          key: 'receipts/bangkok-padthai-thb.jpg',
          merchant: 'Thipsamai 曼谷',
          currency: 'THB',
          rawAmount: '฿ 1,250.50',
          expectedOrigCents: 125_050,
          category: '餐飲',
        },
        {
          key: 'receipts/singapore-mrt-sgd.jpg',
          merchant: 'Changi Airport Duty Free',
          currency: 'SGD',
          rawAmount: 'S$ 48.00',
          expectedOrigCents: 4_800,
          category: '購物服飾',
        },
      ];

      let lastJpyDraft: ReceiptOcrDraftDto | null = null;

      for (const fx of fxCases) {
        await memoryReceiptStore.put(fx.key, MINIMAL_JPEG_BYTES, 'image/jpeg');
        const entriesBefore = await countJournalEntries();

        mockAiClient = {
          async completeJson<T>() {
            return {
              receiptType: 'travel',
              merchantName: fx.merchant,
              occurredAt: '2026-12-03T14:20:00+08:00',
              currency: fx.currency,
              totalAmount: fx.rawAmount,
              suggestedCategory: fx.category,
              lineItems: [],
              confidence: 'high',
              warnings: [],
            } as T;
          },
        };

        const res = await apiJson<ReceiptOcrDraftDto>('/api/ai/receipt-ocr', {
          method: 'POST',
          body: JSON.stringify({ receiptKey: fx.key }),
        });

        expect(res.status).toBe(200);
        expect(res.data.receiptType).toBe('travel');
        expect(res.data.originalCurrency).toBe(fx.currency);
        expect(res.data.originalAmountCents).toBe(fx.expectedOrigCents);
        expect(res.data.fxRate).toBeGreaterThan(0);
        expect(res.data.amountCents).toBe(
          convertForeignCentsToHkdCents(res.data.originalAmountCents, res.data.fxRate),
        );
        expect(res.data.suggestedSplits).toEqual([]);
        expect(await countJournalEntries()).toBe(entriesBefore);

        if (fx.currency === 'JPY') {
          lastJpyDraft = res.data;
        }
      }

      // 確認日圓收據入帳
      expect(lastJpyDraft).not.toBeNull();
      const postFxRes = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: lastJpyDraft!.merchantName,
          amountCents: lastJpyDraft!.amountCents,
          originalCurrency: lastJpyDraft!.originalCurrency,
          originalAmountCents: lastJpyDraft!.originalAmountCents,
          fxRate: lastJpyDraft!.fxRate,
          accountId: moxId,
          expenseAccountId: lastJpyDraft!.suggestedExpenseAccountId,
          receiptKey: lastJpyDraft!.receiptKey,
          occurredAt: lastJpyDraft!.occurredAt,
        }),
      });
      expect(postFxRes.status).toBe(201);
      expect(postFxRes.data.entry.originalCurrency).toBe('JPY');
      expect(postFxRes.data.entry.originalAmountCents).toBe(320_000);
      expect(postFxRes.data.entry.amountCents).toBe(lastJpyDraft!.amountCents);
      await assertDoubleEntryAndBalanceInvariants(db);
    });

    it('錯誤防護：無效 receiptKey 400、遺失圖片 404、未設定 AI Gateway 503', async () => {
      mockAiClient = {
        async completeJson<T>() {
          return {} as T;
        },
      };

      const badKeyRes = await apiJson('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey: '../etc/passwd' }),
      });
      expect(badKeyRes.status).toBe(400);

      const missingRes = await apiJson('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey: 'receipts/does-not-exist.jpg' }),
      });
      expect(missingRes.status).toBe(404);

      mockAiClient = null;
      const unconfiguredRes = await apiJson('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey: 'receipts/donki-supermarket-test.jpg' }),
      });
      expect(unconfiguredRes.status).toBe(503);
    });

    it('外幣極小金額防呆（0.01 JPY 換算不足 HK$0.01）：OCR 與 AI Assistant 均回傳 422（絕非 500）', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('open.er-api.com/v6/latest/HKD')) {
          return new Response(
            JSON.stringify({
              result: 'success',
              time_last_update_utc: '2026-12-06T00:00:00Z',
              rates: { JPY: 20 }, // 1 JPY = 0.05 HKD; 0.01 JPY (1 cent) * 0.05 = 0.05 HKD cents -> rounds to 0
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected fetch in sub-cent test: ${url}`);
      });

      await memoryReceiptStore.put('receipts/subcent-jpy.jpg', MINIMAL_JPEG_BYTES, 'image/jpeg');
      mockAiClient = {
        async completeJson<T>() {
          return {
            receiptType: 'travel',
            merchantName: '日本零頭測試',
            occurredAt: '2026-12-03T14:20:00+08:00',
            currency: 'JPY',
            totalAmount: '0.01',
            suggestedCategory: '餐飲',
            lineItems: [],
            confidence: 'low',
            warnings: [],
          } as T;
        },
      };

      const ocrSubCentRes = await apiJson('/api/ai/receipt-ocr', {
        method: 'POST',
        body: JSON.stringify({ receiptKey: 'receipts/subcent-jpy.jpg' }),
      });
      expect(ocrSubCentRes.status).toBe(422);

      mockAiClient = {
        async completeJson<T>() {
          return {
            intent: 'entry_draft',
            answer: '測試極小外幣',
            drafts: [
              {
                txKind: 'expense',
                merchantName: '日本零頭測試',
                amount: '0.01',
                currency: 'JPY',
                accountName: 'Mox 信用卡',
                categoryName: '餐飲',
              },
            ],
          } as T;
        },
      };

      const assistantSubCentRes = await apiJson('/api/ai/assistant', {
        method: 'POST',
        body: JSON.stringify({ message: '用 Mox 信用卡比 0.01 JPY' }),
      });
      expect(assistantSubCentRes.status).toBe(422);
    });
  });

  // =========================================================================
  // R2. Cantonese AI Assistant + Atomic Manual Batch
  // =========================================================================
  describe('R2 粵語 AI 財務助手與原子批量確認入帳', () => {
    it('單句粵語「用 Mox 信用卡食譚仔 240，PayMe 收返朋友 120 AA」回傳 2 筆待確認草稿且零寫入 DB，經 /manual-batch 一次原子入帳並維持雙重分錄平衡', async () => {
      const moxId = accountsByName['Mox 信用卡']!;
      const paymeId = accountsByName['ckc_Payme']!;
      const diningId = accountsByName['餐飲']!;

      const entriesBefore = await countJournalEntries();
      const moxBefore = await getAccountBalance(moxId);
      const paymeBefore = await getAccountBalance(paymeId);
      const sumBefore = await apiJson('/api/dashboard/summary');
      const diningBefore = sumBefore.data.envelopes.find((e: any) => e.expenseAccountId === diningId).spentCents;

      mockAiClient = {
        async completeJson<T>() {
          return {
            intent: 'entry_draft',
            answer: '已為你準備 2 筆草稿：Mox 信用卡譚仔 HK$240.00 支出 + PayMe 收返朋友 HK$120.00 AA 退款。請確認後入帳（現時尚未寫入帳簿）。',
            drafts: [
              {
                txKind: 'expense',
                merchantName: '譚仔雲南米線',
                amount: '240',
                currency: 'HKD',
                accountName: 'Mox 信用卡',
                categoryName: '餐飲',
                excludeFromBudget: false,
                note: '同朋友食飯',
              },
              {
                txKind: 'refund',
                merchantName: '朋友夾錢譚仔 AA',
                amount: '120',
                currency: 'HKD',
                accountName: 'PayMe',
                categoryName: '餐飲',
                excludeFromBudget: false,
                note: 'AA 夾錢',
              },
            ],
          } as T;
        },
      };

      const aiRes = await apiJson<AiAssistantResponseDto>('/api/ai/assistant', {
        method: 'POST',
        body: JSON.stringify({
          message: '用 Mox 信用卡食譚仔 240，PayMe 收返朋友 120 AA',
        }),
      });

      expect(aiRes.status).toBe(200);
      expect(aiRes.data.intent).toBe('entry_draft');
      expect(aiRes.data.requiresConfirmation).toBe(true);
      expect(aiRes.data.drafts).toHaveLength(2);

      const [draft1, draft2] = aiRes.data.drafts;
      expect(draft1!.txKind).toBe('expense');
      expect(draft1!.amountCents).toBe(24_000);
      expect(draft1!.accountId).toBe(moxId);
      expect(draft1!.expenseAccountId).toBe(diningId);

      expect(draft2!.txKind).toBe('refund');
      expect(draft2!.amountCents).toBe(12_000);
      expect(draft2!.accountId).toBe(paymeId);
      expect(draft2!.expenseAccountId).toBe(diningId);

      // 必須零寫入 DB，直到用戶確認
      expect(await countJournalEntries()).toBe(entriesBefore);
      expect(await getAccountBalance(moxId)).toBe(moxBefore);
      expect(await getAccountBalance(paymeId)).toBe(paymeBefore);

      // 透過 POST /api/transactions/manual-batch 原子確認入帳
      const batchRes = await apiJson('/api/transactions/manual-batch', {
        method: 'POST',
        body: JSON.stringify({
          entries: aiRes.data.drafts.map((d) => ({
            txKind: d.txKind,
            merchantName: d.merchantName,
            amountCents: d.amountCents,
            originalCurrency: d.originalCurrency,
            originalAmountCents: d.originalAmountCents ?? undefined,
            fxRate: d.fxRate,
            accountId: d.accountId,
            counterAccountId: d.counterAccountId ?? undefined,
            expenseAccountId: d.expenseAccountId ?? undefined,
            revenueAccountId: d.revenueAccountId ?? undefined,
            excludeFromBudget: d.excludeFromBudget,
            occurredAt: d.occurredAt,
            note: d.note ?? undefined,
          })),
        }),
      });

      expect(batchRes.status).toBe(201);
      expect(batchRes.data.entries).toHaveLength(2);
      expect(await countJournalEntries()).toBe(entriesBefore + 2);
      expect(await getAccountBalance(moxId)).toBe(moxBefore + 24_000);
      expect(await getAccountBalance(paymeId)).toBe(paymeBefore + 12_000);

      const sumAfter = await apiJson('/api/dashboard/summary');
      const diningAfter = sumAfter.data.envelopes.find((e: any) => e.expenseAccountId === diningId).spentCents;
      expect(diningAfter).toBe(diningBefore + 12_000); // 240 - 120 = 120 淨餐飲開支

      await assertDoubleEntryAndBalanceInvariants(db);
    });

    it('POST /api/transactions/manual-batch 原子回滾：第二筆交易查無帳戶失敗時整批回滾，第一筆亦不可入帳', async () => {
      const paymeId = accountsByName['ckc_Payme']!;
      const diningId = accountsByName['餐飲']!;
      const entriesBefore = await countJournalEntries();
      const paymeBefore = await getAccountBalance(paymeId);

      const badBatchRes = await apiJson('/api/transactions/manual-batch', {
        method: 'POST',
        body: JSON.stringify({
          entries: [
            {
              txKind: 'expense',
              merchantName: '理應被回滾的第一筆',
              amountCents: 9_900,
              accountId: paymeId,
              expenseAccountId: diningId,
            },
            {
              txKind: 'expense',
              merchantName: '不存在帳戶的第二筆',
              amountCents: 5_000,
              accountId: '00000000-0000-4000-8000-000000000000',
              expenseAccountId: diningId,
            },
          ],
        }),
      });

      expect(badBatchRes.status).toBe(404);
      expect(await countJournalEntries()).toBe(entriesBefore);
      expect(await getAccountBalance(paymeId)).toBe(paymeBefore);
      await assertDoubleEntryAndBalanceInvariants(db);
    });

    it('帳簿自然語言 Q&A：驗證系統真實傳遞近 12 期週期分類支出、信用卡欠款、超支分類與儲蓄罐給 AI Gateway', async () => {
      const moxId = accountsByName['Mox 信用卡']!;
      const shoppingId = accountsByName['購物服飾']!;

      // 建立一筆較大額購物令「購物服飾」超支，並建立一個儲蓄罐，驗證真實上下文完整注入
      await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: 'Apple Store 購買配件',
          amountCents: 500_000, // HK$5,000（遠超預設購物服飾信封）
          accountId: moxId,
          expenseAccountId: shoppingId,
        }),
      });

      const sfCreated = await apiJson<{ fund: SinkingFundDto }>('/api/sinking-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: '交稅儲蓄罐',
          icon: '🧾',
          color: '#007AFF',
          targetAmountCents: 1_000_000,
          currentAmountCents: 250_000,
        }),
      });
      expect(sfCreated.status).toBe(201);

      let capturedMessages: AiChatMessage[] = [];
      mockAiClient = {
        async completeJson<T>(options: { messages: AiChatMessage[] }) {
          capturedMessages = options.messages;
          return {
            intent: 'qa_answer',
            answer: '目前「購物服飾」分類已超支，Mox 信用卡亦有一定未還卡數；「交稅儲蓄罐」已完成 25%。',
            referencedCycleLabel: '本週期',
            drafts: [],
          } as T;
        },
      };

      const qaRes = await apiJson<AiAssistantResponseDto>('/api/ai/assistant', {
        method: 'POST',
        body: JSON.stringify({
          message: '我今期邊個分類超支？Mox 信用卡欠幾多？儲蓄罐點樣？',
        }),
      });

      expect(qaRes.status).toBe(200);
      expect(qaRes.data.intent).toBe('qa_answer');
      expect(qaRes.data.drafts).toEqual([]);
      expect(qaRes.data.requiresConfirmation).toBe(false);

      const sysPrompt = String(capturedMessages[0]?.content ?? '');
      expect(sysPrompt).toContain('Mox 信用卡');
      expect(sysPrompt).toContain('overspentCategories');
      expect(sysPrompt).toContain('購物服飾');
      expect(sysPrompt).toContain('last12Cycles');
      expect(sysPrompt).toContain('categoryBreakdown');
      expect(sysPrompt).toContain('交稅儲蓄罐');
      expect(sysPrompt).toContain('safeToSpend');

      // 清理儲蓄罐，避免影響後續測試基線
      await apiJson(`/api/sinking-funds/${sfCreated.data.fund.id}`, { method: 'DELETE' });
      await assertDoubleEntryAndBalanceInvariants(db);
    });
  });

  // =========================================================================
  // R3. Sinking Funds + Safe-to-Spend Locking + Migration
  // =========================================================================
  describe('R3 大額目標儲蓄罐 (Sinking Funds) 與 Safe-to-Spend 聯動', () => {
    it('完整 CRUD、存入/提取異動、完成度百分比、超額提取拒絕 (400)、Safe-to-Spend 自動扣減及設定頁保護', async () => {
      const sumBefore = await apiJson('/api/dashboard/summary');
      const safeBefore = sumBefore.data.safeToSpend.safeToSpendCents;

      // 1. 建立兩個儲蓄罐
      const taxRes = await apiJson<{ fund: SinkingFundDto; totalLockedCents: number }>('/api/sinking-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: '交稅基金',
          icon: '🧾',
          color: '#007AFF',
          targetAmountCents: 200_000, // HK$2,000
          currentAmountCents: 50_000, // HK$500 -> 25%
          targetDate: '2027-01-31',
        }),
      });
      expect(taxRes.status).toBe(201);
      expect(taxRes.data.fund.completionPercent).toBe(25);
      expect(taxRes.data.fund.remainingAmountCents).toBe(150_000);
      expect(taxRes.data.fund.recentEvents).toHaveLength(1);
      expect(taxRes.data.totalLockedCents).toBe(50_000);

      const travelRes = await apiJson<{ fund: SinkingFundDto; totalLockedCents: number }>('/api/sinking-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: '日本旅行',
          icon: '✈️',
          color: '#34C759',
          targetAmountCents: 200_000,
          currentAmountCents: 81_000, // 40.5%
        }),
      });
      expect(travelRes.status).toBe(201);
      expect(travelRes.data.fund.completionPercent).toBe(40.5);
      expect(travelRes.data.totalLockedCents).toBe(131_000);

      // 2. 存入異動：日本旅行再存入 HK$500 -> 131,000 / 200,000 = 65.5%
      const contribRes = await apiJson<{
        fund: SinkingFundDto;
        event: { eventType: string; amountCents: number };
        totalLockedCents: number;
      }>(`/api/sinking-funds/${travelRes.data.fund.id}/events`, {
        method: 'POST',
        body: JSON.stringify({
          type: 'contribution',
          amountCents: 50_000,
          note: '月尾獎金存入',
        }),
      });
      expect(contribRes.status).toBe(201);
      expect(contribRes.data.fund.currentAmountCents).toBe(131_000);
      expect(contribRes.data.fund.completionPercent).toBe(65.5);
      expect(contribRes.data.event.eventType).toBe('contribution');
      expect(contribRes.data.totalLockedCents).toBe(181_000);

      // 3. 超額提取必須回傳 400 且餘額不變
      const overdraftRes = await apiJson(`/api/sinking-funds/${travelRes.data.fund.id}/events`, {
        method: 'POST',
        body: JSON.stringify({
          type: 'withdrawal',
          amountCents: 999_999,
          note: '測試超額提取',
        }),
      });
      expect(overdraftRes.status).toBe(400);

      // 4. 合法提取 HK$100 (10,000 cents)
      const withdrawRes = await apiJson<{ fund: SinkingFundDto; totalLockedCents: number }>(
        `/api/sinking-funds/${travelRes.data.fund.id}/events`,
        {
          method: 'POST',
          body: JSON.stringify({
            type: 'withdrawal',
            amountCents: 10_000,
            note: '預訂機票訂金',
          }),
        },
      );
      expect(withdrawRes.status).toBe(201);
      expect(withdrawRes.data.fund.currentAmountCents).toBe(121_000);
      expect(withdrawRes.data.totalLockedCents).toBe(171_000);

      // 5. 檢查 Dashboard Safe-to-Spend 自動扣減 171,000 cents
      const sumAfter = await apiJson('/api/dashboard/summary');
      expect(sumAfter.data.safeToSpend.reservedFundCents).toBe(171_000);
      expect(sumAfter.data.safeToSpend.safeToSpendCents).toBe(safeBefore - 171_000);
      expect(sumAfter.data.sinkingFunds).toHaveLength(2);

      // 6. PUT /api/settings 傳入過時 reservedFundCents 必須被忽略並保持與活躍儲蓄罐總和同步
      const settingsRes = await apiJson('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          budgetSettings: {
            paydayOfMonth: 7,
            monthlySavingsGoalCents: sumAfter.data.safeToSpend.monthlySavingsGoalCents,
            reservedFundCents: 9_999_900, // 過時/惡意數值
          },
        }),
      });
      expect(settingsRes.status).toBe(200);
      expect(settingsRes.data.budgetSettings.reservedFundCents).toBe(171_000);

      // 7. PATCH 停用其中一個儲蓄罐，鎖定額度立即扣除該儲蓄罐
      const pauseRes = await apiJson<{ fund: SinkingFundDto; totalLockedCents: number }>(
        `/api/sinking-funds/${taxRes.data.fund.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive: false, name: '交稅基金（暫停）' }),
        },
      );
      expect(pauseRes.status).toBe(200);
      expect(pauseRes.data.fund.isActive).toBe(false);
      expect(pauseRes.data.totalLockedCents).toBe(121_000);

      // 已停用儲蓄罐不可存入/提取 (400)
      const inactiveEventRes = await apiJson(`/api/sinking-funds/${taxRes.data.fund.id}/events`, {
        method: 'POST',
        body: JSON.stringify({ type: 'contribution', amountCents: 1_000 }),
      });
      expect(inactiveEventRes.status).toBe(400);

      // 8. GET 列表與 DELETE 刪除兩個儲蓄罐，歸零 reserved_fund_cents
      const listRes = await apiJson<{ funds: SinkingFundDto[]; totalLockedCents: number }>('/api/sinking-funds');
      expect(listRes.status).toBe(200);
      expect(listRes.data.funds).toHaveLength(2);
      expect(listRes.data.totalLockedCents).toBe(121_000);

      const badIdRes = await apiJson('/api/sinking-funds/not-a-uuid', { method: 'DELETE' });
      expect(badIdRes.status).toBe(400);

      const del1 = await apiJson(`/api/sinking-funds/${taxRes.data.fund.id}`, { method: 'DELETE' });
      expect(del1.status).toBe(200);
      const del2 = await apiJson(`/api/sinking-funds/${travelRes.data.fund.id}`, { method: 'DELETE' });
      expect(del2.status).toBe(200);
      expect(del2.data.totalLockedCents).toBe(0);

      const sumFinal = await apiJson('/api/dashboard/summary');
      expect(sumFinal.data.safeToSpend.reservedFundCents).toBe(0);
      expect(sumFinal.data.safeToSpend.safeToSpendCents).toBe(safeBefore);
    });

    it('無效曆法 targetDate（2026-02-30）回傳 400，且並發提取競爭超額時只回傳 201 + 400（絕無 500 CHECK 違規）', async () => {
      // 1. 無效曆法日期拒絕 (400)
      const invalidDateRes = await apiJson('/api/sinking-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: '無效日期測試',
          icon: '📅',
          color: '#007AFF',
          targetAmountCents: 100_000,
          currentAmountCents: 0,
          targetDate: '2026-02-30',
        }),
      });
      expect(invalidDateRes.status).toBe(400);

      // 2. 並發提取競爭超額防護：初始 HK$100 (10,000 cents)，同時發出 4 個提取 HK$60 (6,000 cents) 請求
      const raceFundRes = await apiJson<{ fund: SinkingFundDto }>('/api/sinking-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: '並發提取測試罐',
          icon: '🔒',
          color: '#34C759',
          targetAmountCents: 100_000,
          currentAmountCents: 10_000,
        }),
      });
      expect(raceFundRes.status).toBe(201);
      const fundId = raceFundRes.data.fund.id;

      const concurrentResults = await Promise.all(
        Array.from({ length: 4 }, (_, idx) =>
          apiJson<{ fund?: SinkingFundDto; error?: string }>(`/api/sinking-funds/${fundId}/events`, {
            method: 'POST',
            body: JSON.stringify({
              type: 'withdrawal',
              amountCents: 6_000,
              note: `並發提取 #${idx + 1}`,
            }),
          }),
        ),
      );

      const statuses = concurrentResults.map((r) => r.status);
      const okCount = statuses.filter((s) => s === 201).length;
      const rejectCount = statuses.filter((s) => s === 400).length;
      expect(okCount).toBe(1);
      expect(rejectCount).toBe(3);
      expect(statuses.some((s) => s >= 500)).toBe(false);

      // 確認剩餘金額精確為 4,000 cents (10,000 - 6,000)
      const afterList = await apiJson<{ funds: SinkingFundDto[] }>('/api/sinking-funds');
      const updatedFund = afterList.data.funds.find((f) => f.id === fundId);
      expect(updatedFund?.currentAmountCents).toBe(4_000);

      // 清理測試儲蓄罐
      await apiJson(`/api/sinking-funds/${fundId}`, { method: 'DELETE' });
    });

    it('v1.4 -> v1.5 reserved_fund_cents 自動遷移邏輯（冪等驗證：> 0 自動轉為「備用金」儲蓄罐；= 0 保持空白）', async () => {
      // 案例 A：v1.4 reserved_fund_cents = 500,000 (HK$5,000)
      const dbA = await createPgliteDbClient();
      try {
        const schemaSql = await loadSchemaSql();
        await dbA.execRaw!(schemaSql);
        await dbA.query(
          `INSERT INTO budget_settings (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents)
           VALUES (1, 7, 200000, 500000)`,
        );

        const runUpgradeMigration = async (targetDb: DbClient) => {
          await targetDb.transaction(async (tx) => {
            const countRes = await tx.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM sinking_funds`);
            if (Number(countRes.rows[0]?.cnt ?? 0) > 0) return;
            const settingsRes = await tx.query<{ reserved_fund_cents: string }>(
              `SELECT reserved_fund_cents FROM budget_settings WHERE id = 1 LIMIT 1`,
            );
            const reserved = toSafeCents(settingsRes.rows[0]?.reserved_fund_cents ?? 0);
            if (reserved <= 0) return;

            const ins = await tx.query<{ id: string }>(
              `INSERT INTO sinking_funds
                 (name, icon, color, target_amount_cents, current_amount_cents, is_active, sort_order)
               VALUES ('備用金', '🛡️', '#34C759', $1, $2, TRUE, 10)
               RETURNING id`,
              [Math.max(reserved, 1_000_000), reserved],
            );
            await tx.query(
              `INSERT INTO sinking_fund_events (fund_id, event_type, amount_cents, note)
               VALUES ($1, 'contribution', $2, '從 v1.4 預留基金自動升級匯入')`,
              [ins.rows[0]!.id, reserved],
            );
          });
        };

        await runUpgradeMigration(dbA);
        await runUpgradeMigration(dbA); // 第二次執行必須完全冪等

        const fundsRes = await dbA.query<{ name: string; current_amount_cents: string; target_amount_cents: string }>(
          `SELECT name, current_amount_cents, target_amount_cents FROM sinking_funds`,
        );
        expect(fundsRes.rows).toHaveLength(1);
        expect(fundsRes.rows[0]!.name).toBe('備用金');
        expect(toSafeCents(fundsRes.rows[0]!.current_amount_cents)).toBe(500_000);
        expect(toSafeCents(fundsRes.rows[0]!.target_amount_cents)).toBe(1_000_000);

        const evRes = await dbA.query<{ event_type: string; amount_cents: string }>(
          `SELECT event_type, amount_cents FROM sinking_fund_events`,
        );
        expect(evRes.rows).toHaveLength(1);
        expect(evRes.rows[0]!.event_type).toBe('contribution');
        expect(toSafeCents(evRes.rows[0]!.amount_cents)).toBe(500_000);
      } finally {
        await dbA.close?.();
      }

      // 案例 B：v1.4 reserved_fund_cents = 0 -> 不建立假資料
      const dbB = await createPgliteDbClient();
      try {
        const schemaSql = await loadSchemaSql();
        await dbB.execRaw!(schemaSql);
        await dbB.query(
          `INSERT INTO budget_settings (id, payday_of_month, monthly_savings_goal_cents, reserved_fund_cents)
           VALUES (1, 7, 0, 0)`,
        );
        const countRes = await dbB.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM sinking_funds`);
        expect(Number(countRes.rows[0]?.cnt ?? 0)).toBe(0);
      } finally {
        await dbB.close?.();
      }
    });
  });

  // =========================================================================
  // R4. Annual Summary & Atomic JSON Restore
  // =========================================================================
  describe('R4 年度財務總結 (12 個香港 7 號週期) 與原子 JSON 備份還原', () => {
    it('GET /api/dashboard/annual?endOffset=0：橫跨多個 7 號週期、嚴格純整數儲蓄率、分類排行與排除 excludeFromBudget', async () => {
      // 使用獨立資料庫驗證乾淨的 12 期年度統計數值
      const annualDb = await createPgliteDbClient();
      try {
        const schemaSql = await loadSchemaSql();
        await annualDb.execRaw!(schemaSql);
        const seed = await seedDatabase(annualDb);
        const acc = seed.accountsByName;

        const annualApp = createApp({
          async resolveDb() {
            return { db: annualDb };
          },
          resolveConfig() {
            return {
              webhookSecret: TEST_WEBHOOK_SECRET,
              devBypassAuth: true,
              allowedEmails: [],
            };
          },
        });

        const postAnnualTx = async (body: Record<string, unknown>) => {
          const res = await annualApp.request('/api/transactions/manual', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          expect(res.status).toBe(201);
        };

        const now = new Date();
        const cycleMidIso = (offset: number) => {
          const cyc = getHkBillingCycleByOffset(7, offset, now);
          return new Date(Date.parse(cyc.startIso) + 12 * 3600_000).toISOString();
        };

        // 週期 0（當期）：收入 30,000 + 餐飲 3,000 - AA 退款 1,000 = 淨支出 2,000；另加 1 筆不計入收支代買 50,000
        await postAnnualTx({
          txKind: 'income',
          merchantName: '當期出糧',
          amountCents: 3_000_000,
          accountId: acc['ckc_中國銀行']!,
          revenueAccountId: acc['薪金及收入']!,
          occurredAt: cycleMidIso(0),
        });
        await postAnnualTx({
          txKind: 'expense',
          merchantName: '當期米芝蓮晚餐',
          amountCents: 300_000,
          accountId: acc['Mox 信用卡']!,
          expenseAccountId: acc['餐飲']!,
          occurredAt: cycleMidIso(0),
        });
        await postAnnualTx({
          txKind: 'refund',
          merchantName: '朋友夾錢晚餐',
          amountCents: 100_000,
          accountId: acc['ckc_Payme']!,
          expenseAccountId: acc['餐飲']!,
          occurredAt: cycleMidIso(0),
        });
        await postAnnualTx({
          txKind: 'expense',
          merchantName: '幫公司代買設備（不計收支）',
          amountCents: 5_000_000,
          accountId: acc['ckc_中國銀行']!,
          expenseAccountId: acc['購物服飾']!,
          excludeFromBudget: true,
          occurredAt: cycleMidIso(0),
        });

        // 週期 -3：收入 25,000 + 交通 1,000
        await postAnnualTx({
          txKind: 'income',
          merchantName: '三個月前出糧',
          amountCents: 2_500_000,
          accountId: acc['ckc_中國銀行']!,
          revenueAccountId: acc['薪金及收入']!,
          occurredAt: cycleMidIso(-3),
        });
        await postAnnualTx({
          txKind: 'expense',
          merchantName: '高鐵車票',
          amountCents: 100_000,
          accountId: acc['ckc_octopus']!,
          expenseAccountId: acc['交通']!,
          occurredAt: cycleMidIso(-3),
        });

        // 週期 -11（12 期內最舊一期）：娛樂訂閱 4,000
        await postAnnualTx({
          txKind: 'expense',
          merchantName: '大阪機票酒店',
          amountCents: 400_000,
          accountId: acc['Mox 信用卡']!,
          expenseAccountId: acc['娛樂訂閱']!,
          occurredAt: cycleMidIso(-11),
        });

        // 週期 -12（超出 12 期視窗）：不應被計入 endOffset=0 年度統計
        await postAnnualTx({
          txKind: 'expense',
          merchantName: '一年前過期消費',
          amountCents: 999_900,
          accountId: acc['Mox 信用卡']!,
          expenseAccountId: acc['購物服飾']!,
          occurredAt: cycleMidIso(-12),
        });

        // 額外建立 9 筆小額支出，驗證 largestExpenses 上限為 10 筆
        for (let i = 1; i <= 9; i += 1) {
          await postAnnualTx({
            txKind: 'expense',
            merchantName: `日常消費 #${i}`,
            amountCents: 10_000 * i, // 100..900 HKD
            accountId: acc['ckc_銀包']!,
            expenseAccountId: acc['日用超市']!,
            occurredAt: cycleMidIso(-1),
          });
        }

        const res = await annualApp.request('/api/dashboard/annual?endOffset=0');
        expect(res.status).toBe(200);
        const data = (await res.json()) as AnnualSummaryResponseDto;

        // 總收入 = 3,000,000 + 2,500,000 = 5,500,000
        // 總淨支出 = (300,000 - 100,000) + 100,000 + 400,000 + sum(10,000..90,000 = 450,000) = 1,150,000
        expect(data.cycleCount).toBe(12);
        expect(data.cycles).toHaveLength(12);
        expect(data.paydayOfMonth).toBe(7);
        expect(data.totalIncomeCents).toBe(5_500_000);
        expect(data.totalExpenseCents).toBe(1_150_000);
        expect(data.netSavingsCents).toBe(4_350_000);
        expect(data.avgMonthlyIncomeCents).toBe(floorDivInt(5_500_000, 12));
        expect(data.avgMonthlyExpenseCents).toBe(floorDivInt(1_150_000, 12));
        expect(data.savingsRatePercent).toBe(Math.round((4_350_000 / 5_500_000) * 1000) / 10);

        // 分類排行（按淨支出降序）：日用超市 450,000 > 娛樂訂閱 400,000 > 餐飲 200,000 > 交通 100,000
        expect(data.categoryRankings.map((c) => c.expenseAccountName)).toEqual([
          '日用超市',
          '娛樂訂閱',
          '餐飲',
          '交通',
        ]);
        expect(data.categoryRankings[0]!.spentCents).toBe(450_000);

        // 最大開支 Top 10：不含 excludeFromBudget=true 及 -12 期以外紀錄
        expect(data.largestExpenses).toHaveLength(10);
        expect(data.largestExpenses[0]!.merchantName).toBe('大阪機票酒店');
        expect(data.largestExpenses[1]!.merchantName).toBe('當期米芝蓮晚餐');
        expect(data.largestExpenses.some((e) => e.excludeFromBudget)).toBe(false);
        expect(data.largestExpenses.some((e) => e.merchantName === '一年前過期消費')).toBe(false);

        // 無效 endOffset 應回傳 400
        const badOffset = await annualApp.request('/api/dashboard/annual?endOffset=abc');
        expect(badOffset.status).toBe(400);

        await assertDoubleEntryAndBalanceInvariants(annualDb);
      } finally {
        await annualDb.close?.();
      }
    });

    it('JSON 匯出 -> 預覽 -> 原子全量還原（含儲蓄罐、asset->liability 還卡數 transfer、v1.4 舊備份自動升級），並驗證 scope="cycle" 與各類損壞備份的 400 完整回滾', async () => {
      // 先建立一個儲蓄罐及一筆 asset->liability 還卡數 transfer，確保匯出與還原端到端覆蓋還卡數與儲蓄罐
      const bocId = accountsByName['ckc_中國銀行']!;
      const moxCardId = accountsByName['Mox 信用卡']!;
      const repayRes = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'transfer',
          merchantName: '還 Mox 卡數',
          amountCents: 50_000,
          accountId: bocId,
          counterAccountId: moxCardId,
          note: 'R4 備份還原還卡數驗證',
        }),
      });
      expect(repayRes.status).toBe(201);

      const sfRes = await apiJson<{ fund: SinkingFundDto }>('/api/sinking-funds', {
        method: 'POST',
        body: JSON.stringify({
          name: '年度備份儲蓄罐',
          icon: '💼',
          color: '#007AFF',
          targetAmountCents: 500_000,
          currentAmountCents: 120_000,
        }),
      });
      expect(sfRes.status).toBe(201);

      const exportRes = await apiJson<any>('/api/data/export?format=json&scope=all');
      expect(exportRes.status).toBe(200);
      const backupSnapshot = exportRes.data;
      expect(backupSnapshot.version).toBe('1.4');
      expect(backupSnapshot.schemaVersion).toBe('1.5');
      expect(backupSnapshot.scope).toBe('all');
      expect(backupSnapshot.sinkingFunds).toHaveLength(1);
      expect(backupSnapshot.sinkingFundEvents.length).toBeGreaterThanOrEqual(1);

      // 預覽必須只讀且通過驗證
      const previewRes = await apiJson<BackupRestorePreviewDto>('/api/data/restore/preview', {
        method: 'POST',
        body: JSON.stringify(backupSnapshot),
      });
      expect(previewRes.status).toBe(200);
      expect(previewRes.data.valid).toBe(true);
      expect(previewRes.data.scope).toBe('all');
      expect(previewRes.data.counts.entries).toBe(backupSnapshot.entries.length);
      expect(previewRes.data.counts.sinkingFunds).toBe(1);

      // 拒絕 scope="cycle" 備份檔
      const cycleExportRes = await apiJson<any>('/api/data/export?format=json&scope=cycle&cycleOffset=0');
      expect(cycleExportRes.status).toBe(200);
      const rejectCyclePreview = await apiJson('/api/data/restore/preview', {
        method: 'POST',
        body: JSON.stringify(cycleExportRes.data),
      });
      expect(rejectCyclePreview.status).toBe(400);
      const rejectCycleCommit = await apiJson('/api/data/restore/commit', {
        method: 'POST',
        body: JSON.stringify(cycleExportRes.data),
      });
      expect(rejectCycleCommit.status).toBe(400);

      // 在現有帳簿額外新增一筆交易，模擬還原前的新增異動
      const moxId = accountsByName['Mox 信用卡']!;
      const diningId = accountsByName['餐飲']!;
      const extraTx = await apiJson('/api/transactions/manual', {
        method: 'POST',
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: '還原後應被覆蓋的交易',
          amountCents: 33_300,
          accountId: moxId,
          expenseAccountId: diningId,
        }),
      });
      expect(extraTx.status).toBe(201);
      const mutatedEntriesCount = await countJournalEntries();
      const mutatedMoxBalance = await getAccountBalance(moxId);
      expect(mutatedEntriesCount).toBe(backupSnapshot.entries.length + 1);

      // 1. 損壞備份回滾測試集（commit 必須全部 400 且保留現有資料 100% 完整）
      // (a) 結構錯誤（缺少 accounts）
      const badSchema = structuredClone(backupSnapshot);
      delete badSchema.accounts;
      expect(
        (await apiJson('/api/data/restore/commit', { method: 'POST', body: JSON.stringify(badSchema) })).status,
      ).toBe(400);

      // (b) 複式分錄借貸不平衡（篡改第一筆支出明細金額但保留總額）
      const unbalancedLines = structuredClone(backupSnapshot);
      const firstExpense = unbalancedLines.entries.find((e: any) => e.txKind === 'expense');
      expect(firstExpense).toBeTruthy();
      firstExpense.lines[0].deltaCents += 100;
      expect(
        (await apiJson('/api/data/restore/commit', { method: 'POST', body: JSON.stringify(unbalancedLines) })).status,
      ).toBe(400);

      // (c) account.balance_cents 與 SUM(journal_lines.delta_cents) 不符
      const badAccountBal = structuredClone(backupSnapshot);
      badAccountBal.accounts[0].balance_cents = toSafeCents(badAccountBal.accounts[0].balance_cents) + 500;
      expect(
        (await apiJson('/api/data/restore/commit', { method: 'POST', body: JSON.stringify(badAccountBal) })).status,
      ).toBe(400);

      // (d) 破損外鍵（journal_lines.accountId 指向不存在 UUID）
      const brokenFk = structuredClone(backupSnapshot);
      brokenFk.entries[0].lines[0].accountId = '00000000-0000-4000-8000-999999999999';
      expect(
        (await apiJson('/api/data/restore/commit', { method: 'POST', body: JSON.stringify(brokenFk) })).status,
      ).toBe(400);

      // 確認四次失敗還原後，現有帳簿資料 100% 絲毫無損
      expect(await countJournalEntries()).toBe(mutatedEntriesCount);
      expect(await getAccountBalance(moxId)).toBe(mutatedMoxBalance);

      // 2. 執行合法全量原子還原
      const commitRes = await apiJson<BackupRestoreCommitResultDto>('/api/data/restore/commit', {
        method: 'POST',
        body: JSON.stringify(backupSnapshot),
      });
      expect(commitRes.status).toBe(200);
      expect(commitRes.data.restored).toBe(true);
      expect(commitRes.data.counts.entries).toBe(backupSnapshot.entries.length);
      expect(commitRes.data.counts.sinkingFunds).toBe(1);
      expect(await countJournalEntries()).toBe(backupSnapshot.entries.length);
      expect(await getAccountBalance(moxId)).toBe(mutatedMoxBalance - 33_300);

      // 3. 驗證舊版 v1.4 JSON 備份（無 sinkingFunds，但有 budgetSettings.reservedFundCents = 800,000）自動轉換為「備用金」儲蓄罐
      const legacyV14 = structuredClone(backupSnapshot);
      delete legacyV14.schemaVersion;
      delete legacyV14.sinkingFunds;
      delete legacyV14.sinkingFundEvents;
      legacyV14.budgetSettings = {
        paydayOfMonth: 7,
        monthlySavingsGoalCents: 300_000,
        reservedFundCents: 800_000,
      };
      const legacyRestoreRes = await apiJson<BackupRestoreCommitResultDto>('/api/data/restore/commit', {
        method: 'POST',
        body: JSON.stringify(legacyV14),
      });
      expect(legacyRestoreRes.status).toBe(200);

      const summaryAfterLegacy = await apiJson('/api/dashboard/summary');
      expect(summaryAfterLegacy.data.safeToSpend.reservedFundCents).toBe(800_000);
      expect(summaryAfterLegacy.data.sinkingFunds).toHaveLength(1);
      expect(summaryAfterLegacy.data.sinkingFunds[0].name).toBe('備用金');
      expect(summaryAfterLegacy.data.sinkingFunds[0].currentAmountCents).toBe(800_000);

      // 復原回正常快照狀態並移除測試儲蓄罐
      await apiJson('/api/data/restore/commit', {
        method: 'POST',
        body: JSON.stringify(backupSnapshot),
      });
      await apiJson(`/api/sinking-funds/${sfRes.data.fund.id}`, { method: 'DELETE' });
      await assertDoubleEntryAndBalanceInvariants(db);
    });

    it('JSON 還原容錯：2 筆以上交易帶有 dedupeKey: "" 時預覽與寫入皆回傳 200（無 PG 23505 500 錯誤）且正規化為 NULL', async () => {
      const exportRes = await apiJson<any>('/api/data/export?format=json&scope=all');
      expect(exportRes.status).toBe(200);
      const snapshotWithEmptyDedupe = structuredClone(exportRes.data);
      expect(snapshotWithEmptyDedupe.entries.length).toBeGreaterThanOrEqual(2);

      snapshotWithEmptyDedupe.entries[0].dedupeKey = '';
      snapshotWithEmptyDedupe.entries[1].dedupeKey = '';

      const previewRes = await apiJson<BackupRestorePreviewDto>('/api/data/restore/preview', {
        method: 'POST',
        body: JSON.stringify(snapshotWithEmptyDedupe),
      });
      expect(previewRes.status).toBe(200);
      expect(previewRes.data.valid).toBe(true);

      const commitRes = await apiJson<BackupRestoreCommitResultDto>('/api/data/restore/commit', {
        method: 'POST',
        body: JSON.stringify(snapshotWithEmptyDedupe),
      });
      expect(commitRes.status).toBe(200);
      expect(commitRes.data.restored).toBe(true);

      const emptyKeysRes = await db.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM journal_entries WHERE dedupe_key = ''`,
      );
      expect(Number(emptyKeysRes.rows[0]?.cnt ?? 0)).toBe(0);

      const checkedRows = await db.query<{ dedupe_key: string | null }>(
        `SELECT dedupe_key FROM journal_entries WHERE id = ANY($1::uuid[])`,
        [[snapshotWithEmptyDedupe.entries[0].id, snapshotWithEmptyDedupe.entries[1].id]],
      );
      expect(checkedRows.rows).toHaveLength(2);
      expect(checkedRows.rows.every((r) => r.dedupe_key === null)).toBe(true);

      await assertDoubleEntryAndBalanceInvariants(db);
    });
  });

  // =========================================================================
  // R5. Orphan Receipt Cleanup & S3 ListObjectsV2 SigV4 Signing
  // =========================================================================
  describe('R5 孤兒收據自動清理與 Neon Object Storage S3 ListObjectsV2 簽章', () => {
    it('POST /api/data/receipts/cleanup：dryRun 僅模擬；正式清理只刪除逾時孤兒，絕不刪已關聯或未滿保留期圖片', async () => {
      const paymeId = accountsByName['ckc_Payme']!;
      const diningId = accountsByName['餐飲']!;

      // 建立專屬的清理測試 store，確保不受前述案例的收據數量干擾
      const cleanupStore = createMemoryReceiptStore();
      const cleanupApp = createApp({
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
          return cleanupStore;
        },
      });

      const nowMs = Date.now();
      const refOldKey = 'receipts/referenced-old.jpg';
      const orphanOldKey = 'receipts/orphan-old.jpg';
      const orphanFreshKey = 'receipts/orphan-fresh.jpg';

      await cleanupStore.put(refOldKey, MINIMAL_JPEG_BYTES, 'image/jpeg');
      await cleanupStore.put(orphanOldKey, MINIMAL_JPEG_BYTES, 'image/jpeg');
      await cleanupStore.put(orphanFreshKey, MINIMAL_JPEG_BYTES, 'image/jpeg');

      cleanupStore.setLastModified(refOldKey, new Date(nowMs - 72 * 3600_000)); // 72h 前，已關聯
      cleanupStore.setLastModified(orphanOldKey, new Date(nowMs - 48 * 3600_000)); // 48h 前，孤兒
      cleanupStore.setLastModified(orphanFreshKey, new Date(nowMs - 1 * 3600_000)); // 1h 前，新孤兒

      // 將 referenced-old.jpg 關聯至一筆 journal_entries
      const postRef = await cleanupApp.request('/api/transactions/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          txKind: 'expense',
          merchantName: '收據保留驗證商戶',
          amountCents: 4_500,
          accountId: paymeId,
          expenseAccountId: diningId,
          receiptKey: refOldKey,
        }),
      });
      expect(postRef.status).toBe(201);

      // 1. dryRun: true 不得刪除任何檔案
      const dryRes = await cleanupApp.request('/api/data/receipts/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retentionHours: 24, dryRun: true }),
      });
      expect(dryRes.status).toBe(200);
      const dryData = (await dryRes.json()) as OrphanReceiptCleanupResultDto;
      expect(dryData.dryRun).toBe(true);
      expect(dryData.scannedCount).toBe(3);
      expect(dryData.referencedCount).toBe(1);
      expect(dryData.orphanCount).toBe(2);
      expect(dryData.skippedRecentCount).toBe(1);
      expect(dryData.deletedCount).toBe(0);
      expect(await cleanupStore.get(orphanOldKey)).not.toBeNull();

      // 2. 正式清理 retentionHours: 24 -> 只刪除 orphan-old.jpg
      const realRes = await cleanupApp.request('/api/data/receipts/cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retentionHours: 24, dryRun: false }),
      });
      expect(realRes.status).toBe(200);
      const realData = (await realRes.json()) as OrphanReceiptCleanupResultDto;
      expect(realData.dryRun).toBe(false);
      expect(realData.scannedCount).toBe(3);
      expect(realData.referencedCount).toBe(1);
      expect(realData.orphanCount).toBe(2);
      expect(realData.skippedRecentCount).toBe(1);
      expect(realData.deletedCount).toBe(1);
      expect(realData.deletedKeys).toEqual([orphanOldKey]);

      expect(await cleanupStore.get(orphanOldKey)).toBeNull();
      expect(await cleanupStore.get(refOldKey)).not.toBeNull();
      expect(await cleanupStore.get(orphanFreshKey)).not.toBeNull();
    });

    it('scheduleAutoOrphanCleanup 冷卻與背景 DB 連線管理驗證', async () => {
      resetAutoOrphanCleanupCooldownForTests();
      const autoStore = createMemoryReceiptStore();
      await autoStore.put('receipts/auto-orphan-old.jpg', MINIMAL_JPEG_BYTES, 'image/jpeg');
      autoStore.setLastModified('receipts/auto-orphan-old.jpg', new Date(Date.now() - 36 * 3600_000));

      let resolveDbCalls = 0;
      let bgCleanupCalls = 0;
      const pendingTasks: Promise<unknown>[] = [];

      const fakeCtx = {
        executionCtx: {
          waitUntil(p: Promise<unknown>) {
            pendingTasks.push(p);
          },
        },
      };

      scheduleAutoOrphanCleanup(
        fakeCtx,
        () => autoStore,
        async () => {
          resolveDbCalls += 1;
          return {
            db,
            async cleanup() {
              bgCleanupCalls += 1;
            },
          };
        },
        24,
      );

      // 立即第二次呼叫必須被冷卻時間攔截
      scheduleAutoOrphanCleanup(
        fakeCtx,
        () => autoStore,
        async () => {
          resolveDbCalls += 1;
          return { db };
        },
        24,
      );

      await Promise.all(pendingTasks);
      expect(resolveDbCalls).toBe(1);
      expect(bgCleanupCalls).toBe(1);
      expect(await autoStore.get('receipts/auto-orphan-old.jpg')).toBeNull();

      // 也直接覆蓋 cleanupOrphanReceipts 參數防呆（負 retentionHours 降級為 24h）
      await autoStore.put('receipts/fresh-check.jpg', MINIMAL_JPEG_BYTES, 'image/jpeg');
      const fallbackCheck = await cleanupOrphanReceipts(db, autoStore, { retentionHours: -5 });
      expect(fallbackCheck.skippedRecentCount).toBe(1);
      expect(fallbackCheck.deletedCount).toBe(0);
    });

    it('createNeonS3ReceiptStore ListObjectsV2 XML 解析（分頁、XML 實體、壞日期安全保留）與 RFC 3986 SigV4 查詢字串簽章', async () => {
      const capturedUrls: string[] = [];
      const capturedAuthHeaders: string[] = [];

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        capturedUrls.push(url);
        const headers = new Headers(init?.headers);
        capturedAuthHeaders.push(headers.get('authorization') ?? '');

        if (!url.includes('continuation-token=')) {
          // 第一頁：截斷並帶含特殊字元的 NextContinuationToken，測試 RFC 3986 編碼（%20 / %21 / %2A，絕非 '+'）
          const page1Xml = `<?xml version="1.0" encoding="UTF-8"?>
            <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
              <IsTruncated>true</IsTruncated>
              <NextContinuationToken>page 2!*(token)</NextContinuationToken>
              <Contents>
                <Key>receipts/item&amp;1.jpg</Key>
                <LastModified>2026-12-01T10:00:00.000Z</LastModified>
                <Size>1234</Size>
              </Contents>
              <Contents>
                <Key>receipts/bad-date-safe.jpg</Key>
                <LastModified>not-a-valid-date</LastModified>
                <Size>512</Size>
              </Contents>
            </ListBucketResult>`;
          return new Response(page1Xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
        }

        const page2Xml = `<?xml version="1.0" encoding="UTF-8"?>
          <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
            <IsTruncated>false</IsTruncated>
            <Contents>
              <Key>receipts/page2-item.png</Key>
              <Size>2048</Size>
            </Contents>
          </ListBucketResult>`;
        return new Response(page2Xml, { status: 200, headers: { 'Content-Type': 'application/xml' } });
      });

      const s3Store = createNeonS3ReceiptStore({
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'SECRET_TEST_KEY_FOR_SIGV4',
        endpoint: 'https://s3.example.neon.tech',
        region: 'us-east-1',
        bucket: 'uploads',
      });

      const beforeListMs = Date.now();
      const objects = await s3Store.list('receipts/');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(objects).toHaveLength(3);

      // XML 實體解碼 & 合法日期解析
      expect(objects[0]!.key).toBe('receipts/item&1.jpg');
      expect(objects[0]!.lastModified.toISOString()).toBe('2026-12-01T10:00:00.000Z');
      expect(objects[0]!.size).toBe(1234);

      // 壞日期 / 缺漏日期必須安全視為「最新」(>= beforeListMs - 1000)，絕不誤刪
      expect(objects[1]!.key).toBe('receipts/bad-date-safe.jpg');
      expect(objects[1]!.lastModified.getTime()).toBeGreaterThanOrEqual(beforeListMs - 1000);
      expect(objects[2]!.key).toBe('receipts/page2-item.png');
      expect(objects[2]!.lastModified.getTime()).toBeGreaterThanOrEqual(beforeListMs - 1000);

      // 驗證第一頁排序後的 canonical query string
      const url1 = new URL(capturedUrls[0]!);
      expect(url1.search).toBe('?list-type=2&prefix=receipts%2F');

      // 驗證第二頁 RFC 3986 嚴格編碼（空白為 %20，!*() 為 %21%2A%28%29，且按字元順序排在 list-type 之前）
      const url2 = new URL(capturedUrls[1]!);
      expect(url2.search).toBe(
        '?continuation-token=page%202%21%2A%28token%29&list-type=2&prefix=receipts%2F',
      );
      expect(url2.search).not.toContain('+');
      expect(capturedAuthHeaders[0]).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\//);
    });
  });

  // =========================================================================
  // R6. Backward Compatibility & Double-Entry Invariants
  // =========================================================================
  describe('R6 向後相容性 (/webhook, /ingest-text) 與全帳簿不變量最終核驗', () => {
    it('POST /api/transactions/webhook 與 POST /api/transactions/ingest-text 維持完全正常運作並保持雙重分錄平衡', async () => {
      const octopusId = accountsByName['ckc_octopus']!;
      const moxId = accountsByName['Mox 信用卡']!;
      const octBefore = await getAccountBalance(octopusId);
      const moxBefore = await getAccountBalance(moxId);
      const occurredAt = new Date().toISOString();

      const webhookRes = await apiJson('/api/transactions/webhook', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
        body: JSON.stringify({
          merchantName: '7-Eleven 灣仔',
          amount: 'HK$ 28.50',
          accountId: octopusId,
          occurredAt,
        }),
      });
      expect(webhookRes.status).toBe(201);
      expect(webhookRes.data.deduplicated).toBe(false);
      expect(webhookRes.data.amountCents).toBe(2_850);
      expect(await getAccountBalance(octopusId)).toBe(octBefore - 2_850);

      // 5 分鐘去重依然有效
      const dedupeRes = await apiJson('/api/transactions/webhook', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
        body: JSON.stringify({
          merchantName: '7-Eleven 灣仔',
          amount: '28.5',
          accountId: octopusId,
          occurredAt,
        }),
      });
      expect(dedupeRes.status).toBe(200);
      expect(dedupeRes.data.deduplicated).toBe(true);

      // ingest-text 純文字銀行通知解析仍正常運作
      const ingestRes = await apiJson('/api/transactions/ingest-text', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
        body: JSON.stringify({
          text: '您已使用 Mox 信用卡於 大家樂 消費 HK$54.00，多謝使用。',
          source: 'email_worker',
        }),
      });
      expect(ingestRes.status).toBe(201);
      expect(ingestRes.data.merchant).toBe('大家樂');
      expect(ingestRes.data.amountCents).toBe(5_400);
      expect(await getAccountBalance(moxId)).toBe(moxBefore + 5_400);

      // 全部 v1.5 測試結束後，再做最終全帳簿複式不變量核驗
      await assertDoubleEntryAndBalanceInvariants(db);
    });
  });
});
