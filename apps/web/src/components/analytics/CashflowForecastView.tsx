import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, CheckCircle2, HeartPulse, TrendingDown, TrendingUp } from 'lucide-react';
import {
  compute30DayCashflowForecast,
  type CashflowForecastResult,
} from '../../lib/cashflow-forecast';
import {
  computeUpcomingBillGuard,
  type UpcomingBillGuardReport,
} from '../../lib/cashflow-guard';
import { loadVault } from '../../lib/local-engine/vault-store';
import { displayHkd, maskAmountsInText } from '../../lib/privacy';

function maskHealthDetail(detail: string, hideAmounts: boolean): string {
  if (!hideAmounts) return detail;
  const masked = detail
    .replace(/進度指數\s*\d+(?:\.\d+)?x/g, '進度指數 ••x')
    .replace(/可覆蓋約\s*\d+(?:\.\d+)?\s*個月開支/g, '可覆蓋約 •• 個月開支');
  return maskAmountsInText(masked, true);
}

interface CashflowForecastViewProps {
  hideAmounts: boolean;
  refreshNonce?: number;
}

export function CashflowForecastView({
  hideAmounts,
  refreshNonce = 0,
}: CashflowForecastViewProps) {
  const [forecast, setForecast] = useState<CashflowForecastResult | null>(null);
  const [billGuard, setBillGuard] = useState<UpcomingBillGuardReport | null>(null);
  const [selectedDayIndex, setSelectedDayIndex] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void loadVault().then((vault) => {
      if (!active) return;
      const res = compute30DayCashflowForecast(vault);
      setForecast(res);
      setBillGuard(computeUpcomingBillGuard(vault, { horizonDays: 14 }));
      // 預設聚焦首個有事件或最低餘額的日子
      const firstEventDay = res.points.find((p) => p.events.length > 0)?.dayIndex;
      setSelectedDayIndex(firstEventDay ?? 0);
    });
    return () => {
      active = false;
    };
  }, [refreshNonce]);

  const chart = useMemo(() => {
    if (!forecast || forecast.points.length === 0) return null;
    const width = 340;
    const height = 152;
    const padL = 12;
    const padR = 12;
    const padT = 18;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const vals = forecast.points.map((p) => p.projectedLiquidCents);
    const minVal = Math.min(0, ...vals);
    const maxVal = Math.max(100_000, ...vals);
    const span = Math.max(1, maxVal - minVal);

    const toX = (idx: number) => padL + (idx / (forecast.points.length - 1)) * plotW;
    const toY = (val: number) => padT + ((maxVal - val) / span) * plotH;

    const coords = forecast.points.map((pt) => ({
      ...pt,
      x: toX(pt.dayIndex),
      y: toY(pt.projectedLiquidCents),
    }));

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const zeroY = toY(0);
    const areaPath = `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${coords[0]!.x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    return { width, height, padT, plotH, zeroY, coords, linePath, areaPath };
  }, [forecast]);

  if (!forecast || !chart) {
    return <div className="h-64 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />;
  }

  const inspected =
    selectedDayIndex !== null ? forecast.points[selectedDayIndex] ?? forecast.points[0]! : forecast.points[0]!;
  const upcomingEvents = forecast.points.flatMap((p) =>
    p.events.map((ev) => ({ ...ev, dateKey: p.dateKey, shortLabel: p.shortLabel, dayIndex: p.dayIndex })),
  );

  const ringRadius = 32;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringOffset = ringCirc * (1 - forecast.healthScore / 100);
  const scoreColor =
    forecast.healthScore >= 85
      ? '#34C759'
      : forecast.healthScore >= 68
        ? '#007AFF'
        : forecast.healthScore >= 50
          ? '#FF9500'
          : '#FF3B30';

  return (
    <div className="space-y-4 animate-tab-enter">
      {/* v6.4: 未來 14 日自動扣帳防透支雷達 */}
      {billGuard && billGuard.items.length > 0 && (
        <section
          className={`space-y-2 rounded-[20px] border p-3.5 ${
            billGuard.isSafe
              ? 'border-[#34C759]/25 bg-[#34C759]/8 dark:border-[#30D158]/25 dark:bg-[#30D158]/12'
              : 'border-[#FF3B30]/30 bg-[#FF3B30]/10 dark:border-[#FF453A]/30 dark:bg-[#FF453A]/14'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {billGuard.isSafe ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#248A3D] dark:text-[#30D158]" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#D70015] dark:text-[#FF453A]" />
              )}
              <p className="text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                {billGuard.isSafe
                  ? `未來 14 日扣帳充足（${billGuard.items.length} 項）`
                  : `未來 14 日防透支預警：尚差 ${displayHkd(billGuard.shortfallCents, hideAmounts, { hideZeroCents: true })}`}
              </p>
            </div>
            <span className="shrink-0 text-[11px] font-bold tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
              共 {displayHkd(billGuard.upcomingTotalCents, hideAmounts, { hideZeroCents: true })}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {billGuard.items.slice(0, 4).map((it) => (
              <span
                key={it.id}
                className="rounded-lg bg-white/85 px-2 py-0.5 text-[10px] font-medium tabular-nums text-[#1D1D1F] dark:bg-[#1C1C1E]/85 dark:text-[#EBEBF5]"
              >
                {it.daysUntilDue === 0 ? '今日' : `${it.daysUntilDue}日後`} · {it.title}{' '}
                {displayHkd(it.amountCents, hideAmounts, { hideZeroCents: true })}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* 1. 綜合財務健康評分卡 (0–100) */}
      <section className="ios-card space-y-3.5 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="relative flex h-[76px] w-[76px] shrink-0 items-center justify-center">
              <svg viewBox="0 0 76 76" className="h-full w-full -rotate-90">
                <circle
                  cx="38"
                  cy="38"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="7"
                  className="text-[#E5E5EA] dark:text-[#2C2C2E]"
                />
                <circle
                  cx="38"
                  cy="38"
                  r={ringRadius}
                  fill="none"
                  stroke={scoreColor}
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={ringCirc}
                  strokeDashoffset={ringOffset}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-[22px] font-bold leading-none tabular-nums text-[#1D1D1F] dark:text-white">
                  {forecast.healthScore}
                </span>
                <span className="mt-0.5 text-[9px] font-semibold text-[#8E8E93]">/ 100</span>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <HeartPulse className="h-4 w-4 lf-accent-text" />
                <h3 className="text-[15px] font-bold text-[#1D1D1F] dark:text-white">
                  財務健康評分 · {forecast.healthGrade}
                </h3>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#98989D]">
                綜合評估本週期消費節奏、現金緩衝月數、卡數覆蓋率及未來 30 日現金流穩健度。
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {forecast.healthBreakdown.map((item) => (
            <div
              key={item.key}
              className="rounded-2xl bg-[#F2F2F7]/85 px-3 py-2 dark:bg-[#2C2C2E]"
            >
              <div className="flex items-baseline justify-between">
                <span className="text-[11px] font-semibold text-[#1D1D1F] dark:text-white">
                  {item.label}
                </span>
                <span className="text-[11px] font-bold tabular-nums lf-accent-text">
                  {item.score}/{item.maxScore}
                </span>
              </div>
              <p className="mt-0.5 truncate text-[10px] text-[#8E8E93]">
                {maskHealthDetail(item.detail, hideAmounts)}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* 2. 未來 30 日流動資金預測曲線 */}
      <section className="ios-card space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-bold text-[#1D1D1F] dark:text-white">
              未來 30 日現金流預測
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              結合固定帳單、信用卡還款日與到期定期存款
            </p>
          </div>
          {forecast.riskDaysCount > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#FF3B30]/14 px-2.5 py-1 text-[11px] font-semibold text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]">
              <AlertTriangle className="h-3 w-3" />
              {forecast.riskDaysCount} 天赤字風險
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
              <CheckCircle2 className="h-3 w-3" />
              30 日全程安全
            </span>
          )}
        </div>

        {/* 關鍵預測數字 3 欄 */}
        <div className="grid grid-cols-3 gap-2 rounded-2xl bg-[#F2F2F7]/85 p-2.5 text-center dark:bg-[#2C2C2E]">
          <div>
            <p className="text-[10px] text-[#8E8E93]">今日流動資金</p>
            <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {displayHkd(forecast.startingLiquidCents, hideAmounts, { hideZeroCents: true })}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-[#8E8E93]">30 日最低點</p>
            <p
              className={`mt-0.5 text-[13px] font-bold tabular-nums ${
                forecast.lowestLiquidCents < 0
                  ? 'text-[#FF3B30] dark:text-[#FF453A]'
                  : 'text-[#1D1D1F] dark:text-white'
              }`}
            >
              {displayHkd(forecast.lowestLiquidCents, hideAmounts, { hideZeroCents: true })}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-[#8E8E93]">30 日後預測</p>
            <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
              {displayHkd(forecast.endingLiquidCents, hideAmounts, { hideZeroCents: true })}
            </p>
          </div>
        </div>

        {/* 互動 SVG 曲線 */}
        <svg viewBox={`0 0 ${chart.width} ${chart.height}`} className="w-full overflow-visible">
          <defs>
            <linearGradient id="lfForecastGrad" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor={forecast.riskDaysCount > 0 ? '#FF3B30' : '#007AFF'}
                stopOpacity="0.22"
              />
              <stop
                offset="100%"
                stopColor={forecast.riskDaysCount > 0 ? '#FF3B30' : '#007AFF'}
                stopOpacity="0.02"
              />
            </linearGradient>
          </defs>

          {/* 0 元安全線 */}
          <line
            x1="12"
            x2={chart.width - 12}
            y1={chart.zeroY}
            y2={chart.zeroY}
            stroke="#FF3B30"
            strokeOpacity="0.35"
            strokeDasharray="3 3"
            strokeWidth="1"
          />

          <path d={chart.areaPath} fill="url(#lfForecastGrad)" />
          <path
            d={chart.linePath}
            fill="none"
            stroke={forecast.riskDaysCount > 0 ? '#FF3B30' : '#007AFF'}
            strokeWidth="2.4"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {chart.coords.map((pt) => {
            const hasEvent = pt.events.length > 0;
            const isSelected = inspected.dayIndex === pt.dayIndex;
            const showTick = pt.dayIndex === 0 || pt.dayIndex === 15 || pt.dayIndex === 30;
            return (
              <g
                key={pt.dateKey}
                onClick={() => setSelectedDayIndex(pt.dayIndex)}
                className="cursor-pointer"
              >
                {(hasEvent || isSelected || pt.dayIndex === 0 || pt.dayIndex === 30) && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 5 : hasEvent ? 3.5 : 2.5}
                    fill={
                      pt.projectedLiquidCents < 0
                        ? '#FF3B30'
                        : hasEvent
                          ? '#FF9500'
                          : '#007AFF'
                    }
                    stroke="#FFFFFF"
                    strokeWidth={isSelected ? 2 : 1.2}
                  />
                )}
                {showTick && (
                  <text
                    x={pt.x}
                    y={chart.height - 6}
                    textAnchor={pt.dayIndex === 0 ? 'start' : pt.dayIndex === 30 ? 'end' : 'middle'}
                    fontSize="10"
                    fill="#8E8E93"
                  >
                    {pt.dayIndex === 0 ? '今日' : pt.shortLabel}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {/* 點選節點詳情 */}
        <div className="rounded-2xl bg-[#F2F2F7]/85 px-3.5 py-2.5 text-xs dark:bg-[#2C2C2E]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
              {inspected.dateKey}（第 {inspected.dayIndex} 天）預測餘額
            </span>
            <span
              className={`font-bold tabular-nums ${
                inspected.projectedLiquidCents < 0
                  ? 'text-[#FF3B30] dark:text-[#FF453A]'
                  : 'text-[#1D1D1F] dark:text-white'
              }`}
            >
              {displayHkd(inspected.projectedLiquidCents, hideAmounts)}
            </span>
          </div>
          {inspected.events.length > 0 && (
            <div className="mt-1.5 space-y-1 border-t border-black/[0.06] pt-1.5 dark:border-white/[0.08]">
              {inspected.events.map((ev) => (
                <div key={ev.id} className="flex items-center justify-between text-[11px]">
                  <span className="truncate text-[#1D1D1F] dark:text-white">{ev.title}</span>
                  <span
                    className={`shrink-0 font-semibold tabular-nums ${
                      ev.deltaCents >= 0
                        ? 'text-[#34C759] dark:text-[#30D158]'
                        : 'text-[#FF3B30] dark:text-[#FF453A]'
                    }`}
                  >
                    {displayHkd(ev.deltaCents, hideAmounts, { showSign: true })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 3. 未來 30 日已排程現金流事件清單 */}
      <section className="ios-card space-y-2.5 p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 lf-accent-text" />
            <h3 className="text-[14px] font-bold text-[#1D1D1F] dark:text-white">
              即將發生項目（{upcomingEvents.length}）
            </h3>
          </div>
          {upcomingEvents.length > 0 && (
            <span className="text-[11px] font-semibold tabular-nums text-[#8E8E93]">
              淨變動{' '}
              {displayHkd(
                forecast.totalScheduledInflowCents - forecast.totalScheduledOutflowCents,
                hideAmounts,
                { showSign: true, hideZeroCents: true },
              )}
            </span>
          )}
        </div>

        {upcomingEvents.length === 0 ? (
          <p className="py-4 text-center text-[12px] text-[#8E8E93]">
            未來 30 日暫無已排程的固定帳單、信用卡到期日或定期到期。可於「設定 → 固定收支」或「帳本 → 編輯信用卡」設定到期日啟用預測！
          </p>
        ) : (
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {upcomingEvents.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() => setSelectedDayIndex(ev.dayIndex)}
                className="flex w-full items-center justify-between gap-2 py-2 text-left transition active:opacity-70"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                      ev.deltaCents >= 0
                        ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                        : 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                    }`}
                  >
                    {ev.deltaCents >= 0 ? (
                      <TrendingUp className="h-3.5 w-3.5" />
                    ) : (
                      <TrendingDown className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                      {ev.title}
                    </p>
                    <p className="text-[10px] text-[#8E8E93]">
                      {ev.dateKey}（{ev.dayIndex === 0 ? '今天' : `${ev.dayIndex} 天後`}）
                    </p>
                  </div>
                </div>
                <span
                  className={`shrink-0 text-[13px] font-bold tabular-nums ${
                    ev.deltaCents >= 0
                      ? 'text-[#34C759] dark:text-[#30D158]'
                      : 'text-[#FF3B30] dark:text-[#FF453A]'
                  }`}
                >
                  {displayHkd(ev.deltaCents, hideAmounts, { showSign: true })}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
