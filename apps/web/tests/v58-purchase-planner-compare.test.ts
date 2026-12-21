import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  recomputeReservedFundFromSinkingFunds,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import {
  comparePurchaseOptions,
  computePurchaseAffordabilityPlan,
} from '../src/lib/purchase-planner';

describe('v5.8 Purchase Planner Linked Sinking Fund & Multi-Option Comparison', () => {
  const fixedNow = new Date('2026-12-21T04:00:00Z');

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  async function seedCashflowWithFund() {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.kind === 'asset' && a.name === '銀行戶口')!;
    const rev = v0.accounts.find((a) => a.kind === 'revenue')!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

    // 3m income 20k/m, expense 10k/m -> 3m net savings = 30k, 3m emergency buffer = 30k
    // Plus 12k initial deposit -> total liquid = 42k
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '初始存款',
      amountCents: 1_200_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      occurredAt: '2026-08-15T10:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    for (const dateStr of ['2026-10-15', '2026-11-15', '2026-12-15']) {
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '出糧',
        amountCents: 2_000_000,
        accountId: bank.id,
        revenueAccountId: rev.id,
        occurredAt: `${dateStr}T10:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '餐飲',
        amountCents: 1_000_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: `${dateStr}T13:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }

    // Reserve HK$8,000 in a dedicated "電腦儲蓄罐" -> freeLiquid = 42k - 8k = 34k
    // Spendable above 30k buffer = 4k without fund, 12k WITH fund!
    const v1 = await loadVault();
    v1.sinkingFunds = [
      {
        id: 'fund-macbook',
        name: '電腦儲蓄罐',
        icon: '💻',
        color: '#007AFF',
        targetAmountCents: 1_200_000,
        currentAmountCents: 800_000,
        targetDate: '2027-03-01',
        isActive: true,
        sortOrder: 0,
        createdAt: '2026-09-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];
    recomputeReservedFundFromSinkingFunds(v1);
    await saveVault(v1, { silentSync: true, bumpRevision: false });
  }

  it('credits linked sinking fund balance without double-deducting free liquid cash', async () => {
    await seedCashflowWithFund();
    const vault = await loadVault();

    // Buying a HK$10,000 laptop WITHOUT linking the HK$8,000 fund -> save_first (spendable 4k < 10k)
    const withoutFund = computePurchaseAffordabilityPlan(vault, {
      itemName: 'MacBook Air',
      targetPriceCents: 1_000_000,
      emergencyBufferMonths: 3,
      now: fixedNow,
    });
    expect(withoutFund.verdict).toBe('save_first');
    expect(withoutFund.snapshot.dedicatedFundCents).toBe(0);
    expect(withoutFund.linkedFund).toBeNull();

    // Buying the same HK$10,000 laptop WITH the HK$8,000 linked fund -> comfortable (spendable 4k + 8k = 12k >= 10k)
    const withFund = computePurchaseAffordabilityPlan(vault, {
      itemName: 'MacBook Air',
      targetPriceCents: 1_000_000,
      emergencyBufferMonths: 3,
      linkedSinkingFundId: 'fund-macbook',
      now: fixedNow,
    });
    expect(withFund.verdict).toBe('comfortable');
    expect(withFund.snapshot.dedicatedFundCents).toBe(800_000);
    expect(withFund.linkedFund?.name).toBe('電腦儲蓄罐');
    expect(withFund.savingsPlan.gapCents).toBe(0);
    // Out-of-pocket from freeLiquid (34k) is only 2k -> remaining liquid 32k -> 3.2 months emergency buffer!
    expect(withFund.snapshot.postLumpSumEmergencyMonths).toBe(3.2);
  });

  it('compares multiple candidate models side-by-side and flags the best-fit option', async () => {
    await seedCashflowWithFund();
    const vault = await loadVault();

    // With fund linked, spendable = 12k -> 7,999 & 10,999 are comfortable; 18,999 is save_first
    const rows = comparePurchaseOptions(
      vault,
      [
        { id: 'a', label: '入門 Air', priceCents: 799_900 },
        { id: 'b', label: '中階 16GB', priceCents: 1_099_900 },
        { id: 'c', label: '旗艦 Pro', priceCents: 1_899_900 },
      ],
      {
        emergencyBufferMonths: 3,
        installmentMonths: 12,
        linkedSinkingFundId: 'fund-macbook',
        now: fixedNow,
      },
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]?.verdict).toBe('comfortable');
    expect(rows[1]?.verdict).toBe('comfortable');
    expect(rows[2]?.verdict).toBe('save_first');
    // Highest-spec comfortable model ('中階 16GB') is flagged as best fit
    expect(rows[0]?.isBestFit).toBe(false);
    expect(rows[1]?.isBestFit).toBe(true);
    expect(rows[2]?.isBestFit).toBe(false);
  });
});
