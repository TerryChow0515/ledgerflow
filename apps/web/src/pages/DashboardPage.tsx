import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CopyCheck,
  CreditCard,
  Flame,
  Layers,
  Paperclip,
  PiggyBank,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import {
  formatForeignAmount,
  formatHkDayGroupLabel,
  formatHkTimeOnly,
  getHkDateKey,
  getHkDateParts,
  getNextMonthlyDayCountdown,
  resolveCategoryIcon,
  type AccountDto,
  type AiTransactionDraftItemDto,
  type DashboardSummaryDto,
  type JournalEntryDto,
  type QuickTemplateDto,
} from '@ledgerflow/shared';
import { AaReceivablesSection } from '../components/AaReceivablesSection';
import { EntityIcon, IconBadge, type IconBadgeTone } from '../components/EntityIcon';
import { SinkingFundsSection } from '../components/SinkingFundsSection';

const DuplicateMergeModal = lazy(() =>
  import('../components/ledger/DuplicateMergeModal').then((m) => ({
    default: m.DuplicateMergeModal,
  })),
);
const PaydaySplitModal = lazy(() =>
  import('../components/PaydaySplitModal').then((m) => ({
    default: m.PaydaySplitModal,
  })),
);
import { computeUpcomingBillGuard, type UpcomingBillGuardReport } from '../lib/cashflow-guard';
import {
  findSamePaymentDuplicateGroups,
  onDismissedDuplicateGroupsChanged,
} from '../lib/duplicate-entries';
import { useFeatureModules } from '../lib/feature-modules';
import { computeInstallmentsPortfolioSummary } from '../lib/installment-plans';
import { localListInstallmentPlans } from '../lib/local-engine/vault-core';
import { loadVault, type InstallmentPlanRecord } from '../lib/local-engine/vault-store';
import {
  detectPaydayRitual,
  getDismissedPaydayCycle,
  markPaydayRitualDone,
} from '../lib/payday-ritual';
import { detectGentleCatchUp } from '../lib/payday-split';
import { displayHkd, maskAmountsInText } from '../lib/privacy';
import { computeSevenDayHabitStrip, useAnimatedCents } from '../lib/useAnimatedCents';

type PlanningDrawerKey = 'envelopes' | 'sinkingFunds' | 'aa' | 'bills';

const DEFAULT_DASHBOARD_PRESETS: Array<{
  id: string;
  icon: string;
  label: string;
  merchantName: string;
  amountCents: number;
  categoryHint: string;
}> = [
  { id: 'def_breakfast', icon: 'coffee', label: '早餐', merchantName: '早餐', amountCents: 4200, categoryHint: '飲食' },
  { id: 'def_mtr', icon: 'transport', label: '港鐵', merchantName: '港鐵 MTR', amountCents: 1400, categoryHint: '交通' },
  { id: 'def_lunch', icon: 'dining', label: '午餐', merchantName: '午餐', amountCents: 6800, categoryHint: '飲食' },
  { id: 'def_coffee', icon: 'drinks', label: '咖啡', merchantName: '咖啡', amountCents: 3800, categoryHint: '飲食' },
];

interface DashboardPageProps {
  summary: DashboardSummaryDto | null;
  recentEntries: JournalEntryDto[];
  loading: boolean;
  hideAmounts: boolean;
  paymentAccounts?: AccountDto[];
  templates?: QuickTemplateDto[];
  onAaReceivablesChanged?: () => void;
  onRepayCreditCard?: (accountId: string, amountCents: number) => void;
  onGoToReview: () => void;
  onGoToLedger: () => void;
  onEditEntry: (entry: JournalEntryDto) => void;
  onOpenAiAssistant?: () => void;
  onOpenQuickDraft?: (draft: AiTransactionDraftItemDto | null) => void;
  onInstantTemplateLog?: (template: QuickTemplateDto) => Promise<void>;
  onSinkingFundsChanged?: () => void;
  onOpenBudgetSettings?: () => void;
}

