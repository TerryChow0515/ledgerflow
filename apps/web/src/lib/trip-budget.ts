import { getHkDateKey, type JournalEntryDto } from '@ledgerflow/shared';

export interface TripBudgetConfig {
  id: string;
  name: string;
  icon: string;
  /** 對應標籤（不含 #，例如「日本旅行」） */
  tag: string;
  /** 主要當地幣種（例：JPY、TWD、KRW、THB、EUR） */
  currency: string;
  /** 總港幣預算（整數港仙） */
  budgetHkdCents: number;
  startDateKey: string; // 'YYYY-MM-DD'
  endDateKey: string; // 'YYYY-MM-DD'
  createdAt: string;
}

export interface TripBudgetProgress {
  trip: TripBudgetConfig;
  matchedEntryCount: number;
  spentHkdCents: number;
  spentOriginalCents: number;
  remainingHkdCents: number;
  progressPct: number;
  totalDays: number;
  remainingDays: number;
  dailyAvgHkdCents: number;
  remainingDailyHkdCents: number;
  isOverBudget: boolean;
  topCategories: Array<{ name: string; spentHkdCents: number }>;
}

const TRIP_BUDGETS_STORAGE_KEY = 'ledgerflow-trip-budgets-v1';

export const TRIP_PRESETS: Array<{
  icon: string;
  name: string;
  tag: string;
  currency: string;
  defaultBudgetHkd: string;
}> = [
  { icon: '🇯🇵', name: '日本旅行', tag: '日本旅行', currency: 'JPY', defaultBudgetHkd: '15000' },
  { icon: '🇹🇼', name: '台灣旅行', tag: '台灣旅行', currency: 'TWD', defaultBudgetHkd: '8000' },
  { icon: '🇰🇷', name: '韓國旅行', tag: '韓國旅行', currency: 'KRW', defaultBudgetHkd: '12000' },
  { icon: '🇹🇭', name: '泰國旅行', tag: '泰國旅行', currency: 'THB', defaultBudgetHkd: '9000' },
  { icon: '🇪🇺', name: '歐洲旅行', tag: '歐洲旅行', currency: 'EUR', defaultBudgetHkd: '25000' },
];

export function loadTripBudgets(): TripBudgetConfig[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TRIP_BUDGETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is TripBudgetConfig =>
        Boolean(
          x &&
            typeof x === 'object' &&
            typeof x.id === 'string' &&
            typeof x.name === 'string' &&
            typeof x.budgetHkdCents === 'number' &&
            x.budgetHkdCents > 0,
        ),
    );
  } catch {
    return [];
  }
}

export function saveTripBudgets(list: TripBudgetConfig[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TRIP_BUDGETS_STORAGE_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    // ignore
  }
}

function diffDaysInclusive(startYmd: string, endYmd: string): number {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const e = Date.parse(`${endYmd}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 1;
  return Math.max(1, Math.floor((e - s) / 86_400_000) + 1);
}

/**
 * 計算單個旅行預算的即時進度：
 * 自動配對「含該旅行 #標籤」或「行程日期內使用該當地外幣」之所有支出／退款交易（純整數港仙）。
 */
export function computeTripBudgetProgress(
  trip: TripBudgetConfig,
  entries: JournalEntryDto[],
  todayDateKey: string,
): TripBudgetProgress {
  const normTag = trip.tag.replace(/^#/, '').trim().toLowerCase();
  const targetCur = trip.currency.trim().toUpperCase();

  let matchedEntryCount = 0;
  let spentHkdCents = 0;
  let spentOriginalCents = 0;
  const catMap = new Map<string, number>();

  for (const e of entries) {
    if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
    const dk = getHkDateKey(e.occurredAt);
    const hasTag =
      normTag.length > 0 &&
      (e.tags ?? []).some((t) => t.replace(/^#/, '').trim().toLowerCase() === normTag);
    const inDateWindow = dk >= trip.startDateKey && dk <= trip.endDateKey;
    const matchesCurrencyInWindow =
      inDateWindow && targetCur !== 'HKD' && (e.originalCurrency || 'HKD').toUpperCase() === targetCur;

    if (!hasTag && !matchesCurrencyInWindow) continue;

    matchedEntryCount += 1;
    const sign = e.txKind === 'refund' ? -1 : 1;
    spentHkdCents += sign * e.amountCents;
    if ((e.originalCurrency || 'HKD').toUpperCase() === targetCur && e.originalAmountCents) {
      spentOriginalCents += sign * e.originalAmountCents;
    }

    for (const l of e.lines) {
      if (l.accountKind !== 'expense') continue;
      catMap.set(l.accountName, (catMap.get(l.accountName) ?? 0) + l.deltaCents);
    }
  }

  spentHkdCents = Math.max(0, spentHkdCents);
  spentOriginalCents = Math.max(0, spentOriginalCents);

  const remainingHkdCents = trip.budgetHkdCents - spentHkdCents;
  const progressPct =
    trip.budgetHkdCents > 0
      ? Number(((spentHkdCents / trip.budgetHkdCents) * 100).toFixed(1))
      : 0;
  const totalDays = diffDaysInclusive(trip.startDateKey, trip.endDateKey);

  let remainingDays = totalDays;
  let elapsedDays = 1;
  if (todayDateKey > trip.endDateKey) {
    remainingDays = 0;
    elapsedDays = totalDays;
  } else if (todayDateKey >= trip.startDateKey) {
    remainingDays = diffDaysInclusive(todayDateKey, trip.endDateKey);
    elapsedDays = diffDaysInclusive(trip.startDateKey, todayDateKey);
  }

  const dailyAvgHkdCents = Math.round(spentHkdCents / Math.max(1, elapsedDays));
  const remainingDailyHkdCents =
    remainingDays > 0 && remainingHkdCents > 0
      ? Math.floor(remainingHkdCents / remainingDays)
      : 0;

  const topCategories = Array.from(catMap.entries())
    .filter(([, cents]) => cents > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, cents]) => ({ name, spentHkdCents: cents }));

  return {
    trip,
    matchedEntryCount,
    spentHkdCents,
    spentOriginalCents,
    remainingHkdCents,
    progressPct,
    totalDays,
    remainingDays,
    dailyAvgHkdCents,
    remainingDailyHkdCents,
    isOverBudget: remainingHkdCents < 0,
    topCategories,
  };
}
