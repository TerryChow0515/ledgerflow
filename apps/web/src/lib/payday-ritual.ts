import { getHkDateKey, getHkDateParts, type JournalEntryDto } from '@ledgerflow/shared';

export interface PaydayRitualStatus {
  shouldShow: boolean;
  reason: 'salary_logged' | 'payday_date' | null;
  suggestedIncomeCents: number | null;
  cycleKey: string;
}

const DISMISSED_CYCLE_KEY = 'ledgerflow-payday-ritual-dismissed-cycle';

export function getDismissedPaydayCycle(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(DISMISSED_CYCLE_KEY);
  } catch {
    return null;
  }
}

export function markPaydayRitualDone(cycleKey: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DISMISSED_CYCLE_KEY, cycleKey);
  } catch {
    // ignore storage errors
  }
}

function dateKeyToUtcMs(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

/**
 * v7.3: 出糧日儀式偵測（100% 整數港仙）：
 * 1) 最近 3 日內有入帳一筆 ≥ HK$3,000（300,000 港仙）之收入；或
 * 2) 今日為設定出糧日（或翌日），且本週期尚未完成／略過分帳儀式。
 */
export function detectPaydayRitual(params: {
  entries: JournalEntryDto[];
  paydayOfMonth: number;
  cycleKey: string;
  cycleStartDate?: string;
  cycleEndDate?: string;
  dismissedCycleKey?: string | null;
  asOfDateKey?: string;
}): PaydayRitualStatus {
  const {
    entries,
    paydayOfMonth,
    cycleKey,
    cycleStartDate,
    cycleEndDate,
    dismissedCycleKey,
    asOfDateKey,
  } = params;
  if (dismissedCycleKey && dismissedCycleKey === cycleKey) {
    return { shouldShow: false, reason: null, suggestedIncomeCents: null, cycleKey };
  }

  const todayKey =
    asOfDateKey && /^\d{4}-\d{2}-\d{2}$/.test(asOfDateKey)
      ? asOfDateKey
      : (() => {
          const p = getHkDateParts();
          return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
        })();
  const todayMs = dateKeyToUtcMs(todayKey);
  const todayDay = Number(todayKey.slice(8, 10));

  // 1. 檢查本週期近 3 日內是否有大額薪金收入（>= HK$3,000；非薪金分類或週期外舊薪金不誤觸發）
  let recentSalary: JournalEntryDto | null = null;
  for (const e of entries) {
    if (e.txKind !== 'income' || e.excludeFromBudget || e.amountCents < 300_000) continue;
    const revLine = e.lines.find((l) => l.accountKind === 'revenue');
    if (revLine && !/薪金|人工|salary|payroll/i.test(revLine.accountName)) continue;
    const eDateKey = getHkDateKey(e.occurredAt);
    if (cycleStartDate && eDateKey < cycleStartDate) continue;
    if (cycleEndDate && eDateKey > cycleEndDate) continue;
    const eMs = dateKeyToUtcMs(eDateKey);
    const diffDays = Math.floor((todayMs - eMs) / 86_400_000);
    if (diffDays >= 0 && diffDays <= 3) {
      if (!recentSalary || e.amountCents > recentSalary.amountCents) {
        recentSalary = e;
      }
    }
  }

  if (recentSalary) {
    return {
      shouldShow: true,
      reason: 'salary_logged',
      suggestedIncomeCents: recentSalary.amountCents,
      cycleKey,
    };
  }

  // 2. 檢查今日是否為出糧日或出糧日翌日
  const clampedPayday = Math.max(1, Math.min(31, Math.trunc(paydayOfMonth)));
  if (todayDay === clampedPayday || todayDay === clampedPayday + 1) {
    const latestSalary = entries.find(
      (e) => e.txKind === 'income' && !e.excludeFromBudget && e.amountCents >= 300_000,
    );
    return {
      shouldShow: true,
      reason: 'payday_date',
      suggestedIncomeCents: latestSalary ? latestSalary.amountCents : null,
      cycleKey,
    };
  }

  return { shouldShow: false, reason: null, suggestedIncomeCents: null, cycleKey };
}
