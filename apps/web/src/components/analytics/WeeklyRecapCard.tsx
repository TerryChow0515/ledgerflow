import { useEffect, useState } from 'react';
import { CalendarDays, Check, Copy } from 'lucide-react';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd, displayPercent } from '../../lib/privacy';
import {
  computeWeeklyRecap,
  formatWeeklyRecapShareText,
  type WeeklyRecapSummary,
} from '../../lib/weekly-recap';

interface WeeklyRecapCardProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function WeeklyRecapCard({ hideAmounts, refreshNonce = 0 }: WeeklyRecapCardProps) {
  const [recap, setRecap] = useState<WeeklyRecapSummary | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      setRecap(computeWeeklyRecap(vault.entries));
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  if (!recap || recap.entryCount === 0) {
    return null;
  }

  async function handleCopy() {
    if (!recap) return;
    const text = formatWeeklyRecapShareText(recap, hideAmounts);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <section className="ios-card lf-card-rise space-y-2.5 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
            <CalendarDays className="h-4 w-4" />
          </span>
          <div>
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              本週 1 分鐘正向週報
            </h3>
            <p className="text-[11px] tabular-nums text-[#8E8E93]">
              {recap.weekStartDate.slice(5)} 至 {recap.weekEndDate.slice(5)} · 共 {recap.entryCount} 筆紀錄
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#767680]/12 px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] transition active:scale-95 dark:bg-[#767680]/28 dark:text-white"
        >
          {copied ? <Check className="h-3 w-3 text-[#34C759]" /> : <Copy className="h-3 w-3" />}
          {copied ? '已複製' : '複製摘要'}
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-[#F2F2F7]/75 px-2.5 py-2 dark:bg-black/30">
          <p className="text-[10px] text-[#8E8E93]">近 7 日支出</p>
          <p className="mt-0.5 truncate text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
            {displayHkd(recap.thisWeekExpenseCents, hideAmounts, {
              showPrefix: false,
              hideZeroCents: true,
            })}
          </p>
          {recap.expenseDeltaPct !== null && (
            <p
              className={`text-[10px] font-semibold tabular-nums ${
                recap.expenseDeltaPct <= 0
                  ? 'text-[#34C759] dark:text-[#30D158]'
                  : 'text-[#FF3B30] dark:text-[#FF453A]'
              }`}
            >
              {recap.expenseDeltaPct > 0 && !hideAmounts ? '+' : ''}
              {displayPercent(recap.expenseDeltaPct, hideAmounts)} vs 上週
            </p>
          )}
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/75 px-2.5 py-2 dark:bg-black/30">
          <p className="text-[10px] text-[#8E8E93]">零消費日</p>
          <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#34C759] dark:text-[#30D158]">
            {recap.noSpendDays} / 7 日
          </p>
          <p className="text-[10px] text-[#8E8E93]">🌿 自律打卡</p>
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/75 px-2.5 py-2 dark:bg-black/30">
          <p className="text-[10px] text-[#8E8E93]">最大開支</p>
          <p className="mt-0.5 truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
            {recap.topCategoryName ?? '—'}
          </p>
          <p className="truncate text-[10px] tabular-nums text-[#8E8E93]">
            {recap.topCategoryName
              ? displayHkd(recap.topCategoryCents, hideAmounts, {
                  showPrefix: false,
                  hideZeroCents: true,
                })
              : '暫無支出'}
          </p>
        </div>
      </div>

      <p className="rounded-xl bg-[#34C759]/10 px-3 py-2 text-[12px] font-medium text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]">
        {recap.cheerMessage}
      </p>
    </section>
  );
}