export function DashboardPage({
  summary,
  recentEntries,
  loading,
  hideAmounts,
  paymentAccounts = [],
  templates = [],
  onAaReceivablesChanged,
  onRepayCreditCard,
  onGoToReview,
  onGoToLedger,
  onEditEntry,
  onOpenQuickDraft,
  onInstantTemplateLog,
  onSinkingFundsChanged,
  onOpenBudgetSettings,
}: DashboardPageProps) {
  const [featureModules] = useFeatureModules();
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [expandedDrawer, setExpandedDrawer] = useState<PlanningDrawerKey | null>(null);
  const [showAllEnvelopes, setShowAllEnvelopes] = useState(false);
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  const [instantBusyId, setInstantBusyId] = useState<string | null>(null);
  const [installmentPlans, setInstallmentPlans] = useState<InstallmentPlanRecord[]>([]);
  const [billGuard, setBillGuard] = useState<UpcomingBillGuardReport | null>(null);
  const [duplicateMergeOpen, setDuplicateMergeOpen] = useState(false);
  const [paydaySplitOpen, setPaydaySplitOpen] = useState(false);
  const [paydayInitialIncomeCents, setPaydayInitialIncomeCents] = useState<number | null>(null);
  const [paydayOfMonth, setPaydayOfMonth] = useState<number>(7);
  const [dismissedPaydayCycle, setDismissedPaydayCycle] = useState<string | null>(() =>
    getDismissedPaydayCycle(),
  );
  const [catchUpDismissed, setCatchUpDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const until = Number(window.localStorage.getItem('ledgerflow-catchup-dismissed-until') ?? '0');
    return Number.isFinite(until) && until > Date.now();
  });

  const catchUpInfo = useMemo(() => detectGentleCatchUp(recentEntries), [recentEntries]);
  const currentCycleId = summary?.cycleLabel ?? '';
  const paydayRitual = useMemo(
    () =>
      detectPaydayRitual({
        entries: recentEntries,
        paydayOfMonth,
        cycleKey: currentCycleId,
        cycleStartDate: summary?.cycleStartDate,
        cycleEndDate: summary?.cycleEndDate,
        dismissedCycleKey: dismissedPaydayCycle,
        asOfDateKey: summary?.asOfHkDate,
      }),
    [
      recentEntries,
      paydayOfMonth,
      currentCycleId,
      summary?.cycleStartDate,
      summary?.cycleEndDate,
      dismissedPaydayCycle,
      summary?.asOfHkDate,
    ],
  );
  const habitStrip = useMemo(
    () => computeSevenDayHabitStrip(recentEntries, summary?.asOfHkDate),
    [recentEntries, summary?.asOfHkDate],
  );
  const animatedDailyAllowanceCents = useAnimatedCents(
    summary?.safeToSpend.dailyAllowanceCents ?? 0,
    hideAmounts,
  );

  const [dupDismissNonce, setDupDismissNonce] = useState(0);
  useEffect(() => onDismissedDuplicateGroupsChanged(() => setDupDismissNonce((n) => n + 1)), []);

  const duplicateGroups = useMemo(() => {
    void dupDismissNonce;
    return findSamePaymentDuplicateGroups(recentEntries, { lookbackDays: 60 });
  }, [recentEntries, dupDismissNonce]);

  useEffect(() => {
    let active = true;
    void localListInstallmentPlans().then((list) => {
      if (active) setInstallmentPlans(list);
    });
    void loadVault().then((vault) => {
      if (active) {
        setBillGuard(computeUpcomingBillGuard(vault, { horizonDays: 14 }));
        if (vault.budgetSettings?.paydayOfMonth) {
          setPaydayOfMonth(vault.budgetSettings.paydayOfMonth);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [recentEntries]);

  const upcomingCardMilestone = useMemo(() => {
    const cards = paymentAccounts
      .filter((a) => a.kind === 'liability' && a.isActive && a.balanceCents > 0 && a.paymentDueDay)
      .map((card) => ({
        card,
        countdown: getNextMonthlyDayCountdown(card.paymentDueDay!),
      }))
      .sort((a, b) => a.countdown.daysUntil - b.countdown.daysUntil);
    return cards[0] ?? null;
  }, [paymentAccounts]);

  const installmentsSummary = useMemo(
    () => computeInstallmentsPortfolioSummary(installmentPlans),
    [installmentPlans],
  );

  const iconByCategoryId = useMemo(() => {
    const map = new Map<string, string>();
    for (const env of summary?.envelopes ?? []) {
      map.set(env.expenseAccountId, env.icon);
    }
    return map;
  }, [summary?.envelopes]);

  // UX-01: 優先採用後端／本機引擎跨全帳本計算的連續記帳天數，避免超過 100 筆分頁時失真
  const loggingStreakDays = useMemo(() => {
    if (typeof summary?.loggingStreakDays === 'number') {
      return summary.loggingStreakDays;
    }
    const loggedDates = new Set<string>();
    for (const e of recentEntries) {
      if (e.txKind === 'adjustment') continue;
      loggedDates.add(getHkDateKey(e.occurredAt));
    }
    if (loggedDates.size === 0) return 0;
    const today = getHkDateParts();
    let cursorMs = Date.UTC(today.year, today.month - 1, today.day);
    const fmt = (ms: number) => {
      const d = new Date(ms);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    };
    if (!loggedDates.has(fmt(cursorMs))) {
      cursorMs -= 86400_000;
      if (!loggedDates.has(fmt(cursorMs))) return 0;
    }
    let streak = 0;
    while (loggedDates.has(fmt(cursorMs))) {
      streak += 1;
      cursorMs -= 86400_000;
    }
    return streak;
  }, [recentEntries, summary?.loggingStreakDays]);

  const groupedRecent = useMemo(() => {
    const todayKey = summary?.asOfHkDate;
    const nonAdj = recentEntries.filter((e) => e.txKind !== 'adjustment');
    // 將已發生／當日交易置頂，未來排程交易獨立排於後方以免蓋過今日紀錄
    const pastOrToday = todayKey
      ? nonAdj.filter((e) => getHkDateKey(e.occurredAt) <= todayKey)
      : nonAdj;
    const futureScheduled = todayKey
      ? nonAdj.filter((e) => getHkDateKey(e.occurredAt) > todayKey)
      : [];
    const sliced = [...pastOrToday, ...futureScheduled].slice(0, 5);
    const groups = new Map<string, { items: JournalEntryDto[]; netSpendCents: number }>();
    for (const entry of sliced) {
      const key = getHkDateKey(entry.occurredAt);
      const bucket = groups.get(key) ?? { items: [], netSpendCents: 0 };
      bucket.items.push(entry);
      if (!entry.excludeFromBudget) {
        if (entry.txKind === 'expense') bucket.netSpendCents += entry.amountCents;
        else if (entry.txKind === 'refund') bucket.netSpendCents -= entry.amountCents;
      }
      groups.set(key, bucket);
    }
    return Array.from(groups.entries()).map(([dateKey, bucket]) => ({
      dateKey,
      label:
        todayKey && dateKey > todayKey
          ? `預定排程 · ${formatHkDayGroupLabel(dateKey, todayKey)}`
          : formatHkDayGroupLabel(dateKey, todayKey),
      items: bucket.items,
      netSpendCents: bucket.netSpendCents,
    }));
  }, [recentEntries, summary?.asOfHkDate]);

  if (loading && !summary) {
    return (
      <div className="space-y-5">
        <div className="h-52 animate-pulse rounded-[24px] bg-black/5 dark:bg-white/10" />
        <div className="h-44 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />
        <div className="h-48 animate-pulse rounded-[20px] bg-black/5 dark:bg-white/10" />
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="ios-card p-6 text-center text-sm text-[#8E8E93]">
        無法載入儀表板資料，請稍後重試。
      </div>
    );
  }

  const { safeToSpend, pacing, envelopes, upcomingBills, alerts, pendingReviewCount } = summary;
  const isNegativeAllowance = safeToSpend.dailyAllowanceCents < 0;
  const allowanceBasis = safeToSpend.allowanceBasis ?? 'cash_only';
  const remainingBudgetCents = safeToSpend.remainingBudgetCents ?? null;

  const visibleEnvelopes = envelopes.filter((e) => e.allocatedCents > 0 || e.spentCents !== 0);
  const displayedEnvelopes = showAllEnvelopes ? visibleEnvelopes : visibleEnvelopes.slice(0, 4);
  const overBudgetCount = visibleEnvelopes.filter(
    (e) => e.allocatedCents > 0 && e.spentCents > e.allocatedCents,
  ).length;

  const activeFunds = (summary.sinkingFunds ?? []).filter((f) => f.isActive);
  const totalFundsTargetCents = activeFunds.reduce((sum, f) => sum + f.targetAmountCents, 0);
  const fundsOverallPct =
    totalFundsTargetCents > 0
      ? Math.min(100, Math.round((safeToSpend.reservedFundCents / totalFundsTargetCents) * 100))
      : null;

  const openAaReceivables = summary.aaReceivables ?? [];
  const aaPendingCents = summary.aaReceivablesSummary?.totalPendingCents ?? 0;

  const unpaidBillsCount = upcomingBills.filter((b) => !b.isPaidThisMonth).length;
  const activeDupEntryIds = new Set(
    duplicateGroups.flatMap((g) => g.entries.map((e) => e.id)),
  );
  const visibleAlerts = alerts.filter(
    (a) => a.type !== 'POSSIBLE_DUPLICATE' || !a.entryId || activeDupEntryIds.has(a.entryId),
  );
  const displayedAlerts = showAllAlerts ? visibleAlerts : visibleAlerts.slice(0, 1);

  const pacingStyle =
    pacing.status === 'healthy'
      ? {
          text: '節奏健康',
          barColor: 'bg-[#34C759] dark:bg-[#30D158]',
          pillClass: 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
        }
      : pacing.status === 'caution'
        ? {
            text: '貼近進度',
            barColor: 'bg-[#FF9500] dark:bg-[#FF9F0A]',
            pillClass: 'bg-[#FF9500]/12 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]',
          }
        : {
            text: '消費偏快',
            barColor: 'bg-[#FF3B30] dark:bg-[#FF453A]',
            pillClass: 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
          };

  const spendPercent = Math.min(100, Math.round(pacing.spendProgress * 100));
  const timePercent = Math.min(100, Math.round(pacing.timeProgress * 100));

  function toggleDrawer(key: PlanningDrawerKey) {
    setExpandedDrawer((prev) => (prev === key ? null : key));
  }

  function resolveEntryAvatar(entry: JournalEntryDto): { iconKey: string; tone: IconBadgeTone } {
    if (entry.txKind === 'income') {
      return { iconKey: 'salary', tone: 'green' };
    }
    if (entry.txKind === 'transfer') {
      return { iconKey: 'repeat', tone: 'accent' };
    }
    if (entry.txKind === 'adjustment') {
      return { iconKey: 'transfer', tone: 'orange' };
    }
    const expLines = entry.lines.filter((l) => l.accountKind === 'expense');
    if (entry.isSplit || expLines.length >= 2) {
      return { iconKey: 'scissors', tone: 'indigo' };
    }
    const firstExp = expLines[0];
    const iconKey = firstExp
      ? resolveCategoryIcon(firstExp.accountName, iconByCategoryId.get(firstExp.accountId))
      : entry.txKind === 'refund'
        ? 'refund'
        : 'receipt';
    return {
      iconKey,
      tone: entry.txKind === 'refund' ? 'green' : 'neutral',
    };
  }

  return (
    <div className="space-y-5">
      {/* 1. Apple Card 主卡（整合每日可支配額度 ＋ 流動/卡數 ＋ 內嵌消費節奏條） */}
      <section className="apple-card-hero lf-card-rise p-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
              每日可支配額度
            </p>
            <p
              className={`mt-1 text-[38px] font-bold leading-none tracking-[-0.03em] tabular-nums ${
                isNegativeAllowance && !hideAmounts
                  ? 'text-[#FF3B30] dark:text-[#FF453A]'
                  : 'text-[#1D1D1F] dark:text-white'
              }`}
            >
              {displayHkd(animatedDailyAllowanceCents, hideAmounts)}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            <span className="lf-accent-soft rounded-full px-3 py-1 text-[12px] font-semibold">
              距出糧 {safeToSpend.daysUntilNextPayday} 天
            </span>
            {loggingStreakDays > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#FF9500]/14 px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                <Flame className="h-3 w-3 shrink-0" />
                連續記帳 {loggingStreakDays} 日
              </span>
            )}
          </div>
        </div>

        {/* 流動資產 / (定期投資) / 未還卡數 精簡欄位 */}
        <div
          className={`mt-4 grid gap-3 border-t border-black/[0.06] pt-3.5 dark:border-white/[0.08] ${
            (safeToSpend.nonLiquidAssetsCents ?? 0) > 0 ? 'grid-cols-3' : 'grid-cols-2'
          }`}
        >
          <div>
            <p className="text-[11px] font-medium text-[#8E8E93]">流動資產</p>
            <p
              className={`mt-0.5 text-[14px] font-semibold tabular-nums ${
                safeToSpend.liquidAssetsCents < 0
                  ? 'text-[#FF3B30] dark:text-[#FF453A]'
                  : 'text-[#1D1D1F] dark:text-white'
              }`}
            >
              {displayHkd(safeToSpend.liquidAssetsCents, hideAmounts, {
                hideZeroCents: (safeToSpend.nonLiquidAssetsCents ?? 0) > 0,
              })}
            </p>
          </div>
          {(safeToSpend.nonLiquidAssetsCents ?? 0) > 0 && (
            <div className="border-l border-black/[0.06] pl-2.5 dark:border-white/[0.08]">
              <p className="text-[11px] font-medium text-[#8E8E93]">定期・投資</p>
              <p className="mt-0.5 text-[14px] font-semibold tabular-nums text-[#5856D6] dark:text-[#A5A4FF]">
                {displayHkd(safeToSpend.nonLiquidAssetsCents ?? 0, hideAmounts, {
                  hideZeroCents: true,
                })}
              </p>
            </div>
          )}
          <div className="border-l border-black/[0.06] pl-2.5 dark:border-white/[0.08]">
            <p className="text-[11px] font-medium text-[#8E8E93]">未還卡數</p>
            <p
              className={`mt-0.5 text-[14px] font-semibold tabular-nums ${
                safeToSpend.creditDebtCents > 0
                  ? 'text-[#FF3B30] dark:text-[#FF453A]'
                  : 'text-[#1D1D1F] dark:text-white'
              }`}
            >
              {displayHkd(safeToSpend.creditDebtCents, hideAmounts, {
                hideZeroCents: (safeToSpend.nonLiquidAssetsCents ?? 0) > 0,
              })}
            </p>
          </div>
        </div>

        {/* 內嵌消費節奏條（原獨立卡片濃縮成一行清爽進度條） */}
        <div className="mt-3.5 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-[#8E8E93]">消費節奏</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${pacingStyle.pillClass}`}
              >
                {pacingStyle.text} · {hideAmounts ? '••x' : `${pacing.pacingIndex.toFixed(2)}x`}
              </span>
            </div>
            <span className="text-[11px] font-medium tabular-nums text-[#6E6E73] dark:text-[#98989D]">
              {displayHkd(pacing.netVariableSpendCents, hideAmounts, {
                showPrefix: false,
                hideZeroCents: true,
              })}
              <span className="text-[#8E8E93]">
                {' / '}
                {displayHkd(pacing.variableBudgetTotalCents, hideAmounts, {
                  showPrefix: false,
                  hideZeroCents: true,
                })}
              </span>
            </span>
          </div>
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
            <div
              className={`h-full rounded-full transition-colors duration-300 ${pacingStyle.barColor}`}
              style={{ width: hideAmounts ? '0%' : `${spendPercent}%` }}
            />
            <div
              className="absolute top-0 h-full w-0.5 bg-[#1D1D1F]/70 dark:bg-white/85"
              style={{ left: `${timePercent}%` }}
              title={`本週期時間進度 ${timePercent}%`}
            />
          </div>
        </div>

        {/* 安全餘額 ＋ 展開詳細算式 */}
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-black/[0.06] pt-3 text-[13px] dark:border-white/[0.08]">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {allowanceBasis === 'budget' && remainingBudgetCents !== null ? (
              <>
                <span className="text-[#6E6E73] dark:text-[#98989D]">
                  本期預算剩餘
                  <strong
                    className={`ml-1.5 font-semibold tabular-nums ${
                      remainingBudgetCents < 0 && !hideAmounts
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[#1D1D1F] dark:text-white'
                    }`}
                  >
                    {displayHkd(remainingBudgetCents, hideAmounts)}
                  </strong>
                </span>
                <span className="rounded-full bg-[#007AFF]/10 px-2 py-0.5 text-[10px] font-semibold text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]">
                  按預算上限
                </span>
              </>
            ) : allowanceBasis === 'cash_limit' ? (
              <>
                <span className="text-[#6E6E73] dark:text-[#98989D]">
                  現金安全餘額
                  <strong className="ml-1.5 font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(safeToSpend.safeToSpendCents, hideAmounts)}
                  </strong>
                </span>
                <span className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-semibold text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                  受現金上限約束
                </span>
              </>
            ) : (
              <>
                <span className="text-[#6E6E73] dark:text-[#98989D]">
                  流動安全餘額
                  <strong className="ml-1.5 font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(safeToSpend.safeToSpendCents, hideAmounts)}
                  </strong>
                </span>
                {onOpenBudgetSettings && (
                  <button
                    type="button"
                    onClick={onOpenBudgetSettings}
                    className="rounded-full bg-[#FF9500]/14 px-2 py-0.5 text-[10px] font-semibold text-[#C93400] active:opacity-70 dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]"
                  >
                    未設預算・去設定
                  </button>
                )}
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => setShowBreakdown((v) => !v)}
            className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[#007AFF] active:opacity-60 dark:text-[#0A84FF]"
          >
            {showBreakdown ? '收合' : '明細'}
            {showBreakdown ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
        </div>

        {showBreakdown && (
          <div className="mt-3 space-y-2 rounded-2xl bg-[#F2F2F7]/90 p-3.5 text-[12px] animate-fade-in dark:bg-black/40">
            {remainingBudgetCents !== null && (
              <>
                <div className="flex justify-between">
                  <span className="text-[#6E6E73] dark:text-[#98989D]">本期分類預算總額</span>
                  <span className="font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                    {displayHkd(pacing.variableBudgetTotalCents, hideAmounts)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6E6E73] dark:text-[#98989D]">減：本期已計入預算淨支出</span>
                  <span className="font-medium tabular-nums text-[#1D1D1F] dark:text-white">
                    -{displayHkd(pacing.netVariableSpendCents, hideAmounts)}
                  </span>
                </div>
                <div className="flex justify-between border-b border-black/[0.06] pb-2 font-semibold dark:border-white/[0.08]">
                  <span className="text-[#1D1D1F] dark:text-white">＝ 本期預算剩餘</span>
                  <span
                    className={`tabular-nums ${
                      remainingBudgetCents < 0 && !hideAmounts
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[#34C759] dark:text-[#30D158]'
                    }`}
                  >
                    {displayHkd(remainingBudgetCents, hideAmounts)}
                  </span>
                </div>
              </>
            )}
            <div className="flex justify-between">
              <span className="text-[#6E6E73] dark:text-[#98989D]">流動資產總額</span>
              <span
                className={`font-semibold tabular-nums ${
                  safeToSpend.liquidAssetsCents < 0
                    ? 'text-[#FF3B30] dark:text-[#FF453A]'
                    : 'text-[#34C759] dark:text-[#30D158]'
                }`}
              >
                {displayHkd(safeToSpend.liquidAssetsCents, hideAmounts)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6E6E73] dark:text-[#98989D]">減：未還信用卡負債</span>
              <span className="font-semibold tabular-nums text-[#FF3B30] dark:text-[#FF453A]">
                -{displayHkd(safeToSpend.creditDebtCents, hideAmounts)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6E6E73] dark:text-[#98989D]">減：本週期未扣固定開支</span>
              <span className="font-medium tabular-nums text-[#1D1D1F] dark:text-white">
                -{displayHkd(safeToSpend.remainingFixedBillsCents, hideAmounts)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6E6E73] dark:text-[#98989D]">減：每月儲蓄目標</span>
              <span className="font-medium tabular-nums text-[#1D1D1F] dark:text-white">
                -{displayHkd(safeToSpend.monthlySavingsGoalCents, hideAmounts)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#6E6E73] dark:text-[#98989D]">減：儲蓄罐鎖定基金</span>
              <span className="font-medium tabular-nums text-[#1D1D1F] dark:text-white">
                -{displayHkd(safeToSpend.reservedFundCents, hideAmounts)}
              </span>
            </div>
            <div className="flex justify-between font-semibold text-[#1D1D1F] dark:text-white">
              <span>＝ 流動安全餘額</span>
              <span className="tabular-nums">
                {displayHkd(safeToSpend.safeToSpendCents, hideAmounts)}
              </span>
            </div>
            <div className="flex justify-between border-t border-black/[0.08] pt-2 font-semibold text-[#1D1D1F] dark:border-white/[0.1] dark:text-white">
              <span>
                {allowanceBasis === 'budget'
                  ? `取較低者（本期預算剩餘）÷ ${safeToSpend.daysUntilNextPayday} 天`
                  : allowanceBasis === 'cash_limit'
                    ? `取較低者（流動安全餘額）÷ ${safeToSpend.daysUntilNextPayday} 天`
                    : `流動安全餘額 ÷ ${safeToSpend.daysUntilNextPayday} 天`}
              </span>
              <span className="tabular-nums text-[#007AFF] dark:text-[#0A84FF]">
                {displayHkd(safeToSpend.dailyAllowanceCents, hideAmounts)} / 日
              </span>
            </div>
            <p className="text-[11px] leading-relaxed text-[#8E8E93]">
              帳戶初始化餘額屬個人存款，不會直接當成本月花費；每日額度以「本期預算剩餘」與「流動安全餘額」較低者分攤。
            </p>
            <div className="flex justify-between text-[11px] text-[#8E8E93]">
              <span>帳期 {summary.cycleLabel}</span>
              <span className="tabular-nums">
                第 {pacing.elapsedDays} / {pacing.totalDaysInMonth} 天（時間 {timePercent}% · 支出{' '}
                {hideAmounts ? '••%' : `${spendPercent}%`}）
              </span>
            </div>
          </div>
        )}
        {/* v7.2: 7 日記帳／零消費微打卡條（受「習慣與深度洞察」模組控制） */}
        {featureModules.habitsInsights && (
          <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
            <span className="text-[11px] font-medium text-[#8E8E93]">本週節奏</span>
            <div className="flex items-center gap-2" aria-label="最近 7 日記帳節奏">
              {habitStrip.map((day) => (
                <div
                  key={day.dateKey}
                  className="flex flex-col items-center gap-1"
                  title={
                    day.status === 'logged'
                      ? `${day.dateKey}：已記 ${day.entryCount} 筆`
                      : day.status === 'no_spend'
                        ? `${day.dateKey}：零消費日`
                        : `${day.dateKey}：今日待記帳`
                  }
                >
                  <span
                    className={`h-2.5 w-2.5 rounded-full transition-[background-color,transform] ${
                      day.status === 'logged'
                        ? 'bg-[#34C759] shadow-[0_0_6px_rgba(52,199,89,0.5)] dark:bg-[#30D158]'
                        : day.status === 'no_spend'
                          ? 'bg-[#34C759]/30 dark:bg-[#30D158]/32'
                          : 'ring-2 ring-[#007AFF]/65 bg-transparent dark:ring-[#0A84FF]/75'
                    }`}
                  />
                  <span
                    className={`text-[9px] leading-none ${
                      day.isToday
                        ? 'font-bold text-[#1D1D1F] dark:text-white'
                        : 'text-[#8E8E93]'
                    }`}
                  >
                    {day.weekdayLabel}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* v7.3: 出糧日儀式自動提示卡（受「儲蓄與大額規劃」模組控制，每期最多提示一次） */}
      {featureModules.savingsPlanning && paydayRitual.shouldShow && currentCycleId && (
        <section className="lf-bento-tile lf-card-rise flex items-center justify-between gap-3 border border-[#FF9500]/25 bg-gradient-to-r from-[#FF9500]/10 via-[#34C759]/8 to-transparent px-4 py-3 dark:border-[#FF9F0A]/30 dark:from-[#FF9F0A]/14 dark:via-[#30D158]/10">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-[13px] font-bold text-[#1D1D1F] dark:text-white">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]" />
              <span>
                {paydayRitual.reason === 'salary_logged' && paydayRitual.suggestedIncomeCents
                  ? `出糧啦！已偵測薪金 ${displayHkd(paydayRitual.suggestedIncomeCents, hideAmounts, { hideZeroCents: true })}`
                  : '出糧日到！一鍵將薪金先儲後洗'}
              </span>
            </p>
            <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
              趁剛出糧即時劃分儲蓄目標與日常預算，最容易儲到錢
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPaydayInitialIncomeCents(paydayRitual.suggestedIncomeCents);
                setPaydaySplitOpen(true);
              }}
              className="rounded-full bg-[#34C759] px-3 py-1.5 text-[11px] font-bold text-white shadow-xs transition active:scale-95 dark:bg-[#30D158] dark:text-[#1D1D1F]"
            >
              一鍵分帳
            </button>
            <button
              type="button"
              onClick={() => {
                markPaydayRitualDone(currentCycleId);
                setDismissedPaydayCycle(currentCycleId);
              }}
              className="rounded-full px-2 py-1.5 text-[11px] font-medium text-[#8E8E93] active:opacity-60"
            >
              略過
            </button>
          </div>
        </section>
      )}

      {/* v3.7: 一鍵快速記帳捷徑列（自訂常用範本或香港日常預設） */}
      {onOpenQuickDraft && (
        <section className="no-scrollbar lf-card-rise lf-stagger-1 -mx-1 flex items-center gap-2 overflow-x-auto px-1 py-0.5">
          {templates.length > 0
            ? templates.slice(0, 6).map((tpl) => {
                const canInstant = Boolean(
                  onInstantTemplateLog &&
                    tpl.txKind === 'expense' &&
                    tpl.amountCents &&
                    tpl.amountCents > 0 &&
                    tpl.accountId,
                );
                return (
                  <div
                    key={tpl.id}
                    className="ios-card flex shrink-0 items-center overflow-hidden rounded-full"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onOpenQuickDraft({
                          txKind: tpl.txKind,
                          merchantName: tpl.merchantName,
                          amountCents: tpl.amountCents ?? 0,
                          originalCurrency: 'HKD',
                          originalAmountCents: tpl.amountCents ?? 0,
                          fxRate: 1,
                          accountId: tpl.accountId ?? '',
                          accountName: tpl.accountName ?? '',
                          counterAccountId: tpl.counterAccountId,
                          counterAccountName: tpl.counterAccountName ?? null,
                          expenseAccountId: tpl.expenseAccountId,
                          expenseAccountName: tpl.expenseAccountName ?? null,
                          revenueAccountId: null,
                          excludeFromBudget: tpl.excludeFromBudget,
                          occurredAt: new Date().toISOString(),
                          note: tpl.note,
                        })
                      }
                      className="flex items-center gap-1.5 py-2 pl-3 pr-2.5 text-[12px] font-semibold text-[#1D1D1F] transition active:opacity-60 dark:text-white"
                    >
                      <EntityIcon icon={tpl.icon || 'zap'} size={14} className="lf-accent-text" />
                      <span>{tpl.title}</span>
                      {tpl.amountCents && tpl.amountCents > 0 && (
                        <span className="tabular-nums text-[#8E8E93]">
                          {hideAmounts
                            ? '••'
                            : displayHkd(tpl.amountCents, false, { showPrefix: false, hideZeroCents: true })}
                        </span>
                      )}
                    </button>
                    {canInstant && (
                      <button
                        type="button"
                        disabled={instantBusyId === tpl.id}
                        title="一按即時入帳"
                        onClick={async () => {
                          if (!onInstantTemplateLog) return;
                          setInstantBusyId(tpl.id);
                          try {
                            await onInstantTemplateLog(tpl);
                          } finally {
                            setInstantBusyId(null);
                          }
                        }}
                        className="flex h-full items-center border-l border-black/[0.06] bg-[#34C759]/12 px-2 py-2 text-[#248A3D] transition active:opacity-70 disabled:opacity-40 dark:border-white/[0.08] dark:bg-[#30D158]/20 dark:text-[#30D158]"
                      >
                        <Zap className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            : DEFAULT_DASHBOARD_PRESETS.map((preset) => {
                const matchedEnv = summary.envelopes.find((e) =>
                  e.expenseAccountName.includes(preset.categoryHint),
                );
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      onOpenQuickDraft({
                        txKind: 'expense',
                        merchantName: preset.merchantName,
                        amountCents: preset.amountCents,
                        originalCurrency: 'HKD',
                        originalAmountCents: preset.amountCents,
                        fxRate: 1,
                        accountId: '',
                        accountName: '',
                        counterAccountId: null,
                        counterAccountName: null,
                        expenseAccountId: matchedEnv?.expenseAccountId ?? null,
                        expenseAccountName: matchedEnv?.expenseAccountName ?? null,
                        revenueAccountId: null,
                        excludeFromBudget: false,
                        occurredAt: new Date().toISOString(),
                        note: null,
                      })
                    }
                    className="ios-card flex shrink-0 items-center gap-1.5 rounded-full px-3 py-2 text-[12px] font-semibold text-[#1D1D1F] transition active:scale-[0.97] dark:text-white"
                  >
                    <EntityIcon icon={preset.icon} size={14} className="lf-accent-text" />
                    <span>{preset.label}</span>
                    <span className="tabular-nums text-[#8E8E93]">
                      {hideAmounts
                        ? '••'
                        : displayHkd(preset.amountCents, false, {
                            showPrefix: false,
                            hideZeroCents: true,
                          })}
                    </span>
                  </button>
                );
              })}
          <button
            type="button"
            onClick={() => onOpenQuickDraft(null)}
            className="flex shrink-0 items-center gap-1 rounded-full bg-[#767680]/12 px-3 py-2 text-[12px] font-semibold text-[#6E6E73] transition active:opacity-70 dark:bg-[#2C2C2E] dark:text-[#AEAEB2]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>自訂</span>
          </button>
        </section>
      )}

      {/* v4.0: 本月理財倒數與分期摘要條（受「信用卡玩家」模組控制） */}
      {featureModules.creditCards && (upcomingCardMilestone || installmentsSummary.activeCount > 0) && (
        <section className="no-scrollbar -mx-1 flex items-center gap-2 overflow-x-auto px-1">
          {upcomingCardMilestone && (
            <button
              type="button"
              onClick={() => {
                if (onRepayCreditCard) {
                  onRepayCreditCard(
                    upcomingCardMilestone.card.id,
                    upcomingCardMilestone.card.balanceCents,
                  );
                } else {
                  onGoToLedger();
                }
              }}
              className="ios-card flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold text-[#1D1D1F] transition active:scale-[0.98] dark:text-white"
            >
              <CreditCard className="h-3.5 w-3.5 text-[#FF3B30] dark:text-[#FF453A]" />
              <span>{upcomingCardMilestone.card.name}</span>
              <span className="tabular-nums text-[#FF3B30] dark:text-[#FF453A]">
                {upcomingCardMilestone.countdown.daysUntil === 0
                  ? '今日到期'
                  : `${upcomingCardMilestone.countdown.daysUntil}日還款`}
              </span>
            </button>
          )}
          {installmentsSummary.activeCount > 0 && (
            <button
              type="button"
              onClick={onGoToLedger}
              className="ios-card flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-semibold text-[#1D1D1F] transition active:scale-[0.98] dark:text-white"
            >
              <CalendarRange className="h-3.5 w-3.5 text-[#5856D6] dark:text-[#A5A4FF]" />
              <span>{installmentsSummary.activeCount} 項免息分期</span>
              <span className="tabular-nums text-[#5856D6] dark:text-[#A5A4FF]">
                {displayHkd(installmentsSummary.totalMonthlyCommitmentCents, hideAmounts, {
                  showPrefix: false,
                  hideZeroCents: true,
                })}
                /月
              </span>
            </button>
          )}
        </section>
      )}

      {/* 2. 緊急／待辦提醒（僅喺有待確認或異常時先顯示） */}
      {(pendingReviewCount > 0 || visibleAlerts.length > 0) && (
        <section className="space-y-2">
          {pendingReviewCount > 0 && (
            <button
              type="button"
              onClick={onGoToReview}
              className="ios-card flex w-full items-center justify-between px-4 py-3 text-left transition active:scale-[0.99]"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#FF9500] text-[12px] font-bold text-white">
                  {pendingReviewCount}
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                    有 {pendingReviewCount} 筆待確認交易
                  </p>
                  <p className="text-[11px] text-[#8E8E93]">點擊一鍵歸類並記住商戶規則</p>
                </div>
              </div>
              <ChevronRight className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
            </button>
          )}

          {displayedAlerts.map((alert) => {
            const isDanger = alert.severity === 'danger';
            return (
              <div
                key={alert.id}
                className={`rounded-[18px] p-3.5 ${
                  isDanger
                    ? 'bg-[#FF3B30]/10 dark:bg-[#FF453A]/15'
                    : 'bg-[#FF9500]/10 dark:bg-[#FF9F0A]/15'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {isDanger ? (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#FF3B30] dark:text-[#FF453A]" />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF9500] dark:text-[#FF9F0A]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-[13px] font-semibold ${
                        isDanger
                          ? 'text-[#D70015] dark:text-[#FF453A]'
                          : 'text-[#C93400] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {maskAmountsInText(alert.title, hideAmounts)}
                    </p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                      {maskAmountsInText(alert.message, hideAmounts)}
                    </p>
                    {alert.type === 'CREDIT_CARD_DUE' &&
                      alert.accountId &&
                      onRepayCreditCard && (
                        <button
                          type="button"
                          onClick={() => onRepayCreditCard(alert.accountId!, alert.amountCents)}
                          className="mt-2 inline-flex items-center gap-1 rounded-full bg-[#007AFF] px-3 py-1 text-[11px] font-semibold text-white transition active:scale-95 dark:bg-[#0A84FF]"
                        >
                          立即還卡數（{displayHkd(alert.amountCents, hideAmounts)}）
                        </button>
                      )}
                  </div>
                </div>
              </div>
            );
          })}

          {visibleAlerts.length > 1 && (
            <button
              type="button"
              onClick={() => setShowAllAlerts((v) => !v)}
              className="flex w-full items-center justify-center gap-1 rounded-2xl bg-[#767680]/10 py-2 text-[12px] font-semibold text-[#6E6E73] transition active:opacity-70 dark:bg-[#767680]/22 dark:text-[#AEAEB2]"
            >
              {showAllAlerts ? (
                <>
                  收合提示 <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  查看其餘 {visibleAlerts.length - 1} 則提醒 <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          )}
        </section>
      )}

      {/* 3. v7.0 理財中控台 2×2 Bento 2.0 網格（一點下方展開明細，平時一目了然） */}
      <section className="lf-card-rise lf-stagger-2">
        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            理財中控台
          </h2>
          <span className="text-[11px] text-[#8E8E93]">點擊卡片展開明細</span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {/* Tile 1: 信封預算 */}
          <button
            type="button"
            onClick={() => toggleDrawer('envelopes')}
            aria-expanded={expandedDrawer === 'envelopes'}
            className={`lf-bento-tile flex flex-col justify-between p-3.5 text-left ${
              expandedDrawer === 'envelopes'
                ? 'ring-2 ring-[#007AFF]/45 dark:ring-[#0A84FF]/55'
                : ''
            }`}
          >
            <div className="flex w-full items-center justify-between">
              <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#007AFF]/12 text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#0A84FF]">
                <Layers className="h-4 w-4" />
              </div>
              {expandedDrawer === 'envelopes' ? (
                <ChevronUp className="h-4 w-4 text-[#007AFF] dark:text-[#0A84FF]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
              )}
            </div>
            <div className="mt-3">
              <p className="text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                信封預算
              </p>
              <p
                className={`mt-0.5 text-[18px] font-bold leading-tight tabular-nums ${
                  overBudgetCount > 0
                    ? 'text-[#FF3B30] dark:text-[#FF453A]'
                    : 'text-[#1D1D1F] dark:text-white'
                }`}
              >
                已用 {hideAmounts ? '••%' : `${spendPercent}%`}
              </p>
              <p className="mt-1 truncate text-[11px] text-[#8E8E93]">
                {visibleEnvelopes.length === 0
                  ? '尚未設定預算'
                  : overBudgetCount > 0
                    ? `${overBudgetCount} 項超支 · 共 ${visibleEnvelopes.length} 項`
                    : `共 ${visibleEnvelopes.length} 項正常`}
              </p>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
              <div
                className={`h-full rounded-full transition-colors duration-300 ${
                  overBudgetCount > 0
                    ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                    : spendPercent > 85
                      ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                      : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                }`}
                style={{
                  width: hideAmounts ? '0%' : `${Math.min(100, Math.max(0, spendPercent))}%`,
                }}
              />
            </div>
          </button>

          {/* Tile 2: 目標儲蓄罐（受「儲蓄與大額規劃」模組控制） */}
          {featureModules.savingsPlanning && (
          <button
            type="button"
            onClick={() => toggleDrawer('sinkingFunds')}
            aria-expanded={expandedDrawer === 'sinkingFunds'}
            className={`lf-bento-tile flex flex-col justify-between p-3.5 text-left ${
              expandedDrawer === 'sinkingFunds'
                ? 'ring-2 ring-[#34C759]/45 dark:ring-[#30D158]/55'
                : ''
            }`}
          >
            <div className="flex w-full items-center justify-between">
              <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#34C759]/12 text-[#34C759] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                <PiggyBank className="h-4 w-4" />
              </div>
              {expandedDrawer === 'sinkingFunds' ? (
                <ChevronUp className="h-4 w-4 text-[#34C759] dark:text-[#30D158]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
              )}
            </div>
            <div className="mt-3">
              <p className="text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                目標儲蓄罐
              </p>
              <p className="mt-0.5 truncate text-[18px] font-bold leading-tight tabular-nums text-[#1D1D1F] dark:text-white">
                {displayHkd(safeToSpend.reservedFundCents, hideAmounts, { hideZeroCents: true })}
              </p>
              <p className="mt-1 truncate text-[11px] text-[#8E8E93]">
                {activeFunds.length > 0
                  ? `${activeFunds.length} 個目標${
                      fundsOverallPct !== null
                        ? ` · ${hideAmounts ? '••%' : `${fundsOverallPct}%`}`
                        : ''
                    }`
                  : '預留交稅／旅行'}
              </p>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
              <div
                className="h-full rounded-full bg-[#34C759] transition-colors duration-300 dark:bg-[#30D158]"
                style={{
                  width: hideAmounts ? '0%' : `${Math.min(100, Math.max(0, fundsOverallPct ?? 0))}%`,
                }}
              />
            </div>
          </button>
          )}

          {/* Tile 3: 出糧先儲後洗（受「儲蓄與大額規劃」模組控制） */}
          {featureModules.savingsPlanning && (
          <button
            type="button"
            onClick={() => {
              setPaydayInitialIncomeCents(null);
              setPaydaySplitOpen(true);
            }}
            className="lf-bento-tile flex flex-col justify-between p-3.5 text-left"
          >
            <div className="flex w-full items-center justify-between">
              <div className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#FF9500]/12 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                <Sparkles className="h-4 w-4" />
              </div>
              <ChevronRight className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
            </div>
            <div className="mt-3">
              <p className="text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                出糧先儲後洗
              </p>
              <p className="mt-0.5 text-[18px] font-bold leading-tight tabular-nums text-[#1D1D1F] dark:text-white">
                50 / 30 / 20
              </p>
              <p className="mt-1 truncate text-[11px] text-[#8E8E93]">
                一鍵自動分配儲蓄
              </p>
            </div>
          </button>
          )}

          {/* Tile 4: 14 日扣帳雷達 & 固定訂閱（受「帳單與對數效率」模組控制） */}
          {featureModules.billingReconcile && (
          <button
            type="button"
            onClick={() => toggleDrawer('bills')}
            aria-expanded={expandedDrawer === 'bills'}
            className={`lf-bento-tile flex flex-col justify-between p-3.5 text-left ${
              expandedDrawer === 'bills'
                ? 'ring-2 ring-[#5856D6]/45 dark:ring-[#5E5CE6]/55'
                : ''
            }`}
          >
            <div className="flex w-full items-center justify-between">
              <div
                className={`flex h-8 w-8 items-center justify-center rounded-[10px] ${
                  billGuard && !billGuard.isSafe
                    ? 'bg-[#FF3B30]/12 text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                    : 'bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                }`}
              >
                {billGuard && !billGuard.isSafe ? (
                  <ShieldAlert className="h-4 w-4" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
              </div>
              {expandedDrawer === 'bills' ? (
                <ChevronUp className="h-4 w-4 text-[#5856D6] dark:text-[#A5A4FF]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
              )}
            </div>
            <div className="mt-3">
              <p className="text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                14 日扣帳雷達
              </p>
              <p
                className={`mt-0.5 truncate text-[18px] font-bold leading-tight tabular-nums ${
                  billGuard && !billGuard.isSafe
                    ? 'text-[#FF3B30] dark:text-[#FF453A]'
                    : !billGuard || billGuard.upcomingTotalCents === 0
                      ? 'text-[#34C759] dark:text-[#30D158]'
                      : 'text-[#1D1D1F] dark:text-white'
                }`}
              >
                {billGuard && !billGuard.isSafe
                  ? `尚差 ${displayHkd(billGuard.shortfallCents, hideAmounts, {
                      showPrefix: false,
                      hideZeroCents: true,
                    })}`
                  : billGuard && billGuard.upcomingTotalCents > 0
                    ? `待扣 ${displayHkd(billGuard.upcomingTotalCents, hideAmounts, {
                        showPrefix: false,
                        hideZeroCents: true,
                      })}`
                    : '資金充足'}
              </p>
              <p className="mt-1 truncate text-[11px] text-[#8E8E93]">
                {billGuard && billGuard.items.length > 0
                  ? `未來 14 日 ${billGuard.items.length} 項扣帳`
                  : safeToSpend.remainingFixedBillsCents > 0
                    ? `14 日內無扣帳 · 本期其餘待扣 ${displayHkd(safeToSpend.remainingFixedBillsCents, hideAmounts, { hideZeroCents: true })}`
                    : upcomingBills.length > 0
                      ? `未來 14 日無扣帳（共 ${upcomingBills.length} 項訂閱）`
                      : '暫無待扣固定帳單'}
              </p>
            </div>
          </button>
          )}
        </div>

        {/* AA 待收款精簡膠囊列（受「AA 拆帳與情侶對數」模組控制） */}
        {featureModules.aaCouple && openAaReceivables.length > 0 && (
          <button
            type="button"
            onClick={() => toggleDrawer('aa')}
            aria-expanded={expandedDrawer === 'aa'}
            className="ios-card mt-3 flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition active:scale-[0.99]"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[#FF9500]/12 text-[#FF9500] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]">
                <Users className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                  AA 待收款
                </p>
                <p className="text-[11px] text-[#8E8E93]">
                  {openAaReceivables.length} 筆待追數
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="text-[14px] font-semibold tabular-nums text-[#FF9500] dark:text-[#FF9F0A]">
                {displayHkd(aaPendingCents, hideAmounts, { hideZeroCents: true })}
              </span>
              {expandedDrawer === 'aa' ? (
                <ChevronUp className="h-4 w-4 text-[#8E8E93]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
              )}
            </div>
          </button>
        )}

        {/* 原地展開之 Bento 明細抽屜 */}
        {expandedDrawer === 'envelopes' && (
          <div className="ios-card mt-3 overflow-hidden px-3.5 py-3 animate-fade-in">
            {visibleEnvelopes.length === 0 ? (
              <p className="py-3 text-center text-[12px] text-[#8E8E93]">
                尚未設定分類預算，可在「設定 → 分類」配置每月額度。
              </p>
            ) : (
              <div>
                {displayedEnvelopes.map((env, idx) => {
                  const ratio =
                    env.allocatedCents > 0
                      ? Math.max(0, env.spentCents) / env.allocatedCents
                      : 0;
                  const pct = Math.min(100, Math.round(ratio * 100));
                  const isOver = env.allocatedCents > 0 && env.spentCents > env.allocatedCents;
                  const remainCents = env.allocatedCents - env.spentCents;

                  return (
                    <div key={env.id}>
                      <div className="flex items-center gap-3 px-1 py-2.5">
                        <IconBadge icon={env.icon} size="sm" tone={isOver ? 'red' : 'accent'} />
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex items-baseline justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                                {env.expenseAccountName}
                              </span>
                              {env.allocatedCents > 0 && (
                                <span
                                  className={`shrink-0 text-[11px] font-medium tabular-nums ${
                                    isOver
                                      ? 'text-[#FF3B30] dark:text-[#FF453A]'
                                      : 'text-[#8E8E93]'
                                  }`}
                                >
                                  {isOver
                                    ? `超支 ${displayHkd(Math.abs(remainCents), hideAmounts, {
                                        showPrefix: false,
                                        hideZeroCents: true,
                                      })}`
                                    : `剩 ${displayHkd(remainCents, hideAmounts, {
                                        showPrefix: false,
                                        hideZeroCents: true,
                                      })}`}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[12px] tabular-nums">
                              <strong
                                className={
                                  isOver
                                    ? 'font-semibold text-[#FF3B30] dark:text-[#FF453A]'
                                    : 'font-semibold text-[#1D1D1F] dark:text-white'
                                }
                              >
                                {displayHkd(env.spentCents, hideAmounts, {
                                  hideZeroCents: true,
                                })}
                              </strong>
                              <span className="text-[11px] text-[#8E8E93]">
                                {' / '}
                                {displayHkd(env.allocatedCents, hideAmounts, {
                                  hideZeroCents: true,
                                })}
                              </span>
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#767680]/15 dark:bg-[#767680]/30">
                            <div
                              className={`h-full rounded-full transition-colors duration-300 ${
                                isOver
                                  ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                                  : ratio > 0.85
                                    ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                                    : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                      {idx < displayedEnvelopes.length - 1 && (
                        <div className="ml-[46px] border-b border-black/[0.06] dark:border-white/[0.08]" />
                      )}
                    </div>
                  );
                })}

                {visibleEnvelopes.length > 4 && (
                  <>
                    <div className="border-b border-black/[0.06] dark:border-white/[0.08]" />
                    <button
                      type="button"
                      onClick={() => setShowAllEnvelopes((v) => !v)}
                      className="flex w-full items-center justify-center gap-1 pt-2.5 pb-0.5 text-[12px] font-medium text-[#007AFF] transition active:opacity-70 dark:text-[#0A84FF]"
                    >
                      {showAllEnvelopes ? (
                        <>
                          收合分類 <ChevronUp className="h-3.5 w-3.5" />
                        </>
                      ) : (
                        <>
                          顯示全部（共 {visibleEnvelopes.length} 項）{' '}
                          <ChevronDown className="h-3.5 w-3.5" />
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {expandedDrawer === 'sinkingFunds' && (
          <div className="ios-card mt-3 overflow-hidden px-3.5 py-3 animate-fade-in">
            <SinkingFundsSection
              funds={summary.sinkingFunds ?? []}
              reservedFundCents={safeToSpend.reservedFundCents}
              hideAmounts={hideAmounts}
              embedded={true}
              onChanged={() => onSinkingFundsChanged?.()}
            />
          </div>
        )}

        {expandedDrawer === 'aa' && openAaReceivables.length > 0 && (
          <div className="ios-card mt-3 overflow-hidden px-3.5 py-3 animate-fade-in">
            <AaReceivablesSection
              receivables={openAaReceivables}
              totalPendingCents={aaPendingCents}
              paymentAccounts={paymentAccounts}
              hideAmounts={hideAmounts}
              embedded={true}
              onChanged={() => onAaReceivablesChanged?.()}
            />
          </div>
        )}

        {expandedDrawer === 'bills' && (
          <div className="ios-card mt-3 overflow-hidden px-3.5 py-3 animate-fade-in">
            {billGuard && (
              <div
                className={`mb-2.5 flex items-center justify-between rounded-xl px-3 py-2 text-[12px] ${
                  billGuard.isSafe
                    ? 'bg-[#34C759]/10 text-[#248A3D] dark:bg-[#30D158]/16 dark:text-[#30D158]'
                    : 'bg-[#FF3B30]/10 text-[#D70015] dark:bg-[#FF453A]/16 dark:text-[#FF453A]'
                }`}
              >
                <span className="font-semibold">
                  {billGuard.isSafe
                    ? '未來 14 日自動扣帳資金充足'
                    : `未來 14 日扣帳尚差 ${displayHkd(billGuard.shortfallCents, hideAmounts)}`}
                </span>
                <span className="tabular-nums font-medium opacity-85">
                  {billGuard.items.length} 項
                </span>
              </div>
            )}
            {upcomingBills.length === 0 ? (
              <p className="py-3 text-center text-[12px] text-[#8E8E93]">
                尚未設定固定訂閱項目，可在「設定 → 訂閱」頁新增。
              </p>
            ) : (
              <div>
                {upcomingBills.map((bill, idx) => (
                  <div key={bill.id}>
                    <div className="flex items-center justify-between px-1 py-2.5">
                      <div className="flex items-center gap-3">
                        <div className="flex h-8 w-8 flex-col items-center justify-center rounded-[10px] bg-[#F2F2F7] text-[9px] font-semibold text-[#8E8E93] dark:bg-[#2C2C2E]">
                          <span>每月</span>
                          <span className="text-[12px] font-bold leading-none text-[#1D1D1F] dark:text-white">
                            {bill.dayOfMonth}
                          </span>
                        </div>
                        <div>
                          <p className="text-[13px] font-semibold text-[#1D1D1F] dark:text-white">
                            {bill.title}
                          </p>
                          <p className="text-[11px] text-[#8E8E93]">
                            {bill.expenseAccountName ?? '固定開支'}
                          </p>
                        </div>
                      </div>

                      <div className="text-right">
                        <p className="text-[13px] font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                          {displayHkd(bill.amountCents, hideAmounts)}
                        </p>
                        {bill.isPaidThisMonth ? (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-[#34C759] dark:text-[#30D158]">
                            <CheckCircle2 className="h-3 w-3" /> 已扣數
                          </span>
                        ) : (() => {
                          const cd = getNextMonthlyDayCountdown(bill.dayOfMonth);
                          return cd.daysUntil <= 14 ? (
                            <span className="text-[10px] font-medium text-[#FF9500] dark:text-[#FF9F0A]">
                              14 日內 · 剩 {cd.daysUntil} 天
                            </span>
                          ) : (
                            <span className="text-[10px] font-medium text-[#8E8E93]">
                              {cd.daysUntil} 天後到期（14 日後）
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                    {idx < upcomingBills.length - 1 && (
                      <div className="ml-[46px] border-b border-black/[0.06] dark:border-white/[0.08]" />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Apple Wallet 風格近期交易（預設精選最新 5 筆） */}
      <section className="lf-card-rise lf-stagger-3">
        {catchUpInfo.needed && !catchUpDismissed && (
          <div className="mb-3 space-y-2 rounded-2xl border border-[#007AFF]/20 bg-[#007AFF]/8 px-3.5 py-3 dark:border-[#0A84FF]/25 dark:bg-[#0A84FF]/12">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  歡迎返嚟！（上次記帳係 {catchUpInfo.daysSinceLastEntry} 日前）
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[#6E6E73] dark:text-[#AEAEB2]">
                  唔使逐筆追返舊數，貼一張銀行截圖或直接更新戶口餘額，30 秒無痛對齊即可繼續！
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCatchUpDismissed(true);
                  if (typeof window !== 'undefined') {
                    window.localStorage.setItem(
                      'ledgerflow-catchup-dismissed-until',
                      String(Date.now() + 7 * 86_400_000),
                    );
                  }
                }}
                className="shrink-0 text-[11px] font-medium text-[#8E8E93] active:opacity-60"
              >
                略過
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {onOpenQuickDraft && (
                <button
                  type="button"
                  onClick={() => onOpenQuickDraft(null)}
                  className="rounded-full bg-[#007AFF] px-3 py-1 text-[11px] font-semibold text-white transition active:scale-[0.97] dark:bg-[#0A84FF]"
                >
                  記一筆／截圖補帳
                </button>
              )}
              <button
                type="button"
                onClick={onGoToLedger}
                className="rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-[#1D1D1F] transition active:scale-[0.97] dark:bg-[#2C2C2E] dark:text-white"
              >
                去帳本一鍵平帳
              </button>
            </div>
          </div>
        )}
        {duplicateGroups.length > 0 && (
          <div className="mb-3 flex items-center justify-between gap-2.5 rounded-2xl border border-[#FF9500]/28 bg-[#FF9500]/10 px-3.5 py-2.5 dark:border-[#FF9F0A]/28 dark:bg-[#FF9F0A]/14">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FF9500]/18 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]">
                <CopyCheck className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                  偵測到 {duplicateGroups.length} 組疑似同一筆付款
                </p>
                <p className="truncate text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
                  {duplicateGroups[0]!.merchantSummary} ·{' '}
                  {displayHkd(duplicateGroups[0]!.amountCents, hideAmounts)} ×{' '}
                  {duplicateGroups[0]!.entries.length}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDuplicateMergeOpen(true)}
              className="shrink-0 rounded-full bg-[#FF9500] px-3 py-1.5 text-[11px] font-bold text-white transition active:scale-[0.97] dark:bg-[#FF9F0A] dark:text-[#1D1D1F]"
            >
              查看／處理
            </button>
          </div>
        )}

        <div className="mb-2 flex items-center justify-between px-1.5">
          <h2 className="text-[13px] font-semibold text-[#6E6E73] dark:text-[#8E8E93]">
            近期交易
          </h2>
          <button
            type="button"
            onClick={onGoToLedger}
            className="text-[13px] font-medium text-[#007AFF] active:opacity-60 dark:text-[#0A84FF]"
          >
            查看全部
          </button>
        </div>

        {groupedRecent.length === 0 ? (
          <div className="ios-card px-4 py-8 text-center text-[13px] text-[#8E8E93]">
            暫未有交易紀錄，點下方「+」記帳或上方語音按鈕即可即時記帳。
          </div>
        ) : (
          <div className="space-y-3.5">
            {groupedRecent.map((group) => (
              <div key={group.dateKey}>
                <div className="mb-1.5 flex items-center justify-between px-2">
                  <span className="text-[12px] font-semibold text-[#8E8E93]">{group.label}</span>
                  {group.netSpendCents > 0 && (
                    <span className="text-[11px] font-medium tabular-nums text-[#8E8E93]">
                      支出 {displayHkd(group.netSpendCents, hideAmounts, { hideZeroCents: true })}
                    </span>
                  )}
                </div>

                <div className="ios-card overflow-hidden">
                  {group.items.map((entry, idx) => {
                    const avatar = resolveEntryAvatar(entry);
                    const expenseLines = entry.lines.filter((l) => l.accountKind === 'expense');
                    const isSplitEntry = entry.isSplit || expenseLines.length >= 2;
                    const categorySummary =
                      expenseLines.length > 0
                        ? expenseLines.map((l) => l.accountName).join(' + ')
                        : '';
                    const paymentLine = entry.lines.find(
                      (l) => l.accountKind === 'asset' || l.accountKind === 'liability',
                    );
                    const amountColor =
                      entry.txKind === 'income' || entry.txKind === 'refund'
                        ? 'text-[#34C759] dark:text-[#30D158]'
                        : entry.txKind === 'transfer' || entry.txKind === 'adjustment'
                          ? 'text-[#8E8E93]'
                          : 'text-[#1D1D1F] dark:text-white';
                    const signPrefix =
                      entry.txKind === 'income' || entry.txKind === 'refund'
                        ? '+'
                        : entry.txKind === 'expense'
                          ? '-'
                          : '';

                    return (
                      <div key={entry.id}>
                        <button
                          type="button"
                          onClick={() => onEditEntry(entry)}
                          className="flex w-full items-center gap-3 px-4 py-3 text-left transition active:bg-black/[0.04] dark:active:bg-white/[0.05]"
                        >
                          <IconBadge icon={avatar.iconKey} tone={avatar.tone} size="md" />

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[#1D1D1F] dark:text-white">
                                {entry.merchantName}
                              </span>
                              {isSplitEntry && (
                                <span className="shrink-0 rounded-md bg-[#5856D6]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                                  拆帳
                                </span>
                              )}
                              {entry.originalCurrency !== 'HKD' &&
                                entry.originalAmountCents !== null && (
                                  <span className="shrink-0 rounded-md bg-[#007AFF]/10 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]">
                                    {formatForeignAmount(
                                      entry.originalAmountCents,
                                      entry.originalCurrency,
                                    )}
                                  </span>
                                )}
                              {entry.receiptKey && (
                                <Paperclip className="h-3.5 w-3.5 shrink-0 text-[#8E8E93]" aria-label="附有收據圖片" />
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[12px] text-[#8E8E93]">
                              {formatHkTimeOnly(entry.occurredAt)}
                              {categorySummary ? ` · ${categorySummary}` : ''}
                              {paymentLine ? ` · ${paymentLine.accountName}` : ''}
                              {entry.excludeFromBudget ? ' · 不計收支' : ''}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <span
                              className={`text-[15px] font-semibold tabular-nums ${amountColor}`}
                            >
                              {hideAmounts
                                ? 'HK$••••'
                                : `${signPrefix}${displayHkd(entry.amountCents, false)}`}
                            </span>
                            <ChevronRight className="h-4 w-4 text-[#C7C7CC] dark:text-[#48484A]" />
                          </div>
                        </button>
                        {idx < group.items.length - 1 && (
                          <div className="ml-[64px] border-b border-black/[0.06] dark:border-white/[0.08]" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <Suspense fallback={null}>
        {duplicateMergeOpen && (
          <DuplicateMergeModal
            open={duplicateMergeOpen}
            groups={duplicateGroups}
            onClose={() => setDuplicateMergeOpen(false)}
            onMerged={() => {
              onAaReceivablesChanged?.();
            }}
            onDismissed={() => {
              setDupDismissNonce((n) => n + 1);
              onAaReceivablesChanged?.();
            }}
          />
        )}
        {paydaySplitOpen && (
          <PaydaySplitModal
            open={paydaySplitOpen}
            initialIncomeCents={paydayInitialIncomeCents}
            hideAmounts={hideAmounts}
            onClose={() => {
              setPaydaySplitOpen(false);
              setPaydayInitialIncomeCents(null);
            }}
            onApplied={() => {
              if (currentCycleId) {
                markPaydayRitualDone(currentCycleId);
                setDismissedPaydayCycle(currentCycleId);
              }
              setPaydaySplitOpen(false);
              setPaydayInitialIncomeCents(null);
              onSinkingFundsChanged?.();
            }}
          />
        )}
      </Suspense>
    </div>
  );
}
