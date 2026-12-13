import { useMemo } from 'react';
import { getHkDateKey, type DashboardSummaryDto, type JournalEntryDto } from '@ledgerflow/shared';

interface LedgerHeatmapProps {
  summary: DashboardSummaryDto | null;
  entries: JournalEntryDto[];
  selectedDateKey: string | null;
  hideAmounts: boolean;
  onSelectDateKey: (dateKey: string | null) => void;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function getHeatCellClass(spendCents: number, maxSpend: number): string {
  if (spendCents <= 0) {
    return 'bg-[#F2F2F7] text-[#8E8E93] dark:bg-[#2C2C2E] dark:text-[#8E8E93]';
  }
  const ratio = maxSpend > 0 ? spendCents / maxSpend : 0;
  if (ratio < 0.25) {
    return 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]';
  }
  if (ratio < 0.55) {
    return 'bg-[#007AFF]/45 text-white dark:bg-[#0A84FF]/55 dark:text-white';
  }
  if (ratio < 0.8) {
    return 'bg-[#FF9500]/85 text-white dark:bg-[#FF9F0A]/85 dark:text-white';
  }
  return 'bg-[#FF3B30] text-white dark:bg-[#FF453A] dark:text-white';
}

export function LedgerHeatmap({
  summary,
  entries,
  selectedDateKey,
  hideAmounts,
  onSelectDateKey,
}: LedgerHeatmapProps) {
  const heatmapData = useMemo(() => {
    const cycleDates = summary?.cycleDates ?? [];
    const dailySpend = new Map<string, number>();

    if (summary?.cycleDailySpendCents) {
      for (const [dateKey, cents] of Object.entries(summary.cycleDailySpendCents)) {
        dailySpend.set(dateKey, cents);
      }
    } else {
      for (const entry of entries) {
        if (entry.txKind !== 'expense' && entry.txKind !== 'refund') continue;
        if (entry.excludeFromBudget) continue;
        const dateKey = getHkDateKey(entry.occurredAt);
        const delta = entry.txKind === 'expense' ? entry.amountCents : -entry.amountCents;
        dailySpend.set(dateKey, (dailySpend.get(dateKey) ?? 0) + delta);
      }
    }

    let maxSpend = 0;
    const cells = cycleDates.map((dateKey) => {
      const spend = Math.max(0, dailySpend.get(dateKey) ?? 0);
      if (spend > maxSpend) maxSpend = spend;
      const [y, m, d] = dateKey.split('-').map(Number);
      const weekday = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
      return { dateKey, month: m!, day: d!, weekday, spendCents: spend };
    });

    const leadingBlanks = cells[0]?.weekday ?? 0;
    return { cells, leadingBlanks, maxSpend };
  }, [entries, summary?.cycleDailySpendCents, summary?.cycleDates]);

  return (
    <section className="ios-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-[#1D1D1F] dark:text-white">支出日曆熱力圖</h3>
          <p className="text-[11px] text-[#8E8E93]">
            週期 {summary?.cycleLabel ?? ''} · 點擊日期可篩選當日流水
          </p>
        </div>
        {selectedDateKey && (
          <button
            type="button"
            onClick={() => onSelectDateKey(null)}
            className="rounded-lg bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
          >
            顯示全部
          </button>
        )}
      </div>

      <div className="mb-1.5 grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-[#8E8E93]">
        {WEEKDAYS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1.5">
        {Array.from({ length: heatmapData.leadingBlanks }).map((_, i) => (
          <div key={`blank-${i}`} />
        ))}
        {heatmapData.cells.map((cell) => {
          const isSelected = selectedDateKey === cell.dateKey;
          const isToday = summary?.asOfHkDate === cell.dateKey;
          const compactAmt =
            cell.spendCents > 0
              ? hideAmounts
                ? '••'
                : `$${Math.round(cell.spendCents / 100)}`
              : '';

          return (
            <button
              key={cell.dateKey}
              type="button"
              onClick={() => onSelectDateKey(isSelected ? null : cell.dateKey)}
              className={`flex h-12 flex-col items-center justify-center rounded-xl text-center transition ${getHeatCellClass(
                cell.spendCents,
                heatmapData.maxSpend,
              )} ${
                isSelected
                  ? 'ring-2 ring-[#1D1D1F] dark:ring-white'
                  : isToday
                    ? 'ring-1 ring-[#007AFF] dark:ring-[#0A84FF]'
                    : ''
              }`}
            >
              <span className="text-[10px] font-bold leading-none">
                {cell.day === 1 ? `${cell.month}/${cell.day}` : cell.day}
              </span>
              {compactAmt && (
                <span className="mt-1 truncate px-0.5 text-[9px] font-semibold tabular-nums leading-none">
                  {compactAmt}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex items-center justify-end gap-1.5 text-[10px] text-[#8E8E93]">
        <span>低</span>
        <span className="h-2.5 w-2.5 rounded-xs bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
        <span className="h-2.5 w-2.5 rounded-xs bg-[#007AFF]/20 dark:bg-[#0A84FF]/28" />
        <span className="h-2.5 w-2.5 rounded-xs bg-[#007AFF]/55 dark:bg-[#0A84FF]/60" />
        <span className="h-2.5 w-2.5 rounded-xs bg-[#FF9500]/85 dark:bg-[#FF9F0A]/85" />
        <span className="h-2.5 w-2.5 rounded-xs bg-[#FF3B30] dark:bg-[#FF453A]" />
        <span>高</span>
      </div>
    </section>
  );
}
