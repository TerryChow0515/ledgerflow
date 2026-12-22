import { describe, expect, it } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import type { LedgerVaultData } from '../src/lib/local-engine/vault-store';
import { suggestFromMerchantHistory } from '../src/lib/merchant-history-suggest';
import {
  applyPwaUpdate,
  dismissPwaUpdateBanner,
  notifyPwaUpdateAvailable,
  subscribePwaUpdate,
} from '../src/lib/pwa-update';
import { computeSevenDayHabitStrip } from '../src/lib/useAnimatedCents';

function makeEntry(overrides: Partial<JournalEntryDto>): JournalEntryDto {
  return {
    id: overrides.id ?? 'e-1',
    txKind: overrides.txKind ?? 'expense',
    status: 'confirmed',
    merchantName: overrides.merchantName ?? 'Pacific Coffee',
    amountCents: overrides.amountCents ?? 4200,
    originalCurrency: 'HKD',
    originalAmountCents: overrides.amountCents ?? 4200,
    fxRate: 1,
    excludeFromBudget: false,
    isSplit: false,
    note: null,
    receiptKey: null,
    tags: [],
    occurredAt: overrides.occurredAt ?? '2026-12-22T02:00:00.000Z',
    lines: overrides.lines ?? [],
  };
}

describe('v7.2 UX polish helpers', () => {
  it('computes 7-day habit strip with logged, no_spend, and pending_today states', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({ id: 'e1', occurredAt: '2026-12-20T04:00:00.000Z' }),
      makeEntry({ id: 'e2', occurredAt: '2026-12-20T09:00:00.000Z' }),
      makeEntry({ id: 'e3', txKind: 'adjustment', occurredAt: '2026-12-22T02:00:00.000Z' }),
    ];
    const strip = computeSevenDayHabitStrip(entries, '2026-12-22');
    expect(strip).toHaveLength(7);
    expect(strip[0]?.dateKey).toBe('2026-12-16');
    expect(strip[0]?.status).toBe('no_spend');
    expect(strip[4]?.dateKey).toBe('2026-12-20');
    expect(strip[4]?.status).toBe('logged');
    expect(strip[4]?.entryCount).toBe(2);
    expect(strip[6]?.dateKey).toBe('2026-12-22');
    expect(strip[6]?.isToday).toBe(true);
    expect(strip[6]?.status).toBe('pending_today');
  });

  it('returns lastAmountCents from merchant history suggestion', () => {
    const cash = { id: 'acc-cash', name: '現金', kind: 'asset', isActive: true };
    const food = { id: 'acc-food', name: '餐飲', kind: 'expense', isActive: true };
    const vault = {
      accounts: [cash, food],
      merchantRules: [],
      entries: [
        makeEntry({
          id: 'old',
          merchantName: 'Starbucks',
          amountCents: 3800,
          occurredAt: '2026-12-18T02:00:00.000Z',
          lines: [
            {
              id: 'l1',
              accountId: food.id,
              accountName: food.name,
              accountKind: 'expense',
              side: 'debit',
              amountCents: 3800,
              deltaCents: 3800,
              note: null,
            },
            {
              id: 'l2',
              accountId: cash.id,
              accountName: cash.name,
              accountKind: 'asset',
              side: 'credit',
              amountCents: 3800,
              deltaCents: -3800,
              note: null,
            },
          ],
        }),
        makeEntry({
          id: 'recent',
          merchantName: 'Starbucks',
          amountCents: 4600,
          occurredAt: '2026-12-21T02:00:00.000Z',
          lines: [
            {
              id: 'l3',
              accountId: food.id,
              accountName: food.name,
              accountKind: 'expense',
              side: 'debit',
              amountCents: 4600,
              deltaCents: 4600,
              note: null,
            },
            {
              id: 'l4',
              accountId: cash.id,
              accountName: cash.name,
              accountKind: 'asset',
              side: 'credit',
              amountCents: 4600,
              deltaCents: -4600,
              note: null,
            },
          ],
        }),
      ],
    } as unknown as LedgerVaultData;

    const suggestion = suggestFromMerchantHistory('starbucks', vault, 'expense');
    expect(suggestion).not.toBeNull();
    expect(suggestion?.lastAmountCents).toBe(4600);
    expect(suggestion?.accountId).toBe(cash.id);
    expect(suggestion?.expenseAccountId).toBe(food.id);
  });

  it('notifies, dismisses, and applies PWA updates cleanly', async () => {
    const states: boolean[] = [];
    const unsub = subscribePwaUpdate((ready) => states.push(ready));
    let called = 0;

    notifyPwaUpdateAvailable(async () => {
      called += 1;
    });
    expect(states[states.length - 1]).toBe(true);

    dismissPwaUpdateBanner();
    expect(states[states.length - 1]).toBe(false);

    notifyPwaUpdateAvailable(async () => {
      called += 1;
    });
    await applyPwaUpdate();
    expect(called).toBe(1);
    expect(states[states.length - 1]).toBe(false);
    unsub();
  });
});
