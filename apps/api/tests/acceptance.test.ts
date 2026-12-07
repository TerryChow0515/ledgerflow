import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  convertForeignCentsToHkdCents,
  formatForeignAmount,
  fromHkDateTimeLocalValue,
  getHkBillingCycle,
  getHkBillingCycleByOffset,
  parseHkdStringToCents,
  toHkDateTimeLocalValue,
  toSafeCents,
} from '@ledgerflow/shared';
import { seedDatabase } from '../db/seed-data.js';
import { createApp } from '../src/app.js';
import { createPgliteDbClient, loadSchemaSql } from '../src/db/node-client.js';
import type { DbClient } from '../src/db/types.js';
import { createMemoryReceiptStore } from '../src/services/storage.js';

const TEST_WEBHOOK_SECRET = 'test-hk-webhook-secret-2026';

describe('智帳通 LedgerFlow — Phase 1 + v1.1 完整驗收測試套件', () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let accountsByName: Record<string, string>;

  beforeAll(async () => {
    db = await createPgliteDbClient();
    const schemaSql = await loadSchemaSql();
    await db.execRaw!(schemaSql);
    const seed = await seedDatabase(db);
    accountsByName = seed.accountsByName;

    // 測試初始餘額設定（純整數分）
    await db.query(`UPDATE accounts SET balance_cents = 2850000 WHERE id = $1`, [accountsByName['ckc_中國銀行']]);
    await db.query(`UPDATE accounts SET balance_cents = 42500 WHERE id = $1`, [accountsByName['ckc_octopus']]);
    await db.query(`UPDATE accounts SET balance_cents = 186000 WHERE id = $1`, [accountsByName['ckc_Payme']]);
    await db.query(`UPDATE accounts SET balance_cents = 120000 WHERE id = $1`, [accountsByName['ckc_銀包']]);
    await db.query(`UPDATE accounts SET balance_cents = 235000 WHERE id = $1`, [accountsByName['Mox 信用卡']]);

    const memoryReceiptStore = createMemoryReceiptStore();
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
    });
  });

  afterAll(async () => {
    await db.close?.();
  });

  async function getAccountBalance(accountId: string): Promise<number> {
    const res = await db.query<{ balance_cents: string }>(
      `SELECT balance_cents FROM accounts WHERE id = $1`,
      [accountId],
    );
    return toSafeCents(res.rows[0]?.balance_cents ?? 0);
  }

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

  it('整數分/仙清洗驗證：支援 HK$、逗號、空白與數字無浮點誤差', () => {
    expect(parseHkdStringToCents('HK$ 45.50')).toBe(4550);
    expect(parseHkdStringToCents('HKD 1,234.5')).toBe(123450);
    expect(parseHkdStringToCents('＄58.50')).toBe(5850);
    expect(parseHkdStringToCents(64.5)).toBe(6450);
    expect(parseHkdStringToCents('0.10') + parseHkdStringToCents('0.20')).toBe(30);
  });

  it('v1.1 每月 7 號記帳週期計算驗證（12 月 5 號距出糧應為 2 天，週期 11/07 – 12/06）', () => {
    const dec5Hk = new Date('2026-12-05T10:00:00+08:00');
    const cycle = getHkBillingCycle(7, dec5Hk);
    expect(cycle.cycleLabel).toBe('11/07 – 12/06');
    expect(cycle.daysUntilNextPayday).toBe(2);
    expect(cycle.elapsedDays).toBe(29);
    expect(cycle.totalDaysInCycle).toBe(30);
    expect(cycle.cycleDates.length).toBe(30);
    expect(cycle.cycleDates[0]).toBe('2026-11-07');
    expect(cycle.cycleDates[cycle.cycleDates.length - 1]).toBe('2026-12-06');
  });

  it('驗收 1：Webhook 金額清洗（"HK$ 64.00"）、扁平回傳欄位與 5 分鐘去重', async () => {
    const octopusId = accountsByName['ckc_octopus']!;
    const diningId = accountsByName['餐飲']!;
    const balanceBefore = await getAccountBalance(octopusId);
    const occurredAt = new Date().toISOString();

    const unauth = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      body: JSON.stringify({ merchantName: '譚仔', amount: 'HK$64.00', accountId: octopusId }),
    });
    expect(unauth.status).toBe(401);

    const first = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        merchantName: '譚仔',
        amount: 'HK$ 64.00',
        accountId: octopusId,
        occurredAt,
      }),
    });

    expect(first.status).toBe(201);
    expect(first.data.deduplicated).toBe(false);
    expect(first.data.merchant).toBe('譚仔');
    expect(first.data.amountDisplay).toBe('HK$64.00');
    expect(first.data.dailyAllowanceDisplay).toMatch(/^HK\$/);
    expect(first.data.entry.status).toBe('confirmed');
    expect(first.data.entry.lines.some((l: any) => l.accountId === diningId && l.side === 'debit')).toBe(true);

    expect(await getAccountBalance(octopusId)).toBe(balanceBefore - 6400);

    const second = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        merchantName: '譚仔',
        amount: '64',
        accountId: octopusId,
        occurredAt,
      }),
    });

    expect(second.status).toBe(200);
    expect(second.data.deduplicated).toBe(true);
    expect(await getAccountBalance(octopusId)).toBe(balanceBefore - 6400);
  });

  it('v1.1 純文字銀行通知解析端點 POST /api/transactions/ingest-text', async () => {
    const res = await apiJson('/api/transactions/ingest-text', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        text: '您已使用 Mox 信用卡於 大家樂 消費 HK$52.50，感謝使用。',
        source: 'email_worker',
      }),
    });

    expect(res.status).toBe(201);
    expect(res.data.merchant).toBe('大家樂');
    expect(res.data.amountCents).toBe(5250);
    expect(res.data.amountDisplay).toBe('HK$52.50');
    expect(res.data.entry.status).toBe('confirmed');
  });

  it('驗收 2：未知商戶進入 pending_review，呼叫 /confirm 記住規則後再次發送自動歸類', async () => {
    const paymeId = accountsByName['ckc_Payme']!;
    const diningId = accountsByName['餐飲']!;
    const uncatId = accountsByName['待分類']!;

    const t1 = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const first = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        merchantName: '深水埗隱世車仔麵',
        amountCents: 5200,
        accountId: paymeId,
        occurredAt: t1,
      }),
    });

    expect(first.status).toBe(201);
    expect(first.data.entry.status).toBe('pending_review');
    expect(first.data.entry.lines.some((l: any) => l.accountId === uncatId)).toBe(true);

    const confirmRes = await apiJson(`/api/transactions/${first.data.entry.id}/confirm`, {
      method: 'PATCH',
      body: JSON.stringify({
        action: 'categorize',
        expenseAccountId: diningId,
        rememberRule: true,
        ruleKeyword: '深水埗隱世車仔麵',
      }),
    });

    expect(confirmRes.status).toBe(200);
    expect(confirmRes.data.entry.status).toBe('confirmed');
    expect(confirmRes.data.createdRuleKeyword).toBe('深水埗隱世車仔麵');

    const second = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        merchantName: '深水埗隱世車仔麵',
        amountCents: 5800,
        accountId: paymeId,
        occurredAt: new Date().toISOString(),
      }),
    });

    expect(second.status).toBe(201);
    expect(second.data.entry.status).toBe('confirmed');
    expect(second.data.entry.lines.some((l: any) => l.accountId === diningId)).toBe(true);
  });

  it('驗收 3：複式還卡數 transfer、不計入收支 excludeFromBudget、與 AA 抵銷 refund', async () => {
    const bocId = accountsByName['ckc_中國銀行']!;
    const moxId = accountsByName['Mox 信用卡']!;
    const paymeId = accountsByName['ckc_Payme']!;
    const diningId = accountsByName['餐飲']!;

    const summaryBefore = await apiJson('/api/dashboard/summary');
    const netVariableBefore = summaryBefore.data.pacing.netVariableSpendCents;
    const diningEnvBefore = summaryBefore.data.envelopes.find(
      (e: any) => e.expenseAccountId === diningId,
    );

    // 還卡數 transfer
    const transferRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'transfer',
        merchantName: '還 Mox 卡數',
        amountCents: 100000,
        accountId: bocId,
        counterAccountId: moxId,
      }),
    });
    expect(transferRes.status).toBe(201);

    // 代買報銷（excludeFromBudget = true）不應增加浮動預算支出
    const exclRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '幫同事代買咖啡',
        amountCents: 4500,
        accountId: paymeId,
        expenseAccountId: diningId,
        excludeFromBudget: true,
      }),
    });
    expect(exclRes.status).toBe(201);

    const summaryAfterExcl = await apiJson('/api/dashboard/summary');
    expect(summaryAfterExcl.data.pacing.netVariableSpendCents).toBe(netVariableBefore);

    // AA 夾錢 refund 抵銷餐飲支出
    const refundRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'refund',
        merchantName: '朋友夾錢譚仔',
        amountCents: 3000,
        accountId: paymeId,
        expenseAccountId: diningId,
      }),
    });
    expect(refundRes.status).toBe(201);

    const summaryAfterRefund = await apiJson('/api/dashboard/summary');
    const diningEnvAfter = summaryAfterRefund.data.envelopes.find(
      (e: any) => e.expenseAccountId === diningId,
    );
    expect(diningEnvAfter.spentCents).toBe(diningEnvBefore.spentCents - 3000);
  });

  it('驗收 4：原子刪改回滾與升級版餘額校準（adjustment 模式 & Watch 八達通直接計入交通模式）', async () => {
    const walletId = accountsByName['ckc_銀包']!;
    const octopusId = accountsByName['ckc_octopus']!;
    const diningId = accountsByName['餐飲']!;
    const transportId = accountsByName['交通']!;
    const walletBefore = await getAccountBalance(walletId);

    const created = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '樓下茶餐廳',
        amountCents: 8550,
        accountId: walletId,
        expenseAccountId: diningId,
      }),
    });
    expect(created.status).toBe(201);

    await apiJson(`/api/transactions/${created.data.entry.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ amountCents: 10000 }),
    });
    expect(await getAccountBalance(walletId)).toBe(walletBefore - 10000);

    await apiJson(`/api/transactions/${created.data.entry.id}`, { method: 'DELETE' });
    expect(await getAccountBalance(walletId)).toBe(walletBefore);

    // 模式 A：一般權益校準（不計支出）
    const adjRes = await apiJson(`/api/accounts/${walletId}/reconcile`, {
      method: 'POST',
      body: JSON.stringify({ actualBalanceCents: 150000, note: '銀包點算', mode: 'adjustment' }),
    });
    expect(adjRes.status).toBe(200);
    expect(adjRes.data.entry.txKind).toBe('adjustment');
    expect(await getAccountBalance(walletId)).toBe(150000);

    // 模式 B：Watch 八達通餘額校準直接計入「交通」支出分類
    const octBefore = await getAccountBalance(octopusId);
    const sumBeforeOct = await apiJson('/api/dashboard/summary');
    const transportBefore = sumBeforeOct.data.envelopes.find(
      (e: any) => e.expenseAccountId === transportId,
    ).spentCents;

    const octTarget = octBefore - 8800; // 本週搭車扣了 HK$88.00
    const octReconcile = await apiJson(`/api/accounts/${octopusId}/reconcile`, {
      method: 'POST',
      body: JSON.stringify({
        actualBalanceCents: octTarget,
        mode: 'expense',
        expenseAccountId: transportId,
        note: '每週手錶八達通對帳',
      }),
    });
    expect(octReconcile.status).toBe(200);
    expect(octReconcile.data.entry.txKind).toBe('expense');
    expect(await getAccountBalance(octopusId)).toBe(octTarget);

    const sumAfterOct = await apiJson('/api/dashboard/summary');
    const transportAfter = sumAfterOct.data.envelopes.find(
      (e: any) => e.expenseAccountId === transportId,
    ).spentCents;
    expect(transportAfter).toBe(transportBefore + 8800);
  });

  it('驗收 5：Safe-to-Spend 聯動、自由新增/隱藏分類與 Phase 1 異常預警', async () => {
    const moxId = accountsByName['Mox 信用卡']!;
    const shoppingId = accountsByName['購物服飾']!;
    const subId = accountsByName['娛樂訂閱']!;

    // 自由新增自訂分類
    const addCat = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        createExpenseCategory: {
          name: '寵物開支',
          icon: '🐶',
          allocatedCents: 100000,
          isEssential: false,
        },
      }),
    });
    expect(addCat.status).toBe(200);
    const petCat = addCat.data.allExpenseAccounts.find((a: any) => a.name === '寵物開支');
    expect(petCat).toBeTruthy();

    // 隱藏該分類
    const hideCat = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        toggleAccountActive: { accountId: petCat.id, isActive: false },
      }),
    });
    expect(hideCat.status).toBe(200);
    expect(hideCat.data.expenseAccounts.some((a: any) => a.id === petCat.id)).toBe(false);

    const before = await apiJson('/api/dashboard/summary');
    const debtBefore = before.data.safeToSpend.creditDebtCents;
    const dailyBefore = before.data.safeToSpend.dailyAllowanceCents;

    await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'UNIQLO 銅鑼灣',
        amountCents: 300000,
        accountId: moxId,
        expenseAccountId: shoppingId,
      }),
    });

    const after = await apiJson('/api/dashboard/summary');
    expect(after.data.safeToSpend.creditDebtCents).toBe(debtBefore + 300000);
    expect(after.data.safeToSpend.dailyAllowanceCents).toBeLessThan(dailyBefore);

    // 觸發 48 小時重複消費與訂閱加價 >5% 預警
    const nowMs = Date.now();
    await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'Starbucks 中環',
        amountCents: 4800,
        accountId: moxId,
        expenseAccountId: accountsByName['餐飲']!,
        occurredAt: new Date(nowMs - 3600_000).toISOString(),
      }),
    });
    await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'Starbucks 中環',
        amountCents: 4800,
        accountId: moxId,
        expenseAccountId: accountsByName['餐飲']!,
        occurredAt: new Date(nowMs).toISOString(),
      }),
    });
    await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'Netflix.com',
        amountCents: 10800,
        accountId: moxId,
        expenseAccountId: subId,
        isRecurring: true,
      }),
    });

    const summaryWithAlerts = await apiJson('/api/dashboard/summary');
    const alertTypes = summaryWithAlerts.data.alerts.map((a: any) => a.type);
    expect(alertTypes).toContain('POSSIBLE_DUPLICATE');
    expect(alertTypes).toContain('SUBSCRIPTION_HIKE');
  });
});

describe('智帳通 LedgerFlow — v1.2 商業級編輯、拆帳、搜尋批量與帳戶分類管理驗收測試', () => {
  let db: DbClient;
  let app: ReturnType<typeof createApp>;
  let accountsByName: Record<string, string>;
  let monthKey: string;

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

  async function assertAllAccountBalanceInvariants(): Promise<void> {
    const res = await db.query<{
      id: string;
      name: string;
      balance_cents: string;
      lines_sum: string;
    }>(
      `SELECT a.id, a.name, a.balance_cents, COALESCE(SUM(jl.delta_cents), 0) AS lines_sum
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       GROUP BY a.id, a.name, a.balance_cents`,
    );
    for (const row of res.rows) {
      expect(
        toSafeCents(row.balance_cents),
        `帳戶「${row.name}」(${row.id}) balance_cents 與 SUM(journal_lines.delta_cents) 不一致`,
      ).toBe(toSafeCents(row.lines_sum));
    }
  }

  beforeAll(async () => {
    db = await createPgliteDbClient();
    const schemaSql = await loadSchemaSql();
    await db.execRaw!(schemaSql);
    const seed = await seedDatabase(db);
    accountsByName = seed.accountsByName;
    monthKey = seed.monthKey;

    const memoryReceiptStore = createMemoryReceiptStore();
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
    });

    // 透過 /reconcile 建立期初餘額校準分錄，確保所有帳戶均嚴格滿足 balance_cents === SUM(journal_lines.delta_cents)
    const openingBalances: Array<[string, number]> = [
      ['ckc_中國銀行', 2850000],
      ['ckc_octopus', 42500],
      ['ckc_Payme', 186000],
      ['ckc_銀包', 120000],
      ['Mox 信用卡', 235000],
    ];
    for (const [name, cents] of openingBalances) {
      const res = await apiJson(`/api/accounts/${accountsByName[name]!}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({ actualBalanceCents: cents, mode: 'adjustment', note: '期初測試餘額' }),
      });
      expect(res.status).toBe(200);
    }
  });

  afterAll(async () => {
    await db.close?.();
  });

  it('v1.2-1：完整交易編輯（HK 日期時間往返、txKind 切換、excludeFromBudget、備註、UUID 校驗、禁止編輯 adjustment）', async () => {
    // HK datetime-local 往返與非法日期防呆
    const hkIso = fromHkDateTimeLocalValue('2026-12-01T21:35');
    expect(hkIso).toBe('2026-12-01T13:35:00.000Z');
    expect(toHkDateTimeLocalValue(hkIso)).toBe('2026-12-01T21:35');
    expect(() => fromHkDateTimeLocalValue('2026-02-30T12:00')).toThrow();
    expect(() => fromHkDateTimeLocalValue('2026-13-01T12:00')).toThrow();

    // 非法 UUID :id 必須回傳 400（而非 500）
    const badPatch = await apiJson('/api/transactions/not-a-uuid', {
      method: 'PATCH',
      body: JSON.stringify({ merchantName: 'test' }),
    });
    expect(badPatch.status).toBe(400);

    const badDelete = await apiJson('/api/transactions/not-a-uuid', {
      method: 'DELETE',
    });
    expect(badDelete.status).toBe(400);

    const badConfirm = await apiJson('/api/transactions/not-a-uuid/confirm', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'categorize', expenseAccountId: accountsByName['餐飲']! }),
    });
    expect(badConfirm.status).toBe(400);

    // 禁止編輯 adjustment 分錄
    const ledgerCheck = await apiJson('/api/ledger?txKind=adjustment');
    expect(ledgerCheck.status).toBe(200);
    const adjEntry = ledgerCheck.data.entries.find((e: any) => e.txKind === 'adjustment');
    expect(adjEntry).toBeTruthy();
    const editAdjRes = await apiJson(`/api/transactions/${adjEntry.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ note: '嘗試修改校準' }),
    });
    expect(editAdjRes.status).toBe(400);

    // 建立支出並完整編輯所有欄位
    const paymeId = accountsByName['ckc_Payme']!;
    const walletId = accountsByName['ckc_銀包']!;
    const bocId = accountsByName['ckc_中國銀行']!;
    const diningId = accountsByName['餐飲']!;
    const revenueId = accountsByName['薪金及收入']!;

    const paymeBefore = await getAccountBalance(paymeId);
    const walletBefore = await getAccountBalance(walletId);
    const summaryBefore = await apiJson('/api/dashboard/summary');
    const netVarBefore = summaryBefore.data.pacing.netVariableSpendCents;

    const created = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '舊茶餐廳',
        amountCents: 12000,
        accountId: paymeId,
        expenseAccountId: diningId,
        excludeFromBudget: false,
        isRecurring: false,
      }),
    });
    expect(created.status).toBe(201);
    const txId = created.data.entry.id;

    // 修改發生時間、商戶、備註、金額、帳戶、excludeFromBudget、isRecurring
    const edited = await apiJson(`/api/transactions/${txId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        occurredAt: hkIso,
        merchantName: '新精品小館',
        note: '同事聚餐備註',
        amountCents: 15000,
        accountId: walletId,
        excludeFromBudget: true,
        isRecurring: true,
      }),
    });
    expect(edited.status).toBe(200);
    expect(edited.data.entry.merchantName).toBe('新精品小館');
    expect(edited.data.entry.note).toBe('同事聚餐備註');
    expect(edited.data.entry.amountCents).toBe(15000);
    expect(edited.data.entry.excludeFromBudget).toBe(true);
    expect(edited.data.entry.isRecurring).toBe(true);
    expect(edited.data.entry.status).toBe('confirmed');
    expect(edited.data.entry.isUserLocked).toBe(true);
    expect(toHkDateTimeLocalValue(edited.data.entry.occurredAt)).toBe('2026-12-01T21:35');
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore);
    expect(await getAccountBalance(walletId)).toBe(walletBefore - 15000);

    // excludeFromBudget=true 時不計入浮動支出
    const summaryExcl = await apiJson('/api/dashboard/summary');
    expect(summaryExcl.data.pacing.netVariableSpendCents).toBe(netVarBefore);

    // 切回 excludeFromBudget=false（仍為 isRecurring=true 時屬固定開支，不計入浮動支出）
    const nowIso = new Date().toISOString();
    const inclRecurringRes = await apiJson(`/api/transactions/${txId}`, {
      method: 'PATCH',
      body: JSON.stringify({ excludeFromBudget: false, occurredAt: nowIso }),
    });
    expect(inclRecurringRes.status).toBe(200);
    const summaryInclRecurring = await apiJson('/api/dashboard/summary');
    expect(summaryInclRecurring.data.pacing.netVariableSpendCents).toBe(netVarBefore);

    // 取消 isRecurring 后即計入本週期浮動支出 pacing
    const inclVarRes = await apiJson(`/api/transactions/${txId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isRecurring: false }),
    });
    expect(inclVarRes.status).toBe(200);
    const summaryIncl = await apiJson('/api/dashboard/summary');
    expect(summaryIncl.data.pacing.netVariableSpendCents).toBe(netVarBefore + 15000);

    // txKind 切換：expense -> refund（不重傳 accountId / expenseAccountId）
    const toRefund = await apiJson(`/api/transactions/${txId}`, {
      method: 'PATCH',
      body: JSON.stringify({ txKind: 'refund' }),
    });
    expect(toRefund.status).toBe(200);
    expect(toRefund.data.entry.txKind).toBe('refund');
    expect(await getAccountBalance(walletId)).toBe(walletBefore + 15000);
    expect(
      toRefund.data.entry.lines.some((l: any) => l.accountId === diningId && l.deltaCents === -15000),
    ).toBe(true);

    // txKind 切換：refund -> income（不重傳 accountId / revenueAccountId）
    const toIncome = await apiJson(`/api/transactions/${txId}`, {
      method: 'PATCH',
      body: JSON.stringify({ txKind: 'income' }),
    });
    expect(toIncome.status).toBe(200);
    expect(toIncome.data.entry.txKind).toBe('income');
    expect(await getAccountBalance(walletId)).toBe(walletBefore + 15000);
    expect(
      toIncome.data.entry.lines.some((l: any) => l.accountId === revenueId && l.accountKind === 'revenue'),
    ).toBe(true);
    expect(toIncome.data.entry.lines.some((l: any) => l.accountKind === 'expense')).toBe(false);

    // txKind 切換：transfer -> expense（不重傳 accountId，必須保留轉出帳戶 bocId 而非轉入帳戶或待分類）
    const bocBefore = await getAccountBalance(bocId);
    const transferCreated = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'transfer',
        merchantName: '銀行轉入 PayMe',
        amountCents: 50000,
        accountId: bocId,
        counterAccountId: paymeId,
      }),
    });
    expect(transferCreated.status).toBe(201);
    const transferToExpense = await apiJson(`/api/transactions/${transferCreated.data.entry.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ txKind: 'expense', expenseAccountId: diningId }),
    });
    expect(transferToExpense.status).toBe(200);
    expect(transferToExpense.data.entry.txKind).toBe('expense');
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore);
    expect(await getAccountBalance(bocId)).toBe(bocBefore - 50000);
    expect(
      transferToExpense.data.entry.lines.some(
        (l: any) => l.accountId === bocId && l.deltaCents === -50000,
      ),
    ).toBe(true);
    expect(
      transferToExpense.data.entry.lines.some(
        (l: any) => l.accountId === diningId && l.deltaCents === 50000,
      ),
    ).toBe(true);

    // 清理本案例交易
    await apiJson(`/api/transactions/${txId}`, { method: 'DELETE' });
    await apiJson(`/api/transactions/${transferCreated.data.entry.id}`, { method: 'DELETE' });
    await assertAllAccountBalanceInvariants();
  });

  it('v1.2-2：單筆拆帳（含同分類多筆備註、asset <-> liability 符號翻轉、金額不符原子回滾、刪除回滾）', async () => {
    const paymeId = accountsByName['ckc_Payme']!;
    const moxId = accountsByName['Mox 信用卡']!;
    const walletId = accountsByName['ckc_銀包']!;
    const diningId = accountsByName['餐飲']!;
    const groceriesId = accountsByName['日用超市']!;

    const paymeBefore = await getAccountBalance(paymeId);
    const moxBefore = await getAccountBalance(moxId);
    const walletBefore = await getAccountBalance(walletId);
    const sumBefore = await apiJson('/api/dashboard/summary');
    const diningBefore = sumBefore.data.envelopes.find((e: any) => e.expenseAccountId === diningId).spentCents;
    const groceriesBefore = sumBefore.data.envelopes.find((e: any) => e.expenseAccountId === groceriesId).spentCents;

    const created = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'DONKI 拆帳測試',
        amountCents: 10000,
        accountId: paymeId,
        expenseAccountId: diningId,
      }),
    });
    expect(created.status).toBe(201);
    const entryId = created.data.entry.id;

    // 拆帳總和不等於 amountCents 必須回傳 400 且不產生任何餘額或分錄漂移
    const mismatchRes = await apiJson(`/api/transactions/${entryId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        amountCents: 10000,
        splits: [
          { expenseAccountId: diningId, amountCents: 6000, note: '熟食' },
          { expenseAccountId: groceriesId, amountCents: 3900, note: '金額少 1 元' },
        ],
      }),
    });
    expect(mismatchRes.status).toBe(400);
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore - 10000);

    // 合法拆帳（含同分類餐飲拆出兩行不同備註，並測試省略 amountCents 自動加總或精確相等）
    const splitRes = await apiJson(`/api/transactions/${entryId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        note: '整單備註',
        splits: [
          { expenseAccountId: diningId, amountCents: 4500, note: '壽司便當' },
          { expenseAccountId: diningId, amountCents: 1500, note: '抹茶飲品' },
          { expenseAccountId: groceriesId, amountCents: 4000, note: '廚房紙巾' },
        ],
      }),
    });
    expect(splitRes.status).toBe(200);
    expect(splitRes.data.entry.isSplit).toBe(true);
    expect(splitRes.data.entry.amountCents).toBe(10000);
    expect(splitRes.data.entry.note).toBe('整單備註');

    const expenseLines = splitRes.data.entry.lines.filter((l: any) => l.accountKind === 'expense');
    expect(expenseLines).toHaveLength(3);
    expect(expenseLines.map((l: any) => l.note)).toEqual(['壽司便當', '抹茶飲品', '廚房紙巾']);

    const sumAfterSplit = await apiJson('/api/dashboard/summary');
    const diningAfterSplit = sumAfterSplit.data.envelopes.find((e: any) => e.expenseAccountId === diningId).spentCents;
    const groceriesAfterSplit = sumAfterSplit.data.envelopes.find((e: any) => e.expenseAccountId === groceriesId).spentCents;
    expect(diningAfterSplit).toBe(diningBefore + 6000);
    expect(groceriesAfterSplit).toBe(groceriesBefore + 4000);

    // 修改拆帳總金額但未傳 splits 或 expenseAccountId 時必須拒絕（400）
    const amtWithoutSplits = await apiJson(`/api/transactions/${entryId}`, {
      method: 'PATCH',
      body: JSON.stringify({ amountCents: 12000 }),
    });
    expect(amtWithoutSplits.status).toBe(400);
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore - 10000);

    // 保留拆帳明細，僅將付款帳戶由 asset (PayMe) 切換至 liability (Mox 信用卡) -> 付款分錄符號必須由 -10000 翻轉為 +10000
    const switchToLiability = await apiJson(`/api/transactions/${entryId}`, {
      method: 'PATCH',
      body: JSON.stringify({ accountId: moxId }),
    });
    expect(switchToLiability.status).toBe(200);
    expect(switchToLiability.data.entry.isSplit).toBe(true);
    expect(switchToLiability.data.entry.lines.filter((l: any) => l.accountKind === 'expense')).toHaveLength(3);
    expect(
      switchToLiability.data.entry.lines.find((l: any) => l.accountId === moxId)?.deltaCents,
    ).toBe(10000);
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore);
    expect(await getAccountBalance(moxId)).toBe(moxBefore + 10000);

    // 再由 liability (Mox 信用卡) 切換至 asset (銀包) -> 付款分錄符號翻轉回 -10000
    const switchToAsset = await apiJson(`/api/transactions/${entryId}`, {
      method: 'PATCH',
      body: JSON.stringify({ accountId: walletId }),
    });
    expect(switchToAsset.status).toBe(200);
    expect(switchToAsset.data.entry.isSplit).toBe(true);
    expect(
      switchToAsset.data.entry.lines.find((l: any) => l.accountId === walletId)?.deltaCents,
    ).toBe(-10000);
    expect(await getAccountBalance(moxId)).toBe(moxBefore);
    expect(await getAccountBalance(walletId)).toBe(walletBefore - 10000);

    // 刪除拆帳交易後，所有帳戶餘額與信封支出完全回滾
    const delRes = await apiJson(`/api/transactions/${entryId}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(await getAccountBalance(walletId)).toBe(walletBefore);

    const sumAfterDelete = await apiJson('/api/dashboard/summary');
    expect(
      sumAfterDelete.data.envelopes.find((e: any) => e.expenseAccountId === diningId).spentCents,
    ).toBe(diningBefore);
    expect(
      sumAfterDelete.data.envelopes.find((e: any) => e.expenseAccountId === groceriesId).spentCents,
    ).toBe(groceriesBefore);

    await assertAllAccountBalanceInvariants();
  });

  it('v1.2-3：帳本搜尋篩選（HK 時區邊界、分頁 totalCount）與批量編輯／刪除單一交易原子性', async () => {
    const bocId = accountsByName['ckc_中國銀行']!;
    const paymeId = accountsByName['ckc_Payme']!;
    const moxId = accountsByName['Mox 信用卡']!;
    const diningId = accountsByName['餐飲']!;
    const groceriesId = accountsByName['日用超市']!;
    const shoppingId = accountsByName['購物服飾']!;
    const transportId = accountsByName['交通']!;

    const bocSnap = await getAccountBalance(bocId);
    const paymeSnap = await getAccountBalance(paymeId);
    const moxSnap = await getAccountBalance(moxId);

    const aRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'SearchAlphaCafe',
        amountCents: 3000,
        accountId: bocId,
        expenseAccountId: diningId,
        excludeFromBudget: false,
        occurredAt: '2026-11-15T10:00:00+08:00',
      }),
    });
    const bRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'SearchBetaMart',
        amountCents: 6000,
        accountId: paymeId,
        expenseAccountId: groceriesId,
        excludeFromBudget: true,
        // 對應 UTC 2026-11-15T16:30:00Z，香港時間為 2026-11-16 00:30+08:00
        occurredAt: '2026-11-16T00:30:00+08:00',
      }),
    });
    const cRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'transfer',
        merchantName: 'SearchGammaTransfer',
        amountCents: 10000,
        accountId: bocId,
        counterAccountId: paymeId,
        occurredAt: '2026-11-17T12:00:00+08:00',
      }),
    });
    const dRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'SearchDeltaShop',
        amountCents: 4500,
        accountId: moxId,
        expenseAccountId: shoppingId,
        excludeFromBudget: false,
        occurredAt: '2026-11-18T12:00:00+08:00',
      }),
    });
    expect(aRes.status).toBe(201);
    expect(bRes.status).toBe(201);
    expect(cRes.status).toBe(201);
    expect(dRes.status).toBe(201);

    const idA = aRes.data.entry.id;
    const idB = bRes.data.entry.id;
    const idC = cRes.data.entry.id;
    const idD = dRes.data.entry.id;

    // 幫 A 加備註、把 B 改成拆帳
    await apiJson(`/api/transactions/${idA}`, {
      method: 'PATCH',
      body: JSON.stringify({ note: '獨特備註AlphaKey' }),
    });
    await apiJson(`/api/transactions/${idB}`, {
      method: 'PATCH',
      body: JSON.stringify({
        splits: [
          { expenseAccountId: groceriesId, amountCents: 4000, note: '水果' },
          { expenseAccountId: diningId, amountCents: 2000, note: '熟食' },
        ],
      }),
    });

    // 多條件搜尋篩選驗證
    const qNote = await apiJson('/api/ledger?q=AlphaKey');
    expect(qNote.status).toBe(200);
    expect(qNote.data.totalCount).toBe(1);
    expect(qNote.data.entries[0].id).toBe(idA);

    const qTransfer = await apiJson('/api/ledger?q=Search&txKind=transfer');
    expect(qTransfer.status).toBe(200);
    expect(qTransfer.data.entries.map((e: any) => e.id)).toEqual([idC]);

    const qSplit = await apiJson(`/api/ledger?accountId=${paymeId}&isSplit=true`);
    expect(qSplit.status).toBe(200);
    expect(qSplit.data.entries.some((e: any) => e.id === idB)).toBe(true);
    expect(qSplit.data.entries.every((e: any) => e.isSplit === true)).toBe(true);

    const qCatExcl = await apiJson(`/api/ledger?categoryId=${groceriesId}&excludeFromBudget=true`);
    expect(qCatExcl.status).toBe(200);
    expect(qCatExcl.data.entries.map((e: any) => e.id)).toEqual([idB]);

    // HK 時區日期篩選：2026-11-16 僅應命中 B（HK 00:30，即便 UTC 仍為 11-15）
    const qHkDate = await apiJson('/api/ledger?dateFrom=2026-11-16&dateTo=2026-11-16');
    expect(qHkDate.status).toBe(200);
    expect(qHkDate.data.entries.map((e: any) => e.id)).toEqual([idB]);

    // 分頁 limit / offset 與 totalCount
    const qPaged = await apiJson('/api/ledger?q=Search&limit=2&offset=1');
    expect(qPaged.status).toBe(200);
    expect(qPaged.data.totalCount).toBe(4);
    expect(qPaged.data.entries).toHaveLength(2);

    // 批量原子性失敗測試（不得產生任何部分寫入）
    const bocMid = await getAccountBalance(bocId);
    const paymeMid = await getAccountBalance(paymeId);
    const moxMid = await getAccountBalance(moxId);

    // 1) 重複 entryIds
    const dupFail = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({ action: 'delete', entryIds: [idA, idA] }),
    });
    expect(dupFail.status).toBe(400);

    // 2) 批量改分類包含拆帳交易 idB -> 整個 batch 必須回滾，idA 不得被改動
    const splitCatFail = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update',
        entryIds: [idA, idB],
        updates: { expenseAccountId: transportId, excludeFromBudget: true },
      }),
    });
    expect(splitCatFail.status).toBe(400);
    const checkAUnchanged = await apiJson('/api/ledger?q=AlphaKey');
    expect(checkAUnchanged.data.entries[0].excludeFromBudget).toBe(false);
    expect(
      checkAUnchanged.data.entries[0].lines.some((l: any) => l.accountId === diningId),
    ).toBe(true);

    // 3) 批量改分類包含轉帳 idC -> 回滾
    const transferCatFail = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update',
        entryIds: [idA, idC],
        updates: { expenseAccountId: transportId },
      }),
    });
    expect(transferCatFail.status).toBe(400);

    // 4) 批量改用信用卡負債帳戶套用於含轉帳 idC 的批次 -> 回滾
    const liabOnTransferFail = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update',
        entryIds: [idA, idC],
        updates: { accountId: moxId },
      }),
    });
    expect(liabOnTransferFail.status).toBe(400);
    expect(await getAccountBalance(bocId)).toBe(bocMid);
    expect(await getAccountBalance(paymeId)).toBe(paymeMid);
    expect(await getAccountBalance(moxId)).toBe(moxMid);

    // 成功批量更新 [idA, idD]
    const batchUpdateRes = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update',
        entryIds: [idA, idD],
        updates: {
          expenseAccountId: transportId,
          excludeFromBudget: true,
          isRecurring: true,
        },
      }),
    });
    expect(batchUpdateRes.status).toBe(200);
    expect(batchUpdateRes.data.updatedCount).toBe(2);
    for (const ent of batchUpdateRes.data.entries) {
      expect(ent.excludeFromBudget).toBe(true);
      expect(ent.isRecurring).toBe(true);
      expect(ent.lines.some((l: any) => l.accountId === transportId)).toBe(true);
    }

    // 成功批量改付款帳戶（包含拆帳交易 idB，僅改 accountId 應保留拆帳結構並正確翻轉負債符號）
    const batchMoveAcc = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update',
        entryIds: [idA, idB],
        updates: { accountId: moxId },
      }),
    });
    expect(batchMoveAcc.status).toBe(200);
    const updatedB = batchMoveAcc.data.entries.find((e: any) => e.id === idB);
    expect(updatedB.isSplit).toBe(true);
    expect(updatedB.lines.filter((l: any) => l.accountKind === 'expense')).toHaveLength(2);
    expect(updatedB.lines.find((l: any) => l.accountId === moxId)?.deltaCents).toBe(6000);

    // 成功批量刪除 [idA, idB, idC, idD] 並驗證餘額完全還原
    const batchDel = await apiJson('/api/transactions/batch', {
      method: 'POST',
      body: JSON.stringify({ action: 'delete', entryIds: [idA, idB, idC, idD] }),
    });
    expect(batchDel.status).toBe(200);
    expect(batchDel.data.deletedCount).toBe(4);
    expect(await getAccountBalance(bocId)).toBe(bocSnap);
    expect(await getAccountBalance(paymeId)).toBe(paymeSnap);
    expect(await getAccountBalance(moxId)).toBe(moxSnap);
    await assertAllAccountBalanceInvariants();
  });

  it('v1.2-4：帳戶完整管理（新增連期初餘額、改名改屬性、排序、封存／解除封存不破壞歷史查詢與帳務平衡）', async () => {
    const uncatId = accountsByName['待分類']!;
    const diningId = accountsByName['餐飲']!;

    // 非法 UUID 與系統帳戶防呆
    expect(
      (await apiJson('/api/accounts/bad-uuid', { method: 'PATCH', body: JSON.stringify({ name: 'x' }) }))
        .status,
    ).toBe(400);
    expect(
      (await apiJson('/api/accounts/bad-uuid/reconcile', {
        method: 'POST',
        body: JSON.stringify({ actualBalanceCents: 0 }),
      })).status,
    ).toBe(400);
    expect(
      (await apiJson(`/api/accounts/${uncatId}`, { method: 'PATCH', body: JSON.stringify({ name: '改系統名' }) }))
        .status,
    ).toBe(400);
    expect(
      (await apiJson('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: '負債不可負數',
          kind: 'liability',
          subType: 'credit_card',
          initialBalanceCents: -100,
        }),
      })).status,
    ).toBe(400);

    // 建立資產與負債帳戶（均帶非零期初餘額）
    const createAsset = await apiJson('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({
        name: 'HSBC 儲蓄',
        kind: 'asset',
        subType: 'bank',
        currency: 'HKD',
        icon: '🏦',
        initialBalanceCents: 500000,
      }),
    });
    expect(createAsset.status).toBe(201);
    const hsbcId = createAsset.data.account.id;
    expect(createAsset.data.account.balanceCents).toBe(500000);

    const createLiab = await apiJson('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({
        name: 'HSBC Red 卡',
        kind: 'liability',
        subType: 'credit_card',
        currency: 'HKD',
        icon: '💳',
        initialBalanceCents: 80000,
      }),
    });
    expect(createLiab.status).toBe(201);
    const redCardId = createLiab.data.account.id;
    expect(createLiab.data.account.balanceCents).toBe(80000);
    await assertAllAccountBalanceInvariants();

    // 同 kind 重複名稱必須回傳 409
    const dupAcc = await apiJson('/api/accounts', {
      method: 'POST',
      body: JSON.stringify({ name: 'HSBC 儲蓄', kind: 'asset', subType: 'bank' }),
    });
    expect(dupAcc.status).toBe(409);

    // 改名、編輯屬性（subType / currency / icon）
    const patchAcc = await apiJson(`/api/accounts/${hsbcId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'HSBC 卓越理財',
        subType: 'ewallet',
        currency: 'USD',
        icon: '💎',
      }),
    });
    expect(patchAcc.status).toBe(200);
    expect(patchAcc.data.account.name).toBe('HSBC 卓越理財');
    expect(patchAcc.data.account.subType).toBe('ewallet');
    expect(patchAcc.data.account.currency).toBe('USD');
    expect(patchAcc.data.account.icon).toBe('💎');

    // 帳戶排序（傳入完整付款帳戶 ID 順序，將 redCardId 與 hsbcId 置頂）
    const ledgerBeforeOrder = await apiJson('/api/ledger');
    const otherAssetIds = ledgerBeforeOrder.data.assetAccounts
      .map((a: any) => a.id)
      .filter((id: string) => id !== hsbcId);
    const otherLiabIds = ledgerBeforeOrder.data.liabilityAccounts
      .map((a: any) => a.id)
      .filter((id: string) => id !== redCardId);
    const reorderRes = await apiJson('/api/accounts/reorder', {
      method: 'PUT',
      body: JSON.stringify({ accountIds: [redCardId, hsbcId, ...otherAssetIds, ...otherLiabIds] }),
    });
    expect(reorderRes.status).toBe(200);
    const ledgerAfterOrder = await apiJson('/api/ledger');
    expect(ledgerAfterOrder.data.liabilityAccounts[0].id).toBe(redCardId);
    expect(ledgerAfterOrder.data.assetAccounts[0].id).toBe(hsbcId);

    // 在新帳戶記一筆支出，再封存該帳戶
    const txRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '封存前交易',
        amountCents: 12300,
        accountId: hsbcId,
        expenseAccountId: diningId,
      }),
    });
    expect(txRes.status).toBe(201);
    const txId = txRes.data.entry.id;

    const sumActive = await apiJson('/api/dashboard/summary');
    const liquidActive = sumActive.data.safeToSpend.liquidAssetsCents;

    const archiveRes = await apiJson(`/api/accounts/${hsbcId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: false }),
    });
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.data.account.isActive).toBe(false);

    // 已封存帳戶應自 Safe-to-Spend 與 active 清單隱藏，但保留於 archivedAccounts 與 allPaymentAccounts
    const sumArchived = await apiJson('/api/dashboard/summary');
    expect(sumArchived.data.safeToSpend.liquidAssetsCents).toBe(liquidActive - 487700);

    const ledgerArchived = await apiJson(`/api/ledger?accountId=${hsbcId}`);
    expect(ledgerArchived.data.assetAccounts.some((a: any) => a.id === hsbcId)).toBe(false);
    expect(ledgerArchived.data.archivedAccounts.some((a: any) => a.id === hsbcId)).toBe(true);
    expect(ledgerArchived.data.entries.some((e: any) => e.id === txId)).toBe(true);
    expect(
      ledgerArchived.data.entries
        .find((e: any) => e.id === txId)
        .lines.some((l: any) => l.accountId === hsbcId && l.accountName === 'HSBC 卓越理財'),
    ).toBe(true);

    const settingsArchived = await apiJson('/api/settings');
    expect(settingsArchived.data.paymentAccounts.some((a: any) => a.id === hsbcId)).toBe(false);
    expect(settingsArchived.data.allPaymentAccounts.some((a: any) => a.id === hsbcId)).toBe(true);

    // 編輯已封存帳戶的歷史交易仍可正常更新餘額
    const editArchivedTx = await apiJson(`/api/transactions/${txId}`, {
      method: 'PATCH',
      body: JSON.stringify({ amountCents: 10000 }),
    });
    expect(editArchivedTx.status).toBe(200);
    expect(await getAccountBalance(hsbcId)).toBe(490000);

    // 解除封存
    const unarchiveRes = await apiJson(`/api/accounts/${hsbcId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: true }),
    });
    expect(unarchiveRes.status).toBe(200);
    const ledgerUnarchived = await apiJson('/api/ledger');
    expect(ledgerUnarchived.data.assetAccounts.some((a: any) => a.id === hsbcId)).toBe(true);
    await assertAllAccountBalanceInvariants();
  });

  it('v1.2-5：分類／信封編輯（icon 雙向同步與保留、排序）與安全刪除（未使用硬刪除、有歷史交易 409/停用/原子重新歸類）', async () => {
    const bocId = accountsByName['ckc_中國銀行']!;
    const diningId = accountsByName['餐飲']!;
    const uncatId = accountsByName['待分類']!;

    // 非支出帳戶與系統分類拒絕刪除
    expect((await apiJson(`/api/accounts/${bocId}`, { method: 'DELETE' })).status).toBe(400);
    expect((await apiJson(`/api/accounts/${uncatId}`, { method: 'DELETE' })).status).toBe(400);

    // 新增兩個測試分類
    const addCoffee = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        createExpenseCategory: {
          name: '咖啡茶飲',
          icon: '☕',
          allocatedCents: 50000,
          isEssential: false,
        },
      }),
    });
    expect(addCoffee.status).toBe(200);
    const coffeeId = addCoffee.data.allExpenseAccounts.find((a: any) => a.name === '咖啡茶飲').id;

    const addTemp = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        createExpenseCategory: {
          name: '臨時分類',
          icon: '🧪',
          allocatedCents: 10000,
          isEssential: false,
        },
      }),
    });
    const tempId = addTemp.data.allExpenseAccounts.find((a: any) => a.name === '臨時分類').id;

    // 透過 updateExpenseCategory 改名、改 icon、預算與 essential，並驗證 accounts <-> envelopes 同步
    const editCat = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        updateExpenseCategory: {
          accountId: coffeeId,
          name: '精品咖啡',
          icon: '🫖',
          allocatedCents: 75000,
          isEssential: true,
        },
      }),
    });
    expect(editCat.status).toBe(200);
    const updatedAcc = editCat.data.allExpenseAccounts.find((a: any) => a.id === coffeeId);
    const updatedEnv = editCat.data.envelopes.find((e: any) => e.expenseAccountId === coffeeId);
    expect(updatedAcc.name).toBe('精品咖啡');
    expect(updatedAcc.icon).toBe('🫖');
    expect(updatedEnv.icon).toBe('🫖');
    expect(updatedEnv.allocatedCents).toBe(75000);
    expect(updatedEnv.isEssential).toBe(true);

    // 透過 PATCH /api/accounts/:id 修改 icon 亦應同步信封 icon
    const patchCatIcon = await apiJson(`/api/accounts/${coffeeId}`, {
      method: 'PATCH',
      body: JSON.stringify({ icon: '🍵' }),
    });
    expect(patchCatIcon.status).toBe(200);

    // 透過 envelopes upsert 僅更新 allocatedCents（省略 icon 與 isEssential）不得把 icon 覆蓋為 📌
    const upsertBudgetOnly = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        envelopes: [
          {
            expenseAccountId: coffeeId,
            monthKey,
            allocatedCents: 80000,
          },
        ],
      }),
    });
    expect(upsertBudgetOnly.status).toBe(200);
    const preservedEnv = upsertBudgetOnly.data.envelopes.find((e: any) => e.expenseAccountId === coffeeId);
    expect(preservedEnv.icon).toBe('🍵');
    expect(preservedEnv.isEssential).toBe(true);
    expect(preservedEnv.allocatedCents).toBe(80000);

    // 排序支出分類（傳入完整分類 ID 順序，將 coffeeId 與 diningId 置頂）
    const otherExpIds = upsertBudgetOnly.data.expenseAccounts
      .map((a: any) => a.id)
      .filter((id: string) => id !== coffeeId && id !== diningId);
    const reorderCats = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        reorderExpenseCategories: [coffeeId, diningId, ...otherExpIds],
      }),
    });
    expect(reorderCats.status).toBe(200);
    expect(reorderCats.data.expenseAccounts[0].id).toBe(coffeeId);
    expect(reorderCats.data.expenseAccounts[1].id).toBe(diningId);
    const sumOrdered = await apiJson('/api/dashboard/summary');
    expect(sumOrdered.data.envelopes[0].expenseAccountId).toBe(coffeeId);

    // 未使用分類：?mode=disable 與無參數硬刪除
    const disableUnused = await apiJson(`/api/accounts/${tempId}?mode=disable`, {
      method: 'DELETE',
    });
    expect(disableUnused.status).toBe(200);
    expect(disableUnused.data).toMatchObject({ deleted: false, mode: 'disabled', usageCount: 0 });

    await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ toggleAccountActive: { accountId: tempId, isActive: true } }),
    });
    const hardDeleteUnused = await apiJson(`/api/accounts/${tempId}`, { method: 'DELETE' });
    expect(hardDeleteUnused.status).toBe(200);
    expect(hardDeleteUnused.data).toMatchObject({ deleted: true, mode: 'hard_delete', usageCount: 0 });

    // 已關聯歷史交易、商戶規則與定期規則的分類：安全刪除流程
    await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'BlueBottleTest',
        amountCents: 3500,
        accountId: bocId,
        expenseAccountId: coffeeId,
      }),
    });
    await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'ArabicaTest',
        amountCents: 1500,
        accountId: bocId,
        expenseAccountId: coffeeId,
      }),
    });
    const mrRes = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertMerchantRule: { keyword: 'BlueBottleRule', expenseAccountId: coffeeId, priority: 30 },
      }),
    });
    const createdMrId = mrRes.data.merchantRules.find((r: any) => r.keyword === 'BlueBottleRule').id;

    const rrRes = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertRecurringRule: {
          title: 'Coffee Club Subscription',
          merchantPattern: 'CoffeeClub',
          amountCents: 9900,
          dayOfMonth: 10,
          expenseAccountId: coffeeId,
        },
      }),
    });
    const createdRrId = rrRes.data.recurringRules.find(
      (r: any) => r.title === 'Coffee Club Subscription',
    ).id;

    // 1) 未帶 mode 時必須回傳 409 requiresResolution
    const conflictDel = await apiJson(`/api/accounts/${coffeeId}`, { method: 'DELETE' });
    expect(conflictDel.status).toBe(409);
    expect(conflictDel.data.requiresResolution).toBe(true);
    expect(conflictDel.data.usageCount).toBe(2);

    // 2) ?mode=disable 停用分類，保留歷史交易
    const softDel = await apiJson(`/api/accounts/${coffeeId}?mode=disable`, { method: 'DELETE' });
    expect(softDel.status).toBe(200);
    expect(softDel.data).toMatchObject({ deleted: false, mode: 'disabled', usageCount: 2 });

    // 3) 重新啟用後改以 ?mode=reassign 遷移至「餐飲」並刪除原分類
    await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ toggleAccountActive: { accountId: coffeeId, isActive: true } }),
    });
    const diningBalBefore = await getAccountBalance(diningId);
    const sumBeforeReassign = await apiJson('/api/dashboard/summary');
    const diningSpentBefore = sumBeforeReassign.data.envelopes.find(
      (e: any) => e.expenseAccountId === diningId,
    ).spentCents;

    const reassignDel = await apiJson(
      `/api/accounts/${coffeeId}?mode=reassign&reassignToAccountId=${diningId}`,
      { method: 'DELETE' },
    );
    expect(reassignDel.status).toBe(200);
    expect(reassignDel.data).toMatchObject({
      deleted: true,
      mode: 'reassigned',
      usageCount: 2,
      reassignToAccountId: diningId,
    });

    // 驗證餘額、信封支出、商戶規則、定期規則均原子遷移至 diningId
    expect(await getAccountBalance(diningId)).toBe(diningBalBefore + 5000);
    const sumAfterReassign = await apiJson('/api/dashboard/summary');
    expect(
      sumAfterReassign.data.envelopes.find((e: any) => e.expenseAccountId === diningId).spentCents,
    ).toBe(diningSpentBefore + 5000);

    const settingsAfterReassign = await apiJson('/api/settings');
    expect(settingsAfterReassign.data.allExpenseAccounts.some((a: any) => a.id === coffeeId)).toBe(
      false,
    );
    expect(
      settingsAfterReassign.data.merchantRules.find((r: any) => r.id === createdMrId)?.expenseAccountId,
    ).toBe(diningId);
    expect(
      settingsAfterReassign.data.recurringRules.find((r: any) => r.id === createdRrId)
        ?.expenseAccountId,
    ).toBe(diningId);

    // 清理測試規則
    await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ deleteMerchantRuleId: createdMrId, deleteRecurringRuleId: createdRrId }),
    });
    await assertAllAccountBalanceInvariants();
  });

  it('v1.2-6：商戶規則與定期規則行內編輯及開關狀態驗證', async () => {
    const paymeId = accountsByName['ckc_Payme']!;
    const snackId = accountsByName['零食']!;
    const diningId = accountsByName['餐飲']!;
    const uncatId = accountsByName['待分類']!;

    // 建立自訂商戶規則
    const createMr = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertMerchantRule: {
          keyword: 'HKTesterBakery',
          expenseAccountId: snackId,
          priority: 50,
          isActive: true,
        },
      }),
    });
    expect(createMr.status).toBe(200);
    const mrId = createMr.data.merchantRules.find((r: any) => r.keyword === 'HKTesterBakery').id;

    // 行內編輯並停用規則
    const editMr = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertMerchantRule: {
          id: mrId,
          keyword: 'HKTesterBakeryV2',
          expenseAccountId: diningId,
          priority: 5,
          isActive: false,
        },
      }),
    });
    expect(editMr.status).toBe(200);
    const editedMr = editMr.data.merchantRules.find((r: any) => r.id === mrId);
    expect(editedMr.keyword).toBe('HKTesterBakeryV2');
    expect(editedMr.expenseAccountId).toBe(diningId);
    expect(editedMr.priority).toBe(5);
    expect(editedMr.isActive).toBe(false);

    // 停用時 Webhook 應忽略該規則並落入待分類
    const whDisabled = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        merchantName: 'HKTesterBakeryV2',
        amountCents: 2800,
        accountId: paymeId,
        occurredAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      }),
    });
    expect(whDisabled.status).toBe(201);
    expect(whDisabled.data.entry.status).toBe('pending_review');
    expect(whDisabled.data.entry.lines.some((l: any) => l.accountId === uncatId)).toBe(true);

    // 重新啟用規則後再發送即自動歸類至 diningId
    await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertMerchantRule: {
          id: mrId,
          keyword: 'HKTesterBakeryV2',
          expenseAccountId: diningId,
          priority: 5,
          isActive: true,
        },
      }),
    });
    const whEnabled = await apiJson('/api/transactions/webhook', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_WEBHOOK_SECRET}` },
      body: JSON.stringify({
        merchantName: 'HKTesterBakeryV2',
        amountCents: 3200,
        accountId: paymeId,
        occurredAt: new Date().toISOString(),
      }),
    });
    expect(whEnabled.status).toBe(201);
    expect(whEnabled.data.entry.status).toBe('confirmed');
    expect(whEnabled.data.entry.lines.some((l: any) => l.accountId === diningId)).toBe(true);

    // 建立並編輯定期規則與切換 isActive
    const createRr = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertRecurringRule: {
          title: 'Test Cloud Storage',
          merchantPattern: 'CloudStore',
          amountCents: 7800,
          dayOfMonth: 18,
          expenseAccountId: snackId,
          isActive: true,
        },
      }),
    });
    const rrId = createRr.data.recurringRules.find((r: any) => r.title === 'Test Cloud Storage').id;

    const editRr = await apiJson('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        upsertRecurringRule: {
          id: rrId,
          title: 'Test Cloud Storage Pro',
          merchantPattern: 'CloudStorePro',
          amountCents: 11800,
          dayOfMonth: 22,
          expenseAccountId: diningId,
          isActive: false,
        },
      }),
    });
    expect(editRr.status).toBe(200);
    const editedRr = editRr.data.recurringRules.find((r: any) => r.id === rrId);
    expect(editedRr.title).toBe('Test Cloud Storage Pro');
    expect(editedRr.amountCents).toBe(11800);
    expect(editedRr.dayOfMonth).toBe(22);
    expect(editedRr.expenseAccountId).toBe(diningId);
    expect(editedRr.isActive).toBe(false);

    // 停用中的定期規則不應出現在 dashboard upcomingBills
    const sumAfterRr = await apiJson('/api/dashboard/summary');
    expect(sumAfterRr.data.upcomingBills.some((b: any) => b.id === rrId)).toBe(false);
  });

  it('v1.2-7：Schema 重複執行與 seedDatabase 冪等性檢查（含 icon 與 sort_order）', async () => {
    const freshDb = await createPgliteDbClient();
    try {
      const schemaSql = await loadSchemaSql();
      await freshDb.execRaw!(schemaSql);
      // 重複套用 schema.sql 必須完全冪等無錯誤
      await freshDb.execRaw!(schemaSql);

      const s1 = await seedDatabase(freshDb);
      const s2 = await seedDatabase(freshDb);
      expect(s1.insertedAccounts).toBeGreaterThan(0);
      expect(s2.insertedAccounts).toBe(0);
      expect(s2.insertedEnvelopes).toBe(0);
      expect(s2.insertedMerchantRules).toBe(0);
      expect(s2.insertedRecurringRules).toBe(0);

      const accRows = await freshDb.query<{ name: string; icon: string; sort_order: number }>(
        `SELECT name, icon, sort_order FROM accounts`,
      );
      expect(accRows.rows.length).toBe(s1.insertedAccounts);
      for (const row of accRows.rows) {
        expect(row.icon.length).toBeGreaterThan(0);
        expect(Number(row.sort_order)).toBeGreaterThan(0);
      }

      // 驗證 v1.2 新增欄位 note 存在且可查詢
      const noteCols = await freshDb.query<{ column_name: string; table_name: string }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'accounts' AND column_name IN ('icon', 'sort_order')) OR
             (table_name = 'journal_entries' AND column_name = 'note') OR
             (table_name = 'journal_lines' AND column_name = 'note')
           )`,
      );
      expect(noteCols.rows).toHaveLength(4);
    } finally {
      await freshDb.close?.();
    }
  });

  it('v1.3-1：getHkBillingCycleByOffset 跨年與負偏移帳期計算精準無誤差', () => {
    // 假設香港時間為 2026-02-05 14:00+08:00（尚未到 2 月 7 日，本週期應為 2026-01-07 ~ 2026-02-06）
    const now = new Date('2026-02-05T06:00:00.000Z');
    const c0 = getHkBillingCycleByOffset(7, 0, now);
    const cPrev1 = getHkBillingCycleByOffset(7, -1, now);
    const cPrev2 = getHkBillingCycleByOffset(7, -2, now);

    expect(c0.cycleKey).toBe('2026-01');
    expect(c0.startHkDate).toBe('2026-01-07');
    expect(c0.endHkDate).toBe('2026-02-06');

    expect(cPrev1.cycleKey).toBe('2025-12');
    expect(cPrev1.startHkDate).toBe('2025-12-07');
    expect(cPrev1.endHkDate).toBe('2026-01-06');
    expect(cPrev1.cycleLabel).toBe('12/07 – 01/06');

    expect(cPrev2.cycleKey).toBe('2025-11');
    expect(cPrev2.startHkDate).toBe('2025-11-07');
    expect(cPrev2.endHkDate).toBe('2025-12-06');
  });

  it('v1.3-2：POST /api/transactions/manual 支援備註、自選日期與即時多分類拆帳（含金額不符拒絕與刪除回滾）', async () => {
    const paymeId = accountsByName['ckc_Payme']!;
    const diningId = accountsByName['餐飲']!;
    const groceriesId = accountsByName['日用超市']!;

    const paymeBefore = await getAccountBalance(paymeId);

    // 拆帳總和與 amountCents 不符必須 400 且餘額零異動
    const badSplit = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'AEON 拆帳錯誤測試',
        amountCents: 15000,
        accountId: paymeId,
        note: '不應寫入',
        splits: [
          { expenseAccountId: diningId, amountCents: 8000 },
          { expenseAccountId: groceriesId, amountCents: 6000 },
        ],
      }),
    });
    expect(badSplit.status).toBe(400);
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore);

    // 合法即時拆帳 + 備註 + 自選日期
    const goodSplit = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: 'AEON 一次拆帳',
        amountCents: 15000,
        accountId: paymeId,
        note: '超市加熟食分開記',
        occurredAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        splits: [
          { expenseAccountId: diningId, amountCents: 6500, note: '壽司' },
          { expenseAccountId: groceriesId, amountCents: 8500, note: '日用品' },
        ],
      }),
    });
    expect(goodSplit.status).toBe(201);
    expect(goodSplit.data.entry.isSplit).toBe(true);
    expect(goodSplit.data.entry.note).toBe('超市加熟食分開記');
    expect(goodSplit.data.entry.lines.filter((l: any) => l.accountKind === 'expense')).toHaveLength(
      2,
    );
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore - 15000);

    // 刪除回滾
    const delRes = await apiJson(`/api/transactions/${goodSplit.data.entry.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    expect(await getAccountBalance(paymeId)).toBe(paymeBefore);
    await assertAllAccountBalanceInvariants();
  });

  it('v1.3-3：GET /api/dashboard/analytics 歷史週期報表、拆帳/退款彙總、6期趨勢與 GET /api/settings 優化驗證', async () => {
    const bocId = accountsByName['ckc_中國銀行']!;
    const diningId = accountsByName['餐飲']!;
    const transportId = accountsByName['交通']!;
    const revenueId = accountsByName['薪金及其他收入']!;

    // 取得本週期與上一週期時間點（確保落在正確區間）
    const c0 = getHkBillingCycleByOffset(7, 0);
    const cPrev = getHkBillingCycleByOffset(7, -1);
    const prevMidIso = new Date(
      (new Date(cPrev.startIso).getTime() + new Date(cPrev.endExclusiveIso).getTime()) / 2,
    ).toISOString();
    const currMidIso = new Date(
      (new Date(c0.startIso).getTime() + new Date(c0.endExclusiveIso).getTime()) / 2,
    ).toISOString();

    // 在「上一週期」建立 1 筆拆帳支出（HK$200 = 餐飲 120 + 交通 80）、1 筆 AA 退款（餐飲 -20）、1 筆不計收支（HK$500）、1 筆收入（HK$1000）
    const prevSplit = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '上期拆帳測試',
        amountCents: 20000,
        accountId: bocId,
        occurredAt: prevMidIso,
        splits: [
          { expenseAccountId: diningId, amountCents: 12000 },
          { expenseAccountId: transportId, amountCents: 8000 },
        ],
      }),
    });
    const prevRefund = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'refund',
        merchantName: '上期AA退款',
        amountCents: 2000,
        accountId: bocId,
        expenseAccountId: diningId,
        occurredAt: prevMidIso,
      }),
    });
    const prevExcluded = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '上期公司代墊不計收支',
        amountCents: 50000,
        accountId: bocId,
        expenseAccountId: diningId,
        excludeFromBudget: true,
        occurredAt: prevMidIso,
      }),
    });
    const prevIncome = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'income',
        merchantName: '上期薪金',
        amountCents: 100000,
        accountId: bocId,
        revenueAccountId: revenueId,
        occurredAt: prevMidIso,
      }),
    });
    expect(prevSplit.status).toBe(201);
    expect(prevRefund.status).toBe(201);
    expect(prevExcluded.status).toBe(201);
    expect(prevIncome.status).toBe(201);

    // 查詢上一週期報表 (cycleOffset=-1)
    const prevAnalytics = await apiJson('/api/dashboard/analytics?cycleOffset=-1');
    expect(prevAnalytics.status).toBe(200);
    expect(prevAnalytics.data.cycleOffset).toBe(-1);
    expect(prevAnalytics.data.cycleKey).toBe(cPrev.cycleKey);
    expect(prevAnalytics.data.trend).toHaveLength(6);

    // 上期淨支出應含 20000 - 2000 = 18000（不含 50000 不計收支）
    expect(prevAnalytics.data.totalExpenseCents).toBeGreaterThanOrEqual(18000);
    expect(prevAnalytics.data.totalIncomeCents).toBeGreaterThanOrEqual(100000);
    expect(prevAnalytics.data.netCashflowCents).toBe(
      prevAnalytics.data.totalIncomeCents - prevAnalytics.data.totalExpenseCents,
    );

    // 驗證不計收支的 50000 不會出現在 topExpenses
    expect(
      prevAnalytics.data.topExpenses.some((e: any) => e.id === prevExcluded.data.entry.id),
    ).toBe(false);
    expect(
      prevAnalytics.data.topExpenses.some((e: any) => e.id === prevSplit.data.entry.id),
    ).toBe(true);

    // 驗證非法 cycleOffset 回傳 400
    const badOffset = await apiJson('/api/dashboard/analytics?cycleOffset=abc');
    expect(badOffset.status).toBe(400);

    // 在本週期查 cycleOffset=0 並確認 prevCycleExpenseCents 同步對上上一週期
    const currAnalytics = await apiJson('/api/dashboard/analytics?cycleOffset=0');
    expect(currAnalytics.status).toBe(200);
    expect(currAnalytics.data.cycleOffset).toBe(0);
    expect(currAnalytics.data.prevCycleExpenseCents).toBe(prevAnalytics.data.totalExpenseCents);

    // 同時驗證優化後的 GET /api/settings 回傳結構完整無缺
    const settingsRes = await apiJson('/api/settings');
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.data.monthKey).toBe(c0.cycleKey);
    expect(settingsRes.data.cycleLabel).toBe(c0.cycleLabel);
    expect(Array.isArray(settingsRes.data.envelopes)).toBe(true);
    expect(settingsRes.data.envelopes.length).toBeGreaterThan(0);
    expect(Array.isArray(settingsRes.data.allExpenseAccounts)).toBe(true);
    expect(Array.isArray(settingsRes.data.allPaymentAccounts)).toBe(true);

    // 清理本測試新增交易
    for (const id of [
      prevSplit.data.entry.id,
      prevRefund.data.entry.id,
      prevExcluded.data.entry.id,
      prevIncome.data.entry.id,
    ]) {
      await apiJson(`/api/transactions/${id}`, { method: 'DELETE' });
    }
    void currMidIso;
    await assertAllAccountBalanceInvariants();
  });

  it('v1.4-1：一鍵匯出 UTF-8 BOM CSV 與完整 JSON 備份（支援全量與指定帳期）', async () => {
    const csvRes = await app.request('/api/data/export?format=csv&scope=all');
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    // 驗證真實 UTF-8 BOM 位元組 (0xEF 0xBB 0xBF)
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder('utf-8').decode(csvBytes);
    expect(csvText).toContain('日期時間(HK)');
    expect(csvText).toContain('港幣金額(HKD)');

    const jsonRes = await app.request('/api/data/export?format=json&scope=cycle&cycleOffset=0');
    expect(jsonRes.status).toBe(200);
    const json = (await jsonRes.json()) as any;
    expect(json.version).toBe('1.4');
    expect(Array.isArray(json.accounts)).toBe(true);
    expect(Array.isArray(json.quickTemplates)).toBe(true);
    expect(Array.isArray(json.entries)).toBe(true);
  });

  it('v1.4-2：常用快捷範本 CRUD（GET / POST / PATCH / DELETE /api/templates）', async () => {
    const paymeId = accountsByName['ckc_Payme']!;
    const diningId = accountsByName['餐飲']!;

    const initial = await apiJson('/api/templates');
    expect(initial.status).toBe(200);
    expect(initial.data.templates.length).toBeGreaterThanOrEqual(4);

    const created = await apiJson('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        title: '早茶',
        icon: '🥟',
        txKind: 'expense',
        merchantName: '點心皇',
        amountCents: 6800,
        accountId: paymeId,
        expenseAccountId: diningId,
        note: '週末早茶',
      }),
    });
    expect(created.status).toBe(201);
    const tplId = created.data.template.id;
    expect(created.data.template.amountCents).toBe(6800);

    const patched = await apiJson(`/api/templates/${tplId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: '飲早茶', amountCents: 7200 }),
    });
    expect(patched.status).toBe(200);
    expect(patched.data.template.title).toBe('飲早茶');
    expect(patched.data.template.amountCents).toBe(7200);

    const deleted = await apiJson(`/api/templates/${tplId}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(deleted.data.deleted).toBe(true);
  });

  it('v1.4-3：外幣記帳與自動匯率換算（JPY 轉 HKD 整數分入帳並完整保留原幣欄位）', async () => {
    const moxId = accountsByName['Mox 信用卡']!;
    const diningId = accountsByName['餐飲']!;
    const moxBefore = await getAccountBalance(moxId);

    // 3,200 日圓 * 0.051 = HK$163.20 (16320 cents)
    const hkdCents = convertForeignCentsToHkdCents(320000, 0.051);
    expect(hkdCents).toBe(16320);
    expect(formatForeignAmount(320000, 'JPY')).toBe('¥3,200');

    const fxRes = await apiJson('/api/fx/rates');
    expect(fxRes.status).toBe(200);
    expect(fxRes.data.ratesToHkd.HKD).toBe(1);
    expect(fxRes.data.ratesToHkd.JPY).toBeGreaterThan(0);

    const created = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '東京一蘭拉麵',
        amountCents: hkdCents,
        originalCurrency: 'JPY',
        originalAmountCents: 320000,
        fxRate: 0.051,
        accountId: moxId,
        expenseAccountId: diningId,
      }),
    });
    expect(created.status).toBe(201);
    expect(created.data.entry.originalCurrency).toBe('JPY');
    expect(created.data.entry.originalAmountCents).toBe(320000);
    expect(created.data.entry.fxRate).toBeCloseTo(0.051, 5);
    expect(created.data.entry.amountCents).toBe(16320);
    expect(await getAccountBalance(moxId)).toBe(moxBefore + 16320);

    await apiJson(`/api/transactions/${created.data.entry.id}`, { method: 'DELETE' });
    expect(await getAccountBalance(moxId)).toBe(moxBefore);
    await assertAllAccountBalanceInvariants();
  });

  it('v1.4-4：收據圖片上傳、讀取、關聯交易與刪除完整流程（/api/receipts）', async () => {
    const paymeId = accountsByName['ckc_Payme']!;
    const diningId = accountsByName['餐飲']!;

    const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const form = new FormData();
    form.append('file', new Blob([fakePng], { type: 'image/png' }), 'receipt.png');

    const upRes = await app.request('/api/receipts', { method: 'POST', body: form });
    expect(upRes.status).toBe(201);
    const upData = (await upRes.json()) as any;
    expect(upData.receiptKey).toMatch(/^receipts\/.*\.png$/);

    // 讀取圖片串流
    const getRes = await app.request(`/api/receipts/${upData.receiptKey}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('image/png');
    const fetchedBytes = new Uint8Array(await getRes.arrayBuffer());
    expect(fetchedBytes.length).toBe(fakePng.length);

    // 建立附帶收據的交易
    const txRes = await apiJson('/api/transactions/manual', {
      method: 'POST',
      body: JSON.stringify({
        txKind: 'expense',
        merchantName: '附單據餐廳',
        amountCents: 9800,
        accountId: paymeId,
        expenseAccountId: diningId,
        receiptKey: upData.receiptKey,
      }),
    });
    expect(txRes.status).toBe(201);
    expect(txRes.data.entry.receiptKey).toBe(upData.receiptKey);

    // 清除收據並刪除物件
    const patchRes = await apiJson(`/api/transactions/${txRes.data.entry.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ receiptKey: null }),
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.entry.receiptKey).toBeNull();

    const delObj = await app.request(`/api/receipts/${upData.receiptKey}`, { method: 'DELETE' });
    expect(delObj.status).toBe(200);
    const afterDel = await app.request(`/api/receipts/${upData.receiptKey}`);
    expect(afterDel.status).toBe(404);

    await apiJson(`/api/transactions/${txRes.data.entry.id}`, { method: 'DELETE' });
    await assertAllAccountBalanceInvariants();
  });

  it('v1.4-5：帳單 CSV 批次匯入預覽（自動命中香港商戶規則 + 重複偵測）與原子寫入', async () => {
    const bocId = accountsByName['ckc_中國銀行']!;
    const bocBefore = await getAccountBalance(bocId);

    const sampleCsv = [
      '日期,描述,支出,存入,備註',
      '2026-11-20,譚仔三哥米線,64.00,,午餐',
      '2026-11-21,MTR 港鐵,14.50,,上班',
      '2026-11-22,公司出糧,,25000.00,11月薪金',
    ].join('\n');

    const prev1 = await apiJson('/api/data/import-csv/preview', {
      method: 'POST',
      body: JSON.stringify({ accountId: bocId, csvText: sampleCsv }),
    });
    expect(prev1.status).toBe(200);
    expect(prev1.data.totalParsed).toBe(3);
    expect(prev1.data.duplicateCount).toBe(0);
    // 譚仔三哥應自動配對「餐飲」、MTR 應自動配對「交通」
    expect(prev1.data.rows[0].expenseAccountName).toBe('餐飲');
    expect(prev1.data.rows[1].expenseAccountName).toBe('交通');
    expect(prev1.data.rows[2].txKind).toBe('income');

    // 原子批次寫入 3 筆交易
    const commitRes = await apiJson('/api/data/import-csv/commit', {
      method: 'POST',
      body: JSON.stringify({
        accountId: bocId,
        rows: prev1.data.rows.map((r: any) => ({
          occurredAt: r.occurredAt,
          merchantName: r.merchantName,
          txKind: r.txKind,
          amountCents: r.amountCents,
          expenseAccountId: r.expenseAccountId,
          note: r.note,
        })),
      }),
    });
    expect(commitRes.status).toBe(201);
    expect(commitRes.data.importedCount).toBe(3);

    // 驗證餘額精確變動：+2500000 - 6400 - 1450 = +2492150
    expect(await getAccountBalance(bocId)).toBe(bocBefore + 2500000 - 6400 - 1450);

    // 再次預覽同一份 CSV，必須全部偵測為疑似重複 (duplicateCount === 3)
    const prev2 = await apiJson('/api/data/import-csv/preview', {
      method: 'POST',
      body: JSON.stringify({ accountId: bocId, csvText: sampleCsv }),
    });
    expect(prev2.status).toBe(200);
    expect(prev2.data.duplicateCount).toBe(3);

    // 清理匯入的 3 筆交易
    for (const entry of commitRes.data.entries) {
      await apiJson(`/api/transactions/${entry.id}`, { method: 'DELETE' });
    }
    expect(await getAccountBalance(bocId)).toBe(bocBefore);
    await assertAllAccountBalanceInvariants();
  });
});
