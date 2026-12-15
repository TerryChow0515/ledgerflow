import { describe, expect, it } from 'vitest';
import { cleanBankMerchantPrefix, normalizeOcrBatchItems } from '../src/lib/byok-ai';

describe('v4.11 Multi-Transaction Bank/Card Screenshot OCR', () => {
  it('strips ## prefix and normalizes all 4 BOCHK Chill screenshot transactions including PAYMENT THANK YOU flag', () => {
    const categories = [
      { id: 'cat-food', name: '餐飲' },
      { id: 'cat-transport', name: '交通' },
    ];
    const rawItems = [
      {
        merchantName: '##Uber B.V. Central & Wes HKG',
        occurredAt: '2026-12-12T12:00:00+08:00',
        amountCents: 12665,
        txKind: 'expense',
        suggestedExpenseAccountId: 'cat-transport',
      },
      {
        merchantName: "##MCDONALD'S HK 164 HONG KONG HKG",
        occurredAt: '2026-12-11T12:00:00+08:00',
        amountCents: 6150,
        txKind: 'expense',
        suggestedExpenseAccountId: 'cat-food',
      },
      {
        merchantName: 'PAYMENT THANK YOU',
        occurredAt: '2026-12-11T12:00:00+08:00',
        amountCents: 347450,
        txKind: 'refund',
      },
      {
        merchantName: '##MTR - RIDES HONG KONG HKG',
        occurredAt: '2026-12-08T12:00:00+08:00',
        amountCents: 920,
        txKind: 'expense',
        suggestedExpenseAccountId: 'cat-transport',
      },
    ];

    const normalized = normalizeOcrBatchItems(
      rawItems,
      categories,
      '2026-12-15T12:00:00+08:00',
    );

    expect(normalized).toHaveLength(4);
    expect(normalized[0]!.merchantName).toBe('Uber B.V. Central & Wes HKG');
    expect(normalized[0]!.amountCents).toBe(12665);
    expect(normalized[0]!.isPaymentNotice).toBe(false);

    expect(normalized[1]!.merchantName).toBe("MCDONALD'S HK 164 HONG KONG HKG");
    expect(normalized[1]!.suggestedExpenseAccountName).toBe('餐飲');

    expect(normalized[2]!.merchantName).toBe('PAYMENT THANK YOU');
    expect(normalized[2]!.isPaymentNotice).toBe(true);
    expect(normalized[2]!.txKind).toBe('refund');

    expect(normalized[3]!.merchantName).toBe('MTR - RIDES HONG KONG HKG');
    expect(normalized[3]!.amountCents).toBe(920);
    expect(cleanBankMerchantPrefix('##MTR - RIDES')).toBe('MTR - RIDES');
  });
});
