import { beforeEach, describe, expect, it } from 'vitest';
import { csvImportCommitSchema, type AccountDto } from '@ledgerflow/shared';
import {
  detectGenericFpsTransfer,
  matchWalletAccountForFps,
  parseHkBankStatementLines,
} from '../src/lib/pdf-statement';
import { fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import { localCommitCsvImport } from '../src/lib/local-engine/vault-data';
import {
  createStarterVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

function makeAccount(overrides: Partial<AccountDto>): AccountDto {
  return {
    id: overrides.id ?? '00000000-0000-4000-8000-000000000001',
    name: overrides.name ?? 'Test Account',
    kind: overrides.kind ?? 'asset',
    icon: overrides.icon ?? '🏦',
    currency: 'HKD',
    balanceCents: overrides.balanceCents ?? 0,
    isActive: overrides.isActive ?? true,
    sortOrder: overrides.sortOrder ?? 1,
    statementDay: null,
    paymentDueDay: null,
    creditLimitCents: null,
    autoDebitAccountId: null,
    isHidden: false,
    ...overrides,
  };
}

describe('v4.6 BOC HK FPS / AlipayHK PDF Statement Import', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('detects generic FPS / eDDA / e-wallet transfer lines while excluding salary and card payments', () => {
    expect(detectGenericFpsTransfer('FPS')).toBe(true);
    expect(detectGenericFpsTransfer('FPS TRANSFER')).toBe(true);
    expect(detectGenericFpsTransfer('FPS PAYMENT')).toBe(true);
    expect(detectGenericFpsTransfer('EDDA DEBIT')).toBe(true);
    expect(detectGenericFpsTransfer('轉數快付款')).toBe(true);
    expect(detectGenericFpsTransfer('ALIPAYHK')).toBe(true);
    expect(detectGenericFpsTransfer('支付寶自動轉帳')).toBe(true);
    expect(detectGenericFpsTransfer('PAYME TOP UP')).toBe(true);
    expect(detectGenericFpsTransfer('WECHAT PAY HK')).toBe(true);

    // Non-FPS merchants, salary, and credit card repayment notices must not be flagged
    expect(detectGenericFpsTransfer('TAMJAI SAMGOR HK')).toBe(false);
    expect(detectGenericFpsTransfer('SALARY CREDIT')).toBe(false);
    expect(detectGenericFpsTransfer('FPS PAYMENT RECEIVED')).toBe(false);
  });

  it('flags BOC HK FPS rows cleanly in parseHkBankStatementLines', () => {
    const expenseAccounts = [
      makeAccount({ id: '00000000-0000-4000-8000-000000000010', name: '餐飲', kind: 'expense' }),
      makeAccount({ id: '00000000-0000-4000-8000-000000000011', name: '待分類', kind: 'expense' }),
    ];

    const lines = [
      'BANK OF CHINA (HONG KONG) LIMITED',
      'Statement Date: 31 Dec 2026',
      '05/12/2026 FPS 48.00 10,000.00',
      '06/12/2026 FPS TRANSFER 120.50 9,879.50',
      '07/12/2026 TAMJAI SAMGOR HK 68.00 9,811.50',
      '25/12/2026 SALARY 25,000.00 34,811.50',
    ];

    const rows = parseHkBankStatementLines(lines, {
      fallbackYear: 2026,
      expenseAccounts,
    });

    expect(rows).toHaveLength(4);
    expect(rows[0]!.merchantName).toBe('FPS');
    expect(rows[0]!.isGenericFpsTransfer).toBe(true);
    expect(rows[0]!.expenseAccountName).toBe('待分類');

    expect(rows[1]!.merchantName).toBe('FPS TRANSFER');
    expect(rows[1]!.isGenericFpsTransfer).toBe(true);

    expect(rows[2]!.merchantName).toBe('TAMJAI SAMGOR HK');
    expect(rows[2]!.isGenericFpsTransfer).toBe(false);
    expect(rows[2]!.expenseAccountName).toBe('餐飲');

    expect(rows[3]!.txKind).toBe('income');
    expect(rows[3]!.isGenericFpsTransfer).toBe(false);
  });

  it('prefers AlipayHK / e-wallet account for FPS transfer target and excludes source account', () => {
    const boc = makeAccount({ id: '11111111-1111-4111-8111-111111111111', name: '中銀儲蓄' });
    const cash = makeAccount({ id: '22222222-2222-4222-8222-222222222222', name: '現金' });
    const alipay = makeAccount({ id: '33333333-3333-4333-8333-333333333333', name: 'AlipayHK' });

    expect(matchWalletAccountForFps([boc, cash, alipay], boc.id)).toBe(alipay.id);
    expect(matchWalletAccountForFps([boc, cash], boc.id)).toBe(cash.id);
    expect(matchWalletAccountForFps([boc], boc.id)).toBe('');
  });

  it('validates transfer rows in csvImportCommitSchema', () => {
    const valid = csvImportCommitSchema.safeParse({
      accountId: '11111111-1111-4111-8111-111111111111',
      rows: [
        {
          occurredAt: '2026-12-05T12:00:00+08:00',
          merchantName: 'FPS',
          txKind: 'transfer',
          amountCents: 4800,
          counterAccountId: '22222222-2222-4222-8222-222222222222',
        },
      ],
    });
    expect(valid.success).toBe(true);

    const missingCounter = csvImportCommitSchema.safeParse({
      accountId: '11111111-1111-4111-8111-111111111111',
      rows: [
        {
          occurredAt: '2026-12-05T12:00:00+08:00',
          merchantName: 'FPS',
          txKind: 'transfer',
          amountCents: 4800,
        },
      ],
    });
    expect(missingCounter.success).toBe(false);
  });

  it('commits mixed expense + FPS internal transfer rows with balanced double-entry accounting', async () => {
    const before = await fetchLocalLedger();
    const assets = before.assetAccounts.filter((a) => a.isActive);
    const expenses = before.expenseAccounts.filter((a) => a.isActive);
    expect(assets.length).toBeGreaterThanOrEqual(2);
    expect(expenses.length).toBeGreaterThanOrEqual(1);

    const bankAcc = assets[0]!;
    const walletAcc = assets[1]!;
    const bankBeforeCents = bankAcc.balanceCents;
    const walletBeforeCents = walletAcc.balanceCents;
    const diningAcc = expenses.find((e) => e.name !== '待分類') ?? expenses[0]!;

    const result = await localCommitCsvImport({
      accountId: bankAcc.id,
      rows: [
        {
          occurredAt: '2026-12-05T12:00:00+08:00',
          merchantName: 'FPS',
          txKind: 'transfer',
          amountCents: 15000,
          counterAccountId: walletAcc.id,
          note: 'PDF 月結單匯入（中銀香港 BOC）',
        },
        {
          occurredAt: '2026-12-06T12:00:00+08:00',
          merchantName: 'TAMJAI SAMGOR HK',
          txKind: 'expense',
          amountCents: 6800,
          expenseAccountId: diningAcc.id,
          note: 'PDF 月結單匯入（中銀香港 BOC）',
        },
      ],
    });

    expect(result.importedCount).toBe(2);
    expect(result.entries.some((e) => e.txKind === 'transfer')).toBe(true);

    // Verify double-entry balance: Bank drops by 150 + 68 = 218, Wallet rises by 150
    const after = await fetchLocalLedger();
    const bankAfter = after.assetAccounts.find((a) => a.id === bankAcc.id)!;
    const walletAfter = after.assetAccounts.find((a) => a.id === walletAcc.id)!;

    expect(bankAfter.balanceCents).toBe(bankBeforeCents - 15000 - 6800);
    expect(walletAfter.balanceCents).toBe(walletBeforeCents + 15000);
  });
});
