import { useEffect, useState } from 'react';
import { Award, Check, Copy } from 'lucide-react';
import {
  computeAnnualMilestonesReport,
  formatAnnualSummaryText,
  type AnnualHighlightsReport,
} from '../../lib/annual-milestones';
import { loadVault } from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd, displayPercent, maskAmountsInText } from '../../lib/privacy';
import { IconBadge } from '../EntityIcon';

interface AnnualMilestonesCardProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function AnnualMilestonesCard({
  hideAmounts,
  refreshNonce = 0,
}: AnnualMilestonesCardProps) {
  const [report, setReport] = useState<AnnualHighlightsReport | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setReport(computeAnnualMilestonesReport(vault));
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  if (!report) return null;

  const fmt = (cents: number) => displayHkd(cents, hideAmounts, { hideZeroCents: true });

  async function handleCopySummary() {
    if (!report) return;
    try {
      const text = formatAnnualSummaryText(report, hideAmounts);
      await navigator.clipboard.writeText(text);
      triggerHaptic('success');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[14px] font-bold text-[#1D1D1F] dark:text-white">
            <Award className="h-4 w-4 text-[#FF9500] dark:text-[#FF9F0A]" />
            {report.year} 年度成績表與理財勳章
          </h3>
          <p className="mt-0.5 text-[11px] text-[#8E8E93]">
            已解鎖 {report.unlockedCount} / {report.totalMilestones} 枚正向習慣勳章
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleCopySummary()}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#007AFF]/12 px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] transition active:scale-[0.97] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? '已複製摘要' : '複製成績表'}
        </button>
      </div>

      {/* Highlights Grid */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-[#F2F2F7]/85 p-2.5 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">全年淨儲蓄</p>
          <p
            className={`mt-0.5 text-[13px] font-bold tabular-nums ${
              report.netSavingsCents >= 0
                ? 'text-[#248A3D] dark:text-[#30D158]'
                : 'text-[#D70015] dark:text-[#FF453A]'
            }`}
          >
            {fmt(report.netSavingsCents)}
            {report.savingsRatePct !== null
              ? `（${displayPercent(report.savingsRatePct, hideAmounts)}）`
              : ''}
          </p>
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/85 p-2.5 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">最常幫襯商戶</p>
          <p className="mt-0.5 truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
            {report.topMerchant
              ? `${report.topMerchant.name}（${report.topMerchant.count}次）`
              : '尚待累積'}
          </p>
        </div>
      </div>

      {report.mostFrugalMonth && (
        <p className="rounded-xl bg-[#34C759]/10 px-3 py-2 text-[11px] font-medium text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
          {report.year} 年最慳錢月份係 <strong>{report.mostFrugalMonth.monthLabel}</strong>（全月僅支出{' '}
          {fmt(report.mostFrugalMonth.expenseCents)}）！
        </p>
      )}

      {/* Positive Milestones List */}
      <div className="space-y-1.5">
        {report.milestones.map((m) => (
          <div
            key={m.id}
            className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 transition ${
              m.unlocked
                ? 'bg-[#34C759]/10 dark:bg-[#30D158]/16'
                : 'bg-[#F2F2F7]/70 opacity-75 dark:bg-[#2C2C2E]/70'
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <IconBadge icon={m.icon} size="sm" tone="accent" />
              <div className="min-w-0">
                <p className="truncate text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  {m.title}
                </p>
                <p className="truncate text-[10px] text-[#8E8E93]">{m.subtitle}</p>
              </div>
            </div>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                m.unlocked
                  ? 'bg-[#34C759]/18 text-[#248A3D] dark:bg-[#30D158]/25 dark:text-[#30D158]'
                  : 'bg-black/[0.06] text-[#8E8E93] dark:bg-white/[0.08] dark:text-[#AEAEB2]'
              }`}
            >
              {m.unlocked
                ? `已達成 · ${maskAmountsInText(m.progressText, hideAmounts)}`
                : maskAmountsInText(m.progressText, hideAmounts)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
