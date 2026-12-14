import { beforeEach, describe, expect, it } from 'vitest';
import { buildLocalMonthlyReport } from '../src/lib/ai-monthly-report';
import { computeInvestmentPnL, computeTimeDepositMetrics } from '../src/lib/asset-portfolio';
import { compute30DayCashflowForecast } from '../src/lib/cashflow-forecast';
import { computeMultiCurrencyPortfolioSummary } from '../src/lib/fx-portfolio';
import { mergeDivergentVaults } from '../src/lib/google-drive';
import {
  calculateCardMonthlyRewards,
  recommendBestCardForExpense,
} from '../src/lib/hk-card-rewards';
import {
  calculateHkSalariesTax,
  extractTaxYearVaultSnapshot,
} from '../src/lib/hk-tax-estimator';
import {
  computeInstallmentPlanProgress,
  computeInstallmentsPortfolioSummary,
  getInstallmentAmountCents,
} from '../src/lib/installment-plans';
import {
  localBatchTransactions,
  localBatchUpdateMarketValues,
  localCreateAccount,
  localCreateInstallmentPlan,
  localCreateManualTransaction,
  localCreateSinkingFund,
  localCreateTemplate,
  localDeleteInstallmentPlan,
  localDeleteTransaction,
  localGetSettings,
  localListActiveWarranties,
  localListInstallmentPlans,
  localListTrashedEntries,
  localPostNextInstallment,
  localReconcileAccount,
  localRecordSinkingFundEvent,
  localRestoreTrashedEntry,
  localSetAssetMeta,
  localSetCardRewardRule,
  localSetEntryWarranty,
  localSettleAaReceivable,
  localSettleMaturedTimeDeposit,
  localUpdateSettings,
  localUpdateTransaction,
} from '../src/lib/local-engine/vault-core';
import { computeSharedSettlement } from '../src/lib/shared-settlement';
import { computeSubscriptionRadar } from '../src/lib/subscription-radar';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';
import {
  computeLocalAnalytics,
  computeLocalDashboardSummary,
  fetchLocalLedger,
} from '../src/lib/local-engine/vault-analytics';
import {
  buildLocalExportFile,
  localCommitCsvImport,
  localCommitJsonRestore,
  localPreviewCsvImport,
  localPreviewJsonRestore,
  parseCsvDateToUtcIso,
} from '../src/lib/local-engine/vault-data';
import {
  createLedger,
  createStarterVault,
  listLedgers,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
  switchActiveLedger,
} from '../src/lib/local-engine/vault-store';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';
import { buildCardRewardsExport, parseCardRewardsExport, planCardRewardsImport } from '../src/lib/card-rewards-io';
import { buildMonthlyPdfReportData } from '../src/lib/monthly-pdf-report';
import {
  processShortcutAutoEntryUrl,
  resolveShortcutAutoEntryUrl,
} from '../src/lib/shortcut-auto-entry';
import { parseCantoneseVoiceBatch } from '../src/lib/voice';

