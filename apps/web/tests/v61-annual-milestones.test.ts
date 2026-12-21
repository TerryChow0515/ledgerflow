import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeAnnualMilestonesReport,
  formatAnnualSummaryText,
} from '../src/lib/annual-milestones';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';

describe('v6.1 Annual Highlights & Positive Financial Milestones', () => {
  const fixedNow = new Date('2026-12-22T04:00:00Z');

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('computes annual net savings, top merchant, most frugal month, and unlocks positive milestones', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.kind === 'asset' && a.name === '銀行戶口')!;
    const rev = v0.accounts.find((a) => a.kind === 'revenue')!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

    // Seed 2 cycles of income + expenses + repeated merchant ("譚仔三哥")
    for (const m of ['11', '12']) {
      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '出糧',
        amountCents: 2_500_000, // HK$25,000
        accountId: bank.id,
        revenueAccountId: rev.id,
        occurredAt: `2026-${m}-10T10:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }

    // November: 1 meal HK$68 (most frugal month)
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '譚仔三哥',
      amountCents: 6_800,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-11-12T13:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    // December: 2 meals at 譚仔三哥 + 1 meal at Starbucks -> 譚仔三哥 wins with 3 visits
    for (const day of ['11', '12']) {
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '譚仔三哥',
        amountCents: 6_800,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: `2026-12-${day}T13:00:00+08:00`,
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
    }
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: 'Starbucks',
      amountCents: 4_500,
      accountId: bank.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-15T15:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const v1 = await loadVault();
    v1.sinkingFunds = [
      {
        id: 'sf-1',
        name: '交稅儲備',
        icon: '🏛️',
        color: '#007AFF',
        targetAmountCents: 1_000_000,
        currentAmountCents: 300_000,
        targetDate: null,
        isActive: true,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];
    await saveVault(v1, { silentSync: true, bumpRevision: false });

    const report = computeAnnualMilestonesReport(await loadVault(), { year: 2026, now: fixedNow });

    expect(report.year).toBe(2026);
    expect(report.totalIncomeCents).toBe(5_000_000);
    expect(report.totalExpenseCents).toBe(24_900);
    expect(report.netSavingsCents).toBe(4_975_100);
    expect(report.topMerchant).toEqual({ name: '譚仔三哥', count: 3, totalCents: 20_400 });
    expect(report.mostFrugalMonth).toEqual({ monthLabel: '11月', expenseCents: 6_800 });

    const byId = new Map(report.milestones.map((m) => [m.id, m]));
    expect(byId.get('savings_streak')?.unlocked).toBe(true);
    expect(byId.get('pay_yourself_first')?.unlocked).toBe(true);
    expect(byId.get('card_control')?.unlocked).toBe(true);

    const visibleSummary = formatAnnualSummaryText(report, false);
    expect(visibleSummary).toContain('2026 年度理財成績表');
    expect(visibleSummary).toContain('譚仔三哥');

    const hiddenSummary = formatAnnualSummaryText(report, true);
    expect(hiddenSummary).toContain('HK$••••');
    expect(hiddenSummary).not.toContain('49,751');
  });
});
