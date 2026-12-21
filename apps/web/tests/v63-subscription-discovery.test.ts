import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { askOfflineLocalAssistant } from '../src/lib/offline-assistant';
import { detectUndiscoveredSubscriptions } from '../src/lib/subscription-radar';

describe('v6.3 Auto-Discover Undiscovered Subscriptions & Offline Subscription Query', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('detects untracked monthly subscriptions, ignores already tracked rules and frequent dining', async () => {
    const v0 = await loadVault();
    const card = v0.accounts.find((a) => a.kind === 'liability')!;
    const subCat = v0.accounts.find((a) => a.kind === 'expense' && a.name.includes('訂閱')) ??
      v0.accounts.find((a) => a.kind === 'expense')!;
    const foodCat = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

    // 1. Untracked Netflix ($78) across 3 months -> SHOULD be discovered
    for (const date of ['2026-10-15', '2026-11-15', '2026-12-15']) {
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: 'Netflix',
        amountCents: 7_800,
        accountId: card.id,
        expenseAccountId: subCat.id,
        occurredAt: `${date}T10:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }

    // 2. Already tracked iCloud ($23) across 2 months -> SHOULD be skipped
    for (const date of ['2026-11-05', '2026-12-05']) {
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: 'iCloud+',
        amountCents: 2_300,
        accountId: card.id,
        expenseAccountId: subCat.id,
        occurredAt: `${date}T10:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }

    // 3. Frequent varied dining (譚仔三哥 4 times in 2 months with varying amounts) -> SHOULD be skipped
    for (const [date, amt] of [
      ['2026-11-02', 5_400],
      ['2026-11-10', 8_200],
      ['2026-12-03', 6_800],
      ['2026-12-12', 9_500],
    ] as const) {
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: amt,
        accountId: card.id,
        expenseAccountId: foodCat.id,
        occurredAt: `${date}T13:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }

    const v1 = await loadVault();
    v1.recurringRules = [
      {
        id: 'rr-icloud',
        title: 'iCloud+',
        merchantPattern: 'iCloud',
        amountCents: 2_300,
        dayOfMonth: 5,
        expenseAccountId: subCat.id,
        expenseAccountName: subCat.name,
        accountId: card.id,
        accountName: card.name,
        isActive: true,
        isPaidThisMonth: true,
        lastAmountCents: 2_300,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-12-05T00:00:00Z',
      },
    ];
    await saveVault(v1, { silentSync: true, bumpRevision: false });

    const vault = await loadVault();
    const discovered = detectUndiscoveredSubscriptions(vault.entries, vault.recurringRules);

    expect(discovered).toHaveLength(1);
    expect(discovered[0]?.merchantName).toBe('Netflix');
    expect(discovered[0]?.estimatedMonthlyCents).toBe(7_800);
    expect(discovered[0]?.annualizedCents).toBe(93_600);
    expect(discovered[0]?.typicalDayOfMonth).toBe(15);
    expect(discovered[0]?.monthsObserved).toBe(3);

    // Offline Cantonese assistant answers subscription query with both tracked & discovered items
    const reply = await askOfflineLocalAssistant('我每個月固定訂閱洗幾多？');
    expect(reply.intent).toBe('qa_answer');
    expect(reply.answer).toContain('固定訂閱與月費雷達');
    expect(reply.answer).toContain('Netflix');
    expect(reply.answer).toContain('HK$78');
  });
});
