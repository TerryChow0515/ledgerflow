import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronRight, Copy, Flame, ShieldAlert } from 'lucide-react';
import { formatHkDateTime } from '@ledgerflow/shared';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';
import {
  detectSpendingAnomalies,
  type SpendingAnomalyReport,
} from '../../lib/spending-anomalies';
import { onDismissedDuplicateGroupsChanged } from '../../lib/duplicate-entries';

interface SpendingAnomalyCardProps {
  cycleOffset: number;
  hideAmounts: boolean;
  refreshNonce?: number;
  onSelectMerchant?: (merchantName: string) => void;
}

export function SpendingAnomalyCard({
  cycleOffset,
  hideAmounts,
  refreshNonce = 0,
  onSelectMerchant,
}: SpendingAnomalyCardProps) {
  const [report, setReport] = useState<SpendingAnomalyReport | null>(null);
  const [dismissNonce, setDismissNonce] = useState(0);

  useEffect(() => onDismissedDuplicateGroupsChanged(() => setDismissNonce((n) => n + 1)), []);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setReport(detectSpendingAnomalies(vault, cycleOffset));
    });
    return () => {
      active = false;
    };
  }, [cycleOffset, refreshNonce, dismissNonce]);

  // v4.4 極簡原則：0 異常時完全不佔用版面，只有真係偵測到重複扣款或開支異常先浮現提醒
  if (!report || report.totalAlerts === 0) return null;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between px-1.5">
        <h2 className="flex items-center gap-1.5 text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
          <ShieldAlert className="h-3.5 w-3.5 text-[#FF9500] dark:text-[#FF9F0A]" />
          消費異常與重複扣款提醒
        </h2>
        <span className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
          {report.totalAlerts} 項提醒
        </span>
      </div>

      <div className="ios-card overflow-hidden">
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {report.duplicates.map((dup) => (
              <button
                key={dup.id}
                type="button"
                disabled={!onSelectMerchant}
                onClick={() => onSelectMerchant?.(dup.merchantName)}
                className="flex w-full items-center justify-between gap-2.5 px-4 py-3 text-left transition active:bg-black/[0.04] disabled:cursor-default dark:active:bg-white/[0.05]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]">
                    <Copy className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      疑似重複扣款：{dup.merchantName}
                    </p>
                    <p className="truncate text-[11px] text-[#8E8E93]">
                      {dup.gapHours} 小時內重複 {dup.count} 筆 · 最近 {formatHkDateTime(dup.latestOccurredAt)}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <span className="text-[13px] font-bold tabular-nums text-[#FF3B30] dark:text-[#FF453A]">
                    {displayHkd(dup.amountCents, hideAmounts)}
                  </span>
                  {onSelectMerchant && <ChevronRight className="h-3.5 w-3.5 text-[#8E8E93]" />}
                </div>
              </button>
            ))}

            {report.categorySpikes.map((sp) => (
              <button
                key={sp.expenseAccountId}
                type="button"
                disabled={!onSelectMerchant}
                onClick={() => onSelectMerchant?.(sp.expenseAccountName)}
                className="flex w-full items-center justify-between gap-2.5 px-4 py-3 text-left transition active:bg-black/[0.04] disabled:cursor-default dark:active:bg-white/[0.05]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
                    <Flame className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      「{sp.expenseAccountName}」開支較前 {sp.comparedCycles} 期均線飆升 +{hideAmounts ? '••' : sp.increasePct}%
                    </p>
                    <p className="truncate text-[11px] tabular-nums text-[#8E8E93]">
                      本期 {displayHkd(sp.currentCents, hideAmounts)} vs 過往均值{' '}
                      {displayHkd(sp.baselineAvgCents, hideAmounts)}
                    </p>
                  </div>
                </div>
                {onSelectMerchant && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8E8E93]" />}
              </button>
            ))}

            {report.largeOutliers.map((out) => (
              <button
                key={out.entryId}
                type="button"
                disabled={!onSelectMerchant}
                onClick={() => onSelectMerchant?.(out.merchantName)}
                className="flex w-full items-center justify-between gap-2.5 px-4 py-3 text-left transition active:bg-black/[0.04] disabled:cursor-default dark:active:bg-white/[0.05]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                    <AlertTriangle className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      大額單筆消費：{out.merchantName}
                    </p>
                    <p className="truncate text-[11px] tabular-nums text-[#8E8E93]">
                      達本期中位數（{displayHkd(out.medianCents, hideAmounts)}）之 {hideAmounts ? '••' : out.multiple} 倍
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <span className="text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(out.amountCents, hideAmounts)}
                  </span>
                  {onSelectMerchant && <ChevronRight className="h-3.5 w-3.5 text-[#8E8E93]" />}
                </div>
              </button>
            ))}
          </div>
      </div>
    </section>
  );
}
