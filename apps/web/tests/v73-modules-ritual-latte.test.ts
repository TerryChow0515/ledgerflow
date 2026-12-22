import { describe, expect, it } from 'vitest';
import type { JournalEntryDto } from '@ledgerflow/shared';
import {
  ALL_MODULES_ENABLED,
  FEATURE_MODULE_LIST,
  MINIMAL_MODULES_PRESET,
} from '../src/lib/feature-modules';
import { detectLatteFactor } from '../src/lib/latte-factor';
import { detectPaydayRitual } from '../src/lib/payday-ritual';

function makeEntry(overrides: Partial<JournalEntryDto>): JournalEntryDto {
  return {
    id: overrides.id ?? 'e-1',
    txKind: overrides.txKind ?? 'expense',
    status: 'confirmed',
    merchantName: overrides.merchantName ?? 'Pacific Coffee',
    amountCents: overrides.amountCents ?? 4200,
    originalCurrency: 'HKD',
    originalAmountCents: overrides.amountCents ?? 4200,
    fxRate: 1,
    excludeFromBudget: overrides.excludeFromBudget ?? false,
    isSplit: false,
    note: null,
    receiptKey: null,
    tags: [],
    occurredAt: overrides.occurredAt ?? '2026-12-20T04:00:00.000Z',
    lines: [],
  };
}

describe('v7.3 Feature Modules, Payday Ritual & Latte Factor', () => {
  it('defines 6 feature modules with valid minimal and all-enabled presets', () => {
    expect(FEATURE_MODULE_LIST).toHaveLength(6);
    for (const mod of FEATURE_MODULE_LIST) {
      expect(ALL_MODULES_ENABLED[mod.key]).toBe(true);
      expect(typeof MINIMAL_MODULES_PRESET[mod.key]).toBe('boolean');
    }
    expect(MINIMAL_MODULES_PRESET.savingsPlanning).toBe(false);
    expect(MINIMAL_MODULES_PRESET.habitsInsights).toBe(true);
  });

  it('triggers Payday Ritual on recent salary income or payday date and respects cycle dismissal', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({
        id: 'sal-1',
        txKind: 'income',
        merchantName: '出糧',
        amountCents: 2_800_000,
        occurredAt: '2026-12-22T02:00:00.000Z',
      }),
    ];

    const res1 = detectPaydayRitual({
      entries,
      paydayOfMonth: 7,
      cycleKey: '2026-12',
      asOfDateKey: '2026-12-23',
    });
    expect(res1.shouldShow).toBe(true);
    expect(res1.reason).toBe('salary_logged');
    expect(res1.suggestedIncomeCents).toBe(2_800_000);

    const dismissed = detectPaydayRitual({
      entries,
      paydayOfMonth: 7,
      cycleKey: '2026-12',
      dismissedCycleKey: '2026-12',
      asOfDateKey: '2026-12-23',
    });
    expect(dismissed.shouldShow).toBe(false);

    const onPayday = detectPaydayRitual({
      entries: [],
      paydayOfMonth: 7,
      cycleKey: '2026-12',
      asOfDateKey: '2026-12-07',
    });
    expect(onPayday.shouldShow).toBe(true);
    expect(onPayday.reason).toBe('payday_date');
  });

  it('detects high-frequency small-ticket Latte Factor merchants in integer cents', () => {
    const entries: JournalEntryDto[] = [
      makeEntry({ id: 'c1', merchantName: 'Starbucks', amountCents: 4200, occurredAt: '2026-12-10T02:00:00.000Z' }),
      makeEntry({ id: 'c2', merchantName: 'starbucks', amountCents: 4800, occurredAt: '2026-12-14T02:00:00.000Z' }),
      makeEntry({ id: 'c3', merchantName: 'Starbucks', amountCents: 4500, occurredAt: '2026-12-19T02:00:00.000Z' }),
      makeEntry({ id: 'big', merchantName: 'Apple Store', amountCents: 500_000, occurredAt: '2026-12-15T02:00:00.000Z' }),
      makeEntry({ id: 'rare', merchantName: '7-Eleven', amountCents: 2200, occurredAt: '2026-12-16T02:00:00.000Z' }),
    ];

    const report = detectLatteFactor(entries, {
      cycleStartDate: '2026-12-07',
      cycleEndDate: '2027-01-06',
      elapsedDays: 15,
    });
    expect(report.merchants).toHaveLength(1);
    expect(report.merchants[0]?.merchantName).toBe('Starbucks');
    expect(report.merchants[0]?.count).toBe(3);
    expect(report.merchants[0]?.totalCents).toBe(13_500);
    expect(report.merchants[0]?.avgCents).toBe(4500);
    expect(report.dailyEquivalentCents).toBe(900);
  });
});
