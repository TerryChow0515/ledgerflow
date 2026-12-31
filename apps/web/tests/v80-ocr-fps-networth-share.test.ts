import { beforeEach, describe, expect, it } from 'vitest';
import {
  findFpsPassThroughMatches,
  localApplyFpsPassThroughUpgrades,
} from '../src/lib/fps-passthrough';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import {
  localCreateManualTransaction,
  localReconcileAccount,
} from '../src/lib/local-engine/vault-core';
import { localCommitCsvImport } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import { computeNetWorthTrend } from '../src/lib/net-worth-trend';
import { classifyIncomingFiles } from '../src/lib/share-target-inbox';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

describe('v8.0 Local OCR, FPS Pass-Through Pairing, Multi-File Share & Net Worth Trend', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('parses multi-card BOCHK credit card screenshots and single HK receipts 100% locally without an API key', async () => {
    const vault = await loadVault();
    const categories = vault.accounts
      .filter((a) => a.kind === 'expense' && a.isActive)
      .map((a) => ({ id: a.id, name: a.name }));

    const bocScreenshotText = [
      '信用卡交易紀錄',
      '中銀Chill Platinum Mastercard',
      '(5520********0017)',
      '最近交易紀錄(2)',
      '##Uber B.V. Central & Wes HKG',
      '記賬日期 2026/12/14   港元 126.65',
      '交易日期 2026/12/12',
      "##MCDONALD'S HK 164 HONG KONG HKG",
      '記賬日期 2026/12/14   港元 61.50',
      '交易日期 2026/12/11',
      '最新一期月結單(17)',
      'PAYMENT THANK YOU',
      '記賬日期 2026/12/12   港元 3,474.50 CR',
      '交易日期 2026/12/11',
      '##MTR - RIDES HONG KONG HKG',
      '記賬日期 2026/12/11   港元 9.20',
      '交易日期 2026/12/08',
    ].join('\n');

    const batchDraft = parseHkReceiptOrScreenshotOcrText(bocScreenshotText, {
      receiptKey: 'receipts/boc-shot.png',
      categories,
      accounts: vault.accounts,
      merchantRules: vault.merchantRules,
      now: new Date('2026-12-24T12:00:00+08:00'),
    });

    expect(batchDraft.ocrEngine).toBe('local_ocr');
    expect(batchDraft.accountHint).toBe('中銀香港 BOC');
    expect(batchDraft.batchItems).toHaveLength(4);
    expect(batchDraft.batchItems![0]!.merchantName).toContain('Uber');
    expect(batchDraft.batchItems![0]!.amountCents).toBe(12_665);
    expect(batchDraft.batchItems![0]!.occurredAt.startsWith('2026-12-12')).toBe(true);
    expect(batchDraft.batchItems![1]!.amountCents).toBe(6_150);
    expect(batchDraft.batchItems![2]!.isPaymentNotice).toBe(true);
    expect(batchDraft.batchItems![2]!.txKind).toBe('refund');
    expect(batchDraft.batchItems![3]!.amountCents).toBe(920);

    const singleReceiptText = [
      'Keeta 電子收據',
      '商戶：棋哥燒鵝 (寶文街)',
      '2026年12月15日 14:03',
      '燒鵝雙拼飯 $84.70',
      '運費 $10.00',
      '實付 HK$94.70',
      '找贖 $5.30',
    ].join('\n');

    const singleDraft = parseHkReceiptOrScreenshotOcrText(singleReceiptText, {
      receiptKey: 'receipts/keeta-goose.jpg',
      categories,
      accounts: vault.accounts,
      merchantRules: vault.merchantRules,
      now: new Date('2026-12-24T12:00:00+08:00'),
    });

    expect(singleDraft.ocrEngine).toBe('local_ocr');
    expect(singleDraft.merchantName).toBe('棋哥燒鵝');
    expect(singleDraft.note).toContain('寶文街');
    expect(singleDraft.amountCents).toBe(9_470);
    expect(singleDraft.suggestedExpenseAccountName).toBe('餐飲');
  });

  it('pairs and upgrades generic bank FPS entries in-place with AlipayHK/Keeta real merchants without double-counting (both directions)', async () => {
    const ledger0 = await fetchLocalLedger();
    const bank = ledger0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const uncat = ledger0.expenseAccounts.find((a) => a.name === '待分類')!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;

    // 方向 A：先匯入中銀月結單，只有籠統「FPS」待分類 -HK$94.70
    const { entry: fpsEntry } = await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'FPS',
      amountCents: 9_470,
      accountId: bank.id,
      expenseAccountId: uncat.id,
      occurredAt: '2026-12-15T14:05:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const vBefore = await loadVault();
    const matchA = findFpsPassThroughMatches(vBefore.entries, [
      {
        id: 'keeta_1',
        occurredAt: '2026-12-15T14:03:00+08:00',
        merchantName: '棋哥燒鵝 (寶文街)',
        amountCents: 9_470,
        txKind: 'expense',
        expenseAccountId: food.id,
        receiptKey: 'receipts/keeta-9470.jpg',
      },
    ]);
    expect(matchA.upgradeTargetsByIncomingId.get('keeta_1')?.id).toBe(fpsEntry.id);

    const upgradeRes = await localApplyFpsPassThroughUpgrades([
      {
        targetEntryId: fpsEntry.id,
        merchantName: '棋哥燒鵝 (寶文街)',
        expenseAccountId: food.id,
        receiptKey: 'receipts/keeta-9470.jpg',
        noteSuffix: 'Keeta 收據配對',
      },
    ]);
    expect(upgradeRes.upgradedCount).toBe(1);

    const vAfter = await loadVault();
    const updated = vAfter.entries.find((e) => e.id === fpsEntry.id)!;
    expect(updated.merchantName).toBe('棋哥燒鵝 (寶文街)');
    expect(updated.receiptKey).toBe('receipts/keeta-9470.jpg');
    expect(updated.lines.find((l) => l.accountKind === 'expense')?.accountName).toBe('餐飲');
    // 銀行餘額只扣一次 -HK$94.70，絕無重複扣數
    expect(vAfter.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(-9_470);
    expect(inspectVaultIntegritySync(vAfter, 0).status).toBe('healthy');

    // 方向 B：當帳本已有真實商戶「棋哥燒鵝 (寶文街)」，之後再匯入銀行月結單的籠統「FPS TRANSFER」時自動識別為已覆蓋
    const matchB = findFpsPassThroughMatches(vAfter.entries, [
      {
        id: 'stmt_fps_1',
        occurredAt: '2026-12-15T18:00:00+08:00',
        merchantName: 'FPS TRANSFER',
        amountCents: 9_470,
        txKind: 'expense',
      },
    ]);
    expect(matchB.alreadyCoveredByRealEntryId.get('stmt_fps_1')?.merchantName).toBe(
      '棋哥燒鵝 (寶文街)',
    );
  });

  it('preserves individual receiptKey per row in batch import and classifies Share Target files accurately', async () => {
    const ledger0 = await fetchLocalLedger();
    const card = ledger0.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;

    const committed = await localCommitCsvImport(
      {
        accountId: card.id,
        rows: [
          {
            occurredAt: '2026-12-10T12:00:00+08:00',
            merchantName: '譚仔三哥',
            txKind: 'expense',
            amountCents: 6_400,
            expenseAccountId: food.id,
            receiptKey: 'receipts/tamjai-1.jpg',
            excludeFromBudget: false,
          },
          {
            occurredAt: '2026-12-11T19:00:00+08:00',
            merchantName: '壽司郎',
            txKind: 'expense',
            amountCents: 21_500,
            expenseAccountId: food.id,
            receiptKey: 'receipts/sushiro-2.jpg',
            excludeFromBudget: false,
          },
        ],
      },
      { preserveCurrentBalance: true },
    );

    expect(committed.entries[0]!.receiptKey).toBe('receipts/tamjai-1.jpg');
    expect(committed.entries[1]!.receiptKey).toBe('receipts/sushiro-2.jpg');

    const classified = classifyIncomingFiles([
      new File(['%PDF'], 'boc-2026-11.pdf', { type: 'application/pdf' }),
      new File(['%PDF'], 'boc-2026-12.pdf', { type: 'application/pdf' }),
      new File(['a,b'], 'alipay.csv', { type: 'text/csv' }),
      new File(['img'], 'receipt1.jpg', { type: 'image/jpeg' }),
    ]);
    expect(classified.pdfFiles).toHaveLength(2);
    expect(classified.csvFile?.name).toBe('alipay.csv');
    expect(classified.imageFiles).toHaveLength(1);
  });

  it('reconstructs historical Net Worth Trend smoothly backwards from v7.8 Balance Anchors without negative cliffs', async () => {
    const ledger0 = await fetchLocalLedger();
    const bank = ledger0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;

    // 1. 用戶設定現時銀行餘額為 HK$50,000（5,000,000 cents）
    await localReconcileAccount(bank.id, {
      actualBalanceCents: 5_000_000,
      mode: 'adjustment',
    });

    // 2. 補錄上一週期（11 月中）出糧 +HK$30,000 與消費 -HK$20,000（當期淨儲蓄 +HK$10,000）
    await localCommitCsvImport({
      accountId: bank.id,
      rows: [
        {
          occurredAt: '2026-11-15T10:00:00+08:00',
          merchantName: '11月出糧',
          txKind: 'income',
          amountCents: 3_000_000,
          excludeFromBudget: false,
        },
        {
          occurredAt: '2026-11-22T19:00:00+08:00',
          merchantName: '11月生活支出',
          txKind: 'expense',
          amountCents: 2_000_000,
          expenseAccountId: food.id,
          excludeFromBudget: false,
        },
        // 本週期（12 月 10 日）補錄支出 -HK$4,000（早於 anchor，現時餘額仍為 HK$50,000）
        {
          occurredAt: '2026-12-10T13:00:00+08:00',
          merchantName: '12月初聚餐',
          txKind: 'expense',
          amountCents: 400_000,
          expenseAccountId: food.id,
          excludeFromBudget: false,
        },
      ],
    });

    const vault = await loadVault();
    expect(vault.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(5_000_000);

    const trend = computeNetWorthTrend(vault, {
      months: 3,
      now: new Date('2026-12-24T15:00:00+08:00'),
    });

    expect(trend.points).toHaveLength(3);
    // 本期現時淨值 = HK$50,000
    expect(trend.points[2]!.netWorthCents).toBe(5_000_000);
    // 上期末（12 月 7 日前，尚未扣 12 月初 -HK$4,000）= HK$54,000
    expect(trend.points[1]!.netWorthCents).toBe(5_400_000);
    // 兩期前末（11 月 7 日前，尚未計入 11 月淨儲蓄 +HK$10,000）= HK$44,000（平滑正數，絕無失真負數！）
    expect(trend.points[0]!.netWorthCents).toBe(4_400_000);
  });
});
