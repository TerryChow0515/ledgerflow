import { ChevronRight, Store } from 'lucide-react';
import type { AnalyticsTopMerchantDto } from '@ledgerflow/shared';
import { displayHkd, displayPercent } from '../../lib/privacy';

interface TopMerchantsCardProps {
  merchants?: AnalyticsTopMerchantDto[];
  hideAmounts: boolean;
  onSelectMerchant?: (merchantName: string) => void;
}

export function TopMerchantsCard({
  merchants = [],
  hideAmounts,
  onSelectMerchant,
}: TopMerchantsCardProps) {
  if (merchants.length === 0) return null;
  const maxCents = Math.max(1, merchants[0]?.totalCents ?? 1);

  return (
    <section>
      <div className="mb-2 flex items-center justify-between px-1.5">
        <div className="flex items-center gap-1.5">
          <Store className="h-3.5 w-3.5 text-[#AF52DE] dark:text-[#DA8FFF]" />
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            本期商戶消費排行
          </h2>
        </div>
        <span className="text-[11px] text-[#8E8E93]">
          {onSelectMerchant ? '點擊查明細' : '依累計支出排序'}
        </span>
      </div>

      <div className="ios-card divide-y divide-black/[0.06] overflow-hidden dark:divide-white/[0.08]">
        {merchants.map((item, idx) => {
          const widthPct = Math.max(6, Math.round((item.totalCents / maxCents) * 100));
          return (
            <button
              key={`${item.merchantName}-${idx}`}
              type="button"
              onClick={() => onSelectMerchant?.(item.merchantName)}
              disabled={!onSelectMerchant}
              className="flex w-full items-center gap-3 px-4 py-3 text-left transition active:bg-black/[0.04] disabled:cursor-default dark:active:bg-white/[0.05]"
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums ${
                  idx === 0
                    ? 'bg-[#AF52DE]/16 text-[#AF52DE] dark:bg-[#BF5AF2]/22 dark:text-[#DA8FFF]'
                    : 'bg-[#F2F2F7] text-[#8E8E93] dark:bg-[#2C2C2E]'
                }`}
              >
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                    {item.merchantName}
                  </span>
                  <span className="shrink-0 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(item.totalCents, hideAmounts, { hideZeroCents: true })}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#767680]/12 dark:bg-[#767680]/28">
                    <div
                      className="h-full rounded-full bg-[#AF52DE] dark:bg-[#BF5AF2]"
                      style={{ width: `${widthPct}%` }}
                    />
                  </div>
                  <span className="shrink-0 text-[10px] tabular-nums text-[#8E8E93]">
                    {item.txCount} 次 · {displayPercent(item.sharePct, hideAmounts)}
                  </span>
                </div>
              </div>
              {onSelectMerchant && (
                <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC] dark:text-[#48484A]" />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
