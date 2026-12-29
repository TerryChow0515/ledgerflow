import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  CreditCard,
  PiggyBank,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { parseHkdStringToCents } from '@ledgerflow/shared';
import { EntityIcon } from './EntityIcon';
import { api } from '../lib/api';
import { loadVault, type LedgerVaultData } from '../lib/local-engine/vault-store';
import { triggerHaptic } from '../lib/native';
import { displayHkd } from '../lib/privacy';
import {
  comparePurchaseOptions,
  computePurchaseAffordabilityPlan,
  type AffordabilityVerdict,
} from '../lib/purchase-planner';
import { ModalSheet } from './ModalSheet';

interface PurchasePlannerModalProps {
  open: boolean;
  hideAmounts?: boolean;
  onClose: () => void;
  onFundCreated?: () => void;
}

const ITEM_PRESETS = [
  { icon: 'laptop', name: '電腦' },
  { icon: 'ewallet', name: '新手機' },
  { icon: 'travel', name: '旅行' },
  { icon: 'housing', name: '家電' },
];

const VERDICT_STYLE: Record<
  AffordabilityVerdict,
  { badge: string; border: string; bg: string }
> = {
  comfortable: {
    badge: 'bg-[#34C759]/14 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
    border: 'border-[#34C759]/25 dark:border-[#30D158]/25',
    bg: 'bg-[#34C759]/8 dark:bg-[#30D158]/10',
  },
  save_first: {
    badge: 'bg-[#FF9500]/16 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]',
    border: 'border-[#FF9500]/28 dark:border-[#FF9F0A]/28',
    bg: 'bg-[#FF9500]/8 dark:bg-[#FF9F0A]/10',
  },
  stretch: {
    badge: 'bg-[#FF3B30]/14 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
    border: 'border-[#FF3B30]/28 dark:border-[#FF453A]/28',
    bg: 'bg-[#FF3B30]/8 dark:bg-[#FF453A]/10',
  },
};

