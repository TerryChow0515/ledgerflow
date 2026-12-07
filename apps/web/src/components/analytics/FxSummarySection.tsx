import { Globe } from 'lucide-react';
import {
  formatForeignAmount,
  getCurrencyInfo,
  type ForeignCurrencySummaryItemDto,
} from '@ledgerflow/shared';
import { displayHkd } from '../../lib/privacy';

interface FxSummarySectionProps {
  items?: ForeignCurrencySummaryItemDto[];
  hideAmounts: boolean;
  periodLabel?: string;
  showEmpty?: boolean;
}

export function FxSummarySection({
  items = [],
  hideAmounts,
  periodLabel = '所選期間',
  showEmpty = false,
}: FxSummarySectionProps) {
  if (items.length === 0 && !showEmpty) {
    return null;
  }

  return (
    <section>
      <div className="mb-2 flex items-center justify-between px-1.5">
        <div className="flex items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            外幣消費彙總
          </h2>
        </div>
        <span className="text-[11px] text-[#8E8E93]">{periodLabel} · 原幣 / 折合港幣</span>
      </div>

      {items.length === 0 ? (
        <div className="ios-card p-5 text-center text-[12px] text-[#8E8E93]">
          {periodLabel}暫無外幣消費紀錄，記帳時選擇外幣（如 JPY / USD / GBP）即可自動折算彙總。
        </div>
      ) : (
        <div className="ios-card divide-y divide-black/[0.06] overflow-hidden dark:divide-white/[0.08]">
          {items.map((item) => {
            const info = getCurrencyInfo(item.currency);
            return (
              <div key={item.currency} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] bg-[#F2F2F7] text-[18px] dark:bg-[#2C2C2E]">
                    {info.flag}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                        {info.code}
                      </span>
                      <span className="text-[12px] text-[#8E8E93]">{info.label}</span>
                      <span className="rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-medium text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#98989D]">
                        {item.txCount} 筆
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] tabular-nums text-[#8E8E93]">
                      原幣淨支出：
                      {hideAmounts
                        ? `${info.symbol}••••`
                        : formatForeignAmount(item.netOriginalCents, item.currency)}
                      {item.refundOriginalCents > 0 && !hideAmounts
                        ? `（已扣回款 ${formatForeignAmount(item.refundOriginalCents, item.currency)}）`
                        : ''}
                    </p>
                  </div>
                </div>

                <div className="shrink-0 text-right">
                  <p className="text-[14px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(item.hkdEquivalentCents, hideAmounts)}
                  </p>
                  <p className="text-[10px] text-[#8E8E93]">折合港幣</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
