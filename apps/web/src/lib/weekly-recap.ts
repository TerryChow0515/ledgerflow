import { formatHkd, getHkDateKey, getHkDateParts, type JournalEntryDto } from '@ledgerflow/shared';

export interface WeeklyRecapSummary {
  weekStartDate: string;
  weekEndDate: string;
  thisWeekExpenseCents: number;
  prevWeekExpenseCents: number;
  expenseDeltaPct: number | null;
  thisWeekIncomeCents: number;
  entryCount: number;
  noSpendDays: number;
  topCategoryName: string | null;
  topCategoryCents: number;
  cheerMessage: string;
}

function formatUtcKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate(),
  ).padStart(2, '0')}`;
}

/**
 * v7.4: 每週 1 分鐘正向週報引擎（100% 整數港仙）：
 * 統計最近 7 日（含今日） vs 前 7 日之支出、收入、零消費日數與最大消費分類。
 */
export function computeWeeklyRecap(
  entries: JournalEntryDto[],
  asOfDateKey?: string,
): WeeklyRecapSummary {
  const todayUtcMs =
    asOfDateKey && /^\d{4}-\d{2}-\d{2}$/.test(asOfDateKey)
      ? (() => {
          const [y, m, d] = asOfDateKey.split('-').map(Number);
          return Date.UTC(y!, m! - 1, d!);
        })()
      : (() => {
          const p = getHkDateParts();
          return Date.UTC(p.year, p.month - 1, p.day);
        })();

  const weekStartMs = todayUtcMs - 6 * 86_400_000;
  const prevWeekStartMs = todayUtcMs - 13 * 86_400_000;
  const prevWeekEndMs = todayUtcMs - 7 * 86_400_000;

  const weekStartDate = formatUtcKey(weekStartMs);
  const weekEndDate = formatUtcKey(todayUtcMs);
  const prevWeekStartDate = formatUtcKey(prevWeekStartMs);
  const prevWeekEndDate = formatUtcKey(prevWeekEndMs);

  let thisWeekExpenseCents = 0;
  let prevWeekExpenseCents = 0;
  let thisWeekIncomeCents = 0;
  let entryCount = 0;

  const expenseDays = new Set<string>();
  const categoryTotals = new Map<string, number>();

  for (const e of entries) {
    if (e.excludeFromBudget || e.txKind === 'adjustment' || e.txKind === 'transfer') continue;
    const dayKey = getHkDateKey(e.occurredAt);

    if (dayKey >= weekStartDate && dayKey <= weekEndDate) {
      entryCount += 1;
      if (e.txKind === 'expense') {
        thisWeekExpenseCents += e.amountCents;
        expenseDays.add(dayKey);
        const expLines = e.lines.filter((l) => l.accountKind === 'expense');
        if (expLines.length > 0) {
          for (const line of expLines) {
            categoryTotals.set(
              line.accountName,
              (categoryTotals.get(line.accountName) ?? 0) + Math.abs(line.deltaCents),
            );
          }
        }
      } else if (e.txKind === 'refund') {
        thisWeekExpenseCents -= e.amountCents;
      } else if (e.txKind === 'income') {
        thisWeekIncomeCents += e.amountCents;
      }
    } else if (dayKey >= prevWeekStartDate && dayKey <= prevWeekEndDate) {
      if (e.txKind === 'expense') {
        prevWeekExpenseCents += e.amountCents;
      } else if (e.txKind === 'refund') {
        prevWeekExpenseCents -= e.amountCents;
      }
    }
  }

  thisWeekExpenseCents = Math.max(0, thisWeekExpenseCents);
  prevWeekExpenseCents = Math.max(0, prevWeekExpenseCents);

  const expenseDeltaPct =
    prevWeekExpenseCents > 0
      ? Math.round(((thisWeekExpenseCents - prevWeekExpenseCents) / prevWeekExpenseCents) * 100)
      : null;

  const noSpendDays = Math.max(0, 7 - expenseDays.size);

  let topCategoryName: string | null = null;
  let topCategoryCents = 0;
  for (const [name, cents] of categoryTotals.entries()) {
    if (cents > topCategoryCents) {
      topCategoryCents = cents;
      topCategoryName = name;
    }
  }

  let cheerMessage = '繼續保持每日記帳習慣，財務清晰自然更安心！';
  if (noSpendDays >= 3) {
    cheerMessage = `今個星期達成 ${noSpendDays} 個零消費日，自律力爆燈！🌿`;
  } else if (expenseDeltaPct !== null && expenseDeltaPct <= -10) {
    cheerMessage = `今週開支比上週慳咗 ${Math.abs(expenseDeltaPct)}%，做得好！👏`;
  } else if (thisWeekIncomeCents > thisWeekExpenseCents && thisWeekIncomeCents > 0) {
    cheerMessage = '今週現金流正數，記得順手撥少少入儲蓄目標！✨';
  }

  return {
    weekStartDate,
    weekEndDate,
    thisWeekExpenseCents,
    prevWeekExpenseCents,
    expenseDeltaPct,
    thisWeekIncomeCents,
    entryCount,
    noSpendDays,
    topCategoryName,
    topCategoryCents,
    cheerMessage,
  };
}

export function formatWeeklyRecapShareText(
  recap: WeeklyRecapSummary,
  hideAmounts: boolean,
): string {
  const fmt = (cents: number) => (hideAmounts ? 'HK$••••' : formatHkd(cents, { hideZeroCents: true }));
  const deltaPart =
    recap.expenseDeltaPct !== null
      ? `（較上週 ${recap.expenseDeltaPct > 0 ? '+' : ''}${recap.expenseDeltaPct}%）`
      : '';
  const topPart = recap.topCategoryName
    ? `\n• 最大開支分類：${recap.topCategoryName} ${fmt(recap.topCategoryCents)}`
    : '';
  return [
    `📊 智帳通每週回顧（${recap.weekStartDate.slice(5)} 至 ${recap.weekEndDate.slice(5)}）`,
    `• 本週總支出：${fmt(recap.thisWeekExpenseCents)}${deltaPart}`,
    `• 零消費日：${recap.noSpendDays} / 7 日`,
    topPart ? topPart.trimStart() : null,
    `💬 ${recap.cheerMessage}`,
  ]
    .filter(Boolean)
    .join('\n');
}
