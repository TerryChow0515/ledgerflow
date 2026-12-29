import { useEffect, useState } from 'react';
import { Flame, TrendingUp } from 'lucide-react';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';
import {
  computeSavingsRateTrend,
  type SavingsRateTrendReport,
} from '../../lib/savings-rate-trend';

interface SavingsRateTrendCardProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function SavingsRateTrendCard({
  hideAmounts,
  refreshNonce = 0,
}: SavingsRateTrendCardProps) {
  const [report, setReport] = useState<SavingsRateTrendReport | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setReport(computeSavingsRateTrend(vault, { months: 6 }));
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  if (!report) return null;

  const badgeCls =
    report.gradeTone === 'good'
      ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
      : report.gradeTone === 'warn'
        ? 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
        : 'bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]';

  const maxAbsRate = Math.max(
    30,
    ...report.points.map((p) => Math.min(100, Math.abs(p.savingsRatePct ?? 0))),
  );

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[14px] font-bold text-[#1D1D1F] dark:text-white">
            <TrendingUp className="h-4 w-4 text-[#34C759] dark:text-[#30D158]" />
            近 6 期儲蓄率趨勢
          </h3>
          <p className="mt-0.5 text-[11px] text-[#8E8E93]">
            儲蓄率 = (月收入 − 月淨支出) ÷ 月收入
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${badgeCls}`}>
          {report.gradeLabel}
        </span>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-[#F2F2F7]/85 px-2.5 py-2 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">6 期平均儲蓄率</p>
          <p className="mt-0.5 text-[15px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
            {hideAmounts ? '••%' : report.avgSavingsRatePct !== null ? `${report.avgSavingsRatePct}%` : '—'}
          </p>
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/85 px-2.5 py-2 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">連續正儲蓄</p>
          <p className="mt-0.5 flex items-center gap-1 text-[15px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
            {report.positiveStreakCount > 0 && (
              <Flame className="h-3.5 w-3.5 text-[#FF9500]" />
            )}
            {report.positiveStreakCount} 期
          </p>
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/85 px-2.5 py-2 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">最佳月份</p>
          <p className="mt-0.5 truncate text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
            {report.bestPoint && report.bestPoint.savingsRatePct !== null
              ? hideAmounts
                ? `${report.bestPoint.shortLabel} (••%)`
                : `${report.bestPoint.shortLabel} (${report.bestPoint.savingsRatePct}%)`
              : '—'}
          </p>
        </div>
      </div>

      {/* 6-Cycle Bar Chart */}
      <div className="grid grid-cols-6 items-end gap-2 pt-2">
        {report.points.map((pt) => {
          const rate = pt.savingsRatePct;
          const isPositive = rate !== null && rate >= 0;
          const barPct =
            rate === null
              ? 6
              : Math.max(10, Math.min(100, Math.round((Math.abs(rate) / maxAbsRate) * 100)));

          return (
            <div key={pt.cycleKey} className="flex flex-col items-center gap-1">
              <span
                className={`text-[10px] font-bold tabular-nums ${
                  rate === null
                    ? 'text-[#8E8E93]'
                    : isPositive
                      ? 'text-[#248A3D] dark:text-[#30D158]'
                      : 'text-[#D70015] dark:text-[#FF453A]'
                }`}
              >
                {rate === null ? '—' : hideAmounts ? '••%' : `${Math.round(rate)}%`}
              </span>
              <div className="flex h-20 w-full items-end justify-center rounded-xl bg-[#F2F2F7]/70 p-1 dark:bg-[#2C2C2E]/70">
                <div
                  style={{ height: `${barPct}%` }}
                  title={`${pt.shortLabel}：淨儲蓄 ${displayHkd(pt.netSavingsCents, hideAmounts)}`}
                  className={`w-full rounded-lg transition-colors ${
                    rate === null
                      ? 'bg-[#C7C7CC]/50 dark:bg-[#48484A]/60'
                      : isPositive
                        ? 'bg-[#34C759] dark:bg-[#30D158]'
                        : 'bg-[#FF3B30] dark:bg-[#FF453A]'
                  }`}
                />
              </div>
              <span className="text-[10px] font-medium text-[#6E6E73] dark:text-[#AEAEB2]">
                {pt.shortLabel}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
