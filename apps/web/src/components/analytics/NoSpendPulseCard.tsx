import { useEffect, useState } from 'react';
import {
  computeNoSpendStatsFromEntries,
  type NoSpendWeeklyPulse,
} from '../../lib/cashflow-guard';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd } from '../../lib/privacy';

interface NoSpendPulseCardProps {
  cycleStartDate: string;
  cycleEndDate: string;
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function NoSpendPulseCard({
  cycleStartDate,
  cycleEndDate,
  hideAmounts,
  refreshNonce = 0,
}: NoSpendPulseCardProps) {
  const [pulse, setPulse] = useState<NoSpendWeeklyPulse | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setPulse(computeNoSpendStatsFromEntries(vault.entries, cycleStartDate, cycleEndDate));
    });
    return () => {
      active = false;
    };
  }, [cycleStartDate, cycleEndDate, refreshNonce]);

  if (!pulse || pulse.elapsedDays === 0) return null;

  return (
    <section className="ios-card flex items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
            {pulse.positiveBadge}
          </span>
          <span className="text-[11px] tabular-nums text-[#8E8E93]">
            佔本期 {pulse.noSpendRatePct}%（{pulse.noSpendDaysCount}/{pulse.elapsedDays} 日）
          </span>
        </div>
        <p className="mt-1 text-[11px] tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
          近 7 日消費 {displayHkd(pulse.last7DaysSpentCents, hideAmounts, { hideZeroCents: true })} · 本期日均{' '}
          {displayHkd(pulse.cycleDailyAvgCents, hideAmounts, { hideZeroCents: true })}
        </p>
      </div>
    </section>
  );
}
