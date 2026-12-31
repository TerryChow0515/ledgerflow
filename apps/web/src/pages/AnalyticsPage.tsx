import { lazy, Suspense, useMemo, useState } from 'react';
import {
  Calculator,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileDown,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  formatHkDateTime,
  type AiTransactionDraftItemDto,
  type AnalyticsResponseDto,
  type JournalEntryDto,
} from '@ledgerflow/shared';
import { AnnualSummaryView } from '../components/AnnualSummaryView';
import { EntityIcon } from '../components/EntityIcon';
import { AiMonthlyReportCard } from '../components/analytics/AiMonthlyReportCard';
import { AnnualMilestonesCard } from '../components/analytics/AnnualMilestonesCard';
import { CashflowForecastView } from '../components/analytics/CashflowForecastView';
import { CycleComparisonCard } from '../components/analytics/CycleComparisonCard';
import { EmergencyFireCard } from '../components/analytics/EmergencyFireCard';
import { FxPortfolioSection } from '../components/analytics/FxPortfolioSection';
import { FxSummarySection } from '../components/analytics/FxSummarySection';
import { PdfExportCard } from '../components/analytics/PdfExportCard';
import { NetWorthTrendCard } from '../components/analytics/NetWorthTrendCard';
import { SavingsRateTrendCard } from '../components/analytics/SavingsRateTrendCard';

const PurchasePlannerModal = lazy(() =>
  import('../components/PurchasePlannerModal').then((m) => ({ default: m.PurchasePlannerModal })),
);
import { SpendingAnomalyCard } from '../components/analytics/SpendingAnomalyCard';
import { TagStatsSection } from '../components/analytics/TagStatsSection';
import { TopMerchantsCard } from '../components/analytics/TopMerchantsCard';
import { CardSpendGoalsCard } from '../components/analytics/CardSpendGoalsCard';
import { LatteFactorCard } from '../components/analytics/LatteFactorCard';
import { NoSpendPulseCard } from '../components/analytics/NoSpendPulseCard';
import { TripBudgetSection } from '../components/analytics/TripBudgetSection';
import { WeeklyRecapCard } from '../components/analytics/WeeklyRecapCard';
import { useFeatureModules } from '../lib/feature-modules';
import { displayHkd } from '../lib/privacy';

interface AnalyticsPageProps {
  analytics: AnalyticsResponseDto | null;
  cycleOffset: number;
  loading: boolean;
  hideAmounts: boolean;
  onChangeCycleOffset: (nextOffset: number) => void;
  onEditEntry: (entry: JournalEntryDto) => void;
  onSelectMerchant?: (merchantName: string) => void;
  onQuickAddDraft?: (draft: AiTransactionDraftItemDto) => void;
  refreshNonce?: number;
}

// Authentic Apple HIG System Chart Palette
const APPLE_SLICE_COLORS = [
  '#007AFF', // System Blue
  '#34C759', // System Green
  '#FF9500', // System Orange
  '#AF52DE', // System Purple
  '#FF3B30', // System Red
  '#5AC8FA', // System Cyan
  '#FF2D55', // System Pink
  '#5856D6', // System Indigo
  '#FFCC00', // System Yellow
  '#8E8E93', // System Gray
];

function formatCompactAxisHkd(cents: number, hideAmounts: boolean): string {
  if (hideAmounts) return '••';
  const dollars = Math.round(Math.abs(cents) / 100);
  if (dollars >= 1000) {
    return `${(dollars / 1000).toFixed(1)}k`;
  }
  return String(dollars);
}

