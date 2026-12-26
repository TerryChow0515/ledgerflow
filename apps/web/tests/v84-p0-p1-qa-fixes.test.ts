import { beforeEach, describe, expect, it } from 'vitest';
import { computeAnnualMilestonesReport } from '../src/lib/annual-milestones';
import {
  buildGoogleOAuthRedirectUrl,
  consumeGoogleOAuthRedirectFromUrl,
} from '../src/lib/google-drive';
import { localCreateAccount, localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import { localPreviewCsvImport } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { parseHkReceiptOrScreenshotOcrText } from '../src/lib/local-ocr';
import { askOfflineLocalAssistant } from '../src/lib/offline-assistant';
import {
  detectBankHint,
  isLikelyCreditCardStatement,
  matchAccountForBankHint,
  matchWalletAccountForFps,
  normalizeStatementLineTypography,
  parseHkBankStatementLines,
} from '../src/lib/pdf-statement';
import { redactPiiText } from '../src/lib/pii-redact';

describe('v8.4 Full P0 + P1 + P2 QA Fixes Suite', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('P0-2: excludes Balance column across integer, middle-note, Unicode-minus, parentheses, and single-line merged PDF rows', () => {
    // 1) Integer amounts + .00 Balance
    const intLines = [
      'Monthly Account Statement',
      'Date Description Amount Balance',
      '2026-12-01 SALARY +15,500 20,000.00',
      '2026-12-03 OCTOPUS -500 19,500.00',
      '2026-12-05 ALIPAYHK -250 19,250.00',
    ];
    const rowsInt = parseHkBankStatementLines(intLines, { fallbackYear: 2026 });
    expect(rowsInt.map((r) => [r.merchantName, r.amountCents, r.txKind])).toEqual([
      ['SALARY', 1_550_000, 'income'],
      ['OCTOPUS', 50_000, 'expense'],
      ['ALIPAYHK', 25_000, 'expense'],
    ]);

    // 2) Single-line glued columns
    expect(normalizeStatementLineTypography('2026-12-01SALARY+15,500.0020,000.00')).toBe(
      '2026-12-01 SALARY +15,500.00 20,000.00',
    );
    const mergedLines = [
      'Monthly Account Statement',
      'Date Description Amount Balance',
      '2026-12-01SALARY+15,500.0020,000.00',
      '2026-12-03OCTOPUS-500.0019,500.00',
      '2026-12-05ALIPAYHK-250.0019,250.00',
    ];
    const rowsMerged = parseHkBankStatementLines(mergedLines, { fallbackYear: 2026 });
    expect(rowsMerged.map((r) => [r.merchantName, r.amountCents, r.txKind])).toEqual([
      ['SALARY', 1_550_000, 'income'],
      ['OCTOPUS', 50_000, 'expense'],
      ['ALIPAYHK', 25_000, 'expense'],
    ]);

    // 3) Middle text column between Amount and Balance
    const midLines = [
      'Monthly Account Statement',
      'Date Description Amount Note Balance',
      '2026-12-01 SALARY +15,500.00 月薪 20,000.00',
      '2026-12-03 OCTOPUS -500.00 增值 19,500.00',
      '2026-12-05 WELLCOME -128.50 超市 19,371.50',
    ];
    const rowsMid = parseHkBankStatementLines(midLines, { fallbackYear: 2026 });
    expect(rowsMid.map((r) => [r.merchantName, r.amountCents, r.txKind])).toEqual([
      ['SALARY', 1_550_000, 'income'],
      ['OCTOPUS', 50_000, 'expense'],
      ['WELLCOME', 12_850, 'expense'],
    ]);

    // 4) Unicode minus U+2212 & parentheses debit on bank statements
    const uniLines = [
      'Monthly Account Statement',
      'Date Description Amount Balance',
      '2026-12-03 OCTOPUS −500.00 19,500.00',
      '2026-12-05 ALIPAYHK (250.00) 19,250.00',
    ];
    const rowsUni = parseHkBankStatementLines(uniLines, { fallbackYear: 2026 });
    expect(rowsUni.map((r) => [r.merchantName, r.amountCents, r.txKind])).toEqual([
      ['OCTOPUS', 50_000, 'expense'],
      ['ALIPAYHK', 25_000, 'expense'],
    ]);
  });

  it('P0-1 & P0-4a: ignores PayMe rows when detecting bank hint, defaults to 銀行戶口, excludes 八達通 from FPS target, and parses RECEIVED as income', async () => {
    const vault = await loadVault();
    const paymentAccounts = vault.accounts.filter((a) => a.kind === 'asset' || a.kind === 'liability');
    const assetAccounts = vault.accounts.filter((a) => a.kind === 'asset');
    const bank = assetAccounts.find((a) => a.name === '銀行戶口')!;
    const payme = assetAccounts.find((a) => a.name === 'PayMe')!;

    const genericBankPdfLines = [
      'statement.pdf',
      'Monthly Account Statement',
      'Date Description Amount Balance',
      '2026-12-01 SALARY +15,500.00 20,000.00',
      '2026-12-05 PAYME RECEIVED +200.00 20,200.00',
      '2026-12-06 FPS RECEIVED +300.00 20,500.00',
    ];
    const hint = detectBankHint(genericBankPdfLines.join('\n'));
    expect(hint).not.toBe('PayMe');
    expect(isLikelyCreditCardStatement(genericBankPdfLines)).toBe(false);
    expect(matchAccountForBankHint(hint, paymentAccounts)).toBe(bank.id);
    expect(matchAccountForBankHint(null, paymentAccounts)).toBe(bank.id);

    // FPS target prefers PayMe over 八達通, and never picks 八達通 when another non-octopus asset exists
    expect(matchWalletAccountForFps(assetAccounts, bank.id)).toBe(payme.id);
    const fpsWhenPaymeIsSource = matchWalletAccountForFps(assetAccounts, payme.id);
    expect(assetAccounts.find((a) => a.id === fpsWhenPaymeIsSource)?.name).not.toBe('八達通');

    // Unsigned PAYME RECEIVED / FPS RECEIVED in PDF must be income (not expense)
    const unsignedInflow = parseHkBankStatementLines(
      [
        'Monthly Account Statement',
        'Date Description Amount',
        '2026-12-05 PAYME RECEIVED 200.00',
        '2026-12-06 FPS RECEIVED 300.00',
      ],
      { fallbackYear: 2026, expenseAccounts: vault.accounts },
    );
    expect(unsignedInflow.map((r) => [r.merchantName, r.txKind])).toEqual([
      ['PAYME RECEIVED', 'income'],
      ['FPS RECEIVED', 'income'],
    ]);
  });

  it('P0-1 & P1-1: never silently falls back ALIPAYHK TOPUP to PayMe, and classifies 還信用卡/找卡數/CARD PAYMENT as card_payment transfers', async () => {
    const vault = await loadVault();
    const bank = vault.accounts.find((a) => a.name === '銀行戶口')!;
    const card = vault.accounts.find((a) => a.name === '信用卡')!;

    const csv = [
      'Date,Description,Amount',
      '2026-12-10,ALIPAYHK TOPUP,-250.00',
      '2026-12-11,還信用卡,-1500.00',
      '2026-12-12,找卡數,-1200.00',
      '2026-12-13,CARD PAYMENT,-800.00',
    ].join('\n');
    const prev = await localPreviewCsvImport({ accountId: bank.id, csvText: csv });

    const alipay = prev.rows.find((r) => r.merchantName === 'ALIPAYHK TOPUP')!;
    expect(alipay.txKind).toBe('transfer');
    expect(alipay.counterAccountId).toBeNull();
    expect(alipay.unmatchedAccountHint).toBe('AlipayHK');

    for (const kw of ['還信用卡', '找卡數', 'CARD PAYMENT']) {
      const row = prev.rows.find((r) => r.merchantName === kw)!;
      expect(row.txKind).toBe('transfer');
      expect(row.semanticTag).toBe('card_payment');
      expect(row.counterAccountId).toBe(card.id);
    }
  });

  it('P0-3: parses integer TOTAL HK$100 cleanly without mangling merchant name, repairs decimal-shift, and flags garbled merchants as low confidence', async () => {
    const vault = await loadVault();
    const cats = vault.accounts.filter((a) => a.kind === 'expense').map((a) => ({ id: a.id, name: a.name }));

    const r1 = parseHkReceiptOrScreenshotOcrText('Shop ABC\nItem A 60\nItem B 40\nTOTAL HK$100', {
      receiptKey: 'r1',
      categories: cats,
    });
    expect(r1.merchantName).toBe('Shop ABC');
    expect(r1.amountCents).toBe(10_000);
    expect(r1.confidence).toBe('high');

    // Decimal shift auto-repair: 1.00 vs Item A 60 + Item B 40
    const rShift = parseHkReceiptOrScreenshotOcrText('Shop XYZ\nItem A 60\nItem B 40\n1.00', {
      receiptKey: 'r2',
      categories: cats,
    });
    expect(rShift.amountCents).toBe(10_000);
    expect(rShift.warnings.length).toBeGreaterThan(0);

    // Garbled top line must not produce "TAL 100.00" and must report low confidence
    const rGarbled = parseHkReceiptOrScreenshotOcrText('|| ! ~ ## 99\nTOTAL 100.00', {
      receiptKey: 'r3',
      categories: cats,
    });
    expect(rGarbled.merchantName).not.toContain('TAL');
    expect(rGarbled.confidence).toBe('low');
    expect(rGarbled.amountCents).toBe(10_000);
  });

  it('P0-4b: builds Google OAuth redirect URL and parses callback token/error cleanly', () => {
    const url = buildGoogleOAuthRedirectUrl({
      clientId: 'test-client.apps.googleusercontent.com',
      redirectUri: 'https://terrychow0515.github.io/ledgerflow/',
      state: 'abc123',
    });
    expect(url).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url).toContain('response_type=token');
    expect(url).toContain('state=abc123');

    const ok = consumeGoogleOAuthRedirectFromUrl(
      'https://terrychow0515.github.io/ledgerflow/#access_token=tok_xyz&expires_in=3600&state=abc123',
    );
    expect(ok.status).toBe('ok');
    expect(ok.accessToken).toBe('tok_xyz');
    expect(ok.expiresInSec).toBe(3600);

    const err = consumeGoogleOAuthRedirectFromUrl(
      'https://terrychow0515.github.io/ledgerflow/#error=access_denied',
    );
    expect(err.status).toBe('error');
    expect(err.errorMessage).toContain('取消');
  });

  it('P1-4, P1-6 & P2-2: redacts inline HK addresses, answers "邊類使最多" offline, and fixes empty-vault milestone contradiction', async () => {
    const red = redactPiiText(
      'Flat A 12/F Happy Court, Kowloon, HKID A123456(7), Tel 9123 4567, test@example.com',
    );
    expect(red.text).toContain('[ADDRESS]');
    expect(red.text).not.toMatch(/Happy Court|Flat A/i);
    expect(red.text).not.toContain('A123456');
    expect(red.text).not.toContain('9123 4567');
    expect(red.text).not.toContain('test@example.com');

    // Empty vault milestones: card_control must NOT claim "已清數" when locked
    const emptyMilestones = computeAnnualMilestonesReport(createStarterVault(), { year: 2026 });
    const cardM = emptyMilestones.milestones.find((m) => m.id === 'card_control')!;
    expect(cardM.unlocked).toBe(false);
    expect(cardM.progressText).toBe('待記首筆');

    // Offline AI "邊類使最多" returns real category breakdown instead of generic welcome menu
    const vault = await loadVault();
    const bank = vault.accounts.find((a) => a.name === '銀行戶口')!;
    const food = vault.accounts.find((a) => a.name === '餐飲')!;
    const transport = vault.accounts.find((a) => a.name === '交通')!;
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔三哥',
      amountCents: 12_000,
      accountId: bank.id,
      expenseAccountId: food.id,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'MTR',
      amountCents: 1_500,
      accountId: bank.id,
      expenseAccountId: transport.id,
    });
    const ans = await askOfflineLocalAssistant('邊類使最多');
    expect(ans.intent).toBe('qa_answer');
    expect(ans.answer).toContain('餐飲');
    expect(ans.answer).toContain('HK$120.00');
  });
});
