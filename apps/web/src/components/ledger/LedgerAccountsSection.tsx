import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Camera,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Pencil,
  Plus,
  Scale,
  Sparkles,
  Star,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { EntityIcon } from '../EntityIcon';
import {
  centsToDecimalString,
  formatForeignAmount,
  getCurrencyInfo,
  getNextMonthlyDayCountdown,
  isNonLiquidAssetSubType,
  parseHkdStringToCents,
  type AccountDto,
} from '@ledgerflow/shared';
import { api } from '../../lib/api';
import { computeInvestmentPnL, computeTimeDepositMetrics } from '../../lib/asset-portfolio';
import { rankCreditCardsByGracePeriod } from '../../lib/card-grace-period';
import { computeForeignAccountValuation } from '../../lib/fx-portfolio';
import { calculateCardMonthlyRewards } from '../../lib/hk-card-rewards';
import { localSettleMaturedTimeDeposit } from '../../lib/local-engine/vault-core';
import { loadVault, type LedgerVaultData } from '../../lib/local-engine/vault-store';
import { triggerHaptic } from '../../lib/native';
import { displayHkd } from '../../lib/privacy';
import { ModalSheet } from '../ModalSheet';
import { ScreenshotAccountSetupPanel } from '../ScreenshotAccountSetupPanel';
import { BatchMarketValueModal } from './BatchMarketValueModal';

interface LedgerAccountsSectionProps {
  activePaymentAccounts: AccountDto[];
  archivedAccounts: AccountDto[];
  manageAccountsMode: boolean;
  showArchivedAccounts: boolean;
  accountBusyId: string | null;
  hideAmounts: boolean;
  onToggleManageMode: () => void;
  onToggleShowArchived: () => void;
  onAddAccount: () => void;
  onEditAccount: (account: AccountDto) => void;
  onReconcile: (account: AccountDto) => void;
  onRepayCreditCard?: (accountId: string, amountCents: number) => void;
  onReorderAccount: (index: number, direction: -1 | 1) => void;
  onArchiveAccount: (account: AccountDto, archive: boolean) => void;
  onDeleteAccount: (account: AccountDto) => void;
  onPortfolioChanged?: (message?: string) => void;
}

