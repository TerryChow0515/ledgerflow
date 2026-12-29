import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import * as duplicateEntries from '../src/lib/duplicate-entries';

const {
  findPotentialDuplicateForDraft,
  findSamePaymentDuplicateGroups,
} = duplicateEntries;

function makeEntry(overrides: {
  id: string;
  txKind: 'expense' | 'income' | 'transfer' | 'refund';
  merchantName: string;
  amountCents: number;
  occurredAt: string;
  accountId?: string;
  accountName?: string;
  accountKind?: 'asset' | 'liability';
  lines?: JournalEntryDto['lines'];
}): JournalEntryDto {
  const accId = overrides.accountId ?? 'bank-boc';
  const accName = overrides.accountName ?? '中銀香港 BOC';
  const accKind = overrides.accountKind ?? 'asset';
  const defaultLines: JournalEntryDto['lines'] =
    overrides.txKind === 'expense'
      ? [
          {
            id: `${overrides.id}_l1`,
            entryId: overrides.id,
            accountId: 'exp-pending',
            accountName: '待分類',
            accountKind: 'expense',
            deltaCents: overrides.amountCents,
          },
          {
            id: `${overrides.id}_l2`,
            entryId: overrides.id,
            accountId: accId,
            accountName: accName,
            accountKind: accKind,
            deltaCents: accKind === 'asset' ? -overrides.amountCents : overrides.amountCents,
          },
        ]
      : overrides.txKind === 'refund'
        ? [
            {
              id: `${overrides.id}_l1`,
              entryId: overrides.id,
              accountId: accId,
              accountName: accName,
              accountKind: accKind,
              deltaCents: accKind === 'asset' ? overrides.amountCents : -overrides.amountCents,
            },
            {
              id: `${overrides.id}_l2`,
              entryId: overrides.id,
              accountId: 'exp-pending',
              accountName: '待分類',
              accountKind: 'expense',
              deltaCents: -overrides.amountCents,
            },
          ]
        : overrides.txKind === 'income'
          ? [
              {
                id: `${overrides.id}_l1`,
                entryId: overrides.id,
                accountId: accId,
                accountName: accName,
                accountKind: accKind,
                deltaCents: overrides.amountCents,
              },
              {
                id: `${overrides.id}_l2`,
                entryId: overrides.id,
                accountId: 'inc-other',
                accountName: '其他收入',
                accountKind: 'income',
                deltaCents: overrides.amountCents,
              },
            ]
          : [
              {
                id: `${overrides.id}_l1`,
                entryId: overrides.id,
                accountId: accId,
                accountName: accName,
                accountKind: accKind,
                deltaCents: overrides.amountCents,
              },
              {
                id: `${overrides.id}_l2`,
                entryId: overrides.id,
                accountId: 'bank-other',
                accountName: '其他銀行',
                accountKind: 'asset',
                deltaCents: -overrides.amountCents,
              },
            ];

  return {
    id: overrides.id,
    txKind: overrides.txKind,
    merchantName: overrides.merchantName,
    amountCents: overrides.amountCents,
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
    occurredAt: overrides.occurredAt,
    createdAt: overrides.occurredAt,
    tags: [],
    lines: overrides.lines ?? defaultLines,
  };
}

