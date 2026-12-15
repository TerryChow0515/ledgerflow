import { describe, expect, it } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import {
  findPotentialDuplicateForDraft,
  findSamePaymentDuplicateGroups,
} from '../src/lib/duplicate-entries';
import { parseHkBankStatementLines } from '../src/lib/pdf-statement';

function makeExpense(overrides: {
  id: string;
  merchantName: string;
  amountCents: number;
  occurredAt: string;
  accountId?: string;
  receiptKey?: string | null;
}): JournalEntryDto {
  const accId = overrides.accountId ?? 'card-1';
  return {
    id: overrides.id,
    txKind: 'expense',
    merchantName: overrides.merchantName,
    amountCents: overrides.amountCents,
    originalCurrency: 'HKD',
    originalAmountCents: null,
    fxRate: 1,
    receiptKey: overrides.receiptKey ?? null,
    note: null,
    source: 'manual',
    status: 'confirmed',
    isRecurring: false,
    excludeFromBudget: false,
    isUserLocked: true,
    isSplit: false,
    occurredAt: overrides.occurredAt,
    createdAt: overrides.occurredAt,
    tags: [],
    lines: [
      {
        id: `${overrides.id}_l1`,
        entryId: overrides.id,
        accountId: 'exp-dining',
        accountName: '餐飲',
        accountKind: 'expense',
        deltaCents: overrides.amountCents,
      },
      {
        id: `${overrides.id}_l2`,
        entryId: overrides.id,
        accountId: accId,
        accountName: '信用卡',
        accountKind: 'liability',
        deltaCents: overrides.amountCents,
      },
    ],
  };
}

describe('v4.7 Same-Payment Cross-Merchant Duplicate Detection & Merge', () => {
  it('groups Keeta receipt + restaurant receipt + duplicate entry into one cluster and recommends keeping the most descriptive entry', () => {
    const e1 = makeExpense({
      id: 'e-keeta',
      merchantName: 'Keeta',
      amountCents: 9470,
      occurredAt: '2026-12-15T14:31:00+08:00',
      receiptKey: 'receipts/keeta.jpg',
    });
    const e2 = makeExpense({
      id: 'e-short',
      merchantName: '棋哥燒鵝',
      amountCents: 9470,
      occurredAt: '2026-12-15T14:03:00+08:00',
      receiptKey: 'receipts/short.jpg',
    });
    const e3 = makeExpense({
      id: 'e-full',
      merchantName: '棋哥燒鵝 (寶文街)',
      amountCents: 9470,
      occurredAt: '2026-12-15T14:03:00+08:00',
      receiptKey: 'receipts/full.jpg',
    });
    // Unrelated expense 5 days earlier with same amount should NOT be grouped
    const eOld = makeExpense({
      id: 'e-old',
      merchantName: 'Keeta',
      amountCents: 9470,
      occurredAt: '2026-12-10T12:00:00+08:00',
    });

    const groups = findSamePaymentDuplicateGroups([e1, e2, e3, eOld]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries).toHaveLength(3);
    expect(groups[0]!.amountCents).toBe(9470);
    expect(groups[0]!.recommendedKeepId).toBe('e-full');
  });

  it('catches same-day same-amount draft before creating a duplicate in QuickEntryModal', () => {
    const existing = [
      makeExpense({
        id: 'e-full',
        merchantName: '棋哥燒鵝 (寶文街)',
        amountCents: 9470,
        occurredAt: '2026-12-15T14:03:00+08:00',
        accountId: 'card-1',
      }),
    ];

    const match = findPotentialDuplicateForDraft(existing, {
      txKind: 'expense',
      amountCents: 9470,
      accountId: 'card-1',
      occurredAtIso: '2026-12-15T14:31:00+08:00',
    });
    expect(match?.id).toBe('e-full');

    const diffAmount = findPotentialDuplicateForDraft(existing, {
      txKind: 'expense',
      amountCents: 9500,
      accountId: 'card-1',
      occurredAtIso: '2026-12-15T14:31:00+08:00',
    });
    expect(diffAmount).toBeNull();
  });

  it('flags cross-merchant same-day same-amount credit card PDF row as duplicate', () => {
    const existing = [
      makeExpense({
        id: 'e-full',
        merchantName: '棋哥燒鵝 (寶文街)',
        amountCents: 9470,
        occurredAt: '2026-12-15T14:03:00+08:00',
      }),
    ];

    const rows = parseHkBankStatementLines(['15/12/2026 KEETA HK 94.70'], {
      fallbackYear: 2026,
      existingEntries: existing,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.isDuplicate).toBe(true);
    expect(rows[0]!.selected).toBe(false);
  });

  it('catches cross-year OCR wrong-year receipt duplicates created within 2 hours on the same account', () => {
    const e1 = makeExpense({
      id: 'e-today',
      merchantName: '棋哥燒鵝 (寶文街)',
      amountCents: 9470,
      occurredAt: '2026-12-15T14:03:00+08:00',
    });
    e1.createdAt = '2026-12-15T19:20:00+08:00';

    const e2 = makeExpense({
      id: 'e-wrong-year-ocr',
      merchantName: 'Keeta',
      amountCents: 9470,
      occurredAt: '2025-12-15T14:31:00+08:00',
    });
    e2.createdAt = '2026-12-15T19:25:00+08:00';

    const groups = findSamePaymentDuplicateGroups([e1, e2], {
      lookbackDays: 60,
      now: new Date('2026-12-15T20:00:00+08:00'),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries).toHaveLength(2);
    expect(groups[0]!.recommendedKeepId).toBe('e-today');
  });
});
