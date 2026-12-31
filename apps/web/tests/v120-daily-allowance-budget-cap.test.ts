import { beforeEach, describe, expect, it } from 'vitest';
import { getHkBillingCycle } from '@ledgerflow/shared';
import { computeLocalDashboardSummary, fetchLocalLedger } from '../src/lib/local-engine/vault-analytics';
import {
  localCreateManualTransaction,
} from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  DEFAULT_PAYDAY,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

const FIXED_NOW = new Date('2026-12-12T04:00:00Z');
const EXPECTED_DAYS = Math.max(1, getHkBillingCycle(DEFAULT_PAYDAY, FIXED_NOW).daysUntilNextPayday);
// Default starter envelopes: 4500 + 1200 + 1500 + 1500 + 500 + 500 = HK$9,700
const DEFAULT_ENVELOPE_TOTAL_CENTS = 970_000;

async function seedBankBalance(balanceCents: number): Promise<void> {
  const ledger = await fetchLocalLedger();
  const bank = ledger.assetAccounts.find((a) => a.name === '銀行戶口')!;
  const rev = ledger.revenueAccounts[0]!;
  await localCreateManualTransaction({
    txKind: 'income',
    merchantName: '初始存款',
    amountCents: balanceCents,
    accountId: bank.id,
    revenueAccountId: rev.id,
    occurredAt: '2026-11-30T12:00:00Z',
    originalCurrency: 'HKD',
    fxRate: 1,
    excludeFromBudget: true,
    isRecurring: false,
  });
}

describe('v11.10 Daily Allowance capped by remaining cycle budget', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(FIXED_NOW), { silentSync: true, bumpRevision: false });
  });

  it('caps dailyAllowanceCents by remaining cycle budget when initialized bank balance is large', async () => {
    await seedBankBalance(15_000_000); // HK$150,000 savings

    const summary = await computeLocalDashboardSummary(FIXED_NOW);
    expect(summary.safeToSpend.safeToSpendCents).toBe(15_000_000);
    expect(summary.safeToSpend.remainingBudgetCents).toBe(DEFAULT_ENVELOPE_TOTAL_CENTS);
    expect(summary.safeToSpend.effectiveSpendableCents).toBe(DEFAULT_ENVELOPE_TOTAL_CENTS);
    expect(summary.safeToSpend.allowanceBasis).toBe('budget');
    expect(summary.safeToSpend.daysUntilNextPayday).toBe(EXPECTED_DAYS);
    expect(summary.safeToSpend.dailyAllowanceCents).toBe(
      Math.trunc(DEFAULT_ENVELOPE_TOTAL_CENTS / EXPECTED_DAYS),
    );
    expect(summary.safeToSpend.dailyAllowanceCents).toBeLessThan(100_000); // not thousands of HKD/day
  });

  it('updates dailyAllowanceCents on budgeted spend and ignores excludeFromBudget spend', async () => {
    await seedBankBalance(15_000_000);
    const ledger = await fetchLocalLedger();
    const bank = ledger.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = ledger.expenseAccounts.find((a) => a.name === '餐飲')!;

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '聚餐',
      amountCents: 170_000, // HK$1,700
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-10T12:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const afterBudgeted = await computeLocalDashboardSummary(FIXED_NOW);
    expect(afterBudgeted.safeToSpend.remainingBudgetCents).toBe(800_000);
    expect(afterBudgeted.safeToSpend.dailyAllowanceCents).toBe(Math.trunc(800_000 / EXPECTED_DAYS));
    expect(afterBudgeted.safeToSpend.allowanceBasis).toBe('budget');

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '大額非日常開支',
      amountCents: 2_000_000, // HK$20,000 excluded from budget
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-11T12:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: true,
      isRecurring: false,
    });

    const afterExcluded = await computeLocalDashboardSummary(FIXED_NOW);
    expect(afterExcluded.safeToSpend.safeToSpendCents).toBe(12_830_000);
    expect(afterExcluded.safeToSpend.remainingBudgetCents).toBe(800_000);
    expect(afterExcluded.safeToSpend.dailyAllowanceCents).toBe(Math.trunc(800_000 / EXPECTED_DAYS));
    expect(afterExcluded.safeToSpend.allowanceBasis).toBe('budget');
  });

  it('goes negative when cycle budget is overspent even if bank savings remain high', async () => {
    await seedBankBalance(15_000_000);
    const ledger = await fetchLocalLedger();
    const bank = ledger.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = ledger.expenseAccounts.find((a) => a.name === '餐飲')!;

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '超支消費',
      amountCents: 1_070_000, // HK$10,700 (> HK$9,700 budget)
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-10T12:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const summary = await computeLocalDashboardSummary(FIXED_NOW);
    expect(summary.safeToSpend.remainingBudgetCents).toBe(-100_000);
    expect(summary.safeToSpend.allowanceBasis).toBe('budget');
    expect(summary.safeToSpend.effectiveSpendableCents).toBe(-100_000);
    expect(summary.safeToSpend.dailyAllowanceCents).toBe(Math.trunc(-100_000 / EXPECTED_DAYS));
    expect(summary.safeToSpend.dailyAllowanceCents).toBeLessThan(0);
  });

  it('falls back to cash_limit when liquid cash is lower than remaining cycle budget', async () => {
    await seedBankBalance(200_000); // HK$2,000 (< HK$9,700 budget)

    const summary = await computeLocalDashboardSummary(FIXED_NOW);
    expect(summary.safeToSpend.remainingBudgetCents).toBe(DEFAULT_ENVELOPE_TOTAL_CENTS);
    expect(summary.safeToSpend.safeToSpendCents).toBe(200_000);
    expect(summary.safeToSpend.allowanceBasis).toBe('cash_limit');
    expect(summary.safeToSpend.effectiveSpendableCents).toBe(200_000);
    expect(summary.safeToSpend.dailyAllowanceCents).toBe(Math.trunc(200_000 / EXPECTED_DAYS));
  });

  it('uses cash_only basis when no cycle budget envelopes are configured', async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(FIXED_NOW, { blank: true }), {
      silentSync: true,
      bumpRevision: false,
    });
    await seedBankBalance(5_000_000); // HK$50,000

    const summary = await computeLocalDashboardSummary(FIXED_NOW);
    expect(summary.safeToSpend.remainingBudgetCents).toBeNull();
    expect(summary.safeToSpend.allowanceBasis).toBe('cash_only');
    expect(summary.safeToSpend.effectiveSpendableCents).toBe(5_000_000);
    expect(summary.safeToSpend.dailyAllowanceCents).toBe(Math.trunc(5_000_000 / EXPECTED_DAYS));
  });
});
