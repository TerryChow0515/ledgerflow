import { getHkDateKey, getHkDateParts, type AccountDto, type JournalEntryDto } from '@ledgerflow/shared';

export interface CardSpendGoal {
  id: string;
  accountId: string;
  title: string;
  targetCents: number;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  subtractRefunds?: boolean;
}

export interface CardSpendGoalProgress {
  goal: CardSpendGoal;
  accountName: string;
  spentCents: number;
  remainingCents: number;
  progressPct: number;
  daysLeft: number;
  isCompleted: boolean;
  isExpired: boolean;
  dailyNeededCents: number;
}

const STORAGE_KEY = 'ledgerflow-card-spend-goals-v1';

export function loadCardSpendGoals(): CardSpendGoal[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (g): g is CardSpendGoal =>
        Boolean(g) &&
        typeof g.id === 'string' &&
        typeof g.accountId === 'string' &&
        typeof g.title === 'string' &&
        typeof g.targetCents === 'number' &&
        g.targetCents > 0 &&
        typeof g.startDate === 'string' &&
        typeof g.endDate === 'string',
    );
  } catch {
    return [];
  }
}

export function saveCardSpendGoals(goals: CardSpendGoal[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(goals));
  } catch {
    // ignore storage quota errors
  }
}

function dateKeyToUtcMs(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

/**
 * v7.4: 信用卡迎新／免年費簽帳進度計算（100% 整數港仙）：
 * 統計指定日期區間內，以該信用卡支付（credit line）之已確認消費總額，
 * 可選扣除同卡退款（refund）。
 */
export function computeCardSpendGoalProgress(
  goal: CardSpendGoal,
  entries: JournalEntryDto[],
  accounts: AccountDto[],
  asOfDateKey?: string,
): CardSpendGoalProgress {
  const todayKey =
    asOfDateKey && /^\d{4}-\d{2}-\d{2}$/.test(asOfDateKey)
      ? asOfDateKey
      : (() => {
          const p = getHkDateParts();
          return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
        })();

  const account = accounts.find((a) => a.id === goal.accountId);
  let spentCents = 0;

  for (const e of entries) {
    if (e.txKind !== 'expense' && e.txKind !== 'refund') continue;
    const dayKey = getHkDateKey(e.occurredAt);
    if (dayKey < goal.startDate || dayKey > goal.endDate) continue;

    const cardLine = e.lines.find((l) => l.accountId === goal.accountId);
    if (!cardLine) continue;

    if (e.txKind === 'expense') {
      spentCents += e.amountCents;
    } else if (e.txKind === 'refund' && goal.subtractRefunds !== false) {
      spentCents -= e.amountCents;
    }
  }

  spentCents = Math.max(0, spentCents);
  const remainingCents = Math.max(0, goal.targetCents - spentCents);
  const progressPct =
    goal.targetCents > 0
      ? Math.min(100, Math.round((spentCents / goal.targetCents) * 100))
      : 100;
  const isCompleted = remainingCents === 0;

  const daysDiff = Math.ceil(
    (dateKeyToUtcMs(goal.endDate) - dateKeyToUtcMs(todayKey)) / 86_400_000,
  );
  const daysLeft = Math.max(0, daysDiff);
  const isExpired = !isCompleted && daysDiff < 0;
  const dailyNeededCents =
    isCompleted || daysLeft <= 0 ? remainingCents : Math.ceil(remainingCents / daysLeft);

  return {
    goal,
    accountName: account?.name ?? '信用卡',
    spentCents,
    remainingCents,
    progressPct,
    daysLeft,
    isCompleted,
    isExpired,
    dailyNeededCents,
  };
}
