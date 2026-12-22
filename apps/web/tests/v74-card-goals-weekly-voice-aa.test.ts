import { describe, expect, it } from 'vitest';
import type { AccountDto, JournalEntryDto } from '@ledgerflow/shared';
import { computeCardSpendGoalProgress, type CardSpendGoal } from '../src/lib/card-spend-goals';
import { parseCantoneseVoiceBatch } from '../src/lib/voice';
import { computeWeeklyRecap, formatWeeklyRecapShareText } from '../src/lib/weekly-recap';

function makeEntry(overrides: Partial<JournalEntryDto>): JournalEntryDto {
  return {
    id: overrides.id ?? 'e-1',
    txKind: overrides.txKind ?? 'expense',
    status: 'confirmed',
    merchantName: overrides.merchantName ?? 'Test Merchant',
    amountCents: overrides.amountCents ?? 10_000,
    originalCurrency: 'HKD',
    originalAmountCents: overrides.amountCents ?? 10_000,
    fxRate: 1,
    excludeFromBudget: overrides.excludeFromBudget ?? false,
    isSplit: false,
    note: null,
    receiptKey: null,
    tags: [],
    occurredAt: overrides.occurredAt ?? '2026-12-20T04:00:00.000Z',
    lines: overrides.lines ?? [],
  };
}

describe('v7.4 Card Spend Goals, Weekly Recap & Cantonese Voice AA', () => {
  it('tracks credit card spend goal progress and subtracts refunds in integer cents', () => {
    const accounts: AccountDto[] = [
      {
        id: 'card-red',
        name: 'HSBC Red',
        kind: 'liability',
        subType: 'credit_card',
        currency: 'HKD',
        icon: '💳',
        sortOrder: 1,
        balanceCents: 350_000,
        isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const goal: CardSpendGoal = {
      id: 'g1',
      accountId: 'card-red',
      title: 'HSBC Red 迎新',
      targetCents: 800_000, // HK$8,000
      startDate: '2026-12-01',
      endDate: '2027-01-31',
      subtractRefunds: true,
    };
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'tx1',
        txKind: 'expense',
        amountCents: 500_000,
        occurredAt: '2026-12-10T04:00:00.000Z',
        lines: [
          {
            id: 'l1',
            accountId: 'card-red',
            accountName: 'HSBC Red',
            accountKind: 'liability',
            side: 'credit',
            amountCents: 500_000,
            deltaCents: 500_000,
            note: null,
          },
        ],
      }),
      makeEntry({
        id: 'tx2',
        txKind: 'refund',
        amountCents: 100_000,
        occurredAt: '2026-12-15T04:00:00.000Z',
        lines: [
          {
            id: 'l2',
            accountId: 'card-red',
            accountName: 'HSBC Red',
            accountKind: 'liability',
            side: 'debit',
            amountCents: 100_000,
            deltaCents: -100_000,
            note: null,
          },
        ],
      }),
    ];

    const p = computeCardSpendGoalProgress(goal, entries, accounts, '2026-12-23');
    expect(p.spentCents).toBe(400_000);
    expect(p.remainingCents).toBe(400_000);
    expect(p.progressPct).toBe(50);
    expect(p.isCompleted).toBe(false);
    expect(p.daysLeft).toBe(39);
  });

  it('computes 7-day weekly recap with delta vs previous week and privacy-safe share text', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'w-cur',
        amountCents: 50_000,
        occurredAt: '2026-12-22T04:00:00.000Z',
        lines: [
          {
            id: 'l1',
            accountId: 'exp-food',
            accountName: '餐飲',
            accountKind: 'expense',
            side: 'debit',
            amountCents: 50_000,
            deltaCents: 50_000,
            note: null,
          },
        ],
      }),
      makeEntry({
        id: 'w-prev',
        amountCents: 100_000,
        occurredAt: '2026-12-12T04:00:00.000Z',
      }),
    ];

    const recap = computeWeeklyRecap(entries, '2026-12-23');
    expect(recap.thisWeekExpenseCents).toBe(50_000);
    expect(recap.prevWeekExpenseCents).toBe(100_000);
    expect(recap.expenseDeltaPct).toBe(-50);
    expect(recap.noSpendDays).toBe(6);
    expect(recap.topCategoryName).toBe('餐飲');

    const maskedText = formatWeeklyRecapShareText(recap, true);
    expect(maskedText).toContain('HK$••••');
    expect(maskedText).not.toContain('500');
  });

  it('parses Cantonese voice AA split into aaReceivables automatically', () => {
    const single = parseCantoneseVoiceBatch('同阿明食拉麵 240 AA');
    expect(single).toHaveLength(1);
    expect(single[0]?.amountCents).toBe(24_000);
    expect(single[0]?.aaReceivables).toEqual([{ payerName: '阿明', amountCents: 12_000 }]);

    const multi = parseCantoneseVoiceBatch('同小明、阿強食飯 300 夾錢');
    expect(multi).toHaveLength(1);
    expect(multi[0]?.aaReceivables).toEqual([
      { payerName: '小明', amountCents: 10_000 },
      { payerName: '阿強', amountCents: 10_000 },
    ]);
  });
});
