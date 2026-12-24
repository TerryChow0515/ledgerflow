import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Landmark } from 'lucide-react';
import { loadVault } from '../../lib/local-engine/vault-store';
import {
  computeNetWorthTrend,
  type NetWorthTrendReport,
} from '../../lib/net-worth-trend';
import { displayHkd } from '../../lib/privacy';

interface NetWorthTrendCardProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function NetWorthTrendCard({
  hideAmounts,
  refreshNonce = 0,
}: NetWorthTrendCardProps) {
  const [months, setMonths] = useState<6 | 12>(6);
  const [metric, setMetric] = useState<'netWorth' | 'liquid'>('netWorth');
  const [report, setReport] = useState<NetWorthTrendReport | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const gradId = useId().replace(/:/g, '');

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      const next = computeNetWorthTrend(vault, { months });
      setReport(next);
      setSelectedIdx(next.points.length - 1);
    });
    return () => {
      active = false;
    };
  }, [months, refreshNonce]);

  const chartGeom = useMemo(() => {
    if (!report || report.points.length === 0) return null;
    const width = 320;
    const height = 118;
    const padX = 16;
    const padTop = 14;
    const padBottom = 22;
    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;

    const values = report.points.map((p) =>
      metric === 'netWorth' ? p.netWorthCents : p.liquidAssetsCents,
    );
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const span = maxVal - minVal;

    const coords = report.points.map((pt, idx) => {
      const val = values[idx]!;
      const x =
        report.points.length === 1
          ? width / 2
          : padX + (idx / (report.points.length - 1)) * plotW;
      const normY = span === 0 ? 0.5 : (val - minVal) / span;
      const y = padTop + plotH - normY * plotH;
      return { x, y, val, pt };
    });

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const baselineY = padTop + plotH;
    const areaPath = `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${baselineY} L ${coords[0]!.x.toFixed(1)} ${baselineY} Z`;

    return { width, height, coords, linePath, areaPath };
  }, [report, metric]);

  if (!report || !chartGeom) return null;

  const activeIndex =
    selectedIdx !== null && selectedIdx >= 0 && selectedIdx < report.points.length
      ? selectedIdx
      : report.points.length - 1;
  const activePoint = report.points[activeIndex]!;
  const isUp = report.periodDeltaCents >= 0;
  const strokeColor = metric === 'netWorth' ? '#007AFF' : '#34C759';

  return (
    <section className="ios-card space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[14px] font-bold text-[#1D1D1F] dark:text-white">
            <Landmark className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
            淨資產與存款成長曲線
          </h3>
          <p className="mt-0.5 text-[11px] text-[#8E8E93]">
            點擊月份節點可檢視當期存款與卡數水位
          </p>
        </div>

        <div className="flex items-center gap-1">
          <div className="ios-segmented inline-flex text-[10px] font-bold">
            {([6, 12] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMonths(m)}
                className={`px-2 py-0.5 transition ${
                  months === m
                    ? 'ios-segmented-item-active'
                    : 'text-[#6E6E73] dark:text-[#98989D]'
                }`}
              >
                近{m}期
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 主指標切換膠囊 + 區間增減 */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="mb-1 inline-flex gap-1 rounded-full bg-[#F2F2F7] p-0.5 text-[10.5px] font-semibold dark:bg-[#2C2C2E]">
            <button
              type="button"
              onClick={() => setMetric('netWorth')}
              className={`rounded-full px-2.5 py-0.5 transition ${
                metric === 'netWorth'
                  ? 'bg-white text-[#007AFF] shadow-2xs dark:bg-[#1C1C1E] dark:text-[#64D2FF]'
                  : 'text-[#6E6E73] dark:text-[#AEAEB2]'
              }`}
            >
              總資產淨值
            </button>
            <button
              type="button"
              onClick={() => setMetric('liquid')}
              className={`rounded-full px-2.5 py-0.5 transition ${
                metric === 'liquid'
                  ? 'bg-white text-[#248A3D] shadow-2xs dark:bg-[#1C1C1E] dark:text-[#30D158]'
                  : 'text-[#6E6E73] dark:text-[#AEAEB2]'
              }`}
            >
              流動銀行存款
            </button>
          </div>
          <p className="text-[22px] font-bold leading-tight tracking-tight tabular-nums text-[#1D1D1F] dark:text-white">
            {displayHkd(
              metric === 'netWorth'
                ? activePoint.netWorthCents
                : activePoint.liquidAssetsCents,
              hideAmounts,
            )}
          </p>
        </div>

        <div className="text-right">
          <span
            className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
              isUp
                ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                : 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
            }`}
          >
            {isUp ? (
              <ArrowUpRight className="h-3.5 w-3.5" />
            ) : (
              <ArrowDownRight className="h-3.5 w-3.5" />
            )}
            {displayHkd(report.periodDeltaCents, hideAmounts, { showSign: true })}
            {!hideAmounts && report.periodDeltaPct !== null ? ` (${report.periodDeltaPct > 0 ? '+' : ''}${report.periodDeltaPct}%)` : ''}
          </span>
          <p className="mt-0.5 text-[10px] text-[#8E8E93]">
            近 {months} 期淨值變化
          </p>
        </div>
      </div>

      {/* Apple HIG 漸層面積折線圖 */}
      <div className="rounded-2xl bg-[#F2F2F7]/70 px-2 pt-2 pb-1 dark:bg-[#2C2C2E]/65">
        <svg
          viewBox={`0 0 ${chartGeom.width} ${chartGeom.height}`}
          className="h-32 w-full overflow-visible"
          role="img"
          aria-label="淨資產與存款成長折線圖"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
            </linearGradient>
          </defs>
          <path d={chartGeom.areaPath} fill={`url(#${gradId})`} />
          <path
            d={chartGeom.linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {chartGeom.coords.map((c, idx) => {
            const isSelected = idx === activeIndex;
            const showLabel =
              months === 6 || idx % 2 === 0 || idx === chartGeom.coords.length - 1;
            return (
              <g
                key={c.pt.cycleKey}
                className="cursor-pointer"
                onClick={() => setSelectedIdx(idx)}
              >
                <circle cx={c.x} cy={c.y} r={14} fill="transparent" />
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isSelected ? 5 : 3.2}
                  fill={isSelected ? strokeColor : '#FFFFFF'}
                  stroke={strokeColor}
                  strokeWidth={isSelected ? 2.5 : 2}
                />
                {showLabel && (
                  <text
                    x={c.x}
                    y={chartGeom.height - 4}
                    textAnchor="middle"
                    className={`text-[9.5px] ${
                      isSelected
                        ? 'fill-[#1D1D1F] font-bold dark:fill-white'
                        : 'fill-[#8E8E93] font-medium'
                    }`}
                  >
                    {c.pt.shortLabel}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* 選中週期三欄明細 */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-[#F2F2F7]/85 px-2 py-1.5 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">{activePoint.shortLabel} 流動存款</p>
          <p className="mt-0.5 truncate text-[12.5px] font-bold tabular-nums text-[#248A3D] dark:text-[#30D158]">
            {displayHkd(activePoint.liquidAssetsCents, hideAmounts, { hideZeroCents: true })}
          </p>
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/85 px-2 py-1.5 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">{activePoint.shortLabel} 定期／投資</p>
          <p className="mt-0.5 truncate text-[12.5px] font-bold tabular-nums text-[#5856D6] dark:text-[#A5A4FF]">
            {displayHkd(activePoint.nonLiquidAssetsCents, hideAmounts, { hideZeroCents: true })}
          </p>
        </div>
        <div className="rounded-xl bg-[#F2F2F7]/85 px-2 py-1.5 dark:bg-[#2C2C2E]">
          <p className="text-[10px] text-[#8E8E93]">{activePoint.shortLabel} 未還卡數</p>
          <p
            className={`mt-0.5 truncate text-[12.5px] font-bold tabular-nums ${
              activePoint.creditDebtCents > 0
                ? 'text-[#FF3B30] dark:text-[#FF453A]'
                : 'text-[#1D1D1F] dark:text-white'
            }`}
          >
            {displayHkd(activePoint.creditDebtCents, hideAmounts, { hideZeroCents: true })}
          </p>
        </div>
      </div>
    </section>
  );
}
