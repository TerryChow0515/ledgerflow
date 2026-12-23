import { beforeEach, describe, expect, it } from 'vitest';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import {
  localCreateManualTransaction,
  localDeleteTransaction,
  localLockCurrentBalancesAsAnchor,
  localReconcileAccount,
} from '../src/lib/local-engine/vault-core';
import {
  buildLocalExportFile,
  localCommitCsvImport,
  localCommitJsonRestore,
} from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { inspectVaultIntegritySync } from '../src/lib/vault-health';

describe('v7.8 Balance Anchor & Historical Backfill Protection', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('preserves preset current bank & credit-card balances when backfilling older statements and receipts, while applying post-anchor spending normally', async () => {
    const ledger0 = await fetchLocalLedger();
    const bank = ledger0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const card = ledger0.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;
    const transport = ledger0.expenseAccounts.find((a) => a.name === '交通')!;

    // 1. 新手預設現時實際餘額：銀行 HK$20,000.00、信用卡未還欠款 HK$3,500.00
    await localReconcileAccount(bank.id, {
      actualBalanceCents: 2_000_000,
      mode: 'adjustment',
      note: '新手設定現時結餘',
    });
    await localReconcileAccount(card.id, {
      actualBalanceCents: 350_000,
      mode: 'adjustment',
      note: '新手設定現時卡數',
    });

    // 2. 補匯入上月銀行月結單（3 筆支出 + 1 筆舊入帳）
    const past1 = new Date(Date.now() - 25 * 24 * 60 * 60 * 1000).toISOString();
    const past2 = new Date(Date.now() - 18 * 24 * 60 * 60 * 1000).toISOString();
    const past3 = new Date(Date.now() - 12 * 24 * 60 * 60 * 1000).toISOString();

    await localCommitCsvImport({
      accountId: bank.id,
      rows: [
        {
          occurredAt: past1,
          merchantName: 'FPS 轉帳 AlipayHK',
          txKind: 'expense',
          amountCents: 120_000,
          expenseAccountId: food.id,
          excludeFromBudget: false,
        },
        {
          occurredAt: past2,
          merchantName: '港鐵 MTR',
          txKind: 'expense',
          amountCents: 1_850,
          expenseAccountId: transport.id,
          excludeFromBudget: false,
        },
        {
          occurredAt: past3,
          merchantName: '上月利息',
          txKind: 'income',
          amountCents: 4_500,
          excludeFromBudget: false,
        },
      ],
    });

    // 3. 補匯入上月信用卡月結單（2 筆簽帳 + 1 筆退款）與單張舊收據
    await localCommitCsvImport({
      accountId: card.id,
      rows: [
        {
          occurredAt: past1,
          merchantName: 'Keeta 外賣',
          txKind: 'expense',
          amountCents: 9_470,
          expenseAccountId: food.id,
          excludeFromBudget: false,
        },
        {
          occurredAt: past2,
          merchantName: 'Uber HK',
          txKind: 'expense',
          amountCents: 12_665,
          expenseAccountId: transport.id,
          excludeFromBudget: false,
        },
        {
          occurredAt: past3,
          merchantName: '商戶現金回贈',
          txKind: 'refund',
          amountCents: 2_000,
          expenseAccountId: food.id,
          excludeFromBudget: false,
        },
      ],
    });

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '棋哥燒鵝（補錄舊單）',
      amountCents: 9_470,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // 驗證：補錄所有舊月結單與舊收據後，現時餘額分毫不變！
    const vaultAfterBackfill = await loadVault();
    const bankAfterBackfill = vaultAfterBackfill.accounts.find((a) => a.id === bank.id)!;
    const cardAfterBackfill = vaultAfterBackfill.accounts.find((a) => a.id === card.id)!;
    expect(bankAfterBackfill.balanceCents).toBe(2_000_000);
    expect(cardAfterBackfill.balanceCents).toBe(350_000);

    // 驗證：所有補錄明細確實已寫入帳本供搜尋與報表統計
    expect(vaultAfterBackfill.entries.some((e) => e.merchantName === 'Keeta 外賣')).toBe(true);
    expect(vaultAfterBackfill.entries.some((e) => e.merchantName === '棋哥燒鵝（補錄舊單）')).toBe(true);

    // 4. 此刻之後的新消費（今天食午餐 -HK$65.00）必須正常扣減現時餘額
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '今日茶餐廳午餐',
      amountCents: 6_500,
      accountId: bank.id,
      expenseAccountId: food.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const vaultFinal = await loadVault();
    const bankFinal = vaultFinal.accounts.find((a) => a.id === bank.id)!;
    expect(bankFinal.balanceCents).toBe(2_000_000 - 6_500);

    const health = inspectVaultIntegritySync(vaultFinal, 0);
    expect(health.status).toBe('healthy');
    expect(health.unbalancedEntriesCount).toBe(0);
    expect(health.balanceDriftAccountsCount).toBe(0);
  });

  it('locks HK$0 accounts cleanly without clutter entries until past transactions are backfilled', async () => {
    const ledger0 = await fetchLocalLedger();
    const card = ledger0.liabilityAccounts.find((a) => a.name === '信用卡')!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;

    const lockRes = await localLockCurrentBalancesAsAnchor([card.id]);
    expect(lockRes.lockedCount).toBe(1);

    // 尚未補錄舊單時，HK$0 基準不會產生多餘的 0 元校準分錄
    const v0 = await loadVault();
    expect(v0.entries.filter((e) => e.txKind === 'adjustment')).toHaveLength(0);

    // 補錄上月已找清的信用卡月結單消費 HK$480.00 -> 現時欠款仍維持 HK$0
    const { entries } = await localCommitCsvImport({
      accountId: card.id,
      rows: [
        {
          occurredAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(),
          merchantName: '壽司郎',
          txKind: 'expense',
          amountCents: 48_000,
          expenseAccountId: food.id,
          excludeFromBudget: false,
        },
      ],
    });

    const v1 = await loadVault();
    expect(v1.accounts.find((a) => a.id === card.id)!.balanceCents).toBe(0);
    expect(inspectVaultIntegritySync(v1, 0).status).toBe('healthy');

    // 若刪除該筆補錄舊單，對沖差額歸零，基準保護分錄亦自動收起不殘留
    await localDeleteTransaction(entries[0]!.id);
    const v2 = await loadVault();
    expect(v2.accounts.find((a) => a.id === card.id)!.balanceCents).toBe(0);
    expect(v2.entries.filter((e) => e.txKind === 'adjustment')).toHaveLength(0);
  });

  it('supports preserveCurrentBalance=true on unanchored accounts (including internal FPS transfers) and survives JSON backup/restore', async () => {
    const ledger0 = await fetchLocalLedger();
    const bank = ledger0.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const wallet =
      ledger0.assetAccounts.find((a) => a.subType === 'ewallet') ?? ledger0.assetAccounts[1]!;
    const food = ledger0.expenseAccounts.find((a) => a.name === '餐飲')!;

    // 先建立一般現有餘額（從未執行過 reconcile）
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '本月出糧',
      amountCents: 1_500_000, // HK$15,000
      accountId: bank.id,
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // 以「僅補齊歷史資料」模式匯入舊月結單（含銀行 FPS 轉帳至電子錢包）
    await localCommitCsvImport(
      {
        accountId: bank.id,
        rows: [
          {
            occurredAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString(),
            merchantName: '百佳超級市場',
            txKind: 'expense',
            amountCents: 35_600,
            expenseAccountId: food.id,
            excludeFromBudget: false,
          },
          {
            occurredAt: new Date(Date.now() - 19 * 24 * 60 * 60 * 1000).toISOString(),
            merchantName: 'FPS 自動增值錢包',
            txKind: 'transfer',
            amountCents: 50_000,
            counterAccountId: wallet.id,
            excludeFromBudget: false,
          },
        ],
      },
      { preserveCurrentBalance: true },
    );

    // 再以「只補齊舊紀錄」模式手動補入一張舊收據
    await localCreateManualTransaction(
      {
        txKind: 'expense',
        merchantName: '麥當勞舊單',
        amountCents: 6_150,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      },
      { preserveCurrentBalance: true },
    );

    const vBeforeExport = await loadVault();
    expect(vBeforeExport.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(1_500_000);
    expect(vBeforeExport.accounts.find((a) => a.id === wallet.id)!.balanceCents).toBe(0);
    expect(inspectVaultIntegritySync(vBeforeExport, 0).status).toBe('healthy');

    // 匯出完整 JSON 備份並還原，確認 balanceAnchors 完整保留
    const exported = await buildLocalExportFile('json', 'all');
    const jsonPayload = JSON.parse(await exported.blob.text()) as unknown;
    await localCommitJsonRestore(jsonPayload);

    // 還原後再補一筆更早的舊單，依然自動保護 HK$15,000 現時餘額
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '還原後再補舊單',
      amountCents: 12_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const vRestored = await loadVault();
    expect(vRestored.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(1_500_000);
    expect(inspectVaultIntegritySync(vRestored, 0).status).toBe('healthy');
  });
});