export function AnalyticsPage({
  analytics,
  cycleOffset,
  loading,
  hideAmounts,
  onChangeCycleOffset,
  onEditEntry,
  onSelectMerchant,
  onQuickAddDraft,
  refreshNonce = 0,
}: AnalyticsPageProps) {
  const [featureModules] = useFeatureModules();
  const [viewMode, setViewMode] = useState<'cycle' | 'assets_fx' | 'forecast'>('cycle');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [categorySortMode, setCategorySortMode] = useState<'latest' | 'amount'>('latest');
  const [showAllDrilldownEntries, setShowAllDrilldownEntries] = useState(false);
  const [chartViewMode, setChartViewMode] = useState<'daily' | 'expense' | 'compare'>('daily');
  const [selectedDailyDateKey, setSelectedDailyDateKey] = useState<string | null>(null);
  const [activeReportTool, setActiveReportTool] = useState<'ai' | 'pdf' | null>(null);
  const [showMoreCycleInsights, setShowMoreCycleInsights] = useState(false);
  const [showMoreAssetInsights, setShowMoreAssetInsights] = useState(false);
  const [fxSubTab, setFxSubTab] = useState<'portfolio' | 'spend'>('portfolio');
  const [plannerOpen, setPlannerOpen] = useState(false);

  const donutGeometry = useMemo(() => {
    const slices = analytics?.categoryBreakdown ?? [];
    const total = slices.reduce((sum, s) => sum + s.spentCents, 0);
    const radius = 68;
    const circumference = 2 * Math.PI * radius;

    let cumulativeLength = 0;
    const segments = slices.map((slice, idx) => {
      const fraction = total > 0 ? slice.spentCents / total : 0;
      const segLength = fraction * circumference;
      const dashOffset = -cumulativeLength;
      cumulativeLength += segLength;
      return {
        slice,
        color: APPLE_SLICE_COLORS[idx % APPLE_SLICE_COLORS.length]!,
        dashArray: `${Math.max(0, segLength - (slices.length > 1 ? 1.8 : 0))} ${circumference}`,
        dashOffset,
      };
    });

    return { radius, circumference, segments, total };
  }, [analytics]);

  const activeSlice = useMemo(() => {
    if (!selectedCategoryId || !analytics) return null;
    return (
      analytics.categoryBreakdown.find((c) => c.expenseAccountId === selectedCategoryId) ?? null
    );
  }, [analytics, selectedCategoryId]);

  const maxTrendCents = useMemo(() => {
    const points = analytics?.trend ?? [];
    let maxVal = 0;
    for (const pt of points) {
      maxVal = Math.max(maxVal, pt.expenseCents);
      if (chartViewMode === 'compare') {
        maxVal = Math.max(maxVal, pt.incomeCents);
      }
    }
    return maxVal > 0 ? maxVal : 100;
  }, [analytics, chartViewMode]);

  const segmentedSwitch = (
    <div className="ios-segmented no-print grid grid-cols-3">
      <button
        type="button"
        onClick={() => setViewMode('cycle')}
        className={`py-1.5 text-[11.5px] font-semibold transition ${
          viewMode === 'cycle'
            ? 'ios-segmented-item-active'
            : 'text-[#6E6E73] dark:text-[#98989D]'
        }`}
      >
        本月收支
      </button>
      <button
        type="button"
        onClick={() => setViewMode('assets_fx')}
        className={`py-1.5 text-[11.5px] font-semibold transition ${
          viewMode === 'assets_fx'
            ? 'ios-segmented-item-active'
            : 'text-[#6E6E73] dark:text-[#98989D]'
        }`}
      >
        資產與外幣
      </button>
      <button
        type="button"
        onClick={() => setViewMode('forecast')}
        className={`py-1.5 text-[11.5px] font-semibold transition ${
          viewMode === 'forecast'
            ? 'ios-segmented-item-active'
            : 'text-[#6E6E73] dark:text-[#98989D]'
        }`}
      >
        預測與目標
      </button>
    </div>
  );

  if (viewMode === 'forecast') {
    return (
      <div className="space-y-5 pb-28">
        {segmentedSwitch}
        {featureModules.savingsPlanning && (
          <button
            type="button"
            onClick={() => setPlannerOpen(true)}
            className="lf-bento-tile lf-card-rise flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/20 dark:text-[#A5A4FF]">
                <Calculator className="h-4.5 w-4.5" />
              </span>
              <div>
                <p className="text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                  大額購買能力評估與儲錢計劃
                </p>
                <p className="text-[11px] text-[#8E8E93]">
                  輸入想買的物品（如電腦），即時試算安全價位、儲蓄進度與分期壓力
                </p>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#C7C7CC] dark:text-[#48484A]" />
          </button>
        )}
        <div className="lf-card-rise lf-stagger-1">
          <CashflowForecastView hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
        </div>
        {featureModules.savingsPlanning && (
          <div className="lf-card-rise lf-stagger-2">
            <EmergencyFireCard hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
          </div>
        )}
        <Suspense fallback={null}>
          {plannerOpen && (
            <PurchasePlannerModal
              open={plannerOpen}
              hideAmounts={hideAmounts}
              onClose={() => setPlannerOpen(false)}
            />
          )}
        </Suspense>
      </div>
    );
  }

  if (!analytics && loading) {
    return (
      <div className="space-y-5">
        {segmentedSwitch}
        <div className="space-y-5 animate-pulse">
          <div className="h-14 rounded-[20px] bg-black/5 dark:bg-white/10" />
          <div className="grid grid-cols-3 gap-2.5">
            <div className="h-20 rounded-[18px] bg-black/5 dark:bg-white/10" />
            <div className="h-20 rounded-[18px] bg-black/5 dark:bg-white/10" />
            <div className="h-20 rounded-[18px] bg-black/5 dark:bg-white/10" />
          </div>
          <div className="h-72 rounded-[20px] bg-black/5 dark:bg-white/10" />
        </div>
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className="space-y-5">
        {segmentedSwitch}
        <div className="ios-card p-6 text-center text-[13px] text-[#8E8E93]">
          暫時無法載入報表資料，請點擊右上角重新整理。
        </div>
      </div>
    );
  }

  const deltaUp = analytics.expenseDeltaCents > 0;
  const deltaDown = analytics.expenseDeltaCents < 0;

  const cycleSwitcher = (
    <section className="ios-card flex items-center justify-between gap-2 px-2.5 py-2.5">
      <button
        type="button"
        disabled={loading || cycleOffset <= -24}
        onClick={() => {
          setSelectedCategoryId(null);
          setShowAllCategories(false);
          setShowAllDrilldownEntries(false);
          setSelectedDailyDateKey(null);
          onChangeCycleOffset(cycleOffset - 1);
        }}
        className="flex h-11 w-11 items-center justify-center rounded-full text-[#007AFF] transition active:bg-black/[0.05] disabled:text-[#C7C7CC] dark:text-[#0A84FF] dark:disabled:text-[#48484A]"
        aria-label="上一記帳週期"
      >
        <ChevronLeft className="h-5 w-5" />
      </button>

      <div className="min-w-0 flex-1 text-center">
        <div className="flex items-center justify-center gap-1.5">
          <span className="text-[15px] font-semibold tracking-tight text-[#1D1D1F] dark:text-white">
            {analytics.cycleLabel}
          </span>
          {cycleOffset === 0 ? (
            <span className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
              本週期
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSelectedCategoryId(null);
                setShowAllCategories(false);
                setShowAllDrilldownEntries(false);
                setSelectedDailyDateKey(null);
                onChangeCycleOffset(0);
              }}
              className="rounded-full bg-[#007AFF]/12 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] active:opacity-60 dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]"
            >
              回本期
            </button>
          )}
        </div>
        <p className="mt-0.5 text-[11px] tabular-nums text-[#8E8E93]">
          {analytics.cycleStartDate} 至 {analytics.cycleEndDate}
        </p>
      </div>

      <button
        type="button"
        disabled={loading || cycleOffset >= 0}
        onClick={() => {
          setSelectedCategoryId(null);
          setShowAllCategories(false);
          setShowAllDrilldownEntries(false);
          setSelectedDailyDateKey(null);
          onChangeCycleOffset(Math.min(0, cycleOffset + 1));
        }}
        className="flex h-11 w-11 items-center justify-center rounded-full text-[#007AFF] transition active:bg-black/[0.05] disabled:text-[#C7C7CC] dark:text-[#0A84FF] dark:disabled:text-[#48484A]"
        aria-label="下一記帳週期"
      >
        <ChevronRight className="h-5 w-5" />
      </button>
    </section>
  );

  if (viewMode === 'assets_fx') {
    return (
      <div className="space-y-5 pb-28">
        {segmentedSwitch}
        <div className="lf-card-rise">
          <NetWorthTrendCard hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
        </div>
        <div className="lf-card-rise lf-stagger-1">
          <AnnualSummaryView
            hideAmounts={hideAmounts}
            onEditEntry={onEditEntry}
            refreshNonce={refreshNonce}
          />
        </div>
        {featureModules.travelFx && (
          <>
            <section className="space-y-2.5 lf-card-rise lf-stagger-2">
              <div className="ios-segmented grid grid-cols-2">
                <button
                  type="button"
                  onClick={() => setFxSubTab('portfolio')}
                  className={`py-1.5 text-[11.5px] font-semibold transition ${
                    fxSubTab === 'portfolio'
                      ? 'ios-segmented-item-active'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  外幣資產組合
                </button>
                <button
                  type="button"
                  onClick={() => setFxSubTab('spend')}
                  className={`py-1.5 text-[11.5px] font-semibold transition ${
                    fxSubTab === 'spend'
                      ? 'ios-segmented-item-active'
                      : 'text-[#6E6E73] dark:text-[#98989D]'
                  }`}
                >
                  本期外幣消費
                </button>
              </div>
              {fxSubTab === 'portfolio' ? (
                <FxPortfolioSection hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
              ) : (
                <FxSummarySection
                  items={analytics.foreignCurrencySummary ?? []}
                  hideAmounts={hideAmounts}
                  periodLabel={analytics.cycleLabel}
                  showEmpty={true}
                />
              )}
            </section>
            <div className="lf-card-rise lf-stagger-3">
              <TripBudgetSection
                hideAmounts={hideAmounts}
                refreshNonce={refreshNonce}
                onQuickAddTripExpense={onQuickAddDraft}
              />
            </div>
          </>
        )}

        <button
          type="button"
          onClick={() => setShowMoreAssetInsights((v) => !v)}
          aria-expanded={showMoreAssetInsights}
          className="ios-card flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition active:scale-[0.99]"
        >
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
              更多年度與信用卡統計
            </p>
            <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
              年度里程碑 · 儲蓄率趨勢{featureModules.creditCards ? ' · 信用卡簽賬目標' : ''}
            </p>
          </div>
          {showMoreAssetInsights ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#8E8E93]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#8E8E93]" />
          )}
        </button>

        {showMoreAssetInsights && (
          <div className="space-y-4 animate-fade-in">
            <AnnualMilestonesCard hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
            <SavingsRateTrendCard hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
            {featureModules.creditCards && (
              <CardSpendGoalsCard hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
            )}
          </div>
        )}
      </div>
    );
  }

  const displayedSegments = showAllCategories
    ? donutGeometry.segments
    : donutGeometry.segments.slice(0, 5);

  return (
    <div className="space-y-5 pb-28">
      {segmentedSwitch}
      {/* 1. 歷史記帳週期切換列 */}
      <div className="lf-card-rise">{cycleSwitcher}</div>

      {/* v4.4: 將 AI 月報與 PDF 匯出收納成頂部快捷雙膠囊（點擊即展開，減少主頁垂直疲勞） */}
      <div className="no-print lf-card-rise lf-stagger-1 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => setActiveReportTool((cur) => (cur === 'ai' ? null : 'ai'))}
          aria-expanded={activeReportTool === 'ai'}
          className={`lf-bento-tile flex items-center justify-center gap-1.5 px-3 py-2.5 text-[12px] font-semibold ${
            activeReportTool === 'ai'
              ? 'ring-2 ring-[#5856D6]/50 text-[#5856D6] dark:ring-[#A5A4FF]/55 dark:text-[#A5A4FF]'
              : 'text-[#1D1D1F] dark:text-white'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-[#5856D6] dark:text-[#A5A4FF]" />
          <span>粵語財務月報</span>
          {activeReportTool === 'ai' ? (
            <ChevronUp className="h-3.5 w-3.5 opacity-70" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 opacity-60" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveReportTool((cur) => (cur === 'pdf' ? null : 'pdf'))}
          aria-expanded={activeReportTool === 'pdf'}
          className={`lf-bento-tile flex items-center justify-center gap-1.5 px-3 py-2.5 text-[12px] font-semibold ${
            activeReportTool === 'pdf'
              ? 'ring-2 ring-[#007AFF]/50 text-[#007AFF] dark:ring-[#0A84FF]/55 dark:text-[#64D2FF]'
              : 'text-[#1D1D1F] dark:text-white'
          }`}
        >
          <FileDown className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
          <span>匯出月報 PDF</span>
          {activeReportTool === 'pdf' ? (
            <ChevronUp className="h-3.5 w-3.5 opacity-70" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 opacity-60" />
          )}
        </button>
      </div>

      {activeReportTool === 'ai' && (
        <div className="animate-fade-in">
          <AiMonthlyReportCard
            cycleKey={analytics.cycleKey}
            cycleLabel={analytics.cycleLabel}
            cycleOffset={cycleOffset}
            hideAmounts={hideAmounts}
          />
        </div>
      )}

      {activeReportTool === 'pdf' && (
        <div className="animate-fade-in">
          <PdfExportCard
            key={analytics.cycleKey}
            cycleLabel={analytics.cycleLabel}
            cycleOffset={cycleOffset}
            defaultHideAmounts={hideAmounts}
          />
        </div>
      )}

      {/* v4.4: 消費異常提醒（0 異常時完全隱藏不佔位；偵測到重複扣款或開支飆升立即提示） */}
      <SpendingAnomalyCard
        cycleOffset={cycleOffset}
        hideAmounts={hideAmounts}
        refreshNonce={refreshNonce}
        onSelectMerchant={onSelectMerchant}
      />

      {/* 2. 三欄 Bento 2.0 收支摘要卡（自適應字級避免 390px 截斷大額數字） */}
      {(() => {
        const expText = displayHkd(analytics.totalExpenseCents, hideAmounts, {
          showPrefix: false,
          hideZeroCents: true,
        });
        const incText = displayHkd(analytics.totalIncomeCents, hideAmounts, {
          showPrefix: false,
          hideZeroCents: true,
        });
        const netText = displayHkd(analytics.netCashflowCents, hideAmounts, {
          showPrefix: false,
          showSign: true,
          hideZeroCents: true,
        });
        const metricSizeCls = (txt: string) =>
          txt.length >= 13
            ? 'text-[11px] leading-snug break-all'
            : txt.length >= 10
              ? 'text-[13px] leading-snug'
              : 'text-[16px] leading-tight';

        return (
          <section className="lf-card-rise lf-stagger-2 grid grid-cols-3 gap-2.5">
            <div className="lf-bento-tile p-3.5">
              <p className="text-[11px] font-medium text-[#8E8E93]">本期支出</p>
              <p
                title={hideAmounts ? undefined : expText}
                className={`mt-1 font-bold tracking-tight tabular-nums text-[#1D1D1F] dark:text-white ${metricSizeCls(expText)}`}
              >
                {expText}
              </p>
              <div className="mt-1 flex items-center gap-0.5 text-[10px] font-semibold tabular-nums">
                {analytics.expenseDeltaPercent !== null ? (
                  <span
                    className={`inline-flex items-center gap-0.5 ${
                      deltaUp
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : deltaDown
                          ? 'text-[#34C759] dark:text-[#30D158]'
                          : 'text-[#8E8E93]'
                    }`}
                  >
                    {deltaUp ? (
                      <TrendingUp className="h-3 w-3" />
                    ) : deltaDown ? (
                      <TrendingDown className="h-3 w-3" />
                    ) : null}
                    {deltaUp ? '+' : ''}
                    {hideAmounts ? '••%' : `${analytics.expenseDeltaPercent}%`}
                  </span>
                ) : (
                  <span className="text-[#8E8E93]">上期無紀錄</span>
                )}
              </div>
            </div>

            <div className="lf-bento-tile p-3.5">
              <p className="text-[11px] font-medium text-[#8E8E93]">本期收入</p>
              <p
                title={hideAmounts ? undefined : incText}
                className={`mt-1 font-bold tracking-tight tabular-nums text-[#34C759] dark:text-[#30D158] ${metricSizeCls(incText)}`}
              >
                {incText}
              </p>
              {(() => {
                if (analytics.totalIncomeCents > 0) {
                  return <p className="mt-1 text-[10px] text-[#8E8E93]">已計入收支</p>;
                }
                const hasOtherCycleIncome = analytics.trend.some(
                  (pt) => pt.cycleOffset !== analytics.cycleOffset && pt.incomeCents > 0,
                );
                return (
                  <p
                    className={`mt-1 text-[10px] ${
                      hasOtherCycleIncome
                        ? 'font-medium text-[#C93400] dark:text-[#FF9F0A]'
                        : 'text-[#8E8E93]'
                    }`}
                  >
                    {hasOtherCycleIncome ? '本期暫無（他期有收入）' : '本期暫無收入'}
                  </p>
                );
              })()}
            </div>

            <div className="lf-bento-tile p-3.5">
              <p className="text-[11px] font-medium text-[#8E8E93]">淨現金流</p>
              <p
                title={hideAmounts ? undefined : netText}
                className={`mt-1 font-bold tracking-tight tabular-nums ${metricSizeCls(netText)} ${
                  analytics.netCashflowCents >= 0
                    ? 'text-[#34C759] dark:text-[#30D158]'
                    : 'text-[#FF3B30] dark:text-[#FF453A]'
                }`}
              >
                {netText}
              </p>
              <p className="mt-1 text-[10px] tabular-nums text-[#8E8E93]">
                {analytics.totalIncomeCents > 0
                  ? `儲蓄率 ${hideAmounts ? '••%' : `${Math.round((analytics.netCashflowCents / analytics.totalIncomeCents) * 100)}%`}`
                  : '收入 − 支出'}
              </p>
            </div>
          </section>
        );
      })()}

      {/* 3. Apple Health 風格分類圓餅圖 */}
      <section className="lf-card-rise lf-stagger-3">
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            分類支出分佈
          </h2>
          {activeSlice && (
            <button
              type="button"
              onClick={() => setSelectedCategoryId(null)}
              className="text-[13px] font-medium text-[#007AFF] active:opacity-60 dark:text-[#0A84FF]"
            >
              顯示全部
            </button>
          )}
        </div>

        <div className="ios-card p-4">
          {analytics.categoryBreakdown.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-[#8E8E93]">
              此帳期暫無計入收支的消費紀錄
            </div>
          ) : (
            <>
              <div className="relative mx-auto my-2 flex h-48 w-48 items-center justify-center">
                <svg viewBox="0 0 180 180" className="h-full w-full -rotate-90">
                  <circle
                    cx="90"
                    cy="90"
                    r={donutGeometry.radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="20"
                    className="text-[#767680]/12 dark:text-[#767680]/25"
                  />
                  {!hideAmounts &&
                    donutGeometry.segments.map((seg) => {
                    const isSelected = selectedCategoryId === seg.slice.expenseAccountId;
                    const dimmed = selectedCategoryId !== null && !isSelected;
                    return (
                      <circle
                        key={seg.slice.expenseAccountId}
                        cx="90"
                        cy="90"
                        r={donutGeometry.radius}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth={isSelected ? 25 : 20}
                        strokeDasharray={seg.dashArray}
                        strokeDashoffset={seg.dashOffset}
                        opacity={dimmed ? 0.25 : 1}
                        className="cursor-pointer transition-opacity duration-200"
                        onClick={() => {
                          const nextId =
                            selectedCategoryId === seg.slice.expenseAccountId
                              ? null
                              : seg.slice.expenseAccountId;
                          setSelectedCategoryId(nextId);
                          if (
                            nextId &&
                            donutGeometry.segments.findIndex(
                              (item) => item.slice.expenseAccountId === nextId,
                            ) >= 5
                          ) {
                            setShowAllCategories(true);
                          }
                        }}
                      />
                    );
                  })}
                </svg>

                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
                  {activeSlice ? (
                    <>
                      <EntityIcon icon={activeSlice.icon} size={17} className="lf-accent-text" />
                      <span className="mt-1 max-w-[100px] truncate text-[12px] font-medium text-[#8E8E93]">
                        {activeSlice.expenseAccountName}
                      </span>
                      <span className="mt-0.5 text-[15px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {displayHkd(activeSlice.spentCents, hideAmounts, {
                          showPrefix: false,
                          hideZeroCents: true,
                        })}
                      </span>
                      <span className="text-[11px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                        {hideAmounts ? '••%' : `${activeSlice.percentage}%`} · {activeSlice.txCount} 筆
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-[11px] font-medium text-[#8E8E93]">本期總支出</span>
                      <span className="mt-0.5 text-[17px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {displayHkd(analytics.totalExpenseCents, hideAmounts, {
                          showPrefix: false,
                          hideZeroCents: true,
                        })}
                      </span>
                      <span className="mt-0.5 text-[10px] text-[#8E8E93]">點擊分類查看</span>
                    </>
                  )}
                </div>
              </div>

              <div className="mt-4 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                {displayedSegments.map(({ slice, color }) => {
                  const isSelected = selectedCategoryId === slice.expenseAccountId;
                  const budgetPct =
                    slice.allocatedCents > 0
                      ? Math.min(100, Math.round((slice.spentCents / slice.allocatedCents) * 100))
                      : null;
                  const overBudget =
                    slice.allocatedCents > 0 && slice.spentCents > slice.allocatedCents;

                  return (
                    <button
                      key={slice.expenseAccountId}
                      type="button"
                      onClick={() => {
                        setShowAllDrilldownEntries(false);
                        setSelectedCategoryId((prev) =>
                          prev === slice.expenseAccountId ? null : slice.expenseAccountId,
                        );
                      }}
                      className={`-mx-2 w-[calc(100%+1rem)] rounded-2xl px-2.5 py-2.5 text-left transition ${
                        isSelected
                          ? 'bg-[#007AFF]/8 dark:bg-[#0A84FF]/15'
                          : 'active:bg-black/[0.03] dark:active:bg-white/[0.04]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: color }}
                          />
                          <EntityIcon icon={slice.icon} size={15} className="lf-accent-text" />
                          <span className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                            {slice.expenseAccountName}
                          </span>
                          <span className="text-[11px] text-[#8E8E93]">{slice.txCount} 筆</span>
                          {overBudget && (
                            <span className="rounded-md bg-[#FF3B30]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]">
                              超支
                            </span>
                          )}
                        </div>
                        <div className="shrink-0 text-right">
                          <span className="text-[14px] font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                            {displayHkd(slice.spentCents, hideAmounts)}
                          </span>
                          <span className="ml-1.5 text-[11px] font-medium tabular-nums text-[#8E8E93]">
                            {hideAmounts ? '••%' : `${slice.percentage}%`}
                          </span>
                        </div>
                      </div>

                      {budgetPct !== null && !hideAmounts && (
                        <div className="mt-1.5 flex items-center gap-2 pl-4">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
                            <div
                              className="h-full rounded-full transition-colors"
                              style={{
                                width: `${budgetPct}%`,
                                backgroundColor: overBudget ? '#FF3B30' : color,
                              }}
                            />
                          </div>
                          <span className="shrink-0 text-[10px] tabular-nums text-[#8E8E93]">
                            預算{' '}
                            {displayHkd(slice.allocatedCents, hideAmounts, { hideZeroCents: true })}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {donutGeometry.segments.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllCategories((v) => !v)}
                  className="mt-2 flex w-full items-center justify-center gap-1 border-t border-black/[0.06] pt-3 text-[13px] font-medium text-[#007AFF] transition active:opacity-60 dark:border-white/[0.08] dark:text-[#0A84FF]"
                >
                  {showAllCategories ? (
                    <>
                      收合分類 <ChevronUp className="h-4 w-4" />
                    </>
                  ) : (
                    <>
                      顯示全部（共 {donutGeometry.segments.length} 項）{' '}
                      <ChevronDown className="h-4 w-4" />
                    </>
                  )}
                </button>
              )}

              {activeSlice && (() => {
                const rawEntries = analytics.categoryEntries?.[activeSlice.expenseAccountId] ?? [];
                const sortedEntries = rawEntries.slice().sort((a, b) => {
                  if (categorySortMode === 'amount') {
                    return b.amountCents - a.amountCents;
                  }
                  return Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
                });
                const shownEntries = showAllDrilldownEntries
                  ? sortedEntries
                  : sortedEntries.slice(0, 8);
                const comp = analytics.categoryComparison?.find(
                  (c) => c.expenseAccountId === activeSlice.expenseAccountId,
                );
                const remainingBudget =
                  activeSlice.allocatedCents > 0
                    ? activeSlice.allocatedCents - activeSlice.spentCents
                    : null;

                return (
                  <div className="mt-3 rounded-2xl bg-[#F2F2F7]/85 p-3 animate-fade-in dark:bg-black/35">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-bold text-[#1D1D1F] dark:text-white">
                          {activeSlice.expenseAccountName} 明細（{sortedEntries.length} 筆）
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
                          {comp && comp.deltaPercent !== null && (
                            <span
                              className={`rounded-full px-2 py-0.5 tabular-nums ${
                                comp.deltaCents > 0
                                  ? 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                                  : 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                              }`}
                            >
                              比上期 {comp.deltaCents > 0 ? '+' : ''}
                              {hideAmounts ? '••%' : `${comp.deltaPercent}%`}
                            </span>
                          )}
                          {remainingBudget !== null && (
                            <span
                              className={`rounded-full px-2 py-0.5 tabular-nums ${
                                remainingBudget < 0
                                  ? 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                                  : 'bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]'
                              }`}
                            >
                              {remainingBudget < 0 ? '超支 ' : '剩餘 '}
                              {displayHkd(Math.abs(remainingBudget), hideAmounts, {
                                hideZeroCents: true,
                              })}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="ios-segmented inline-flex shrink-0 text-[10px] font-semibold">
                        <button
                          type="button"
                          onClick={() => setCategorySortMode('latest')}
                          className={`px-2 py-1 ${
                            categorySortMode === 'latest'
                              ? 'ios-segmented-item-active'
                              : 'text-[#6E6E73] dark:text-[#98989D]'
                          }`}
                        >
                          最新
                        </button>
                        <button
                          type="button"
                          onClick={() => setCategorySortMode('amount')}
                          className={`px-2 py-1 ${
                            categorySortMode === 'amount'
                              ? 'ios-segmented-item-active'
                              : 'text-[#6E6E73] dark:text-[#98989D]'
                          }`}
                        >
                          大額
                        </button>
                      </div>
                    </div>

                    {shownEntries.length === 0 ? (
                      <p className="py-3 text-center text-[11px] text-[#8E8E93]">
                        此分類暫無明細紀錄
                      </p>
                    ) : (
                      <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                        {shownEntries.map((entry) => {
                          const payLine = entry.lines.find(
                            (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
                          );
                          const isRefund = entry.txKind === 'refund';
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              onClick={() => onEditEntry(entry)}
                              className="flex w-full items-center justify-between gap-2 py-2 text-left active:opacity-70"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-[12.5px] font-semibold text-[#1D1D1F] dark:text-white">
                                  {entry.merchantName}
                                </p>
                                <p className="truncate text-[10.5px] text-[#8E8E93]">
                                  {payLine ? `${payLine.accountName} · ` : ''}
                                  {formatHkDateTime(entry.occurredAt)}
                                </p>
                              </div>
                              <span
                                className={`shrink-0 text-[12.5px] font-semibold tabular-nums ${
                                  isRefund
                                    ? 'text-[#34C759] dark:text-[#30D158]'
                                    : 'text-[#1D1D1F] dark:text-white'
                                }`}
                              >
                                {isRefund ? '+' : ''}
                                {displayHkd(entry.amountCents, hideAmounts)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {sortedEntries.length > 8 && (
                      <button
                        type="button"
                        onClick={() => setShowAllDrilldownEntries((v) => !v)}
                        className="mt-2 w-full border-t border-black/[0.06] pt-2 text-center text-[11px] font-semibold text-[#007AFF] dark:border-white/[0.08] dark:text-[#64D2FF]"
                      >
                        {showAllDrilldownEntries
                          ? '收合明細'
                          : `展開全部（共 ${sortedEntries.length} 筆）`}
                      </button>
                    )}
                  </div>
                );
              })()}
            </>
          )}
        </div>
      </section>

      {/* 4. Apple Screen Time 風格 每日支出 / 6 期趨勢長條圖 */}
      <section>
        <div className="mb-2 flex items-center justify-between gap-2 px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            {chartViewMode === 'daily' ? '本期每日消費' : '近 6 期收支趨勢'}
          </h2>
          <div className="ios-segmented inline-flex shrink-0 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setChartViewMode('daily')}
              className={`px-2 py-1 transition ${
                chartViewMode === 'daily'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              每日
            </button>
            <button
              type="button"
              onClick={() => setChartViewMode('expense')}
              className={`px-2 py-1 transition ${
                chartViewMode === 'expense'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              6期支出
            </button>
            <button
              type="button"
              onClick={() => setChartViewMode('compare')}
              className={`px-2 py-1 transition ${
                chartViewMode === 'compare'
                  ? 'ios-segmented-item-active'
                  : 'text-[#6E6E73] dark:text-[#98989D]'
              }`}
            >
              6期收支
            </button>
          </div>
        </div>

        <div className="ios-card p-4">
          {chartViewMode === 'daily' ? (() => {
            const series = analytics.dailySpendSeries ?? [];
            const guideCents = analytics.dailyBudgetGuideCents ?? 0;
            const maxDailyCents = Math.max(
              guideCents,
              ...series.map((d) => Math.max(0, d.spentCents)),
              100,
            );
            const guidePct =
              guideCents > 0 ? Math.min(95, Math.round((guideCents / maxDailyCents) * 100)) : 0;
            const todayKey = new Date().toISOString().slice(0, 10);
            const elapsedCount =
              cycleOffset === 0
                ? Math.max(1, series.filter((d) => d.dateKey <= todayKey).length)
                : Math.max(1, series.length);
            const totalDailyNet = series.reduce((s, d) => s + d.spentCents, 0);
            const avgDailyCents = Math.trunc(totalDailyNet / elapsedCount);
            const zeroSpendDays =
              cycleOffset === 0
                ? series.filter((d) => d.dateKey <= todayKey && d.spentCents <= 0).length
                : series.filter((d) => d.spentCents <= 0).length;
            const peakDay = series.reduce(
              (best, d) => (d.spentCents > best.spentCents ? d : best),
              series[0] ?? { dateKey: '', dayLabel: '-', spentCents: 0, txCount: 0, entries: [] },
            );
            const selectedDay = selectedDailyDateKey
              ? (series.find((d) => d.dateKey === selectedDailyDateKey) ?? null)
              : null;

            return (
              <>
                <div className="relative h-32 pt-4">
                  {guideCents > 0 && !hideAmounts && (
                    <div
                      className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-[#007AFF]/50 dark:border-[#64D2FF]/50"
                      style={{ bottom: `calc(${guidePct}% * 0.72 + 18px)` }}
                    >
                      <span className="absolute -top-4 right-0 rounded-full bg-[#007AFF]/10 px-1.5 py-0.5 text-[9.5px] font-semibold tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]">
                        日均預算 {displayHkd(guideCents, hideAmounts, { hideZeroCents: true })}
                      </span>
                    </div>
                  )}

                  <div className="flex h-full items-end gap-[2px]">
                    {series.map((d, idx) => {
                      const isSelected = selectedDailyDateKey === d.dateKey;
                      const positiveSpend = Math.max(0, d.spentCents);
                      const barPct = hideAmounts
                        ? d.spentCents > 0
                          ? 28
                          : 4
                        : positiveSpend > 0
                          ? Math.max(6, Math.round((positiveSpend / maxDailyCents) * 100))
                          : 3;
                      const overGuide = !hideAmounts && guideCents > 0 && d.spentCents > guideCents;
                      const showLabel =
                        idx === 0 ||
                        idx === series.length - 1 ||
                        idx % 5 === 0 ||
                        isSelected;

                      return (
                        <button
                          key={d.dateKey}
                          type="button"
                          onClick={() =>
                            setSelectedDailyDateKey((prev) =>
                              prev === d.dateKey ? null : d.dateKey,
                            )
                          }
                          aria-label={`${d.dateKey} 支出`}
                          className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                        >
                          <div className="flex h-[72%] w-full items-end justify-center">
                            <span
                              className={`block w-full max-w-[10px] rounded-t-sm transition-colors ${
                                isSelected
                                  ? 'bg-[#5856D6] dark:bg-[#A5A4FF]'
                                  : positiveSpend === 0
                                    ? 'bg-[#C7C7CC]/60 dark:bg-[#48484A]/70'
                                    : overGuide
                                      ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                                      : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                              }`}
                              style={{ height: `${barPct}%` }}
                            />
                          </div>
                          <span
                            className={`h-3 text-[8.5px] leading-none tabular-nums ${
                              isSelected
                                ? 'font-bold text-[#5856D6] dark:text-[#A5A4FF]'
                                : 'text-[#8E8E93]'
                            }`}
                          >
                            {showLabel ? d.dayLabel : ''}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-black/[0.06] pt-3 text-center dark:border-white/[0.08]">
                  <div>
                    <p className="text-[10px] text-[#8E8E93]">日均支出</p>
                    <p className="mt-0.5 text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                      {displayHkd(avgDailyCents, hideAmounts, { hideZeroCents: true })}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[#8E8E93]">零消費日</p>
                    <p className="mt-0.5 text-[12px] font-bold tabular-nums text-[#34C759] dark:text-[#30D158]">
                      {zeroSpendDays} 天
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-[#8E8E93]">
                      最高單日{peakDay.dayLabel !== '-' ? `（${peakDay.dayLabel}日）` : ''}
                    </p>
                    <p className="mt-0.5 text-[12px] font-bold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
                      {displayHkd(Math.max(0, peakDay.spentCents), hideAmounts, {
                        hideZeroCents: true,
                      })}
                    </p>
                  </div>
                </div>

                {selectedDay && (
                  <div className="mt-3 rounded-2xl bg-[#F2F2F7]/85 p-3 animate-fade-in dark:bg-black/35">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <p className="text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {selectedDay.dateKey}（{selectedDay.txCount} 筆消費）
                      </p>
                      <span className="text-[12px] font-bold tabular-nums text-[#007AFF] dark:text-[#64D2FF]">
                        {displayHkd(selectedDay.spentCents, hideAmounts)}
                      </span>
                    </div>
                    {(selectedDay.entries?.length ?? 0) === 0 ? (
                      <p className="py-1.5 text-[11px] text-[#8E8E93]">當日無計入預算的交易紀錄</p>
                    ) : (
                      <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                        {(selectedDay.entries ?? []).map((entry) => {
                          const isRefund = entry.txKind === 'refund';
                          return (
                            <button
                              key={entry.id}
                              type="button"
                              onClick={() => onEditEntry(entry)}
                              className="flex w-full items-center justify-between gap-2 py-1.5 text-left active:opacity-70"
                            >
                              <span className="truncate text-[12px] font-medium text-[#1D1D1F] dark:text-white">
                                {entry.merchantName}
                              </span>
                              <span
                                className={`shrink-0 text-[12px] font-semibold tabular-nums ${
                                  isRefund
                                    ? 'text-[#34C759] dark:text-[#30D158]'
                                    : 'text-[#1D1D1F] dark:text-white'
                                }`}
                              >
                                {isRefund ? '+' : ''}
                                {displayHkd(entry.amountCents, hideAmounts)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <p className="mt-2.5 text-center text-[11px] text-[#8E8E93]">
                  點擊任意日期柱狀條查看當日明細
                </p>
              </>
            );
          })() : (
          <>
          <div className="grid grid-cols-6 items-end gap-1.5 pt-2">
            {analytics.trend.map((pt) => {
              const isCurrent = pt.cycleOffset === analytics.cycleOffset;
              const expPct =
                pt.expenseCents > 0
                  ? Math.max(7, Math.round((pt.expenseCents / maxTrendCents) * 100))
                  : 2;
              const incPct =
                pt.incomeCents > 0
                  ? Math.max(7, Math.round((pt.incomeCents / maxTrendCents) * 100))
                  : 2;

              return (
                <button
                  key={pt.cycleKey}
                  type="button"
                  onClick={() => {
                    if (pt.cycleOffset !== analytics.cycleOffset) {
                      setSelectedCategoryId(null);
                      setShowAllDrilldownEntries(false);
                      setSelectedDailyDateKey(null);
                      onChangeCycleOffset(pt.cycleOffset);
                    }
                  }}
                  className={`flex flex-col items-center rounded-2xl px-1 py-1.5 transition ${
                    isCurrent
                      ? 'bg-[#007AFF]/8 dark:bg-[#0A84FF]/15'
                      : 'active:bg-black/[0.04] dark:active:bg-white/[0.05]'
                  }`}
                >
                  <span className="mb-1 text-[10px] font-medium tabular-nums text-[#8E8E93]">
                    {pt.expenseCents > 0 ? formatCompactAxisHkd(pt.expenseCents, hideAmounts) : '0'}
                  </span>
                  <div className="flex h-28 w-full items-end justify-center gap-1">
                    {chartViewMode === 'compare' && (
                      <div
                        className="w-2.5 rounded-t-md bg-[#34C759] transition-colors dark:bg-[#30D158]"
                        style={{ height: `${incPct}%` }}
                        title={`收入 ${displayHkd(pt.incomeCents, hideAmounts)}`}
                      />
                    )}
                    <div
                      className={`${
                        chartViewMode === 'compare' ? 'w-2.5' : 'w-6'
                      } rounded-t-md transition-colors ${
                        isCurrent
                          ? 'bg-[#007AFF] dark:bg-[#0A84FF]'
                          : 'bg-[#C7C7CC] dark:bg-[#48484A]'
                      }`}
                      style={{ height: `${expPct}%` }}
                      title={`支出 ${displayHkd(pt.expenseCents, hideAmounts)}`}
                    />
                  </div>
                  <span
                    className={`mt-1.5 text-[11px] font-semibold ${
                      isCurrent ? 'text-[#007AFF] dark:text-[#0A84FF]' : 'text-[#8E8E93]'
                    }`}
                  >
                    {pt.shortLabel}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="mt-2.5 text-center text-[11px] text-[#8E8E93]">
            點擊任意長條可即時切換該週期報表
          </p>
          </>
          )}
        </div>
      </section>

      {/* 5. Top 5 最大單筆消費（iOS Inset Grouped List） */}
      <section>
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            本期最大單筆消費
          </h2>
          <span className="text-[12px] text-[#8E8E93]">點擊可編輯</span>
        </div>

        <div className="ios-card overflow-hidden">
          {analytics.topExpenses.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-[#8E8E93]">此帳期暫無消費紀錄</p>
          ) : (
            analytics.topExpenses.map((entry, idx) => {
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
                          idx === 0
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
                  {idx < analytics.topExpenses.length - 1 && (
                    <div className="ml-[56px] border-b border-black/[0.06] dark:border-white/[0.08]" />
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 6. 可展開更多消費洞察（降低首屏卡片疲勞） */}
      <button
        type="button"
        onClick={() => setShowMoreCycleInsights((v) => !v)}
        aria-expanded={showMoreCycleInsights}
        className="ios-card no-print flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition active:scale-[0.99]"
      >
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
            更多消費洞察
          </p>
          <p className="mt-0.5 truncate text-[11px] text-[#8E8E93]">
            商戶排行 · 上期對比 · 標籤統計{featureModules.habitsInsights ? ' · 習慣與週報' : ''}
          </p>
        </div>
        {showMoreCycleInsights ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-[#8E8E93]" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-[#8E8E93]" />
        )}
      </button>

      {showMoreCycleInsights && (
        <div className="space-y-4 animate-fade-in">
          <CycleComparisonCard
            comparisons={analytics.categoryComparison}
            categoryBreakdown={analytics.categoryBreakdown}
            hideAmounts={hideAmounts}
          />
          <TopMerchantsCard
            merchants={analytics.topMerchants}
            hideAmounts={hideAmounts}
            onSelectMerchant={onSelectMerchant}
          />
          <TagStatsSection
            cycleTagBreakdown={analytics.tagBreakdown ?? []}
            hideAmounts={hideAmounts}
            refreshNonce={refreshNonce}
          />
          {featureModules.habitsInsights && (
            <>
              <WeeklyRecapCard hideAmounts={hideAmounts} refreshNonce={refreshNonce} />
              <NoSpendPulseCard
                cycleStartDate={analytics.cycleStartDate}
                cycleEndDate={analytics.cycleEndDate}
                hideAmounts={hideAmounts}
                refreshNonce={refreshNonce}
              />
              <LatteFactorCard
                cycleStartDate={analytics.cycleStartDate}
                cycleEndDate={analytics.cycleEndDate}
                hideAmounts={hideAmounts}
                refreshNonce={refreshNonce}
                onSelectMerchant={onSelectMerchant}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
