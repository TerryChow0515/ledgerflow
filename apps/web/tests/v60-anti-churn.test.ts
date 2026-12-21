import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  applyPaydaySplitToVault,
  computePaydaySplitPlan,
  detectGentleCatchUp,
  isOctopusAavsMerchant,
  PAYDAY_SPLIT_PRESETS,
} from '../src/lib/payday-split';

describe('v6.0 Anti-Churn Upgrade (Payday Split, Gentle Catch-Up & Octopus AAVS)', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('computes exact integer-cent payday split and applies deposits + budget atomically', async () => {
    const v0 = await loadVault();
    v0.sinkingFunds = [
      {
        id: 'sf-tax',
        name: '交稅儲備',
        icon: '🏛️',
        color: '#007AFF',
        targetAmountCents: 1_000_000,
        currentAmountCents: 200_000, // gap 800k
        targetDate: null,
        isActive: true,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'sf-trip',
        name: '日本旅行',
        icon: '✈️',
        color: '#34C759',
        targetAmountCents: 500_000,
        currentAmountCents: 300_000, // gap 200k
        targetDate: null,
        isActive: true,
        sortOrder: 1,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    await saveVault(v0, { silentSync: true, bumpRevision: false });

    const preset = PAYDAY_SPLIT_PRESETS[0]!; // 50/30/20
    const plan = computePaydaySplitPlan(2_500_003, preset, v0.sinkingFunds);

    // Exact integer-cent sum invariant
    expect(plan.needsCents + plan.wantsCents + plan.savingsCents).toBe(2_500_003);
    const totalAllocated = plan.fundAllocations.reduce((s, a) => s + a.amountCents, 0);
    expect(totalAllocated).toBe(plan.savingsCents);
    // 80% gap goes to tax, 20% to trip
    expect(plan.fundAllocations[0]?.amountCents).toBeGreaterThan(plan.fundAllocations[1]!.amountCents);

    const res = await applyPaydaySplitToVault(plan, { updateMonthlyBudget: true });
    expect(res.updatedFundCount).toBe(2);
    expect(res.depositedTotalCents).toBe(plan.savingsCents);
    expect(res.updatedBudget).toBe(true);

    const after = await loadVault();
    expect(after.budgetSettings.monthlySavingsGoalCents).toBe(plan.savingsCents);
    expect(after.budgetSettings.reservedFundCents).toBe(500_000 + plan.savingsCents);
    expect(after.sinkingFundEvents.length).toBe(2);
  });

  it('triggers gentle catch-up only when existing user has >= 3 days gap', () => {
    const now = new Date('2026-12-22T04:00:00Z'); // HK 2026-12-22
    expect(detectGentleCatchUp([], now).needed).toBe(false);

    const recent = [{ occurredAt: '2026-12-20T12:00:00+08:00' }] as JournalEntryDto[];
    expect(detectGentleCatchUp(recent, now)).toEqual({
      needed: false,
      daysSinceLastEntry: 2,
      lastDateKey: '2026-12-20',
    });

    const stale = [{ occurredAt: '2026-12-18T12:00:00+08:00' }] as JournalEntryDto[];
    expect(detectGentleCatchUp(stale, now)).toEqual({
      needed: true,
      daysSinceLastEntry: 4,
      lastDateKey: '2026-12-18',
    });
  });

  it('identifies Hong Kong Octopus AAVS lump-sum top-up merchants accurately', () => {
    expect(isOctopusAavsMerchant('OCTOPUS CARDS LTD - AAVS')).toBe(true);
    expect(isOctopusAavsMerchant('八達通自動增值服務')).toBe(true);
    expect(isOctopusAavsMerchant('OCTOPUS AUTO ADD VALUE')).toBe(true);
    expect(isOctopusAavsMerchant('7-ELEVEN HONG KONG')).toBe(false);
  });
});
