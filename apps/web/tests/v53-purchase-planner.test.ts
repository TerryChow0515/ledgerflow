import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { computePurchaseAffordabilityPlan } from '../src/lib/purchase-planner';
import {
  localCreateInstallmentPlan,
  localCreateManualTransaction,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v5.3 Purchase Affordability & Savings Planner', () => {
  const fixedNow = new Date('2026-12-21T04:00:00Z'); // HK 2026-12-21

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  async function seedBalancedCashflow(opts: {
    initialDepositCents: number;
    monthlyIncomeCents: number;
    monthlyFoodCents: number;
  }) {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.kind === 'asset' && a.name === '銀行戶口')!;
    const rev = v0.accounts.find((a) => a.kind === 'revenue')!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

    if (opts.initialDepositCents > 0) {
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '初始存款',
        amountCents: opts.initialDepositCents,
        accountId: bank.id,
        revenueAccountId: rev.id,
        occurredAt: '2026-08-15T12:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }

    for (const dateStr of ['2026-10-15', '2026-11-15', '2026-12-15']) {
      if (opts.monthlyIncomeCents > 0) {
        await localCreateManualTransaction({
          txKind: 'income',
          merchantName: '出糧',
          amountCents: opts.monthlyIncomeCents,
          accountId: bank.id,
          revenueAccountId: rev.id,
          occurredAt: `${dateStr}T10:00:00+08:00`,
          originalCurrency: 'HKD',
          fxRate: 1,
          excludeFromBudget: false,
          isRecurring: false,
        });
      }
      if (opts.monthlyFoodCents > 0) {
        await localCreateManualTransaction({
          txKind: 'expense',
          merchantName: '日常餐飲',
          amountCents: opts.monthlyFoodCents,
          accountId: bank.id,
          expenseAccountId: food.id,
          occurredAt: `${dateStr}T13:00:00+08:00`,
          originalCurrency: 'HKD',
          fxRate: 1,
          excludeFromBudget: false,
          isRecurring: false,
        });
      }
    }
  }

  it('rates a computer as comfortable when cash above 3-month emergency buffer covers the price', async () => {
    // 3m income 20k/m, expense 10k/m => monthly savings 10k, 3m buffer = 30k
    // Initial deposit 30k + 30k net from 3 cycles = 60k free liquid => spendable above buffer = 30k
    await seedBalancedCashflow({
      initialDepositCents: 3_000_000,
      monthlyIncomeCents: 2_000_000,
      monthlyFoodCents: 1_000_000,
    });

    const plan = computePurchaseAffordabilityPlan(await loadVault(), {
      itemName: 'MacBook Air',
      targetPriceCents: 1_000_000, // HK$10,000
      emergencyBufferMonths: 3,
      now: fixedNow,
    });

    expect(plan.verdict).toBe('comfortable');
    expect(plan.snapshot.freeLiquidCents).toBe(6_000_000);
    expect(plan.snapshot.postLumpSumEmergencyMonths).toBe(5);
    expect(plan.savingsPlan.gapCents).toBe(0);
    expect(plan.savingsPlan.monthsToGoal).toBe(0);
  });

  it('rates as save_first and calculates exact months & trim acceleration when cash is near buffer', async () => {
    // 3m income 20k/m, expense 10k/m => monthly savings 10k, allocatable (60%) = 6k/m
    // Free liquid = 30k (exact 3m buffer) => spendable above buffer = 0
    await seedBalancedCashflow({
      initialDepositCents: 0,
      monthlyIncomeCents: 2_000_000,
      monthlyFoodCents: 1_000_000,
    });

    const plan = computePurchaseAffordabilityPlan(await loadVault(), {
      itemName: '電腦',
      targetPriceCents: 1_200_000, // HK$12,000
      emergencyBufferMonths: 3,
      now: fixedNow,
    });

    expect(plan.verdict).toBe('save_first');
    expect(plan.savingsPlan.gapCents).toBe(1_200_000);
    expect(plan.savingsPlan.recommendedMonthlySaveCents).toBe(600_000); // HK$6,000/m
    expect(plan.savingsPlan.monthsToGoal).toBe(2);
    expect(plan.savingsPlan.estimatedTargetDateKey).toBe('2027-02-21');
    expect(plan.trimSuggestion?.categoryName).toBe('餐飲');
    expect(plan.trimSuggestion?.trim15PctMonthlyCents).toBe(150_000); // HK$1,500/m
  });

  it('rates as stretch when savings are zero/negative and still returns safe price bands when price is null', async () => {
    await seedBalancedCashflow({
      initialDepositCents: 0,
      monthlyIncomeCents: 0,
      monthlyFoodCents: 500_000,
    });

    const unpriced = computePurchaseAffordabilityPlan(await loadVault(), {
      itemName: '電腦',
      targetPriceCents: null,
      now: fixedNow,
    });
    expect(unpriced.verdict).toBe('stretch');
    expect(unpriced.priceBands.instantSafeMaxCents).toBe(0);
    expect(unpriced.savingsPlan.monthsToGoal).toBeNull();
  });

  it('accounts for existing credit card installment commitments in installment pressure calculation', async () => {
    await seedBalancedCashflow({
      initialDepositCents: 1_000_000,
      monthlyIncomeCents: 2_000_000,
      monthlyFoodCents: 1_000_000,
    });
    const v0 = await loadVault();
    const card = v0.accounts.find((a) => a.kind === 'liability')!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;
    await localCreateInstallmentPlan({
      title: '舊 iPhone 分期',
      accountId: card.id,
      expenseAccountId: food.id,
      totalAmountCents: 1_200_000, // HK$12,000 / 12 = HK$1,000/m
      totalInstallments: 12,
      billingDay: 15,
      startDateKey: '2026-10-01',
    });

    const plan = computePurchaseAffordabilityPlan(await loadVault(), {
      itemName: '電腦',
      targetPriceCents: 1_200_000, // HK$1,000/m over 12 months
      installmentMonths: 12,
      now: fixedNow,
    });

    expect(plan.snapshot.existingMonthlyInstallmentCents).toBe(100_000);
    expect(plan.installmentPlan.monthlyPaymentCents).toBe(100_000);
    expect(plan.installmentPlan.totalMonthlyInstallmentAfterCents).toBe(200_000); // HK$2,000/m
    expect(plan.installmentPlan.shareOfMonthlySavingsPct).toBe(20); // 2,000 / 10,000 = 20%
    expect(plan.installmentPlan.isSafeInstallment).toBe(true);
  });
});