describe('v9.18 Refund-and-Repay duplicate exclusion, generic transfer guard & persistent dismiss', () => {
  beforeEach(() => {
    const clear = (duplicateEntries as Record<string, unknown>).clearDismissedDuplicateGroups;
    if (typeof clear === 'function') {
      clear('ledger-test-a');
      clear('ledger-test-b');
    }
  });

  it('auto-excludes two same-amount expenses when offset by a matching refund within 7 days', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'e1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
      makeEntry({
        id: 'r1',
        txKind: 'refund',
        merchantName: '退款退回',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
      makeEntry({
        id: 'e2',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
    ];

    expect(findSamePaymentDuplicateGroups(entries)).toHaveLength(0);
  });

  it('auto-excludes two same-amount expenses when offset by a matching income on the same account', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'e1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
      makeEntry({
        id: 'inc1',
        txKind: 'income',
        merchantName: '退回款項',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
      makeEntry({
        id: 'e2',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
    ];

    expect(findSamePaymentDuplicateGroups(entries)).toHaveLength(0);
  });

  it('auto-excludes two same-amount expenses when offset by an inbound transfer crediting the same account within +3 days', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'e1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
      makeEntry({
        id: 'tr1',
        txKind: 'transfer',
        merchantName: '退款入帳',
        amountCents: 633787,
        occurredAt: '2026-11-16T10:00:00+08:00',
        accountId: 'bank-boc',
        accountKind: 'asset',
      }),
      makeEntry({
        id: 'e2',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
    ];

    expect(findSamePaymentDuplicateGroups(entries)).toHaveLength(0);
  });

  it('still flags a genuine extra duplicate when 3 identical expenses only have 1 refund (3 - 1 = 2)', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'e1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
      makeEntry({
        id: 'e2',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
      makeEntry({
        id: 'e3',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
      makeEntry({
        id: 'r1',
        txKind: 'refund',
        merchantName: '退款退回',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
      }),
    ];

    const groups = findSamePaymentDuplicateGroups(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries).toHaveLength(3);
  });

  it('does NOT let an unrelated income on a DIFFERENT account suppress a real double expense', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'e1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
      makeEntry({
        id: 'e2',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-boc',
      }),
      makeEntry({
        id: 'inc-other',
        txKind: 'income',
        merchantName: '其他入帳',
        amountCents: 633787,
        occurredAt: '2026-11-14T12:00:00+08:00',
        accountId: 'bank-hsbc',
      }),
    ];

    expect(findSamePaymentDuplicateGroups(entries)).toHaveLength(1);
  });

  it('does NOT cross-day flag generic transfer/placeholder labels 24-48h apart', () => {
    const genericLabels = ['轉賬交易', '轉帳交易', 'FPS 轉數快', '銀行轉賬', '一般消費', '現金提款'];
    for (const label of genericLabels) {
      const entries: JournalEntryDto[] = [
        makeEntry({
          id: `g1-${label}`,
          txKind: 'expense',
          merchantName: label,
          amountCents: 50000,
          occurredAt: '2026-11-10T12:00:00+08:00',
        }),
        makeEntry({
          id: `g2-${label}`,
          txKind: 'expense',
          merchantName: label,
          amountCents: 50000,
          occurredAt: '2026-11-11T12:00:00+08:00',
        }),
      ];
      expect(findSamePaymentDuplicateGroups(entries)).toHaveLength(0);
    }

    const draftExisting = [
      makeEntry({
        id: 'd1',
        txKind: 'expense',
        merchantName: '轉賬交易',
        amountCents: 50000,
        occurredAt: '2026-11-10T12:00:00+08:00',
      }),
    ];
    expect(
      findPotentialDuplicateForDraft(draftExisting, {
        txKind: 'expense',
        amountCents: 50000,
        accountId: 'bank-hsbc',
        occurredAtIso: '2026-11-11T12:00:00+08:00',
        merchantName: '轉賬交易',
      }),
    ).toBeNull();
  });

  it('still flags specific real merchants 24h apart with the same amount (T+3 protection)', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'm1',
        txKind: 'expense',
        merchantName: '棋哥燒鵝',
        amountCents: 9470,
        occurredAt: '2026-11-10T12:00:00+08:00',
      }),
      makeEntry({
        id: 'm2',
        txKind: 'expense',
        merchantName: '棋哥燒鵝',
        amountCents: 9470,
        occurredAt: '2026-11-11T12:00:00+08:00',
      }),
    ];
    expect(findSamePaymentDuplicateGroups(entries)).toHaveLength(1);
  });

  it('persists ledger-scoped dismissed duplicate groups and re-flags if a 3rd entry is added', () => {
    const dismissOne = (duplicateEntries as Record<string, unknown>).dismissDuplicateGroup as (
      entryIds: string[],
      ledgerId?: string,
    ) => string;
    const dismissMany = (duplicateEntries as Record<string, unknown>).dismissDuplicateGroups as (
      groups: Array<{ entries: JournalEntryDto[] }>,
      ledgerId?: string,
    ) => number;
    const onChanged = (duplicateEntries as Record<string, unknown>)
      .onDismissedDuplicateGroupsChanged as (cb: () => void) => () => void;

    expect(typeof dismissOne).toBe('function');
    expect(typeof dismissMany).toBe('function');
    expect(typeof onChanged).toBe('function');

    const listener = vi.fn();
    const unsub = onChanged(listener);

    const e1 = makeEntry({
      id: 'd-e1',
      txKind: 'expense',
      merchantName: '轉賬交易',
      amountCents: 633787,
      occurredAt: '2026-11-14T12:00:00+08:00',
    });
    const e2 = makeEntry({
      id: 'd-e2',
      txKind: 'expense',
      merchantName: '轉賬交易',
      amountCents: 633787,
      occurredAt: '2026-11-14T12:00:00+08:00',
    });

    const initial = findSamePaymentDuplicateGroups([e1, e2], { ledgerId: 'ledger-test-a' } as never);
    expect(initial).toHaveLength(1);

    dismissOne(['d-e2', 'd-e1'], 'ledger-test-a');
    expect(listener).toHaveBeenCalledTimes(1);

    // Dismissed in ledger-test-a
    expect(
      findSamePaymentDuplicateGroups([e1, e2], { ledgerId: 'ledger-test-a' } as never),
    ).toHaveLength(0);
    // Still returned when includeDismissed is true
    expect(
      findSamePaymentDuplicateGroups([e1, e2], {
        ledgerId: 'ledger-test-a',
        includeDismissed: true,
      } as never),
    ).toHaveLength(1);
    // Other ledger unaffected
    expect(
      findSamePaymentDuplicateGroups([e1, e2], { ledgerId: 'ledger-test-b' } as never),
    ).toHaveLength(1);

    // Adding a 3rd entry changes the fingerprint so it re-flags
    const e3 = makeEntry({
      id: 'd-e3',
      txKind: 'expense',
      merchantName: '轉賬交易',
      amountCents: 633787,
      occurredAt: '2026-11-14T12:00:00+08:00',
    });
    expect(
      findSamePaymentDuplicateGroups([e1, e2, e3], { ledgerId: 'ledger-test-a' } as never),
    ).toHaveLength(1);

    // Batch dismiss multiple groups
    const batchGroups = [
      { entries: [e1, e2, e3] },
    ];
    expect(dismissMany(batchGroups, 'ledger-test-a')).toBe(1);
    expect(
      findSamePaymentDuplicateGroups([e1, e2, e3], { ledgerId: 'ledger-test-a' } as never),
    ).toHaveLength(0);
    expect(listener).toHaveBeenCalledTimes(2);

    unsub();
  });

  it('wires "並非重複・全部保留" UI cleanly with privacy masking and Hallmark design guards', () => {
    const webSrc = path.resolve(__dirname, '../src');
    const modalSrc = fs.readFileSync(
      path.join(webSrc, 'components/ledger/DuplicateMergeModal.tsx'),
      'utf8',
    );
    const dashboardSrc = fs.readFileSync(path.join(webSrc, 'pages/DashboardPage.tsx'), 'utf8');
    const ledgerSrc = fs.readFileSync(path.join(webSrc, 'pages/LedgerPage.tsx'), 'utf8');
    const anomalySrc = fs.readFileSync(
      path.join(webSrc, 'components/analytics/SpendingAnomalyCard.tsx'),
      'utf8',
    );

    expect(modalSrc).toContain('dismissDuplicateGroup');
    expect(modalSrc).toContain('並非重複・全部保留');
    expect(modalSrc).toContain('onDismissed');
    expect(modalSrc).toContain('displayHkd(');
    expect(modalSrc).not.toMatch(/emerald-|slate-|transition-all/);

    expect(dashboardSrc).toContain('onDismissedDuplicateGroupsChanged');
    expect(ledgerSrc).toContain('onDismissedDuplicateGroupsChanged');
    expect(anomalySrc).toContain('onDismissedDuplicateGroupsChanged');
  });
});
