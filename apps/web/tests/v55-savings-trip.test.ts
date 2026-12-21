import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import { localCreateManualTransaction } from '../src/lib/local-engine/vault-core';
import {
  createStarterVault,
  loadVault,
  resetVaultCacheForTesting,
  saveVault,
} from '../src/lib/local-engine/vault-store';
import { computeSavingsRateTrend } from '../src/lib/savings-rate-trend';
import {
  computeTripBudgetProgress,
  loadTripBudgets,
  saveTripBudgets,
  type TripBudgetConfig,
} from '../src/lib/trip-budget';

describe('v5.5 Savings Rate Trend & Trip Multi-Currency Budget', () => {
  const fixedNow = new Date('2026-12-21T04:00:00Z'); // HK 2026-12-21

  beforeEach(async () => {
    resetVaultCacheForTesting();
    await saveVault(createStarterVault(), { silentSync: true, bumpRevision: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('computeSavingsRateTrend', () => {
    it('computes 6-cycle savings rates, average, positive streak, and best cycle', async () => {
      const v0 = await loadVault();
      const bank = v0.accounts.find((a) => a.kind === 'asset' && a.name === '銀行戶口')!;
      const rev = v0.accounts.find((a) => a.kind === 'revenue')!;
      const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

      // Payday default is 1st of month -> 6 cycles: 2026-07 .. 2026-12
      const fixtures = [
        { date: '2026-10-15', income: 2_000_000, expense: 1_400_000 }, // 30%
        { date: '2026-11-15', income: 2_000_000, expense: 1_000_000 }, // 50% (best)
        { date: '2026-12-15', income: 2_000_000, expense: 1_200_000 }, // 40%
      ];

      for (const f of fixtures) {
        await localCreateManualTransaction({
          txKind: 'income',
          merchantName: '出糧',
          amountCents: f.income,
          accountId: bank.id,
          revenueAccountId: rev.id,
          occurredAt: `${f.date}T10:00:00+08:00`,
          originalCurrency: 'HKD',
          fxRate: 1,
          excludeFromBudget: false,
          isRecurring: false,
        });
        await localCreateManualTransaction({
          txKind: 'expense',
          merchantName: '餐飲',
          amountCents: f.expense,
          accountId: bank.id,
          expenseAccountId: food.id,
          occurredAt: `${f.date}T13:00:00+08:00`,
          originalCurrency: 'HKD',
          fxRate: 1,
          excludeFromBudget: false,
          isRecurring: false,
        });
      }

      // Excluded large expense should NOT impact savings rate
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '代墊同事機票',
        amountCents: 1_500_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-16T13:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: true,
        isRecurring: false,
      });

      const report = computeSavingsRateTrend(await loadVault(), { months: 6, now: fixedNow });

      expect(report.points).toHaveLength(6);
      expect(report.avgSavingsRatePct).toBe(40);
      expect(report.positiveStreakCount).toBe(3);
      expect(report.bestPoint?.savingsRatePct).toBe(50);
      expect(report.gradeTone).toBe('good');
    });

    it('flags negative savings rate as warn grade and breaks positive streak', async () => {
      const v0 = await loadVault();
      const bank = v0.accounts.find((a) => a.kind === 'asset' && a.name === '銀行戶口')!;
      const rev = v0.accounts.find((a) => a.kind === 'revenue')!;
      const food = v0.accounts.find((a) => a.kind === 'expense' && a.name === '餐飲')!;

      await localCreateManualTransaction({
        txKind: 'income',
        merchantName: '出糧',
        amountCents: 1_000_000,
        accountId: bank.id,
        revenueAccountId: rev.id,
        occurredAt: '2026-12-10T10:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });
      await localCreateManualTransaction({
        txKind: 'expense',
        merchantName: '過度消費',
        amountCents: 1_300_000,
        accountId: bank.id,
        expenseAccountId: food.id,
        occurredAt: '2026-12-12T18:00:00+08:00',
        originalCurrency: 'HKD',
        fxRate: 1,
        excludeFromBudget: false,
        isRecurring: false,
      });

      const report = computeSavingsRateTrend(await loadVault(), { months: 6, now: fixedNow });

      expect(report.avgSavingsRatePct).toBe(-30);
      expect(report.positiveStreakCount).toBe(0);
      expect(report.gradeTone).toBe('warn');
      expect(report.gradeLabel).toBe('近期入不敷支');
    });
  });

  describe('computeTripBudgetProgress', () => {
    const japanTrip: TripBudgetConfig = {
      id: 'trip-jp-1',
      name: '日本旅行',
      icon: '🇯🇵',
      tag: '日本旅行',
      currency: 'JPY',
      budgetHkdCents: 1_500_000, // HK$15,000
      startDateKey: '2026-12-20',
      endDateKey: '2026-12-24', // 5 days
      createdAt: '2026-12-01T00:00:00Z',
    };

    function makeEntry(overrides: Partial<JournalEntryDto>): JournalEntryDto {
      return {
        id: overrides.id ?? 'e-1',
        txKind: overrides.txKind ?? 'expense',
        merchantName: overrides.merchantName ?? '測試商戶',
        amountCents: overrides.amountCents ?? 100_000,
        occurredAt: overrides.occurredAt ?? '2026-12-20T12:00:00+08:00',
        createdAt: overrides.createdAt ?? '2026-12-20T12:00:00+08:00',
        originalCurrency: overrides.originalCurrency ?? 'HKD',
        originalAmountCents: overrides.originalAmountCents ?? overrides.amountCents ?? 100_000,
        fxRate: overrides.fxRate ?? 1,
        excludeFromBudget: false,
        isRecurring: false,
        tags: overrides.tags ?? [],
        lines: overrides.lines ?? [
          {
            id: 'l-exp',
            accountId: 'exp-1',
            accountName: '餐飲',
            accountKind: 'expense',
            deltaCents: overrides.amountCents ?? 100_000,
          },
        ],
      };
    }

    it('matches tagged HKD pre-bookings + in-window JPY spend, subtracts refunds, and ignores unrelated entries', () => {
      const entries: JournalEntryDto[] = [
        // 1. Pre-booked HKD flight with #日本旅行 tag (outside date window -> matched by tag)
        makeEntry({
          id: 'flight',
          merchantName: 'HK Express 機票',
          amountCents: 300_000, // HK$3,000
          occurredAt: '2026-11-15T10:00:00+08:00',
          originalCurrency: 'HKD',
          originalAmountCents: 300_000,
          tags: ['日本旅行'],
          lines: [
            { id: 'l1', accountId: 'e-travel', accountName: '旅行', accountKind: 'expense', deltaCents: 300_000 },
          ],
        }),
        // 2. Untagged JPY dinner inside date window -> matched by currency + date window
        makeEntry({
          id: 'ramen',
          merchantName: '一蘭拉麵',
          amountCents: 150_000, // HK$1,500
          occurredAt: '2026-12-20T19:00:00+08:00',
          originalCurrency: 'JPY',
          originalAmountCents: 3_000_000, // ¥30,000
          lines: [
            { id: 'l2', accountId: 'e-food', accountName: '餐飲', accountKind: 'expense', deltaCents: 150_000 },
          ],
        }),
        // 3. JPY tax-free refund inside date window -> subtracts from HKD & JPY totals
        makeEntry({
          id: 'tax-refund',
          txKind: 'refund',
          merchantName: 'BicCamera 退稅',
          amountCents: 50_000, // -HK$500
          occurredAt: '2026-12-21T15:00:00+08:00',
          originalCurrency: 'JPY',
          originalAmountCents: 1_000_000, // -¥10,000
          lines: [
            { id: 'l3', accountId: 'e-shop', accountName: '購物', accountKind: 'expense', deltaCents: -50_000 },
          ],
        }),
        // 4. Unrelated HKD expense during trip window (e.g. Hong Kong rent autopay) -> IGNORED
        makeEntry({
          id: 'hk-rent',
          merchantName: '香港租金',
          amountCents: 800_000,
          occurredAt: '2026-12-21T09:00:00+08:00',
          originalCurrency: 'HKD',
          tags: [],
        }),
        // 5. Untagged JPY expense outside trip window -> IGNORED
        makeEntry({
          id: 'old-jpy',
          merchantName: 'Amazon JP',
          amountCents: 200_000,
          occurredAt: '2026-12-01T09:00:00+08:00',
          originalCurrency: 'JPY',
          originalAmountCents: 4_000_000,
          tags: [],
        }),
      ];

      const progress = computeTripBudgetProgress(japanTrip, entries, '2026-12-21');

      expect(progress.matchedEntryCount).toBe(3);
      expect(progress.spentHkdCents).toBe(400_000); // 300k + 150k - 50k = HK$4,000
      expect(progress.spentOriginalCents).toBe(2_000_000); // 30,000 - 10,000 = ¥20,000
      expect(progress.remainingHkdCents).toBe(1_100_000); // HK$11,000
      expect(progress.totalDays).toBe(5);
      expect(progress.remainingDays).toBe(4); // Dec 21, 22, 23, 24
      expect(progress.remainingDailyHkdCents).toBe(275_000); // HK$2,750/day
      expect(progress.isOverBudget).toBe(false);
      expect(progress.topCategories).toEqual([
        { name: '旅行', spentHkdCents: 300_000 },
        { name: '餐飲', spentHkdCents: 150_000 },
      ]);
    });

    it('marks over-budget trip and sets remainingDailyHkdCents to 0', () => {
      const entries: JournalEntryDto[] = [
        makeEntry({
          id: 'luxury',
          merchantName: '銀座購物',
          amountCents: 1_800_000, // HK$18,000 > HK$15,000
          occurredAt: '2026-12-21T16:00:00+08:00',
          originalCurrency: 'JPY',
          originalAmountCents: 36_000_000,
          tags: ['日本旅行'],
        }),
      ];

      const progress = computeTripBudgetProgress(japanTrip, entries, '2026-12-21');
      expect(progress.isOverBudget).toBe(true);
      expect(progress.remainingHkdCents).toBe(-300_000);
      expect(progress.remainingDailyHkdCents).toBe(0);
    });

    it('persists and reloads trip budgets via localStorage safely', () => {
      const store = new Map<string, string>();
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
      });

      saveTripBudgets([japanTrip]);
      const loaded = loadTripBudgets();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.name).toBe('日本旅行');
      expect(loaded[0]?.budgetHkdCents).toBe(1_500_000);
    });
  });
});
