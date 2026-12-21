import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  inspectVaultIntegritySync,
  repairVaultHealth,
} from '../src/lib/vault-health';

describe('v5.7 Vault Health Diagnostic & 1-Tap Auto-Repair', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('detects duplicate groups, stale completed installments, orphan dedupeKeys, and reserved fund drift', async () => {
    const v0 = await loadVault();
    const card = v0.accounts.find((a) => a.kind === 'liability')!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

    // Seed cross-merchant same-payment duplicate (Keeta + restaurant, same card, same amount, same day)
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '棋哥燒鵝',
      amountCents: 9_470,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-21T13:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Keeta',
      amountCents: 9_470,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-21T13:20:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const v1 = await loadVault();
    // Inject stale completed installment + orphan dedupeKey + reserved fund drift
    v1.installmentPlans = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'iPhone 12 期分期',
        totalAmountCents: 1_200_000,
        totalInstallments: 12,
        paidInstallments: 12,
        billingDay: 15,
        accountId: card.id,
        expenseAccountId: food.id,
        startDate: '2025-12-15',
        lastPostedCycle: '2026-11',
        isActive: true,
        note: null,
        createdAt: '2025-12-15T00:00:00Z',
        updatedAt: '2026-11-15T00:00:00Z',
      },
    ];
    v1.dedupeKeys = {
      'csv:deleted-row-1': 'non-existent-entry-id',
      'csv:live-row': v1.entries[0]!.id,
    };
    v1.sinkingFunds = [
      {
        id: 'sf-1',
        name: '交稅儲備',
        icon: '🏛️',
        color: '#007AFF',
        targetAmountCents: 1_000_000,
        currentAmountCents: 500_000,
        targetDate: null,
        isActive: true,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    v1.budgetSettings.reservedFundCents = 100_000; // Drifted by 400_000
    await saveVault(v1, { silentSync: true, bumpRevision: false });

    const beforeReport = inspectVaultIntegritySync(await loadVault());
    expect(beforeReport.status).toBe('attention');
    expect(beforeReport.duplicateGroupsCount).toBe(1);
    expect(beforeReport.staleInstallmentsCount).toBe(1);
    expect(beforeReport.staleDedupeKeysCount).toBe(1);
    expect(beforeReport.reservedFundDriftCents).toBe(400_000);

    // Run 1-tap repair
    const repaired = await repairVaultHealth();
    expect(repaired.closedInstallments).toBe(1);
    expect(repaired.prunedDedupeKeys).toBe(1);
    expect(repaired.report.staleInstallmentsCount).toBe(0);
    expect(repaired.report.staleDedupeKeysCount).toBe(0);
    expect(repaired.report.reservedFundDriftCents).toBe(0);
    expect(repaired.report.balanceDriftAccountsCount).toBe(0);

    const afterVault = await loadVault();
    expect(afterVault.installmentPlans?.[0]?.isActive).toBe(false);
    expect(Object.keys(afterVault.dedupeKeys)).toEqual(['csv:live-row']);
    expect(afterVault.budgetSettings.reservedFundCents).toBe(500_000);
  });
});