describe('v3.0 Local-First Double-Entry Vault Engine', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('maintains integer-cent double-entry invariants across income, expense, card repayment, AA settle, and sinking funds', async () => {
    const ledger0 = await fetchLocalLedger();
    const bank = ledger0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const card = ledger0.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const rev = ledger0.revenueAccounts[0]!;
    expect(bank).toBeTruthy();
    expect(card).toBeTruthy();
    expect(food).toBeTruthy();

    // 1. 出糧收入 HK$20,000.00 -> 銀行 +2,000,000 cents
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '公司出糧',
      amountCents: 2_000_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // 2. 用信用卡請朋友食飯 HK$300.00，其中朋友 AA 欠 HK$150.00
    const dinner = await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔三哥',
      amountCents: 30_000,
      accountId: card.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      tags: ['朋友飯局'],
      aaReceivables: [{ counterpartyName: '阿明', amountCents: 15_000, note: 'AA' }],
    });
    expect(dinner.entry.tags).toEqual(['朋友飯局']);

    // 3. 銀行還卡數 HK$100.00
    await localCreateManualTransaction({
      txKind: 'transfer',
      merchantName: '還信用卡',
      amountCents: 10_000,
      accountId: bank.id,
      counterAccountId: card.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const summary1 = await computeLocalDashboardSummary();
    // 銀行 = 2,000,000 - 10,000 = 1,990,000; 信用卡未還 = 30,000 - 10,000 = 20,000; 淨流動資產 = 1,970,000
    expect(summary1.safeToSpend.liquidAssetsCents).toBe(1_990_000);
    expect(summary1.safeToSpend.creditDebtCents).toBe(20_000);
    expect(summary1.safeToSpend.netLiquidAssetsCents).toBe(1_970_000);
    expect(summary1.aaReceivablesSummary?.openCount).toBe(1);
    expect(summary1.aaReceivablesSummary?.totalPendingCents).toBe(15_000);

    // 4. 阿明還款 HK$150.00（原子結算 -> 銀行 +15,000，餐飲淨支出由 30,000 降至 15,000）
    const aaId = summary1.aaReceivables![0]!.id;
    await localSettleAaReceivable(aaId, {
      amountCents: 15_000,
      accountId: bank.id,
    });

    // 5. 新增旅遊儲蓄罐並鎖定 HK$2,000.00
    const createdFund = await localCreateSinkingFund({
      name: '日本旅行',
      icon: '✈️',
      color: '#007AFF',
      targetAmountCents: 1_000_000,
      currentAmountCents: 100_000,
      targetDate: null,
    });
    await localRecordSinkingFundEvent(createdFund.fund.id, {
      type: 'contribution',
      amountCents: 100_000,
      note: '加碼',
    });

    const summary2 = await computeLocalDashboardSummary();
    // 銀行 = 1,990,000 + 15,000 = 2,005,000; 淨流動 = 1,985,000; 儲蓄罐鎖定 = 200,000
    expect(summary2.safeToSpend.liquidAssetsCents).toBe(2_005_000);
    expect(summary2.safeToSpend.reservedFundCents).toBe(200_000);
    expect(summary2.safeToSpend.safeToSpendCents).toBe(1_785_000);
    expect(summary2.aaReceivablesSummary?.openCount).toBe(0);

    const analytics = await computeLocalAnalytics(0);
    expect(analytics.totalExpenseCents).toBe(15_000);
    expect(analytics.totalIncomeCents).toBe(2_000_000);
    // 原本 30,000 餐飲支出扣除 AA 還款 15,000（退款自動繼承來源標籤），淨標籤支出為 15,000
    expect(analytics.tagBreakdown?.find((t) => t.tag === '朋友飯局')?.netSpentCents).toBe(15_000);
  });

  it('round-trips v1.6 JSON backup export and restore with 100% balance fidelity', async () => {
    const settings0 = await localGetSettings();
    const cash = settings0.paymentAccounts.find((a) => a.name === '現金')!;
    const food = settings0.expenseAccounts.find((a) => a.name === '餐飲')!;

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '茶餐廳早餐',
      amountCents: 4_800,
      accountId: cash.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const exported = await buildLocalExportFile('json', 'all');
    const jsonText = await exported.blob.text();
    const parsed = JSON.parse(jsonText);

    // 清空本機帳本後還原 JSON
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });

    const preview = await localPreviewJsonRestore(parsed);
    expect(preview.valid).toBe(true);
    expect(preview.counts.entries).toBe(1);

    const committed = await localCommitJsonRestore(parsed);
    expect(committed.restored).toBe(true);

    const restoredLedger = await fetchLocalLedger();
    expect(restoredLedger.entries).toHaveLength(1);
    expect(restoredLedger.entries[0]!.merchantName).toBe('茶餐廳早餐');
    expect(restoredLedger.assetAccounts.find((a) => a.name === '現金')?.balanceCents).toBe(-4_800);
  });

  it('parses local Cantonese single and multi-entry voice phrases without AI', () => {
    const lunch = parseCantoneseVoiceBatch('午飯五十二蚊');
    expect(lunch).toHaveLength(1);
    expect(lunch[0]!.amountCents).toBe(5_200);
    expect(lunch[0]!.txKind).toBe('expense');
    expect(lunch[0]!.suggestedCategoryHint).toBe('餐飲');

    const parknshop = parseCantoneseVoiceBatch('喺百佳買餸三百四十二');
    expect(parknshop).toHaveLength(1);
    expect(parknshop[0]!.amountCents).toBe(34_200);
    expect(parknshop[0]!.suggestedCategoryHint).toBe('日常');

    const taxi = parseCantoneseVoiceBatch('的士一百二');
    expect(taxi).toHaveLength(1);
    expect(taxi[0]!.amountCents).toBe(12_000);
    expect(taxi[0]!.suggestedCategoryHint).toBe('交通');

    const salary = parseCantoneseVoiceBatch('收到人工三萬蚊');
    expect(salary).toHaveLength(1);
    expect(salary[0]!.txKind).toBe('income');
    expect(salary[0]!.amountCents).toBe(3_000_000);

    const multi = parseCantoneseVoiceBatch('食飯 55 膠紙 15');
    expect(multi).toHaveLength(2);
    expect(multi[0]!.amountCents).toBe(5_500);
    expect(multi[1]!.amountCents).toBe(1_500);
  });

  it('supports 30-day soft delete trash restore, warranty tracking, multi-ledger isolation, and zero-server iOS Shortcut auto-entry', async () => {
    // 1. iOS Shortcut URL 自動入帳（自動匹配信用卡 + 商戶規則「譚仔」-> 餐飲）
    const autoRes = await processShortcutAutoEntryUrl(
      '?auto=1&merchant=%E8%AD%9A%E4%BB%94%E4%B8%89%E5%93%A5&amount=HK$64.00&card=%E4%BF%A1%E7%94%A8%E5%8D%A1',
      { skipTokenCheck: true },
    );
    expect(autoRes).not.toBeNull();
    expect(autoRes!.amountCents).toBe(6_400);
    expect(autoRes!.accountName).toBe('信用卡');
    expect(autoRes!.categoryName).toBe('餐飲');

    const led1 = await fetchLocalLedger();
    expect(led1.entries).toHaveLength(1);
    const entryId = led1.entries[0]!.id;

    // 2. 保養期設定
    const w = await localSetEntryWarranty(entryId, 12);
    expect(w?.months).toBe(12);
    expect((await localListActiveWarranties())).toHaveLength(1);

    // 3. 軟刪除進入 30 天垃圾桶 -> 還原後結餘精準恢復
    await localDeleteTransaction(entryId);
    expect((await fetchLocalLedger()).entries).toHaveLength(0);
    expect((await localListTrashedEntries())).toHaveLength(1);

    await localRestoreTrashedEntry(entryId);
    const ledRestored = await fetchLocalLedger();
    expect(ledRestored.entries).toHaveLength(1);
    expect(ledRestored.liabilityAccounts.find((a) => a.name === '信用卡')?.balanceCents).toBe(6_400);

    // 4. 多帳本隔離（新建日本旅行帳本不污染主帳本）
    const tripBook = await createLedger('日本旅行', '✈️', '#269A6B');
    expect(listLedgers()).toHaveLength(2);
    expect((await fetchLocalLedger()).entries).toHaveLength(0);

    switchActiveLedger('main');
    expect((await fetchLocalLedger()).entries).toHaveLength(1);
    expect(tripBook.name).toBe('日本旅行');
  });

  it('parses Hong Kong bank & credit card PDF statement lines with noise filtering, CR refunds, year rollover & duplicate detection', async () => {
    const ledger = await fetchLocalLedger();
    const card = ledger.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = ledger.expenseAccounts.find((a) => a.name === '餐飲')!;

    // 先建立一筆既有交易驗證重複偵測
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'TAMJAI SAMGOR HK',
      amountCents: 6_400,
      accountId: card.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      occurredAt: '2025-12-29T12:00:00+08:00',
    });

    const updatedLedger = await fetchLocalLedger();
    const sampleHsbcLines = [
      'HSBC RED CREDIT CARD STATEMENT',
      'Statement Date: 05 JAN 2026',
      'PREVIOUS BALANCE 1,500.00',
      '29 DEC 30 DEC TAMJAI SAMGOR HK 64.00',
      '02 JAN 03 JAN PARKNSHOP SUPERSTORE HKD 342.50',
      '03 JAN 04 JAN NETFLIX.COM 78.00',
      '04 JAN 04 JAN AUTOPAY PAYMENT - THANK YOU 1,500.00 CR',
      '04/01/2026 MTR CORPORATION 15.50',
      '05/01/2026 DELIVERY REFUND 45.00 CR',
      'NEW BALANCE 455.00',
      'MINIMUM PAYMENT 50.00',
      'PAGE 1 OF 2',
    ];

    const rows = parseHkBankStatementLines(sampleHsbcLines, {
      existingEntries: updatedLedger.entries,
      expenseAccounts: updatedLedger.expenseAccounts,
    });

    // 過濾掉 PREVIOUS BALANCE / NEW BALANCE / MINIMUM PAYMENT / PAGE 1 OF 2，精準抽出 6 筆
    expect(rows).toHaveLength(6);

    // 1. 跨年處理（2026年1月結單內的 29 DEC -> 2025-12-29）＋ 重複偵測自動取消勾選
    expect(rows[0]!.dateKey).toBe('2025-12-29');
    expect(rows[0]!.amountCents).toBe(6_400);
    expect(rows[0]!.isDuplicate).toBe(true);
    expect(rows[0]!.selected).toBe(false);

    // 2. PARKNSHOP 自動分類為「日常雜費」
    expect(rows[1]!.dateKey).toBe('2026-01-02');
    expect(rows[1]!.amountCents).toBe(34_250);
    expect(rows[1]!.expenseAccountName).toBe('日常雜費');
    expect(rows[1]!.selected).toBe(true);

    // 3. NETFLIX 自動分類為「娛樂購物」
    expect(rows[2]!.expenseAccountName).toBe('娛樂購物');
    expect(rows[2]!.amountCents).toBe(7_800);

    // 4. AUTOPAY PAYMENT 自動標記為還卡數通知且預設取消勾選
    expect(rows[3]!.isPaymentNotice).toBe(true);
    expect(rows[3]!.selected).toBe(false);

    // 5. DD/MM/YYYY MTR 自動分類為「交通」
    expect(rows[4]!.dateKey).toBe('2026-01-04');
    expect(rows[4]!.expenseAccountName).toBe('交通');
    expect(rows[4]!.amountCents).toBe(1_550);

    // 6. CR 退款識別為 refund
    expect(rows[5]!.txKind).toBe('refund');
    expect(rows[5]!.amountCents).toBe(4_500);
  });

  it('tracks time_deposit, investment & mpf in Total Net Worth without polluting Safe-to-Spend', async () => {
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const rev = led0.revenueAccounts[0]!;

    // 1. 銀行有 HK$100,000 流動現金
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '儲蓄入帳',
      amountCents: 10_000_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // 2. 新增「定期存款」與「美股 ETF」（初始市值 HK$50,000）
    const td = await localCreateAccount({
      name: '銀行定期存款',
      kind: 'asset',
      subType: 'time_deposit',
      currency: 'HKD',
      icon: '🏛️',
      initialBalanceCents: 0,
    });
    const etf = await localCreateAccount({
      name: '美股 ETF',
      kind: 'asset',
      subType: 'investment',
      currency: 'HKD',
      icon: '📈',
      initialBalanceCents: 5_000_000,
    });

    const sum1 = await computeLocalDashboardSummary();
    expect(sum1.safeToSpend.liquidAssetsCents).toBe(10_000_000);
    expect(sum1.safeToSpend.nonLiquidAssetsCents).toBe(5_000_000);
    expect(sum1.safeToSpend.safeToSpendCents).toBe(10_000_000);
    expect(sum1.safeToSpend.totalNetWorthCents).toBe(15_000_000);

    // 3. 由銀行轉 HK$30,000 做定期 -> Safe-to-Spend 扣減 HK$30,000，總淨資產維持 HK$150,000 不變
    await localCreateManualTransaction({
      txKind: 'transfer',
      merchantName: '敘造 3 個月定期',
      amountCents: 3_000_000,
      accountId: bank.id,
      counterAccountId: td.account.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const sum2 = await computeLocalDashboardSummary();
    expect(sum2.safeToSpend.liquidAssetsCents).toBe(7_000_000);
    expect(sum2.safeToSpend.nonLiquidAssetsCents).toBe(8_000_000);
    expect(sum2.safeToSpend.safeToSpendCents).toBe(7_000_000);
    expect(sum2.safeToSpend.totalNetWorthCents).toBe(15_000_000);

    // 4. 更新美股 ETF 市值至 HK$58,000 (+HK$8,000) -> 總淨資產升至 HK$158,000，Safe-to-Spend 仍為 HK$70,000
    await localReconcileAccount(etf.account.id, {
      actualBalanceCents: 5_800_000,
      mode: 'adjustment',
      note: '月底市值更新',
    });

    const sum3 = await computeLocalDashboardSummary();
    expect(sum3.safeToSpend.nonLiquidAssetsCents).toBe(8_800_000);
    expect(sum3.safeToSpend.totalNetWorthCents).toBe(15_800_000);
    expect(sum3.safeToSpend.safeToSpendCents).toBe(7_000_000);
  });

  it('v3.5 regressions: category edits & reorder, split/transfer guards, batch validation, UTC timestamps, CSV >15 rows, lossless conflict merge, shortcut token guard', async () => {
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const cash = led0.assetAccounts.find((a) => a.name === '現金')!;
    const card = led0.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const transport = led0.expenseAccounts.find((a) => a.name === '交通')!;

    // 1. ARCH-02: updateExpenseCategory & reorderExpenseCategories
    const updatedSet = await localUpdateSettings({
      updateExpenseCategory: {
        accountId: food.id,
        name: '外出用餐',
        icon: '🍜',
        allocatedCents: 350_000,
      },
      reorderExpenseCategories: [transport.id, food.id],
    });
    const renamedFood = updatedSet.allExpenseAccounts.find((a) => a.id === food.id)!;
    expect(renamedFood.name).toBe('外出用餐');
    expect(renamedFood.icon).toBe('🍜');
    expect(updatedSet.envelopes.find((e) => e.expenseAccountId === food.id)?.allocatedCents).toBe(
      350_000,
    );
    const reorderedTransport = updatedSet.allExpenseAccounts.find((a) => a.id === transport.id)!;
    expect(reorderedTransport.sortOrder).toBeLessThan(renamedFood.sortOrder);

    // 2. DE-04: 拆帳交易變更金額未附 splits 時拒絕，避免默默摧毀拆帳明細；轉帳改單側保留另一側
    const splitCreated = await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Donki 超市',
      amountCents: 20_000,
      accountId: card.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      splits: [
        { expenseAccountId: food.id, amountCents: 12_000, note: '熟食' },
        { expenseAccountId: transport.id, amountCents: 8_000, note: '其他' },
      ],
    });
    await expect(
      localUpdateTransaction(splitCreated.entry.id, { amountCents: 25_000 }),
    ).rejects.toThrow();

    const transferCreated = await localCreateManualTransaction({
      txKind: 'transfer',
      merchantName: '還卡數',
      amountCents: 5_000,
      accountId: bank.id,
      counterAccountId: card.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    // 只改轉出帳戶為 cash，轉入帳戶 card 必須保留
    const updatedTransfer = await localUpdateTransaction(transferCreated.entry.id, {
      accountId: cash.id,
    });
    expect(updatedTransfer.entry.lines.find((l) => l.side === 'credit')?.accountId).toBe(cash.id);
    expect(updatedTransfer.entry.lines.find((l) => l.side === 'debit')?.accountId).toBe(card.id);

    // 3. DE-05: 批量操作校驗（拒絕把支出分類 ID 當付款帳戶）
    await expect(
      localBatchTransactions({
        action: 'update',
        entryIds: [splitCreated.entry.id],
        updates: { accountId: food.id },
      }),
    ).rejects.toThrow();

    // 4. DE-06: 混合 +08:00 與 Z 時間戳在跨午夜邊界仍精準歸類
    const hkMidnightEntry = await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '深宵茶記',
      amountCents: 4_500,
      accountId: cash.id,
      expenseAccountId: food.id,
      occurredAt: '2026-06-07T00:30:00+08:00', // 等同 UTC 2026-06-06T16:30:00.000Z
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    expect(hkMidnightEntry.entry.occurredAt).toBe('2026-06-06T16:30:00.000Z');
    const sumForJune = await computeLocalDashboardSummary(new Date('2026-06-15T12:00:00+08:00'));
    expect(sumForJune.pacing.netVariableSpendCents).toBeGreaterThanOrEqual(4_500);

    // 5. DE-07: CSV DD/MM/YYYY 解析 + 超過 10 筆（15 筆）批次匯入成功
    expect(parseCsvDateToUtcIso('15/06/2026')).toBe('2026-06-15T04:00:00.000Z');
    const csvLines = ['Date,Description,Amount'];
    for (let i = 1; i <= 15; i++) {
      csvLines.push(`${String(i).padStart(2, '0')}/06/2026,HK Merchant ${i},${(i * 10).toFixed(2)}`);
    }
    const csvPreview = await localPreviewCsvImport({
      accountId: card.id,
      csvText: csvLines.join('\n'),
    });
    expect(csvPreview.totalParsed).toBe(15);
    // 信用卡帳戶正數預設為 expense
    expect(csvPreview.rows[0]!.txKind).toBe('expense');
    const csvCommit = await localCommitCsvImport({
      accountId: card.id,
      rows: csvPreview.rows.map((r) => ({
        occurredAt: r.occurredAt,
        merchantName: r.merchantName,
        txKind: r.txKind,
        amountCents: r.amountCents,
        expenseAccountId: r.expenseAccountId,
        excludeFromBudget: false,
        note: null,
      })),
    });
    expect(csvCommit.importedCount).toBe(15);

    // 6. SYNC-02: 雙端同時離線新增分錄時無損合併（不覆蓋任何一方資料）
    const baseVault = await loadVault();
    const localBranch = structuredClone(baseVault);
    const cloudBranch = structuredClone(baseVault);
    localBranch.revision = baseVault.revision + 1;
    cloudBranch.revision = baseVault.revision + 1;

    const localOnlyEntry = {
      ...hkMidnightEntry.entry,
      id: '11111111-1111-4111-8111-111111111111',
      merchantName: 'iPhone 離線消費',
    };
    const cloudOnlyEntry = {
      ...hkMidnightEntry.entry,
      id: '22222222-2222-4222-8222-222222222222',
      merchantName: 'Mac 雲端消費',
    };
    localBranch.entries.unshift(localOnlyEntry);
    cloudBranch.entries.unshift(cloudOnlyEntry);

    const merged = mergeDivergentVaults(localBranch, cloudBranch);
    expect(merged.entries.some((e) => e.id === localOnlyEntry.id)).toBe(true);
    expect(merged.entries.some((e) => e.id === cloudOnlyEntry.id)).toBe(true);
    expect(merged.revision).toBeGreaterThan(baseVault.revision + 1);

    // 7. SEC-01: 未附帶有效 token 的 ?auto=1 URL 絕不自動寫入，改為 needs_confirmation 草稿
    const countBefore = (await fetchLocalLedger()).totalCount;
    const untrusted = await resolveShortcutAutoEntryUrl(
      '?auto=1&merchant=EvilLink&amount=9999&card=信用卡',
    );
    expect(untrusted?.mode).toBe('needs_confirmation');
    expect((await fetchLocalLedger()).totalCount).toBe(countBefore);
  });

  it('v3.6 features: HK card cashback cap-aware recommendation, time deposit maturity & settlement, investment P&L, 30-day cashflow forecast, and couple settlement', async () => {
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const shopping = led0.expenseAccounts.find((a) => a.name === '娛樂購物')!;
    const rev = led0.revenueAccounts[0]!;

    // 1. 信用卡回贈管家：HSBC Red (購物 4%，上限 HK$40) vs Citi (餐飲 2%，基本 1%，無上限)
    const redCard = await localCreateAccount({
      name: 'HSBC Red 信用卡',
      kind: 'liability',
      subType: 'credit_card',
      currency: 'HKD',
      icon: '💳',
      initialBalanceCents: 0,
      paymentDueDay: 20,
    });
    const citiCard = await localCreateAccount({
      name: 'Citi Cash Back',
      kind: 'liability',
      subType: 'credit_card',
      currency: 'HKD',
      icon: '💳',
      initialBalanceCents: 0,
      paymentDueDay: 25,
    });

    await localSetCardRewardRule(redCard.account.id, {
      presetId: 'hsbc_red',
      baseRateBps: 100,
      categoryRatesBps: { [shopping.id]: 400 },
      monthlyRewardCapCents: 4_000, // HK$40 上限
    });
    await localSetCardRewardRule(citiCard.account.id, {
      presetId: 'citi_cashback',
      baseRateBps: 100,
      categoryRatesBps: { [food.id]: 200 },
      monthlyRewardCapCents: null,
    });

    const fixedNow = new Date('2026-06-15T12:00:00+08:00');
    // 未爆額前：買 HK$500 購物應優先推 HSBC Red（4% = HK$20）
    let vaultNow = await loadVault();
    const recBeforeCap = recommendBestCardForExpense(
      vaultNow,
      { expenseAccountId: shopping.id, amountCents: 50_000 },
      fixedNow,
    );
    expect(recBeforeCap[0]!.accountId).toBe(redCard.account.id);
    expect(recBeforeCap[0]!.estimatedRewardCents).toBe(2_000);

    // 用 HSBC Red 簽帳 HK$1,000 購物 -> 已賺 HK$40 觸及上限
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'HKTVmall 網購',
      amountCents: 100_000,
      accountId: redCard.account.id,
      expenseAccountId: shopping.id,
      occurredAt: '2026-06-12T12:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      tags: ['家用'],
    });

    vaultNow = await loadVault();
    const rewardSums = calculateCardMonthlyRewards(vaultNow, fixedNow);
    const redSum = rewardSums.find((s) => s.accountId === redCard.account.id)!;
    expect(redSum.cappedEarnedCents).toBe(4_000);
    expect(redSum.isCapReached).toBe(true);

    // 爆額後再買 HK$500 購物 -> 智能轉推仍有 1% 回贈的 Citi Cash Back！
    const recAfterCap = recommendBestCardForExpense(
      vaultNow,
      { expenseAccountId: shopping.id, amountCents: 50_000 },
      fixedNow,
    );
    expect(recAfterCap[0]!.accountId).toBe(citiCard.account.id);
    expect(recAfterCap[0]!.estimatedRewardCents).toBe(500);

    // 2. 定期存款到期提醒、利息估算與一鍵本息轉回銀行 ＋ 投資盈虧
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '人工',
      amountCents: 2_000_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      occurredAt: '2026-06-08T10:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    const td = await localCreateAccount({
      name: 'HSBC 定期',
      kind: 'asset',
      subType: 'time_deposit',
      currency: 'HKD',
      icon: '🏛️',
      initialBalanceCents: 1_000_000, // HK$10,000
    });
    await localSetAssetMeta(td.account.id, {
      aprBps: 365, // 3.65% p.a. -> 100 天剛好 HK$100 利息
      startDate: '2026-03-10',
      maturityDate: '2026-06-18', // 距 2026-06-15 剩 3 天！
    });
    const tdMetrics = computeTimeDepositMetrics(
      1_000_000,
      { aprBps: 365, startDate: '2026-03-10', maturityDate: '2026-06-18' },
      fixedNow,
    );
    expect(tdMetrics.daysUntilMaturity).toBe(3);
    expect(tdMetrics.isMaturingSoon).toBe(true);
    expect(tdMetrics.estimatedInterestCents).toBe(10_000); // HK$100.00

    const sumWithAlert = await computeLocalDashboardSummary(fixedNow);
    expect(sumWithAlert.alerts.some((a) => a.type === 'TIME_DEPOSIT_MATURING')).toBe(true);

    // 3. 30 日現金流預測與財務健康評分
    const forecast = compute30DayCashflowForecast(await loadVault(), fixedNow);
    expect(forecast.points).toHaveLength(31);
    expect(forecast.healthScore).toBeGreaterThanOrEqual(0);
    expect(forecast.healthScore).toBeLessThanOrEqual(100);
    // 應偵測到 2026-06-18 定期到期流入 (+1,010,000) 及 2026-06-20 還卡數流出 (-100,000)
    expect(
      forecast.points.some((p) => p.dateKey === '2026-06-18' && p.events.length > 0),
    ).toBe(true);
    expect(
      forecast.points.some((p) => p.dateKey === '2026-06-20' && p.events.length > 0),
    ).toBe(true);

    // 一鍵結算定期存款本息轉回流動銀行
    await localSettleMaturedTimeDeposit({
      timeDepositAccountId: td.account.id,
      targetBankAccountId: bank.id,
      interestCents: 10_000,
    });
    const ledAfterTd = await fetchLocalLedger();
    expect(ledAfterTd.assetAccounts.find((a) => a.id === td.account.id)?.balanceCents).toBe(0);
    expect(ledAfterTd.assetAccounts.find((a) => a.id === bank.id)?.balanceCents).toBe(3_010_000);

    // 投資未實現盈虧計算
    const pnl = computeInvestmentPnL(5_800_000, { costBasisCents: 5_000_000 });
    expect(pnl.gainCents).toBe(800_000);
    expect(pnl.gainPercent).toBe(16);

    // 4. 情侶／家庭月結對數單（60/40 分攤＋WhatsApp 文字）
    const meal = await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '日本料理晚餐',
      amountCents: 50_000,
      accountId: citiCard.account.id,
      expenseAccountId: food.id,
      occurredAt: '2026-06-14T20:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      tags: ['家用'],
    });
    const allEntries = (await loadVault()).entries;
    const settlement = computeSharedSettlement({
      entries: allEntries,
      partnerAName: 'Terry',
      partnerBName: '另一半',
      ratioAPercent: 60,
      payerByEntryId: { [meal.entry.id]: 'B' },
      tagFilter: '家用',
    });
    // 總共同支出 HK$1,500（Terry 付 $1,000，另一半付 $500）；60/40 -> Terry 應付 $900，另一半應付 $600 -> 另一半應轉 HK$100 給 Terry
    expect(settlement.totalNetExpenseCents).toBe(150_000);
    expect(settlement.netTransferBToACents).toBe(10_000);
    expect(settlement.shareText).toContain('另一半 應轉帳 HK$100.00 給 Terry');
  });

  it('v3.7 features: multi-currency FX portfolio & P&L, local Cantonese AI monthly report, shortcut preset/category auto-entry, and ledger deep search summary', async () => {
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const transport = led0.expenseAccounts.find((a) => a.name === '交通')!;
    const rev = led0.revenueAccounts[0]!;

    // 1. 多幣別外幣戶口與即時匯兌損益（USD 升值賺匯、JPY 貶值蝕匯）
    const usdAcc = await localCreateAccount({
      name: '美元活期戶口',
      kind: 'asset',
      subType: 'bank',
      currency: 'USD',
      icon: '🇺🇸',
      initialBalanceCents: 775_000, // HK$7,750
    });
    await localSetAssetMeta(usdAcc.account.id, {
      foreignBalanceCents: 100_000, // US$1,000.00
      fxCostRateToHkd: 7.75,
    });

    const jpyAcc = await localCreateAccount({
      name: '日圓旅行錢包',
      kind: 'asset',
      subType: 'cash',
      currency: 'JPY',
      icon: '🇯🇵',
      initialBalanceCents: 530_000, // HK$5,300
    });
    await localSetAssetMeta(jpyAcc.account.id, {
      foreignBalanceCents: 10_000_000, // ¥100,000
      fxCostRateToHkd: 0.053,
    });

    const vaultAfterFx = await loadVault();
    const fxPortfolio = computeMultiCurrencyPortfolioSummary(
      vaultAfterFx.accounts,
      vaultAfterFx.assetMeta,
      { USD: 7.8, JPY: 0.05 },
    );
    expect(fxPortfolio.items).toHaveLength(2);
    const usdItem = fxPortfolio.items.find((i) => i.currency === 'USD')!;
    const jpyItem = fxPortfolio.items.find((i) => i.currency === 'JPY')!;
    // USD: 1000 * 7.80 = HK$7,800 vs cost HK$7,750 -> +HK$50 (+0.65%)
    expect(usdItem.liveHkdValueCents).toBe(780_000);
    expect(usdItem.fxGainCents).toBe(5_000);
    // JPY: 100,000 * 0.050 = HK$5,000 vs cost HK$5,300 -> -HK$300
    expect(jpyItem.liveHkdValueCents).toBe(500_000);
    expect(jpyItem.fxGainCents).toBe(-30_000);
    // 組合總市值 HK$12,800，淨匯兌損益 -HK$250
    expect(fxPortfolio.totalLiveHkdCents).toBe(1_280_000);
    expect(fxPortfolio.totalFxGainCents).toBe(-25_000);

    // 2. 本機粵語財務月報（AI 離線體檢）
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '月薪出糧',
      amountCents: 3_000_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔三哥',
      amountCents: 6_800,
      accountId: bank.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Donki 東京',
      amountCents: 51_000,
      originalCurrency: 'JPY',
      originalAmountCents: 1_000_000,
      fxRate: 0.051,
      accountId: bank.id,
      expenseAccountId: food.id,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const [vNow, anaNow, sumNow] = await Promise.all([
      loadVault(),
      computeLocalAnalytics(0),
      computeLocalDashboardSummary(),
    ]);
    const report = buildLocalMonthlyReport(vNow, anaNow, sumNow, 0);
    expect(['A', 'B', 'C', 'D']).toContain(report.grade);
    expect(report.highlights.length).toBeGreaterThanOrEqual(2);
    expect(report.actionItems).toHaveLength(3);
    expect(report.cantoneseSummary).toContain('智帳通財務月報');

    // 3. 捷徑支援 &preset=（範本 ID）與 &category=（指定分類）
    const tpl = await localCreateTemplate({
      title: '返工港鐵',
      icon: '🚇',
      txKind: 'expense',
      merchantName: '港鐵 MTR',
      amountCents: 1_450,
      accountId: bank.id,
      expenseAccountId: transport.id,
      excludeFromBudget: false,
    });
    const presetRes = await resolveShortcutAutoEntryUrl(
      `?auto=1&preset=${encodeURIComponent(tpl.template.id)}&dedupe=v37_preset_test_01`,
      { skipTokenCheck: true },
    );
    expect(presetRes?.mode).toBe('committed');
    if (presetRes?.mode === 'committed') {
      expect(presetRes.result.amountCents).toBe(1_450);
      expect(presetRes.result.categoryName).toBe('交通');
    }

    // 4. 帳本深度搜尋（金額搜尋 "68" ＋ 外幣篩選 foreignOnly ＋ filteredSummary）
    const byAmount = await fetchLocalLedger({ q: '68' });
    expect(byAmount.entries.some((e) => e.merchantName === '譚仔三哥')).toBe(true);
    expect(byAmount.filteredSummary?.expenseCents).toBe(6_800);

    const byForeign = await fetchLocalLedger({ foreignOnly: true });
    expect(byForeign.totalCount).toBe(1);
    expect(byForeign.entries[0]?.merchantName).toBe('Donki 東京');
    expect(byForeign.filteredSummary?.expenseCents).toBe(51_000);
  });

  it('v3.8 features: atomic batch market value update, card reward JSON round-trip with name matching, and monthly PDF report data', async () => {
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const rev = led0.revenueAccounts[0]!;

    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '月薪',
      amountCents: 3_000_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '大餐',
      amountCents: 120_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // 1. 批量更新市值：兩個戶口一次過寫入調整分錄，流動資產不受影響
    const etf = await localCreateAccount({
      name: '美股 ETF',
      kind: 'asset',
      subType: 'investment',
      currency: 'HKD',
      icon: '📈',
      initialBalanceCents: 1_000_000,
    });
    const mpf = await localCreateAccount({
      name: '強積金',
      kind: 'asset',
      subType: 'mpf',
      currency: 'HKD',
      icon: '🏦',
      initialBalanceCents: 2_000_000,
    });
    const before = await computeLocalDashboardSummary();
    const batch = await localBatchUpdateMarketValues([
      { accountId: etf.account.id, marketValueCents: 1_150_000 },
      { accountId: mpf.account.id, marketValueCents: 1_900_000 },
    ]);
    expect(batch).toEqual({ updatedCount: 2, unchangedCount: 0, totalDiffCents: 50_000 });
    const after = await computeLocalDashboardSummary();
    expect(after.safeToSpend.nonLiquidAssetsCents).toBe(
      (before.safeToSpend.nonLiquidAssetsCents ?? 0) + 50_000,
    );
    expect(after.safeToSpend.liquidAssetsCents).toBe(before.safeToSpend.liquidAssetsCents);

    // 任何一項驗證失敗則全部不套用（銀行戶口不是投資戶口）
    await expect(
      localBatchUpdateMarketValues([
        { accountId: etf.account.id, marketValueCents: 5_000_000 },
        { accountId: bank.id, marketValueCents: 1 },
      ]),
    ).rejects.toThrow();
    const unchanged = (await loadVault()).accounts.find((a) => a.id === etf.account.id)!;
    expect(unchanged.balanceCents).toBe(1_150_000);
    await expect(
      localBatchUpdateMarketValues([{ accountId: etf.account.id, marketValueCents: -1 }]),
    ).rejects.toThrow();
    expect(await localBatchUpdateMarketValues([{ accountId: etf.account.id, marketValueCents: 1_150_000 }])).toEqual({
      updatedCount: 0,
      unchangedCount: 1,
      totalDiffCents: 0,
    });

    // 2. 信用卡回贈規則 JSON：同帳本以 ID 配對，改卡名／換帳本以名稱配對，未知卡略過
    const card = await localCreateAccount({
      name: 'HSBC Red 信用卡',
      kind: 'liability',
      subType: 'credit_card',
      currency: 'HKD',
      icon: '💳',
      initialBalanceCents: 0,
      paymentDueDay: 20,
    });
    await localSetCardRewardRule(card.account.id, {
      baseRateBps: 40,
      categoryRatesBps: { [food.id]: 400 },
      monthlyRewardCapCents: 4_000,
      note: '測試',
    });
    const vault = await loadVault();
    const exported = JSON.parse(JSON.stringify(buildCardRewardsExport(vault))) as unknown;
    const parsed = parseCardRewardsExport(exported);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0]!.categoryRatesBps).toEqual({ 餐飲: 400 });

    const planSame = planCardRewardsImport(vault, parsed);
    expect(planSame.items[0]).toMatchObject({ matchedAccountId: card.account.id, matchedBy: 'id' });
    expect(planSame.items[0]!.config.categoryRatesBps).toEqual({ [food.id]: 400 });

    const otherLedger = {
      ...vault,
      accounts: vault.accounts.map((a) => (a.id === card.account.id ? { ...a, id: 'other-card-id' } : a)),
    };
    const planByName = planCardRewardsImport(otherLedger, parsed);
    expect(planByName.items[0]).toMatchObject({ matchedAccountId: 'other-card-id', matchedBy: 'name' });

    const planMissing = planCardRewardsImport(
      { ...vault, accounts: vault.accounts.filter((a) => a.id !== card.account.id) },
      parsed,
    );
    expect(planMissing).toMatchObject({ applicableCount: 0, skippedCount: 1 });

    expect(() => parseCardRewardsExport({ format: 'other', version: 1, cards: [] })).toThrow();
    expect(() =>
      parseCardRewardsExport({
        format: 'ledgerflow-card-rewards',
        version: 1,
        cards: [{ cardName: 'X', baseRateBps: 999_999, categoryRatesBps: {} }],
      }),
    ).toThrow();

    // 3. 月度 PDF 報告資料
    const report = await buildMonthlyPdfReportData(0);
    expect(report.incomeCents).toBe(3_000_000);
    expect(report.expenseCents).toBe(120_000);
    expect(report.netCents).toBe(2_880_000);
    expect(report.savingsRatePct).toBe(96);
    expect(report.trend).toHaveLength(6);
    expect(report.categories[0]).toMatchObject({ expenseAccountName: '餐飲', spentCents: 120_000 });
    expect(report.holdings.map((h) => h.name).sort()).toEqual(['強積金', '美股 ETF']);
    expect(report.largeTransactions[0]).toMatchObject({ merchant: '大餐', amountCents: 120_000 });
    expect(report.netWorth.nonLiquidCents).toBe(3_050_000);
  });

  it('v3.9 features: credit card installment plans & exact cent remainder, subscription annualized radar, and cycle category diff comparison', async () => {
    const led0 = await fetchLocalLedger();
    const card = led0.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const shopping =
      led0.expenseAccounts.find((a) => a.name === '購物' || a.name === '娛樂購物') ?? food;

    // 1. 信用卡免息分期精準港仙拆分（HK$100.00 分 3 期 -> 3334 + 3333 + 3333 = 10000 零誤差）
    expect(getInstallmentAmountCents(10_000, 3, 1)).toBe(3_334);
    expect(getInstallmentAmountCents(10_000, 3, 2)).toBe(3_333);
    expect(getInstallmentAmountCents(10_000, 3, 3)).toBe(3_333);

    const plan = await localCreateInstallmentPlan({
      title: 'iPhone 17 Pro',
      totalAmountCents: 10_000,
      totalInstallments: 3,
      paidInstallments: 0,
      billingDay: 20,
      accountId: card.id,
      expenseAccountId: shopping.id,
    });
    expect(computeInstallmentPlanProgress(plan).remainingAmountCents).toBe(10_000);
    expect(computeInstallmentsPortfolioSummary(await localListInstallmentPlans()).activeCount).toBe(1);

    // 扣減第 1 期 -> 應精準入帳 HK$33.34，尚餘 HK$66.66
    const p1 = await localPostNextInstallment(plan.id);
    expect(p1.installmentNumber).toBe(1);
    expect(p1.amountCents).toBe(3_334);
    expect(p1.plan.paidInstallments).toBe(1);
    expect(p1.plan.isActive).toBe(true);

    // 連續扣完第 2、3 期 -> 自動標記 isActive = false，再扣應拋錯
    const p2 = await localPostNextInstallment(plan.id);
    const p3 = await localPostNextInstallment(plan.id);
    expect(p2.amountCents).toBe(3_333);
    expect(p3.amountCents).toBe(3_333);
    expect(p3.plan.isActive).toBe(false);
    await expect(localPostNextInstallment(plan.id)).rejects.toThrow();

    // 刪除分期不影響過往已入帳 3 筆交易
    await localDeleteInstallmentPlan(plan.id);
    expect(await localListInstallmentPlans()).toHaveLength(0);

    // 2. 訂閱年化成本雷達（含加價偵測與分期合併）
    const activePlan = await localCreateInstallmentPlan({
      title: 'MacBook Air 12期',
      totalAmountCents: 1_200_000,
      totalInstallments: 12,
      paidInstallments: 2,
      billingDay: 18,
      accountId: card.id,
      expenseAccountId: shopping.id,
    });
    const radar = computeSubscriptionRadar(
      [
        {
          id: 'r1',
          title: 'Netflix',
          merchantPattern: 'Netflix',
          amountCents: 9_800,
          lastAmountCents: 7_800,
          dayOfMonth: 15,
          expenseAccountId: shopping.id,
          isActive: true,
          isPaidThisMonth: true,
        },
        {
          id: 'r2',
          title: 'iCloud+',
          merchantPattern: 'Apple',
          amountCents: 7_800,
          lastAmountCents: 7_800,
          dayOfMonth: 22,
          expenseAccountId: shopping.id,
          isActive: true,
          isPaidThisMonth: false,
        },
      ],
      [activePlan],
    );
    expect(radar.monthlyRecurringCents).toBe(17_600);
    expect(radar.monthlyInstallmentsCents).toBe(100_000);
    expect(radar.combinedMonthlyFixedCents).toBe(117_600);
    expect(radar.combinedAnnualizedFixedCents).toBe(1_411_200);
    expect(radar.hikedItems).toHaveLength(1);
    expect(radar.hikedItems[0]?.hikeDeltaCents).toBe(2_000);

    // 3. 週期分類增減對比（上期餐飲 $100 vs 本期餐飲 $150 -> +$50 / +50%）
    const fixedNow = new Date('2026-06-15T12:00:00+08:00');
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '上期茶記',
      amountCents: 10_000,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: '2026-05-15T12:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '本期茶記',
      amountCents: 15_000,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: '2026-06-12T12:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    const ana = await computeLocalAnalytics(0, fixedNow);
    const foodDiff = ana.categoryComparison?.find((c) => c.expenseAccountId === food.id);
    expect(foodDiff).toMatchObject({
      currentCents: 15_000,
      previousCents: 10_000,
      deltaCents: 5_000,
      deltaPercent: 50,
    });
  });

  it('v4.0 features: HK Salaries Tax progressive vs two-tier standard rate, auto vault tax scan, and double-entry vault health integrity check', async () => {
    // 1. 香港薪俸稅累進稅率精準驗證：年薪 HK$360,000、單身 ($132,000)、MPF ($18,000)、無退稅
    // 應課稅入息 = 360,000 - 18,000 - 132,000 = 210,000
    // 累進稅：50k*2% (1,000) + 50k*6% (3,000) + 50k*10% (5,000) + 50k*14% (7,000) + 10k*17% (1,700) = HK$17,700
    const midTax = calculateHkSalariesTax({
      annualIncomeCents: 36_000_000,
      maritalStatus: 'single',
      dependentParentsCount: 0,
      childrenCount: 0,
      mpfMandatoryCents: 1_800_000,
      vhisCents: 0,
      tvcQdapCents: 0,
      rentOrMortgageCents: 0,
      donationsCents: 0,
      taxReductionCapCents: 150_000, // $1,500 退稅
    });
    expect(midTax.usedMethod).toBe('progressive');
    expect(midTax.netChargeableIncomeCents).toBe(21_000_000);
    expect(midTax.grossTaxCents).toBe(1_770_000);
    expect(midTax.finalTaxCents).toBe(1_620_000); // $16,200
    expect(midTax.marginalRatePct).toBe(17);
    expect(midTax.potentialExtraTaxSavingCents).toBeGreaterThan(0);

    // 2. 高收入自動切換兩級標準稅率（年薪 HK$6,000,000、無扣除）
    // 標準稅率：5,000,000*15% (750,000) + 1,000,000*16% (160,000) = HK$910,000
    const highTax = calculateHkSalariesTax({
      annualIncomeCents: 600_000_000,
      maritalStatus: 'single',
      dependentParentsCount: 0,
      childrenCount: 0,
      mpfMandatoryCents: 0,
      vhisCents: 0,
      tvcQdapCents: 0,
      rentOrMortgageCents: 0,
      donationsCents: 0,
      taxReductionCapCents: 0,
    });
    expect(highTax.usedMethod).toBe('standard');
    expect(highTax.standardTaxCents).toBe(91_000_000);
    expect(highTax.finalTaxCents).toBe(91_000_000);
    expect(highTax.marginalRatePct).toBe(16);

    // 3. 帳本課稅年度自動掃描（2026/27：2026-04-01 至 2027-03-31）＋ 數據健康體檢
    const led0 = await fetchLocalLedger();
    const bank = led0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const rev = led0.revenueAccounts[0]!;
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '公司出糧',
      amountCents: 4_500_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      occurredAt: '2026-05-07T09:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Bowtie 自願醫保 VHIS',
      amountCents: 420_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-06-01T10:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
      tags: ['自願醫保'],
    });

    const vault = await loadVault();
    const scan = extractTaxYearVaultSnapshot(vault, 2026);
    expect(scan.detectedIncomeCents).toBe(4_500_000);
    expect(scan.detectedVhisCents).toBe(420_000);

    const health = inspectVaultIntegritySync(vault, 0);
    expect(health.status).toBe('healthy');
    expect(health.unbalancedEntriesCount).toBe(0);
    expect(health.balanceDriftAccountsCount).toBe(0);

    // 4. v4.1 高頻商戶消費排行榜彙總（合併同名商戶並計算佔比）
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔三哥',
      amountCents: 6_800,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-06-10T13:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔三哥',
      amountCents: 7_200,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-06-12T13:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    const anaV41 = await computeLocalAnalytics(0, new Date('2026-06-15T12:00:00+08:00'));
    const tamjai = anaV41.topMerchants?.find((m) => m.merchantName === '譚仔三哥');
    expect(tamjai).toMatchObject({ totalCents: 14_000, txCount: 2, sharePct: 100 });
  });
});
