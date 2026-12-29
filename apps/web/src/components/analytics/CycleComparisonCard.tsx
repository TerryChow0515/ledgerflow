import { ArrowDownRight, ArrowUpRight, Scale } from 'lucide-react';
import type {
  AnalyticsCategoryComparisonDto,
  AnalyticsCategorySliceDto,
} from '@ledgerflow/shared';
import { displayHkd } from '../../lib/privacy';
import { EntityIcon } from '../EntityIcon';

interface CycleComparisonCardProps {
  comparisons?: AnalyticsCategoryComparisonDto[];
  categoryBreakdown: AnalyticsCategorySliceDto[];
  hideAmounts: boolean;
}

export function CycleComparisonCard({
  comparisons = [],
  categoryBreakdown,
  hideAmounts,
}: CycleComparisonCardProps) {
  const budgetedSlices = categoryBreakdown.filter((c) => c.allocatedCents > 0);
  const underBudgetCount = budgetedSlices.filter((c) => c.spentCents <= c.allocatedCents).length;
  const overBudgetCount = budgetedSlices.length - underBudgetCount;
  const adherencePct =
    budgetedSlices.length > 0 ? Math.round((underBudgetCount / budgetedSlices.length) * 100) : null;

  const topMovers = comparisons.filter((c) => c.deltaCents !== 0).slice(0, 5);

  if (topMovers.length === 0 && budgetedSlices.length === 0) {
    return null;
  }

  return (
    <section>
      <div className="mb-2 flex items-center justify-between px-1.5">
        <div className="flex items-center gap-1.5">
          <Scale className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            與上期分類增減對比
          </h2>
        </div>
        {adherencePct !== null && (
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${
              overBudgetCount === 0
                ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
            }`}
          >
            預算達標 {underBudgetCount}/{budgetedSlices.length}（{hideAmounts ? '••%' : `${adherencePct}%`}）
          </span>
        )}
      </div>

      <div className="ios-card overflow-hidden p-4">
        {topMovers.length === 0 ? (
          <p className="py-3 text-center text-[12px] text-[#8E8E93]">
            本週期與上週期各分類支出持平，暫無明顯增減異動。
          </p>
        ) : (
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {topMovers.map((item) => {
              const up = item.deltaCents > 0;
              return (
                <div
                  key={item.expenseAccountId}
                  className="flex items-center justify-between gap-2.5 py-2.5 first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#F2F2F7] text-[16px] dark:bg-[#2C2C2E]">
                      <EntityIcon icon={item.icon} size={16} className="lf-accent-text" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                        {item.expenseAccountName}
                      </p>
                      <p className="text-[10px] tabular-nums text-[#8E8E93]">
                        上期 {displayHkd(item.previousCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
                        {' → '}
                        本期 {displayHkd(item.currentCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <span
                      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                        up
                          ? 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                          : 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                      }`}
                    >
                      {up ? (
                        <ArrowUpRight className="h-3 w-3" />
                      ) : (
                        <ArrowDownRight className="h-3 w-3" />
                      )}
                      {up ? '+' : ''}
                      {displayHkd(item.deltaCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}
                      {item.deltaPercent !== null
                        ? ` (${up ? '+' : ''}${item.deltaPercent}%)`
                        : ' (新增)'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
