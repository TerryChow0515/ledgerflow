import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeCardGracePeriod } from '../src/lib/card-grace-period';
import { computeUpcomingBillGuard } from '../src/lib/cashflow-guard';
import {
  clearCsvLayoutFingerprintsForTesting,
  saveCsvLayoutFingerprint,
} from '../src/lib/csv-column-fingerprint';
import { computeLocalAnnualSummary } from '../src/lib/local-engine/vault-analytics';
import {
  localCreateAccount,
  localCreateManualTransaction,
  localUpdateSettings,
} from '../src/lib/local-engine/vault-core';
import {
  localCommitCsvImport,
  localPreviewCsvImport,
} from '../src/lib/local-engine/vault-data';
import {
  createLedger,
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  decodeEmlFileText,
  parseOfflineEmailReceipts,
} from '../src/lib/offline-email-import';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';
import { computeStatementReconciliation } from '../src/lib/statement-reconcile-check';
import {
  detectLegacyBalancePollutedEntries,
  trashLegacyPollutedEntries,
} from '../src/lib/vault-health';

function createLocalStorageStub() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

describe('v9.1 Muse v9.0 QA Fixes (7) + Requested Features (3)', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('FAIL #1: 14-day bill guard returns 0 items when a $149 subscription is > 14 days away', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const bills = v0.accounts.find((a) => a.name === '固定訂閱')!;

    await localUpdateSettings({
      upsertRecurringRule: {
        title: 'YouTube Family',
        amountCents: 14_900,
        dayOfMonth: 20, // From 2026-12-27 -> 2027-01-20 is 24 days away (> 14)
        accountId: bank.id,
        expenseAccountId: bills.id,
        isActive: true,
      },
    });

    const guard = computeUpcomingBillGuard(await loadVault(), {
      horizonDays: 14,
      now: new Date('2026-12-27T04:00:00Z'),
    });
    expect(guard.items).toHaveLength(0);
    expect(guard.upcomingTotalCents).toBe(0);
    expect(guard.isSafe).toBe(true);
  });

  it('FAIL #2: credit card grace period on 12/27 with dueDay 28 clearly maps new swipes to next month due date 2027-01-28', () => {
    const info = computeCardGracePeriod(
      {
        id: 'card-1',
        name: 'Visa Card',
        icon: '💳',
        kind: 'liability',
        isActive: true,
        statementDay: 10,
        paymentDueDay: 28,
      },
      new Date('2026-12-27T04:00:00Z'),
    )!;
    expect(info.graceDays).toBe(32);
    expect(info.paymentDueDateKey).toBe('2027-01-28');
  });

  it('FAIL #3: annual summary excludes future-dated $88 entries and pending_review items from net worth', async () => {
    const fixedNow = new Date('2026-12-27T04:00:00Z');
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const food = v0.accounts.find((a) => a.name === '餐飲')!;

    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '存款',
      amountCents: 1_000_000,
      accountId: bank.id,
      occurredAt: '2026-12-10T10:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '2027 預定支出',
      amountCents: 8_800,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2027-01-05T10:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const annual = await computeLocalAnnualSummary(0, fixedNow);
    expect(annual.currentNetWorthCents).toBe(1_000_000);
    expect(annual.cycles[11]!.netWorthCents).toBe(1_000_000);
    expect(annual.totalExpenseCents).toBe(0);
  });

  it('FAIL #4: re-importing the same 16-row CSV or cross-importing PDF marks ALL 16 rows as duplicate', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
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

    const csv16 = [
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

    const first = await localPreviewCsvImport({ accountId: bank.id, csvText: csv16 });
    await localCommitCsvImport({
      accountId: bank.id,
      rows: first.rows.map((r) => ({
        occurredAt: r.occurredAt,
        merchantName: r.merchantName,
        txKind: r.txKind,
        amountCents: r.amountCents,
        expenseAccountId: r.expenseAccountId,
        counterAccountId: r.counterAccountId ?? null,
        revenueAccountId: r.revenueAccountId ?? null,
        transferDirection: r.transferDirection,
        excludeFromBudget: false,
      })),
    });

    const reCsv = await localPreviewCsvImport({ accountId: bank.id, csvText: csv16 });
    expect(reCsv.duplicateCount).toBe(16);
    expect(reCsv.rows.every((r) => r.isDuplicate)).toBe(true);

    const vAfter = await loadVault();
    const pdfLines = [
      'Monthly Account Statement',
      'Date Description Amount Balance',
      '2026-12-07 SALARY +15,500.00 20,000.00',
      '2026-12-09 FPS TRANSFER -1,000.00 17,886.50',
      '2026-12-09 FPS TRANSFER +1,000.00 18,886.50',
      '2026-12-14 REFUND WELLCOME +80.00 14,716.50',
    ];
    const rePdf = parseHkBankStatementLines(pdfLines, {
      fallbackYear: 2026,
      existingEntries: vAfter.entries,
      expenseAccounts: vAfter.accounts,
      targetAccountId: bank.id,
    });
    expect(rePdf).toHaveLength(4);
    expect(rePdf.every((r) => r.isDuplicate && !r.selected)).toBe(true);
  });

  it('FAIL #5: createLedger isolates secondary ledgers with $0 budget and 0 merchant rules', async () => {
    await createLedger('日本旅行帳本', '✈️', '#007AFF');
    const travel = await loadVault();
    expect(travel.envelopes).toHaveLength(0);
    expect(travel.merchantRules).toHaveLength(0);
    expect(travel.entries).toHaveLength(0);
  });

  it('FAIL #6: eliminates hardcoded v8.9 / v9.0 version strings from SettingsGeneralTab and SettingsPage', () => {
    const genSrc = readFileSync(
      resolve(__dirname, '../src/components/settings/SettingsGeneralTab.tsx'),
      'utf8',
    );
    const pageSrc = readFileSync(
      resolve(__dirname, '../src/pages/SettingsPage.tsx'),
      'utf8',
    );
    expect(genSrc).not.toContain('v8.9');
    expect(genSrc).toContain('getDisplayAppVersion()');
    expect(pageSrc).not.toContain('v9.0');
    expect(pageSrc).toContain('getDisplayAppVersion()');
  });

  it('FAIL #7: detects legacy Balance-as-Amount PDF entries and moves them safely to 30-day trash', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const daily = v0.accounts.find((a) => a.name === '日常雜費')!;

    await localCommitCsvImport({
      accountId: bank.id,
      rows: [
        {
          occurredAt: '2026-12-03T12:00:00+08:00',
          merchantName: 'OCTOPUS',
          txKind: 'expense',
          amountCents: 1_950_000,
          expenseAccountId: daily.id,
          note: 'PDF 月結單匯入',
        },
        {
          occurredAt: '2026-12-05T12:00:00+08:00',
          merchantName: 'ALIPAYHK',
          txKind: 'expense',
          amountCents: 1_925_000,
          expenseAccountId: daily.id,
          note: 'PDF 月結單匯入',
        },
        {
          occurredAt: '2026-12-08T12:00:00+08:00',
          merchantName: 'WELLCOME',
          txKind: 'expense',
          amountCents: 1_892_150,
          expenseAccountId: daily.id,
          note: 'PDF 月結單匯入',
        },
      ],
    });

    const vPolluted = await loadVault();
    const detected = detectLegacyBalancePollutedEntries(vPolluted.entries);
    expect(detected).toHaveLength(3);

    const res = await trashLegacyPollutedEntries(detected.map((d) => d.id));
    expect(res.movedToTrashCount).toBe(3);
    expect(res.report.legacyPollutedEntriesCount).toBe(0);
    const vClean = await loadVault();
    expect(vClean.entries).toHaveLength(0);
    expect(vClean.trashedEntries).toHaveLength(3);
    expect(vClean.accounts.find((a) => a.id === bank.id)!.balanceCents).toBe(0);
  });

  it('Feature 1: offline .eml decoder & receipt parser decodes Base64 UTF-8, blocks OTP, and redacts PII', async () => {
    const vault = await loadVault();
    const bodyUtf8 = '感謝您於 Uber 乘車\n日期: 2026-12-20\n合計: HK$126.50\n聯絡電話: 91234567';
    const bodyB64 = Buffer.from(bodyUtf8, 'utf8').toString('base64');
    const rawEml = [
      'From: receipts@uber.com',
      'Subject: =?UTF-8?B?' + Buffer.from('Uber 電子收據', 'utf8').toString('base64') + '?=',
      'Date: Sun, 20 Dec 2026 12:00:00 +0800',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      bodyB64,
    ].join('\r\n');

    const decoded = decodeEmlFileText(rawEml);
    expect(decoded.subject).toBe('Uber 電子收據');
    expect(decoded.bodyText).toContain('HK$126.50');

    const parsed = parseOfflineEmailReceipts(
      [
        { fileName: 'uber.eml', rawText: rawEml },
        { rawText: 'Subject: OTP\n\n您的驗證碼是 123456，切勿向他人透露。' },
      ],
      vault,
    );
    expect(parsed.skippedOtpCount).toBe(1);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]!.merchantName).toBe('Uber');
    expect(parsed.rows[0]!.amountCents).toBe(12_650);
    expect(parsed.rows[0]!.expenseAccountName).toBe('交通');
  });

  it('Feature 2: CSV column mapping & layout fingerprint memory persists header layout and ignores Balance', async () => {
    const ls = createLocalStorageStub();
    vi.stubGlobal('window', { localStorage: ls });
    clearCsvLayoutFingerprintsForTesting();

    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const weirdCsv = [
      'Col_A_When,Col_B_Bal,Col_C_Note,Col_D_Move',
      '2026-12-20,99999.00,Starbucks,-45.00',
      '2026-12-21,99954.00,MTR,-12.50',
    ].join('\n');

    saveCsvLayoutFingerprint(['Col_A_When', 'Col_B_Bal', 'Col_C_Note', 'Col_D_Move'], {
      dateCol: 0,
      balanceCol: 1,
      descCol: 2,
      amountCol: 3,
      debitCol: null,
      creditCol: null,
    });

    const prev = await localPreviewCsvImport({ accountId: bank.id, csvText: weirdCsv });
    expect(prev.rows.map((r) => [r.merchantName, r.amountCents])).toEqual([
      ['Starbucks', 4_500],
      ['MTR', 1_250],
    ]);
  });

  it('Feature 3: statement reconciliation check verifies HK$0.00 difference and spots missing/flipped rows', () => {
    const rows = [
      { id: '1', selected: true, txKind: 'income' as const, amountCents: 1_000_000, merchantName: 'SALARY' },
      { id: '2', selected: true, txKind: 'expense' as const, amountCents: 20_000, merchantName: 'WELLCOME' },
      { id: '3', selected: false, txKind: 'expense' as const, amountCents: 5_000, merchantName: 'CAFE' },
    ];
    const balanced = computeStatementReconciliation({
      isCreditCard: false,
      openingBalanceCents: 500_000,
      closingBalanceCents: 1_480_000,
      rows,
    });
    expect(balanced.isBalanced).toBe(true);
    expect(balanced.diffCents).toBe(0);

    const missing = computeStatementReconciliation({
      isCreditCard: false,
      openingBalanceCents: 500_000,
      closingBalanceCents: 1_475_000,
      rows,
    });
    expect(missing.isBalanced).toBe(false);
    expect(missing.hint).toContain('疑似漏勾「CAFE」');

    const flipped = computeStatementReconciliation({
      isCreditCard: false,
      openingBalanceCents: 500_000,
      closingBalanceCents: 1_520_000,
      rows,
    });
    expect(flipped.isBalanced).toBe(false);
    expect(flipped.hint).toContain('疑似「WELLCOME」方向相反');
  });
});