export function LedgerAccountsSection({
  activePaymentAccounts,
  archivedAccounts,
  manageAccountsMode,
  showArchivedAccounts,
  accountBusyId,
  hideAmounts,
  onToggleManageMode,
  onToggleShowArchived,
  onAddAccount,
  onEditAccount,
  onReconcile,
  onRepayCreditCard,
  onReorderAccount,
  onArchiveAccount,
  onDeleteAccount,
  onPortfolioChanged,
}: LedgerAccountsSectionProps) {
  const [vaultSnap, setVaultSnap] = useState<LedgerVaultData | null>(null);
  const [liveFxRates, setLiveFxRates] = useState<Record<string, number> | null>(null);
  const [revaluingId, setRevaluingId] = useState<string | null>(null);
  const [settlingTdId, setSettlingTdId] = useState<string | null>(null);
  const [settleTargetBankId, setSettleTargetBankId] = useState('');
  const [settleInterestText, setSettleInterestText] = useState('0');
  const [settleBusy, setSettleBusy] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [screenshotInitOpen, setScreenshotInitOpen] = useState(false);
  const [draggingAccountId, setDraggingAccountId] = useState<string | null>(null);
  const dragReorderRef = useRef<{ accId: string; lastY: number } | null>(null);

  const holdingAccounts = useMemo(
    () =>
      activePaymentAccounts.filter(
        (a) => a.kind === 'asset' && (a.subType === 'investment' || a.subType === 'mpf'),
      ),
    [activePaymentAccounts],
  );

  const { graceById, topGraceId } = useMemo(() => {
    const ranked = rankCreditCardsByGracePeriod(activePaymentAccounts);
    return {
      graceById: new Map(ranked.map((g) => [g.accountId, g])),
      topGraceId: ranked[0]?.accountId ?? null,
    };
  }, [activePaymentAccounts]);

  useEffect(() => {
    let active = true;
    void Promise.all([loadVault(), api.getFxRates()]).then(([v, rates]) => {
      if (!active) return;
      setVaultSnap(v);
      setLiveFxRates(rates.ratesToHkd);
    });
    return () => {
      active = false;
    };
  }, [activePaymentAccounts]);

  async function handleFxRevalue(accountId: string, liveHkdCents: number, currency: string) {
    if (revaluingId) return;
    setRevaluingId(accountId);
    try {
      await api.reconcileAccount(accountId, {
        actualBalanceCents: liveHkdCents,
        note: `依即時 ${currency} 匯率重估港幣市值`,
      });
      triggerHaptic('success');
      onPortfolioChanged?.(`已依即時 ${currency} 匯率重估港幣市值`);
    } finally {
      setRevaluingId(null);
    }
  }

  const liquidBanks = useMemo(
    () =>
      activePaymentAccounts.filter(
        (a) => a.kind === 'asset' && !isNonLiquidAssetSubType(a.subType),
      ),
    [activePaymentAccounts],
  );

  const cardRewardsById = useMemo(() => {
    const map = new Map<string, ReturnType<typeof calculateCardMonthlyRewards>[number]>();
    if (!vaultSnap) return map;
    for (const s of calculateCardMonthlyRewards(vaultSnap)) {
      map.set(s.accountId, s);
    }
    return map;
  }, [vaultSnap]);

  async function handleConfirmSettleTd(tdId: string) {
    if (!settleTargetBankId || settleBusy) return;
    let interestCents = 0;
    if (settleInterestText.trim()) {
      try {
        interestCents = Math.max(0, parseHkdStringToCents(settleInterestText.trim()));
      } catch {
        interestCents = 0;
      }
    }
    setSettleBusy(true);
    try {
      await localSettleMaturedTimeDeposit({
        timeDepositAccountId: tdId,
        targetBankAccountId: settleTargetBankId,
        interestCents,
      });
      setSettlingTdId(null);
      triggerHaptic('success');
      onPortfolioChanged?.();
    } finally {
      setSettleBusy(false);
    }
  }
  return (
    <section className="ios-card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-[#1D1D1F] dark:text-white">帳戶結餘</h3>
          <p className="text-[11px] text-[#8E8E93]">
            {manageAccountsMode ? '排序、編輯或封存帳戶' : '即時餘額與對帳校準'}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleManageMode}
            className={`rounded-full px-3 py-1 text-[12px] font-semibold transition ${
              manageAccountsMode
                ? 'bg-[#1D1D1F] text-white dark:bg-white dark:text-black'
                : 'bg-[#767680]/12 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white'
            }`}
          >
            {manageAccountsMode ? '完成' : '管理'}
          </button>
          <button
            type="button"
            onClick={onAddAccount}
            className="lf-accent-bg inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-semibold transition active:opacity-80"
          >
            <Plus className="h-3.5 w-3.5" />
            新增
          </button>
        </div>
      </div>

      {!manageAccountsMode && (
        <button
          type="button"
          onClick={() => setScreenshotInitOpen(true)}
          className="mb-3 inline-flex w-full items-center justify-center gap-1.5 rounded-[12px] bg-[#007AFF]/10 py-2 text-[12px] font-semibold text-[#007AFF] transition active:opacity-80 dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]"
        >
          <Camera className="h-3.5 w-3.5" />
          截圖一鍵開戶／對齊餘額
        </button>
      )}

      {holdingAccounts.length > 0 && !manageAccountsMode && (
        <button
          type="button"
          onClick={() => setBatchOpen(true)}
          className="lf-accent-soft mb-3 inline-flex w-full items-center justify-center gap-1.5 rounded-[12px] py-2 text-[12px] font-semibold transition active:opacity-80"
        >
          <TrendingUp className="h-3.5 w-3.5" />
          批量更新市值（{holdingAccounts.length} 個股票／ETF／強積金戶口）
        </button>
      )}

      <ModalSheet
        open={screenshotInitOpen}
        onClose={() => setScreenshotInitOpen(false)}
        ariaLabel="截圖一鍵開戶／對齊餘額"
        panelClassName="max-h-[90dvh] overflow-y-auto p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-[16px] font-bold text-[#1D1D1F] dark:text-white">
              截圖一鍵開戶／對齊餘額
            </h3>
            <p className="text-[11px] text-[#8E8E93]">
              本機離線辨識並自動去敏，確認後先會開戶與鎖定基準
            </p>
          </div>
          <button
            type="button"
            onClick={() => setScreenshotInitOpen(false)}
            aria-label="關閉截圖開戶"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-[#767680]/14 text-[#6E6E73] dark:bg-[#767680]/28 dark:text-[#AEAEB2]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <ScreenshotAccountSetupPanel
          accounts={activePaymentAccounts}
          onApplied={(res) => {
            setScreenshotInitOpen(false);
            triggerHaptic('success');
            const msgParts: string[] = [];
            if (res.createdCount > 0) msgParts.push(`開立 ${res.createdCount} 個`);
            if (res.updatedCount > 0) msgParts.push(`更新 ${res.updatedCount} 個`);
            onPortfolioChanged?.(
              `截圖開戶完成：${msgParts.join('、') || '已更新'}帳戶（已鎖定現時基準）`,
            );
          }}
        />
      </ModalSheet>

      <BatchMarketValueModal
        open={batchOpen}
        accounts={holdingAccounts}
        assetMeta={vaultSnap?.assetMeta}
        onClose={() => setBatchOpen(false)}
        onSuccess={() => {
          triggerHaptic('success');
          onPortfolioChanged?.('已批量更新股票／ETF／強積金市值');
        }}
      />

      <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
        {activePaymentAccounts.map((acc, idx) => {
          const isCard = acc.kind === 'liability';
          const cardGrace = isCard ? graceById.get(acc.id) : undefined;
          const isTopGraceCard = Boolean(cardGrace && acc.id === topGraceId);
          const isNonLiquid = acc.kind === 'asset' && isNonLiquidAssetSubType(acc.subType);
          const nonLiquidBadge =
            acc.subType === 'time_deposit'
              ? '定期存款'
              : acc.subType === 'investment'
                ? '股票投資'
                : acc.subType === 'mpf'
                  ? '強積金'
                  : null;
          const isBusy = accountBusyId === acc.id;
          const statementCountdown =
            isCard && acc.statementDay ? getNextMonthlyDayCountdown(acc.statementDay) : null;
          const dueCountdown =
            isCard && acc.paymentDueDay ? getNextMonthlyDayCountdown(acc.paymentDueDay) : null;
          const isDueSoon = Boolean(
            isCard && acc.balanceCents > 0 && dueCountdown && dueCountdown.daysUntil <= 5,
          );
          const isUrgentDue = Boolean(isDueSoon && dueCountdown && dueCountdown.daysUntil <= 2);
          const cardReward = isCard ? cardRewardsById.get(acc.id) : undefined;
          const accMeta = vaultSnap?.assetMeta?.[acc.id];
          const tdMetrics =
            acc.subType === 'time_deposit' && accMeta
              ? computeTimeDepositMetrics(acc.balanceCents, accMeta)
              : null;
          const invPnL =
            (acc.subType === 'investment' || acc.subType === 'mpf') && accMeta
              ? computeInvestmentPnL(acc.balanceCents, accMeta)
              : null;
          const fxVal =
            acc.currency && acc.currency.toUpperCase() !== 'HKD' && accMeta
              ? computeForeignAccountValuation(acc, accMeta, liveFxRates)
              : null;

          const isDraggingThis = draggingAccountId === acc.id;

          return (
            <div
              key={acc.id}
              className={`py-2.5 first:pt-0 last:pb-0 transition-colors ${
                isDraggingThis
                  ? 'rounded-xl bg-[#007AFF]/8 px-2 ring-2 ring-[#007AFF]/40 dark:bg-[#0A84FF]/14 dark:ring-[#0A84FF]/50'
                  : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  {manageAccountsMode && (
                    <div
                      role="slider"
                      aria-label={`拖動排序 ${acc.name}`}
                      aria-valuenow={idx + 1}
                      aria-valuemin={1}
                      aria-valuemax={activePaymentAccounts.length}
                      tabIndex={0}
                      onTouchStart={(e) => {
                        if (isBusy || e.touches.length !== 1) return;
                        dragReorderRef.current = { accId: acc.id, lastY: e.touches[0]!.clientY };
                        setDraggingAccountId(acc.id);
                        triggerHaptic('light');
                      }}
                      onTouchMove={(e) => {
                        const drag = dragReorderRef.current;
                        if (!drag || drag.accId !== acc.id || e.touches.length !== 1 || isBusy) return;
                        const y = e.touches[0]!.clientY;
                        const dy = y - drag.lastY;
                        if (dy <= -38 && idx > 0) {
                          drag.lastY = y;
                          triggerHaptic('light');
                          onReorderAccount(idx, -1);
                        } else if (dy >= 38 && idx < activePaymentAccounts.length - 1) {
                          drag.lastY = y;
                          triggerHaptic('light');
                          onReorderAccount(idx, 1);
                        }
                      }}
                      onTouchEnd={() => {
                        dragReorderRef.current = null;
                        setDraggingAccountId(null);
                      }}
                      onTouchCancel={() => {
                        dragReorderRef.current = null;
                        setDraggingAccountId(null);
                      }}
                      className="flex h-9 w-7 shrink-0 touch-none cursor-grab items-center justify-center rounded-lg text-[#8E8E93] active:cursor-grabbing active:text-[#007AFF] dark:active:text-[#0A84FF]"
                      title="按住上下拖動排序"
                    >
                      <GripVertical className="h-4 w-4" />
                    </div>
                  )}
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] ${
                      isCard
                        ? 'bg-[#FF3B30]/10 text-[#D70015] dark:bg-[#FF453A]/18 dark:text-[#FF453A]'
                        : isNonLiquid
                          ? 'bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                          : 'lf-icon-squircle'
                    }`}
                  >
                    <EntityIcon icon={acc.icon || (isCard ? 'card' : 'bank')} size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[14px] font-semibold text-[#1D1D1F] dark:text-white">
                        {acc.name}
                      </span>
                      {isCard && (
                        <span className="shrink-0 rounded-md bg-[#FF3B30]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#FF3B30] dark:bg-[#FF453A]/20 dark:text-[#FF453A]">
                          信用卡
                        </span>
                      )}
                      {nonLiquidBadge && (
                        <span className="shrink-0 rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                          {nonLiquidBadge}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#8E8E93]">
                      {isCard ? '未還欠款' : isNonLiquid ? '帳面市值（不計安全餘額）' : '可用餘額'} · {acc.currency}
                    </p>
                    {isCard && (statementCountdown || dueCountdown) && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {statementCountdown && acc.statementDay && (
                          <span className="rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                            截數 每月{acc.statementDay}日（
                            {statementCountdown.daysUntil === 0
                              ? '今天'
                              : `${statementCountdown.daysUntil}天後`}
                            ）
                          </span>
                        )}
                        {dueCountdown && acc.paymentDueDay && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                              isUrgentDue
                                ? 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/22 dark:text-[#FF453A]'
                                : isDueSoon
                                  ? 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]'
                                  : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                            }`}
                          >
                            {cardGrace && cardGrace.paymentDueDateKey !== dueCountdown.nextDateKey
                              ? '上期還款'
                              : '還款'}{' '}
                            每月{acc.paymentDueDay}日（
                            {dueCountdown.daysUntil === 0
                              ? '今天到期'
                              : `剩${dueCountdown.daysUntil}天`}
                            ）
                          </span>
                        )}
                        {cardGrace && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                              isTopGraceCard && cardGrace.isOptimalWindow
                                ? 'bg-[#007AFF]/14 text-[#007AFF] dark:bg-[#0A84FF]/22 dark:text-[#64D2FF]'
                                : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                            }`}
                          >
                            今日新簽免息 {cardGrace.graceDays} 日（{cardGrace.paymentDueDateKey.slice(5)} 還款）
                            {isTopGraceCard && cardGrace.isOptimalWindow && (
                              <span className="ml-1 inline-flex items-center gap-0.5">
                                <Star className="h-2.5 w-2.5" />
                                最抵
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    )}
                    {/* v3.6: 信用卡本期已賺回贈標籤 */}
                    {cardReward && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-[#34C759]/12 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                          <Sparkles className="h-2.5 w-2.5" />
                          本期回贈 +{displayHkd(cardReward.cappedEarnedCents, hideAmounts)}
                          {cardReward.monthlyCapCents !== null
                            ? ` / 上限 ${displayHkd(cardReward.monthlyCapCents, hideAmounts, { showPrefix: false, hideZeroCents: true })}`
                            : ''}
                        </span>
                      </div>
                    )}
                    {/* v3.6: 定期存款利率、到期倒數與預計利息 */}
                    {tdMetrics && (tdMetrics.aprBps || tdMetrics.maturityDate) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {tdMetrics.aprBps && (
                          <span className="rounded-md bg-[#5856D6]/12 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]">
                            {(tdMetrics.aprBps / 100).toFixed(2)}% p.a.
                          </span>
                        )}
                        {tdMetrics.maturityDate && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                              tdMetrics.isMatured
                                ? 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/22 dark:text-[#FF453A]'
                                : tdMetrics.isMaturingSoon
                                  ? 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/22 dark:text-[#FF9F0A]'
                                  : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                            }`}
                          >
                            到期 {tdMetrics.maturityDate}
                            {tdMetrics.daysUntilMaturity !== null
                              ? tdMetrics.daysUntilMaturity < 0
                                ? `（已逾期 ${Math.abs(tdMetrics.daysUntilMaturity)} 天）`
                                : tdMetrics.daysUntilMaturity === 0
                                  ? '（今日到期）'
                                  : `（剩 ${tdMetrics.daysUntilMaturity} 天）`
                              : ''}
                          </span>
                        )}
                        {tdMetrics.estimatedInterestCents > 0 && (
                          <span className="rounded-md bg-[#34C759]/12 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                            預計息 +{displayHkd(tdMetrics.estimatedInterestCents, hideAmounts)}
                          </span>
                        )}
                      </div>
                    )}
                    {/* v3.7: 外幣原幣結餘、即時市值與匯兌損益 */}
                    {fxVal && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="rounded-md bg-[#007AFF]/12 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/20 dark:text-[#64D2FF]">
                          {hideAmounts
                            ? `${getCurrencyInfo(fxVal.currency).symbol}••••`
                            : formatForeignAmount(fxVal.foreignBalanceCents, fxVal.currency)}
                          {' ≈ '}
                          {displayHkd(fxVal.liveHkdValueCents, hideAmounts, { hideZeroCents: true })}
                        </span>
                        {fxVal.fxGainCents !== null && fxVal.fxGainPercent !== null && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                              fxVal.fxGainCents >= 0
                                ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                                : 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                            }`}
                          >
                            匯兌 {fxVal.fxGainCents >= 0 ? '+' : ''}
                            {displayHkd(fxVal.fxGainCents, hideAmounts, { hideZeroCents: true })} (
                            {fxVal.fxGainPercent >= 0 ? `+${fxVal.fxGainPercent}%` : `${fxVal.fxGainPercent}%`})
                          </span>
                        )}
                        {!manageAccountsMode && Math.abs(fxVal.marketDeltaFromBookCents) >= 100 && (
                          <button
                            type="button"
                            disabled={revaluingId === acc.id}
                            onClick={() =>
                              void handleFxRevalue(acc.id, fxVal.liveHkdValueCents, fxVal.currency)
                            }
                            className="rounded-md bg-[#5856D6]/14 px-1.5 py-0.5 text-[10px] font-semibold text-[#5856D6] transition active:opacity-70 disabled:opacity-50 dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]"
                          >
                            {revaluingId === acc.id ? '重估中...' : '按匯率更新帳面'}
                          </button>
                        )}
                      </div>
                    )}
                    {/* v3.6: 投資／MPF 未實現盈虧 */}
                    {invPnL && invPnL.gainCents !== null && invPnL.gainPercent !== null && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className="rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                          成本 {displayHkd(invPnL.costBasisCents!, hideAmounts, { hideZeroCents: true })}
                        </span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                            invPnL.gainCents >= 0
                              ? 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]'
                              : 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                          }`}
                        >
                          {invPnL.gainCents >= 0 ? '賺 ' : '蝕 '}
                          {displayHkd(invPnL.gainCents, hideAmounts, { showSign: true, hideZeroCents: true })} (
                          {invPnL.gainPercent >= 0 ? `+${invPnL.gainPercent}%` : `${invPnL.gainPercent}%`})
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div
                  className={`flex shrink-0 ${
                    !manageAccountsMode && isCard && acc.balanceCents > 0
                      ? 'flex-col items-end gap-1'
                      : 'items-center gap-1.5'
                  }`}
                >
                  <span
                    className={`whitespace-nowrap text-[14px] font-semibold tabular-nums ${
                      isCard
                        ? 'text-[#FF3B30] dark:text-[#FF453A]'
                        : 'text-[#1D1D1F] dark:text-white'
                    }`}
                  >
                    {displayHkd(acc.balanceCents, hideAmounts)}
                  </span>
                  <div className="flex items-center gap-1">
                    {!manageAccountsMode && isCard && acc.balanceCents > 0 && onRepayCreditCard && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onRepayCreditCard(acc.id, acc.balanceCents)}
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-70 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                      >
                        還卡數
                      </button>
                    )}
                    {!manageAccountsMode &&
                      tdMetrics &&
                      acc.balanceCents > 0 &&
                      (tdMetrics.isMatured || tdMetrics.isMaturingSoon) &&
                      liquidBanks.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (settlingTdId === acc.id) {
                              setSettlingTdId(null);
                            } else {
                              setSettlingTdId(acc.id);
                              setSettleTargetBankId(liquidBanks[0]!.id);
                              setSettleInterestText(
                                centsToDecimalString(tdMetrics.estimatedInterestCents),
                              );
                            }
                          }}
                          className="inline-flex items-center whitespace-nowrap rounded-full bg-[#34C759]/14 px-2.5 py-1 text-[11px] font-semibold text-[#248A3D] transition active:opacity-70 dark:bg-[#30D158]/22 dark:text-[#30D158]"
                        >
                          到期轉回
                        </button>
                      )}
                    {!manageAccountsMode && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => onReconcile(acc)}
                        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold transition active:opacity-70 ${
                          isNonLiquid
                            ? 'bg-[#5856D6]/14 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]'
                            : 'bg-[#007AFF]/10 text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#0A84FF]'
                        }`}
                      >
                        {isNonLiquid ? '更新市值' : '校準'}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* v8.5: 信用卡信用額度、可用額度與使用率獨立整行（避免 390px 窄屏擠壓卡名） */}
              {isCard && acc.creditLimitCents && acc.creditLimitCents > 0 && (() => {
                const usedCents = Math.max(0, acc.balanceCents);
                const availCents = Math.max(0, acc.creditLimitCents - usedCents);
                const utilPct = Math.round((usedCents / acc.creditLimitCents) * 100);
                return (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-[46px]">
                    <span className="whitespace-nowrap rounded-md bg-[#767680]/12 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]">
                      額度 {displayHkd(acc.creditLimitCents, hideAmounts, { hideZeroCents: true })}
                    </span>
                    <span className="whitespace-nowrap rounded-md bg-[#007AFF]/10 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#007AFF] dark:bg-[#0A84FF]/18 dark:text-[#64D2FF]">
                      可用 {displayHkd(availCents, hideAmounts, { hideZeroCents: true })}
                    </span>
                    <span
                      className={`whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                        !hideAmounts && utilPct >= 70
                          ? 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]'
                          : !hideAmounts && utilPct >= 30
                            ? 'bg-[#FF9500]/14 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]'
                            : 'bg-[#767680]/12 text-[#6E6E73] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]'
                      }`}
                    >
                      使用率 {hideAmounts ? '••%' : `${utilPct}%`}
                    </span>
                  </div>
                );
              })()}

              {settlingTdId === acc.id && (
                <div className="mt-2 space-y-2 rounded-2xl bg-[#34C759]/10 p-3 animate-fade-in dark:bg-[#30D158]/14">
                  <p className="text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                    定期到期一鍵結算：將本金 {displayHkd(acc.balanceCents, hideAmounts)} 連利息轉回流動銀行
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={settleTargetBankId}
                      onChange={(e) => setSettleTargetBankId(e.target.value)}
                      className="rounded-xl bg-white px-2.5 py-1.5 text-xs font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                    >
                      {liquidBanks.map((b) => (
                        <option key={b.id} value={b.id}>
                          轉入：{b.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={settleInterestText}
                      onChange={(e) => setSettleInterestText(e.target.value)}
                      placeholder="實收利息 HK$"
                      className="rounded-xl bg-white px-2.5 py-1.5 text-right text-xs font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSettlingTdId(null)}
                      className="rounded-xl bg-[#767680]/16 px-3 py-1.5 text-[11px] font-semibold text-[#6E6E73] dark:text-[#AEAEB2]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={settleBusy}
                      onClick={() => void handleConfirmSettleTd(acc.id)}
                      className="rounded-xl bg-[#34C759] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50 dark:bg-[#30D158]"
                    >
                      {settleBusy ? '結算中...' : '確認本息轉回銀行'}
                    </button>
                  </div>
                </div>
              )}

              {manageAccountsMode && (
                <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5 animate-fade-in">
                  <button
                    type="button"
                    disabled={idx === 0 || isBusy}
                    onClick={() => onReorderAccount(idx, -1)}
                    aria-label={`上移 ${acc.name}`}
                    title="上移排序"
                    className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] bg-white p-2 text-[#6E6E73] transition hover:bg-[#F2F2F7] disabled:opacity-30 dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:hover:bg-[#3A3A3C]"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === activePaymentAccounts.length - 1 || isBusy}
                    onClick={() => onReorderAccount(idx, 1)}
                    aria-label={`下移 ${acc.name}`}
                    title="下移排序"
                    className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-black/[0.08] bg-white p-2 text-[#6E6E73] transition hover:bg-[#F2F2F7] disabled:opacity-30 dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:hover:bg-[#3A3A3C]"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onEditAccount(acc)}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#1D1D1F] transition hover:bg-[#F2F2F7] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-white dark:hover:bg-[#3A3A3C]"
                  >
                    <Pencil className="h-3 w-3" />
                    編輯
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onReconcile(acc)}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#007AFF] transition hover:bg-[#007AFF]/10 dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#0A84FF] dark:hover:bg-[#0A84FF]/18"
                  >
                    <Scale className="h-3 w-3" />
                    校準
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onArchiveAccount(acc, true)}
                    title="封存帳戶"
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#6E6E73] transition hover:border-[#FF9500]/40 hover:bg-[#FF9500]/10 hover:text-[#FF9500] dark:border-white/[0.1] dark:bg-[#2C2C2E] dark:text-[#98989D] dark:hover:bg-[#FF9F0A]/18 dark:hover:text-[#FF9F0A]"
                  >
                    <Archive className="h-3 w-3" />
                    封存
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onDeleteAccount(acc)}
                    title="刪除帳戶"
                    className="inline-flex items-center gap-1 rounded-lg border border-[#FF3B30]/25 bg-white px-2 py-1 text-[11px] font-medium text-[#FF3B30] transition hover:bg-[#FF3B30]/10 dark:border-[#FF453A]/30 dark:bg-[#2C2C2E] dark:text-[#FF453A] dark:hover:bg-[#FF453A]/18"
                  >
                    <Trash2 className="h-3 w-3" />
                    刪除
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {archivedAccounts.length > 0 && (
        <div className="mt-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={onToggleShowArchived}
            className="flex w-full items-center justify-between rounded-xl bg-[#F2F2F7] px-3 py-2 text-xs font-semibold text-[#6E6E73] transition hover:bg-[#767680]/16 dark:bg-[#2C2C2E] dark:text-[#98989D]"
          >
            <span>顯示已封存帳戶 ({archivedAccounts.length})</span>
            {showArchivedAccounts ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {showArchivedAccounts && (
            <div className="mt-2 divide-y divide-black/[0.06] rounded-xl border border-black/[0.06] bg-[#F2F2F7]/70 px-3 py-1 dark:divide-white/[0.08] dark:border-white/[0.08] dark:bg-[#2C2C2E]/60">
              {archivedAccounts.map((acc) => (
                <div key={acc.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
                      <EntityIcon icon={acc.icon || 'bank'} size={13} className="opacity-70" />
                      <span className="truncate">{acc.name}（已封存）</span>
                    </p>
                    <p className="text-[11px] tabular-nums text-[#8E8E93]">
                      結餘：{displayHkd(acc.balanceCents, hideAmounts)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={accountBusyId === acc.id}
                      onClick={() => onArchiveAccount(acc, false)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#007AFF] ring-1 ring-black/[0.08] transition active:opacity-75 dark:bg-[#1C1C1E] dark:text-[#0A84FF] dark:ring-white/[0.1]"
                    >
                      <ArchiveRestore className="h-3 w-3" />
                      解除封存
                    </button>
                    <button
                      type="button"
                      disabled={accountBusyId === acc.id}
                      onClick={() => onDeleteAccount(acc)}
                      aria-label={`刪除 ${acc.name}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-[#FF3B30] ring-1 ring-[#FF3B30]/25 transition active:opacity-75 dark:bg-[#1C1C1E] dark:text-[#FF453A] dark:ring-[#FF453A]/30"
                    >
                      <Trash2 className="h-3 w-3" />
                      刪除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
