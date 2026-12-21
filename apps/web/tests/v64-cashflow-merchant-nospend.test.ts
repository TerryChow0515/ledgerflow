import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import {
  computeMerchantInsight,
  computeNoSpendStats,
  computeUpcomingBillGuard,
} from '../src/lib/cashflow-guard';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { askOfflineLocalAssistant } from '../src/lib/offline-assistant';

describe('v6.4 Cashflow 14-Day Guard, Merchant Insight & No-Spend Pulse', () => {
  const fixedNow = new Date('2026-12-22T04:00:00Z'); // HK 2026-12-22

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  it('detects 14-day autopay shortfall across credit card due date and recurring bills', async () => {
    const v0 = await loadVault();
    const bank = v0.accounts.find((a) => a.kind === 'asset' && a.name === '銀行戶口')!;
    const card = v0.accounts.find((a) => a.kind === 'liability')!;
    const rev = v0.accounts.find((a) => a.kind === 'revenue')!;
    const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

    // Bank liquid cash = HK$3,000
    await localCreateManualTransaction({
      txKind: 'income',
      merchantName: '存款',
      amountCents: 300_000,
      accountId: bank.id,
      revenueAccountId: rev.id,
      occurredAt: '2026-12-10T10:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });
    // Card debt = HK$4,500 due on day 28 (6 days away)
    await localCreateManualTransaction({
      txKind: 'expense',
      merchantName: '大額購物',
      amountCents: 450_000,
      accountId: card.id,
      expenseAccountId: food.id,
      occurredAt: '2026-12-15T12:00:00+08:00',
      originalCurrency: 'HKD',
      fxRate: 1,
      excludeFromBudget: false,
      isRecurring: false,
    });

    const v1 = await loadVault();
    const cardRef = v1.accounts.find((a) => a.id === card.id)!;
    cardRef.paymentDueDay = 28;
    v1.recurringRules = [
      {
        id: 'rr-gym',
        title: 'Gym 月費',
        merchantPattern: 'Gym',
        amountCents: 50_000, // HK$500 due on day 25 (3 days away)
        dayOfMonth: 25,
        expenseAccountId: food.id,
        expenseAccountName: food.name,
        accountId: bank.id,
        accountName: bank.name,
        isActive: true,
        isPaidThisMonth: false,
        lastAmountCents: 50_000,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ];
    await saveVault(v1, { silentSync: true, bumpRevision: false });

    const guard = computeUpcomingBillGuard(await loadVault(), {
      horizonDays: 14,
      now: fixedNow,
    });

    expect(guard.liquidBalanceCents).toBe(300_000);
    expect(guard.upcomingTotalCents).toBe(500_000); // 450k + 50k
    expect(guard.shortfallCents).toBe(200_000); // HK$2,000 shortfall
    expect(guard.isSafe).toBe(false);
    expect(guard.items).toHaveLength(2);
    expect(guard.items[0]?.title).toBe('Gym 月費');

    // Offline Cantonese assistant routes autopay/overdraft query cleanly
    const reply = await askOfflineLocalAssistant('未來兩星期夠唔夠錢扣帳？會唔會彈票？');
    expect(reply.intent).toBe('qa_answer');
    expect(reply.answer).toContain('未來 14 日');
  });

  it('computes merchant deep-dive stats (visits, average ticket, last 30d total)', () => {
    const entries = [
      {
        txKind: 'expense',
        excludeFromBudget: false,
        amountCents: 9_000,
        occurredAt: '2026-12-20T12:00:00+08:00',
      },
      {
        txKind: 'expense',
        excludeFromBudget: false,
        amountCents: 11_000,
        occurredAt: '2026-12-10T12:00:00+08:00',
      },
      {
        txKind: 'expense',
        excludeFromBudget: false,
        amountCents: 10_000,
        occurredAt: '2026-10-05T12:00:00+08:00', // > 30 days ago
      },
    ] as JournalEntryDto[];

    const insight = computeMerchantInsight(entries, 'Keeta', fixedNow);
    expect(insight).not.toBeNull();
    expect(insight?.visitCount).toBe(3);
    expect(insight?.totalSpentCents).toBe(30_000);
    expect(insight?.avgTicketCents).toBe(10_000);
    expect(insight?.last30DaysCount).toBe(2);
    expect(insight?.last30DaysSpentCents).toBe(20_000);

    // Query too short or <2 entries returns null
    expect(computeMerchantInsight(entries.slice(0, 1), 'Keeta', fixedNow)).toBeNull();
    expect(computeMerchantInsight(entries, 'K', fixedNow)).toBeNull();
  });

  it('computes No-Spend Days positive pulse and last-7-day spending cleanly', () => {
    const trend = [
      { date: '2026-12-16', expenseCents: 0 },
      { date: '2026-12-17', expenseCents: 12_000 },
      { date: '2026-12-18', expenseCents: 0 },
      { date: '2026-12-19', expenseCents: 8_000 },
      { date: '2026-12-20', expenseCents: 0 },
      { date: '2026-12-21', expenseCents: 15_000 },
      { date: '2026-12-22', expenseCents: 0 },
      { date: '2026-12-23', expenseCents: 0 }, // future day -> ignored
    ];

    const pulse = computeNoSpendStats(trend, fixedNow);
    expect(pulse.elapsedDays).toBe(7);
    expect(pulse.noSpendDaysCount).toBe(4);
    expect(pulse.noSpendRatePct).toBe(57);
    expect(pulse.last7DaysSpentCents).toBe(35_000);
    expect(pulse.cycleDailyAvgCents).toBe(5_000);
    expect(pulse.positiveBadge).toContain('4 個零消費日');
  });
});
