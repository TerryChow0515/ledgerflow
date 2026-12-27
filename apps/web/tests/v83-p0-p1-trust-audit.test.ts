import { beforeEach, describe, expect, it } from 'vitest';
import { buildAiAssistantContextObject } from '../src/lib/byok-ai';
import {
  computeLocalAnalytics,
  computeLocalDashboardSummary,
  fetchLocalLedger,
} from '../src/lib/local-engine/vault-analytics';
import {
  localConfirmTransaction,
  localCreateAccount,
  localCreateManualTransaction,
  localGetSettings,
  localMaterializeRecurringEntries,
  localUpdateSettings,
} from '../src/lib/local-engine/vault-core';
import {
  buildLocalExportFile,
  localCommitCsvImport,
  localPreviewCsvImport,
} from '../src/lib/local-engine/vault-data';
import {
  createLedger,
  createStarterVault,
  getActiveLedgerId,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
  switchActiveLedger,
} from '../src/lib/local-engine/vault-store';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';
import { maskAmountsInText } from '../src/lib/privacy';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

describe('v8.3 P0 + 16-Row Classification Special Test + P1 State & Privacy Trust Suite', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('P0-1: parses PDF statements with ±HK$ signs, "-" placeholders, and headerless running balances with exact +14,305.50 net', () => {
    // 格式 A：±HK$ 符號位於幣種前方 + Balance 欄
    const signedCurrencyLines = [
      'Savings Account Statement',
      'Date Description Amount Balance',
      '2026-12-01 SALARY +HK$15,500.00 HK$20,000.00',
      '2026-12-03 OCTOPUS -HK$500.00 HK$19,500.00',
      '2026-12-05 ALIPAYHK -HK$250.00 HK$19,250.00',
      '2026-12-08 WELLCOME -HK$328.50 HK$18,921.50',
      '2026-12-10 NETFLIX -HK$78.00 HK$18,843.50',
      '2026-12-12 HK Electric -HK$80.00 HK$18,763.50',
      '2026-12-14 REFUND WELLCOME +HK$42.00 HK$18,805.50',
    ];
    const rowsA = parseHkBankStatementLines(signedCurrencyLines, { fallbackYear: 2026 });
    expect(rowsA).toHaveLength(7);
    const expSumA = rowsA
      .filter((r) => r.txKind === 'expense')
      .reduce((s, r) => s + r.amountCents, 0);
    const incSumA = rowsA
      .filter((r) => r.txKind === 'income')
      .reduce((s, r) => s + r.amountCents, 0);
    const refSumA = rowsA
      .filter((r) => r.txKind === 'refund')
      .reduce((s, r) => s + r.amountCents, 0);
    expect(expSumA).toBe(123_650); // HK$1,236.50（絕非 HK$57,858！）
    expect(incSumA + refSumA - expSumA).toBe(1_430_550); // +HK$14,305.50

    // 格式 B：Debit / Credit 雙欄以 "-" 作空白欄占位符（無正負號、無承前結餘行）
    const placeholderLines = [
      'Date Description Withdrawal Deposit Balance',
      '01/12/2026 SALARY - 15,500.00 20,000.00',
      '03/12/2026 OCTOPUS 500.00 - 19,500.00',
      '05/12/2026 ALIPAYHK 250.00 - 19,250.00',
    ];
    const rowsB = parseHkBankStatementLines(placeholderLines, { fallbackYear: 2026 });
    expect(rowsB.map((r) => [r.merchantName, r.amountCents, r.txKind])).toEqual([
      ['SALARY', 1_550_000, 'income'],
      ['OCTOPUS', 50_000, 'expense'],
      ['ALIPAYHK', 25_000, 'expense'],
    ]);
  });

  it('16-row HK statement benchmark: shared CSV & PDF engine nets paired FPS self-transfers, isolates topups/ATM/card payments, and learns merchant stems', async () => {
    const vault0 = await loadVault();
    const bank = vault0.accounts.find((a) => a.name === '銀行戶口')!;
    const food = vault0.accounts.find((a) => a.name === '餐飲')!;

    const csvRows16 = [
      'Date,Description,Amount,Balance (HKD)',
      '2026-12-07,SALARY,15500.00,20000.00',
      '2026-12-07,MTR CORPORATION,-15.50,19984.50',
      '2026-12-03,WELLCOME STORE 102,-128.00,19856.50',
      '2026-12-04,CSL MOBILE,-198.00,19658.50',
      '2026-12-05,HK Electric,-420.00,19238.50',
      '2026-12-06,NETFLIX.COM,-78.00,19160.50',
      '2026-12-07,TAMJAI SAMGOR,-64.00,19096.50',
      '2026-12-08,PARKNSHOP,-210.00,18886.50',
      '2026-12-09,FPS TRANSFER,-1000.00,17886.50',
      '2026-12-09,FPS TRANSFER,1000.00,18886.50',
      '2026-12-10,OCTOPUS TOPUP,-500.00,18386.50',
      '2026-12-11,ALIPAYHK TOPUP,-250.00,18136.50',
      '2026-12-12,ATM CASH WITHDRAWAL,-1000.00,17136.50',
      '2026-12-13,CREDIT CARD PAYMENT,-2500.00,14636.50',
      '2026-12-14,REFUND WELLCOME,80.00,14716.50',
      '2026-12-15,OPAQUE CORNER SHOP,-45.00,14671.50',
    ].join('\n');

    // v8.4 P0-1: 未建立 AlipayHK 帳戶時禁止靜默跌入 PayMe，必須標記 unmatchedAccountHint
    const preNoAlipay = await localPreviewCsvImport({ accountId: bank.id, csvText: csvRows16 });
    const missingAlipayRow = preNoAlipay.rows.find((r) => r.merchantName === 'ALIPAYHK TOPUP')!;
    expect(missingAlipayRow.counterAccountId).toBeNull();
    expect(missingAlipayRow.unmatchedAccountHint).toBe('AlipayHK');

    // 建立 AlipayHK 及第二銀行戶口後，重新預覽與匯入 16 筆基準全數自動配對成功（v9.0 不再臆測 PayMe 作為 FPS 對方戶口）
    await localCreateAccount({
      name: 'AlipayHK',
      kind: 'asset',
      subType: 'ewallet',
      icon: '💙',
      initialBalanceCents: 0,
    });
    await localCreateAccount({
      name: '第二銀行戶口',
      kind: 'asset',
      subType: 'bank',
      icon: '🏛️',
      initialBalanceCents: 0,
    });
    const preview = await localPreviewCsvImport({ accountId: bank.id, csvText: csvRows16 });
    expect(preview.totalParsed).toBe(16);

    const uncatRows = preview.rows.filter((r) => r.expenseAccountName === '待分類');
    expect(uncatRows.length).toBeLessThanOrEqual(3); // 實際僅 1 筆 OPAQUE CORNER SHOP 待分類！

    // HK Electric（含空白）精準命中固定訂閱
    expect(preview.rows.find((r) => r.merchantName === 'HK Electric')!.expenseAccountName).toBe(
      '固定訂閱',
    );
    // 正數退款沖銷日常雜費而非薪金收入
    const refundRow = preview.rows.find((r) => r.merchantName === 'REFUND WELLCOME')!;
    expect(refundRow.txKind).toBe('refund');
    expect(refundRow.expenseAccountName).toBe('日常雜費');

    // FPS 一出一入 $1,000 配對為 transfer (out + in)，增值 / ATM / 還卡全為 transfer
    const fpsLegs = preview.rows.filter((r) => r.merchantName === 'FPS TRANSFER');
    expect(fpsLegs).toHaveLength(2);
    expect(fpsLegs.every((r) => r.txKind === 'transfer')).toBe(true);
    expect(fpsLegs.map((r) => r.transferDirection).sort()).toEqual(['in', 'out']);

    for (const kw of ['OCTOPUS TOPUP', 'ALIPAYHK TOPUP', 'ATM CASH WITHDRAWAL', 'CREDIT CARD PAYMENT']) {
      expect(preview.rows.find((r) => r.merchantName === kw)!.txKind).toBe('transfer');
    }

    // 提交匯入後：收入絕不被 FPS +1,000 或退款虛增（只計 SALARY 15,500），且轉帳對淨額化為 0
    await localCommitCsvImport(
      {
        accountId: bank.id,
        rows: preview.rows.map((r) => ({
          occurredAt: r.occurredAt,
          merchantName: r.merchantName,
          txKind: r.txKind,
          amountCents: r.amountCents,
          expenseAccountId: r.expenseAccountId,
          counterAccountId: r.counterAccountId ?? null,
          transferDirection: r.transferDirection,
          excludeFromBudget: false,
        })),
      },
      { preserveCurrentBalance: false },
    );

    const analytics = await computeLocalAnalytics(0, new Date('2026-12-20T04:00:00Z'));
    expect(analytics.totalIncomeCents).toBe(1_550_000); // 只有 $15,500 薪金，無 $1,000 虛增！
    expect(inspectVaultIntegritySync(await loadVault(), 0).status).toBe('healthy');

    // 商戶品牌詞幹學習：手動將 KUNG FU TEA STORE 101 歸為餐飲，下次 KUNG FU TEA STORE 208 自動命中餐飲
    await localCommitCsvImport({
      accountId: bank.id,
      rows: [
        {
          occurredAt: '2026-12-16T04:00:00.000Z',
          merchantName: 'KUNG FU TEA STORE 101',
          txKind: 'expense',
          amountCents: 3_200,
          expenseAccountId: food.id,
        },
      ],
    });
    const nextBranch = await localPreviewCsvImport({
      accountId: bank.id,
      csvText: 'Date,Description,Amount\n2026-12-18,KUNG FU TEA STORE 208,-34.00',
    });
    expect(nextBranch.rows[0]!.expenseAccountName).toBe('餐飲');
  });

  it('P0-4 & P1-8: future-dated 2027 entries and pending_review recurring bills do not pollute current balances until due/confirmed', async () => {
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const bills = led0.expenseAccounts.find((a) => a.name === '固定訂閱')!;

    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '現有存款',
      amountCents: 1_000_000, // HK$10,000
      accountId: bank.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // 1. 新增 2027 年未來支出 HK$3,000 -> 現時帳戶餘額與流動資產維持 HK$10,000 不變！
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '2027 預定機票',
      amountCents: 300_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2027-06-15T12:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const dashAfterFuture = await computeLocalDashboardSummary();
    expect(dashAfterFuture.safeToSpend.liquidAssetsCents).toBe(1_000_000);

    // 2. 新增今日到期的固定訂閱 -> 生成 pending_review 待確認分錄，確認前正式餘額不變！
    await localUpdateSettings({
      upsertRecurringRule: {
        title: 'iCloud+ 200GB',
        amountCents: 2_300,
        dayOfMonth: 8,
        accountId: bank.id,
        expenseAccountId: bills.id,
        isActive: true,
      },
    });
    const mat = await localMaterializeRecurringEntries();
    expect(mat.generatedCount).toBe(1);
    expect(mat.entries[0]!.status).toBe('pending_review');

    const vBeforeConfirm = await loadVault();
    expect(vBeforeConfirm.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(1_000_000);
    expect(inspectVaultIntegritySync(vBeforeConfirm, 0).status).toBe('healthy');

    // 確認後才正式扣減 HK$23.00
    await localConfirmTransaction(mat.entries[0]!.id, {
      action: 'categorize',
      expenseAccountId: bills.id,
    });
    const vAfterConfirm = await loadVault();
    expect(vAfterConfirm.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(997_700);
    expect(inspectVaultIntegritySync(vAfterConfirm, 0).status).toBe('healthy');
  });

  it('P1-5/6/7 & P1-10/12/13: custom account transfer, multi-ledger isolation, payday envelope preservation, anonymized export & privacy masking', async () => {
    // P1-5: 自訂銀行 → 自訂信用卡轉帳還卡成功
    const { account: customBank } = await localCreateAccount({
      name: 'Mox 活期戶口',
      kind: 'asset',
      subType: 'bank',
      currency: 'HKD',
      initialBalanceCents: 500_000,
    });
    const { account: customCard } = await localCreateAccount({
      name: 'Mox Credit',
      kind: 'liability',
      subType: 'credit_card',
      currency: 'HKD',
      initialBalanceCents: 120_000,
    });
    await localCreateManualTransaction({
      txKind: 'transfer',
      merchantName: '還 Mox Credit 卡數',
      amountCents: 120_000,
      accountId: customBank.id,
      counterAccountId: customCard.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    const ledAfterTransfer = await fetchLocalLedger();
    expect(ledAfterTransfer.assetAccounts.find((a) => a.id === customBank.id)!.balanceCents).toBe(
      380_000,
    );
    expect(ledAfterTransfer.liabilityAccounts.find((a) => a.id === customCard.id)!.balanceCents).toBe(
      0,
    );

    // P1-7: 改出糧日（7 號 -> 28 號，跨 cycleKey 切換）仍完整保留信封預算總額
    const s0 = await localGetSettings();
    const foodCat = s0.expenseAccounts.find((a) => a.name === '餐飲')!;
    await localUpdateSettings({
      budgetSettings: {
        paydayOfMonth: 28,
        monthlySavingsGoalCents: 100_000,
        reservedFundCents: 0,
      },
      envelopes: [
        {
          expenseAccountId: foodCat.id,
          monthKey: s0.monthKey, // 模擬前端提交舊 monthKey
          icon: foodCat.icon,
          allocatedCents: 300_000,
          isEssential: true,
        },
      ],
    });
    const dashNewPayday = await computeLocalDashboardSummary();
    expect(
      dashNewPayday.envelopes.find((e) => e.expenseAccountId === foodCat.id)!.allocatedCents,
    ).toBe(300_000);

    // P1-6: 建立第二帳本並切回主帳本，設定 100% 隔離不串味
    const mainBookId = getActiveLedgerId();
    const tripBook = await createLedger('日本旅行', '✈️');
    await localUpdateSettings({
      budgetSettings: { paydayOfMonth: 15, monthlySavingsGoalCents: 0, reservedFundCents: 0 },
    });
    expect((await localGetSettings()).budgetSettings.paydayOfMonth).toBe(15);
    switchActiveLedger(mainBookId);
    expect((await localGetSettings()).budgetSettings.paydayOfMonth).toBe(28);
    void tripBook;

    // P1-12: 去識別化 CSV 匯出遮蔽真實商戶名與備註
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '私密診所 Dr Chan',
      amountCents: 85_000,
      accountId: customBank.id,
      expenseAccountId: foodCat.id,
      note: '私人病歷備註',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    const anonCsv = await buildLocalExportFile('csv', 'all', 0, { anonymize: true });
    expect(anonCsv.filename).toContain('anonymized');
    const csvText = await anonCsv.blob.text();
    expect(csvText).not.toContain('私密診所');
    expect(csvText).not.toContain('私人病歷備註');
    expect(csvText).toContain('已去敏商戶');

    // P1-13 & P1-10: AI 傳送內容剔除商戶／備註 + 隱藏金額自由文字遮蔽
    const aiCtx = await buildAiAssistantContextObject({
      includeMerchants: false,
      includeNotes: false,
    });
    const aiJson = JSON.stringify(aiCtx);
    expect(aiJson).not.toContain('私密診所');
    expect(aiJson).not.toContain('私人病歷備註');

    expect(maskAmountsInText('本期餐飲支出 HK$1,234.50，佔總預算 42.5%', true)).toBe(
      '本期餐飲支出 HK$••••，佔總預算 ••%',
    );
  });
});
