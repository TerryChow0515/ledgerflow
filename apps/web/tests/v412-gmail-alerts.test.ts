import { describe, expect, it } from 'vitest';
import type { AccountDto, JournalEntryDto } from '@ledgerflow/shared';
import { parseBankAlertEmail } from '../src/lib/gmail-alerts';

function makeAcc(overrides: Partial<AccountDto>): AccountDto {
  return {
    id: overrides.id ?? 'acc-1',
    name: overrides.name ?? '中銀 Chill',
    kind: overrides.kind ?? 'liability',
    icon: overrides.icon ?? '💳',
    currency: 'HKD',
    balanceCents: 0,
    isActive: true,
    sortOrder: 1,
    statementDay: null,
    paymentDueDay: null,
    creditLimitCents: null,
    autoDebitAccountId: null,
    isHidden: false,
    ...overrides,
  };
}

describe('v4.12 Gmail Bank & AlipayHK Alert Email Parser', () => {
  const accounts: AccountDto[] = [
    makeAcc({ id: 'card-boc', name: '中銀 Chill', kind: 'liability' }),
    makeAcc({ id: 'wallet-alipay', name: 'AlipayHK', kind: 'asset' }),
    makeAcc({ id: 'exp-food', name: '餐飲', kind: 'expense' }),
    makeAcc({ id: 'exp-transport', name: '交通', kind: 'expense' }),
    makeAcc({ id: 'exp-uncat', name: '待分類', kind: 'expense' }),
  ];

  it('parses BOCHK credit card transaction alert email with merchant, amount, category & card hint', () => {
    const row = parseBankAlertEmail(
      {
        id: 'm1',
        from: 'noreply@bochk.com',
        subject: '中銀信用卡交易通知',
        bodyText: '閣下之中銀信用卡已於 2026/12/14 交易。商戶名稱：##MCDONALD\'S HK 164 HKG\n交易金額：港元 61.50',
        internalDateMs: Date.parse('2026-12-14T06:00:00Z'),
      },
      { accounts },
    );

    expect(row).not.toBeNull();
    expect(row!.merchantName).toBe("MCDONALD'S HK 164");
    expect(row!.amountCents).toBe(6150);
    expect(row!.txKind).toBe('expense');
    expect(row!.bankHint).toBe('中銀香港 BOC');
    expect(row!.suggestedAccountId).toBe('card-boc');
    expect(row!.expenseAccountName).toBe('餐飲');
    expect(row!.selected).toBe(true);
  });

  it('parses AlipayHK payment alert and auto-skips already imported duplicate entries', () => {
    const existing: JournalEntryDto[] = [
      {
        id: 'existing-1',
        txKind: 'expense',
        merchantName: '棋哥燒鵝 (寶文街)',
        amountCents: 9470,
        originalCurrency: 'HKD',
        originalAmountCents: null,
        fxRate: 1,
        receiptKey: null,
        note: null,
        source: 'manual',
        status: 'confirmed',
        isRecurring: false,
        excludeFromBudget: false,
        isUserLocked: true,
        isSplit: false,
        occurredAt: '2026-12-15T14:03:00+08:00',
        createdAt: '2026-12-15T14:03:00+08:00',
        tags: [],
        lines: [],
      },
    ];

    const row = parseBankAlertEmail(
      {
        id: 'm2',
        from: 'service@alipayhk.com',
        subject: 'AlipayHK 付款通知',
        bodyText: '你已向 Keeta 付款 HK$94.70。',
        internalDateMs: Date.parse('2026-12-15T06:31:00Z'),
      },
      { accounts, existingEntries: existing },
    );

    expect(row).not.toBeNull();
    expect(row!.merchantName).toBe('Keeta');
    expect(row!.amountCents).toBe(9470);
    expect(row!.bankHint).toBe('AlipayHK');
    expect(row!.suggestedAccountId).toBe('wallet-alipay');
    expect(row!.isDuplicate).toBe(true);
    expect(row!.selected).toBe(false);
  });

  it('auto-flags credit card repayment notice email as paymentNotice and unchecks it', () => {
    const row = parseBankAlertEmail(
      {
        id: 'm3',
        from: 'noreply@bochk.com',
        subject: '信用卡還款確認',
        bodyText: 'PAYMENT THANK YOU 金額：HKD 3,474.50 CR',
        internalDateMs: Date.parse('2026-12-12T04:00:00Z'),
      },
      { accounts },
    );

    expect(row).not.toBeNull();
    expect(row!.isPaymentNotice).toBe(true);
    expect(row!.selected).toBe(false);
  });
});
