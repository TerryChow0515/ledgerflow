import { useEffect, useState } from 'react';
import { Hash } from 'lucide-react';
import { formatForeignAmount, type TagBreakdownDto } from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { displayHkd } from '../../lib/privacy';

interface TagStatsSectionProps {
  cycleTagBreakdown?: TagBreakdownDto[];
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function TagStatsSection({
  cycleTagBreakdown = [],
  hideAmounts,
  refreshNonce = 0,
}: TagStatsSectionProps) {
  const [scope, setScope] = useState<'cycle' | 'all'>('cycle');
  const [allTags, setAllTags] = useState<TagBreakdownDto[] | null>(null);
  const [loadingAll, setLoadingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (scope !== 'all') return;
    let active = true;
    setLoadingAll(true);
    setError(null);
    api
      .getTagAnalytics()
      .then((res) => {
        if (active) setAllTags(res.tags);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '無法載入全部標籤統計');
      })
      .finally(() => {
        if (active) setLoadingAll(false);
      });
    return () => {
      active = false;
    };
  }, [scope, refreshNonce]);

  const items = scope === 'all' ? (allTags ?? []) : cycleTagBreakdown;
  const maxNetCents = items.reduce((max, item) => Math.max(max, Math.abs(item.netSpentCents)), 0);

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2 px-1.5">
        <div className="flex items-center gap-1.5">
          <Hash className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            標籤／專案統計
          </h2>
        </div>

        <div className="ios-segmented no-print inline-flex text-[11px] font-semibold">
          <button
            type="button"
            onClick={() => setScope('cycle')}
            className={`px-2.5 py-1 transition ${
              scope === 'cycle' ? 'ios-segmented-item-active' : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            本週期
          </button>
          <button
            type="button"
            onClick={() => setScope('all')}
            className={`px-2.5 py-1 transition ${
              scope === 'all' ? 'ios-segmented-item-active' : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            全部累計
          </button>
        </div>
      </div>

      <div className="ios-card p-4">
        {scope === 'all' && loadingAll && !allTags ? (
          <div className="py-6 text-center text-[12px] text-[#8E8E93]">正在計算全部標籤統計...</div>
        ) : scope === 'all' && error ? (
          <div className="py-4 text-center text-[12px] text-[#FF3B30] dark:text-[#FF453A]">
            {error}
          </div>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-[#8E8E93]">
            {scope === 'cycle'
              ? '此週期尚未有加上 #標籤 的計入收支消費'
              : '暫無加上 #標籤 的交易紀錄'}
          </p>
        ) : (
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {items.map((item) => {
              const barPct =
                maxNetCents > 0
                  ? Math.max(4, Math.round((Math.max(0, item.netSpentCents) / maxNetCents) * 100))
                  : 0;

              return (
                <div key={item.tag} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex items-center rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[12px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]">
                        #{item.tag}
                      </span>
                      <span className="text-[11px] text-[#8E8E93]">{item.txCount} 筆</span>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <span className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
                        {displayHkd(item.netSpentCents, hideAmounts)}
                      </span>
                      <span className="ml-1 text-[10px] text-[#8E8E93]">淨支出</span>
                    </div>
                  </div>

                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
                    <div
                      className="h-full rounded-full bg-[#5856D6] transition-colors dark:bg-[#5E5CE6]"
                      style={{ width: `${barPct}%` }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums text-[#8E8E93]">
                    <span>
                      總支出 {displayHkd(item.expenseCents, hideAmounts, { hideZeroCents: true })}
                      {item.refundCents > 0 && (
                        <span className="ml-2 text-[#34C759] dark:text-[#30D158]">
                          AA 回款抵銷 -{displayHkd(item.refundCents, hideAmounts, { hideZeroCents: true })}
                        </span>
                      )}
                    </span>

                    {item.foreignTotals.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.foreignTotals.map((ft) => (
                          <span
                            key={ft.currency}
                            className="rounded-md bg-[#F2F2F7] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D1D1F] dark:bg-[#2C2C2E] dark:text-white"
                          >
                            {hideAmounts
                              ? `${ft.currency} ••••`
                              : formatForeignAmount(ft.netOriginalCents, ft.currency)}
                          </span>
                        ))}
                      </div>
                    )}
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
