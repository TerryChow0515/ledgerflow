import { beforeEach, describe, expect, it } from 'vitest';
import { getHkBillingCycleByOffset } from '@ledgerflow/shared';
import {
  computeLocalAnalytics,
  fetchLocalLedger,
} from '../src/lib/local-engine/vault-analytics';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  DEFAULT_PAYDAY,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

const FIXED_NOW = new Date('2026-12-20T04:00:00Z');
// Default starter envelopes: 4500 + 1200 + 1500 + 1500 + 500 + 500 = HK$9,700
const DEFAULT_ENVELOPE_TOTAL_CENTS = 970_000;

describe('v11.13 Stage 2 analytics drill-down & daily spend bars', () => {
  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(FIXED_NOW), {
      silentSync: true,
      bumpRevision: false,
    });
  });

  it('builds complete dailySpendSeries with net refunds and latest-first day entries', async () => {
    const led = await fetchLocalLedger();
    const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '早餐',
      amountCents: 4500,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-10T01:00:00Z', // 09:00 HKT
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '晚餐',
      amountCents: 20_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-10T11:00:00Z', // 19:00 HKT
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'refund',
      merchantName: 'AA 退款',
      amountCents: 8000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-10T13:00:00Z', // 21:00 HKT
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '排除預算項',
      amountCents: 50_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-11T05:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: true,
      isRecurring: false,
    });

    const cycle = getHkBillingCycleByOffset(DEFAULT_PAYDAY, 0, FIXED_NOW);
    const analytics = await computeLocalAnalytics(0, FIXED_NOW);
    const series = analytics.dailySpendSeries ?? [];

    expect(series.length).toBe(cycle.cycleDates.length);
    expect(series.map((d) => d.dateKey)).toEqual(cycle.cycleDates);

    const dec10 = series.find((d) => d.dateKey === '2026-12-10')!;
    expect(dec10.spentCents).toBe(16_500); // 45 + 200 - 80
    expect(dec10.txCount).toBe(2);
    expect(dec10.entries?.map((e) => e.merchantName)).toEqual(['AA 退款', '晚餐', '早餐']);

    const dec11 = series.find((d) => d.dateKey === '2026-12-11')!;
    expect(dec11.spentCents).toBe(0);
    expect(dec11.txCount).toBe(0);
  });

  it('computes dailyBudgetGuideCents from cycle budget and returns 0 when no envelopes exist', async () => {
    const cycle = getHkBillingCycleByOffset(DEFAULT_PAYDAY, 0, FIXED_NOW);
    const analytics = await computeLocalAnalytics(0, FIXED_NOW);
    expect(analytics.dailyBudgetGuideCents).toBe(
      Math.trunc(DEFAULT_ENVELOPE_TOTAL_CENTS / cycle.totalDaysInCycle),
    );

    resetVaultCacheForTesting();
    await saveVault(createStarterVault(FIXED_NOW, { blank: true }), {
      silentSync: true,
      bumpRevision: false,
    });
    const blankAnalytics = await computeLocalAnalytics(0, FIXED_NOW);
    expect(blankAnalytics.dailyBudgetGuideCents).toBe(0);
  });

  it('groups budgeted categoryEntries sorted latest-first and excludes excludeFromBudget items', async () => {
    const led = await fetchLocalLedger();
    const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;
    const transport = led.expenseAccounts.find((a) => a.name === '交通')!;

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '舊午餐',
      amountCents: 6000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-09T04:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '新晚餐',
      amountCents: 18_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-15T12:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '港鐵',
      amountCents: 1400,
      accountId: bank.id,
      expenseAccountId: transport.id,
      occurredAt: '2026-12-16T02:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '公司報銷飯局',
      amountCents: 88_000,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-17T12:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: true,
      isRecurring: false,
    });

    const analytics = await computeLocalAnalytics(0, FIXED_NOW);
    expect(analytics.categoryEntries?.[food.id]?.map((e) => e.merchantName)).toEqual([
      '新晚餐',
      '舊午餐',
    ]);
    expect(analytics.categoryEntries?.[transport.id]?.map((e) => e.merchantName)).toEqual(['港鐵']);
  });

  it('isolates dailySpendSeries and categoryEntries per cycleOffset', async () => {
    const led = await fetchLocalLedger();
    const bank = led.assetAccounts.find((a) => a.name === '銀行戶口')!;
    const food = led.expenseAccounts.find((a) => a.name === '餐飲')!;

    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '上期消費',
      amountCents: 9900,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-11-20T04:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '本期消費',
      amountCents: 12_300,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-12T04:00:00Z',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const prevAnalytics = await computeLocalAnalytics(-1, FIXED_NOW);
    expect(prevAnalytics.categoryEntries?.[food.id]?.map((e) => e.merchantName)).toEqual([
      '上期消費',
    ]);
    expect(
      prevAnalytics.dailySpendSeries?.find((d) => d.dateKey === '2026-11-20')?.spentCents,
    ).toBe(9900);
    expect(prevAnalytics.dailySpendSeries?.some((d) => d.dateKey === '2026-12-12')).toBe(false);
  });
});