export function PurchasePlannerModal({
  open,
  hideAmounts = false,
  onClose,
  onFundCreated,
}: PurchasePlannerModalProps) {
  const [vault, setVault] = useState<LedgerVaultData | null>(null);
  const [mode, setMode] = useState<'single' | 'compare'>('single');
  const [itemName, setItemName] = useState('電腦');
  const [priceStr, setPriceStr] = useState('');
  const [bufferMonths, setBufferMonths] = useState<3 | 6>(3);
  const [installmentMonths, setInstallmentMonths] = useState<6 | 12 | 24>(12);
  const [linkedFundId, setLinkedFundId] = useState<string>('');
  const [compareDrafts, setCompareDrafts] = useState<
    Array<{ id: string; label: string; priceStr: string }>
  >([
    { id: 'opt-1', label: '入門版（例：Air）', priceStr: '7999' },
    { id: 'opt-2', label: '中階版（例：16GB）', priceStr: '10999' },
    { id: 'opt-3', label: '旗艦版（例：Pro）', priceStr: '15999' },
  ]);
  const [creatingFund, setCreatingFund] = useState(false);
  const [createdMsg, setCreatedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCreatedMsg(null);
    let active = true;
    void loadVault().then((v) => {
      if (active) setVault(v);
    });
    return () => {
      active = false;
    };
  }, [open]);

  const parsedPriceCents = useMemo<number | null>(() => {
    const clean = priceStr.replace(/[,$\s]/g, '').trim();
    if (!clean) return null;
    try {
      const c = parseHkdStringToCents(clean);
      return c > 0 ? c : null;
    } catch {
      return null;
    }
  }, [priceStr]);

  const activeFunds = useMemo(
    () => (vault?.sinkingFunds ?? []).filter((f) => f.isActive),
    [vault],
  );

  const plan = useMemo(() => {
    if (!vault) return null;
    return computePurchaseAffordabilityPlan(vault, {
      itemName,
      targetPriceCents: parsedPriceCents,
      emergencyBufferMonths: bufferMonths,
      installmentMonths,
      linkedSinkingFundId: linkedFundId || null,
    });
  }, [vault, itemName, parsedPriceCents, bufferMonths, installmentMonths, linkedFundId]);

  const comparisonRows = useMemo(() => {
    if (!vault) return [];
    const parsedOptions = compareDrafts
      .map((row) => {
        const clean = row.priceStr.replace(/[,$\s]/g, '').trim();
        if (!clean) return null;
        try {
          const priceCents = parseHkdStringToCents(clean);
          return priceCents > 0 ? { id: row.id, label: row.label, priceCents } : null;
        } catch {
          return null;
        }
      })
      .filter((x): x is { id: string; label: string; priceCents: number } => Boolean(x));

    return comparePurchaseOptions(vault, parsedOptions, {
      emergencyBufferMonths: bufferMonths,
      installmentMonths,
      linkedSinkingFundId: linkedFundId || null,
    });
  }, [vault, compareDrafts, bufferMonths, installmentMonths, linkedFundId]);

  async function handleCreateSinkingFund() {
    if (!plan || creatingFund) return;
    const goalCents =
      plan.targetPriceCents ??
      (plan.priceBands.threeMonthComfortableCents > 0
        ? plan.priceBands.threeMonthComfortableCents
        : 0);
    if (goalCents <= 0) {
      setError('請先輸入預算價格（例如 10000）才可建立目標儲蓄罐');
      return;
    }
    setError(null);
    setCreatingFund(true);
    try {
      const presetIcon =
        ITEM_PRESETS.find((p) => itemName.includes(p.name))?.icon ?? 'target';
      await api.createSinkingFund({
        name: `${plan.itemName}儲蓄計劃`.slice(0, 32),
        icon: presetIcon,
        targetAmountCents: goalCents,
        targetDate: plan.savingsPlan.estimatedTargetDateKey ?? null,
      });
      triggerHaptic('success');
      setCreatedMsg(
        `已建立「${plan.itemName}儲蓄計劃」目標儲蓄罐（${displayHkd(goalCents, hideAmounts)}）！`,
      );
      onFundCreated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '建立目標儲蓄罐失敗');
    } finally {
      setCreatingFund(false);
    }
  }

  const fmt = (cents: number) => displayHkd(cents, hideAmounts, { hideZeroCents: true });
  const style = plan ? VERDICT_STYLE[plan.verdict] : VERDICT_STYLE.save_first;

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      ariaLabel="大額購買能力評估與儲錢計劃"
      panelClassName="max-h-[90dvh] overflow-y-auto p-5 pt-2.5 sm:pt-5 safe-bottom"
    >
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-[18px] font-bold tracking-tight text-[#1D1D1F] dark:text-white">
              <Calculator className="h-5 w-5 text-[#007AFF] dark:text-[#0A84FF]" />
              買前評估與儲錢計劃
            </h2>
            <p className="mt-0.5 text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
              根據你本機真實流動資金、緊急備用金與近 3 期月均儲蓄即時運算
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#767680]/14 text-[#1D1D1F] dark:bg-[#767680]/28 dark:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switch */}
        <div className="ios-segmented grid grid-cols-2">
          <button
            type="button"
            onClick={() => setMode('single')}
            className={`py-1.5 text-[12px] font-semibold transition ${
              mode === 'single'
                ? 'ios-segmented-item-active'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            單項評估
          </button>
          <button
            type="button"
            onClick={() => setMode('compare')}
            className={`py-1.5 text-[12px] font-semibold transition ${
              mode === 'compare'
                ? 'ios-segmented-item-active'
                : 'text-[#6E6E73] dark:text-[#98989D]'
            }`}
          >
            多方案比較
          </button>
        </div>

        {/* Inputs */}
        <div className="space-y-2.5 rounded-2xl bg-[#F2F2F7]/85 p-3.5 dark:bg-[#2C2C2E]">
          {mode === 'single' ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                {ITEM_PRESETS.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => setItemName(p.name)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                      itemName === p.name
                        ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                        : 'bg-white text-[#6E6E73] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]'
                    }`}
                  >
                    <EntityIcon icon={p.icon} size={13} className="lf-accent-text" /> {p.name}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    想買的物品
                  </label>
                  <input
                    type="text"
                    value={itemName}
                    onChange={(e) => setItemName(e.target.value)}
                    placeholder="例：MacBook Air"
                    className="w-full rounded-xl bg-white px-3 py-2 text-[13px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                    預算價格（HK$ · 可留空）
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={priceStr}
                    onChange={(e) => setPriceStr(e.target.value)}
                    placeholder="留空睇建議價"
                    className="w-full rounded-xl bg-white px-3 py-2 text-[13px] font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <p className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                並排比較最多 3 個型號／價位（點擊下方結果可切回詳細評估）
              </p>
              {compareDrafts.map((row, idx) => (
                <div key={row.id} className="grid grid-cols-5 gap-1.5">
                  <input
                    type="text"
                    value={row.label}
                    onChange={(e) =>
                      setCompareDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, label: e.target.value } : item,
                        ),
                      )
                    }
                    placeholder={`方案 ${idx + 1}`}
                    className="col-span-3 rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    value={row.priceStr}
                    onChange={(e) =>
                      setCompareDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, priceStr: e.target.value } : item,
                        ),
                      )
                    }
                    placeholder="HK$"
                    className="col-span-2 rounded-xl bg-white px-2.5 py-1.5 text-[12px] font-semibold tabular-nums text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
                  />
                </div>
              ))}
            </div>
          )}

          {activeFunds.length > 0 && (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <label
                htmlFor="planner-linked-fund"
                className="shrink-0 text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]"
              >
                匯入現有儲蓄罐
              </label>
              <select
                id="planner-linked-fund"
                value={linkedFundId}
                onChange={(e) => setLinkedFundId(e.target.value)}
                className="max-w-[62%] truncate rounded-xl bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1D1D1F] outline-none dark:bg-[#1C1C1E] dark:text-white"
              >
                <option value="">不匯入（僅計算自由現金）</option>
                {activeFunds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}（已儲 {fmt(f.currentAmountCents)}）
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] font-medium text-[#6E6E73] dark:text-[#98989D]">
              緊急備用金底線
            </span>
            <div className="flex items-center gap-1 rounded-full bg-white p-0.5 dark:bg-[#1C1C1E]">
              {([3, 6] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setBufferMonths(m)}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold transition ${
                    bufferMonths === m
                      ? 'bg-[#007AFF] text-white dark:bg-[#0A84FF]'
                      : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                  }`}
                >
                  保留 {m} 個月
                </button>
              ))}
            </div>
          </div>
        </div>

        {mode === 'compare' && (
          <div className="space-y-2">
            {comparisonRows.length === 0 ? (
              <p className="rounded-2xl bg-[#F2F2F7]/80 px-3 py-4 text-center text-[12px] text-[#8E8E93] dark:bg-[#2C2C2E]">
                請輸入至少一個方案名稱及港幣金額以即時比較。
              </p>
            ) : (
              comparisonRows.map((row) => {
                const rowStyle = VERDICT_STYLE[row.verdict];
                return (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => {
                      setItemName(row.label);
                      setPriceStr(String(Math.round(row.priceCents / 100)));
                      setMode('single');
                      triggerHaptic('light');
                    }}
                    className={`w-full space-y-1.5 rounded-2xl border p-3 text-left transition active:scale-[0.99] ${rowStyle.border} ${rowStyle.bg}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[13px] font-bold text-[#1D1D1F] dark:text-white">
                          {row.label}
                        </span>
                        {row.isBestFit && (
                          <span className="shrink-0 rounded-full bg-[#007AFF] px-2 py-0.5 text-[10px] font-bold text-white dark:bg-[#0A84FF]">
                            最推薦
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                        {fmt(row.priceCents)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${rowStyle.badge}`}
                      >
                        {row.verdictLabel}
                      </span>
                      <span className="tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                        {row.monthsToGoal === 0
                          ? '即時可買'
                          : row.monthsToGoal !== null
                            ? `需儲 ${row.monthsToGoal} 個月`
                            : '需先增盈餘'}{' '}
                        · {installmentMonths}期 {fmt(row.monthlyInstallmentCents)}/月 · 買後備用金{' '}
                        {row.postLumpSumEmergencyMonths} 個月
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}

        {mode === 'single' && plan && (
          <>
            {/* Verdict Banner */}
            <div className={`space-y-1.5 rounded-2xl border p-3.5 ${style.border} ${style.bg}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${style.badge}`}>
                  {plan.verdict === 'comfortable' ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  )}
                  {plan.verdictLabel}
                </span>
                <span className="text-[11px] font-medium tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                  現有備用金 {plan.snapshot.currentEmergencyMonths} 個月
                </span>
              </div>
              <p className="text-[12px] leading-relaxed text-[#1D1D1F] dark:text-[#EBEBF5]">
                {plan.verdictReason}
              </p>
              {plan.linkedFund && (
                <p className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2.5 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:bg-[#1C1C1E]/80 dark:text-[#30D158]">
                  <PiggyBank className="h-3 w-3" />
                  已計入「{plan.linkedFund.name}」現有結餘{' '}
                  {fmt(plan.linkedFund.currentAmountCents)}
                </p>
              )}
            </div>

            {/* 估算依據（透明核對月儲蓄與收入來源） */}
            <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/85 p-3 text-[11px] dark:bg-[#2C2C2E]">
              <p className="font-semibold text-[#6E6E73] dark:text-[#AEAEB2]">
                估算依據（透明核對）
              </p>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#8E8E93]">自由流動資金</span>
                <span className="font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                  {fmt(plan.snapshot.freeLiquidCents)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#8E8E93]">
                  月均收入（
                  {plan.snapshot.incomeCyclesCount === 0
                    ? '近 3 期無收入紀錄'
                    : plan.snapshot.currentCycleIncomeCents === 0
                      ? `本期 ${fmt(0)} · 沿用近 3 期中 ${plan.snapshot.incomeCyclesCount} 期實測`
                      : `近 3 期中 ${plan.snapshot.incomeCyclesCount} 期實測`}
                  ）
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                  {fmt(plan.snapshot.monthlyIncomeCents)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#8E8E93]">
                  月均開支（
                  {plan.snapshot.baselineSource === 'actual_cycles'
                    ? `近 3 期中 ${Math.max(1, plan.snapshot.expenseCyclesCount)} 期實測`
                    : '依預算／預設基準'}
                  ）
                </span>
                <span className="shrink-0 font-semibold tabular-nums text-[#1D1D1F] dark:text-white">
                  {fmt(plan.snapshot.monthlyExpenseCents)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-black/[0.06] pt-1.5 dark:border-white/[0.08]">
                <span className="font-medium text-[#6E6E73] dark:text-[#AEAEB2]">
                  月均淨儲蓄（建議月存 = 淨儲蓄 × {plan.snapshot.savingsAllocationPct}%）
                </span>
                <span className="shrink-0 font-bold tabular-nums text-[#34C759] dark:text-[#30D158]">
                  {fmt(plan.snapshot.monthlySavingsCents)} → {fmt(plan.savingsPlan.recommendedMonthlySaveCents)}
                </span>
              </div>
            </div>

            {/* Recommended Price Bands (tap to apply) */}
            <div className="space-y-1.5">
              <p className="px-0.5 text-[11px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                按你經濟能力建議的「{plan.itemName}」價格區間（點擊即可套入試算）
              </p>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: '即時安全價', cents: plan.priceBands.instantSafeMaxCents },
                  { label: '3 個月舒適價', cents: plan.priceBands.threeMonthComfortableCents },
                  { label: '6 個月上限', cents: plan.priceBands.sixMonthUpperCents },
                ].map((band) => (
                  <button
                    key={band.label}
                    type="button"
                    onClick={() => {
                      if (band.cents > 0) {
                        setPriceStr(String(Math.round(band.cents / 100)));
                      }
                    }}
                    className="rounded-2xl border border-black/[0.06] bg-white p-2.5 text-left transition active:scale-[0.98] dark:border-white/[0.08] dark:bg-[#2C2C2E]"
                  >
                    <p className="text-[10px] font-medium text-[#8E8E93]">{band.label}</p>
                    <p className="mt-0.5 text-[13px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                      {fmt(band.cents)}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* 3-Way Comparison */}
            <div className="space-y-2">
              <p className="px-0.5 text-[11px] font-semibold text-[#6E6E73] dark:text-[#98989D]">
                三套購買／儲錢方案對比
              </p>

              {/* Option A: Lump Sum */}
              <div className="flex items-start justify-between gap-2 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
                <div className="flex items-start gap-2">
                  <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
                  <div>
                    <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                      方案 A：一次過付款
                    </p>
                    <p className="text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
                      買後剩餘備用金約{' '}
                      <strong className="text-[#1D1D1F] dark:text-white">
                        {plan.snapshot.postLumpSumEmergencyMonths} 個月
                      </strong>
                      （底線 {bufferMonths} 個月）
                    </p>
                  </div>
                </div>
                <span className="shrink-0 text-[12px] font-bold tabular-nums text-[#1D1D1F] dark:text-white">
                  {fmt(plan.targetPriceCents ?? plan.priceBands.threeMonthComfortableCents)}
                </span>
              </div>

              {/* Option B: Save First */}
              <div className="flex items-start justify-between gap-2 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
                <div className="flex items-start gap-2">
                  <PiggyBank className="mt-0.5 h-4 w-4 shrink-0 text-[#34C759] dark:text-[#30D158]" />
                  <div>
                    <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                      方案 B：先儲後買（目標儲蓄罐）
                    </p>
                    <p className="text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
                      {plan.savingsPlan.gapCents === 0
                        ? '超出備用金現金已足夠，無需額外儲蓄！'
                        : plan.savingsPlan.monthsToGoal !== null
                          ? `建議月存 ${fmt(plan.savingsPlan.recommendedMonthlySaveCents)}，約 ${plan.savingsPlan.monthsToGoal} 個月達標（${plan.savingsPlan.estimatedTargetDateKey?.slice(0, 7)}）`
                          : `尚差 ${fmt(plan.savingsPlan.gapCents)}，請先記錄每月收入以估算達標月數`}
                    </p>
                  </div>
                </div>
                {plan.savingsPlan.monthsToGoal !== null && plan.savingsPlan.monthsToGoal > 0 && (
                  <span className="shrink-0 rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-bold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                    {plan.savingsPlan.monthsToGoal} 個月
                  </span>
                )}
              </div>

              {/* Option C: 0% Installment */}
              <div className="space-y-1.5 rounded-2xl bg-[#F2F2F7]/85 p-3 dark:bg-[#2C2C2E]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CreditCard className="h-4 w-4 shrink-0 text-[#5856D6] dark:text-[#A5A4FF]" />
                    <p className="text-[12px] font-bold text-[#1D1D1F] dark:text-white">
                      方案 C：信用卡免息分期
                    </p>
                  </div>
                  <div className="flex items-center gap-1 rounded-full bg-white p-0.5 dark:bg-[#1C1C1E]">
                    {([6, 12, 24] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setInstallmentMonths(m)}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          installmentMonths === m
                            ? 'bg-[#5856D6] text-white'
                            : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                        }`}
                      >
                        {m}期
                      </button>
                    ))}
                  </div>
                </div>
                <p className="pl-6 text-[11px] text-[#6E6E73] dark:text-[#AEAEB2]">
                  每期約 <strong className="text-[#1D1D1F] dark:text-white">{fmt(plan.installmentPlan.monthlyPaymentCents)}</strong>
                  {plan.snapshot.existingMonthlyInstallmentCents > 0
                    ? `（連現有分期共 ${fmt(plan.installmentPlan.totalMonthlyInstallmentAfterCents)}/月）`
                    : ''}
                  {plan.installmentPlan.shareOfMonthlySavingsPct !== null
                    ? ` · 佔月均淨儲蓄 ${plan.installmentPlan.shareOfMonthlySavingsPct}%`
                    : ''}
                  {plan.installmentPlan.isSafeInstallment ? ' · 壓力可控' : ' · 建議謹慎分期'}
                </p>
              </div>
            </div>

            {/* Trim Suggestion */}
            {plan.trimSuggestion && plan.savingsPlan.gapCents > 0 && (
              <div className="flex items-start gap-2 rounded-2xl bg-[#007AFF]/8 px-3 py-2.5 text-[11px] text-[#1D1D1F] dark:bg-[#0A84FF]/14 dark:text-[#EBEBF5]">
                <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#007AFF] dark:text-[#0A84FF]" />
                <span>
                  <strong>節流加速建議：</strong>你近 3 期「{plan.trimSuggestion.categoryName}」月均{' '}
                  {fmt(plan.trimSuggestion.monthlyAvgCents)}，若每月少花 15%（省{' '}
                  {fmt(plan.trimSuggestion.trim15PctMonthlyCents)}），
                  {plan.trimSuggestion.acceleratedMonthsToGoal !== null
                    ? `最快約 ${plan.trimSuggestion.acceleratedMonthsToGoal} 個月即可買到${plan.itemName}！`
                    : `可明顯加快儲蓄進度！`}
                </span>
              </div>
            )}

            {error && (
              <p className="rounded-xl bg-[#FF3B30]/12 px-3 py-2 text-[12px] font-medium text-[#FF3B30] dark:bg-[#FF453A]/18 dark:text-[#FF453A]">
                {error}
              </p>
            )}
            {createdMsg && (
              <p className="flex items-center gap-1.5 rounded-xl bg-[#34C759]/14 px-3 py-2 text-[12px] font-semibold text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                {createdMsg}
              </p>
            )}

            <button
              type="button"
              disabled={creatingFund}
              onClick={() => void handleCreateSinkingFund()}
              className="lf-accent-bg lf-accent-pill-shadow flex w-full items-center justify-center gap-1.5 rounded-[14px] py-3 text-[13px] font-bold transition active:scale-[0.98] disabled:opacity-50"
            >
              <PiggyBank className="h-4 w-4" />
              {creatingFund
                ? '正在建立目標儲蓄罐...'
                : `一鍵建立「${plan.itemName}」目標儲蓄罐`}
            </button>
          </>
        )}
      </div>
    </ModalSheet>
  );
}
