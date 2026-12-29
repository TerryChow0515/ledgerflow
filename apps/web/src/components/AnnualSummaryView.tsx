import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Printer } from 'lucide-react';
import {
  formatHkDateTime,
  getHkDateParts,
  type AnnualSummaryResponseDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { api } from '../lib/api';
import { displayHkd } from '../lib/privacy';
import { EntityIcon } from './EntityIcon';
import { FxSummarySection } from './analytics/FxSummarySection';

interface AnnualSummaryViewProps {
  hideAmounts: boolean;
  onEditEntry: (entry: JournalEntryDto) => void;
  refreshNonce?: number;
}

const APPLE_RANK_COLORS = [
  '#007AFF',
  '#34C759',
  '#FF9500',
  '#AF52DE',
  '#FF3B30',
  '#5AC8FA',
  '#FF2D55',
  '#5856D6',
  '#FFCC00',
  '#8E8E93',
];

function buildPolylinePath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  return points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');
}

function buildAreaPath(
  points: Array<{ x: number; y: number }>,
  baselineY: number,
): string {
  if (points.length === 0) return '';
  const line = buildPolylinePath(points);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return `${line} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
}

export function AnnualSummaryView({
  hideAmounts,
  onEditEntry,
  refreshNonce = 0,
}: AnnualSummaryViewProps) {
  const [endOffset, setEndOffset] = useState(0);
  const [data, setData] = useState<AnnualSummaryResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api
      .getAnnualSummary(endOffset)
      .then((res) => {
        if (!active) return;
        setData(res);
        setSelectedIdx(res.cycles.length > 0 ? res.cycles.length - 1 : null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '無法載入年度總覽資料');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [endOffset, refreshNonce]);

  const chartGeometry = useMemo(() => {
    const cycles = data?.cycles ?? [];
    const width = 360;
    const height = 148;
    const padLeft = 14;
    const padRight = 14;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const baselineY = padTop + plotH;

    let maxVal = 0;
    for (const c of cycles) {
      maxVal = Math.max(maxVal, c.incomeCents, c.expenseCents);
    }
    const safeMax = maxVal > 0 ? maxVal : 100;

    const xFor = (idx: number) =>
      cycles.length <= 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (cycles.length - 1)) * plotW;
    const yFor = (val: number) =>
      padTop + plotH - Math.max(0, Math.min(1, val / safeMax)) * plotH;

    const incomePts = cycles.map((c, idx) => ({ x: xFor(idx), y: yFor(c.incomeCents) }));
    const expensePts = cycles.map((c, idx) => ({ x: xFor(idx), y: yFor(c.expenseCents) }));

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      baselineY,
      cycles,
      incomePts,
      expensePts,
      incomeLine: buildPolylinePath(incomePts),
      expenseLine: buildPolylinePath(expensePts),
      incomeArea: buildAreaPath(incomePts, baselineY),
      expenseArea: buildAreaPath(expensePts, baselineY),
    };
  }, [data]);

  const netWorthChart = useMemo(() => {
    const cycles = data?.cycles ?? [];
    const width = 360;
    const height = 148;
    const padLeft = 14;
    const padRight = 14;
    const padTop = 14;
    const padBottom = 26;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    const baselineY = padTop + plotH;

    const values = cycles.map((c) => c.netWorthCents ?? 0);
    let minVal = values.length > 0 ? Math.min(...values) : 0;
    let maxVal = values.length > 0 ? Math.max(...values) : 0;
    if (minVal === maxVal) {
      const pad = Math.max(10000, Math.round(Math.abs(maxVal) * 0.1));
      minVal -= pad;
      maxVal += pad;
    } else {
      const span = maxVal - minVal;
      minVal -= Math.round(span * 0.08);
      maxVal += Math.round(span * 0.08);
    }
    const span = Math.max(1, maxVal - minVal);

    const xFor = (idx: number) =>
      cycles.length <= 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (cycles.length - 1)) * plotW;
    const yFor = (val: number) =>
      padTop + plotH - ((val - minVal) / span) * plotH;

    const pts = cycles.map((c, idx) => ({
      x: xFor(idx),
      y: yFor(c.netWorthCents ?? 0),
    }));
    const zeroY = minVal <= 0 && maxVal >= 0 ? yFor(0) : null;

    return {
      width,
      height,
      padLeft,
      padRight,
      padTop,
      baselineY,
      cycles,
      pts,
      zeroY,
      line: buildPolylinePath(pts),
      area: buildAreaPath(pts, baselineY),
    };
  }, [data]);

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-14 rounded-[20px] bg-black/5 dark:bg-white/10" />
        <div className="grid grid-cols-2 gap-2.5">
          <div className="h-22 rounded-[18px] bg-black/5 dark:bg-white/10" />
          <div className="h-22 rounded-[18px] bg-black/5 dark:bg-white/10" />
          <div className="h-22 rounded-[18px] bg-black/5 dark:bg-white/10" />
          <div className="h-22 rounded-[18px] bg-black/5 dark:bg-white/10" />
        </div>
        <div className="h-56 rounded-[20px] bg-black/5 dark:bg-white/10" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="ios-card p-6 text-center text-[13px] text-[#FF3B30] dark:text-[#FF453A]">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const inspectedCycle =
    selectedIdx !== null && data.cycles[selectedIdx]
      ? data.cycles[selectedIdx]!
      : data.cycles[data.cycles.length - 1] ?? null;
  const maxCategoryCents = data.categoryRankings[0]?.spentCents ?? 0;
  const latestNetWorthCents =
    data.currentNetWorthCents ?? data.cycles[data.cycles.length - 1]?.netWorthCents ?? 0;
  const netWorthChangeCents = data.netWorthChangeCents ?? 0;
  const netWorthUp = netWorthChangeCents >= 0;

  return (
    <div className="space-y-6 animate-tab-enter">
      {/* 列印專用報表標題區塊 */}
      <div className="print-only border-b border-[#E5E5EA] pb-3">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-bold tracking-tight text-[#1D1D1F]">
              智帳通 LedgerFlow — 年度財務報表
            </h1>
            <p className="mt-1 text-[12px] text-[#6E6E73]">
              統計區間：{data.startDate} 至 {data.endDate}（近 {data.cycleCount} 個出糧週期 · 每月{' '}
              {data.paydayOfMonth} 日起算）
            </p>
          </div>
          <p className="text-[11px] tabular-nums text-[#8E8E93]">
            匯出日期：{getHkDateParts().dateKey}
          </p>
        </div>
      </div>

      {/* 1. 12 週期區間切換器 + 列印 / 匯出 PDF */}
      <div className="no-print space-y-2">
        <section className="ios-card flex items-center justify-between gap-2 px-2.5 py-2.5">
          <button
            type="button"
            disabled={loading || endOffset <= -12}
            onClick={() => setEndOffset((v) => Math.max(-12, v - 1))}
            className="flex h-11 w-11 items-center justify-center rounded-full text-[#007AFF] transition active:bg-black/[0.05] disabled:text-[#C7C7CC] dark:text-[#0A84FF] dark:disabled:text-[#48484A]"
            aria-label="上一組 12 週期"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>

          <div className="min-w-0 flex-1 text-center">
            <div className="flex items-center justify-center gap-1.5">
              <span className="text-[15px] font-semibold tracking-tight text-[#1D1D1F] dark:text-white">
                近 {data.cycleCount} 個出糧週期
              </span>
              {endOffset === 0 ? (
                <span className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                  最新年度
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setEndOffset(0)}
                  className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] active:opacity-60 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
                >
                  回最新
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[11px] tabular-nums text-[#8E8E93]">
              {data.startDate} 至 {data.endDate}（每月 {data.paydayOfMonth} 日起算）
            </p>
          </div>

          <button
            type="button"
            disabled={loading || endOffset >= 0}
            onClick={() => setEndOffset((v) => Math.min(0, v + 1))}
            className="flex h-11 w-11 items-center justify-center rounded-full text-[#007AFF] transition active:bg-black/[0.05] disabled:text-[#C7C7CC] dark:text-[#0A84FF] dark:disabled:text-[#48484A]"
            aria-label="下一組 12 週期"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </section>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#007AFF]/12 px-3.5 py-1.5 text-[12px] font-semibold text-[#007AFF] transition active:scale-95 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
          >
            <Printer className="h-3.5 w-3.5" />
            列印 / 匯出 PDF
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl bg-[#FF3B30]/10 px-4 py-2.5 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/15 dark:text-[#FF453A]">
          {error}
        </div>
      )}

      {/* 2. 年度四格核心指標 */}
      <section className="grid grid-cols-2 gap-2.5">
        <div className="ios-card p-3.5">
          <p className="text-[11px] font-medium text-[#8E8E93]">年度總收入</p>
          <p className="mt-1 truncate text-[18px] font-bold tracking-tight tabular-nums text-[#34C759] dark:text-[#30D158]">
            {displayHkd(data.totalIncomeCents, hideAmounts, { hideZeroCents: true })}
          </p>
          <p className="mt-1 text-[11px] tabular-nums text-[#8E8E93]">
            期均 {displayHkd(data.avgMonthlyIncomeCents, hideAmounts, { hideZeroCents: true })}
          </p>
        </div>

        <div className="ios-card p-3.5">
          <p className="text-[11px] font-medium text-[#8E8E93]">年度總支出</p>
          <p className="mt-1 truncate text-[18px] font-bold tracking-tight tabular-nums text-[#1D1D1F] dark:text-white">
            {displayHkd(data.totalExpenseCents, hideAmounts, { hideZeroCents: true })}
          </p>
          <p className="mt-1 text-[11px] tabular-nums text-[#8E8E93]">
            期均 {displayHkd(data.avgMonthlyExpenseCents, hideAmounts, { hideZeroCents: true })}
          </p>
        </div>

        <div className="ios-card p-3.5">
          <p className="text-[11px] font-medium text-[#8E8E93]">年度淨儲蓄</p>
          <p
            className={`mt-1 truncate text-[18px] font-bold tracking-tight tabular-nums ${
              data.netSavingsCents >= 0
                ? 'text-[#34C759] dark:text-[#30D158]'
                : 'text-[#FF3B30] dark:text-[#FF453A]'
            }`}
          >
            {displayHkd(data.netSavingsCents, hideAmounts, {
              showSign: true,
              hideZeroCents: true,
            })}
          </p>
          <p className="mt-1 text-[11px] text-[#8E8E93]">總收入 − 總支出</p>
        </div>

        <div className="ios-card p-3.5">
          <p className="text-[11px] font-medium text-[#8E8E93]">年度儲蓄率</p>
          <p
            className={`mt-1 truncate text-[18px] font-bold tracking-tight tabular-nums ${
              data.savingsRatePercent === null
                ? 'text-[#8E8E93]'
                : data.savingsRatePercent >= 20
                  ? 'text-[#34C759] dark:text-[#30D158]'
                  : data.savingsRatePercent >= 0
                    ? 'text-[#007AFF] dark:text-[#0A84FF]'
                    : 'text-[#FF3B30] dark:text-[#FF453A]'
            }`}
          >
            {hideAmounts ? '••%' : data.savingsRatePercent !== null ? `${data.savingsRatePercent}%` : '--'}
          </p>
          <p className="mt-1 text-[11px] text-[#8E8E93]">淨儲蓄 ÷ 總收入</p>
        </div>
      </section>

      {/* 3. 12 週期收入／支出雙線趨勢曲線 */}
      <section>
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            12 週期收支走勢曲線
          </h2>
          <div className="flex items-center gap-3 text-[11px] font-medium text-[#8E8E93]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#34C759] dark:bg-[#30D158]" />
              收入
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]" />
              支出
            </span>
          </div>
        </div>

        <div className="ios-card p-4">
          {inspectedCycle && (
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#F2F2F7] px-3 py-2 text-[11px] dark:bg-[#2C2C2E]">
              <span className="font-semibold text-[#1D1D1F] dark:text-white">
                {inspectedCycle.cycleLabel}
              </span>
              <div className="flex flex-wrap items-center gap-2.5 tabular-nums">
                <span className="text-[#34C759] dark:text-[#30D158]">
                  收 {displayHkd(inspectedCycle.incomeCents, hideAmounts, { hideZeroCents: true })}
                </span>
                <span className="text-[#007AFF] dark:text-[#0A84FF]">
                  支 {displayHkd(inspectedCycle.expenseCents, hideAmounts, { hideZeroCents: true })}
                </span>
                {inspectedCycle.savingsRatePercent !== null && (
                  <span className="font-semibold text-[#6E6E73] dark:text-[#98989D]">
                    儲蓄率 {hideAmounts ? '••%' : `${inspectedCycle.savingsRatePercent}%`}
                  </span>
                )}
              </div>
            </div>
          )}

          <svg
            viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
            className="w-full overflow-visible"
          >
            <defs>
              <linearGradient id="annualIncomeFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#34C759" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#34C759" stopOpacity="0.0" />
              </linearGradient>
              <linearGradient id="annualExpenseFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#007AFF" stopOpacity="0.20" />
                <stop offset="100%" stopColor="#007AFF" stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {/* Baseline & Grid */}
            {[0, 0.5, 1].map((frac) => {
              const y =
                chartGeometry.padTop +
                (chartGeometry.baselineY - chartGeometry.padTop) * frac;
              return (
                <line
                  key={frac}
                  x1={chartGeometry.padLeft}
                  x2={chartGeometry.width - chartGeometry.padRight}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeDasharray="3 3"
                  className="text-black/[0.08] dark:text-white/[0.1]"
                />
              );
            })}

            {chartGeometry.incomeArea && (
              <path d={chartGeometry.incomeArea} fill="url(#annualIncomeFill)" />
            )}
            {chartGeometry.expenseArea && (
              <path d={chartGeometry.expenseArea} fill="url(#annualExpenseFill)" />
            )}

            {chartGeometry.incomeLine && (
              <path
                d={chartGeometry.incomeLine}
                fill="none"
                stroke="#34C759"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {chartGeometry.expenseLine && (
              <path
                d={chartGeometry.expenseLine}
                fill="none"
                stroke="#007AFF"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {chartGeometry.cycles.map((c, idx) => {
              const incPt = chartGeometry.incomePts[idx];
              const expPt = chartGeometry.expensePts[idx];
              const isSelected = selectedIdx === idx;
              const showLabel = idx % 2 === 0 || idx === chartGeometry.cycles.length - 1;
              return (
                <g
                  key={c.cycleKey}
                  className="cursor-pointer"
                  onClick={() => setSelectedIdx(idx)}
                >
                  {isSelected && expPt && (
                    <line
                      x1={expPt.x}
                      x2={expPt.x}
                      y1={chartGeometry.padTop}
                      y2={chartGeometry.baselineY}
                      stroke="#007AFF"
                      strokeOpacity="0.3"
                      strokeWidth="1.5"
                    />
                  )}
                  {incPt && (
                    <circle
                      cx={incPt.x}
                      cy={incPt.y}
                      r={isSelected ? 4 : 2.5}
                      fill="#34C759"
                      stroke="#FFFFFF"
                      strokeWidth="1.2"
                    />
                  )}
                  {expPt && (
                    <circle
                      cx={expPt.x}
                      cy={expPt.y}
                      r={isSelected ? 4 : 2.5}
                      fill="#007AFF"
                      stroke="#FFFFFF"
                      strokeWidth="1.2"
                    />
                  )}
                  {/* Invisible wide tap target */}
                  {expPt && (
                    <rect
                      x={expPt.x - 13}
                      y={chartGeometry.padTop}
                      width="26"
                      height={chartGeometry.baselineY - chartGeometry.padTop + 18}
                      fill="transparent"
                    />
                  )}
                  {showLabel && expPt && (
                    <text
                      x={expPt.x}
                      y={chartGeometry.height - 6}
                      textAnchor="middle"
                      fontSize="9"
                      fill={isSelected ? '#007AFF' : '#8E8E93'}
                      fontWeight={isSelected ? '700' : '500'}
                    >
                      {c.shortLabel}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          <p className="no-print mt-1 text-center text-[11px] text-[#8E8E93]">
            點擊曲線上任意節點可檢視該週期收入、支出與儲蓄率
          </p>
        </div>
      </section>

      {/* 3.5 總資產淨值走勢 (12 週期 Net Worth Curve) */}
      <section>
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            總資產淨值走勢
          </h2>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
              netWorthUp
                ? 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                : 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
            }`}
          >
            12 期變化{' '}
            {displayHkd(netWorthChangeCents, hideAmounts, {
              showSign: true,
              hideZeroCents: true,
            })}
          </span>
        </div>

        <div className="ios-card p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-[11px] font-medium text-[#8E8E93]">期末總資產淨值（全部資產 − 卡數）</p>
              <p className="mt-0.5 text-[22px] font-bold tracking-tight tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(latestNetWorthCents, hideAmounts)}
              </p>
            </div>
            {inspectedCycle && (
              <div className="rounded-2xl bg-[#F2F2F7] px-3 py-1.5 text-right text-[11px] dark:bg-[#2C2C2E]">
                <p className="font-semibold text-[#6E6E73] dark:text-[#98989D]">
                  {inspectedCycle.cycleLabel} 期末
                </p>
                <p className="font-bold tabular-nums text-[#5856D6] dark:text-[#5E5CE6]">
                  {displayHkd(inspectedCycle.netWorthCents ?? 0, hideAmounts)}
                </p>
              </div>
            )}
          </div>

          <svg
            viewBox={`0 0 ${netWorthChart.width} ${netWorthChart.height}`}
            className="w-full overflow-visible"
          >
            <defs>
              <linearGradient id="annualNetWorthFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#5856D6" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#5856D6" stopOpacity="0.0" />
              </linearGradient>
            </defs>

            {[0, 0.5, 1].map((frac) => {
              const y =
                netWorthChart.padTop +
                (netWorthChart.baselineY - netWorthChart.padTop) * frac;
              return (
                <line
                  key={frac}
                  x1={netWorthChart.padLeft}
                  x2={netWorthChart.width - netWorthChart.padRight}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeDasharray="3 3"
                  className="text-black/[0.08] dark:text-white/[0.1]"
                />
              );
            })}

            {netWorthChart.zeroY !== null && (
              <line
                x1={netWorthChart.padLeft}
                x2={netWorthChart.width - netWorthChart.padRight}
                y1={netWorthChart.zeroY}
                y2={netWorthChart.zeroY}
                stroke="#8E8E93"
                strokeOpacity="0.45"
                strokeWidth="1"
              />
            )}

            {netWorthChart.area && (
              <path d={netWorthChart.area} fill="url(#annualNetWorthFill)" />
            )}

            {netWorthChart.line && (
              <path
                d={netWorthChart.line}
                fill="none"
                stroke="#5856D6"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {netWorthChart.cycles.map((c, idx) => {
              const pt = netWorthChart.pts[idx];
              const isSelected = selectedIdx === idx;
              const showLabel = idx % 2 === 0 || idx === netWorthChart.cycles.length - 1;
              if (!pt) return null;
              return (
                <g
                  key={c.cycleKey}
                  className="cursor-pointer"
                  onClick={() => setSelectedIdx(idx)}
                >
                  {isSelected && (
                    <line
                      x1={pt.x}
                      x2={pt.x}
                      y1={netWorthChart.padTop}
                      y2={netWorthChart.baselineY}
                      stroke="#5856D6"
                      strokeOpacity="0.3"
                      strokeWidth="1.5"
                    />
                  )}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 4.2 : 2.6}
                    fill="#5856D6"
                    stroke="#FFFFFF"
                    strokeWidth="1.2"
                  />
                  <rect
                    x={pt.x - 13}
                    y={netWorthChart.padTop}
                    width="26"
                    height={netWorthChart.baselineY - netWorthChart.padTop + 18}
                    fill="transparent"
                  />
                  {showLabel && (
                    <text
                      x={pt.x}
                      y={netWorthChart.height - 6}
                      textAnchor="middle"
                      fontSize="9"
                      fill={isSelected ? '#5856D6' : '#8E8E93'}
                      fontWeight={isSelected ? '700' : '500'}
                    >
                      {c.shortLabel}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          <p className="no-print mt-1 text-center text-[11px] text-[#8E8E93]">
            點擊節點可檢視各期末總資產淨值（轉帳還卡數不會造成淨資產虛增或虛減）
          </p>
        </div>
      </section>

      {/* 3.8 年度外幣消費彙總 */}
      <FxSummarySection
        items={data.foreignCurrencySummary ?? []}
        hideAmounts={hideAmounts}
        periodLabel={`近 ${data.cycleCount} 週期`}
      />

      {/* 4. 年度分類開支排行 */}
      <section>
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            年度分類開支排行
          </h2>
          <span className="text-[12px] text-[#8E8E93]">佔比 / 期均</span>
        </div>

        <div className="ios-card p-4">
          {data.categoryRankings.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-[#8E8E93]">
              此 12 週期內暫無計入收支的消費紀錄
            </p>
          ) : (
            <div className="space-y-3">
              {data.categoryRankings.map((cat, idx) => {
                const color = APPLE_RANK_COLORS[idx % APPLE_RANK_COLORS.length]!;
                const barWidth =
                  maxCategoryCents > 0
                    ? Math.max(4, Math.round((cat.spentCents / maxCategoryCents) * 100))
                    : 0;
                return (
                  <div key={cat.expenseAccountId} className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <EntityIcon icon={cat.icon} size={15} className="lf-accent-text" />
                        <span className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                          {cat.expenseAccountName}
                        </span>
                        <span className="text-[11px] text-[#8E8E93]">{cat.txCount} 筆</span>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <span className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                          {displayHkd(cat.spentCents, hideAmounts, { hideZeroCents: true })}
                        </span>
                        <span className="ml-1.5 text-[11px] text-[#8E8E93]">
                          {hideAmounts ? '••%' : `${cat.percentage}%`}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
                        <div
                          className="h-full rounded-full transition-colors"
                          style={{ width: `${barWidth}%`, backgroundColor: color }}
                        />
                      </div>
                      <span className="shrink-0 text-[10px] tabular-nums text-[#8E8E93]">
                        期均 {displayHkd(cat.avgPerCycleCents, hideAmounts, { hideZeroCents: true })}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 5. 年度十大單筆消費 */}
      <section>
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            年度十大單筆消費
          </h2>
          <span className="text-[12px] text-[#8E8E93]">點擊可編輯</span>
        </div>

        <div className="ios-card overflow-hidden">
          {data.largestExpenses.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-[#8E8E93]">
              此 12 週期內暫無消費紀錄
            </p>
          ) : (
            data.largestExpenses.map((entry, idx) => {
              const expLines = entry.lines.filter((l) => l.accountKind === 'expense');
              const catLabel = entry.isSplit
                ? `拆帳 (${expLines.length}項)`
                : expLines[0]?.accountName ?? '待分類';
              const payLine = entry.lines.find(
                (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
              );

              return (
                <div key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onEditEntry(entry)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition active:bg-black/[0.04] dark:active:bg-white/[0.05]"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${
                          idx < 3
                            ? 'bg-[#FF9500]/15 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                            : 'bg-[#F2F2F7] text-[#8E8E93] dark:bg-[#2C2C2E]'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                          {entry.merchantName}
                        </p>
                        <p className="mt-0.5 truncate text-[12px] text-[#8E8E93]">
                          {catLabel}
                          {payLine ? ` · ${payLine.accountName}` : ''} ·{' '}
                          {formatHkDateTime(entry.occurredAt)}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="text-[14px] font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                        {displayHkd(entry.amountCents, hideAmounts)}
                      </span>
                      <ChevronRight className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
                    </div>
                  </button>
                  {idx < data.largestExpenses.length - 1 && (
                    <div className="ml-[56px] border-b border-black/[0.06] dark:border-white/[0.08]" />
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
