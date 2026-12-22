import { useEffect, useState } from 'react';
import { ChevronRight, Coffee } from 'lucide-react';
import { detectLatteFactor, type LatteFactorReport } from '../../lib/latte-factor';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';

interface LatteFactorCardProps {
  cycleStartDate: string;
  cycleEndDate: string;
  hideAmounts: boolean;
  refreshNonce?: number;
  onSelectMerchant?: (merchantName: string) => void;
}

export function LatteFactorCard({
  cycleStartDate,
  cycleEndDate,
  hideAmounts,
  refreshNonce = 0,
  onSelectMerchant,
}: LatteFactorCardProps) {
  const [report, setReport] = useState<LatteFactorReport | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setReport(
        detectLatteFactor(vault.entries, {
          cycleStartDate,
          cycleEndDate,
        }),
      );
    });
    return () => {
      active = false;
    };
  }, [cycleStartDate, cycleEndDate, refreshNonce]);

  if (!report || report.merchants.length === 0) {
    return null;
  }

  const highFreqTotalCents = report.merchants.reduce((sum, m) => sum + m.totalCents, 0);
  const highFreqCount = report.merchants.reduce((sum, m) => sum + m.count, 0);

  return (
    <section className="ios-card lf-card-rise space-y-2.5 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
            <Coffee className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              隱形小額「拿鐵因子」
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              單筆 ≤ $100 且本期消費 ≥ {report.minCount} 次（共 {highFreqCount} 次）
            </p>
          </div>
        </div>
        <div className="text-right">
          <p className="text-[15px] font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
            {displayHkd(highFreqTotalCents, hideAmounts, { hideZeroCents: true })}
          </p>
          <p className="text-[10px] tabular-nums text-[#8E8E93]">
            約 {displayHkd(report.dailyEquivalentCents, hideAmounts, { hideZeroCents: true })}/日
          </p>
        </div>
      </div>

      <div className="divide-y divide-black/[0.05] rounded-2xl bg-[#F2F2F7]/70 px-3 py-0.5 dark:divide-white/[0.08] dark:bg-black/30">
        {report.merchants.map((item) => (
          <button
            key={item.merchantName}
            type="button"
            onClick={() => onSelectMerchant?.(item.merchantName)}
            className="flex w-full items-center justify-between gap-2 py-2 text-left transition active:opacity-65"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                {item.merchantName}
              </p>
              <p className="text-[11px] tabular-nums text-[#8E8E93]">
                {item.count} 次 · 均價 {displayHkd(item.avgCents, hideAmounts, { hideZeroCents: true })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(item.totalCents, hideAmounts, { hideZeroCents: true })}
              </span>
              {onSelectMerchant && (
                <ChevronRight className="h-3.5 w-3.5 text-[#C7C7CC] dark:text-[#48484A]" />
              )}
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}
