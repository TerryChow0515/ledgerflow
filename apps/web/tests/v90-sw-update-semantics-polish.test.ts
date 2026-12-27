import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveDefaultOcrAccountId } from '../src/components/ReceiptOcrPreview';
import { computeAnnualMilestonesReport } from '../src/lib/annual-milestones';
import { parseHkBankSmsMessage } from '../src/lib/hk-bank-sms';
import {
  localCreateAccount,
  localCreateManualTransaction,
} from '../src/lib/local-engine/vault-core';
import { localPreviewCsvImport } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import {
  parseHkBankStatementLines,
  resolveRevenueAccountForIncome,
} from '../src/lib/pdf-statement';
import {
  checkForPwaUpdateNow,
  isNewerVersion,
  resetPwaUpdateStateForTesting,
  subscribePwaUpdate,
} from '../src/lib/pwa-update';

describe('v9.0 Muse v8.9 QA Fixes — SW Update, Income Semantics, FPS Peer, OCR Defaults & Most Frugal Month', () => {
  beforeEach(async () => {
    resetPwaUpdateStateForTesting();
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('1) PWA update check detects newer version.json, compares semver, and sw.ts uses cache: no-cache on navigate', async () => {
    expect(isNewerVersion('9.0.0', '8.9.0')).toBe(true);
    expect(isNewerVersion('9.0', '8.9.0')).toBe(true);
    expect(isNewerVersion('9.0.0', '9.0.0')).toBe(false);
    expect(isNewerVersion('8.8.0', '8.9.0')).toBe(false);
    expect(isNewerVersion('bad', '8.9.0')).toBe(false);

    const seen: boolean[] = [];
    const unsub = subscribePwaUpdate((avail) => seen.push(avail));

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ version: '9.1.0' }),
      }),
    );

    const status = await checkForPwaUpdateNow({
      force: true,
      currentVersion: '9.0.0',
      baseUrl: '/ledgerflow/',
    });
    unsub();

    expect(status).toBe('update_found');
    expect(seen[seen.length - 1]).toBe(true);

    const swSrc = readFileSync(resolve(__dirname, '../src/sw.ts'), 'utf8');
    expect(swSrc).toContain("cache: 'no-cache'");
    expect(swSrc).toContain('/version.json');
  });

  it('2) routes PAYME RECEIVED / FPS RECEIVED to 其他收入, SALARY to 薪金收入, BONUS to 獎金／花紅, DIVIDEND to 股息／利息', async () => {
    const vault = await loadVault();
    const bank = vault.accounts.find((a) => a.name === '銀行戶口')!;
    const revByName = (name: string) =>
      vault.accounts.find((a) => a.kind === 'revenue' && a.name === name)!;

    expect(resolveRevenueAccountForIncome('PAYME RECEIVED', vault.accounts)?.name).toBe('其他收入');
    expect(resolveRevenueAccountForIncome('FPS RECEIVED', vault.accounts)?.name).toBe('其他收入');
    expect(resolveRevenueAccountForIncome('SALARY', vault.accounts)?.name).toBe('薪金收入');
    expect(resolveRevenueAccountForIncome('YEAR END BONUS', vault.accounts)?.name).toBe('獎金／花紅');
    expect(resolveRevenueAccountForIncome('HSBC DIVIDEND', vault.accounts)?.name).toBe('股息／利息');

    // CSV 預覽
    const csv = [
      'Date,Description,Amount',
      '2026-12-01,SALARY,15500.00',
      '2026-12-05,PAYME RECEIVED,-120.00',
      '2026-12-06,FPS RECEIVED,300.00',
    ].join('\n');
    const prev = await localPreviewCsvImport({ accountId: bank.id, csvText: csv });
    expect(prev.rows.find((r) => r.merchantName === 'SALARY')?.revenueAccountId).toBe(
      revByName('薪金收入').id,
    );
    expect(prev.rows.find((r) => r.merchantName === 'PAYME RECEIVED')?.txKind).toBe('income');
    expect(prev.rows.find((r) => r.merchantName === 'PAYME RECEIVED')?.revenueAccountId).toBe(
      revByName('其他收入').id,
    );
    expect(prev.rows.find((r) => r.merchantName === 'FPS RECEIVED')?.revenueAccountId).toBe(
      revByName('其他收入').id,
    );

    // PDF 解析
    const pdfRows = parseHkBankStatementLines(
      [
        'Monthly Account Statement',
        'Date Description Amount Balance',
        '2026-12-01 SALARY +15,500.00 20,000.00',
        '2026-12-05 PAYME RECEIVED -120.00 20,120.00',
      ],
      {
        fallbackYear: 2026,
        expenseAccounts: vault.accounts,
        targetAccountId: bank.id,
      },
    );
    expect(pdfRows.find((r) => r.merchantName === 'SALARY')?.revenueAccountId).toBe(
      revByName('薪金收入').id,
    );
    expect(pdfRows.find((r) => r.merchantName === 'PAYME RECEIVED')?.revenueAccountId).toBe(
      revByName('其他收入').id,
    );

    // SMS 收款亦歸 其他收入
    const smsRes = parseHkBankSmsMessage('PayMe：您已從 CHAN TAI MAN 收到 HK$120.00。', vault);
    expect(smsRes.status).toBe('ok');
    if (smsRes.status === 'ok') {
      expect(smsRes.transaction.revenueAccountId).toBe(revByName('其他收入').id);
    }
  });

  it('3) does not guess PayMe as default counterpart for generic FPS / SELF transfers in a 1-bank vault', async () => {
    const vault1 = await loadVault();
    const bank1 = vault1.accounts.find((a) => a.name === '銀行戶口')!;
    const payme = vault1.accounts.find((a) => a.name === 'PayMe')!;

    const csv = [
      'Date,Description,Amount',
      '2026-12-09,FPS TRANSFER,-1000.00',
      '2026-12-09,FPS TRANSFER,1000.00',
      '2026-12-10,FPS SELF,-500.00',
    ].join('\n');
    const prev1 = await localPreviewCsvImport({ accountId: bank1.id, csvText: csv });
    for (const r of prev1.rows) {
      expect(r.txKind).toBe('transfer');
      expect(r.counterAccountId).toBeNull();
      expect(r.counterAccountId).not.toBe(payme.id);
      expect(r.unmatchedAccountHint).toBe('其他銀行戶口');
    }

    // 新增第二間銀行戶口後自動精準配對該銀行（仍非 PayMe）
    const { account: bank2 } = await localCreateAccount({
      name: 'HSBC 綜合戶口',
      kind: 'asset',
      subType: 'bank',
      icon: '🏛️',
      initialBalanceCents: 0,
    });
    const prev2 = await localPreviewCsvImport({ accountId: bank1.id, csvText: csv });
    for (const r of prev2.rows) {
      expect(r.counterAccountId).toBe(bank2.id);
      expect(r.unmatchedAccountHint).toBeNull();
    }
  });

  it('4) OCR avoids defaulting non-transport receipts to 八達通 and classifies generic shop/cafe receipts', async () => {
    const vault = await loadVault();
    const paymentAccounts = vault.accounts.filter((a) => a.kind === 'asset' || a.kind === 'liability');
    const bank = paymentAccounts.find((a) => a.name === '銀行戶口')!;
    const octopus = paymentAccounts.find((a) => a.name === '八達通')!;

    // 非交通一般收據，即使上次記帳用八達通，也不應預設為八達通
    expect(
      resolveDefaultOcrAccountId({
        draft: { accountHint: null, suggestedExpenseAccountName: '日常雜費' },
        paymentAccounts,
        defaultAccountId: octopus.id,
      }),
    ).toBe(bank.id);

    // 若收據明確提到八達通，或本身屬交通類，才選用八達通
    expect(
      resolveDefaultOcrAccountId({
        draft: { accountHint: '八達通', suggestedExpenseAccountName: '餐飲' },
        paymentAccounts,
        defaultAccountId: bank.id,
      }),
    ).toBe(octopus.id);
    expect(
      resolveDefaultOcrAccountId({
        draft: { accountHint: null, suggestedExpenseAccountName: '交通' },
        paymentAccounts,
        defaultAccountId: octopus.id,
      }),
    ).toBe(octopus.id);

    // 常見英文商戶關鍵字（SHOP / CAFE）應分別命中日常雜費 / 餐飲
    const shopDraft = parseHkReceiptOrScreenshotOcrText(
      'DUMMY SHOP\n2026-12-20\nTOTAL HK$100.00',
      {
        categories: vault.accounts.filter((a) => a.kind === 'expense'),
        merchantRules: vault.merchantRules,
        accounts: vault.accounts,
        receiptKey: 'test-shop',
      },
    );
    expect(shopDraft.amountCents).toBe(10_000);
    expect(shopDraft.suggestedExpenseAccountName).toBe('日常雜費');

    const cafeDraft = parseHkReceiptOrScreenshotOcrText(
      'LOCAL COFFEE HOUSE\n2026-12-20\nTOTAL HK$48.00',
      {
        categories: vault.accounts.filter((a) => a.kind === 'expense'),
        merchantRules: vault.merchantRules,
        accounts: vault.accounts,
        receiptKey: 'test-cafe',
      },
    );
    expect(cafeDraft.suggestedExpenseAccountName).toBe('餐飲');
  });

  it('5) hides misleading 最慳錢月份 label when fewer than 2 distinct months have spending', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.name === '銀行戶口')!;
    const food = v0.accounts.find((a) => a.name === '餐飲')!;
    const fixedNow = new Date('2026-12-27T04:00:00Z');

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '午市套餐',
      amountCents: 6_800,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-10T13:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const singleMonthReport = computeAnnualMilestonesReport(await loadVault(), {
      year: 2026,
      now: fixedNow,
    });
    expect(singleMonthReport.mostFrugalMonth).toBeNull();

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '早餐',
      amountCents: 3_500,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-11-10T08:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const twoMonthReport = computeAnnualMilestonesReport(await loadVault(), {
      year: 2026,
      now: fixedNow,
    });
    expect(twoMonthReport.mostFrugalMonth).toEqual({
      monthLabel: '11月',
      expenseCents: 3_500,
    });
  });
});
